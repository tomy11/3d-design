import { cast, getOC } from 'replicad'
import { stepLengthUnit } from './step-file.js'

let count = 0

// Reads the one solid in a STEP file, in millimetres whatever unit the file uses. Open CASCADE must be
// ready. Returns { solid, unit }; the caller deletes the solid. Throws when the file cannot be read or
// does not hold exactly one closed solid.
export function readStep(bytes) {
  const oc = getOC()
  const name = 'import-' + ++count + '.step'
  oc.FS.writeFile('/' + name, bytes)
  const reader = new oc.STEPControl_Reader()
  let shape
  try {
    const status = reader.ReadFile(name)
    if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new Error('The STEP file is damaged or incomplete.')
    reader.TransferRoots()
    const read = reader.OneShape()
    if (read.IsNull()) {
      read.delete()
      throw new Error('The STEP file has no shapes in it.')
    }
    shape = cast(read)
  } finally {
    reader.delete()
    oc.FS.unlink('/' + name)
  }
  const solids = shape.solids
  shape.delete()
  if (solids.length !== 1) {
    for (const solid of solids) solid.delete()
    throw new Error(solids.length
      ? 'The STEP file has ' + solids.length + ' solids. Import a file with a single part.'
      : 'The STEP file has surfaces but no solid. Export it as a solid and import it again.')
  }
  return { solid: solids[0], unit: stepLengthUnit(new TextDecoder('latin1').decode(bytes)) }
}

// The faces of a solid for picking (see flange-frame.js) and finding holes (see hole-check.js), exact from the solid rather than its mesh.
// mesh is replicad's: { vertices, triangles, faceGroups }, in mm.
export function readFaces(solid, { vertices, triangles, faceGroups }) {
  const oc = getOC()
  const tuple = (item) => {
    const values = [item.X(), item.Y(), item.Z()]
    item.delete()
    return values
  }
  const known = new Map()
  for (const face of solid.faces) {
    const type = face.geomType
    if (type === 'PLANE') {
      const [centre, normal] = [face.center, face.normalAt()]
      known.set(face.hashCode, { type: 'plane', point: centre.toTuple(), direction: normal.toTuple() })
      centre.delete()
      normal.delete()
    } else if (type === 'CONE') known.set(face.hashCode, { type: 'cone' })
    else if (type === 'CYLINDRE') {
      const surface = new oc.BRepAdaptor_Surface(face.wrapped, true)
      const cylinder = surface.Cylinder()
      const axis = cylinder.Axis()
      known.set(face.hashCode, { type: 'cylinder', point: tuple(axis.Location()), direction: tuple(axis.Direction()), radius: cylinder.Radius(),
        sweep: Math.abs(surface.LastUParameter() - surface.FirstUParameter()) })
      for (const item of [axis, cylinder, surface]) item.delete()
    }
    face.delete()
  }
  const read = faceGroups.map(({ start, count, faceId }) => {
    const face = known.get(faceId) ?? { type: 'other' }
    if (face.type !== 'cylinder') return { start, count, ...face }
    // How far the wall reaches along its axis.
    let [from, to] = [Infinity, -Infinity]
    for (let at = start; at < start + count; at++) {
      const along = face.direction.reduce((sum, value, axis) => sum + value * (vertices[triangles[at] * 3 + axis] - face.point[axis]), 0)
      from = Math.min(from, along)
      to = Math.max(to, along)
    }
    // The wall of a hole faces its axis; that of a shaft faces away. Triangles wind outwards.
    let inward = 0
    for (let at = start; at < start + count; at += 3) {
      const [a, b, c] = [0, 1, 2].map((corner) => vertices.slice(triangles[at + corner] * 3, triangles[at + corner] * 3 + 3))
      const [u, v] = [b, c].map((point) => point.map((value, axis) => value - a[axis]))
      const middle = a.map((value, axis) => (value + b[axis] + c[axis]) / 3 - face.point[axis])
      const along = middle.reduce((sum, value, axis) => sum + value * face.direction[axis], 0)
      const out = middle.map((value, axis) => value - along * face.direction[axis])
      inward -= (u[1] * v[2] - u[2] * v[1]) * out[0] + (u[2] * v[0] - u[0] * v[2]) * out[1] + (u[0] * v[1] - u[1] * v[0]) * out[2]
    }
    return { start, count, ...face, from, to, hole: inward > 0 }
  })
  // The kernel build does not expose cones, so one is known by the hole it widens or ends: its points lie
  // on a straight taper round that hole's axis, with an edge as wide as the hole.
  const bores = read.filter(({ hole }) => hole)
  return read.map((face) => {
    if (face.type !== 'cone') return face
    const corners = Array.from(triangles.slice(face.start, face.start + face.count), (index) => vertices.slice(index * 3, index * 3 + 3))
    for (const { point, direction, radius } of bores) {
      let [first, last] = [null, null]
      const places = []
      for (const corner of corners) {
        const away = corner.map((value, axis) => value - point[axis])
        const along = away.reduce((sum, value, axis) => sum + value * direction[axis], 0)
        const place = [along, Math.hypot(...away.map((value, axis) => value - along * direction[axis]))]
        if (!first || along < first[0]) first = place
        if (!last || along > last[0]) last = place
        places.push(place)
      }
      if (last[0] - first[0] < 1e-6 || ![first, last].some(([, edge]) => Math.abs(edge - radius) < 0.01)) continue
      const slope = (last[1] - first[1]) / (last[0] - first[0])
      if (!places.every(([along, edge]) => Math.abs(first[1] + slope * (along - first[0]) - edge) < 0.01)) continue
      return { ...face, point, direction, from: first[0], to: last[0], ends: [first[1], last[1]], hole: true }
    }
    return { start: face.start, count: face.count, type: 'other' }
  })
}
