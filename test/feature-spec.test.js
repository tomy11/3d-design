import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeStep, featureDefaults, holeCentres, holeCuts, newFeatureStep, nextFeatureId, partProperties, patternCopies, validateFeatures } from '../src/feature-spec.js'

const box = { id: 's1', type: 'box', op: 'new', size: [10, 10, 10], at: [0, 0, 0] }
const withStep = (step) => ({ steps: [box, { id: 's2', ...step }] })

test('the default part and every new step type are valid', () => {
  assert.equal(validateFeatures(featureDefaults), null)
  for (const type of ['box', 'cylinder', 'extrude', 'hole', 'edge', 'pattern', 'mirror']) {
    assert.equal(validateFeatures({ steps: [...featureDefaults.steps, newFeatureStep(type, 's9')] }), null, type)
  }
})

test('validateFeatures names the first bad step', () => {
  assert.deepEqual(validateFeatures({ steps: [] }), { step: null, message: 'Add a body step to start the part.' })
  assert.match(validateFeatures({ steps: [{ ...box, op: 'fuse' }] }).message, /^Step 1: the first body must use op new/)
  assert.equal(validateFeatures(withStep({ type: 'box', op: 'new', size: [1, 1, 1], at: [0, 0, 0] })).step, 1)
  assert.match(validateFeatures(withStep({ type: 'box', op: 'fuse', size: [1, 0, 1], at: [0, 0, 0] })).message, /size/)
  assert.match(validateFeatures(withStep({ type: 'cylinder', op: 'cut', diameter: 4, height: 2, at: [0, 0, 0], axis: 'w' })).message, /axis/)
  assert.match(validateFeatures(withStep({ type: 'extrude', op: 'cut', profile: { shape: 'polygon', points: [[0, 0], [1, 1], [2, 2]] }, distance: 3, at: [0, 0, 0] })).message, /no area/)
  assert.match(validateFeatures(withStep({ type: 'extrude', op: 'cut', profile: { shape: 'rect', width: 2, height: 2 }, distance: 0, at: [0, 0, 0] })).message, /distance/)
  assert.match(validateFeatures(withStep({ type: 'hole', diameter: 3, depth: 0, at: [0, 0], pattern: { kind: 'single' } })).message, /depth/)
  assert.match(validateFeatures(withStep({ type: 'hole', diameter: 3, depth: null, at: [0, 0], pattern: { kind: 'grid', count: [20, 20], spacing: [1, 1] } })).message, /at most 200/)
  assert.match(validateFeatures({ steps: [box, { ...box, op: 'fuse' }] }).message, /used twice/)
  assert.match(validateFeatures({ steps: [{ id: 's1', type: 'hole', diameter: 3, depth: null, at: [0, 0], pattern: { kind: 'single' } }] }).message, /needs a body/)
})

test('a negative extrude distance is allowed for cuts going down', () => {
  assert.equal(validateFeatures(withStep({ type: 'extrude', op: 'cut', profile: { shape: 'circle', diameter: 4 }, distance: -3, at: [0, 0, 10] })), null)
})

test('hole patterns place their centres around the step position', () => {
  assert.deepEqual(holeCentres({ at: [5, 5], pattern: { kind: 'single' } }), [[5, 5]])
  assert.deepEqual(holeCentres({ at: [0, 0], pattern: { kind: 'grid', count: [2, 2], spacing: [70, 40] } }), [[-35, -20], [-35, 20], [35, -20], [35, 20]])
  const circle = holeCentres({ at: [10, 0], pattern: { kind: 'circle', count: 4, diameter: 20 } })
  assert.equal(circle.length, 4)
  assert.deepEqual(circle[0], [20, 0])
  assert.ok(Math.abs(circle[1][0] - 10) < 1e-9 && Math.abs(circle[1][1] - 10) < 1e-9)
})

test('describeStep and nextFeatureId', () => {
  assert.equal(describeStep(featureDefaults.steps[0]), '90 × 60 × 10 mm')
  assert.equal(describeStep(featureDefaults.steps[3]), '4 × Ø6.6 through')
  assert.equal(describeStep({ type: 'cylinder', diameter: 8, height: 20, axis: 'x' }), 'Ø8 × 20 mm, X axis')
  assert.equal(nextFeatureId(featureDefaults.steps), 's5')
  assert.equal(nextFeatureId([{ id: 's12' }, { id: 's3' }]), 's13')
})

test('edge steps need a body first, a kind, a size and an edge selection', () => {
  const edge = { type: 'edge', kind: 'chamfer', distance: 1.5, edges: 'vertical' }
  assert.equal(validateFeatures(withStep(edge)), null)
  assert.match(validateFeatures({ steps: [{ id: 's1', ...edge }] }).message, /needs a body/)
  assert.match(validateFeatures(withStep({ ...edge, kind: 'bevel' })).message, /kind/)
  assert.match(validateFeatures(withStep({ ...edge, distance: 0 })).message, /distance/)
  assert.match(validateFeatures(withStep({ ...edge, edges: 'left' })).message, /edges must be/)
  assert.equal(describeStep({ ...edge, kind: 'fillet', distance: 2, edges: 'top' }), 'R2 round, top edges')
  assert.equal(describeStep(edge), '1.5 mm chamfer, vertical edges')
})

test('extrude sketches may sit on the XZ or YZ plane, and parts may name a material', () => {
  const rib = { type: 'extrude', op: 'fuse', profile: { shape: 'rect', width: 30, height: 8 }, distance: 20, at: [0, 50, 10] }
  for (const plane of ['XY', 'XZ', 'YZ']) assert.equal(validateFeatures(withStep({ ...rib, plane })), null, plane)
  assert.match(validateFeatures(withStep({ ...rib, plane: 'ZX' })).message, /plane/)
  assert.equal(describeStep({ ...rib, plane: 'XZ' }), '30 × 8, 20 mm on XZ')
  assert.equal(validateFeatures({ ...featureDefaults, material: 'pla' }), null)
  assert.match(validateFeatures({ ...featureDefaults, material: 'gold' }).message, /material/)
})

test('partProperties gives the mass in the chosen material', () => {
  const stats = { volume: 100000, area: 24000, size: [100, 100, 10] }
  assert.deepEqual(partProperties(stats), {
    size_mm: [100, 100, 10], volume_mm3: 100000, area_mm2: 24000,
    material: 'aluminium', material_label: 'Aluminium 6061', density_g_cm3: 2.7, mass_g: 270,
  })
  assert.equal(partProperties(stats, 'abs').mass_g, 104)
})

test('pattern and mirror steps must repeat an earlier fuse or cut body', () => {
  const peg = { id: 's2', type: 'cylinder', op: 'fuse', diameter: 8, height: 10, at: [-40, 0, 10], axis: 'z' }
  const steps = (extra, body = peg) => ({ steps: [box, body, { id: 's3', ...extra }] })
  const linear = { type: 'pattern', source: 's2', kind: 'linear', count: 4, spacing: [20, 0, 0] }
  const circular = { type: 'pattern', source: 's2', kind: 'circular', count: 6, axis: 'z', centre: [0, 0, 0], angle: 360 }
  assert.equal(validateFeatures(steps(linear)), null)
  assert.equal(validateFeatures(steps(circular)), null)
  assert.equal(validateFeatures(steps({ type: 'mirror', source: 'part', plane: 'YZ', offset: 5 })), null)
  assert.equal(validateFeatures(steps({ type: 'mirror', source: 's2', plane: 'XZ', offset: 0 })), null)
  assert.match(validateFeatures(steps({ ...linear, source: 's9' })).message, /^Step 3: source must be/)
  assert.match(validateFeatures(steps({ ...linear, source: 's3' })).message, /source must be/)
  assert.match(validateFeatures(steps(linear, { ...peg, op: 'intersect' })).message, /intersect/)
  assert.match(validateFeatures(steps({ ...linear, count: 1 })).message, /count/)
  assert.match(validateFeatures(steps({ ...linear, spacing: [0, 0, 0] })).message, /not all zero/)
  assert.match(validateFeatures(steps({ ...circular, angle: 400 })).message, /angle/)
  assert.match(validateFeatures(steps({ type: 'mirror', source: 'part', plane: 'ZX', offset: 0 })).message, /plane/)
  assert.equal(describeStep({ id: 's3', ...linear }), '4 × s2 every (20, 0, 0) mm')
  assert.equal(describeStep({ id: 's3', ...circular }), '6 × s2 over 360° around Z')
  assert.equal(describeStep({ type: 'mirror', source: 'part', plane: 'YZ', offset: 50 }), 'whole part across YZ at 50')
})

test('patternCopies spaces copies in a line, evenly around a full turn, or across a partial angle', () => {
  assert.deepEqual(patternCopies({ kind: 'linear', count: 3, spacing: [10, 0, 5] }), [{ move: [10, 0, 5] }, { move: [20, 0, 10] }])
  assert.deepEqual(patternCopies({ kind: 'circular', count: 4, angle: 360 }), [{ turn: 90 }, { turn: 180 }, { turn: 270 }])
  assert.deepEqual(patternCopies({ kind: 'circular', count: 3, angle: 90 }), [{ turn: 45 }, { turn: 90 }])
})

test('holes can start from any face of the part, measured from that face', () => {
  const bounds = [[-45, -30, 0], [45, 30, 24]]
  const hole = { type: 'hole', diameter: 4, depth: 20, at: [10, 5], pattern: { kind: 'single' } }
  assert.deepEqual(holeCuts(hole, bounds), { length: 21, cuts: [{ base: [10, 5, 25], direction: [0, 0, -1] }] })
  assert.deepEqual(holeCuts({ ...hole, face: 'bottom' }, bounds).cuts[0], { base: [10, 5, -1], direction: [0, 0, 1] })
  assert.deepEqual(holeCuts({ ...hole, face: 'front' }, bounds).cuts[0], { base: [10, -31, 5], direction: [0, 1, 0] })
  assert.deepEqual(holeCuts({ ...hole, face: 'right', depth: null }, bounds), { length: 92, cuts: [{ base: [46, 10, 5], direction: [-1, 0, 0] }] })
  assert.equal(validateFeatures(withStep({ ...hole, face: 'left' })), null)
  assert.match(validateFeatures(withStep({ ...hole, face: 'inside' })).message, /face must be/)
  assert.equal(describeStep({ ...hole, face: 'front' }), 'Ø4 20 deep from front')
  assert.equal(describeStep(hole), 'Ø4 20 deep')
})
