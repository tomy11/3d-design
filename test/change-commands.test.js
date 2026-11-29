import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createChangeCommands, planChanges } from '../src/change-commands.js'
import { adapterDefaults } from '../src/adapter-spec.js'

const joints = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'].map((joint, index) => ({ joint, limit: index === 2 ? 160 : 360 }))
const options = { joints, teachEnd: 120 }
const start = { workspace: 'inspect', frame: 30, pose: [0, -70, 104, -60, 75, 15], overrides: {}, taught: [], adapter: adapterDefaults }

// A stand-in workbench: the project state, what is on screen and one undo history.
function workbench({ build } = {}) {
  const state = { ...start, revision: 7, busy: false, undo: [] }
  const screen = { preview: null, played: null, cleared: 0 }
  const commands = createChangeCommands({
    ...options, fps: 30, wait: 50,
    read: () => state,
    effects: {
      buildAdapter: build ?? (async () => ({ positions: new Float32Array([0, 0, 0, 0.11, 0.012, 0.11]) })),
      show: (job) => { screen.preview = job },
      clear: () => { screen.preview = null; screen.cleared++ },
      commit: (job) => {
        const { plan } = job
        state.undo.push(plan)
        if (plan.adapter) state.adapter = plan.adapter.after
        if (plan.taught) state.taught = plan.taught.after
        if (plan.view) Object.assign(state, plan.view, { pose: plan.pose })
        state.revision++
        screen.preview = null
        return 'MCP changes'
      },
      play: (keys) => { screen.played = keys },
      tcpAt: (angles) => ({ position: [angles[0], 0, 0], rotation: [0, 0, 0] }),
    },
  })
  return { state, screen, commands }
}

test('planChanges follows a batch step by step: joints, save, joints, save', () => {
  const plan = planChanges([
    { type: 'joint_angles', angles: { J1: 10 } },
    { type: 'save_pose', frame: 0 },
    { type: 'joint_angles', angles: { J1: 40, J2: -90 } },
    { type: 'save_pose', frame: 90 },
  ], start, options)
  assert.deepEqual(plan.taught.after.map((key) => [key.frame, key.angles[0], key.angles[1]]), [[0, 10, -70], [90, 40, -90]])
  assert.deepEqual(plan.view, { workspace: 'teach', frame: 90, overrides: {} })
  assert.equal(plan.adapter, null)
  assert.equal(plan.summary.length, 4)
})

test('planChanges names the first bad change and refuses saving outside Teach mode', () => {
  assert.throws(() => planChanges([{ type: 'joint_angles', angles: { J1: 1 } }, { type: 'joint_angles', angles: { J3: 500 } }], start, options),
    { code: 'INVALID_ANGLES', message: /^changes\[1\]: J3/ })
  assert.throws(() => planChanges([{ type: 'save_pose' }], start, options), { code: 'NOT_IN_TEACH_MODE' })
  assert.throws(() => planChanges([{ type: 'adapter_dimensions', dimensions: { pitch: 200 } }], start, options), { code: 'INVALID_DIMENSIONS' })
  assert.throws(() => planChanges([{ type: 'adapter_dimensions', dimensions: { colour: 1 } }], start, options), { code: 'INVALID_DIMENSIONS' })
  assert.throws(() => planChanges([], start, options), { code: 'INVALID_CHANGES' })
  assert.throws(() => planChanges([{ type: 'explode' }], start, options), { code: 'INVALID_CHANGES' })
})

test('preview_changes shows the result without changing the project, and apply_changes commits it once', async () => {
  const { state, screen, commands } = workbench()
  const preview = await commands.preview_changes({ expected_revision: 7, changes: [
    { type: 'adapter_dimensions', dimensions: { diameter: 120 } },
    { type: 'joint_angles', angles: { J1: 25 } },
    { type: 'save_pose', frame: 60 },
  ] })
  assert.equal(preview.status, 'ready')
  assert.deepEqual(preview.adapter.size_mm, [110, 12, 110])
  assert.equal(preview.robot.tcp.position_mm[0], 25)
  assert.deepEqual(preview.robot.taught_frames, [60])
  assert.equal(screen.preview.id, preview.preview_id)
  assert.equal(state.revision, 7)
  assert.equal(state.adapter.diameter, adapterDefaults.diameter)

  const applied = commands.apply_changes({ expected_revision: 7, preview_id: preview.preview_id })
  assert.equal(applied.revision, 8)
  assert.equal(state.undo.length, 1, 'one undo step for the whole batch')
  assert.equal(state.adapter.diameter, 120)
  assert.deepEqual(state.taught.map((key) => key.frame), [60])
  assert.throws(() => commands.apply_changes({ expected_revision: 8, preview_id: preview.preview_id }), { code: 'PREVIEW_ALREADY_APPLIED' })
})

test('an edit after the preview makes it stale, and a newer preview replaces an older one', async () => {
  const { state, commands } = workbench()
  const first = await commands.preview_changes({ expected_revision: 7, changes: [{ type: 'joint_angles', angles: { J1: 5 } }] })
  const second = await commands.preview_changes({ expected_revision: 7, changes: [{ type: 'joint_angles', angles: { J1: 6 } }] })
  assert.equal((await commands.get_job({ job_id: first.job_id })).status, 'replaced')
  assert.throws(() => commands.apply_changes({ expected_revision: 7, preview_id: first.preview_id }), { code: 'PREVIEW_DISCARDED' })
  state.revision = 8
  assert.equal((await commands.get_job({ job_id: second.job_id })).status, 'stale')
  assert.throws(() => commands.apply_changes({ expected_revision: 8, preview_id: second.preview_id }), { code: 'PREVIEW_STALE' })
  assert.throws(() => commands.apply_changes({ expected_revision: 7, preview_id: second.preview_id }), { code: 'REVISION_CONFLICT' })
  assert.throws(() => commands.apply_changes({ expected_revision: 8, preview_id: 'preview-99' }), { code: 'PREVIEW_NOT_FOUND' })
})

test('a bad change in a batch is refused with the project revision, and nothing is shown', async () => {
  const { screen, commands } = workbench()
  await assert.rejects(commands.preview_changes({ expected_revision: 7, changes: [{ type: 'save_pose' }] }), { code: 'NOT_IN_TEACH_MODE', revision: 7 })
  assert.equal(screen.preview, null)
})

test('a slow build returns a running job that get_job later reports ready', async () => {
  let finish
  const { commands, screen } = workbench({ build: () => new Promise((resolve) => { finish = resolve }) })
  const job = await commands.preview_changes({ expected_revision: 7, changes: [{ type: 'adapter_dimensions', dimensions: { count: 6 } }] })
  assert.equal(job.status, 'running')
  assert.equal(screen.preview, null)
  assert.throws(() => commands.apply_changes({ expected_revision: 7, preview_id: job.preview_id }), { code: 'PREVIEW_NOT_READY' })
  finish({ positions: new Float32Array([0, 0, 0]) })
  assert.equal((await commands.get_job({ job_id: job.job_id })).status, 'ready')
  assert.equal(screen.preview.id, job.preview_id)
})

test('a failed build is reported by the job and cannot be applied', async () => {
  const { commands } = workbench({ build: async () => { throw new Error('bad wire') } })
  const job = await commands.preview_changes({ expected_revision: 7, changes: [{ type: 'adapter_dimensions', dimensions: { count: 6 } }] })
  assert.equal(job.status, 'failed')
  assert.equal(job.error.code, 'BUILD_FAILED')
  assert.throws(() => commands.apply_changes({ expected_revision: 7, preview_id: job.preview_id }), { code: 'PREVIEW_FAILED' })
})

test('preview_motion plays a preview program or the project program, and needs two poses', async () => {
  const { state, screen, commands } = workbench()
  assert.throws(() => commands.preview_motion({}), { code: 'NOT_ENOUGH_POSES' })
  const preview = await commands.preview_changes({ expected_revision: 7, changes: [
    { type: 'joint_angles', angles: { J1: 0 } }, { type: 'save_pose', frame: 0 },
    { type: 'joint_angles', angles: { J1: 90 } }, { type: 'save_pose', frame: 120 },
  ] })
  const motion = commands.preview_motion({ preview_id: preview.preview_id })
  assert.equal(motion.source, 'preview')
  assert.deepEqual(motion.keyframes.map((key) => [key.frame, key.time_s, key.joints.J1]), [[0, 0, 0], [120, 4, 90]])
  assert.equal(screen.played.length, 2)
  assert.equal(state.taught.length, 0, 'playing a preview changes nothing')

  state.taught = [{ frame: 0, angles: start.pose }, { frame: 30, angles: start.pose }]
  const project = commands.preview_motion({})
  assert.equal(project.source, 'project')
  assert.equal(screen.cleared, 1, 'playing the project motion takes the preview off screen')
  assert.throws(() => commands.preview_motion({ preview_id: preview.preview_id }), { code: 'PREVIEW_NOT_SHOWN' })
})
