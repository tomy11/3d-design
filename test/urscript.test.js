import assert from 'node:assert/strict'
import { test } from 'node:test'
import { peakJointSpeed, rotationVector, taughtUrscript } from '../src/urscript.js'

const near = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-9, actual + ' vs ' + expected))

test('rotationVector turns ZYX Euler degrees into an axis times angle in radians', () => {
  near(rotationVector([0, 0, 0]), [0, 0, 0])
  near(rotationVector([180, 0, 0]), [Math.PI, 0, 0])
  near(rotationVector([0, 0, 90]), [0, 0, Math.PI / 2])
  near(rotationVector([0, -45, 0]), [0, -Math.PI / 4, 0])
  // Rz(90) · Rx(90): a third of a turn about (1, 1, 1).
  const expected = 2 * Math.PI / 3 / Math.sqrt(3)
  near(rotationVector([90, 0, 90]), [expected, expected, expected])
})

const keys = [
  { frame: 0, angles: [0, -90, 90, -90, -90, 0] },
  { frame: 60, angles: [30, -90, 90, -90, -90, 0] },
  { frame: 105, angles: [30, -80, 80, -90, -90, 0], motion: 'linear', speed: 200 },
  { frame: 135, angles: [0, -80, 80, -90, -90, 0], motion: 'linear' },
]
const tcpAt = (angles) => ({ position: [angles[0] * 10, -200, 500], rotation: [180, 0, 0] })

// Plays each move with the workbench's easing.
const sampler = (list) => (frame) => {
  const next = list.findIndex((key) => key.frame > frame)
  if (next < 1) return (next < 0 ? list.at(-1) : list[0]).angles
  const [a, b] = [list[next - 1], list[next]]
  const t = (frame - a.frame) / (b.frame - a.frame)
  return a.angles.map((angle, index) => angle + (b.angles[index] - angle) * t * t * (3 - 2 * t))
}
const sample = sampler(keys)

test('taughtUrscript writes one timed move per pose, linear moves as movel', () => {
  const { script, moves, cycle_s, warnings } = taughtUrscript({ keys, fps: 30, tcpAt, sample, clearance: { hits: [] }, exported: new Date('2026-12-01T00:00:00Z') })
  assert.equal(moves, 3)
  assert.equal(cycle_s, 4.5)
  assert.deepEqual(warnings, [])
  assert.match(script, /^def assembly_lab_program\(\):\n/)
  assert.match(script, /exported 2026-12-01/)
  assert.match(script, /set_tcp\(p\[0, 0, 0, 0, 0, 0\]\)/)
  assert.match(script, /movej\(\[0\.000000, -1\.570796, 1\.570796, -1\.570796, -1\.570796, 0\.000000\], a=0\.8, v=0\.5\)/)
  assert.match(script, /movej\(\[0\.523599, -1\.570796, [^\]]+\], t=2\.000\)/)
  assert.match(script, /movel\(\[0\.523599, -1\.396263, [^\]]+\], t=1\.500\)/)
  assert.match(script, /linear move, 1\.500 s, timed at 200 mm\/s/)
  assert.match(script, /# TCP p\[0\.30000, -0\.20000, 0\.50000, 3\.14159, 0\.00000, 0\.00000\]/)
  assert.match(script, /\nend\n$/)
  assert.equal(script.match(/\n {2}move[jl]\(/g).length, 4)
})

test('a linear move whose line failed is exported as the joint move it plays as', () => {
  const { script, warnings } = taughtUrscript({ keys, segments: [{ to: 105, status: 'linear' }, { to: 135, status: 'flip' }], fps: 30, tcpAt, sample, clearance: { hits: [] } })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /frame 135 turns the arm into another configuration/)
  assert.match(script, /frame 135 \(4\.50 s\): joint move/)
  assert.equal(script.match(/movel\(/g).length, 1)
})

test('taughtUrscript needs two poses', () => {
  assert.throws(() => taughtUrscript({ keys: keys.slice(0, 1), fps: 30, tcpAt }), /at least two poses/)
})

test('a move faster than the arm can turn is exported with a warning and the time it needs', () => {
  const fast = [{ frame: 0, angles: [0, -90, 90, -90, -90, 0] }, { frame: 30, angles: [100, -90, 90, -90, -90, 0] }]
  const peak = peakJointSpeed(sampler(fast), 0, 30, 30)
  // The easing peaks at 1.5 times the average speed.
  assert.equal(peak.joint, 'J1')
  assert.ok(peak.speed > 149 && peak.speed <= 150)
  const { script, warnings } = taughtUrscript({ keys: fast, fps: 30, tcpAt, sample: sampler(fast), clearance: { hits: [] } })
  assert.deepEqual(warnings, ['The move into frame 30 reaches 150 deg/s on J1, over the UR10e limit of 120 deg/s. Give it at least 1.3 s.'])
  assert.match(script, /# WARNING: this move reaches 150 deg\/s on J1/)
  // The same turn on a wrist joint is within its higher limit.
  const wrist = [{ frame: 0, angles: [0, 0, 0, 0, 0, 0] }, { frame: 30, angles: [0, 0, 0, 0, 0, 100] }]
  assert.deepEqual(taughtUrscript({ keys: wrist, fps: 30, tcpAt, sample: sampler(wrist), clearance: { hits: [] } }).warnings, [])
})

test('collisions found in the program are written into the result and the file', () => {
  const { script, warnings, collision_check } = taughtUrscript({ keys, fps: 30, tcpAt, sample, clearance: { hits: [{ from: 30, to: 45, what: 'Wrist 1', with: 'Floor' }] } })
  assert.deepEqual(collision_check, { status: 'collisions', count: 1, ranges: [{ what: 'Wrist 1', with: 'Floor', from_s: 1, to_s: 1.5 }] })
  assert.deepEqual(warnings, ['Wrist 1 hits Floor from 1.00 s to 1.50 s.'])
  assert.match(script, /# WARNING: Wrist 1 hits Floor from 1\.00 s to 1\.50 s\./)
})

test('an export says whether the collision check passed or could not run', () => {
  const clear = taughtUrscript({ keys, fps: 30, tcpAt, sample, clearance: { hits: [] } })
  assert.deepEqual([clear.collision_check, clear.warnings], [{ status: 'clear', count: 0, ranges: [] }, []])
  assert.match(clear.script, /# Assembly Lab found no collisions/)
  const failed = taughtUrscript({ keys, fps: 30, tcpAt, sample, clearance: { error: 'Broken\nmesh.' } })
  assert.deepEqual(failed.collision_check, { status: 'unavailable', count: 0, ranges: [], reason: 'Broken\nmesh.' })
  assert.match(failed.script, /# WARNING: The program was not checked for collisions\. Broken mesh\.\n/)
  assert.doesNotMatch(failed.script, /found no collisions/)
  assert.equal(taughtUrscript({ keys, fps: 30, tcpAt, sample }).collision_check.status, 'unavailable')
})
