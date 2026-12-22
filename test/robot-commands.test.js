import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRobotCommands } from '../src/robot-commands.js'
import { createRequestLog } from '../src/mcp-requests.js'
import { changeMove, moveTimings, retimeKeys, saveKeyframe } from '../src/motion.js'

const joints = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'].map((joint, index) => ({ joint, limit: index === 2 ? 160 : 360 }))

const measure = (previous, key) => ({ mm: Math.abs(key.angles[0] - previous.angles[0]), deg: Math.max(...key.angles.map((angle, index) => Math.abs(angle - previous.angles[index]))) })

// A tiny stand-in for the workbench: a pose, taught keyframes and an undo history.
function workbench() {
  const state = { revision: 4, workspace: 'inspect', frame: 0, pose: [0, -70, 104, -60, 75, 15], taught: [], teachLength: 120, undo: [], redo: [], busy: false }
  const record = (change) => { state.undo.push(change); state.redo = []; state.revision++ }
  const commands = createRobotCommands({
    joints, teachEnd: 120,
    read: () => ({ ...state, poseCount: state.taught.length, canUndo: state.undo.length > 0, canRedo: state.redo.length > 0 }),
    effects: {
      script: () => ({ script: 'def p():\nend\n', moves: state.taught.length - 1, cycle_s: 1, collision_check: { status: 'clear', count: 0, ranges: [] }, warnings: [] }),
      writeScript: async (script, revision) => ({ path: '/exports/ur10e-taught-program-r' + revision + '.script', bytes: script.length }),
      setPose(angles) { record({ label: 'joint angles', before: { pose: state.pose, workspace: state.workspace }, after: { pose: angles, workspace: 'teach' } }); state.pose = angles; state.workspace = 'teach'; state.frame = 0 },
      savePose(frame, motion) { if (state.full) return null; const before = state.taught; state.taught = saveKeyframe(before, { frame, angles: state.pose, motion }); state.frame = frame; record({ label: 'taught pose', before: { taught: before }, after: { taught: state.taught } }); return frame },
      undo() { const change = state.undo.pop(); state.redo.push(change); Object.assign(state, change.before); state.revision++; return change.label },
      redo() { const change = state.redo.pop(); state.undo.push(change); Object.assign(state, change.after); state.revision++; return change.label },
      tcpAt: (angles) => ({ position: [angles[0], 0, 0], rotation: [0, 0, 0] }),
      // Distances: J1 degrees as mm along X, and the largest joint change.
      setMove(frame, { motion, speed }) {
        const before = state.taught
        const { keys, error } = changeMove(before, frame, { motion, speed })
        if (error) return { error }
        const timed = retimeKeys(keys, measure, 30)
        if (timed.at(-1).frame > 1800) return { error: 'too long' }
        state.taught = timed
        state.teachLength = Math.max(state.teachLength, Math.ceil(timed.at(-1).frame / 30) * 30)
        record({ label: motion ? motion + ' move' : 'move speed', before: { taught: before }, after: { taught: timed } })
        return { segment: motion === 'linear' ? { from: 0, to: frame, status: 'unreachable', frame: 20, short_mm: 4.2, length_mm: 300 } : null }
      },
      setLength(frames) {
        if (frames < (state.taught.at(-1)?.frame ?? 0)) return 'cuts off a pose'
        state.teachLength = frames
        record({ label: 'program length', before: {}, after: {} })
        return null
      },
      timings: () => moveTimings(state.taught, measure, 30),
    },
  })
  return { state, commands }
}

test('set_joint_angles changes only the named joints, opens Teach mode and returns the pose', () => {
  const { state, commands } = workbench()
  const body = commands.set_joint_angles({ expected_revision: 4, angles: { J1: 30, J3: -20 } })
  assert.deepEqual(state.pose, [30, -70, -20, -60, 75, 15])
  assert.equal(body.workspace, 'teach')
  assert.equal(body.revision, 5)
  assert.deepEqual(body.joints.map((joint) => joint.angle_deg), [30, -70, -20, -60, 75, 15])
  assert.deepEqual(body.tcp.position_mm, [30, 0, 0])
})

test('set_joint_angles refuses stale revisions, unknown joints and angles past the limits, changing nothing', () => {
  const { state, commands } = workbench()
  const before = [...state.pose]
  assert.throws(() => commands.set_joint_angles({ expected_revision: 3, angles: { J1: 1 } }), { code: 'REVISION_CONFLICT', revision: 4 })
  assert.throws(() => commands.set_joint_angles({ expected_revision: 4, angles: { J7: 1 } }), { code: 'INVALID_ANGLES' })
  assert.throws(() => commands.set_joint_angles({ expected_revision: 4, angles: { J3: 170 } }), { code: 'INVALID_ANGLES', message: /-160 and 160/ })
  assert.throws(() => commands.set_joint_angles({ expected_revision: 4, angles: { J1: 1, J2: 'x' } }), { code: 'INVALID_ANGLES' })
  assert.throws(() => commands.set_joint_angles({ expected_revision: 4, angles: {} }), { code: 'INVALID_ANGLES' })
  assert.throws(() => commands.set_joint_angles({ expected_revision: 4, angles: [1, 2] }), { code: 'INVALID_ANGLES' })
  assert.deepEqual(state.pose, before)
  assert.equal(state.revision, 4)
  state.busy = true
  assert.throws(() => commands.set_joint_angles({ expected_revision: 4, angles: { J1: 1 } }), { code: 'WORKBENCH_BUSY' })
})

test('save_pose needs Teach mode and a valid frame, then saves the shown pose', () => {
  const { state, commands } = workbench()
  assert.throws(() => commands.save_pose({ expected_revision: 4, frame: 10 }), { code: 'NOT_IN_TEACH_MODE' })
  commands.set_joint_angles({ expected_revision: 4, angles: { J2: -80 } })
  assert.throws(() => commands.save_pose({ expected_revision: 5, frame: 121 }), { code: 'INVALID_FRAME' })
  assert.throws(() => commands.save_pose({ expected_revision: 5, frame: 1.5 }), { code: 'INVALID_FRAME' })
  const body = commands.save_pose({ expected_revision: 5, frame: 60 })
  assert.equal(body.frame, 60)
  assert.equal(body.pose_count, 1)
  assert.equal(body.revision, 6)
  assert.equal(body.joints[1].angle_deg, -80)
  assert.equal(commands.save_pose({ expected_revision: 6 }).frame, 60, 'defaults to the playhead')
})

test('undo and redo walk the history and report what changed', () => {
  const { state, commands } = workbench()
  assert.throws(() => commands.undo({ expected_revision: 4 }), { code: 'NOTHING_TO_UNDO' })
  commands.set_joint_angles({ expected_revision: 4, angles: { J1: 45 } })
  const undone = commands.undo({ expected_revision: 5 })
  assert.deepEqual(undone, { revision: 6, undone: 'joint angles', can_undo: false, can_redo: true })
  assert.equal(state.pose[0], 0)
  assert.equal(state.workspace, 'inspect')
  assert.throws(() => commands.redo({ expected_revision: 5 }), { code: 'REVISION_CONFLICT' })
  assert.equal(commands.redo({ expected_revision: 6 }).redone, 'joint angles')
  assert.equal(state.pose[0], 45)
  assert.throws(() => commands.redo({ expected_revision: 7 }), { code: 'NOTHING_TO_REDO' })
})

test('a repeated request_id returns the first reply without editing again', async () => {
  const once = createRequestLog()
  let runs = 0
  const edit = () => { runs++; return { revision: 10 + runs } }
  const first = await once('save_pose', { request_id: 'a', frame: 3, expected_revision: 9 }, edit)
  const again = await once('save_pose', { expected_revision: 9, frame: 3, request_id: 'a' }, edit)
  assert.equal(runs, 1)
  assert.deepEqual(again, first)
  await assert.rejects(once('save_pose', { request_id: 'a', frame: 4, expected_revision: 9 }, edit), { code: 'REQUEST_ID_REUSED' })
  await assert.rejects(once('set_joint_angles', { request_id: 'a', frame: 3, expected_revision: 9 }, edit), { code: 'REQUEST_ID_REUSED' })
  await once('save_pose', { frame: 3 }, edit)
  await once('save_pose', { frame: 3 }, edit)
  assert.equal(runs, 3, 'calls without an ID always run')
  await assert.rejects(once('undo', { request_id: '' }, edit), { code: 'INVALID_REQUEST_ID' })
})

test('nested arguments in any key order count as the same request', async () => {
  const once = createRequestLog()
  let runs = 0
  await once('set_joint_angles', { request_id: 'b', angles: { J1: 1, J2: 2 } }, () => ({ runs: ++runs }))
  await once('set_joint_angles', { request_id: 'b', angles: { J2: 2, J1: 1 } }, () => ({ runs: ++runs }))
  assert.equal(runs, 1)
  await assert.rejects(once('set_joint_angles', { request_id: 'b', angles: { J1: 1, J2: 3 } }, () => ({ runs: ++runs })), { code: 'REQUEST_ID_REUSED' })
})

test('a failed edit is forgotten, so the same request can be retried', async () => {
  const once = createRequestLog()
  let fail = true
  await assert.rejects(once('undo', { request_id: 'c' }, () => { if (fail) throw Object.assign(new Error('busy'), { code: 'WORKBENCH_BUSY' }); return { ok: 1 } }), { code: 'WORKBENCH_BUSY' })
  fail = false
  assert.deepEqual(await once('undo', { request_id: 'c' }, () => ({ ok: 1 })), { ok: 1 })
})

test('save_pose can save a linear move, and set_keyframe_motion switches an existing keyframe', () => {
  const { state, commands } = workbench()
  const first = commands.set_joint_angles({ expected_revision: 4, angles: { J1: 10 } })
  const a = commands.save_pose({ expected_revision: first.revision, frame: 0 })
  assert.equal(a.motion, 'joint')
  const moved = commands.set_joint_angles({ expected_revision: a.revision, angles: { J1: 40 } })
  const b = commands.save_pose({ expected_revision: moved.revision, frame: 60, motion: 'linear' })
  assert.equal(b.motion, 'linear')
  assert.equal(state.taught[1].motion, 'linear')
  assert.throws(() => commands.save_pose({ expected_revision: b.revision, frame: 90, motion: 'arc' }), { code: 'INVALID_MOTION' })
  const joint = commands.set_keyframe_motion({ expected_revision: b.revision, frame: 60, motion: 'joint' })
  assert.equal(state.taught[1].motion, undefined)
  assert.equal(joint.line, undefined)
  const linear = commands.set_keyframe_motion({ expected_revision: joint.revision, frame: 60, motion: 'linear' })
  assert.deepEqual(linear.line, { from: 0, to: 60, status: 'unreachable', length_mm: 300, frame: 20, short_mm: 4.2 })
  assert.throws(() => commands.set_keyframe_motion({ expected_revision: linear.revision, frame: 30, motion: 'linear' }), { code: 'KEYFRAME_NOT_FOUND' })
  assert.throws(() => commands.set_keyframe_motion({ expected_revision: linear.revision, frame: 0, motion: 'linear' }), { code: 'INVALID_FRAME' })
})

test('set_keyframe_motion can set a move speed, which retimes the poses after it', () => {
  const { state, commands } = workbench()
  let rev = commands.set_joint_angles({ expected_revision: 4, angles: { J1: 0 } }).revision
  rev = commands.save_pose({ expected_revision: rev, frame: 0 }).revision
  rev = commands.set_joint_angles({ expected_revision: rev, angles: { J1: 90 } }).revision
  rev = commands.save_pose({ expected_revision: rev, frame: 30, motion: 'linear' }).revision
  // 90 mm at 15 mm/s takes 6 s: the pose moves to frame 180 and the program grows to 6 s.
  const timed = commands.set_keyframe_motion({ expected_revision: rev, frame: 30, speed: 15 })
  assert.equal(timed.frame, 180)
  assert.deepEqual(timed.move, { from: 0, to: 180, seconds: 6, average_speed: 15, unit: 'mm/s', speed_set: 15 })
  assert.equal(timed.program_length_s, 6)
  assert.equal(state.taught[1].speed, 15)
  assert.throws(() => commands.set_keyframe_motion({ expected_revision: timed.revision, frame: 180, speed: 'fast' }), { code: 'INVALID_SPEED' })
  assert.throws(() => commands.set_keyframe_motion({ expected_revision: timed.revision, frame: 180 }), { code: 'INVALID_MOTION' })
})

test('save_pose reports an error when the program would run too long, saving nothing', () => {
  const { state, commands } = workbench()
  const { revision } = commands.set_joint_angles({ expected_revision: 4, angles: { J1: 10 } })
  state.full = true
  assert.throws(() => commands.save_pose({ expected_revision: revision, frame: 30 }), { code: 'PROGRAM_TOO_LONG', revision })
  assert.deepEqual([state.taught, state.revision], [[], revision])
})

test('set_keyframe_motion applies motion and speed as one edit, or changes nothing', () => {
  const { state, commands } = workbench()
  state.taught = [{ frame: 0, angles: [0, 0, 0, 0, 0, 0] }, { frame: 30, angles: [90, 0, 0, 0, 0, 0] }]
  const before = state.taught
  // Too fast for a linear move, and slow enough to run past the longest program.
  for (const speed of [99999, 1]) {
    assert.throws(() => commands.set_keyframe_motion({ expected_revision: 4, frame: 30, motion: 'linear', speed }), { code: 'INVALID_SPEED' })
    assert.equal(state.taught, before)
    assert.deepEqual([state.revision, state.undo.length], [4, 0])
  }
  // 1000 is past the joint limit but fine for the linear move it becomes.
  const done = commands.set_keyframe_motion({ expected_revision: 4, frame: 30, motion: 'linear', speed: 1000 })
  assert.deepEqual([done.revision, done.motion, done.move.speed_set, state.undo.length], [5, 'linear', 1000, 1])
  commands.undo({ expected_revision: 5 })
  assert.equal(state.taught, before)
})

test('set_program_length changes the length but never cuts off a pose', () => {
  const { state, commands } = workbench()
  let rev = commands.set_joint_angles({ expected_revision: 4, angles: { J1: 5 } }).revision
  rev = commands.save_pose({ expected_revision: rev, frame: 90 }).revision
  const longer = commands.set_program_length({ expected_revision: rev, seconds: 20 })
  assert.deepEqual([longer.program_length_s, longer.last_pose_s, state.teachLength], [20, 3, 600])
  assert.throws(() => commands.set_program_length({ expected_revision: longer.revision, seconds: 2 }), { code: 'INVALID_LENGTH', message: 'cuts off a pose' })
  assert.throws(() => commands.set_program_length({ expected_revision: longer.revision, seconds: 'long' }), { code: 'INVALID_LENGTH' })
})

test('export_urscript needs two poses and writes the script for the revision read', async () => {
  const { state, commands } = workbench()
  await assert.rejects(commands.export_urscript({ expected_revision: 4 }), (error) => error.code === 'NOT_ENOUGH_POSES')
  await assert.rejects(commands.export_urscript({ expected_revision: 3 }), (error) => error.code === 'REVISION_CONFLICT')
  state.taught = [{ frame: 0, angles: [0, 0, 0, 0, 0, 0] }, { frame: 30, angles: [10, 0, 0, 0, 0, 0] }]
  const written = await commands.export_urscript({ expected_revision: 4 })
  assert.deepEqual({ ...written, script: undefined }, { revision: 4, path: '/exports/ur10e-taught-program-r4.script', bytes: 13, moves: 1, cycle_s: 1, collision_check: { status: 'clear', count: 0, ranges: [] }, warnings: [], script: undefined })
  assert.equal(written.script, 'def p():\nend\n')
})
