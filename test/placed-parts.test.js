import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { checkClearance } from '../src/clearance.js'
import { meshesCross } from '../src/mesh-collision.js'
import { holeEndUnder } from '../src/hole-check.js'
import { checkPlacement, firstPlacement, onFloor } from '../src/placed-parts.js'
import { decodeLibrary, defaultLibrary, encodeLibrary, placePart } from '../src/part-library.js'

const cube = [0, 0, 0, 100, 0, 0, 0, 60, 0, 0, 0, 40, 100, 60, 40]
const mesh = (geometry, x = 0, y = 0, z = 0) => {
  const made = new T.Mesh(geometry)
  made.position.set(x, y, z)
  made.updateMatrixWorld(true)
  return made
}

test('a placement is rounded, turned into -180 to 180, and refused when unusable', () => {
  assert.deepEqual(checkPlacement({ position: [1.23456, 0, -2], rotation: [270, -180, 540] }), { position: [1.235, 0, -2], rotation: [-90, 180, 180] })
  for (const bad of [null, {}, { position: [0, 0], rotation: [0, 0, 0] }, { position: [0, 0, 9999], rotation: [0, 0, 0] }, { position: [0, 0, 0], rotation: [0, NaN, 0] }]) {
    assert.throws(() => checkPlacement(bad))
  }
})

test('onFloor puts the lowest point at Z 0 for the same turn as the viewport uses', () => {
  for (const rotation of [[0, 0, 0], [90, 0, 0], [180, 0, 30], [25, -40, 110]]) {
    const { position } = onFloor({ position: [10, 20, 500], rotation }, cube)
    const euler = new T.Euler(...rotation.map(T.MathUtils.degToRad), 'ZYX')
    let lowest = Infinity
    for (let at = 0; at < cube.length; at += 3) lowest = Math.min(lowest, new T.Vector3(...cube.slice(at, at + 3)).applyEuler(euler).z + position[2])
    assert.ok(Math.abs(lowest) < 0.002, rotation + ' leaves ' + lowest)
    assert.deepEqual(position.slice(0, 2), [10, 20])
  }
})

test('the first placement is on the floor, clear of the base, and each part gets its own spot', () => {
  const one = firstPlacement(cube)
  assert.equal(one.position[2], 0)
  assert.ok(one.position[1] > 250)
  assert.notDeepEqual(firstPlacement(cube, 1).position, one.position)
})

test('a placement is kept in the project, a project without one still opens, and a bad one is refused', () => {
  const library = defaultLibrary()
  const id = library.parts[0].id
  const spot = { position: [400, 300, 0], rotation: [0, 0, 45] }
  const placed = placePart(library, id, spot)
  const saved = JSON.parse(JSON.stringify(encodeLibrary(placed, (kind) => placed.parts.find((part) => part.kind === kind).data)))
  assert.deepEqual(decodeLibrary(saved).parts.find((part) => part.id === id).placed, spot)
  assert.equal(placePart(placed, id, null).parts.find((part) => part.id === id).placed, undefined)
  delete saved.parts.find((part) => part.id === id).placed
  assert.equal(decodeLibrary(saved).parts.find((part) => part.id === id).placed, undefined)
  saved.parts[0].placed = { position: ['a', 0, 0], rotation: [0, 0, 0] }
  assert.throws(() => decodeLibrary(saved))
})

test('meshes cross only where their faces do, so a rod fits through a ring', () => {
  const ring = mesh(new T.TorusGeometry(0.1, 0.02, 24, 64))
  const rod = new T.CylinderGeometry(0.05, 0.05, 0.4, 32).rotateX(Math.PI / 2)
  assert.equal(meshesCross(ring, mesh(rod)), false)
  assert.equal(meshesCross(ring, mesh(rod, 0.04)), true)
  assert.equal(meshesCross(mesh(rod, 0.04), ring), true)
  assert.equal(meshesCross(ring, mesh(rod, 1)), false)
})

test('boxes that touch do not cross, and ones pushed together or turned into each other do', () => {
  const box = new T.BoxGeometry(0.1, 0.1, 0.1)
  assert.equal(meshesCross(mesh(box), mesh(box, 0.1)), false)
  assert.equal(meshesCross(mesh(box), mesh(box, 0.099, 0.01, 0.01)), true)
  const turned = mesh(box, 0.115)
  assert.equal(meshesCross(mesh(box), turned), false)
  turned.rotation.y = Math.PI / 4
  turned.updateMatrixWorld(true)
  assert.equal(meshesCross(mesh(box), turned), true)
})

test('the clearance check names a solid the tool runs into, at the frames it does', () => {
  const root = new T.Group()
  const tool = new T.Mesh(new T.BoxGeometry(0.02, 0.02, 0.02))
  root.add(tool)
  const solid = mesh(new T.BoxGeometry(0.1, 0.1, 0.1))
  const hits = checkClearance({
    root, movers: [{ label: 'Wrist 1', meshes: [tool] }], obstacles: [], solids: [{ name: 'Housing', mesh: solid }], floorY: -Infinity, frames: 20,
    setFrame: (frame) => tool.position.set(0.105 - 0.005 * frame, 0, 0),
  })
  // Its leading face passes the solid's at frame 9 and it is wholly inside from frame 14.
  assert.deepEqual(hits.map(({ what, with: other, from }) => [what, other, from]), [['Wrist 1', 'Housing', 10]])
})

test('a click means the end of the hole facing the viewer, unless something is in front of it', () => {
  const wall = { type: 'cylinder', hole: true, point: [20, 0, 0], direction: [0, 0, 1], radius: 5, sweep: Math.PI * 2, from: 0, to: 30 }
  const down = { origin: [22, 0, 130], direction: [0, 0, -1] }
  assert.deepEqual(holeEndUnder({ faces: [wall], hit: null, ray: down }), { point: [20, 0, 30], outward: [0, 0, 1], radius: 5 })
  assert.deepEqual(holeEndUnder({ faces: [wall], hit: null, ray: { origin: [20, 0, -50], direction: [0, 0, 1] } }).point, [20, 0, 0])
  assert.equal(holeEndUnder({ faces: [wall], hit: null, far: 60, ray: down }), null)
  assert.equal(holeEndUnder({ faces: [wall], hit: null, ray: { ...down, origin: [40, 0, 130] } }), null)
  // On the flat face round it, though still within the widest part of the hole.
  assert.equal(holeEndUnder({ faces: [wall], hit: null, far: 100, ray: down }), null)
  // The far wall of the hole, seen at a slant from beside its opening.
  assert.deepEqual(holeEndUnder({ faces: [wall], hit: wall, far: 1, ray: { origin: [60, 0, 90], direction: [-0.6, 0, -0.8] } }).point, [20, 0, 30])
})
