import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adapterDefaults } from '../src/adapter-spec.js'
import { featureDefaults } from '../src/feature-spec.js'
import { decodeProject } from '../src/project-file.js'
import { decodeTrace, emptyTrace, serializeTrace } from '../src/trace-state.js'
import { defaultTraceSettings } from '../src/trace.js'

const pixel = 'data:image/png;base64,iVBORw0KGgo='
const context = { modes: ['inspect', 'cad'], parts: ['base', 'shoulder'], joints: Array.from({ length: 6 }, () => ({ limit: 6.3 })) }

function project(extra = {}) {
  return {
    format: 'assembly-lab', version: 1, workspace: 'cad', frame: 0, pose: [0, 0, 0, 0, 0, 0], taught: [],
    adapter: adapterDefaults, selected: null, hidden: [], isolated: null, expanded: ['base'], transforms: {},
    camera: { position: [1, 1, 1], target: [0, 0, 0] }, grid: true, wireframe: false, snap: false,
    section: { enabled: false, axis: 'x', offset: 0 }, showAxes: true, explosion: 0,
    service: { joint: 0, part: null, hidden: [], separation: 0 }, ...extra,
  }
}

function tracedPart() {
  const front = {
    imageId: 'img-1', settings: defaultTraceSettings, edited: true,
    regions: [{ outer: { points: [[0, 0], [10, 0], [10, 10]] }, holes: [{ circle: [5, 3, 1], diameter: 4 }] }],
    scale: { mode: 'points', width: 100, points: [[0, 0], [10, 0]], distance: 25 },
  }
  const trace = { ...emptyTrace, views: { ...emptyTrace.views, front } }
  return serializeTrace(trace, { 'img-1': { name: 'part.png', url: pixel }, 'img-unused': { name: 'x.png', url: pixel } })
}

test('serializeTrace embeds only the images in use, and decodeTrace reads them back', () => {
  const saved = tracedPart()
  assert.deepEqual(Object.keys(saved.images), ['img-1'])
  const { trace, images } = decodeTrace(JSON.parse(JSON.stringify(saved)))
  assert.equal(images['img-1'].name, 'part.png')
  assert.equal(trace.views.front.regions[0].holes[0].diameter, 4)
  assert.equal('images' in trace, false)
})

test('decodeTrace rejects images that are not embedded PNG or JPEG data', () => {
  const saved = tracedPart()
  assert.throws(() => decodeTrace({ ...saved, images: { 'img-1': { name: 'part.png', url: 'https://example.com/a.png' } } }), /Invalid traced part/)
  assert.throws(() => decodeTrace({ ...saved, images: {} }), /Invalid traced part/)
})

test('decodeTrace rejects a negative hole diameter', () => {
  const saved = tracedPart()
  saved.views.front.regions[0].holes[0].diameter = -1
  assert.throws(() => decodeTrace(saved), /Invalid traced part/)
})

test('decodeProject reads older projects without a traced part', () => {
  const result = decodeProject(JSON.stringify(project()), context)
  assert.equal(result.cadSource, 'adapter')
  assert.equal(result.traced, null)
  assert.deepEqual(Object.keys(result.adapter).sort(), Object.keys(adapterDefaults).sort())
})

test('decodeProject reads a traced part and its CAD source', () => {
  const result = decodeProject(JSON.stringify(project({ cadSource: 'trace', trace: tracedPart() })), context)
  assert.equal(result.cadSource, 'trace')
  assert.equal(result.traced.trace.views.front.scale.distance, 25)
})

test('decodeProject reads a feature part, and older projects start from the example part', () => {
  assert.deepEqual(decodeProject(JSON.stringify(project()), context).features, featureDefaults)
  const steps = [{ id: 's1', type: 'cylinder', op: 'new', diameter: 40, height: 8, at: [0, 0, 0], axis: 'z' }, { id: 's2', type: 'hole', diameter: 5, depth: 3, at: [0, 0], pattern: { kind: 'circle', count: 3, diameter: 20 } }]
  const result = decodeProject(JSON.stringify(project({ cadSource: 'feature', features: { steps } })), context)
  assert.equal(result.cadSource, 'feature')
  assert.deepEqual(result.features, { steps })
  assert.throws(() => decodeProject(JSON.stringify(project({ features: { steps: [{ ...steps[0], op: 'cut' }] } })), context), /invalid feature part\. Step 1/)
  assert.equal(decodeProject(JSON.stringify(project({ features: { steps, material: 'pla' } })), context).features.material, 'pla')
})

test('decodeProject keeps linear moves in the taught timeline and rejects unknown motions', () => {
  const taught = [{ frame: 0, angles: [0, 0, 0, 0, 0, 0] }, { frame: 60, angles: [1, 0, 0, 0, 0, 0], motion: 'linear' }]
  assert.equal(decodeProject(JSON.stringify(project({ taught })), context).taught[1].motion, 'linear')
  assert.throws(() => decodeProject(JSON.stringify(project({ taught: [taught[0], { ...taught[1], motion: 'arc' }] })), context), /taught timeline/)
})

test('decodeProject reads the program length and speeds, and older projects are 4 s long', () => {
  assert.equal(decodeProject(JSON.stringify(project()), context).teachLength, 120)
  const taught = [{ frame: 0, angles: [0, 0, 0, 0, 0, 0] }, { frame: 600, angles: [1, 0, 0, 0, 0, 0], motion: 'linear', speed: 250 }]
  const result = decodeProject(JSON.stringify(project({ teachLength: 900, taught })), context)
  assert.equal(result.teachLength, 900)
  assert.equal(result.taught[1].speed, 250)
  assert.throws(() => decodeProject(JSON.stringify(project({ taught })), context), /taught timeline/)
  assert.throws(() => decodeProject(JSON.stringify(project({ teachLength: 5000, taught })), context), /program length/)
  assert.throws(() => decodeProject(JSON.stringify(project({ teachLength: 900, taught: [taught[0], { ...taught[1], speed: -1 }] })), context), /taught timeline/)
})

test('decodeProject rejects malformed projects', () => {
  assert.throws(() => decodeProject(JSON.stringify({ ...project(), version: 2 }), context), /Unsupported/)
  assert.throws(() => decodeProject(JSON.stringify(project({ pose: [9, 0, 0, 0, 0, 0] })), context), /pose/)
  assert.throws(() => decodeProject(JSON.stringify(project({ selected: 'elbow' })), context), /hierarchy/)
  assert.throws(() => decodeProject(JSON.stringify(project({ cadSource: 'mesh' })), context), /CAD source/)
  assert.throws(() => decodeProject(JSON.stringify(project({ service: { joint: 0, part: 'nope', hidden: [], separation: 0 } })), context), /service/)
})

test('decodeTrace keeps pocket depths, region heights and the edge finish', () => {
  const saved = tracedPart()
  saved.views.front.regions[0].holes.push({ points: [[1, 1], [3, 1], [3, 3]], depth: 2 })
  saved.views.front.regions[0].height = 15
  saved.shape = { ...saved.shape, edge: { kind: 'chamfer', size: 0.5 } }
  const { trace } = decodeTrace(JSON.parse(JSON.stringify(saved)))
  assert.equal(trace.views.front.regions[0].holes[1].depth, 2)
  assert.equal(trace.views.front.regions[0].height, 15)
  assert.deepEqual(trace.shape.edge, { kind: 'chamfer', size: 0.5 })
  assert.throws(() => decodeTrace({ ...saved, shape: { ...saved.shape, edge: { kind: 'chamfer', size: 500 } } }), /Invalid traced part/)
})

test('decodeProject keeps tool mounting, and older projects have none', () => {
  assert.deepEqual(decodeProject(JSON.stringify(project()), context).pickTool, { mounted: false, retarget: false })
  const mounted = { mounted: true, retarget: true }
  assert.deepEqual(decodeProject(JSON.stringify(project({ pickTool: mounted })), context).pickTool, mounted)
  assert.throws(() => decodeProject(JSON.stringify(project({ pickTool: { mounted: 1, retarget: false } })), context), /tool mounting/)
})

test('decodeProject reads the part list, and older projects get one part of each kind', () => {
  const older = decodeProject(JSON.stringify(project({ cadSource: 'feature' })), context)
  assert.deepEqual(older.library.parts.map((part) => part.id), ['flange-adapter', 'feature-part', 'traced-part'])
  assert.equal(older.library.active, 'feature-part')
  const library = {
    parts: [
      { id: 'flange-adapter', name: 'Plate', kind: 'adapter', data: null },
      { id: 'part-1', name: 'Thick plate', kind: 'adapter', data: { ...adapterDefaults, thickness: 20, extra: 1 } },
      { id: 'part-2', name: 'Finger', kind: 'trace', data: tracedPart() },
      { id: 'part-3', name: 'Bracket', kind: 'feature', data: featureDefaults },
    ],
    current: { adapter: 'flange-adapter', feature: 'part-3', trace: 'part-2' }, active: 'flange-adapter', mounted: 'part-1',
  }
  // The current trace and feature parts are stored outside the list.
  const parts = library.parts.map((part) => part.kind === 'adapter' ? part : { ...part, data: null })
  const decoded = decodeProject(JSON.stringify(project({ library: { ...library, parts } })), context)
  assert.equal(decoded.library.mounted, 'part-1')
  const kept = { ...library, parts: [library.parts[0], { ...library.parts[1], current: false }] }
  const thick = decodeProject(JSON.stringify(project({ library: { ...kept, parts: [...kept.parts.map(({ current: _c, ...part }) => part), ...parts.slice(2)] } })), context)
  assert.deepEqual(thick.library.parts[1].data, { ...adapterDefaults, thickness: 20 }, 'unknown fields are dropped')
  const badPlate = { ...library, current: { ...library.current, trace: null }, parts: [library.parts[0], { ...library.parts[1], data: { ...adapterDefaults, thickness: -1 } }, parts[3]] }
  assert.throws(() => decodeProject(JSON.stringify(project({ library: { ...badPlate, parts: badPlate.parts.filter((part) => part.kind !== 'trace') } })), context), /Thick plate/)
  const stored = { ...library, current: { ...library.current, feature: 'part-3', trace: null }, parts: [library.parts[0], library.parts[1], parts[3]] }
  assert.equal(decodeProject(JSON.stringify(project({ library: stored })), context).library.current.trace, null)
})
