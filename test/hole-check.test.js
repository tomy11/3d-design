import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, test } from 'node:test'
import initCascade from 'replicad-opencascadejs'
import { drawCircle, drawRoundedRectangle, makeBox, makeCylinder, setOC } from 'replicad'
import { Vector3 } from 'three'
import { blankFit, checkFlange, pickFrame } from '../src/flange-frame.js'
import { blankHoles, compareHoles, flangeHoles, holesOf, movePicked, pickAlike, pickHole, toggleHole } from '../src/hole-check.js'
import { readFaces } from '../src/step-kernel.js'

const near = (actual, expected, slack = 1e-5) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= slack, actual + ' vs ' + expected))
const tilt = new Vector3(1, 2, 2).normalize()
const shift = [100, -50, 30]
const put = (point) => new Vector3(...point).applyAxisAngle(tilt, 40 * Math.PI / 180).add(new Vector3(...shift)).toArray()

function build(solid, turn = false) {
  const mesh = solid.mesh({ tolerance: 0.035, angularTolerance: 0.15 })
  return { turn, mesh: { positions: Float32Array.from(mesh.vertices, (value) => value / 1000), faces: readFaces(solid, mesh) } }
}
const bolts = [[35, 0], [0, 35], [-35, 0], [0, -35]]
const drill = (solid, points, diameter = 7) => points.reduce((part, [x, y]) => part.cut(makeCylinder(diameter / 2, 40, [x, y, -20])), solid)
// An adapter plate 10 mm thick with a Ø20 bore and the given Ø7 holes.
const plate = (points = bolts) => build(drill(drill(makeCylinder(50, 10), [[0, 0]], 20), points))

let faces, frame, picked
before(async () => {
  setOC(await initCascade({ wasmBinary: readFileSync(new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)), print() {}, printErr() {} }))
  // The flange stands tilted away from the origin. Its mounting face is the top, at Z = 12.
  faces = build(drill(drill(makeCylinder(50, 12), [[0, 0]], 30), bolts).rotate(40, [0, 0, 0], tilt.toArray()).translate(shift)).mesh.faces
  const top = faces.find(({ type, direction }) => type === 'plane' && new Vector3(...direction).distanceTo(new Vector3(0, 0, 1).applyAxisAngle(tilt, 40 * Math.PI / 180)) < 1e-6)
  frame = pickFrame('face', top, null)
  frame = pickFrame('centre', faces.find(({ type, radius }) => type === 'cylinder' && Math.abs(radius - 15) < 1e-6), frame)
  frame = pickFrame('direction', flangeHoles(faces, frame).find(({ point }) => new Vector3(...point).distanceTo(new Vector3(...put([35, 0, 12]))) < 1e-4).faces[0], frame)
  picked = bolts.reduce((list, [x, y]) => toggleHole(list, pickHole({ faces, hit: null, ray: { origin: put([x + 1, y, 90]), direction: new Vector3(0, 0, -1).applyAxisAngle(tilt, 40 * Math.PI / 180).toArray() } }, frame).hole), [])
})
const check = (built, { fit, ...holes } = {}) => compareHoles({ frame, fit: { ...blankFit, ...fit }, holes: { ...blankHoles, picked, ...holes } }, built)
const states = ({ rows }) => rows.map(({ state }) => state)

test('only closed inside walls are holes, and coaxial walls are one', () => {
  assert.equal(holesOf(faces).length, 5)
  // Rounded corners and a slot's ends are round walls but not holes; a boss is round but solid.
  const slotted = drawRoundedRectangle(60, 40, 5).sketchOnPlane('XY').extrude(8)
    .cut(drawRoundedRectangle(20, 8, 4).sketchOnPlane('XY', -1).extrude(12)).fuse(makeCylinder(5, 20, [20, 10, 0]))
  assert.deepEqual(holesOf(build(slotted).mesh.faces), [])
  const [bored, ...rest] = holesOf(build(makeBox([-20, -20, 0], [20, 20, 12]).cut(makeCylinder(3.3, 20, [0, 0, -1])).cut(makeCylinder(5.5, 10, [0, 0, 6]))).mesh.faces)
  assert.equal(rest.length, 0)
  near([bored.radius, bored.widest, bored.to - bored.from], [3.3, 5.5, 12], 1e-4)
  // A sketched circle, as traced and extruded parts use.
  const sketched = makeBox([-20, -20, 0], [20, 20, 12]).cut(drawCircle(4).translate(5, 6).sketchOnPlane('XY', -1).extrude(20))
  near(holesOf(build(sketched).mesh.faces).map(({ radius }) => radius), [4])
})

test('flange holes are picked by clicks, all alike at once, and unpicked again', () => {
  assert.equal(picked.length, 4)
  near(picked[1].point, put([0, 35, 12]))
  const one = [picked[0]]
  assert.equal(pickAlike(one, faces, frame).length, 4)
  assert.deepEqual(toggleHole(one, flangeHoles(faces, frame).find(({ point }) => new Vector3(...point).distanceTo(new Vector3(...picked[0].point)) < 0.001)), [])
  const outer = faces.find(({ type, radius }) => type === 'cylinder' && Math.abs(radius - 50) < 1e-6)
  assert.match(pickHole({ faces, hit: outer, ray: { origin: put([200, 0, 90]), direction: [0, 0, 1] } }, frame).error, /round hole/)
  // Mounting on the other side keeps the through holes, measured there.
  const under = pickFrame('face', faces.find(({ type, direction }) => type === 'plane' && new Vector3(...direction).dot(new Vector3(...frame.z)) < -0.99), null)
  near(movePicked(picked, faces, under)[1].point, put([0, 35, 0]))
})

test('matching holes pass, and one moved on purpose is the one reported', () => {
  const good = check(plate())
  assert.deepEqual([states(good), good.ok], [['ok', 'ok', 'ok', 'ok'], true])
  assert.ok(good.rows.every(({ offset, tilt: angle }) => offset < 1e-4 && angle < 1e-4))
  // The adapter's bore was not picked on the flange, so it is listed apart.
  near(good.extra.map(({ radius }) => radius), [10])

  const moved = check(plate([[35, 0], [0.3, 35.4], [-35, 0], [0, -35]]))
  assert.deepEqual([states(moved), moved.ok], [['ok', 'off', 'ok', 'ok'], false])
  near([moved.rows[1].offset, ...moved.rows[1].shift], [0.5, 0.3, 0.4], 1e-4)
  near(moved.rows[1].match.point, put([0.3, 35.4, 12]), 1e-4)
  assert.equal(check(plate([[35, 0], [0.3, 35.4], [-35, 0], [0, -35]]), { centre: 0.5 }).ok, true)
})

test('holes without a partner are reported on both sides', () => {
  const lost = check(plate([[35, 0], [20, 28.7], [-35, 0], [0, -35]]))
  assert.deepEqual(states(lost), ['ok', 'missing', 'ok', 'ok'])
  near(lost.extra.map(({ radius }) => radius).sort(), [10, 3.5])
  assert.equal(check(plate(), { picked: [] }).ok, false)
})

test('turn, upside down and gap move the holes with the part', () => {
  const uneven = plate([[35, 0], [0, 35], [-35, 0], [0, -30]])
  assert.deepEqual(states(check(uneven)), ['ok', 'ok', 'ok', 'off'])
  assert.deepEqual(states(check(uneven, { fit: { turn: 90 } })), ['off', 'ok', 'ok', 'ok'])
  assert.deepEqual(states(check(uneven, { fit: { flip: true, gap: 3 } })), ['ok', 'off', 'ok', 'ok'])
  assert.deepEqual(states(check(plate(), { fit: { turn: 45 } })), ['missing', 'missing', 'missing', 'missing'])
  // Blind holes from the far side do not open on the flange until the part is turned over.
  const blind = build(bolts.reduce((part, [x, y]) => part.cut(makeCylinder(3.5, 10, [x, y, 20])), makeCylinder(50, 25)))
  assert.deepEqual(states(check(blind)), ['missing', 'missing', 'missing', 'missing'])
  assert.deepEqual(states(check(blind, { fit: { flip: true } })), ['ok', 'ok', 'ok', 'ok'])
})

test('a tilted hole fails on its axis angle', () => {
  const built = build(drill(makeCylinder(50, 10), bolts.slice(1)).cut(makeCylinder(3.5, 40, [35, 0, 0], [Math.sin(2 * Math.PI / 180), 0, Math.cos(2 * Math.PI / 180)]))
    .cut(makeCylinder(3.5, 40, [35, 0, 0], [-Math.sin(2 * Math.PI / 180), 0, -Math.cos(2 * Math.PI / 180)])))
  const [first] = check(built).rows
  assert.equal(first.state, 'off')
  near([first.offset, first.tilt], [0, 2], 1e-3)
  assert.equal(check(built, { angle: 2.5 }).ok, true)
})

test('a revolved part is stood up before its holes are read', () => {
  // As the kernel makes it: turned about Y, which becomes Z.
  const lathe = drill(makeCylinder(50, 10), bolts).rotate(-90, [0, 0, 0], [1, 0, 0])
  assert.equal(check(build(lathe, true)).ok, true)
})

test('the picked holes are checked when a project is read, and old projects have none', () => {
  const flange = { frame, fit: blankFit, holes: { ...blankHoles, picked } }
  assert.deepEqual(checkFlange(JSON.parse(JSON.stringify(flange)), () => true), flange)
  assert.deepEqual(checkFlange({ frame, fit: blankFit }, () => true).holes, blankHoles)
  for (const holes of [{ ...blankHoles, centre: -1 }, { ...blankHoles, angle: 'x' }, { ...blankHoles, picked: [{ ...picked[0], radius: 0 }] }, { ...blankHoles, picked: [{ ...picked[0], direction: [0, 0, 2] }] }]) {
    assert.throws(() => checkFlange({ ...flange, holes }, () => true), /Invalid flange holes/)
  }
})
