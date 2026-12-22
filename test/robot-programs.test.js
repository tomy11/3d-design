import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adapterDefaults } from '../src/adapter-spec.js'
import { decodeProject } from '../src/project-file.js'
import { addProgram, countTaught, defaultPrograms, encodePrograms, fillOpen, openProgram, programLimit, removeProgram, renameProgram, selectProgram } from '../src/robot-programs.js'

const key = (frame, angle = 0) => ({ frame, angles: [angle, 0, 0, 0, 0, 0] })
const context = { modes: ['teach'], parts: [], joints: Array.from({ length: 6 }, () => ({ limit: 360 })) }
const file = (extra) => JSON.stringify({
  format: 'assembly-lab', version: 1, workspace: 'teach', frame: 0, pose: [0, 0, 0, 0, 0, 0], taught: [], adapter: adapterDefaults,
  selected: null, hidden: [], isolated: null, expanded: [], transforms: {}, camera: { position: [1, 1, 1], target: [0, 0, 0] },
  grid: true, wireframe: false, snap: false, section: { enabled: false, axis: 'x', offset: 0 }, showAxes: true, explosion: 0,
  service: { joint: 0, part: null, hidden: [], separation: 0 }, ...extra,
})

test('a new program opens empty, and leaving a program keeps its poses', () => {
  const first = fillOpen(defaultPrograms(), { keys: [key(0), key(60)], length: 90 })
  const two = addProgram(first)
  assert.deepEqual(openProgram(two), { id: 'program-2', name: 'Program 2', keys: [], length: 120 })
  assert.equal(countTaught(two), 1)
  assert.deepEqual(openProgram(selectProgram(two, 'program-1')).keys, [key(0), key(60)])
  assert.throws(() => selectProgram(two, 'program-9'), /No program/)
})

test('a copy comes after its original with a free name', () => {
  let programs = fillOpen(defaultPrograms(), { keys: [key(0)], length: 60 })
  programs = addProgram(addProgram(programs), 'program-1')
  programs = addProgram(programs, 'program-1')
  assert.deepEqual(programs.list.map(({ name }) => name), ['Program 1', 'Program 1 copy 2', 'Program 1 copy', 'Program 2'])
  assert.deepEqual(openProgram(programs).keys, [key(0)])
  const long = addProgram(renameProgram(programs, 'program-1', 'x'.repeat(60)), 'program-1')
  assert.ok(openProgram(long).name.length <= 60)
})

test('names are checked, the last program stays and there is a limit', () => {
  let programs = defaultPrograms()
  assert.equal(openProgram(renameProgram(programs, 'program-1', '  หยิบ  ปั๊ม ')).name, 'หยิบ ปั๊ม')
  assert.throws(() => renameProgram(programs, 'program-1', ' '), /name/)
  assert.throws(() => removeProgram(programs, 'program-1'), /at least one/)
  while (programs.list.length < programLimit) programs = addProgram(programs)
  assert.throws(() => addProgram(programs), /at most/)
})

test('deleting the open program opens the one next to it', () => {
  const programs = addProgram(addProgram(defaultPrograms()))
  assert.equal(removeProgram(selectProgram(programs, 'program-2'), 'program-2').open, 'program-3')
  assert.equal(removeProgram(programs, 'program-3').open, 'program-2')
  assert.equal(removeProgram(programs, 'program-1').open, 'program-3')
})

test('a project file keeps every program, the open one in its old fields', () => {
  const programs = fillOpen(addProgram(fillOpen(defaultPrograms(), { keys: [key(0), key(200)], length: 240 })), { keys: [key(10, 5)], length: 60 })
  const saved = encodePrograms(programs)
  assert.deepEqual(saved.list[1], { id: 'program-2', name: 'Program 2' })
  const read = decodeProject(file({ taught: [key(10, 5)], teachLength: 60, programs: saved }), context)
  assert.deepEqual(read.programs, programs)
})

test('a file from before programs opens with its poses as Program 1', () => {
  const { programs } = decodeProject(file({ taught: [key(0), key(30)] }), context)
  assert.deepEqual(programs, { open: 'program-1', list: [{ id: 'program-1', name: 'Program 1', keys: [key(0), key(30)], length: 120 }] })
})

test('a project file with bad programs is refused', () => {
  const bad = (programs) => assert.throws(() => decodeProject(file({ programs }), context), /program/i)
  bad(null)
  bad({ list: [], open: 'a' })
  bad({ list: [{ id: 'a', name: 'A' }], open: 'b' })
  bad({ list: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }], open: 'a' })
  bad({ list: [{ id: 'a', name: '' }], open: 'a' })
  bad({ list: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', keys: [key(90)], length: 60 }], open: 'a' })
  bad({ list: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', keys: [key(0, 999)], length: 60 }], open: 'a' })
})
