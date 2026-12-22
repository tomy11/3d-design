import { holesOf } from './hole-check.js'

// The holes of a part as a drawing lists them, in mm. The front of the part is its +Z side, so only holes
// along Z have an X and Y there. Read from the solid's own faces, so the table and the STEP file agree.
//
// Each hole: { x, y, diameter, depth, type, from, head }
//   depth  null when it goes through, otherwise from its opening to the end of its straight wall
//   type   'plain', 'counterbore', 'countersink', or 'stepped' for any other wider part
//   from   'front' or 'back', the side it is made from; null for a plain or stepped hole through the part
//   head   { diameter, depth } or { diameter, angle }, or null

const near = 0.02
const wider = 0.005
const tidy = (value, places = 4) => Number(value.toFixed(places)) + 0

// Where the line through [x, y] along Z meets the mesh, each height once.
function crossings([x, y], { vertices, triangles }) {
  const heights = []
  for (let at = 0; at < triangles.length; at += 3) {
    const [a, b, c] = [0, 1, 2].map((corner) => triangles[at + corner] * 3)
    const [ax, ay, bx, by, cx, cy] = [vertices[a] - x, vertices[a + 1] - y, vertices[b] - x, vertices[b + 1] - y, vertices[c] - x, vertices[c + 1] - y]
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (Math.abs(area) < 1e-9) continue
    const weights = [(bx * cy - cx * by) / area, (cx * ay - ax * cy) / area, (ax * by - bx * ay) / area]
    if (weights.some((weight) => weight < -1e-6)) continue
    const height = weights[0] * vertices[a + 2] + weights[1] * vertices[b + 2] + weights[2] * vertices[c + 2]
    if (!heights.some((value) => Math.abs(value - height) < 1e-3)) heights.push(height)
  }
  return heights.sort((a, b) => a - b)
}

// The walls of a hole as [{ low, high, radius }] and its cones as [{ low, high, ends }], ends being the
// radius at low and at high.
function profile(hole) {
  const walls = []
  const cones = []
  for (const face of hole.faces) {
    const up = Math.sign(face.direction[2])
    const [low, high] = [face.from, face.to].map((along) => face.point[2] + along * face.direction[2]).sort((a, b) => a - b)
    if (face.type === 'cylinder') walls.push({ low, high, radius: face.radius, sweep: face.sweep })
    else cones.push({ low, high, ends: up > 0 ? face.ends : [...face.ends].reverse() })
  }
  return { walls, cones }
}

// The hole between two floors (or none), or null when there is no complete wall there.
function describe(walls, cones, floors) {
  const round = []
  for (const wall of walls) {
    let same = round.find(({ radius }) => Math.abs(radius - wall.radius) < wider)
    if (!same) round.push(same = { ...wall, sweep: 0 })
    same.sweep += wall.sweep
    same.low = Math.min(same.low, wall.low)
    same.high = Math.max(same.high, wall.high)
  }
  const full = round.filter(({ sweep }) => sweep > Math.PI * 2 - 0.01).sort((a, b) => a.radius - b.radius)
  if (!full.length) return null
  const [bore, ...wide] = full
  const low = Math.min(...full.map((item) => item.low), ...cones.map((item) => item.low))
  const high = Math.max(...full.map((item) => item.high), ...cones.map((item) => item.high))
  const closed = [floors.some((floor) => Math.abs(floor - low) < near), floors.some((floor) => Math.abs(floor - high) < near)]
  if (closed[0] && closed[1]) return null
  const through = !closed[0] && !closed[1]
  const heads = wide.map((item) => ({ ...item, ends: null }))
  for (const cone of cones) {
    if (Math.max(...cone.ends) < bore.radius + wider || heads.some((item) => item.ends && Math.abs(item.low - cone.low) < near)) continue
    heads.push(cone)
  }
  const result = { diameter: tidy(bore.radius * 2), depth: null, type: 'plain', from: through ? null : closed[0] ? 'front' : 'back', head: null }
  if (!through) result.depth = tidy(closed[0] ? high - bore.low : bore.high - low)
  if (!heads.length) return result
  const [head] = heads
  const front = !closed[1] && Math.abs(head.high - high) < near
  const back = !closed[0] && Math.abs(head.low - low) < near
  // Its wide end must be the one at the opening.
  const opens = head.ends ? (front && head.ends[1] > head.ends[0]) || (back && head.ends[0] > head.ends[1]) : front !== back
  if (heads.length > 1 || !opens) return { ...result, type: 'stepped' }
  const deep = head.high - head.low
  return {
    ...result, from: front ? 'front' : 'back', type: head.ends ? 'countersink' : 'counterbore',
    head: head.ends
      ? { diameter: tidy(Math.max(...head.ends) * 2), angle: tidy(Math.atan(Math.abs(head.ends[1] - head.ends[0]) / deep) * 360 / Math.PI, 2) }
      : { diameter: tidy(head.radius * 2), depth: tidy(deep) },
  }
}

// mesh is replicad's, { vertices, triangles } in mm. other counts the holes that do not run along Z.
export function readHoleTable(faces, mesh) {
  const holes = []
  let other = 0
  for (const hole of holesOf(faces)) {
    if (Math.abs(hole.direction[2]) < 1 - 1e-6) { other++; continue }
    const { walls, cones } = profile(hole)
    const floors = crossings(hole.point, mesh)
    // Two holes from opposite sides share an axis; the web between them parts them.
    const edges = [-Infinity, ...floors, Infinity]
    for (let index = 1; index < edges.length; index++) {
      const inside = ({ low, high }) => low > edges[index - 1] - near && high < edges[index] + near
      const found = describe(walls.filter(inside), cones.filter(inside), floors)
      if (found) holes.push({ x: tidy(hole.point[0]), y: tidy(hole.point[1]), ...found })
    }
  }
  return { holes, other }
}

export const datums = { origin: 'Part origin', corner: 'Lower left corner' }

export function datumPoint(datum, [low]) {
  return datum === 'corner' ? [low[0], low[1]] : [0, 0]
}

const letters = (index) => (index >= 26 ? letters(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26)

// The holes named for a drawing, with x and y from the datum: holes made alike share a letter (A1, A2, B1).
export function nameHoles(holes, [x0, y0]) {
  const kinds = new Map()
  for (const hole of holes) {
    const { x: _x, y: _y, ...make } = hole
    const key = JSON.stringify(make)
    kinds.set(key, [...kinds.get(key) ?? [], { ...hole, x: tidy(hole.x - x0), y: tidy(hole.y - y0) }])
  }
  return [...kinds.values()].sort(([a], [b]) => a.diameter - b.diameter)
    .flatMap((group, index) => group.sort((a, b) => b.y - a.y || a.x - b.x).map((hole, at) => ({ tag: letters(index) + (at + 1), ...hole })))
}

export const holeTypes = { plain: 'Plain', counterbore: 'Counterbore', countersink: 'Countersink', stepped: 'Stepped' }

const cell = (value) => /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : String(value)

// named: from nameHoles. Starts with a byte order mark, so spreadsheets read it as UTF-8.
export function holeCsv(named, datum) {
  const rows = [
    ['Hole', 'X (mm)', 'Y (mm)', 'Diameter (mm)', 'Depth (mm)', 'Type', 'Head diameter (mm)', 'Head depth (mm)', 'Head angle (deg)', 'From', 'Datum'],
    ...named.map(({ tag, x, y, diameter, depth, type, head, from }) => [
      tag, x, y, diameter, depth ?? 'Through', holeTypes[type], head?.diameter ?? '', head?.depth ?? '', head?.angle ?? '', from ? (from === 'front' ? 'Front' : 'Back') : '', datums[datum],
    ]),
  ]
  return '\uFEFF' + rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n'
}
