import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, test } from 'node:test'
import initCascade from 'replicad-opencascadejs'
import { makeBox, makeCylinder, setOC } from 'replicad'
import { Vector3 } from 'three'
import { blankFit, checkFlange, faceOf, fitMatrix, pickFrame, pickTarget } from '../src/flange-frame.js'
import { addPart, decodeLibrary, defaultLibrary, encodeLibrary, findPart, removePart, setFlange } from '../src/part-library.js'
import { readFaces } from '../src/step-kernel.js'

const near = (actual, expected, slack = 1e-6) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= slack, actual + ' vs ' + expected))
// The flange stands tilted away from the origin, so nothing works only because it lines up with the axes.
const tilt = new Vector3(1, 2, 2).normalize()
const angle = 40
const shift = [100, -50, 30]
const put = (point) => new Vector3(...point).applyAxisAngle(tilt, angle * Math.PI / 180).add(new Vector3(...shift)).toArray()
const turned = (direction) => new Vector3(...direction).applyAxisAngle(tilt, angle * Math.PI / 180).toArray()
let faces

before(async () => {
  setOC(await initCascade({ wasmBinary: readFileSync(new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)), print() {}, printErr() {} }))
  // Ø100 × 12 with a flat side at X = 45, a Ø30 bore, and one Ø7 hole on each of a 70 mm circle's +Y and
  // 30° points. Top face at Z = 12.
  let solid = makeCylinder(50, 12).cut(makeBox([45, -60, -1], [60, 60, 13])).cut(makeCylinder(15, 14, [0, 0, -1]))
  for (const [x, y] of [[0, 35], [35 * Math.cos(Math.PI / 6), 17.5]]) solid = solid.cut(makeCylinder(3.5, 14, [x, y, -1]))
  solid = solid.rotate(angle, [0, 0, 0], tilt.toArray()).translate(shift)
  faces = readFaces(solid, solid.mesh({ tolerance: 0.035, angularTolerance: 0.15 }))
})

const cylinder = (radius) => faces.find((face) => face.type === 'cylinder' && Math.abs(face.radius - radius) < 1e-6)
const plane = (direction) => faces.find((face) => face.type === 'plane' && new Vector3(...face.direction).distanceTo(new Vector3(...turned(direction))) < 1e-6)
// A click straight down at a point of the top face.
const down = (x, y) => ({ origin: put([x, y, 100]), direction: turned([0, 0, -1]) })
const top = () => pickFrame('face', plane([0, 0, 1]), null)

test('the kernel reports exact planes and cylinders, each with its triangles', () => {
  assert.deepEqual(faces.map((face) => face.type).sort(), ['cylinder', 'cylinder', 'cylinder', 'cylinder', 'plane', 'plane', 'plane'])
  assert.ok(cylinder(50) && cylinder(15) && cylinder(3.5) && plane([1, 0, 0]))
  near([cylinder(15).to - cylinder(15).from], [12], 1e-4)
  for (const face of faces) {
    assert.equal(faceOf(faces, face.start / 3), face)
    assert.equal(faceOf(faces, (face.start + face.count) / 3 - 1), face)
  }
  assert.equal(faceOf(faces, 1e9), null)
})

test('face, centre and direction picks make a square frame on the flange', () => {
  let frame = top()
  near(frame.z, turned([0, 0, 1]))
  assert.deepEqual([frame.centre, frame.direction], ['face', 'default'])
  // Into the bore's opening: no wall is hit, only the ray goes through it.
  const bore = pickTarget('centre', { faces, hit: null, ray: down(4, 3) }, frame)
  assert.equal(bore.face, cylinder(15))
  frame = pickFrame('centre', bore.face, frame)
  near(frame.origin, put([0, 0, 12]))
  // A bolt hole sets the direction; so does a flat side.
  const bolt = pickTarget('direction', { faces, hit: null, ray: down(1, 34) }, frame)
  near(pickFrame('direction', bolt.face, frame).x, turned([0, 1, 0]))
  near(pickFrame('direction', plane([1, 0, 0]), frame).x, turned([1, 0, 0]))
  const done = pickFrame('direction', bolt.face, frame)
  assert.equal(done.direction, 'cylinder')
  assert.doesNotThrow(() => checkFlange({ frame: done, fit: blankFit }, () => true))
  // A new centre was not what the direction was measured from.
  assert.equal(pickFrame('centre', cylinder(50), done).direction, 'default')
})

test('clicks that do not fit the step are refused', () => {
  const frame = pickFrame('centre', cylinder(15), top())
  const aside = { origin: put([200, 0, 100]), direction: turned([0, 0, -1]) }
  assert.match(pickTarget('face', { faces, hit: cylinder(50), ray: aside }, null).error, /flat face/)
  assert.match(pickTarget('centre', { faces, hit: plane([1, 0, 0]), ray: aside }, frame).error, /hole or round edge/)
  // The bore is the centre itself, so it gives no direction.
  assert.match(pickTarget('direction', { faces, hit: cylinder(15), ray: aside }, frame).error, /away from the centre/)
  assert.equal(pickTarget('direction', { faces, hit: plane([1, 0, 0]), ray: aside }, frame).face, plane([1, 0, 0]))
})

test('a fitted part sits on the face with its X axis along the reference direction', () => {
  let frame = pickFrame('centre', cylinder(15), top())
  frame = pickFrame('direction', plane([1, 0, 0]), frame)
  const at = (fit, point) => new Vector3(...point).applyMatrix4(fitMatrix({ frame, fit: { ...blankFit, ...fit } }, { low: 0, high: 10 })).toArray()
  near(at({}, [0, 0, 0]), put([0, 0, 12]))
  near(at({}, [40, 0, 10]), put([40, 0, 22]))
  near(at({ turn: 90 }, [40, 0, 0]), put([0, 40, 12]))
  near(at({ gap: 2.5 }, [0, 0, 0]), put([0, 0, 14.5]))
  // Upside down, its top is on the face; X stays along the reference direction.
  near(at({ flip: true }, [40, 0, 10]), put([40, 0, 12]))
  near(at({ flip: true }, [0, 0, 0]), put([0, 0, 22]))
})

test('the frame and fit are kept in the project, and deleting the fitted part keeps the frame', () => {
  const data = { file: 'a.step', bytes: 1, gzip: 'H4sI' }
  const flange = { frame: top(), fit: { part: 'flange-adapter', turn: 45, flip: true, gap: 1 } }
  const library = setFlange(addPart(defaultLibrary(), { kind: 'step', data }), 'part-1', flange)
  const file = JSON.parse(JSON.stringify(encodeLibrary(library)))
  assert.deepEqual(findPart(decodeLibrary(file, (kind, value) => value), 'part-1'), findPart(library, 'part-1'))
  // The data is the same object, so its mesh is not read again.
  assert.equal(findPart(library, 'part-1').data, data)
  const without = findPart(removePart(library, 'flange-adapter'), 'part-1').flange
  assert.deepEqual([without.frame, without.fit.part, without.fit.turn], [flange.frame, null, 45])
  assert.equal(findPart(setFlange(library, 'part-1', null), 'part-1').flange, undefined)

  assert.throws(() => setFlange(library, 'flange-adapter', flange), /Only a STEP part/)
  assert.throws(() => setFlange(library, 'part-1', { ...flange, fit: { ...flange.fit, part: 'part-1' } }), /itself/)
  const broken = (change) => ({ ...file, parts: file.parts.map((part) => part.id === 'part-1' ? { ...part, flange: change(structuredClone(flange)) } : part) })
  for (const change of [() => null, (it) => { it.frame.x = it.frame.z; return it }, (it) => { it.fit.part = 'part-9'; return it }, (it) => { it.fit.part = 'part-1'; return it }, (it) => { it.fit.gap = 'x'; return it }]) {
    assert.throws(() => decodeLibrary(broken(change), (kind, value) => value), /Invalid flange frame/)
  }
})
