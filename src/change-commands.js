import { adapterFields, validateAdapter } from './adapter-spec.js'
import { boundingSize } from './part-commands.js'
import { CommandError } from './robot-commands.js'
import { describeStep, validateFeatures } from './feature-spec.js'
import { saveKeyframe } from './motion.js'

// Preview a batch of edits before applying them. preview_changes checks the whole batch, builds
// what needs building in a job and shows the result without changing the project; apply_changes
// then commits that exact result as one Undo step. Any edit to the project makes a preview stale.

const dimensionKeys = new Set(adapterFields.map(({ id }) => id))
const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const keep = 20
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Works out what a batch of changes does, step by step, from the project state. Throws a
// CommandError naming the first change that cannot be applied; changes nothing itself.
// state: { workspace, frame, pose, overrides, taught, adapter, features }.
// teachEnd is the program's length, where poses may be saved; retime(keys) times keyframes that have a
// speed (see motion.js retimeKeys), which may lengthen the program up to maxEnd frames.
export function planChanges(changes, state, { joints, teachEnd, maxEnd = teachEnd, retime = (keys) => keys }) {
  const names = joints.map(({ joint }) => joint)
  if (!Array.isArray(changes) || !changes.length || changes.length > 50) {
    throw new CommandError('INVALID_CHANGES', 'changes must be a list of 1 to 50 changes.')
  }
  let adapter = state.adapter
  let features = state.features
  let taught = state.taught
  let pose = [...state.pose]
  let view = { workspace: state.workspace, frame: state.frame, overrides: state.overrides }
  let robot = false
  const summary = []

  changes.forEach((change, index) => {
    const bad = (code, message) => new CommandError(code, 'changes[' + index + ']: ' + message)
    const type = change?.type
    // A project may have no part of a kind: state.adapter or state.features is null then.
    if (type === 'adapter_dimensions' && !adapter) throw bad('PART_NOT_FOUND', 'The project has no flange adapter part.')
    if (type === 'part_steps' && !features) throw bad('PART_NOT_FOUND', 'The project has no step-built part.')
    if (type === 'adapter_dimensions') {
      const patch = change.dimensions
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length || Object.keys(patch).some((key) => !dimensionKeys.has(key))) {
        throw bad('INVALID_DIMENSIONS', 'Provide dimensions using the supported field names.')
      }
      const next = { ...adapter, ...patch }
      const invalid = validateAdapter(next)
      if (invalid) throw bad('INVALID_DIMENSIONS', invalid)
      adapter = next
      summary.push('adapter ' + Object.entries(patch).map(([key, value]) => key + ' ' + value).join(', '))
    } else if (type === 'part_steps') {
      const next = { ...features, steps: change.steps }
      const problem = validateFeatures(next)
      if (problem) throw bad('INVALID_STEPS', problem.message)
      features = next
      summary.push('part steps (' + next.steps.length + ')')
    } else if (type === 'joint_angles') {
      const angles = change.angles
      if (!angles || typeof angles !== 'object' || Array.isArray(angles) || !Object.keys(angles).length) {
        throw bad('INVALID_ANGLES', 'Provide angles as an object such as {"J2": -80}.')
      }
      for (const [name, value] of Object.entries(angles)) {
        const at = names.indexOf(name)
        if (at < 0) throw bad('INVALID_ANGLES', 'Unknown joint ' + name + '. Use J1 to J6.')
        const { limit } = joints[at]
        if (!finite(value) || Math.abs(value) > limit) throw bad('INVALID_ANGLES', name + ' must be a number of degrees between ' + -limit + ' and ' + limit + '.')
      }
      pose = pose.map((angle, at) => angles[names[at]] ?? angle)
      const overrides = Object.fromEntries(pose.map((angle, at) => [at, angle]))
      view = view.workspace === 'teach' ? { ...view, overrides } : { workspace: 'teach', frame: 0, overrides }
      robot = true
      summary.push('joints ' + Object.entries(angles).map(([key, value]) => key + ' ' + value).join(', '))
    } else if (type === 'save_pose') {
      if (view.workspace !== 'teach') throw bad('NOT_IN_TEACH_MODE', 'Poses are saved in Teach mode. Put a joint_angles change first.')
      const at = change.frame ?? view.frame
      if (!Number.isInteger(at) || at < 0 || at > teachEnd) throw bad('INVALID_FRAME', 'frame must be a whole number from 0 to ' + teachEnd + '.')
      if (change.motion !== undefined && !['joint', 'linear'].includes(change.motion)) throw bad('INVALID_MOTION', 'motion must be joint or linear.')
      taught = saveKeyframe(taught, { frame: at, angles: [...pose], motion: change.motion })
      view = { ...view, frame: at, overrides: {} }
      robot = true
      summary.push((change.motion === 'linear' ? 'linear ' : '') + 'pose saved at frame ' + at)
    } else {
      throw bad('INVALID_CHANGES', 'type must be adapter_dimensions, part_steps, joint_angles or save_pose.')
    }
  })

  // Speeds may move saved poses; the playhead follows the last pose saved.
  if (taught !== state.taught) {
    const savedAt = view?.frame
    const index = taught.findIndex((key) => key.frame === savedAt)
    taught = retime(taught)
    if (taught.at(-1)?.frame > maxEnd) throw new CommandError('PROGRAM_TOO_LONG', 'With its speeds the program would run past ' + maxEnd + ' frames.')
    if (index >= 0 && view) view = { ...view, frame: taught[index].frame }
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  return {
    adapter: same(adapter, state.adapter) ? null : { before: state.adapter, after: adapter },
    features: same(features, state.features) ? null : { before: state.features, after: features },
    taught: same(taught, state.taught) ? null : { before: state.taught, after: taught },
    view: robot ? view : null,
    pose,
    summary,
  }
}

// read() returns { revision, workspace, frame, pose, overrides, taught, adapter, features, teachEnd, busy },
// teachEnd being the program's current length. The teachEnd option is the longest it may become.
// effects: { buildAdapter(dimensions) -> mesh, buildFeatures(spec) -> mesh, show(preview), clear(),
//   commit(preview) -> label, play(keys), tcpAt(angles), linearMoves(keys) -> segments }. Previews are { id, revision, plan, mesh, featureMesh }.
export function createChangeCommands({ joints, teachEnd, fps, read, effects, wait = 20000 }) {
  const names = joints.map(({ joint }) => joint)
  const jobs = new Map()
  let count = 0
  let shown = null

  function fail(code, message) {
    return new CommandError(code, message, read().revision)
  }

  function checkRevision(expected) {
    const { revision } = read()
    if (expected !== revision) throw new CommandError('REVISION_CONFLICT', 'The project has changed. Read it again and retry with its revision.', revision)
  }

  // A ready preview goes stale as soon as the project changes under it.
  function status(job) {
    if (job.status === 'ready' && job.revision !== read().revision) return 'stale'
    return job.status
  }

  function describe(job) {
    const state = status(job)
    const body = { job_id: job.id, preview_id: job.id, status: state, base_revision: job.revision, revision: read().revision, changes: job.plan.summary }
    if (job.error) body.error = job.error
    if (job.plan.adapter) {
      body.adapter = { dimensions: job.plan.adapter.after }
      if (job.mesh) body.adapter.size_mm = boundingSize(job.mesh.positions)
    }
    if (job.plan.features) {
      body.part = { steps: job.plan.features.after.steps.map((step, index) => ({ index: index + 1, id: step.id, type: step.type, summary: describeStep(step) })) }
      if (job.featureMesh) body.part.size_mm = boundingSize(job.featureMesh.positions)
      if (job.featureMesh?.volume !== undefined) body.part.volume_mm3 = Math.round(job.featureMesh.volume * 10) / 10
    }
    if (job.plan.view) {
      const tcp = effects.tcpAt(job.plan.pose)
      body.robot = {
        workspace: job.plan.view.workspace, frame: job.plan.view.frame,
        joints: names.map((joint, index) => ({ id: joint, angle_deg: job.plan.pose[index] })),
        tcp: { frame: 'tool0', reference_frame: 'robot_base', position_mm: tcp.position, rotation_deg: tcp.rotation, euler_order: 'ZYX' },
        taught_frames: (job.plan.taught?.after ?? read().taught).map((key) => key.frame),
      }
    }
    if (state === 'ready') body.next = 'Call apply_changes with this preview_id to keep it, or preview_motion to play its taught motion.'
    if (state === 'stale') body.next = 'The project changed after this preview. Call preview_changes again.'
    return body
  }

  function find(id) {
    const job = typeof id === 'string' ? jobs.get(id) : null
    if (!job) throw fail('PREVIEW_NOT_FOUND', 'No preview with that ID. Previews are dropped when another project opens.')
    return job
  }

  // Waits for a job up to the time limit, so most calls return the finished preview at once.
  async function settle(job) {
    await Promise.race([job.done, sleep(wait)])
    return describe(job)
  }

  async function preview_changes({ expected_revision, changes } = {}) {
    checkRevision(expected_revision)
    const state = read()
    if (state.busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    let plan
    try {
      plan = planChanges(changes, state, { joints, teachEnd: state.teachEnd ?? teachEnd, maxEnd: teachEnd, retime: effects.retime })
    } catch (error) {
      error.revision = state.revision
      throw error
    }
    for (const job of jobs.values()) if (job.status === 'running' || job.status === 'ready') job.status = 'replaced'
    const job = { id: 'preview-' + ++count, revision: state.revision, plan, status: 'running', mesh: null, featureMesh: null }
    jobs.set(job.id, job)
    if (jobs.size > keep) jobs.delete(jobs.keys().next().value)
    job.done = (async () => {
      try {
        if (plan.adapter) job.mesh = await effects.buildAdapter(plan.adapter.after)
      } catch (cause) {
        if (job.status === 'running') Object.assign(job, { status: 'failed', error: { code: 'BUILD_FAILED', message: 'Open CASCADE could not build the adapter. ' + (cause?.message ?? String(cause)) } })
        return
      }
      try {
        if (plan.features) job.featureMesh = await effects.buildFeatures(plan.features.after)
      } catch (cause) {
        if (job.status === 'running') Object.assign(job, { status: 'failed', error: { code: 'BUILD_FAILED', message: cause?.message ?? String(cause) } })
        return
      }
      if (job.status !== 'running') return
      if (job.revision !== read().revision) {
        Object.assign(job, { status: 'stale' })
        return
      }
      job.status = 'ready'
      shown = job
      effects.show(job)
    })()
    return settle(job)
  }

  async function get_job({ job_id } = {}) {
    const job = find(job_id)
    return job.status === 'running' ? settle(job) : describe(job)
  }

  function apply_changes({ expected_revision, preview_id } = {}) {
    checkRevision(expected_revision)
    const job = find(preview_id)
    const state = status(job)
    if (state === 'running') throw fail('PREVIEW_NOT_READY', 'The preview is still building. Call get_job until it is ready.')
    if (state === 'failed') throw fail('PREVIEW_FAILED', job.error.message)
    if (state === 'applied') throw fail('PREVIEW_ALREADY_APPLIED', 'This preview was already applied.')
    if (state === 'stale') throw fail('PREVIEW_STALE', 'The project changed after this preview. Call preview_changes again.')
    if (state !== 'ready' || shown !== job) throw fail('PREVIEW_DISCARDED', 'This preview was discarded or replaced. Call preview_changes again.')
    if (read().busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    const label = effects.commit(job)
    job.status = 'applied'
    shown = null
    const after = read()
    return { revision: after.revision, applied: job.id, undo_label: label, changes: job.plan.summary }
  }

  // Plays taught motion in Teach mode: a preview's when preview_id is given, else the project's.
  function preview_motion({ preview_id } = {}) {
    let keys
    if (preview_id !== undefined) {
      const job = find(preview_id)
      if (status(job) !== 'ready' || shown !== job) throw fail('PREVIEW_NOT_SHOWN', 'Only the preview on screen can be played. Call preview_changes again.')
      keys = job.plan.taught?.after ?? read().taught
    } else {
      discard()
      keys = read().taught
    }
    if (keys.length < 2) throw fail('NOT_ENOUGH_POSES', 'Motion needs at least two taught poses. Save more with save_pose.')
    effects.play(keys)
    const timings = effects.timings?.(keys)
    return {
      source: preview_id === undefined ? 'project' : 'preview', revision: read().revision,
      duration_s: (read().teachEnd ?? teachEnd) / fps, fps, cycle_s: Math.round((keys.at(-1).frame - keys[0].frame) / fps * 1000) / 1000,
      keyframes: keys.map((key, index) => {
        const tcp = effects.tcpAt(key.angles)
        const move = timings?.[index - 1]
        return {
          frame: key.frame, time_s: Math.round(key.frame / fps * 1000) / 1000,
          ...(index > 0 && { motion: key.motion ?? 'joint' }),
          ...(move && { move_s: Math.round(move.seconds * 1000) / 1000, average_speed: Math.round(move.speed * 10) / 10, speed_unit: move.unit, speed_set: move.set }),
          joints: Object.fromEntries(names.map((joint, index) => [joint, key.angles[index]])), tcp_position_mm: tcp.position,
        }
      }),
      // How each linear move went: status linear, or unreachable / flip with the frame, played as a joint move.
      linear_moves: effects.linearMoves?.(keys) ?? [],
      // Where the arm runs into itself or the floor, by frame and time.
      collisions: (effects.collisions?.(keys) ?? []).map((hit) => ({ ...hit, from_s: Math.round(hit.from / fps * 1000) / 1000, to_s: Math.round(hit.to / fps * 1000) / 1000 })),
    }
  }

  // Drops the preview on screen (from the workbench's Discard button or before another action).
  function discard() {
    if (!shown) return false
    if (shown.status === 'ready') shown.status = 'discarded'
    shown = null
    effects.clear()
    return true
  }

  // Another project opened: every preview belongs to the old one.
  function reset() {
    jobs.clear()
    shown = null
  }

  return { preview_changes, get_job, apply_changes, preview_motion, discard, reset, shownId: () => shown?.id ?? null }
}
