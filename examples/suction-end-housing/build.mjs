// Builds the suction end housing of a centrifugal pump from its drawing, and writes it as a STEP file, which
// Assembly Lab imports as a part (suction-end-housing.assemblylab holds it already). Run from anywhere:
//   node examples/suction-end-housing/build.mjs
//
// mm. Z runs along the pump axis: the mating face is Z 0, the suction flange face is Z 100.5. The front
// view of the drawing is seen from +Z. s below is the distance from the suction face, as in section A-A.
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import initCascade from 'replicad-opencascadejs'
import { draw, drawCircle, makeBox, makeCylinder, measureVolume, setOC } from 'replicad'
import { combine } from '../../src/hole-kernel.js'

const length = 100.5
const up = (s) => length - s
const rad = Math.PI / 180

// The back wall is a cone 10 thick. The R3 corners of the groove in it are centred 5 and 1.6 below the
// face at s 67, which sets the slope.
const lean = Math.atan(3.4 / 27.5)
const wall = (r) => 62 + (r - 45.5) * Math.tan(lean) - 13 / Math.cos(lean)

// Through points [r, s], where a point may also carry { corner: radius } or { centre } for an arc to it.
function turned(points) {
  const pen = draw([points[0][0], up(points[0][1])])
  let last = points[0]
  for (const point of points.slice(1)) {
    const [r, s, extra = {}] = point
    if (extra.centre) {
      const [cr, cs] = extra.centre
      const middle = [(last[0] + r) / 2 - cr, (last[1] + s) / 2 - cs]
      const scale = Math.hypot(r - cr, s - cs) / Math.hypot(...middle)
      pen.threePointsArcTo([r, up(s)], [cr + middle[0] * scale, up(cs + middle[1] * scale)])
    } else pen.lineTo([r, up(s)])
    if (extra.corner) pen.customCorner(extra.corner)
    last = point
  }
  return pen.close().sketchOnPlane('XZ').revolve()
}

// The same about the discharge axis, X 97.5 and Z -5 along Y, through points [r, y].
const discharge = [97.5, 0, -5]
function pipe(points) {
  const pen = draw(points[0])
  for (const point of points.slice(1)) pen.lineTo(point)
  return pen.close().sketchOnPlane('XY').revolve([0, 1, 0]).translate(discharge)
}

const plate = (points, from, to) => {
  const pen = draw(points[0])
  for (const point of points.slice(1)) pen.lineTo(point)
  return pen.close().sketchOnPlane('XY', from).extrude(to - from)
}

// A radial rib 10 wide from its side view in [r, s], turned to angle.
function rib(angle, points) {
  const pen = draw([points[0][0], up(points[0][1])])
  for (const [r, s, corner] of points.slice(1)) {
    pen.lineTo([r, up(s)])
    if (corner) pen.customCorner(corner)
  }
  return pen.close().sketchOnPlane('XZ', [0, -5, 0]).extrude(10, { extrusionDirection: [0, 1, 0] }).rotate(angle, [0, 0, 0], [0, 0, 1])
}

export function buildHousing() {
  // Suction flange, neck, back wall, the ring round it, the volute wall and the mating flange.
  let solid = turned([
    [0, 0], [76, 0], [76, 19], [38, 19], [38, wall(38), { corner: 10 }], [105, wall(105)], [105, 46.5], [115, 46.5],
    [115, 82.5 - Math.sqrt(27 ** 2 - 14.5 ** 2)], [127.5, 82.5, { centre: [100.5, 82.5] }], [127.5, 90.5], [139, 90.5], [139, length], [0, length],
  ])
  const add = (body) => { solid = combine(solid, body, 'fuse') }
  const cut = (body) => { solid = combine(solid, body, 'cut') }

  // Eight ribs between the suction flange and the ring, 26° from the axes.
  for (let index = 0; index < 8; index++) {
    add(rib(19 + index * 45, [[34, 15], [73, 15], [73, 43, 10], [114.7, 43, 10], [114.7, 53.5], [108, 58], [34, 58]]))
  }
  // Seven ribs over the volute; the discharge has its own in the eighth place.
  for (const angle of [0, 90, 135, 180, 225, 270, 315]) add(rib(angle, [[110, 46.5], [139, 46.5, 10], [139, 90.5], [110, 90.5]]))

  // The mating flange widens towards the discharge. The drawing gives no size for this edge: it is an arc
  // from the Ø278 rim to the side of the discharge flange, read off the front view.
  const reach = discharge[0] + Math.sqrt(60 ** 2 - 25)
  const bend = 22 * rad
  const from = [139 * Math.cos(bend), -139 * Math.sin(bend)]
  const radius = (reach - from[0]) / (1 - Math.cos(bend))
  const at = (angle) => [reach - radius + radius * Math.cos(angle * rad), from[1] + radius * Math.sin(bend) - radius * Math.sin(angle * rad)]
  add(draw([80, from[1]]).lineTo(from).threePointsArcTo(at(0), at(10)).lineTo([80, at(0)[1]]).close().sketchOnPlane('XY').extrude(10))

  // The discharge: its flange, the plate along the mating face, the pipe with walls 6.17 thick, the rib.
  const slope = Math.tan(4 * rad)
  const wide = 24.5 + 61 * slope
  add(makeCylinder(60, 19, [97.5, 153, -5], [0, 1, 0]))
  const strip = makeCylinder(60, 62, [97.5, 93, -5], [0, 1, 0])
  const low = makeBox([0, 0, 0], [200, 200, 10])
  add(strip.intersect(low))
  strip.delete()
  low.delete()
  add(pipe([[0, 0], [30.67, 0], [wide + 6.17, 108], [24.5 + 6.17 + 14 * slope, 155], [0, 155]]))
  const inward = [-0.42 * 6, -0.907 * 6]
  add(plate([[91.95, 155], [91.95, 97], [83.65, 79.2], [83.65 + inward[0], 79.2 + inward[1]], [91.1 + inward[0], 71 + inward[1]], [91.1, 71], [103.05, 97], [103.05, 155]], 0, 54))

  // Four lugs with a Ø38 boss: three on Ø310, the fourth beside the discharge, ending inside its rib.
  const lug = () => {
    const bar = plate([[0, -24], [43, -24], [43, 24], [0, 24]], 0, 35)
    return combine(combine(bar, makeCylinder(24, 35, [43, 0, 0]), 'fuse'), makeCylinder(19, 38, [43, 0, 0]), 'fuse')
  }
  const lugs = [116, 206, 296].map((angle) => [155 * Math.cos(angle * rad), 155 * Math.sin(angle * rad)])
  for (const angle of [116, 206, 296]) add(lug().translate([112, 0, 0]).rotate(angle, [0, 0, 0], [0, 0, 1]))
  add(combine(plate([[95, 68.3], [146, 68.3], [146, 116.3], [97.5, 116.3], [97.5, 97], [87.4, 75]], 0, 35),
    combine(makeCylinder(24, 35, [146, 92.3, 0]), makeCylinder(19, 38, [146, 92.3, 0]), 'fuse'), 'fuse'))

  // Everything inside, cut last: the suction bore with its gasket seat, the wear plate seat and the volute.
  const n = [3 * Math.sin(lean), -3 * Math.cos(lean)]
  let inside = turned([
    [0, -1], [43.5, -1], [43.5, 3], [32, 2], [28.5, 2], [28.5, 23], [35, 49], [29.5, 50.5], [31, 64.5], [35.5, 69], [42.5, 69],
    [42.5, 62], [45.5 + n[0], 62 + n[1], { centre: [45.5, 62] }], [73 + n[0], 65.4 + n[1]], [76, 65.4, { centre: [73, 65.4] }],
    [76, 67], [94.5, 67], [94.5, 61], [100.5, 61], [122, 82.5, { centre: [100.5, 82.5] }], [122, length + 10], [0, length + 10],
  ])
  inside = combine(inside, pipe([[0, 0], [24.5, 0], [wide, 108], [24.5, 169], [26, 170.5], [28.5, 170.5], [37.5, 169], [37.5, 173], [0, 173]]), 'fuse')
  // The tongue, where the discharge leaves the volute, is rounded R4. Its edge runs up from the mating face.
  const tongue = [discharge[0] - 28.3, 100.5]
  inside = combine(inside, makeBox([-200, -200, -80], [250, 250, 0]), 'cut')
  const edges = inside.edges.filter((edge) => {
    const [start, end] = [edge.startPoint, edge.endPoint]
    return [start, end].some((point) => Math.abs(point.z) < 1e-3 && Math.hypot(point.x - tongue[0], point.y - tongue[1]) < 3) && Math.abs(start.z - end.z) > 5
  })
  let rounded = false
  for (const [index, edge] of edges.entries()) {
    try {
      const next = inside.fillet(4, (finder) => finder.when(({ element }) => element.isSame(edge)))
      inside.delete()
      inside = next
      rounded = true
      break
    } catch (error) { if (index === edges.length - 1) console.warn('Tongue left sharp: ' + error) }
  }
  cut(inside)

  for (const [x, y] of [...lugs, [146, 92.3]]) cut(makeCylinder(11.25, 40, [x, y, -1]))
  for (const angle of [45, 135, 225, 315]) cut(makeCylinder(8, 20.5, [57 * Math.cos(angle * rad), 57 * Math.sin(angle * rad), up(19.5)]))
  for (const side of [-1, 1]) cut(makeCylinder(7, 21, [97.5 + side * 48.5 * Math.SQRT1_2, 152.5, -5 + 48.5 * Math.SQRT1_2], [0, 1, 0]))
  cut(makeBox([-200, -200, -80], [250, 250, 0]))
  return { solid, rounded }
}

export async function start() {
  const wasm = new URL('../../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)
  setOC(await initCascade({ wasmBinary: readFileSync(wasm), print() {}, printErr() {} }))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await start()
  const { solid, rounded } = buildHousing()
  const bodies = solid.solids.length
  if (bodies !== 1) throw new Error('The housing came out as ' + bodies + ' solids.')
  const bytes = new Uint8Array(await solid.blobSTEP().arrayBuffer())
  writeFileSync(new URL('suction-end-housing.step', import.meta.url), bytes)
  console.log({ rounded, bounds: solid.boundingBox.bounds, volume: measureVolume(solid), step: bytes.length })
}
