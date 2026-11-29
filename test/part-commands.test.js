import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boundingSize, createPartCommands } from '../src/part-commands.js'
import { featureDefaults } from '../src/feature-spec.js'

const spec = { mode: 'extrude', thickness: 10, views: { front: [] } }

function workbench(overrides = {}) {
  const state = {
    revision: 7, workspace: 'inspect', cadSource: 'adapter', busy: false, features: featureDefaults,
    trace: { result: { spec, sizes: { front: { width: 100, height: 40 } }, warnings: [], error: null }, built: null, upToDate: false },
    ...overrides,
  }
  const calls = []
  const commands = createPartCommands({
    read: () => state,
    effects: {
      buildTrace: async () => { calls.push('build'); return { positions: Float32Array.from([-0.05, -0.02, 0, 0.05, 0.02, 0.01]) } },
      showTrace: (built) => { calls.push('show'); state.trace = { ...state.trace, built, upToDate: true }; state.cadSource = 'trace'; state.workspace = 'cad' },
      step: async (body) => { calls.push('step ' + body); return 'ISO-10303-21;\n#1=MANIFOLD_SOLID_BREP(...);\nEND-ISO-10303-21;' },
      buildFeatures: async (built) => { calls.push('build features'); if (built.steps.some((step) => step.size?.[0] === 13)) throw new Error('Step 2 (Box) leaves nothing of the part.'); return { positions: Float32Array.from([0, 0, 0, 0.09, 0.06, 0.024]), volume: 60196, area: 15000 } },
      setFeatures: (built) => { calls.push('set features'); state.features = built; state.revision++ },
      sceneGlb: async () => ({ buffer: new ArrayBuffer(8), stem: 'universal-robots-ur10e', seconds: 4 }),
      write: async (kind, data, stem, revision) => { calls.push(['write', kind, stem, revision].join(' ')); return { path: '/exports/' + stem + '.' + kind, bytes: 42 } },
    },
  })
  return { state, calls, commands }
}

test('get_body for the traced part reports sizes and whether its solid is built', () => {
  const { commands } = workbench()
  assert.deepEqual(commands.tracedBody(), {
    id: 'traced-part', revision: 7, units: 'mm', mode: 'extrude', view_sizes: { front: { width: 100, height: 40 } },
    warnings: [], problem: null, solid: 'not_built',
  })
})

test('build_trace_solid builds, shows the part and returns its real size', async () => {
  const { calls, commands } = workbench()
  const body = await commands.build_trace_solid({ expected_revision: 7 })
  assert.equal(body.solid, 'built')
  assert.deepEqual(body.size_mm, [100, 40, 10])
  assert.deepEqual(calls, ['build', 'show'])
})

test('build_trace_solid refuses a stale revision or an invalid trace, building nothing', async () => {
  const stale = workbench()
  await assert.rejects(stale.commands.build_trace_solid({ expected_revision: 6 }), { code: 'REVISION_CONFLICT', revision: 7 })
  const invalid = workbench({ trace: { result: { error: 'Set the scale of the front view.' }, built: null, upToDate: false } })
  await assert.rejects(invalid.commands.build_trace_solid({ expected_revision: 7 }), { code: 'TRACE_INVALID', message: /scale/ })
  assert.deepEqual([...stale.calls, ...invalid.calls], [])
})

test('export_step exports the shown part by default and checks the traced solid first', async () => {
  const { state, calls, commands } = workbench()
  const adapter = await commands.export_step({ expected_revision: 7 })
  assert.deepEqual(adapter, { body: 'flange-adapter', revision: 7, path: '/exports/flange-adapter.step', bytes: 42, solids: 1 })
  await assert.rejects(commands.export_step({ expected_revision: 7, body: 'traced-part' }), { code: 'SOLID_NOT_BUILT' })
  await commands.build_trace_solid({ expected_revision: 7 })
  assert.equal((await commands.export_step({ expected_revision: 7 })).body, 'traced-part', 'follows the CAD source')
  state.trace = { ...state.trace, upToDate: false }
  await assert.rejects(commands.export_step({ expected_revision: 7, body: 'traced-part' }), { code: 'SOLID_OUT_OF_DATE' })
  await assert.rejects(commands.export_step({ expected_revision: 7, body: 'gearbox' }), { code: 'BODY_NOT_FOUND' })
  assert.deepEqual(calls.filter((call) => call.startsWith('write')), ['write step flange-adapter 7', 'write step traced-part 7'])
})

test('export_glb exports the open workspace, but not CAD mode', async () => {
  const { state, commands } = workbench()
  assert.deepEqual(await commands.export_glb({ expected_revision: 7 }), {
    workspace: 'inspect', revision: 7, path: '/exports/universal-robots-ur10e.glb', bytes: 42, animation_seconds: 4,
  })
  state.workspace = 'cad'
  await assert.rejects(commands.export_glb({ expected_revision: 7 }), { code: 'SCENE_NOT_EXPORTABLE' })
})

test('an edit that lands while an export is being made is reported as a conflict', async () => {
  const { state, calls, commands } = workbench()
  const exporting = commands.export_step({ expected_revision: 7 })
  state.revision = 8
  await assert.rejects(exporting, { code: 'REVISION_CONFLICT' })
  assert.equal(calls.some((call) => call.startsWith('write')), false, 'nothing is written')
})

test('boundingSize measures positions in metres as millimetres', () => {
  assert.deepEqual(boundingSize(Float32Array.from([0, 0, 0, 0.1, 0.02, 0.003])), [100, 20, 3])
  assert.deepEqual(boundingSize(new Float32Array()), [0, 0, 0])
})

test('get_body for the feature part lists its steps with summaries', () => {
  const { commands } = workbench()
  const body = commands.featureBody()
  assert.equal(body.id, 'feature-part')
  assert.equal(body.steps.length, 4)
  assert.deepEqual([body.steps[0].index, body.steps[0].summary, body.steps[0].type], [1, '90 × 60 × 10 mm', 'box'])
})

test('set_part_steps builds the new steps before replacing them, and returns the size', async () => {
  const { state, calls, commands } = workbench()
  const steps = [featureDefaults.steps[0], { id: 's2', type: 'hole', diameter: 8, depth: 4, at: [10, 0], pattern: { kind: 'single' } }]
  const body = await commands.set_part_steps({ expected_revision: 7, steps })
  assert.deepEqual(calls, ['build features', 'set features'])
  assert.equal(state.features.steps.length, 2)
  assert.equal(body.revision, 8)
  assert.deepEqual(body.size_mm, [90, 60, 24])
  assert.equal(body.properties.material, 'aluminium')
  assert.equal(body.properties.mass_g, 162.53)
})

test('set_part_steps can change the material, and refuses an unknown one', async () => {
  const { state, commands } = workbench()
  const body = await commands.set_part_steps({ expected_revision: 7, steps: featureDefaults.steps, material: 'steel' })
  assert.equal(state.features.material, 'steel')
  assert.equal(body.properties.mass_g, 472.54)
  await assert.rejects(commands.set_part_steps({ expected_revision: 8, steps: featureDefaults.steps, material: 'gold' }), { code: 'INVALID_STEPS', message: /material/ })
})

test('set_part_steps refuses invalid or failing steps and leaves the part unchanged', async () => {
  const { state, calls, commands } = workbench()
  await assert.rejects(commands.set_part_steps({ expected_revision: 7, steps: [{ id: 's1', type: 'box', op: 'fuse', size: [1, 1, 1], at: [0, 0, 0] }] }), { code: 'INVALID_STEPS', message: /^Step 1/ })
  await assert.rejects(commands.set_part_steps({ expected_revision: 6, steps: featureDefaults.steps }), { code: 'REVISION_CONFLICT' })
  const failing = [featureDefaults.steps[0], { id: 's2', type: 'box', op: 'intersect', size: [13, 1, 1], at: [500, 0, 0] }]
  await assert.rejects(commands.set_part_steps({ expected_revision: 7, steps: failing }), { code: 'BUILD_FAILED', message: /Step 2/ })
  assert.equal(state.features, featureDefaults)
  assert.deepEqual(calls, ['build features'])
})

test('export_step exports the feature part when it is the CAD source', async () => {
  const { calls, commands } = workbench({ cadSource: 'feature' })
  const saved = await commands.export_step({ expected_revision: 7 })
  assert.equal(saved.body, 'feature-part')
  assert.deepEqual(calls, ['step feature-part', 'write step feature-part 7'])
})

test('get_body for the feature part builds it when needed and reports its properties or its problem', async () => {
  const { calls, commands } = workbench()
  const body = await commands.readFeaturePart()
  assert.deepEqual(calls, ['build features'])
  assert.equal(body.properties.volume_mm3, 60196)
  assert.equal(body.problem, null)
  const built = workbench({ featureStats: { volume: 1000, area: 600, size: [10, 10, 10] } })
  assert.equal((await built.commands.readFeaturePart()).properties.mass_g, 2.7)
  assert.deepEqual(built.calls, [], 'a built part is not built again')
  const failing = workbench({ features: { steps: [featureDefaults.steps[0], { id: 's2', type: 'box', op: 'fuse', size: [13, 1, 1], at: [500, 0, 0] }] } })
  const broken = await failing.commands.readFeaturePart()
  assert.equal(broken.properties, null)
  assert.match(broken.problem, /^Step 2/)
})
