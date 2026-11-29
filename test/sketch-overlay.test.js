import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { closesOutline, fromSketch, sketchFrame, toSketch } from '../src/sketch-overlay.js'

test('sketch points map to each plane the way extrude profiles do', () => {
  // XY: width along X, height along Y. XZ: width along X, height along Z. YZ: width along Y, height along Z.
  const cases = { XY: [0.03, 0.05, 0.01], XZ: [0.03, 0.02, 0.04], YZ: [0.01, 0.05, 0.04] }
  for (const [plane, expected] of Object.entries(cases)) {
    const frame = sketchFrame(plane, [10, 20, 10])
    const point = fromSketch([plane === 'YZ' ? 30 : 20, 30], frame)
    assert.deepEqual(point.toArray().map((value) => Math.round(value * 1e6) / 1e6), expected, plane)
    assert.deepEqual(toSketch(point, frame), [plane === 'YZ' ? 30 : 20, 30], plane)
  }
  assert.equal(sketchFrame('XY', [0, 0, 0]).view, 'front')
  assert.equal(sketchFrame('XZ', [0, 0, 0]).view, 'top')
  assert.equal(sketchFrame('YZ', [0, 0, 0]).view, 'right')
})

test('toSketch rounds to the snap step and ignores the offset along the normal', () => {
  const frame = sketchFrame('XY', [0, 0, 10])
  assert.deepEqual(toSketch(new T.Vector3(0.0123, -0.0071, 0.5), frame), [12, -7])
  assert.deepEqual(toSketch(new T.Vector3(0.0123, -0.0071, 0.01), frame, 5), [10, -5])
})

test('an outline closes on its first corner once it has three', () => {
  assert.equal(closesOutline([[0, 0], [10, 0]], [0, 0], 2), false)
  assert.equal(closesOutline([[0, 0], [10, 0], [10, 10]], [1, 1], 2), true)
  assert.equal(closesOutline([[0, 0], [10, 0], [10, 10]], [5, 5], 2), false)
})
