import { draw, makeCylinder } from 'replicad'
import { headDepth, holeCuts } from './feature-spec.js'

// Cuts hole steps into a solid. Open CASCADE must be ready.

// A closed drawing through points.
export function outline(points) {
  const pen = draw(points[0])
  for (const point of points.slice(1)) pen.lineTo(point)
  return pen.close()
}

// Replaces solid with solid <op> tool and frees both inputs.
export function combine(solid, tool, op) {
  if (!solid) return tool
  try {
    const next = solid[op](tool)
    solid.delete()
    return next
  } finally {
    tool.delete()
  }
}

// Holes cut into the part so far from the chosen face of its bounding box (see holeCuts).
export function cutHoles(solid, step) {
  const { length, cuts } = holeCuts(step, solid.boundingBox.bounds)
  // Where each hole enters is found before any is cut, so holes in one step do not change each other.
  const heads = step.head ? cuts.map((cut) => headSeat(solid, step, cut, length)) : []
  for (const { base, direction } of cuts) solid = combine(solid, makeCylinder(step.diameter / 2, length, base, direction), 'cut')
  for (const [index, { base, direction }] of cuts.entries()) if (step.head) solid = combine(solid, headTool(step, base, direction, heads[index]), 'cut')
  return solid
}

// How far from its base a cut meets the part: at the hole itself, or, where there is a hole already, at
// the rim its head covers.
function headSeat(solid, step, { base, direction }, length) {
  const axis = direction.findIndex(Boolean)
  for (const diameter of [step.diameter, step.head.diameter]) {
    const probe = makeCylinder(diameter / 2, length, base, direction)
    const met = solid.intersect(probe)
    probe.delete()
    const faces = met.faces
    const bounds = faces.length ? met.boundingBox.bounds : null
    for (const item of [...faces, met]) item.delete()
    if (!bounds) continue
    const along = bounds.map((corner) => (corner[axis] - base[axis]) * direction[axis])
    const [enter, leave] = [Math.min(...along), Math.max(...along)]
    if (enter + headDepth(step) >= leave - 1e-3) throw new Error('The ' + step.head.type + ' is as deep as the hole there. Make it shallower or narrower.')
    return enter
  }
  throw new Error('The ' + step.head.type + ' at ' + base.filter((_, at) => at !== axis).map((value) => Math.round(value * 1000) / 1000).join(', ') + ' does not touch the part.')
}

// The tool for a head: its opening, carried on outwards to the cut's base so nothing is left over it.
function headTool(step, base, direction, seat) {
  const { head } = step
  if (head.type === 'counterbore') return makeCylinder(head.diameter / 2, seat + head.depth, base, direction)
  // The cone goes on a little above the surface, so that its rim is not cut twice in one place.
  const over = 0.01
  const [narrow, wide] = [step.diameter / 2, head.diameter / 2 + over * Math.tan(head.angle * Math.PI / 360)]
  const deep = seat + headDepth(step)
  const cone = outline([[0, 0], [wide, 0], [wide, seat - over], [narrow, deep], [0, deep]]).sketchOnPlane('XZ').revolve()
  const [x, y, z] = direction
  const turned = z < 0 ? cone.rotate(180, [0, 0, 0], [1, 0, 0]) : x ? cone.rotate(90 * x, [0, 0, 0], [0, 1, 0]) : y ? cone.rotate(-90 * y, [0, 0, 0], [1, 0, 0]) : cone
  return turned.translate(base)
}
