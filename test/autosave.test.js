import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAutosave, keptCopies } from '../src/autosave.js'

function browser() {
  const rows = new Map()
  let time = 0
  const copies = {
    all: async () => [...rows.values()],
    put: async (copy) => { rows.set(copy.id, copy) },
    remove: async (ids) => { for (const id of ids) rows.delete(id) },
  }
  const session = () => {
    const values = new Map()
    return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  }
  return { rows, copies, session, open: (tab) => createAutosave(copies, tab, () => ++time) }
}

test('a reloaded tab opens its own work and a new tab the newest', async () => {
  const { session, open } = browser()
  const [a, b] = [session(), session()]
  assert.equal(await open(a).restore(), null)
  await open(a).save('work A')
  await open(b).save('work B')
  assert.equal(await open(a).restore(), 'work A')
  assert.equal(await open(session()).restore(), 'work B')
})

test('only changes are written, and a failed write is tried again', async () => {
  const { copies, session, open } = browser()
  const kept = open(session())
  const { put } = copies
  copies.put = async () => { throw new Error('full') }
  await assert.rejects(kept.save('edited'), /full/)
  copies.put = put
  assert.equal(await kept.save('edited'), true)
  assert.equal(await kept.save('edited'), false)
})

test('a new project stays new after a reload, whatever other tabs have kept', async () => {
  const { session, open } = browser()
  const [a, b] = [session(), session()]
  await open(b).save('work B')
  const kept = open(a)
  await kept.save('work A')
  await kept.save(null)
  assert.equal(await open(a).restore(), null)
})

test('old copies are cleared but never the tab\'s own, and a damaged copy is not written over', async () => {
  const { rows, session, open } = browser()
  const first = session()
  await open(first).save('first')
  for (let index = 0; index < keptCopies + 2; index++) await open(session()).save('other ' + index)
  const kept = open(first)
  assert.equal(await kept.restore(), 'first')
  assert.equal(rows.size, keptCopies + 1)
  kept.restart()
  await kept.save('next')
  assert.equal(rows.size, keptCopies + 2)
  assert.equal(await open(first).restore(), 'next')
})
