import * as T from 'three'
import { solvePose } from './ik.js'

// Linear moves for taught motion. A keyframe with motion 'linear' is reached by moving the TCP in a
// straight line from the keyframe before it, its orientation turning evenly on the way; any other
// keyframe is reached by turning every joint evenly (a joint move). Timing eases in and out the same
// way for both, so a segment takes as long either way.

export const motionTypes = ['joint', 'linear']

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

// Keeps a keyframe's motion when its pose is saved again at the same frame.
export function saveKeyframe(keys, entry) {
  const previous = keys.find((key) => key.frame === entry.frame)
  const motion = entry.motion ?? previous?.motion
  const next = { frame: entry.frame, angles: entry.angles, ...(motion === 'linear' ? { motion } : {}) }
  return [...keys.filter((key) => key.frame !== entry.frame), next].sort((a, b) => a.frame - b.frame)
}

// Sets how the arm reaches one keyframe. Joint moves are stored without a motion field.
export function setKeyframeMotion(keys, frame, motion) {
  return keys.map((key) => {
    if (key.frame !== frame) return key
    const { motion: _old, ...rest } = key
    return motion === 'linear' ? { ...rest, motion } : rest
  })
}
