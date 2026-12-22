import * as T from 'three'
import { fitMatrix, frameMatrix } from './flange-frame.js'

// Compares the bolt holes of an imported flange with those of the part fitted to it. Everything is in
// millimetres. The user picks which flange holes count, so a flange keeps
//   holes: { picked: [{ point, direction, radius }], centre, angle }
// beside its frame and fit (see flange-frame.js): point is where the hole's axis crosses the mounting
// face and direction its axis, out of that face, in the file's coordinates; centre (mm) and angle
// (degrees) are how far off a matching hole may be.
//
// Holes are read from the solid's own round walls, so a hole made by a step, traced or imported is found
// alike. A round wall that does not close, such as a slot's end or an inside corner, is not a hole.

export const blankHoles = { picked: [], centre: 0.1, angle: 0.5 }
export const holeLimits = { picked: 200, centre: 100, angle: 45 }

const vec = (values) => new T.Vector3(...values)
const same = 0.01
const degrees = (a, b) => T.MathUtils.radToDeg(Math.atan2(a.clone().cross(b).length(), Math.abs(a.dot(b))))

// How far point is from the line through at along direction (unit).
const offAxis = (point, at, direction) => {
  const away = point.clone().sub(at)
  return away.addScaledVector(direction, -away.dot(direction)).length()
}

// The holes in a solid's faces (from the kernel's readFaces): walls sharing an axis are one hole, such as
// a counterbored one or one split in halves. radius is the narrowest, which the bolt goes through, widest
// the widest; from..to is the reach along direction from point.
export function holesOf(faces) {
  const groups = []
  for (const face of faces) {
    if (face.type !== 'cylinder' || !face.hole) continue
    const [point, direction] = [vec(face.point), vec(face.direction)]
    let group = groups.find((item) => item.direction.clone().cross(direction).length() < 1e-4 && offAxis(point, item.point, item.direction) < same)
    if (!group) groups.push(group = { point, direction, walls: [], ends: [], faces: [] })
    const shift = point.clone().sub(group.point).dot(group.direction)
    const ends = [face.from, face.to].map((value) => shift + value * Math.sign(direction.dot(group.direction)))
    let wall = group.walls.find(({ radius }) => Math.abs(radius - face.radius) < same)
    if (!wall) group.walls.push(wall = { radius: face.radius, sweep: 0, from: Infinity, to: -Infinity })
    wall.sweep += face.sweep
    wall.from = Math.min(wall.from, ...ends)
    wall.to = Math.max(wall.to, ...ends)
    group.faces.push(face)
  }
  // A countersink or drill point carries its hole on, but does not say how wide it is.
  for (const face of faces) {
    if (face.type !== 'cone') continue
    const [point, direction] = [vec(face.point), vec(face.direction)]
    const group = groups.find((item) => item.direction.clone().cross(direction).length() < 1e-4 && offAxis(point, item.point, item.direction) < same)
    if (!group) continue
    const shift = point.clone().sub(group.point).dot(group.direction)
    group.ends.push(...[face.from, face.to].map((value) => shift + value * Math.sign(direction.dot(group.direction))))
    group.faces.push(face)
  }
  return groups.flatMap(({ point, direction, walls, ends, faces: own }) => {
    const round = walls.filter(({ sweep }) => sweep > Math.PI * 2 - 0.01)
    if (!round.length) return []
    const radii = round.map(({ radius }) => radius)
    return [{
      point: point.toArray(), direction: direction.toArray(), radius: Math.min(...radii), widest: Math.max(...radii),
      from: Math.min(...ends, ...round.map(({ from }) => from)), to: Math.max(...ends, ...round.map(({ to }) => to)), faces: own,
    }]
  })
}

// The holes that open on the plane through at with normal z, each as { point, direction, radius, widest, faces }
// with point on that plane and direction along z. A chamfer may keep a wall a little off the plane.
function openings(holes, at, z) {
  return holes.flatMap((hole) => {
    const [point, direction] = [vec(hole.point), vec(hole.direction)]
    const facing = direction.dot(z)
    if (Math.abs(facing) < 0.7) return []
    const along = at.clone().sub(point).dot(z) / facing
    if (along < hole.from - hole.widest || along > hole.to + hole.widest) return []
    point.addScaledVector(direction, along)
    return [{ point: point.toArray(), direction: direction.multiplyScalar(Math.sign(facing)).toArray(), radius: hole.radius, widest: hole.widest, faces: hole.faces }]
  })
}

export const flangeHoles = (faces, frame) => openings(holesOf(faces), vec(frame.origin), vec(frame.z))

const sameHole = (a, b) => vec(a.point).distanceTo(vec(b.point)) < same && degrees(vec(a.direction), vec(b.direction)) < 0.1
const tidy = (values, digits) => values.map((value) => Number(value.toFixed(digits)) + 0)
const kept = ({ point, direction, radius }) => ({ point: tidy(point, 6), direction: tidy(direction, 12), radius: Number(radius.toFixed(6)) })

// The hole a click on a face, or into an opening, means: { hole } or { error }. See pickTarget for hit and ray.
export function pickHole({ faces, hit, ray }, frame) {
  const holes = flangeHoles(faces, frame)
  const wall = hit && holes.find((hole) => hole.faces.includes(hit))
  if (wall) return { hole: wall }
  const [z, along, at] = [vec(frame.z), vec(ray.direction), vec(ray.origin)]
  if (along.dot(z) < -1e-6) {
    at.addScaledVector(along, vec(frame.origin).sub(at).dot(z) / along.dot(z))
    const open = holes.filter((hole) => vec(hole.point).distanceTo(at) <= hole.widest).sort((a, b) => a.widest - b.widest)
    if (open.length) return { hole: open[0] }
  }
  return { error: 'Click a round hole in the mounting face.' }
}

// The end of a hole that a click on a part means: { point, outward, radius }, or null. outward points out
// of the hole along its axis. hit is the face under the pointer (null for none), far how far along the ray
// it is, and ray the click's line. A click into an opening counts, but not one on the
// flat around it or on something in front.
export function holeEndUnder({ faces, hit, far = Infinity, ray }) {
  const [at, along] = [vec(ray.origin), vec(ray.direction)]
  const ends = holesOf(faces).flatMap((hole) => [[hole.from, -1], [hole.to, 1]].flatMap(([reach, side]) => {
    const outward = vec(hole.direction).multiplyScalar(side)
    const facing = along.dot(outward)
    if (facing > -1e-6) return []
    const point = vec(hole.point).addScaledVector(vec(hole.direction), reach)
    const distance = point.clone().sub(at).dot(outward) / facing
    const away = at.clone().addScaledVector(along, distance).distanceTo(point)
    const wall = Boolean(hit && hole.faces.includes(hit))
    if (!wall && (distance < 0 || distance > far - same || away > hole.widest)) return []
    return [{ wall, widest: hole.widest, end: { point: point.toArray(), outward: outward.toArray(), radius: hole.radius } }]
  }))
  return ends.sort((a, b) => b.wall - a.wall || a.widest - b.widest)[0]?.end ?? null
}

// The picked holes after a click on one: added, or taken out when it was picked already.
export function toggleHole(picked, hole) {
  return picked.some((item) => sameHole(item, hole)) ? picked.filter((item) => !sameHole(item, hole)) : [...picked, kept(hole)]
}

// Adds every hole in the mounting face as wide as one already picked.
export function pickAlike(picked, faces, frame) {
  const more = flangeHoles(faces, frame).filter((hole) => picked.some(({ radius }) => Math.abs(radius - hole.radius) < same) && !picked.some((item) => sameHole(item, hole)))
  return [...picked, ...more.map(kept)]
}

// The picked holes that also open on a newly picked mounting face, measured there.
export function movePicked(picked, faces, frame) {
  const holes = flangeHoles(faces, frame)
  return picked.flatMap((item) => {
    const hole = holes.find(({ point, direction }) => offAxis(vec(point), vec(item.point), vec(item.direction)) < same && degrees(vec(direction), vec(item.direction)) < 0.1)
    return hole ? [kept(hole)] : []
  })
}

// The extent along Z (mm) of a built part, { mesh, turn }. turn stands a revolved part up, Y becoming Z.
export function builtExtent({ mesh: { positions }, turn }) {
  let [low, high] = [Infinity, -Infinity]
  for (let index = turn ? 1 : 2; index < positions.length; index += 3) {
    low = Math.min(low, positions[index])
    high = Math.max(high, positions[index])
  }
  return { low: low * 1000, high: high * 1000 }
}

// Pairs each picked flange hole with the hole of the fitted part, { mesh, turn }, that overlaps it,
// closest pairs first, and measures both in the mounting face. Returns
//   { rows: [{ hole, state, match, offset, shift, tilt }], extra: [match], ok }
// state is 'ok', 'off' or 'missing' (nothing overlaps it). match is the fitted hole { point, direction,
// radius } in the flange file's coordinates, offset the distance between the centres in mm, shift that
// distance along the frame's X and Y, and tilt the angle between the axes in degrees. extra holds the
// fitted part's holes on the mounting side that pair with none.
export function compareHoles({ frame, fit, holes }, built) {
  const extent = builtExtent(built)
  const matrix = fitMatrix({ frame, fit }, extent)
  if (built.turn) matrix.multiply(new T.Matrix4().makeRotationX(Math.PI / 2))
  const [origin, z] = [vec(frame.origin), vec(frame.z)]
  const seated = holesOf(built.mesh.faces).map((hole) => ({
    ...hole, point: vec(hole.point).applyMatrix4(matrix).toArray(), direction: vec(hole.direction).transformDirection(matrix).toArray(),
  }))
  // Only holes that open on the side facing the flange count, but they are measured in the mounting face.
  const matches = openings(seated, origin.clone().addScaledVector(z, fit.gap), z).map(({ point, direction, radius }) => {
    const at = vec(point)
    return { point: at.addScaledVector(vec(direction), origin.clone().sub(at).dot(z) / vec(direction).dot(z)).toArray(), direction, radius }
  })
  const pairs = holes.picked.flatMap((hole, row) => matches.map((match, index) => ({ row, index, distance: vec(hole.point).distanceTo(vec(match.point)), reach: hole.radius + match.radius })))
    .filter(({ distance, reach }) => distance < reach).sort((a, b) => a.distance - b.distance)
  const [taken, chosen] = [new Set(), new Map()]
  for (const { row, index } of pairs) {
    if (chosen.has(row) || taken.has(index)) continue
    chosen.set(row, index)
    taken.add(index)
  }
  const toFrame = frameMatrix(frame).invert()
  const rows = holes.picked.map((hole, row) => {
    if (!chosen.has(row)) return { hole, state: 'missing', match: null, offset: null, shift: null, tilt: null }
    const match = matches[chosen.get(row)]
    const [from, to] = [hole, match].map(({ point }) => vec(point).applyMatrix4(toFrame))
    const shift = to.sub(from)
    const [offset, tilt] = [Math.hypot(shift.x, shift.y), degrees(vec(hole.direction), vec(match.direction))]
    // The slack is for rounding only: far finer than anything that can be made or measured.
    const fits = offset <= holes.centre + 1e-4 && tilt <= holes.angle + 1e-4
    return { hole, state: fits ? 'ok' : 'off', match, offset, shift: [shift.x, shift.y], tilt }
  })
  return { rows, extra: matches.filter((_, index) => !taken.has(index)), ok: rows.length > 0 && rows.every(({ state }) => state === 'ok') }
}

// Checks holes from a project file or an edit and returns only the known fields. Throws when not valid.
export function checkHoles(value) {
  const fail = () => { throw new Error('Invalid flange holes.') }
  const triple = (list, limit) => Array.isArray(list) && list.length === 3 && list.every((item) => Number.isFinite(item) && Math.abs(item) <= limit)
  const within = (number, limit) => Number.isFinite(number) && number >= 0 && number <= limit
  if (!Array.isArray(value?.picked) || value.picked.length > holeLimits.picked || !within(value.centre, holeLimits.centre) || !within(value.angle, holeLimits.angle)) fail()
  return {
    picked: value.picked.map((hole) => {
      if (!triple(hole?.point, 1e6) || !triple(hole.direction, 1.001) || Math.abs(vec(hole.direction).length() - 1) > 1e-6 || !(hole.radius > 0 && hole.radius <= 1e6)) fail()
      return { point: hole.point, direction: hole.direction, radius: hole.radius }
    }),
    centre: value.centre, angle: value.angle,
  }
}
