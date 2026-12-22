// The taught program as a URScript program for the UR10e. Joint angles in the workbench are the
// controller's own (the kinematics come from Universal Robots' ROS 2 description), so each pose is
// sent as joint positions. Every move is given the time it takes in the workbench (t=), and stops at
// its pose, as the simulation eases in and out of each keyframe. Linear moves are of tool0, so the
// TCP is set to the flange.

const rad = (degrees) => degrees * Math.PI / 180
const fixed = (value, digits) => {
  const text = value.toFixed(digits)
  return Number(text) === 0 ? (0).toFixed(digits) : text
}
const vector = (values, digits) => '[' + values.map((value) => fixed(value, digits)).join(', ') + ']'

// A rotation given as Euler angles in degrees (three.js order ZYX: R = Rz · Ry · Rx) as a rotation
// vector in radians, the form URScript poses use.
export function rotationVector([x, y, z]) {
  const [hx, hy, hz] = [rad(x) / 2, rad(y) / 2, rad(z) / 2]
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(hx), Math.sin(hx), Math.cos(hy), Math.sin(hy), Math.cos(hz), Math.sin(hz)]
  // q = qz · qy · qx
  let w = cz * cy * cx + sz * sy * sx
  let qx = cz * cy * sx - sz * sy * cx
  let qy = cz * sy * cx + sz * cy * sx
  let qz = sz * cy * cx - cz * sy * sx
  if (w < 0) [w, qx, qy, qz] = [-w, -qx, -qy, -qz]
  const length = Math.hypot(qx, qy, qz)
  if (length < 1e-12) return [0, 0, 0]
  const angle = 2 * Math.atan2(length, w)
  return [qx, qy, qz].map((value) => value / length * angle)
}

// The UR10e's top joint speeds in °/s, J1 to J6, from the manufacturer's data sheet.
export const jointSpeedLimits = [120, 120, 180, 180, 180, 180]

// The joint that comes closest to (or furthest past) its top speed between two frames, as the
// workbench plays them: { joint, speed, limit, ratio }. sample(frame) returns the angles in degrees.
export function peakJointSpeed(sample, from, to, fps) {
  let peak = { joint: 'J1', speed: 0, limit: jointSpeedLimits[0], ratio: 0 }
  let previous = sample(from)
  for (let frame = from + 1; frame <= to; frame++) {
    const angles = sample(frame)
    for (const [index, limit] of jointSpeedLimits.entries()) {
      const speed = Math.abs(angles[index] - previous[index]) * fps
      if (speed / limit > peak.ratio) peak = { joint: 'J' + (index + 1), speed, limit, ratio: speed / limit }
    }
    previous = angles
  }
  return peak
}

// keys: the taught keyframes in order ({ frame, angles (°), motion?, speed? }).
// segments: solved linear moves ({ to, status }); a linear move whose line failed plays as a joint
//   move in the workbench, and is written as one.
// tcpAt(angles) -> { position mm, rotation ° } of tool0 in the controller's base frame, for the comments.
// sample(frame) -> the angles the workbench plays at a frame, to check joint speeds.
// clearance: the program's collision check, { hits: [{ from, to, what, with }] } in frames, or { error }
//   when it could not be checked.
// Moves too fast for the arm and collisions are still written, with a warning in the result and the file.
// Returns { script, moves, cycle_s, collision_check, warnings }, where collision_check is { status, count,
//   ranges: [{ what, with, from_s, to_s }], reason? } and status is 'clear', 'collisions' or 'unavailable'. Throws when there are fewer than two poses.
export function taughtUrscript({ keys, segments = [], fps, tcpAt, sample, clearance = { error: 'It was not run.' }, exported = new Date(), name = 'assembly_lab_program' }) {
  if (keys.length < 2) throw new Error('Save at least two poses to export a program.')
  const failed = new Map(segments.filter((segment) => segment.status !== 'linear').map((segment) => [segment.to, segment.status]))
  const cycle = (keys.at(-1).frame - keys[0].frame) / fps
  const warnings = []
  const joints = (key) => vector(key.angles.map(rad), 6)
  const pose = (key) => {
    const { position, rotation } = tcpAt(key.angles)
    return 'p' + vector([...position.map((value) => value / 1000), ...rotationVector(rotation)], 5)
  }
  const ranges = (clearance.hits ?? []).map((hit) => ({ what: hit.what, with: hit.with, from_s: Math.round(hit.from / fps * 1000) / 1000, to_s: Math.round(hit.to / fps * 1000) / 1000 }))
  const collision_check = {
    status: !clearance.hits ? 'unavailable' : ranges.length ? 'collisions' : 'clear', count: ranges.length, ranges,
    ...(!clearance.hits && { reason: clearance.error }),
  }
  const hits = !clearance.hits ? ['The program was not checked for collisions. ' + clearance.error] : clearance.hits.map((hit) => hit.what + ' hits ' + hit.with + ' from ' + fixed(hit.from / fps, 2) + ' s to ' + fixed(hit.to / fps, 2) + ' s.')
  warnings.push(...hits)
  const lines = [
    'def ' + name + '():',
    '  # Taught program from Assembly Lab for a Universal Robots UR10e, exported ' + exported.toISOString().slice(0, 10) + '.',
    '  # ' + keys.length + ' poses, ' + (keys.length - 1) + ' moves, cycle ' + fixed(cycle, 2) + ' s.',
    '  # Joint positions are in radians: base, shoulder, elbow, wrist 1, wrist 2, wrist 3.',
    '  # TCP comments are tool0 in the base frame, as PolyScope shows them: p[x, y, z (m), rx, ry, rz (rotation vector)].',
    '  # Each move takes the time it took in Assembly Lab (t=) and stops at its pose.',
    '  # Run it in URSim, or at a low speed slider, before full speed. Set the payload in the installation.',
    '  # To run it in PolyScope, add a Script node in File mode with this file, then call ' + name + '().',
    // One line each, so no message can run on into the program.
    ...hits.map((hit) => '  # WARNING: ' + hit.replace(/\s+/g, ' ')),
    ...(collision_check.status === 'clear' ? ['  # Assembly Lab found no collisions of the arm with itself or the floor, from pose 1 on.'] : []),
    '',
    '  # Linear moves were planned for the tool flange (tool0).',
    '  set_tcp(p[0, 0, 0, 0, 0, 0])',
    '',
    '  # Pose 1, frame ' + keys[0].frame + ': move there from wherever the arm is, slowly.',
    '  # TCP ' + pose(keys[0]),
    '  movej(' + joints(keys[0]) + ', a=0.8, v=0.5)',
  ]
  keys.slice(1).forEach((key, index) => {
    const previous = keys[index]
    const seconds = (key.frame - previous.frame) / fps
    const linear = key.motion === 'linear'
    const problem = linear ? failed.get(key.frame) : undefined
    const kind = linear && !problem ? 'linear' : 'joint'
    lines.push('', '  # Pose ' + (index + 2) + ', frame ' + key.frame + ' (' + fixed(key.frame / fps, 2) + ' s): ' + kind + ' move, ' + fixed(seconds, 3) + ' s' +
      (key.speed ? ', timed at ' + key.speed + (linear ? ' mm/s' : ' °/s') : '') + '.')
    if (problem) {
      const why = problem === 'flip' ? 'turns the arm into another configuration' : 'leaves the reach of the arm'
      lines.push('  # The straight line ' + why + ', so this move turns the joints, as Assembly Lab plays it.')
      warnings.push('The linear move into frame ' + key.frame + ' ' + why + ' and is exported as a joint move.')
    }
    const peak = peakJointSpeed(sample, previous.frame, key.frame, fps)
    if (peak.ratio > 1) {
      const needed = Math.ceil(seconds * peak.ratio * 10) / 10
      const fast = 'reaches ' + Math.round(peak.speed) + ' deg/s on ' + peak.joint + ', over the UR10e limit of ' + peak.limit + ' deg/s'
      lines.push('  # WARNING: this move ' + fast + '. Give it at least ' + needed + ' s.')
      warnings.push('The move into frame ' + key.frame + ' ' + fast + '. Give it at least ' + needed + ' s.')
    }
    lines.push('  # TCP ' + pose(key))
    lines.push('  ' + (kind === 'linear' ? 'movel' : 'movej') + '(' + joints(key) + ', t=' + fixed(seconds, 3) + ')')
  })
  lines.push('end', '')
  return { script: lines.join('\n'), moves: keys.length - 1, cycle_s: Math.round(cycle * 1000) / 1000, collision_check, warnings }
}
