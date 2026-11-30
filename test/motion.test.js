import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { moveTimings, retimeKeys, saveKeyframe, setKeyframeMotion, setKeyframeSpeed, solveLinearMoves } from '../src/motion.js'
import { solvePose } from '../src/ik.js'

// The same UR-like arm as the IK tests.
function makeArm() {
  const root = new T.Group()
  const links = [
    [[0, 0, 0.18], [0, 0, 0]], [[0, 0, 0], [Math.PI / 2, 0, 0]], [[-0.61, 0, 0], [0, 0, 0]],
    [[-0.57, 0, 0.17], [0, 0, 0]], [[0, -0.12, 0], [Math.PI / 2, 0, 0]], [[0, 0.12, 0], [-Math.PI / 2, 0, 0]],
  ]
  let parent = root
  const pivots = links.map(([offset, turn]) => {
    const mount = new T.Group()
    mount.position.set(...offset)
    mount.rotation.set(...turn)
    const pivot = new T.Group()
    mount.add(pivot)
    parent.add(mount)
    parent = pivot
    return pivot
  })
  const tool = new T.Group()
  tool.position.z = 0.1
  parent.add(tool)
  return (angles) => {
    pivots.forEach((pivot, index) => { pivot.rotation.z = T.MathUtils.degToRad(angles[index]) })
    root.updateMatrixWorld(true)
    return tool.matrixWorld.clone()
  }
}

const limits = Array(6).fill(360)
const position = (matrix) => new T.Vector3().setFromMatrixPosition(matrix)

// A second pose 200 mm away along X with the same orientation, found by IK.
function shifted(pose, start, by) {
  const target = pose(start).premultiply(new T.Matrix4().makeTranslation(...by))
  const result = solvePose({ pose, start, target, limits })
  assert.ok(result.converged)
  return result.angles
}

test('a linear move keeps the TCP on the straight line between its keyframes', () => {
  const pose = makeArm()
  const a = [10, -80, 100, -110, -90, 0]
  const b = shifted(pose, a, [0.2, 0, 0])
  const keys = [{ frame: 0, angles: a }, { frame: 60, angles: b, motion: 'linear' }]
  const { frames, segments } = solveLinearMoves({ keys, pose, limits })
  assert.deepEqual(segments.map(({ status, from, to }) => [status, from, to]), [['linear', 0, 60]])
  assert.ok(Math.abs(segments[0].length_mm - 200) < 0.2, 'length ' + segments[0].length_mm)
  assert.equal(frames.size, 59)
  const start = position(pose(a))
  const end = position(pose(b))
  const line = end.clone().sub(start).normalize()
  let furthest = 0
  for (const angles of frames.values()) {
    const offset = position(pose(angles)).sub(start)
    furthest = Math.max(furthest, offset.clone().sub(line.clone().multiplyScalar(offset.dot(line))).length())
  }
  assert.ok(furthest < 1e-5, 'off the line by ' + furthest * 1000 + ' mm')
  // The same keyframes as a joint move curve away from the line in the middle.
  const middle = a.map((value, index) => (value + b[index]) / 2)
  const offset = position(pose(middle)).sub(start)
  assert.ok(offset.sub(line.clone().multiplyScalar(offset.dot(line))).length() > 1e-3, 'a joint move bends off the line')
})

test('a linear move out of reach is reported and falls back to a joint move', () => {
  const pose = makeArm()
  const a = [0, -90, 90, -90, -90, 0]
  // Two poses either side of the base: the straight line between them passes through the robot's own axis.
  const b = [180, -90, 90, -90, -90, 0]
  const { frames, segments } = solveLinearMoves({ keys: [{ frame: 0, angles: a }, { frame: 40, angles: b, motion: 'linear' }], pose, limits })
  assert.equal(frames.size, 0)
  assert.ok(['unreachable', 'flip'].includes(segments[0].status), segments[0].status)
  assert.ok(segments[0].frame > 0 && segments[0].frame <= 40)
})

test('joint keyframes need no solving', () => {
  const pose = makeArm()
  const keys = [{ frame: 0, angles: [0, -90, 90, -90, -90, 0] }, { frame: 30, angles: [20, -80, 90, -90, -90, 0] }]
  assert.deepEqual(solveLinearMoves({ keys, pose, limits }), { frames: new Map(), segments: [] })
})

test('saving a pose again keeps its motion, and the motion can be switched', () => {
  const keys = [{ frame: 0, angles: [0, 0, 0, 0, 0, 0] }, { frame: 30, angles: [1, 0, 0, 0, 0, 0], motion: 'linear' }]
  const saved = saveKeyframe(keys, { frame: 30, angles: [2, 0, 0, 0, 0, 0] })
  assert.deepEqual(saved[1], { frame: 30, angles: [2, 0, 0, 0, 0, 0], motion: 'linear' })
  assert.deepEqual(saveKeyframe(keys, { frame: 60, angles: [3, 0, 0, 0, 0, 0] })[2], { frame: 60, angles: [3, 0, 0, 0, 0, 0] })
  assert.deepEqual(saveKeyframe(keys, { frame: 30, angles: [2, 0, 0, 0, 0, 0], motion: 'joint' })[1], { frame: 30, angles: [2, 0, 0, 0, 0, 0] })
  assert.deepEqual(setKeyframeMotion(keys, 30, 'joint')[1], { frame: 30, angles: [1, 0, 0, 0, 0, 0] })
  assert.deepEqual(setKeyframeMotion(keys, 0, 'linear')[0], { frame: 0, angles: [0, 0, 0, 0, 0, 0], motion: 'linear' })
})

// Distances for timing tests: 10 mm and 2° per frame of the original spacing.
const ruler = (previous, key) => ({ mm: (key.angles[0] - previous.angles[0]) * 10, deg: Math.abs(key.angles[1] - previous.angles[1]) })

test('a keyframe with a speed takes the frames its move needs, and later keyframes follow', () => {
  const keys = [
    { frame: 0, angles: [0, 0] },
    { frame: 30, angles: [30, 60], motion: 'linear', speed: 100 }, // 300 mm at 100 mm/s: 3 s
    { frame: 60, angles: [30, 80] }, // no speed: keeps its 30-frame gap
    { frame: 70, angles: [30, 140], speed: 30 }, // 60° at 30 °/s: 2 s
  ]
  const timed = retimeKeys(keys, ruler, 30)
  assert.deepEqual(timed.map((key) => key.frame), [0, 90, 120, 180])
  assert.equal(retimeKeys(timed, ruler, 30), timed, 'already timed keys are returned as they are')
  const plain = [{ frame: 0, angles: [0, 0] }, { frame: 15, angles: [1, 1] }]
  assert.equal(retimeKeys(plain, ruler, 30), plain)
  // A move too short to measure still takes one frame.
  assert.deepEqual(retimeKeys([{ frame: 0, angles: [0, 0] }, { frame: 40, angles: [0, 0], speed: 50 }], ruler, 30).map((key) => key.frame), [0, 1])
})

test('moveTimings reports the time and average speed of each move', () => {
  const keys = [{ frame: 0, angles: [0, 0] }, { frame: 90, angles: [30, 60], motion: 'linear', speed: 100 }, { frame: 120, angles: [30, 80] }]
  assert.deepEqual(moveTimings(keys, ruler, 30), [
    { from: 0, to: 90, motion: 'linear', seconds: 3, distance: 300, speed: 100, unit: 'mm/s', set: 100 },
    { from: 90, to: 120, motion: 'joint', seconds: 1, distance: 20, speed: 20, unit: '°/s', set: null },
  ])
})

test('speeds are kept on resave, cleared with null, and dropped when the motion changes', () => {
  const keys = [{ frame: 0, angles: [0] }, { frame: 30, angles: [1], motion: 'linear', speed: 80 }]
  assert.equal(saveKeyframe(keys, { frame: 30, angles: [2] })[1].speed, 80)
  assert.equal(saveKeyframe(keys, { frame: 30, angles: [2], motion: 'joint' })[1].speed, undefined)
  assert.equal(setKeyframeSpeed(keys, 30, null)[1].speed, undefined)
  assert.equal(setKeyframeSpeed(keys, 30, 120)[1].speed, 120)
  assert.equal(setKeyframeMotion(keys, 30, 'joint')[1].speed, undefined)
  assert.equal(setKeyframeMotion(keys, 30, 'linear')[1].speed, 80)
})
