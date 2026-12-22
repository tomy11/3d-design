import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addPart, changedKinds, checkName, decodeLibrary, defaultLibrary, encodeLibrary, fillData, freeName, openPart, partData, removePart, renamePart, resolvePartId } from '../src/part-library.js'

const live = (kind) => ({ live: kind })

test('a new project has one part for each editor, with the adapter active and mounted', () => {
  const library = defaultLibrary()
  assert.deepEqual(library.parts.map((part) => [part.id, part.kind]), [['flange-adapter', 'adapter'], ['feature-part', 'feature'], ['traced-part', 'trace']])
  assert.deepEqual(library.current, { adapter: 'flange-adapter', feature: 'feature-part', trace: 'traced-part', step: null })
  assert.equal(library.active, 'flange-adapter')
  assert.equal(library.mounted, 'flange-adapter')
})

test('adding a part opens it, makes it current for its kind and gives it a free name', () => {
  const library = addPart(defaultLibrary(), { kind: 'feature', data: { steps: [] } })
  const part = library.parts.at(-1)
  assert.deepEqual([part.id, part.name, part.kind], ['part-1', 'Feature part 2', 'feature'])
  assert.equal(library.active, 'part-1')
  assert.equal(library.current.feature, 'part-1')
  assert.deepEqual(changedKinds(defaultLibrary(), library), ['feature'])
  assert.equal(addPart(library, { kind: 'adapter', name: '  Big   plate ', data: {} }).parts.at(-1).name, 'Big plate')
  assert.throws(() => addPart(library, { kind: 'mesh', data: {} }), /kind must be/)
  assert.equal(freeName([{ name: 'A' }, { name: 'A 2' }], 'A'), 'A 3')
})

test('names are trimmed and must be 1 to 60 characters', () => {
  assert.equal(checkName(' Bracket\tA '), 'Bracket A')
  assert.throws(() => checkName('   '), /needs a name/)
  assert.throws(() => checkName('x'.repeat(61)), /at most 60/)
  assert.equal(renamePart(defaultLibrary(), 'traced-part', 'Finger').parts[2].name, 'Finger')
  assert.throws(() => renamePart(defaultLibrary(), 'nope', 'X'), /No part/)
})

test('a current part reads its data from the editor, the others from the list', () => {
  const library = addPart(defaultLibrary(), { kind: 'adapter', data: { thickness: 20 } })
  assert.deepEqual(partData(library, 'part-1', live), { live: 'adapter' })
  const back = openPart(fillData(library, live), 'flange-adapter')
  assert.equal(back.current.adapter, 'flange-adapter')
  assert.deepEqual(partData(back, 'part-1', live), { live: 'adapter' }, 'filled from the editor before switching')
  assert.equal(partData(back, 'missing', live), null)
})

test('removing a part hands its roles to a neighbour and keeps one part at least', () => {
  let library = addPart(defaultLibrary(), { kind: 'feature', data: { steps: [] } })
  library = { ...library, mounted: 'part-1' }
  const removed = removePart(library, 'part-1')
  assert.equal(removed.current.feature, 'feature-part')
  assert.equal(removed.active, 'feature-part')
  assert.equal(removed.mounted, 'feature-part')
  const noTrace = removePart(defaultLibrary(), 'traced-part')
  assert.equal(noTrace.current.trace, null)
  assert.equal(noTrace.active, 'flange-adapter')
  let single = removePart(removePart(defaultLibrary(), 'traced-part'), 'feature-part')
  assert.throws(() => removePart(single, 'flange-adapter'), /at least one part/)
  // Removing the active adapter when it is the only one opens the next part in the list.
  single = removePart(defaultLibrary(), 'flange-adapter')
  assert.equal(single.active, 'feature-part')
  assert.equal(single.current.adapter, null)
})

test('old fixed ids still find the current part of their kind', () => {
  const library = removePart(addPart(defaultLibrary(), { kind: 'feature', data: { steps: [] } }), 'feature-part')
  assert.equal(resolvePartId(library, 'feature-part'), 'part-1')
  assert.equal(resolvePartId(library, 'flange-adapter'), 'flange-adapter')
  assert.equal(resolvePartId(library, 'part-9'), null)
})

test('the part list round-trips through a project file without the current parts\' data', () => {
  const library = fillData(addPart(defaultLibrary(), { kind: 'adapter', data: { thickness: 20 } }), live)
  const stored = openPart(library, 'flange-adapter')
  const encoded = encodeLibrary(stored)
  assert.equal(encoded.parts.find((part) => part.id === 'flange-adapter').data, null)
  assert.deepEqual(encoded.parts.find((part) => part.id === 'part-1').data, { live: 'adapter' })
  const decoded = decodeLibrary(JSON.parse(JSON.stringify(encoded)), (kind, data) => ({ ...data, checked: kind }))
  assert.deepEqual(decoded.parts.find((part) => part.id === 'part-1').data, { live: 'adapter', checked: 'adapter' })
  assert.equal(decoded.active, 'flange-adapter')
  assert.deepEqual(decodeLibrary(undefined), defaultLibrary())
})

test('decodeLibrary rejects broken part lists', () => {
  const good = encodeLibrary(defaultLibrary())
  const decode = (data) => data
  assert.throws(() => decodeLibrary({ ...good, parts: [] }, decode), /1 to 200/)
  assert.throws(() => decodeLibrary({ ...good, parts: [...good.parts, good.parts[0]] }, decode), /unique/)
  assert.throws(() => decodeLibrary({ ...good, active: 'nope' }, decode), /active part/)
  assert.throws(() => decodeLibrary({ ...good, mounted: 'nope' }, decode), /mounted/)
  assert.throws(() => decodeLibrary({ ...good, current: { ...good.current, trace: null } }, decode), /current part/)
  assert.throws(() => decodeLibrary({ ...good, parts: good.parts.map((part) => ({ ...part, name: '' })) }, decode), /needs a name/)
  assert.throws(() => decodeLibrary({ ...good, parts: [...good.parts, { id: 'part-1', name: 'X', kind: 'adapter', data: {} }] }, () => { throw new Error('bad size') }), /X: bad size/)
})
