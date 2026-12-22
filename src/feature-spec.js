// A part built from an ordered list of steps, in millimetres, Z up. Every rebuild runs all steps
// from the start, so editing an early step recomputes everything after it.
//
// Body steps make a solid and combine it with the part so far (op: new for the first body,
// then fuse, cut or intersect — the Boolean of each step):
//   box       { size: [x, y, z], at: [x, y, z] }            centred on at in X and Y, bottom at at[2]
//   cylinder  { diameter, height, at: [x, y, z], axis }      axis 'z' (default), 'x' or 'y'; base at at
//   extrude   { profile, distance, at: [x, y, z], plane }    a sketch centred on at, on the plane through
//             it: XY (default, pushed along Z, profile width along X), XZ (pushed along Y, width along X,
//             height along Z) or YZ (pushed along X, width along Y, height along Z). A negative distance
//             pushes the other way. profile is
//             { shape: 'rect', width, height } | { shape: 'circle', diameter } | { shape: 'polygon', points }
// A hole step cuts into the part so far from one of its faces:
//   hole      { diameter, depth, at: [u, v], pattern, face }  face is top (default, cuts along -Z),
//             bottom (+Z), front (the -Y side, cuts along +Y), back (-Y), left (the -X side, +X) or
//             right (-X); depth is measured from that face of the part's bounding box and null cuts
//             through. at is [x, y] on top and bottom, [x, z] on front and back, [y, z] on left and right.
//             pattern is
//             { kind: 'single' } | { kind: 'circle', count, diameter } | { kind: 'grid', count: [nx, ny], spacing: [dx, dy] }
//             head is optional: a wider opening for the bolt head, measured from where the hole enters the
//             part, which on a stepped part is not always its outermost face:
//             { type: 'counterbore', diameter, depth } | { type: 'countersink', diameter, angle } with angle
//             the full angle of the cone in degrees and diameter its width at the surface
// An edge step rounds or bevels edges of the part so far:
//   edge      { kind: 'fillet' | 'chamfer', distance, edges }  distance is the fillet radius or the
//             chamfer size; edges picks 'all', 'top' or 'bottom' (in the highest or lowest XY plane)
//             or 'vertical' (parallel to Z)
// Pattern and mirror steps repeat an earlier body step, combined the way that step was (fuse or cut):
//   pattern   { source: id, kind: 'linear', count, spacing: [dx, dy, dz] }  copies 2..count, each one
//             spacing further on; or { source, kind: 'circular', count, axis, centre: [x, y, z], angle }
//             spread over angle degrees around an axis through centre (360 spaces them evenly)
//   mirror    { source: id | 'part', plane: 'XY' | 'XZ' | 'YZ', offset }  a mirror image across the plane at
//             offset along its normal; source 'part' mirrors the whole part so far and joins the two
// Every step has a stable id (s1, s2, ...) and a type. The part may name a material for its mass.

export const featureTypes = ['box', 'cylinder', 'extrude', 'hole', 'edge', 'pattern', 'mirror']
export const bodyTypes = ['box', 'cylinder', 'extrude']
export const edgeSelections = { all: 'All edges', top: 'Top edges', bottom: 'Bottom edges', vertical: 'Vertical edges' }
const edgeLimit = [0.1, 100]
export const sketchPlanes = { XY: 'XY (top)', XZ: 'XZ (front)', YZ: 'YZ (side)' }
// Hole faces: the axis the hole runs along, which side of the part it starts from, and its [u, v] axes.
export const holeFaces = {
  top: { label: 'Top (+Z)', axis: 2, side: 1, plane: [0, 1] },
  bottom: { label: 'Bottom (−Z)', axis: 2, side: -1, plane: [0, 1] },
  front: { label: 'Front (−Y)', axis: 1, side: -1, plane: [0, 2] },
  back: { label: 'Back (+Y)', axis: 1, side: 1, plane: [0, 2] },
  left: { label: 'Left (−X)', axis: 0, side: -1, plane: [1, 2] },
  right: { label: 'Right (+X)', axis: 0, side: 1, plane: [1, 2] },
}
// The kinds of hole; plain has no head.
export const holeHeads = { plain: 'Plain', counterbore: 'Counterbore', countersink: 'Countersink' }
const countersinkAngles = [30, 150]
// Densities in g/cm³.
export const materials = {
  aluminium: { label: 'Aluminium 6061', density: 2.7 },
  steel: { label: 'Steel', density: 7.85 },
  stainless: { label: 'Stainless steel 304', density: 8.0 },
  abs: { label: 'ABS', density: 1.04 },
  pla: { label: 'PLA', density: 1.24 },
  nylon: { label: 'Nylon PA12', density: 1.01 },
}
export const defaultMaterial = 'aluminium'
export const featureOps = ['new', 'fuse', 'cut', 'intersect']
export const featureLimits = { steps: 40, size: [0.1, 2000], position: 2000, points: 200, holes: 200 }
export const featureLabels = { box: 'Box', cylinder: 'Cylinder', extrude: 'Extrude', hole: 'Hole', edge: 'Edges', pattern: 'Pattern', mirror: 'Mirror' }
// Steps that change an existing part rather than adding a body.
export const modifierTypes = ['hole', 'edge', 'pattern', 'mirror']

export const featureDefaults = {
  steps: [
    { id: 's1', type: 'box', op: 'new', size: [90, 60, 10], at: [0, 0, 0] },
    { id: 's2', type: 'cylinder', op: 'fuse', diameter: 32, height: 14, at: [0, 0, 10], axis: 'z' },
    { id: 's3', type: 'hole', diameter: 14, depth: null, at: [0, 0], pattern: { kind: 'single' } },
    { id: 's4', type: 'hole', diameter: 6.6, depth: null, at: [0, 0], pattern: { kind: 'grid', count: [2, 2], spacing: [70, 40] } },
  ],
}

// A new step of a type, placed so it does something visible on the default part.
export function newFeatureStep(type, id) {
  if (type === 'box') return { id, type, op: 'fuse', size: [20, 20, 10], at: [0, 0, 10] }
  if (type === 'cylinder') return { id, type, op: 'fuse', diameter: 20, height: 10, at: [0, 0, 10], axis: 'z' }
  if (type === 'extrude') return { id, type, op: 'fuse', profile: { shape: 'rect', width: 60, height: 8 }, distance: 6, at: [0, 0, 10] }
  if (type === 'edge') return { id, type, kind: 'fillet', distance: 1, edges: 'top' }
  if (type === 'pattern') return { id, type, source: 's2', kind: 'linear', count: 3, spacing: [20, 0, 0] }
  if (type === 'mirror') return { id, type, source: 'part', plane: 'YZ', offset: 0 }
  return { id, type: 'hole', diameter: 6, depth: null, at: [0, 0], pattern: { kind: 'single' } }
}

export function nextFeatureId(steps) {
  const used = steps.map(({ id }) => Number(/^s(\d+)$/.exec(id)?.[1] ?? 0))
  return 's' + (Math.max(0, ...used) + 1)
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const size = (value) => finite(value) && value >= featureLimits.size[0] && value <= featureLimits.size[1]
const place = (value) => finite(value) && Math.abs(value) <= featureLimits.position
const vector = (value, length, valid) => Array.isArray(value) && value.length === length && value.every(valid)
const count = (value, max) => Number.isInteger(value) && value >= 1 && value <= max

// Where a hole step's holes go, in XY.
export function holeCentres({ at, pattern }) {
  const [x, y] = at
  if (pattern.kind === 'circle') {
    return Array.from({ length: pattern.count }, (_, index) => {
      const angle = 2 * Math.PI * index / pattern.count
      return [x + pattern.diameter / 2 * Math.cos(angle), y + pattern.diameter / 2 * Math.sin(angle)]
    })
  }
  if (pattern.kind === 'grid') {
    const [nx, ny] = pattern.count
    const [dx, dy] = pattern.spacing
    const centres = []
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) centres.push([x + (i - (nx - 1) / 2) * dx, y + (j - (ny - 1) / 2) * dy])
    return centres
  }
  return [[x, y]]
}

// How far a hole's head goes in from the surface, in mm.
export function headDepth({ diameter, head }) {
  return head.type === 'counterbore' ? head.depth : (head.diameter - diameter) / 2 / Math.tan(head.angle * Math.PI / 360)
}

// A head for a hole, about the size a socket or flat head screw of that diameter needs.
export function newHead(type, diameter) {
  if (type === 'plain') return undefined
  const hole = Number.isFinite(diameter) ? diameter : 6
  const round = (value) => Math.max(0.1, Math.round(value * 10) / 10)
  return type === 'counterbore' ? { type, diameter: round(hole * 1.7), depth: round(hole) } : { type, diameter: round(hole * 2), angle: 90 }
}

function headProblem(step) {
  const { head } = step
  if (!['counterbore', 'countersink'].includes(head?.type)) return 'head type must be counterbore or countersink; leave head out for a plain hole.'
  const name = 'the ' + head.type
  if (!size(head.diameter) || head.diameter <= step.diameter) return name + ' diameter must be larger than the hole, up to 2000 mm.'
  if (head.type === 'counterbore') {
    if (!size(head.depth)) return name + ' depth must be between 0.1 and 2000 mm.'
  } else if (!finite(head.angle) || head.angle < countersinkAngles[0] || head.angle > countersinkAngles[1]) return name + ' angle must be between ' + countersinkAngles.join(' and ') + ' degrees.'
  return step.depth !== null && headDepth(step) >= step.depth ? name + ' must be shallower than the hole.' : null
}

// Why one step is not valid, or null. index is its place in the list; earlier are the steps before it.
function stepProblem(step, index, earlier = []) {
  if (!step || typeof step !== 'object' || !/^s\d{1,6}$/.test(step.id ?? '')) return 'needs an id such as s1.'
  if (!featureTypes.includes(step.type)) return 'type must be box, cylinder, extrude, hole, edge, pattern or mirror.'
  if (step.type === 'pattern' || step.type === 'mirror') {
    if (index === 0) return 'a ' + step.type + ' needs a body before it.'
    const source = earlier.find(({ id }) => id === step.source)
    if (!(step.type === 'mirror' && step.source === 'part')) {
      if (!source || !bodyTypes.includes(source.type)) return 'source must be the id of an earlier box, cylinder or extrude step' + (step.type === 'mirror' ? ', or part.' : '.')
      if (source.op === 'intersect') return 'an intersect step cannot be repeated; use fuse or cut.'
    }
    if (step.type === 'mirror') {
      if (!(step.plane in sketchPlanes)) return 'plane must be XY, XZ or YZ.'
      return place(step.offset) ? null : 'offset must be a position in mm.'
    }
    if (!count(step.count, 50) || step.count < 2) return 'count must be a whole number from 2 to 50, the original included.'
    if (step.kind === 'linear') {
      return vector(step.spacing, 3, place) && step.spacing.some((value) => value !== 0) ? null : 'spacing must be [dx, dy, dz] in mm, not all zero.'
    }
    if (step.kind !== 'circular') return 'kind must be linear or circular.'
    if (!['x', 'y', 'z'].includes(step.axis)) return 'axis must be x, y or z.'
    if (!vector(step.centre, 3, place)) return 'centre must be [x, y, z] in mm.'
    return finite(step.angle) && step.angle > 0 && step.angle <= 360 ? null : 'angle must be more than 0 and at most 360 degrees.'
  }
  if (step.type === 'edge') {
    if (index === 0) return 'an edge finish needs a body before it.'
    if (!['fillet', 'chamfer'].includes(step.kind)) return 'kind must be fillet or chamfer.'
    if (!finite(step.distance) || step.distance < edgeLimit[0] || step.distance > edgeLimit[1]) return 'distance must be between ' + edgeLimit[0] + ' and ' + edgeLimit[1] + ' mm.'
    return step.edges in edgeSelections ? null : 'edges must be all, top, bottom or vertical.'
  }
  if (step.type === 'hole') {
    if (index === 0) return 'a hole needs a body before it.'
    if (!size(step.diameter)) return 'diameter must be between 0.1 and 2000 mm.'
    if (step.depth !== null && !size(step.depth)) return 'depth must be a size in mm, or null to cut through.'
    if (step.face !== undefined && !(step.face in holeFaces)) return 'face must be top, bottom, front, back, left or right.'
    if (!vector(step.at, 2, place)) return 'at must be a position [u, v] on the face in mm.'
    const pattern = step.pattern
    if (pattern?.kind === 'circle') {
      if (!count(pattern.count, featureLimits.holes) || !size(pattern.diameter)) return 'a circle pattern needs a hole count and a pattern diameter.'
    } else if (pattern?.kind === 'grid') {
      if (!vector(pattern.count, 2, (n) => count(n, 50)) || !vector(pattern.spacing, 2, (d) => finite(d) && d >= 0 && d <= featureLimits.size[1])) return 'a grid pattern needs [columns, rows] and [x, y] spacing.'
      if (pattern.count[0] * pattern.count[1] > featureLimits.holes) return 'a pattern can have at most ' + featureLimits.holes + ' holes.'
    } else if (pattern?.kind !== 'single') return 'pattern kind must be single, circle or grid.'
    return step.head === undefined ? null : headProblem(step)
  }
  const op = step.op
  if (index === 0 ? op !== 'new' : !['fuse', 'cut', 'intersect'].includes(op)) {
    return index === 0 ? 'the first body must use op new.' : 'op must be fuse, cut or intersect.'
  }
  if (!vector(step.at, 3, place)) return 'at must be [x, y, z] in mm.'
  if (step.type === 'box') return vector(step.size, 3, size) ? null : 'size must be [x, y, z], each between 0.1 and 2000 mm.'
  if (step.type === 'cylinder') {
    if (!size(step.diameter) || !size(step.height)) return 'diameter and height must be between 0.1 and 2000 mm.'
    return ['x', 'y', 'z'].includes(step.axis) ? null : 'axis must be x, y or z.'
  }
  const { profile, distance } = step
  if (step.plane !== undefined && !(step.plane in sketchPlanes)) return 'plane must be XY, XZ or YZ.'
  if (!finite(distance) || Math.abs(distance) < featureLimits.size[0] || Math.abs(distance) > featureLimits.size[1]) return 'distance must be between 0.1 and 2000 mm, negative to go down.'
  if (profile?.shape === 'rect') return size(profile.width) && size(profile.height) ? null : 'a rectangle needs width and height.'
  if (profile?.shape === 'circle') return size(profile.diameter) ? null : 'a circle needs a diameter.'
  if (profile?.shape === 'polygon') {
    const points = profile.points
    if (!Array.isArray(points) || points.length < 3 || points.length > featureLimits.points || !points.every((point) => vector(point, 2, place))) {
      return 'a polygon needs 3 to ' + featureLimits.points + ' [x, y] points.'
    }
    let area = 0
    points.forEach(([x1, y1], at) => { const [x2, y2] = points[(at + 1) % points.length]; area += x1 * y2 - x2 * y1 })
    return Math.abs(area) / 2 >= 0.01 ? null : 'the polygon has no area.'
  }
  return 'profile shape must be rect, circle or polygon.'
}

// Returns { step, message } for the first problem, or null.
export function validateFeatures(spec) {
  const steps = spec?.steps
  if (!Array.isArray(steps) || !steps.length) return { step: null, message: 'Add a body step to start the part.' }
  if (spec.material !== undefined && !(spec.material in materials)) return { step: null, message: 'material must be one of ' + Object.keys(materials).join(', ') + '.' }
  if (steps.length > featureLimits.steps) return { step: null, message: 'A part can have at most ' + featureLimits.steps + ' steps.' }
  const seen = new Set()
  for (const [index, step] of steps.entries()) {
    const problem = stepProblem(step, index, steps.slice(0, index))
    if (problem) return { step: index, message: 'Step ' + (index + 1) + ': ' + problem }
    if (seen.has(step.id)) return { step: index, message: 'Step ' + (index + 1) + ': the id ' + step.id + ' is used twice.' }
    seen.add(step.id)
  }
  return null
}

// A short description of a step for lists and MCP readouts.
export function describeStep(step) {
  const mm = (value) => Number(value.toFixed(3)) + ''
  if (step.type === 'box') return step.size.map(mm).join(' × ') + ' mm'
  if (step.type === 'cylinder') return 'Ø' + mm(step.diameter) + ' × ' + mm(step.height) + ' mm' + (step.axis === 'z' ? '' : ', ' + step.axis.toUpperCase() + ' axis')
  if (step.type === 'extrude') {
    const { profile } = step
    const shape = profile.shape === 'rect' ? mm(profile.width) + ' × ' + mm(profile.height) : profile.shape === 'circle' ? 'Ø' + mm(profile.diameter) : profile.points.length + '-point outline'
    return shape + ', ' + mm(step.distance) + ' mm' + (step.plane && step.plane !== 'XY' ? ' on ' + step.plane : '')
  }
  if (step.type === 'pattern') {
    return step.count + ' × ' + step.source + (step.kind === 'linear' ? ' every (' + step.spacing.map(mm).join(', ') + ') mm' : ' over ' + mm(step.angle) + '° around ' + step.axis.toUpperCase())
  }
  if (step.type === 'mirror') return (step.source === 'part' ? 'whole part' : step.source) + ' across ' + step.plane + (step.offset ? ' at ' + mm(step.offset) : '')
  if (step.type === 'edge') return (step.kind === 'fillet' ? 'R' + mm(step.distance) + ' round' : mm(step.distance) + ' mm chamfer') + ', ' + edgeSelections[step.edges].toLowerCase()
  const holes = holeCentres(step).length
  const { head } = step
  return (holes > 1 ? holes + ' × ' : '') + 'Ø' + mm(step.diameter) + ' ' + (step.depth === null ? 'through' : mm(step.depth) + ' deep') + (step.face && step.face !== 'top' ? ' from ' + step.face : '') +
    (head ? ', ' + head.type + ' Ø' + mm(head.diameter) + ' × ' + (head.type === 'counterbore' ? mm(head.depth) + ' deep' : mm(head.angle) + '°') : '')
}

// Mass and the rest of a built part's properties. stats: { volume (mm³), area (mm²), size (mm) }.
export function partProperties(stats, material = defaultMaterial) {
  const { label, density } = materials[material]
  const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places
  return {
    size_mm: stats.size, volume_mm3: round(stats.volume, 1), area_mm2: round(stats.area, 1),
    material, material_label: label, density_g_cm3: density, mass_g: round(stats.volume / 1000 * density, 2),
  }
}

// Where each copy of a pattern goes: [{ move: [dx, dy, dz] }] or [{ turn: degrees }], without the original.
export function patternCopies(step) {
  return Array.from({ length: step.count - 1 }, (_, index) => {
    const n = index + 1
    if (step.kind === 'linear') return { move: step.spacing.map((value) => value * n) }
    const gap = step.angle >= 360 ? 360 / step.count : step.angle / (step.count - 1)
    return { turn: gap * n }
  })
}

// Where a hole step's cylinders start and which way they run: [{ base: [x, y, z], direction }] and
// the length, for a part whose bounding box is [[minX, minY, minZ], [maxX, maxY, maxZ]].
export function holeCuts(step, bounds) {
  const { axis, side, plane } = holeFaces[step.face ?? 'top']
  const [low, high] = bounds
  const face = side > 0 ? high[axis] : low[axis]
  // Each cut starts 1 mm outside the face and runs into the part.
  const start = face + side
  const length = step.depth === null ? high[axis] - low[axis] + 2 : step.depth + 1
  const direction = [0, 0, 0]
  direction[axis] = -side
  return {
    length,
    cuts: holeCentres(step).map(([u, v]) => {
      const base = [0, 0, 0]
      base[plane[0]] = u
      base[plane[1]] = v
      base[axis] = start
      return { base, direction }
    }),
  }
}
