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

// joints: [{ joint: 'J1', limit }]. teachEnd: the last frame of the taught timeline.
// read() returns { revision, workspace, frame, pose, poseCount, taught, canUndo, canRedo, busy }.
// effects: { setPose(angles), savePose(frame, motion), setMotion(frame, motion) -> linear segment or null,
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
    effects.savePose(at, motion)
    const after = read()
    const saved = after.taught.find((key) => key.frame === at)
    return { revision: after.revision, frame: at, motion: saved?.motion ?? 'joint', pose_count: after.poseCount, joints: names.map((joint, index) => ({ id: joint, angle_deg: angles[index] })) }
  }

  // Sets how the arm reaches an existing keyframe. A linear move is solved at once; if the straight
  // line cannot be followed the reply says where, and the motion plays it as a joint move.
  function set_keyframe_motion({ expected_revision, frame, motion } = {}) {
    checkRevision(expected_revision)
    const state = read()
    if (!['joint', 'linear'].includes(motion)) throw fail('INVALID_MOTION', 'motion must be joint or linear.')
    const index = state.taught.findIndex((key) => key.frame === frame)
    if (index < 0) throw fail('KEYFRAME_NOT_FOUND', 'There is no taught pose at that frame. Read get_robot_pose for the taught frames.')
    if (index === 0) throw fail('INVALID_FRAME', 'The first pose has nothing before it to move from.')
    if (state.busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    const segment = effects.setMotion(frame, motion)
    const after = read()
    return {
      revision: after.revision, frame, motion,
      ...(segment && { line: { from: segment.from, to: segment.to, status: segment.status, length_mm: segment.length_mm, ...(segment.frame !== undefined && { frame: segment.frame }), ...(segment.short_mm !== undefined && { short_mm: segment.short_mm }) } }),
    }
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

  return {
    set_joint_angles,
    save_pose,
    set_keyframe_motion,
    undo: (args) => step('undo', args),
    redo: (args) => step('redo', args),
  }
}
