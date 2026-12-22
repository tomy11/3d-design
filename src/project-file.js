import { validateAdapter, adapterFields } from './adapter-spec.js'
import { driveIds } from './drive.js'
import { decodeTrace } from './trace-state.js'
import { featureDefaults, validateFeatures } from './feature-spec.js'
import { decodeLibrary, legacyIds } from './part-library.js'
import { decodeStep } from './step-file.js'
import { decodePrograms } from './robot-programs.js'

export const PROJECT_EXTENSION = 'assemblylab'
export const desktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
const maxBytes = 16 * 1024 * 1024

async function command(name, args) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke(name, args)
}

export async function openNativeProject() {
  return command('open_project')
}

function download(data, name, type) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// A project as the text of its file.
export const encodeProject = (project) => JSON.stringify({ format: 'assembly-lab', version: 1, ...project }, null, 2)

export async function saveProject(document, name) {
  // The limit files are opened with, so what is saved can be opened again.
  if (new Blob([document]).size > maxBytes) throw new Error('This project exceeds 16 MB. Delete imported parts or images to save it.')
  if (desktop) return command('save_project', { document })
  download(document, name || 'assembly-lab.' + PROJECT_EXTENSION, 'application/json')
  return true
}

// Raw bytes and their kind and name in headers, so large files are not turned into JSON.
async function sendExport(command, kind, data, stem, extra = {}) {
  const { invoke } = await import('@tauri-apps/api/core')
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
  return invoke(command, bytes, { headers: { 'x-export-kind': kind, 'x-export-stem': stem, ...extra } })
}

// Saves a GLB from the workbench: a save dialog on the desktop, a download in the browser.
export async function saveGlb(buffer, stem) {
  if (desktop) return sendExport('save_glb', 'glb', buffer, stem)
  download(buffer, stem + '.glb', 'model/gltf-binary')
  return true
}

// Writes an MCP export into the desktop export folder and returns { path, bytes }.
export async function writeExport(kind, data, stem, revision) {
  if (!desktop) throw Object.assign(new Error('Exports through MCP need the desktop app.'), { code: 'DESKTOP_ONLY' })
  return sendExport('write_export', kind, data, stem, { 'x-export-revision': String(revision) })
}

// Saves a URScript program: a save dialog on the desktop, a download in the browser.
export async function saveScript(script, name) {
  if (desktop) return sendExport('save_script', 'script', script, 'ur10e-taught-program')
  download(script, name, 'text/plain')
  return true
}

export async function saveStep(document, name = 'flange-adapter.step') {
  if (desktop) return command('save_step', { document, name })
  download(document, name, 'model/step')
  return true
}

// A production drawing or hole table, by the ending of its name: .pdf or .csv. Both are text.
export async function saveDocument(document, name) {
  if (desktop) return command('save_document', { document, name })
  download(document, name, name.endsWith('.pdf') ? 'application/pdf' : 'text/csv;charset=utf-8')
  return true
}

const vector = (item, length, limit = 1000) => Array.isArray(item) && item.length === length &&
  item.every((value) => Number.isFinite(value) && Math.abs(value) <= limit)

export async function readBrowserProject(file) {
  if (file.size > maxBytes) throw new Error('This project exceeds 16 MB.')
  return file.text()
}

export function decodeProject(source, { modes, parts, joints }) {
  const document = JSON.parse(source)
  const validAngles = (values) => vector(values, 6) && values.every((value, index) => Math.abs(value) <= joints[index].limit)
  const ids = (items, valid) => Array.isArray(items) && items.every((id) => valid.includes(id))
  const id = (value, valid) => value === null || valid.includes(value)
  const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max
  const integer = (value, min, max) => Number.isInteger(value) && between(value, min, max)
  const clause = (condition, message) => { if (!condition) throw new Error(message) }
  clause(document?.format === 'assembly-lab' && document.version === 1, 'Unsupported Assembly Lab project format.')
  const { workspace, frame, pose, taught, adapter, selected, hidden, isolated, expanded, transforms, camera,
    grid, wireframe, snap, section, showAxes, explosion, service } = document
  // Projects from before the program length could change are 120 frames (4 s) long.
  const teachLength = document.teachLength ?? 120
  const validLength = (length) => integer(length, 30, 1800)
  const validKeys = (keys, length) => Array.isArray(keys) && keys.length <= length + 1 && keys.every((key, index) =>
    integer(key?.frame, 0, length) && validAngles(key.angles) && [undefined, 'joint', 'linear'].includes(key.motion) &&
    (key.speed === undefined || between(key.speed, 0.001, 5000)) &&
    (!index || key.frame > keys[index - 1].frame))
  clause(validLength(teachLength), 'Invalid taught program length.')
  clause(modes.includes(workspace) && integer(frame, 0, workspace === 'pick' ? 240 : workspace === 'teach' ? teachLength : 120) && validAngles(pose), 'Invalid workspace or pose.')
  clause(validKeys(taught, teachLength), 'Invalid taught timeline.')
  // Projects from before there could be several programs have only the taught one.
  const programs = decodePrograms(document.programs, { keys: taught, length: teachLength }, (keys, length) => validLength(length) && validKeys(keys, length))
  clause(!validateAdapter(adapter), 'The project has invalid adapter dimensions.')
  clause(id(selected, parts) && id(isolated, parts) && ids(hidden, parts) && ids(expanded, parts), 'Invalid scene hierarchy.')
  clause(transforms && !Array.isArray(transforms) && typeof transforms === 'object' && Object.entries(transforms).every(([key, value]) =>
    parts.includes(key) && vector(value?.position, 3) && vector(value?.rotation, 3, 1e6) && vector(value?.scale, 3)), 'Invalid object transforms.')
  clause(vector(camera?.position, 3) && vector(camera?.target, 3) &&
    Math.hypot(...camera.position.map((value, index) => value - camera.target[index])) >= 0.01, 'Invalid camera state.')
  clause([grid, wireframe, snap, section?.enabled, showAxes].every((value) => typeof value === 'boolean') &&
    ['x', 'y', 'z'].includes(section.axis) && between(section.offset, -1500, 1500) && between(explosion, 0, 1), 'Invalid viewport settings.')
  clause(integer(service?.joint, 0, 5) && between(service.separation, 0, 1) &&
    id(service.part, driveIds) && ids(service.hidden, driveIds), 'Invalid service settings.')
  // Traced parts were added later, so older projects have none.
  clause(document.cadSource === undefined || ['adapter', 'trace', 'feature', 'step'].includes(document.cadSource), 'Invalid CAD source.')
  // Feature parts came later still; older projects start from the example part.
  const featureProblem = document.features === undefined ? null : validateFeatures(document.features)
  clause(!featureProblem, 'The project has an invalid feature part. ' + featureProblem?.message)
  // So was mounting a part on the tool flange in Pick & Place.
  const pickTool = document.pickTool ?? { mounted: false, retarget: false }
  clause([pickTool.mounted, pickTool.retarget].every((value) => typeof value === 'boolean'), 'Invalid tool mounting.')
  const traced = document.trace === undefined ? null : decodeTrace(document.trace)
  const cadSource = document.cadSource ?? 'adapter'
  clause(document.library !== undefined || cadSource !== 'step', 'Invalid CAD source.')
  // The part list came after that; older projects have one part of each kind.
  const library = document.library === undefined
    ? { ...decodeLibrary(undefined), active: legacyIds[cadSource], mounted: legacyIds[cadSource] }
    : decodeLibrary(document.library, decodePart)
  return { ...document, teachLength, programs, traced, library, features: document.features === undefined ? featureDefaults : { steps: document.features.steps, ...(document.features.material ? { material: document.features.material } : {}) }, pickTool: { mounted: pickTool.mounted, retarget: pickTool.retarget }, cadSource, adapter: Object.fromEntries(adapterFields.map(({ id: key }) => [key, adapter[key]])) }
}

// One part's data in a project's part list, checked and in the form the workbench keeps it.
function decodePart(kind, data) {
  if (kind === 'adapter') {
    const problem = validateAdapter(data)
    if (problem) throw new Error(problem)
    return Object.fromEntries(adapterFields.map(({ id }) => [id, data[id]]))
  }
  if (kind === 'feature') {
    const problem = validateFeatures(data)
    if (problem) throw new Error(problem.message)
    return { steps: data.steps, ...(data.material ? { material: data.material } : {}) }
  }
  if (kind === 'step') return decodeStep(data)
  return decodeTrace(data)
}
