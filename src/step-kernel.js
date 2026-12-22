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
