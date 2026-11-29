import { CommandError } from './robot-commands.js'
import { describeStep, partProperties, validateFeatures } from './feature-spec.js'

// MCP commands for parts and exports: describe or build the traced part, describe or replace the
// feature part's steps, export STEP and GLB.
// The workbench supplies read() and the effects. Every call names the revision it read, so an
// export is always of the state the client inspected.

const bodies = ['flange-adapter', 'traced-part', 'feature-part']

// read() returns { revision, workspace, cadSource, busy, features: { steps, material },
//   featureStats: { volume, area, size } of the built part, or null while it is not built,
//   trace: { result: { spec, sizes, warnings, error }, built: spec | null, upToDate } }.
// effects: { buildTrace(spec) -> mesh, showTrace(spec), buildFeatures(spec) -> mesh,
//   setFeatures(spec) (one Undo step, shown in CAD mode), step(body) -> STEP text,
//   sceneGlb() -> { buffer, stem, seconds }, write(kind, data, stem, revision) -> { path, bytes } }.
export function createPartCommands({ read, effects }) {
  function fail(code, message) {
    return new CommandError(code, message, read().revision)
  }

  function checkRevision(expected) {
    const { revision } = read()
    if (expected !== revision) {
      throw new CommandError('REVISION_CONFLICT', 'The project has changed. Read it again and retry with its revision.', revision)
    }
  }

  // The traced part as get_body reports it: what is traced, its sizes and whether a solid is built.
  function tracedBody() {
    const { revision, trace } = read()
    const { result, built, upToDate } = trace
    return {
      id: 'traced-part', revision, units: 'mm',
      mode: result.spec?.mode ?? null,
      view_sizes: result.sizes ?? {},
      warnings: result.warnings ?? [],
      problem: result.error ?? null,
      solid: built ? (upToDate ? 'built' : 'out_of_date') : 'not_built',
    }
  }

  // The feature part as get_body reports it: its steps, each with a short description.
  function featureBody() {
    const { revision, features, featureStats } = read()
    return {
      id: 'feature-part', revision, units: 'mm',
      steps: features.steps.map((step, index) => ({ index: index + 1, summary: describeStep(step), ...step })),
      properties: featureStats ? partProperties(featureStats, features.material) : null,
    }
  }

  // get_body for the feature part: builds it first when it has not been built yet, so the
  // properties are there even before CAD mode has been opened. A part that fails to build
  // reports why in problem, with no properties.
  async function readFeaturePart() {
    const body = featureBody()
    if (body.properties) return { ...body, problem: null }
    const { features, revision } = read()
    try {
      const mesh = await effects.buildFeatures(features)
      if (read().revision !== revision) return { ...featureBody(), problem: null }
      const stats = { volume: mesh.volume, area: mesh.area, size: boundingSize(mesh.positions) }
      return { ...body, properties: partProperties(stats, features.material), problem: null }
    } catch (cause) {
      return { ...body, problem: cause?.message ?? String(cause) }
    }
  }

  // Replaces the feature part's steps. The whole list is checked and built before anything changes,
  // so a failing step leaves the part as it was. One Undo step.
  async function set_part_steps({ expected_revision, steps, material } = {}) {
    checkRevision(expected_revision)
    const spec = { ...read().features, steps, ...(material === undefined ? {} : { material }) }
    const problem = validateFeatures(spec)
    if (problem) throw fail('INVALID_STEPS', problem.message)
    if (read().busy) throw fail('WORKBENCH_BUSY', 'The workbench is rebuilding. Retry in a moment.')
    let mesh
    try {
      mesh = await effects.buildFeatures(spec)
    } catch (cause) {
      throw fail('BUILD_FAILED', cause?.message ?? String(cause))
    }
    checkRevision(expected_revision)
    effects.setFeatures(spec)
    const stats = { volume: mesh.volume, area: mesh.area, size: boundingSize(mesh.positions) }
    return { ...featureBody(), size_mm: stats.size, properties: partProperties(stats, spec.material) }
  }

  // Builds the traced part's solid from its current outline and shows it in CAD mode.
  async function build_trace_solid({ expected_revision } = {}) {
    checkRevision(expected_revision)
    const { result } = read().trace
    if (result.error || !result.spec) throw fail('TRACE_INVALID', result.error ?? 'Trace an outline before building a solid.')
    const spec = result.spec
    let mesh
    try {
      mesh = await effects.buildTrace(spec)
    } catch (cause) {
      throw fail('BUILD_FAILED', 'Open CASCADE could not build the traced part. ' + (cause?.message ?? String(cause)))
    }
    checkRevision(expected_revision)
    effects.showTrace(spec)
    return { ...tracedBody(), solid: 'built', size_mm: boundingSize(mesh.positions) }
  }

  async function export_step({ expected_revision, body } = {}) {
    checkRevision(expected_revision)
    const state = read()
    const id = body ?? (state.cadSource === 'trace' ? 'traced-part' : state.cadSource === 'feature' ? 'feature-part' : 'flange-adapter')
    if (!bodies.includes(id)) throw fail('BODY_NOT_FOUND', 'body must be flange-adapter, traced-part or feature-part.')
    if (id === 'traced-part') {
      if (!state.trace.built) throw fail('SOLID_NOT_BUILT', 'Build the traced part first with build_trace_solid.')
      if (!state.trace.upToDate) throw fail('SOLID_OUT_OF_DATE', 'The trace changed after the solid was built. Call build_trace_solid again.')
    }
    let document
    try {
      document = await effects.step(id)
    } catch (cause) {
      throw fail('BUILD_FAILED', 'Open CASCADE could not make the STEP file. ' + (cause?.message ?? String(cause)))
    }
    checkRevision(expected_revision)
    const saved = await effects.write('step', document, id, state.revision)
    return { body: id, revision: state.revision, path: saved.path, bytes: saved.bytes, solids: (document.match(/MANIFOLD_SOLID_BREP/g) ?? []).length }
  }

  // Exports the scene of the open workspace, with its motion, as a GLB.
  async function export_glb({ expected_revision } = {}) {
    checkRevision(expected_revision)
    const state = read()
    if (state.workspace === 'cad') throw fail('SCENE_NOT_EXPORTABLE', 'CAD mode exports parts. Use export_step, or open another mode for a GLB.')
    const scene = await effects.sceneGlb()
    checkRevision(expected_revision)
    const saved = await effects.write('glb', scene.buffer, scene.stem, state.revision)
    return { workspace: state.workspace, revision: state.revision, path: saved.path, bytes: saved.bytes, animation_seconds: scene.seconds }
  }

  return { tracedBody, featureBody, readFeaturePart, set_part_steps, build_trace_solid, export_step, export_glb }
}

// The extent of a mesh's positions (metres) in millimetres, X, Y, Z.
export function boundingSize(positions) {
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], positions[index + axis])
      high[axis] = Math.max(high[axis], positions[index + axis])
    }
  }
  return high.map((value, axis) => (positions.length ? Math.round((value - low[axis]) * 1e6) / 1e3 : 0))
}
