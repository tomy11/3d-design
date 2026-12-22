import { draw, drawCircle, drawRectangle, makeBox, makeCylinder, measureArea, measureVolume, setOC } from 'replicad'
import initCascade from 'replicad-opencascadejs'
import cascadeWasm from 'replicad-opencascadejs/wasm?url'
import { validateAdapter } from './adapter-spec'
import { unpackStep } from './step-file'
import { readFaces, readStep } from './step-kernel'
import { clipToAxis, validateTrace } from './trace-spec'
import { featureLabels, holeCuts, patternCopies, validateFeatures } from './feature-spec'

let startup
function init() {
  startup ??= initCascade({ locateFile: () => cascadeWasm })
    .then(setOC)
    .catch((error) => { startup = undefined; throw error })
  return startup
}

export async function runAdapter(action, dimensions) {
  const error = validateAdapter(dimensions)
  if (error) throw new Error(error)
  await init()
  const { diameter, thickness, bore, pitch, hole, count } = dimensions
  let solid = makeCylinder(diameter / 2, thickness)
  try {
    const holes = [[0, 0, bore / 2]]
    for (let index = 0; index < count; index++) {
      const angle = 2 * Math.PI * index / count
      holes.push([pitch / 2 * Math.cos(angle), pitch / 2 * Math.sin(angle), hole / 2])
    }
    for (const [x, y, radius] of holes) {
      const tool = makeCylinder(radius, thickness + 2, [x, y, -1])
      try {
        const next = solid.cut(tool)
        solid.delete()
        solid = next
      } finally {
        tool.delete()
      }
    }
    return await output(action, solid)
  } finally {
    solid.delete()
  }
}

async function output(action, solid, { tolerance = 0.035, faces = false } = {}) {
  if (action === 'step') return await solid.blobSTEP().text()
  const mesh = solid.mesh({ tolerance, angularTolerance: 0.15 })
  const { vertices, normals, triangles } = mesh
  // Volume (mm³) and surface area (mm²) come from the exact solid, not the mesh.
  return {
    positions: Float32Array.from(vertices, (value) => value / 1000), normals: Float32Array.from(normals), indices: Uint32Array.from(triangles),
    volume: measureVolume(solid), area: measureArea(solid),
    ...(faces && { faces: readFaces(solid, mesh) }),
  }
}

function outline(points) {
  const pen = draw(points[0])
  for (const point of points.slice(1)) pen.lineTo(point)
  return pen.close()
}

// A loop is { points } or a true circle { circle: [cx, cy, r] }.
function drawLoop(loop) {
  return loop.circle ? drawCircle(loop.circle[2]).translate(loop.circle[0], loop.circle[1]) : outline(loop.points)
}

function polygonOf(loop) {
  if (!loop.circle) return loop.points
  const [cx, cy, r] = loop.circle
  return Array.from({ length: 96 }, (_, index) => {
    const angle = index / 96 * Math.PI * 2
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)]
  })
}

// Replaces solid with solid <op> tool and frees both inputs.
function combine(solid, tool, op) {
  if (!solid) return tool
  try {
    const next = solid[op](tool)
    solid.delete()
    return next
  } finally {
    tool.delete()
  }
}

// Each region is extruded from z0 for depth, with its holes cut clean through.
// With blind set (single-view extrude), a region may have its own height and a hole its own
// depth, both measured from the front face, which faces the viewer at the top of the region.
function extrudeRegions(regions, z0, depth, blind = false) {
  let solid = null
  for (const region of regions) {
    const height = blind && region.height ? region.height : depth
    let part = drawLoop(region.outer).sketchOnPlane('XY', z0).extrude(height)
    for (const hole of region.holes) {
      // A blind cut starts its depth below the front face; a through cut overshoots both faces by 1 mm.
      const tool = blind && hole.depth && hole.depth < height
        ? drawLoop(hole).sketchOnPlane('XY', z0 + height - hole.depth).extrude(hole.depth + 1)
        : drawLoop(hole).sketchOnPlane('XY', z0 - 1).extrude(height + 2)
      part = combine(part, tool, 'cut')
    }
    solid = combine(solid, part, 'fuse')
  }
  return solid
}

// Rounds or bevels every edge lying on a front face.
function finishEdges(solid, regions, thickness, edge) {
  if (!edge || edge.kind === 'none') return solid
  const fronts = [...new Set(regions.map((region) => region.height || thickness))]
  const filter = (finder) => finder.either(fronts.map((z) => (f) => f.inPlane('XY', z)))
  try {
    const next = edge.kind === 'fillet' ? solid.fillet(edge.size, filter) : solid.chamfer(edge.size, filter)
    solid.delete()
    return next
  } catch {
    throw new Error('The ' + (edge.kind === 'fillet' ? 'rounding' : 'chamfer') + ' of ' + edge.size + ' mm does not fit this outline. Try a smaller size.')
  }
}

// Image axes of each view: front looks along -Z, right along -X, top along -Y.
const viewTurns = { front: null, right: [90, [0, 1, 0]], top: [-90, [1, 0, 0]] }

function revolveRegions(regions, axis) {
  let solid = null
  const body = (points) => outline(points).sketchOnPlane('XY').revolve([0, 1, 0], { origin: [0, 0, 0] })
  for (const region of regions) {
    const outer = clipToAxis(polygonOf(region.outer), axis)
    if (outer.length < 3) continue
    let part = body(outer)
    for (const hole of region.holes) {
      const cut = clipToAxis(polygonOf(hole), axis)
      if (cut.length >= 3) part = combine(part, body(cut), 'cut')
    }
    solid = combine(solid, part, 'fuse')
  }
  if (!solid) throw new Error('Nothing of the outline lies on the right of the revolve axis.')
  return solid
}

function extent(regions) {
  let largest = 0
  for (const { outer } of regions) {
    for (const [x, y] of polygonOf(outer)) largest = Math.max(largest, Math.abs(x), Math.abs(y))
  }
  return largest
}

export async function runTrace(action, spec) {
  const error = validateTrace(spec)
  if (error) throw new Error(error)
  await init()
  let solid = null
  try {
    if (spec.mode === 'revolve') solid = revolveRegions(spec.views.front, spec.axis)
    else if (spec.mode === 'extrude') {
      solid = extrudeRegions(spec.views.front, 0, spec.thickness, true)
      solid = finishEdges(solid, spec.views.front, spec.thickness, spec.edge)
    }
    else {
      // Every view is extruded through the whole part, and the solid is what all of them share.
      const reach = Math.max(...Object.values(spec.views).map(extent)) + 5
      for (const [name, regions] of Object.entries(spec.views)) {
        let block = extrudeRegions(regions, -reach, reach * 2)
        if (viewTurns[name]) block = block.rotate(viewTurns[name][0], [0, 0, 0], viewTurns[name][1])
        solid = combine(solid, block, 'intersect')
      }
    }
    if (!solid) throw new Error('The traced outline produced no solid.')
    return await output(action, solid)
  } finally {
    solid?.delete()
  }
}

// An imported STEP file (see step-file.js). Its STEP export is the file as it was imported. The mesh
// comes with the unit the file was written in, the solid's exact size in mm and its faces for picking.
export async function runStep(action, data) {
  const bytes = await unpackStep(data)
  if (action === 'step') return new TextDecoder().decode(bytes)
  await init()
  const { solid, unit } = readStep(bytes)
  try {
    const [low, high] = solid.boundingBox.bounds
    const size = high.map((value, axis) => Math.round((value - low[axis]) * 1000) / 1000)
    // Large parts get a coarser mesh, so a robot base does not take as many triangles as a hundred flanges.
    const mesh = await output(action, solid, { tolerance: Math.max(0.035, Math.hypot(...size) / 4000), faces: true })
    if (!mesh.indices.length || !(mesh.volume > 0)) throw new Error('The solid in the STEP file is not closed.')
    return { ...mesh, size, unit }
  } finally {
    solid.delete()
  }
}

const runners = { adapter: runAdapter, trace: runTrace, feature: runFeature, step: runStep }
export const runKernel = (kind, action, payload) => runners[kind](action, payload)

const axes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
const sketchNormals = { XY: [0, 0, 1], XZ: [0, 1, 0], YZ: [1, 0, 0] }

// The solid a body step makes, before it is combined with the part.
function featureBody(step) {
  const [x, y, z] = step.at
  if (step.type === 'box') {
    const [sx, sy, sz] = step.size
    return makeBox([x - sx / 2, y - sy / 2, z], [x + sx / 2, y + sy / 2, z + sz])
  }
  if (step.type === 'cylinder') return makeCylinder(step.diameter / 2, step.height, [x, y, z], axes[step.axis])
  const { profile, distance } = step
  const plane = step.plane ?? 'XY'
  const sketch = profile.shape === 'rect' ? drawRectangle(profile.width, profile.height)
    : profile.shape === 'circle' ? drawCircle(profile.diameter / 2) : outline(profile.points)
  // The sketch is centred on at; it is pushed along +Z, +Y or +X (the other way when negative).
  const along = sketchNormals[plane].map((value) => value * Math.sign(distance))
  return sketch.sketchOnPlane(plane, [x, y, z]).extrude(Math.abs(distance), { extrusionDirection: along })
}

// Holes cut into the part so far from the chosen face of its bounding box (see holeCuts).
function cutHoles(solid, step) {
  const { length, cuts } = holeCuts(step, solid.boundingBox.bounds)
  for (const { base, direction } of cuts) solid = combine(solid, makeCylinder(step.diameter / 2, length, base, direction), 'cut')
  return solid
}

// Rounds or bevels the chosen edges. The kernel refuses sizes that do not fit, which is reported as such.
function finishFeatureEdges(solid, step) {
  const [[, , bottom], [, , top]] = solid.boundingBox.bounds
  const filter = step.edges === 'top' ? (edge) => edge.inPlane('XY', top)
    : step.edges === 'bottom' ? (edge) => edge.inPlane('XY', bottom)
      : step.edges === 'vertical' ? (edge) => edge.inDirection('Z') : undefined
  let next
  try {
    next = step.kind === 'fillet' ? solid.fillet(step.distance, filter) : solid.chamfer(step.distance, filter)
  } catch {
    throw new Error('A ' + (step.kind === 'fillet' ? 'rounding' : 'chamfer') + ' of ' + step.distance + ' mm does not fit these edges. Try a smaller size or other edges.')
  }
  solid.delete()
  return next
}

const mirrorOrigins = { YZ: (offset) => [offset, 0, 0], XZ: (offset) => [0, offset, 0], XY: (offset) => [0, 0, offset] }

// Repeats an earlier body step (pattern) or mirrors it or the whole part (mirror). Each copy is built
// afresh from the source step, since transforming a shape frees the original.
function repeatFeature(solid, step, steps) {
  if (step.type === 'mirror' && step.source === 'part') {
    return combine(solid, solid.clone().mirror(step.plane, mirrorOrigins[step.plane](step.offset)), 'fuse')
  }
  const source = steps.find(({ id }) => id === step.source)
  const op = source.op === 'cut' ? 'cut' : 'fuse'
  if (step.type === 'mirror') return combine(solid, featureBody(source).mirror(step.plane, mirrorOrigins[step.plane](step.offset)), op)
  for (const copy of patternCopies(step)) {
    const body = featureBody(source)
    solid = combine(solid, copy.move ? body.translate(copy.move) : body.rotate(copy.turn, step.centre, axes[step.axis]), op)
  }
  return solid
}

// How many separate solids the part is now: 0 means nothing is left, more than 1 means it fell apart.
function pieces(solid) {
  const solids = solid.solids
  for (const piece of solids) piece.delete()
  return solids.length
}

// Runs every step in order. A failure names the step, so the panel can point at it.
export async function runFeature(action, spec) {
  const problem = validateFeatures(spec)
  if (problem) throw new Error(problem.message)
  await init()
  let solid = null
  try {
    for (const [index, step] of spec.steps.entries()) {
      const name = 'Step ' + (index + 1) + ' (' + featureLabels[step.type] + ')'
      try {
        solid = step.type === 'hole' ? cutHoles(solid, step) : step.type === 'edge' ? finishFeatureEdges(solid, step)
          : step.type === 'pattern' || step.type === 'mirror' ? repeatFeature(solid, step, spec.steps) : step.op === 'new' ? featureBody(step) : combine(solid, featureBody(step), step.op)
      } catch (cause) {
        throw new Error(name + ' could not be built. ' + (cause?.message ?? String(cause)))
      }
      const count = pieces(solid)
      if (!count) throw new Error(name + ' leaves nothing of the part. Check its size, position and Boolean.')
      // A part is one solid, so a body that does not overlap it, or a cut that splits it, is refused.
      if (count > 1) throw new Error(name + ' leaves the part in ' + count + ' separate pieces. Make it overlap the part, or cut less.')
    }
    return await output(action, solid)
  } finally {
    solid?.delete()
  }
}
