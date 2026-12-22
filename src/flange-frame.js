import * as T from 'three'
import { blankHoles, checkHoles, pickHole } from './hole-check.js'

// The mounting frame of an imported flange, and a part set against it. Everything is in millimetres in
// the STEP file's own coordinates.
//
// frame: { origin, z, x, centre, direction }. z points out of the mounting face, x is the reference
//   direction in that face and origin the centre on it. centre says where the origin came from ('face',
//   the middle of the face, or 'cylinder') and direction where x did ('default', 'cylinder' or 'side').
// fit: { part, turn, flip, gap }: the id of the part set against the flange (null for none), turned
//   about z in degrees, upside down or not, and gap mm off the face.
// A STEP part keeps both as part.flange = { frame, fit, holes }; holes are the ones checked (see hole-check.js).
//
// faces: from the kernel, [{ start, count, type, point, direction, radius?, from?, to? }]. start and
//   count are its place in the mesh index; type is 'plane' (point its centre, direction its outward
//   normal), 'cylinder' (point on and direction along its axis, which it spans from..to; sweep is how far it goes
//   round in radians and hole whether it is the inside wall of a hole), 'cone' (a countersink or drill point,
//   on the axis of the hole it belongs to, spanning from..to with radius ends[0]..ends[1]) or 'other'.

export const pickSteps = ['face', 'centre', 'direction']
export const blankFit = { part: null, turn: 0, flip: false, gap: 0 }
export const gapLimit = 1000

const vec = (values) => new T.Vector3(...values)
const tidy = (vector, digits) => vector.toArray().map((value) => Number(value.toFixed(digits)) + 0)
const place = (vector) => tidy(vector, 6)
const heading = (vector) => tidy(vector.clone().normalize(), 12)

// How far off parallel or square two directions may be: about 0.05°.
const slack = 1e-3
const parallel = (a, b) => vec(a).cross(vec(b)).length() < slack
const square = (a, b) => Math.abs(vec(a).dot(vec(b))) < slack

// The point where a cylinder's axis crosses the mounting plane.
function axisPoint(face, frame) {
  const [point, along, z] = [vec(face.point), vec(face.direction), vec(frame.z)]
  return point.addScaledVector(along, vec(frame.origin).sub(point).dot(z) / along.dot(z))
}

// World X laid into the plane, or world Y when the face looks along X.
function defaultX(z) {
  const axis = Math.abs(z.x) > 0.9 ? new T.Vector3(0, 1, 0) : new T.Vector3(1, 0, 0)
  return axis.addScaledVector(z, -axis.dot(z))
}

export const faceOf = (faces, triangle) => faces.find(({ start, count }) => triangle * 3 >= start && triangle * 3 < start + count) ?? null

// Which face a click means. hit is the face under the pointer (null for none) and ray the click's line
// { origin, direction }. A click into the opening of a hole counts as the hole, so its wall need not be
// in view. Returns { face } or { error }. Step 'holes' picks a hole to check and returns it as hole too.
export function pickTarget(step, { faces, hit, ray }, frame) {
  if (step === 'face') return hit?.type === 'plane' ? { face: hit } : { error: 'Click a flat face to mount on.' }
  if (step === 'holes') {
    const { hole, error } = pickHole({ faces, hit, ray }, frame)
    return hole ? { hole, face: hole.faces[0] } : { error }
  }
  const centring = step === 'centre'
  const usable = (face) => face.type === 'cylinder' && parallel(face.direction, frame.z) &&
    (centring || axisPoint(face, frame).distanceTo(vec(frame.origin)) > 0.01)
  if (hit && usable(hit)) return { face: hit }
  if (!centring && hit?.type === 'plane' && square(hit.direction, frame.z)) return { face: hit }
  const [z, along] = [vec(frame.z), vec(ray.direction)]
  if (along.dot(z) < -1e-6) {
    const at = vec(ray.origin)
    at.addScaledVector(along, vec(frame.origin).sub(at).dot(z) / along.dot(z))
    const open = faces.filter((face) => {
      if (!usable(face)) return false
      const centre = axisPoint(face, frame)
      // The hole must start near the face; a chamfer may keep it a little below.
      const depth = centre.clone().sub(vec(face.point)).dot(vec(face.direction))
      return centre.distanceTo(at) <= face.radius && depth > face.from - face.radius && depth < face.to + face.radius
    }).sort((a, b) => a.radius - b.radius)
    if (open.length) return { face: open[0] }
  }
  return { error: centring ? 'Click a hole or round edge that is square to the mounting face.' : 'Click a hole away from the centre, or a flat side.' }
}

// The frame after picking a face for a step. A new face starts the frame again, and a new centre
// clears the direction, which was measured from the old one.
export function pickFrame(step, face, frame) {
  if (step === 'face') {
    const z = vec(face.direction)
    return { origin: place(vec(face.point)), z: heading(z), x: heading(defaultX(z)), centre: 'face', direction: 'default' }
  }
  if (step === 'centre') return { ...frame, origin: place(axisPoint(face, frame)), x: heading(defaultX(vec(frame.z))), centre: 'cylinder', direction: 'default' }
  const z = vec(frame.z)
  const x = face.type === 'cylinder' ? axisPoint(face, frame).sub(vec(frame.origin)) : vec(face.direction)
  return { ...frame, x: heading(x.addScaledVector(z, -x.dot(z))), direction: face.type === 'cylinder' ? 'cylinder' : 'side' }
}

export function frameMatrix({ origin, z, x }) {
  const [ax, az] = [vec(x), vec(z)]
  return new T.Matrix4().makeBasis(ax, az.clone().cross(ax), az).setPosition(...origin)
}

// Where the fitted part goes: its own Z axis on the frame's, its X along the reference direction, and
// its lowest point (highest when upside down) gap above the face. low and high are its extent along Z.
export function fitMatrix({ frame, fit }, { low, high }) {
  const matrix = frameMatrix(frame)
    .multiply(new T.Matrix4().makeTranslation(0, 0, fit.gap + (fit.flip ? high : -low)))
    .multiply(new T.Matrix4().makeRotationZ(T.MathUtils.degToRad(fit.turn)))
  return fit.flip ? matrix.multiply(new T.Matrix4().makeRotationX(Math.PI)) : matrix
}

// Checks a flange from a project file or an edit and returns only the known fields. hasPart(id) says
// whether the project has a part. Throws when it is not valid.
export function checkFlange(value, hasPart) {
  const fail = () => { throw new Error('Invalid flange frame.') }
  const triple = (list, limit) => Array.isArray(list) && list.length === 3 && list.every((item) => Number.isFinite(item) && Math.abs(item) <= limit)
  const { frame, fit } = value ?? {}
  if (!triple(frame?.origin, 1e6) || !triple(frame.z, 1.001) || !triple(frame.x, 1.001)) fail()
  if (Math.abs(vec(frame.z).length() - 1) > 1e-6 || Math.abs(vec(frame.x).length() - 1) > 1e-6 || Math.abs(vec(frame.z).dot(vec(frame.x))) > 1e-6) fail()
  if (!['face', 'cylinder'].includes(frame.centre) || !['default', 'cylinder', 'side'].includes(frame.direction)) fail()
  if (!fit || (fit.part !== null && !hasPart(fit.part)) || typeof fit.flip !== 'boolean') fail()
  if (!Number.isFinite(fit.turn) || Math.abs(fit.turn) > 360 || !Number.isFinite(fit.gap) || Math.abs(fit.gap) > gapLimit) fail()
  return {
    // Projects saved before the hole check have no holes.
    holes: checkHoles(value.holes ?? blankHoles),
    frame: { origin: frame.origin, z: frame.z, x: frame.x, centre: frame.centre, direction: frame.direction },
    fit: { part: fit.part, turn: fit.turn, flip: fit.flip, gap: fit.gap },
  }
}
