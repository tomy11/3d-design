import * as T from 'three'
import { solvePose } from './ik.js'

// Linear moves for taught motion. A keyframe with motion 'linear' is reached by moving the TCP in a
// straight line from the keyframe before it, its orientation turning evenly on the way; any other
// keyframe is reached by turning every joint evenly (a joint move). Timing eases in and out the same
// way for both, so a segment takes as long either way.

export const motionTypes = ['joint', 'linear']
// The taught program's length in frames (30 FPS): 1 s to 60 s, 4 s to start with.
export const teachLimits = { min: 30, max: 1800, start: 120 }
// Average speed of a move into a keyframe: mm/s of the TCP for a linear move, °/s of the joint that
// turns furthest for a joint move.
export const speedLimits = { linear: [1, 5000], joint: [1, 720] }
export const speedUnits = { linear: 'mm/s', joint: '°/s' }

const ease = (t) => t * t * (3 - 2 * t)
const largestChange = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])))

// keys: taught keyframes in frame order. pose(angles) returns the TCP as a Matrix4 in any fixed frame.
// maxStep is the largest joint change between frames (degrees) before the move counts as flipping
// the arm through a singularity or into another configuration.
// Returns { frames: Map(frame -> angles) for the inside of every linear segment that works, and
//   segments: [{ from, to, status, length_mm, frame?, short_mm? }] for every linear segment }, where
//   status is 'linear', 'unreachable' (frame and short_mm say where) or 'flip'. A segment that does
//   not work plays as a joint move instead, so the motion always runs.
export function solveLinearMoves({ keys, pose, limits, maxStep = 15 }) {
  const frames = new Map()
  const segments = []
  const [pa, pb, p] = [new T.Vector3(), new T.Vector3(), new T.Vector3()]
  const [qa, qb, q] = [new T.Quaternion(), new T.Quaternion(), new T.Quaternion()]
  const scale = new T.Vector3()
  const unit = new T.Vector3(1, 1, 1)

  for (let index = 1; index < keys.length; index++) {
    const key = keys[index]
    if (key.motion !== 'linear') continue
    const previous = keys[index - 1]
    pose(previous.angles).decompose(pa, qa, scale)
    pose(key.angles).decompose(pb, qb, scale)
    const segment = { from: previous.frame, to: key.frame, length_mm: Math.round(pa.distanceTo(pb) * 1e4) / 10 }
    const span = key.frame - previous.frame
    const solved = []
    let angles = previous.angles
    let problem = null
    for (let frame = previous.frame + 1; frame < key.frame; frame++) {
      const t = ease((frame - previous.frame) / span)
      const target = new T.Matrix4().compose(p.lerpVectors(pa, pb, t), q.slerpQuaternions(qa, qb, t), unit)
      // Each frame starts from the one before, so the arm keeps its configuration along the line.
      const result = solvePose({ pose, start: angles, target, limits, iterations: 80 })
      if (!result.converged) {
        problem = { status: 'unreachable', frame, short_mm: Math.round(result.position * 1e4) / 10 }
        break
      }
      if (largestChange(result.angles, angles) > maxStep) {
        problem = { status: 'flip', frame }
        break
      }
      angles = result.angles
      solved.push([frame, angles])
    }
    // The line must arrive at the keyframe in the configuration it was taught in.
    if (!problem && largestChange(key.angles, angles) > maxStep) problem = { status: 'flip', frame: key.frame }
    if (problem) {
      segments.push({ ...segment, ...problem })
      continue
    }
    for (const [frame, value] of solved) frames.set(frame, value)
    segments.push({ ...segment, status: 'linear' })
  }
  return { frames, segments }
}

// Keeps a keyframe's motion and speed when its pose is saved again at the same frame.
export function saveKeyframe(keys, entry) {
  const previous = keys.find((key) => key.frame === entry.frame)
  const motion = entry.motion ?? previous?.motion
  // A speed belongs to one kind of move, so changing the motion drops it.
  const speed = entry.motion === undefined || entry.motion === previous?.motion ? previous?.speed : undefined
  const next = { frame: entry.frame, angles: entry.angles, ...(motion === 'linear' ? { motion } : {}), ...(speed ? { speed } : {}) }
  return [...keys.filter((key) => key.frame !== entry.frame), next].sort((a, b) => a.frame - b.frame)
}

// Sets how the arm reaches one keyframe. Joint moves are stored without a motion field. A speed is in
// its move's units, so it is dropped when the motion changes.
export function setKeyframeMotion(keys, frame, motion) {
  return keys.map((key) => {
    if (key.frame !== frame) return key
    const { motion: old, speed: _speed, ...rest } = key
    const kept = (old ?? 'joint') === motion && key.speed ? { speed: key.speed } : {}
    return motion === 'linear' ? { ...rest, motion, ...kept } : { ...rest, ...kept }
  })
}

// Sets the average speed of the move into a keyframe, or clears it with null.
export function setKeyframeSpeed(keys, frame, speed) {
  return keys.map((key) => {
    if (key.frame !== frame) return key
    const { speed: _old, ...rest } = key
    return speed ? { ...rest, speed } : rest
  })
}

// Changes how the arm reaches one keyframe: its motion, its average speed (null clears it), or both.
// The speed is checked against the motion the move ends up with. Returns { keys }, not yet retimed,
// or { error } when the keyframe or the speed is not valid, so nothing is half applied.
export function changeMove(keys, frame, { motion, speed }) {
  const index = keys.findIndex((key) => key.frame === frame)
  if (index < 1) return { error: 'Motion and speed are set on a pose that has one before it.' }
  const moved = motion === undefined ? keys : setKeyframeMotion(keys, frame, motion)
  if (speed === undefined) return { keys: moved }
  const kind = moved[index].motion ?? 'joint'
  const [low, high] = speedLimits[kind]
  if (speed !== null && !(Number.isFinite(speed) && speed >= low && speed <= high)) {
    return { error: 'A ' + kind + ' speed must be ' + low + ' to ' + high + ' ' + speedUnits[kind] + '.' }
  }
  return { keys: setKeyframeSpeed(moved, frame, speed) }
}

// measure(previous, key) returns { mm, deg }: the TCP's straight-line distance and the largest joint
// change between two keyframes. A keyframe with a speed takes as many frames as its move needs at that
// speed (at least one); one without keeps its gap from the keyframe before. Later keyframes move with
// it, so the order never changes. Returns the same list when nothing moves.
export function retimeKeys(keys, measure, fps) {
  let changed = false
  const result = [keys[0]]
  for (let index = 1; index < keys.length; index++) {
    const key = keys[index]
    const previous = keys[index - 1]
    let gap = key.frame - previous.frame
    if (key.speed) {
      const { mm, deg } = measure(previous, key)
      gap = Math.max(1, Math.ceil((key.motion === 'linear' ? mm : deg) / key.speed * fps - 1e-9))
    }
    const frame = result[index - 1].frame + gap
    if (frame !== key.frame) changed = true
    result.push(frame === key.frame ? key : { ...key, frame })
  }
  return changed ? result : keys
}

// The time and average speed of each move: [{ from, to, motion, seconds, speed, unit, set }], where
// speed is what the move averages (mm/s or °/s) and set says whether a speed was asked for.
export function moveTimings(keys, measure, fps) {
  return keys.slice(1).map((key, index) => {
    const previous = keys[index]
    const motion = key.motion ?? 'joint'
    const seconds = (key.frame - previous.frame) / fps
    const { mm, deg } = measure(previous, key)
    const distance = motion === 'linear' ? mm : deg
    return { from: previous.frame, to: key.frame, motion, seconds, distance, speed: distance / seconds, unit: speedUnits[motion], set: key.speed ?? null }
  })
}
