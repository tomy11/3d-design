import { ProjectionCamera, makeProjectedEdges } from 'replicad'
import { readHoleTable } from './hole-table.js'
import { readFaces } from './step-kernel.js'

// What a production drawing needs of a solid, in mm. Open CASCADE must be ready.

const curvePoints = 96
const tidy = (value) => Math.round(value * 1e4) / 1e4 + 0

function polylines(edges) {
  return edges.map((edge) => {
    const count = edge.geomType === 'LINE' ? 1 : curvePoints
    const points = Array.from({ length: count + 1 }, (_, index) => {
      const point = edge.pointAt(index / count)
      const place = [tidy(point.x), tidy(point.y)]
      point.delete()
      return place
    })
    edge.delete()
    return points
  })
}

// The solid's edges seen from direction with xAxis to the right, hidden ones apart.
function project(solid, direction, xAxis) {
  const camera = new ProjectionCamera([0, 0, 0], direction, xAxis)
  try {
    const { visible, hidden } = makeProjectedEdges(solid, camera)
    return { visible: polylines(visible), hidden: polylines(hidden) }
  } finally {
    camera.delete()
  }
}

// Returns { bounds: [low, high], round, front, side, holes, other }. front is seen from +Z, X right and Y
// up. side is seen from +X, Y up, so its horizontal is -Z: placed right of front, the +Z side of the part
// is next to it (third angle). round is the diameter of an outline that is one full circle, or null.
export function readDrawing(solid) {
  // Before meshing, which would widen the box by the mesh tolerance.
  const box = solid.boundingBox.bounds
  const mesh = solid.mesh({ tolerance: 0.035, angularTolerance: 0.15 })
  const { vertices } = mesh
  // Open CASCADE's box may be loose round free-form faces. Mesh points lie on the part, so they win there.
  const bounds = [0, 1].map((end) => [0, 1, 2].map((axis) => {
    let reach = end ? -Infinity : Infinity
    for (let at = axis; at < vertices.length; at += 3) reach = end ? Math.max(reach, vertices[at]) : Math.min(reach, vertices[at])
    return tidy(Math.abs(box[end][axis] - reach) > 0.05 ? reach : box[end][axis])
  }))
  const faces = readFaces(solid, mesh)
  const [width, height] = [0, 1].map((axis) => bounds[1][axis] - bounds[0][axis])
  const rim = faces.find(({ type, hole, radius, sweep, direction }) => type === 'cylinder' && !hole && Math.abs(direction[2]) > 1 - 1e-6 &&
    sweep > Math.PI * 2 - 0.01 && Math.abs(radius * 2 - width) < 1e-3 && Math.abs(radius * 2 - height) < 1e-3)
  return {
    bounds, round: rim ? tidy(rim.radius * 2) : null,
    front: project(solid, [0, 0, 1], [1, 0, 0]), side: project(solid, [1, 0, 0], [0, 0, -1]),
    ...readHoleTable(faces, mesh),
  }
}
