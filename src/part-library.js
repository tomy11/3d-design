import { adapterDefaults } from './adapter-spec.js'
import { emptyTrace } from './trace-state.js'
import { stepBudget } from './step-file.js'
import { checkFlange } from './flange-frame.js'
import { checkPlacement } from './placed-parts.js'

// The project's parts: any number of flange adapters, step-built parts, traced parts and imported STEP
// files. Each kind
// has one editor in the workbench, so for every kind one part is "current": its data lives in that
// editor, and its own data field here is ignored (null when saved). The other parts keep their data
// here. Imported STEP files have no editor, so all of them keep their data here, the current one too.
// One part is active, the one CAD mode shows, and one is mounted on the tool flange.
//
// library: { parts: [{ id, name, kind, data }], current: { adapter, feature, trace, step } (part ids or
//   null when the project has no part of that kind), active, mounted }.
// data: adapter dimensions, a feature spec { steps, material? }, a trace { trace, images }, or a
//   STEP file { file, bytes, gzip } (see step-file.js).
// A STEP part may also have flange, its mounting frame and the part set against it (see flange-frame.js).
// It is kept beside the data, so the solid is not read again when it changes. So is placed, where a part
// of any kind stands in the robot scene (see placed-parts.js); a part without it is not there.

// The kinds with an editor. Only these can be started blank.
export const editorKinds = ['adapter', 'feature', 'trace']
export const partKinds = [...editorKinds, 'step']
export const kindLabels = { adapter: 'Flange adapter', feature: 'Part steps', trace: 'Traced part', step: 'STEP file' }
// The part ids projects had before there could be more than one of each kind. MCP clients may
// still use them for the current part of that kind. STEP parts came later; theirs only finds the current one.
export const legacyIds = { adapter: 'flange-adapter', feature: 'feature-part', trace: 'traced-part', step: 'step-part' }
const defaultNames = { adapter: 'Flange adapter', feature: 'Feature part', trace: 'Traced part', step: 'STEP part' }
export const nameLimit = 60
// The most parts a project holds. Adding, copying and opening a file all use it, so a project that can
// be made can be opened again.
export const partLimit = 200

export function defaultLibrary() {
  return {
    parts: editorKinds.map((kind) => ({ id: legacyIds[kind], name: defaultNames[kind], kind, data: null })),
    current: { ...legacyIds, step: null },
    active: legacyIds.adapter,
    mounted: legacyIds.adapter,
  }
}

// What a new part of a kind starts as.
export function blankPart(kind) {
  if (kind === 'adapter') return { ...adapterDefaults }
  if (kind === 'feature') return { steps: [{ id: 's1', type: 'box', op: 'new', size: [60, 40, 10], at: [0, 0, 0] }] }
  return { trace: emptyTrace, images: {} }
}

export const findPart = (library, id) => library.parts.find((part) => part.id === id) ?? null

// A part id from a client: an id in the project, or an old fixed id meaning the current part of its
// kind when no part has that id any more. Null when nothing matches.
export function resolvePartId(library, id) {
  if (findPart(library, id)) return id
  const kind = partKinds.find((key) => legacyIds[key] === id)
  return kind ? library.current[kind] : null
}

export function nextPartId(parts) {
  const used = parts.map((part) => Number(/^part-(\d+)$/.exec(part.id)?.[1] ?? 0))
  return 'part-' + (Math.max(0, ...used) + 1)
}

// A name for a new part that no other part has: "Feature part", then "Feature part 2" and so on.
export function freeName(parts, base) {
  const names = new Set(parts.map((part) => part.name))
  if (!names.has(base)) return base
  let number = 2
  while (names.has(base + ' ' + number)) number++
  return base + ' ' + number
}

export const defaultName = (kind) => defaultNames[kind]

// Returns the trimmed name, or throws a message when it cannot be used.
export function checkName(name) {
  const trimmed = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : ''
  if (!trimmed) throw new Error('A part needs a name.')
  if (trimmed.length > nameLimit) throw new Error('A part name can be at most ' + nameLimit + ' characters.')
  return trimmed
}

// The library with every part's data filled in, the current ones from live(kind).
export function fillData(library, live) {
  return {
    ...library,
    parts: library.parts.map((part) => library.current[part.kind] === part.id ? { ...part, data: live(part.kind) } : part),
  }
}

// The data of one part: the editor's for a current part, its own otherwise.
export function partData(library, id, live) {
  const part = findPart(library, id)
  if (!part) return null
  return library.current[part.kind] === id ? live(part.kind) : part.data
}

// Opening a part makes it active, and current for its kind.
export function openPart(library, id) {
  const part = findPart(library, id)
  if (!part) throw new Error('No part has the id ' + id + '.')
  return { ...library, current: { ...library.current, [part.kind]: id }, active: id }
}

// Adds a part and opens it. data is required; the name is made free when not given.
export function addPart(library, { kind, name, data, flange }) {
  if (!partKinds.includes(kind)) throw new Error('kind must be adapter, feature, trace or step.')
  if (library.parts.length >= partLimit) throw new Error('A project holds at most ' + partLimit + ' parts. Delete one to add another.')
  const stored = library.parts.reduce((sum, part) => sum + (part.kind === 'step' ? part.data.gzip.length : 0), 0)
  if (kind === 'step' && stored + data.gzip.length > stepBudget) {
    throw new Error('A project holds at most ' + stepBudget / 1024 / 1024 + ' MB of compressed STEP files. Delete one to add another.')
  }
  const id = nextPartId(library.parts)
  const part = { id, name: name === undefined ? freeName(library.parts, defaultNames[kind]) : checkName(name), kind, data, ...(flange && { flange }) }
  return openPart({ ...library, parts: [...library.parts, part] }, id)
}

// Sets or, with null, clears a STEP part's mounting frame and fitted part.
export function setFlange(library, id, flange) {
  const part = findPart(library, id)
  if (part?.kind !== 'step') throw new Error('Only a STEP part has a flange frame.')
  const { flange: _old, ...rest } = part
  if (flange?.fit.part === id) throw new Error('A flange cannot be fitted to itself.')
  const next = flange ? { ...rest, flange: checkFlange(flange, (other) => Boolean(findPart(library, other))) } : rest
  return { ...library, parts: library.parts.map((item) => item.id === id ? next : item) }
}

// Puts a part in the robot scene, moves it there or, with null, takes it out.
export function placePart(library, id, placement) {
  const part = findPart(library, id)
  if (!part) throw new Error('No part has the id ' + id + '.')
  const { placed: _old, ...rest } = part
  const next = placement ? { ...rest, placed: checkPlacement(placement) } : rest
  return { ...library, parts: library.parts.map((item) => item.id === id ? next : item) }
}

export function renamePart(library, id, name) {
  if (!findPart(library, id)) throw new Error('No part has the id ' + id + '.')
  const trimmed = checkName(name)
  return { ...library, parts: library.parts.map((part) => part.id === id ? { ...part, name: trimmed } : part) }
}

// Removes a part. The last part cannot be removed. When it was current for its kind, the next part of
// that kind becomes current; when it was active or mounted, the part that takes over is. A flange it was
// fitted to keeps its frame.
export function removePart(library, id) {
  const part = findPart(library, id)
  if (!part) throw new Error('No part has the id ' + id + '.')
  if (library.parts.length === 1) throw new Error('A project keeps at least one part.')
  const index = library.parts.indexOf(part)
  const parts = library.parts.filter((item) => item.id !== id)
    .map((item) => item.flange?.fit.part === id ? { ...item, flange: { ...item.flange, fit: { ...item.flange.fit, part: null } } } : item)
  const sameKind = parts.filter((item) => item.kind === part.kind)
  const current = { ...library.current }
  if (current[part.kind] === id) {
    // The part next to it in the list, so deleting a row leaves the selection close by.
    current[part.kind] = sameKind.find((item) => library.parts.indexOf(item) > index)?.id ?? sameKind.at(-1)?.id ?? null
  }
  const neighbour = parts[Math.min(index, parts.length - 1)].id
  const active = library.active === id ? (current[part.kind] ?? neighbour) : library.active
  const next = { ...library, parts, current, active, mounted: library.mounted === id ? active : library.mounted }
  // The part that becomes active must be current for its kind.
  return openPart(next, next.active)
}

// The kinds whose current part differs between two libraries: their editors need loading.
export const changedKinds = (from, to) => partKinds.filter((kind) => from.current[kind] !== to.current[kind] && to.current[kind])

// Whether a project file keeps a part's data in the fields of its kind's editor instead of the list.
const storedOutside = (kind, id, current) => editorKinds.includes(kind) && current[kind] === id

// For a project file: parts with their data, except the current ones, which the file keeps in its
// adapter, features and trace fields. encode(kind, data) turns stored data into file form.
export function encodeLibrary(library, encode = (kind, data) => data) {
  return {
    parts: library.parts.map((part) => ({
      id: part.id, name: part.name, kind: part.kind,
      data: storedOutside(part.kind, part.id, library.current) ? null : encode(part.kind, part.data),
      ...(part.flange && { flange: part.flange }),
      ...(part.placed && { placed: part.placed }),
    })),
    current: library.current, active: library.active, mounted: library.mounted,
  }
}

// Reads a library from a project file. decode(kind, data) checks and converts one part's file data,
// throwing when it is invalid. Projects from before the library get the three default parts.
export function decodeLibrary(value, decode) {
  if (value === undefined) return defaultLibrary()
  const fail = (message) => { throw new Error('Invalid part list. ' + message) }
  if (!value || !Array.isArray(value.parts) || !value.parts.length || value.parts.length > partLimit) fail('A project needs 1 to ' + partLimit + ' parts.')
  const ids = new Set()
  const current = {}
  for (const kind of partKinds) {
    const id = value.current?.[kind] ?? null
    if (id !== null && typeof id !== 'string') fail('Bad current part.')
    current[kind] = id
  }
  const parts = value.parts.map((part) => {
    if (typeof part?.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(part.id) || ids.has(part.id)) fail('Part ids must be unique.')
    ids.add(part.id)
    if (!partKinds.includes(part.kind)) fail('Unknown part kind.')
    let name
    try { name = checkName(part.name) } catch (error) { fail(error.message) }
    const outside = storedOutside(part.kind, part.id, current)
    if (outside !== (part.data === null)) fail('Only the current part of each kind is stored outside the list.')
    let data = null
    if (!outside) {
      try { data = decode(part.kind, part.data) } catch (error) { fail(name + ': ' + error.message) }
    }
    let flange
    if (part.kind === 'step' && part.flange !== undefined) {
      try { flange = checkFlange(part.flange, (other) => other !== part.id && value.parts.some((item) => item?.id === other)) } catch (error) { fail(name + ': ' + error.message) }
    }
    let placed
    if (part.placed !== undefined) {
      try { placed = checkPlacement(part.placed) } catch (error) { fail(name + ': ' + error.message) }
    }
    return { id: part.id, name, kind: part.kind, data, ...(flange && { flange }), ...(placed && { placed }) }
  })
  for (const kind of partKinds) {
    const id = current[kind]
    const sameKind = parts.filter((part) => part.kind === kind)
    if (id === null ? sameKind.length > 0 : findPart({ parts }, id)?.kind !== kind) fail('Each kind with parts needs a current part.')
  }
  const library = { parts, current, active: value.active, mounted: value.mounted }
  const active = findPart(library, value.active)
  if (!active || current[active.kind] !== active.id) fail('The active part must be current for its kind.')
  if (!findPart(library, value.mounted)) fail('The mounted part is missing.')
  return library
}
