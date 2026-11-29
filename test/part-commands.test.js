import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boundingSize, createPartCommands } from '../src/part-commands.js'

const spec = { mode: 'extrude', thickness: 10, views: { front: [] } }

function workbench(overrides = {}) {
  const state = {
    revision: 7, workspace: 'inspect', cadSource: 'adapter',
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
