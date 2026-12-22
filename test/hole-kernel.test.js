import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, test } from 'node:test'
import initCascade from 'replicad-opencascadejs'
import { makeBox, makeCylinder, measureVolume, setOC } from 'replicad'
import { describeStep, headDepth, newHead, validateFeatures } from '../src/feature-spec.js'
import { holesOf } from '../src/hole-check.js'
import { cutHoles } from '../src/hole-kernel.js'
import { readFaces } from '../src/step-kernel.js'

before(async () => {
  setOC(await initCascade({ wasmBinary: readFileSync(new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)), print() {}, printErr() {} }))
})

const hole = (change) => ({ id: 's2', type: 'hole', diameter: 6, depth: null, at: [0, 0], pattern: { kind: 'single' }, ...change })
const counterbore = { type: 'counterbore', diameter: 11, depth: 4 }
const countersink = { type: 'countersink', diameter: 12, angle: 90 }
const disc = (diameter, height) => Math.PI * diameter ** 2 / 4 * height
const cone = (wide, narrow, height) => Math.PI * height / 12 * (wide ** 2 + wide * narrow + narrow ** 2)
const near = (actual, expected, slack = 0.05) => assert.ok(Math.abs(actual - expected) <= slack, actual + ' vs ' + expected)
const block = () => makeBox([-20, -25, 0], [20, 25, 10])
const removed = (step, make = block) => measureVolume(make()) - measureVolume(cutHoles(make(), step))
const read = (solid) => holesOf(readFaces(solid, solid.mesh({ tolerance: 0.035, angularTolerance: 0.15 })))

test('heads take out exactly their own volume, from every face', () => {
  near(removed(hole()), disc(6, 10))
  near(removed(hole({ head: counterbore })), disc(6, 6) + disc(11, 4))
  near(removed(hole({ head: countersink })), disc(6, 7) + cone(12, 6, 3))
  near(removed(hole({ depth: 8, head: counterbore })), disc(6, 4) + disc(11, 4))
  near(removed(hole({ depth: 8, head: { ...countersink, angle: 60 } })), disc(6, 8 - 3 / Math.tan(Math.PI / 6)) + cone(12, 6, 3 / Math.tan(Math.PI / 6)))
  const cube = () => makeBox([-20, -20, -20], [20, 20, 20])
  for (const face of ['top', 'bottom', 'front', 'back', 'left', 'right']) {
    near(removed(hole({ face, head: countersink }), cube), disc(6, 37) + cone(12, 6, 3))
    // The head is on the face it was asked for: that side's face loses the wider circle.
    const solid = cutHoles(cube(), hole({ face, at: [5, 8], head: counterbore }))
    const [found] = read(solid)
    assert.deepEqual([found.radius, found.widest].map((value) => Math.round(value * 1000) / 1000), [3, 5.5])
    const axis = { top: 2, bottom: 2, front: 1, back: 1, left: 0, right: 0 }[face]
    const [low, high] = solid.faces.filter((item) => item.geomType === 'CYLINDRE').map((item) => item.boundingBox.bounds).find(([a, b]) => b[axis] - a[axis] < 5).map((corner) => corner[axis])
    const positive = ['top', 'back', 'right'].includes(face)
    near(positive ? high : low, positive ? 20 : -20, 1e-3)
  }
})

test('a head starts where the hole enters, not at the highest face, and clears what stands over it', () => {
  const stepped = () => block().fuse(makeCylinder(8, 20, [0, 0, 10]))
  // Beside the boss: the plate is entered at Z = 10 although the part reaches Z = 30.
  near(removed(hole({ at: [14, 0], head: counterbore }), stepped), disc(6, 6) + disc(11, 4))
  // Nearer, the head also takes away the part of the boss over it, all the way up.
  const clear = cutHoles(stepped(), hole({ at: [12, 0], head: counterbore }))
  assert.equal(measureVolume(clear.clone().intersect(makeCylinder(5.4, 30, [12, 0, 6.1]))) < 1e-3, true)
  const all = removed(hole({ pattern: { kind: 'grid', count: [2, 2], spacing: [28, 38] }, head: countersink }), stepped)
  near(all, 4 * (disc(6, 7) + cone(12, 6, 3)))
  // Opening up a hole that is there already.
  near(removed(hole({ head: counterbore }), () => cutHoles(block(), hole())), disc(11, 4) - disc(6, 4))
})

test('heads that do not fit are refused', () => {
  assert.throws(() => cutHoles(block(), hole({ head: { ...counterbore, depth: 10 } })), /as deep as the hole/)
  assert.throws(() => cutHoles(block(), hole({ at: [50, 0], head: counterbore })), /at 50, 0 does not touch the part/)
  const box = { id: 's1', type: 'box', op: 'new', size: [40, 40, 10], at: [0, 0, 0] }
  const problem = (change) => validateFeatures({ steps: [box, hole(change)] })?.message ?? null
  for (const type of ['counterbore', 'countersink']) assert.equal(problem({ head: newHead(type, 6) }), null)
  assert.equal(newHead('plain', 6), undefined)
  assert.match(problem({ head: { type: 'tapped' } }), /counterbore or countersink/)
  assert.match(problem({ head: null }), /head type/)
  assert.match(problem({ head: { ...counterbore, diameter: 6 } }), /larger than the hole/)
  assert.match(problem({ head: { ...countersink, angle: 170 } }), /angle/)
  assert.match(problem({ depth: 4, head: counterbore }), /shallower/)
  assert.match(problem({ depth: 3, head: countersink }), /shallower/)
  near(headDepth(hole({ head: countersink })), 3, 1e-9)
})

test('holes with heads are described and found by the hole check', () => {
  assert.equal(describeStep(hole({ head: counterbore })), 'Ø6 through, counterbore Ø11 × 4 deep')
  assert.equal(describeStep(hole({ depth: 8, face: 'left', head: countersink })), 'Ø6 8 deep from left, countersink Ø12 × 90°')
  // The countersink belongs to its hole, so the hole still reaches both faces, however wide the cone.
  const [found, ...rest] = read(cutHoles(block(), hole({ head: { ...countersink, diameter: 20 } })))
  assert.equal(rest.length, 0)
  near(found.radius, 3, 1e-6)
  near(found.to - found.from, 10, 1e-3)
  assert.deepEqual(found.faces.map(({ type }) => type), ['cylinder', 'cone'])
  // A chamfered boss has a cone too, but no hole.
  assert.deepEqual(read(makeCylinder(10, 10).chamfer(2, (edge) => edge.inPlane('XY', 10))), [])
})
