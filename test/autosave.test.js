import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProjects, describeSource, untitled } from '../src/autosave.js'

// A browser with its storage; tab() opens a tab, reload(tab) loads one again and close() shuts it.
function browser() {
  const infos = new Map()
  const sources = new Map()
  const held = new Map()
  let time = 0
  const store = {
    infos: async () => [...infos.values()],
    source: async (id) => sources.get(id) ?? null,
    put: async (info, source) => {
      infos.set(info.id, info)
      if (source !== undefined) sources.set(info.id, source)
    },
    remove: async (id) => { infos.delete(id); sources.delete(id) },
  }
  const open = (values) => {
    const mine = new Set()
    const locks = {
      request: async (name, options, work) => {
        if (held.has(name)) return work(null)
        held.set(name, true)
        mine.add(name)
        try { return await work({ name }) } finally { if (mine.delete(name)) held.delete(name) }
      },
      query: async () => ({ held: [...held.keys()].map((name) => ({ name })) }),
    }
    const session = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
    const projects = createProjects(store, session, locks, () => ++time)
    projects.close = () => { for (const name of mine) held.delete(name); mine.clear() }
    projects.reload = () => { projects.close(); return open(values) }
    return projects
  }
  return { infos, store, tab: () => open(new Map()) }
}
const names = async (projects) => (await projects.list()).map(({ name }) => name)

async function started(tab, name, text) {
  await tab.restore()
  tab.begin('example')
  await tab.save(text)
  await tab.rename(tab.current.id, name)
  return tab
}

test('a reloaded tab opens its own project, a new one the last used that is free, or a new project', async () => {
  const { tab } = browser()
  const a = await started(tab(), 'A', 'work A')
  assert.deepEqual(await tab().restore(), { source: null, fresh: true })
  await a.create()
  await a.save('work B')
  const again = a.reload()
  assert.equal((await again.restore()).source, 'work B')
  assert.equal((await tab().restore()).source, 'work A')
})

test('switching keeps both projects and moves the tab over only when the other could be shown', async () => {
  const { tab } = browser()
  const kept = await started(tab(), 'A', 'work A')
  const first = kept.current.id
  await kept.add('work B', { name: 'B', file: 'B.assemblylab' })
  assert.deepEqual(await names(kept), ['B', 'A'])
  await assert.rejects(kept.open(first, async () => { throw new Error('damaged') }), /damaged/)
  assert.equal(kept.current.name, 'B')
  let shown
  await kept.open(first, async (source) => { shown = source })
  assert.equal(shown, 'work A')
  assert.deepEqual((await kept.list()).map(({ name, current, origin }) => [name, current, origin]), [['A', true, 'new'], ['B', false, 'import']])
  // Showing it again is not a change.
  assert.equal(await kept.save('work A'), false)
  await kept.save('work A2')
  assert.equal((await kept.reload().restore()).source, 'work A2')
})

test('a project open in another tab cannot be opened or deleted, nor the open one deleted', async () => {
  const { tab } = browser()
  const a = await started(tab(), 'A', 'work A')
  const b = await started(tab(), 'B', 'work B')
  assert.equal((await b.list()).find(({ name }) => name === 'A').elsewhere, true)
  await assert.rejects(b.open(a.current.id, async () => {}), /another tab/)
  await assert.rejects(b.remove(a.current.id), /another tab/)
  await assert.rejects(b.remove(b.current.id), /Open another/)
  const id = a.current.id
  a.close()
  await b.remove(id)
  assert.deepEqual(await names(b), ['B'])
})

test('a new project is kept once it changes, and an untouched one is dropped when it is left', async () => {
  const { infos, tab } = browser()
  const kept = await started(tab(), 'A', 'work A')
  const first = kept.current.id
  await kept.create()
  const again = kept.reload()
  assert.deepEqual(await again.restore(), { source: null, fresh: true })
  again.begin('example')
  assert.equal(await again.save('example'), false)
  assert.deepEqual(await names(again), [untitled, 'A'])
  await again.open(first, async () => {})
  assert.equal(infos.size, 1)
  assert.equal((await tab().restore()).fresh, true)
})

test('a failed write is tried again, and a new picture alone does not make a project edited', async () => {
  const { store, tab } = browser()
  const kept = await started(tab(), 'A', 'work A')
  const { put } = store
  store.put = async () => { throw new Error('full') }
  await assert.rejects(kept.save('edited'), /full/)
  store.put = put
  assert.equal(await kept.save('edited'), true)
  const { savedAt } = kept.current
  assert.equal(await kept.save('edited', { thumb: 'picture' }), true)
  assert.equal(await kept.save('edited', { thumb: 'picture' }), false)
  assert.equal(kept.current.savedAt, savedAt)
})

test('a project is named after the first import only, and copies and names are cleaned', async () => {
  const { tab } = browser()
  const kept = tab()
  await kept.restore()
  kept.begin('example')
  await kept.nameAfter('Housing', 'housing.step')
  await kept.nameAfter('Flange', 'flange.step')
  await kept.save('work')
  assert.deepEqual([kept.current.name, kept.current.origin, kept.current.file], ['Housing', 'import', 'housing.step'])
  await kept.duplicate(kept.current.id)
  assert.deepEqual((await names(kept)).sort(), ['Housing', 'Housing copy'])
  await kept.rename(kept.current.id, '  ')
  assert.equal(kept.current.name, untitled)
})

test('a project from before names is called after its open part', () => {
  const source = JSON.stringify({ library: { active: 'b', parts: [{ id: 'a', name: 'Plate' }, { id: 'b', name: 'Housing' }] } })
  assert.deepEqual(describeSource(source), { name: 'Housing', parts: 2, programs: 0 })
  assert.deepEqual(describeSource(null), { name: untitled, parts: null, programs: null })
})

test('a project says how many of its programs have poses', () => {
  const library = { active: 'a', parts: [{ id: 'a', name: 'Plate' }] }
  const programs = { open: 'p1', list: [{ id: 'p1' }, { id: 'p2', keys: [{}] }, { id: 'p3', keys: [] }] }
  assert.equal(describeSource(JSON.stringify({ library, programs, taught: [{}] })).programs, 2)
  assert.equal(describeSource(JSON.stringify({ library, programs, taught: [] })).programs, 1)
})
