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

// The faces of a solid for picking (see flange-frame.js), exact from the solid rather than its mesh.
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
    } else if (type === 'CYLINDRE') {
      const surface = new oc.BRepAdaptor_Surface(face.wrapped, true)
      const cylinder = surface.Cylinder()
      const axis = cylinder.Axis()
      known.set(face.hashCode, { type: 'cylinder', point: tuple(axis.Location()), direction: tuple(axis.Direction()), radius: cylinder.Radius() })
      for (const item of [axis, cylinder, surface]) item.delete()
    }
    face.delete()
  }
  return faceGroups.map(({ start, count, faceId }) => {
    const face = known.get(faceId) ?? { type: 'other' }
    if (face.type !== 'cylinder') return { start, count, ...face }
    // How far the wall reaches along its axis.
    let [from, to] = [Infinity, -Infinity]
    for (let at = start; at < start + count; at++) {
      const along = face.direction.reduce((sum, value, axis) => sum + value * (vertices[triangles[at] * 3 + axis] - face.point[axis]), 0)
      from = Math.min(from, along)
      to = Math.max(to, along)
    }
    return { start, count, ...face, from, to }
  })
}
