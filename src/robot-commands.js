// Robot teaching commands for MCP: set joint angles, save the pose as a keyframe, undo and redo.
// The workbench supplies read() and the effects; this module checks every argument and the
// revision first, so a call either applies fully or changes nothing.

export class CommandError extends Error {
  constructor(code, message, revision) {
    super(message)
    this.name = 'CommandError'
    this.code = code
    this.revision = revision
  }
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const round = (value) => Math.round(value * 1000) / 1000

// joints: [{ joint: 'J1', limit }]. teachEnd: the last frame of the taught timeline.
// read() returns { revision, workspace, frame, pose, poseCount, taught, teachLength, canUndo, canRedo, busy }.
// effects: { setPose(angles), savePose(frame, motion) -> landed frame, or null with nothing saved when the program would run too long, 
//   setMove(frame, { motion?, speed? }) -> { error } with nothing changed, or { segment } (the solved linear move or null) as one Undo step,
//   setLength(frames) -> error | null, timings() -> moveTimings,
//   undo(), redo(), tcpAt(angles) }; undo and redo
// return the label of the change they reverted, or null when there was nothing to revert.
export function createRobotCommands({ joints, teachEnd, read, effects }) {
  const names = joints.map(({ joint }) => joint)

  function fail(code, message) {
    return new CommandError(code, message, read().revision)
  }

  function checkRevision(expected) {
    const { revision } = read()
    if (expected !== revision) {
      throw new CommandError('REVISION_CONFLICT', 'The project has changed. Call get_robot_pose and retry with its revision.', revision)
    }
  }

  function poseBody(angles) {
    const { revision, workspace, frame } = read()
    const tcp = effects.tcpAt(angles)
    return {
      revision, workspace, frame,
      joints: names.map((joint, index) => ({ id: joint, angle_deg: angles[index] })),
      tcp: { frame: 'tool0', reference_frame: 'robot_base', position_mm: tcp.position, rotation_deg: tcp.rotation, euler_order: 'ZYX' },
    }
  }

  // angles: { J1: degrees, ... } with only the joints to change. The arm moves in Teach mode.
  function set_joint_angles({ expected_revision, angles } = {}) {
    checkRevision(expected_revision)
    if (!angles || typeof angles !== 'object' || Array.isArray(angles) || !Object.keys(angles).length) {
      throw fail('INVALID_ANGLES', 'Provide angles as an object such as {"J2": -80}, with only the joints to change.')
    }
    for (const [name, value] of Object.entries(angles)) {
      const index = names.indexOf(name)
      if (index < 0) throw fail('INVALID_ANGLES', 'Unknown joint ' + name + '. Use J1 to J6.')
      const { limit } = joints[index]
      if (!finite(value) || Math.abs(value) > limit) {
        throw fail('INVALID_ANGLES', name + ' must be a number of degrees between ' + -limit + ' and ' + limit + '.')
      }
    }
    if (read().busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    const next = read().pose.map((angle, index) => angles[names[index]] ?? angle)
    effects.setPose(next)
    return poseBody(next)
  }

  // Saves the pose shown in Teach mode as the keyframe at frame (the playhead when omitted). motion says
  // how the arm reaches it: 'joint' or 'linear'; when omitted a resaved keyframe keeps its motion.
  function save_pose({ expected_revision, frame, motion } = {}) {
    checkRevision(expected_revision)
    const state = read()
    if (state.workspace !== 'teach') {
      throw fail('NOT_IN_TEACH_MODE', 'Poses are saved in Teach mode. Call set_joint_angles first, which opens it.')
    }
    const at = frame ?? state.frame
    if (!Number.isInteger(at) || at < 0 || at > teachEnd) throw fail('INVALID_FRAME', 'frame must be a whole number from 0 to ' + teachEnd + '.')
    if (motion !== undefined && !['joint', 'linear'].includes(motion)) throw fail('INVALID_MOTION', 'motion must be joint or linear.')
    if (state.busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    const angles = [...state.pose]
    const landed = effects.savePose(at, motion)
    if (landed === null) throw fail('PROGRAM_TOO_LONG', 'With its speeds the program would run past the longest length, so the pose was not saved. Raise the speeds or remove poses.')
    const after = read()
    const saved = after.taught.find((key) => key.frame === landed)
    return { revision: after.revision, frame: landed, motion: saved?.motion ?? 'joint', pose_count: after.poseCount, joints: names.map((joint, index) => ({ id: joint, angle_deg: angles[index] })) }
  }

  // Sets how the arm reaches an existing keyframe. A linear move is solved at once; if the straight
  // line cannot be followed the reply says where, and the motion plays it as a joint move.
  // speed, when given, is the move's average speed (mm/s for linear, °/s for joint) or null to clear it;
  // the move then takes the time it needs and the poses after it move along.
  function set_keyframe_motion({ expected_revision, frame, motion, speed: given, clear_speed: clear } = {}) {
    checkRevision(expected_revision)
    const state = read()
    const speed = clear ? null : given
    if (motion === undefined && speed === undefined) throw fail('INVALID_MOTION', 'Give a motion, a speed, or both.')
    if (motion !== undefined && !['joint', 'linear'].includes(motion)) throw fail('INVALID_MOTION', 'motion must be joint or linear.')
    if (speed !== undefined && speed !== null && !finite(speed)) throw fail('INVALID_SPEED', 'speed must be a number, or null to clear it.')
    const index = state.taught.findIndex((key) => key.frame === frame)
    if (index < 0) throw fail('KEYFRAME_NOT_FOUND', 'There is no taught pose at that frame. Read get_robot_pose for the taught frames.')
    if (index === 0) throw fail('INVALID_FRAME', 'The first pose has nothing before it to move from.')
    if (state.busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    const { error, segment } = effects.setMove(frame, { motion, speed })
    if (error) throw fail(speed === undefined ? 'INVALID_MOTION' : 'INVALID_SPEED', error)
    const after = read()
    const key = after.taught[index]
    const move = effects.timings()[index - 1]
    return {
      revision: after.revision, frame: key.frame, motion: key.motion ?? 'joint',
      move: { from: move.from, to: move.to, seconds: round(move.seconds), average_speed: round(move.speed), unit: move.unit, speed_set: move.set },
      program_length_s: round(after.teachLength / 30),
      ...(motion !== undefined && segment && { line: { from: segment.from, to: segment.to, status: segment.status, length_mm: segment.length_mm, ...(segment.frame !== undefined && { frame: segment.frame }), ...(segment.short_mm !== undefined && { short_mm: segment.short_mm }) } }),
    }
  }

  // Sets how long the taught program runs, in seconds. It cannot cut off a saved pose.
  function set_program_length({ expected_revision, seconds } = {}) {
    checkRevision(expected_revision)
    if (!finite(seconds)) throw fail('INVALID_LENGTH', 'seconds must be a number.')
    if (read().busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    const problem = effects.setLength(Math.round(seconds * 30))
    if (problem) throw fail('INVALID_LENGTH', problem)
    const after = read()
    const last = after.taught.at(-1)?.frame ?? 0
    return { revision: after.revision, program_length_s: round(after.teachLength / 30), last_pose_s: round(last / 30) }
  }

  function step(direction, { expected_revision } = {}) {
    checkRevision(expected_revision)
    const state = read()
    if (state.busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    if (!(direction === 'undo' ? state.canUndo : state.canRedo)) {
      throw fail(direction === 'undo' ? 'NOTHING_TO_UNDO' : 'NOTHING_TO_REDO', 'There is no edit to ' + direction + '.')
    }
    const label = effects[direction]()
    const after = read()
    return { revision: after.revision, [direction === 'undo' ? 'undone' : 'redone']: label, can_undo: after.canUndo, can_redo: after.canRedo }
  }

  // Writes the taught program as a URScript file into the export folder. effects.script() returns
  // { script, moves, cycle_s, collision_check, warnings } or throws when there are too few poses;
  // effects.writeScript(script, revision) returns { path, bytes }.
  async function export_urscript({ expected_revision } = {}) {
    checkRevision(expected_revision)
    const { revision, taught } = read()
    if (taught.length < 2) throw fail('NOT_ENOUGH_POSES', 'Save at least two poses in Teach mode to export a program.')
    const program = effects.script()
    const saved = await effects.writeScript(program.script, revision)
    return { revision, path: saved.path, bytes: saved.bytes, moves: program.moves, cycle_s: program.cycle_s, collision_check: program.collision_check, warnings: program.warnings, script: program.script }
  }

  return {
    export_urscript,
    set_joint_angles,
    save_pose,
    set_keyframe_motion,
    set_program_length,
    undo: (args) => step('undo', args),
    redo: (args) => step('redo', args),
  }
}
