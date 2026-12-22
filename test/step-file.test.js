import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, test } from 'node:test'
import initCascade from 'replicad-opencascadejs'
import { makeBox, makeCompound, makeCylinder, measureVolume, setOC } from 'replicad'
import { addPart, decodeLibrary, defaultLibrary, encodeLibrary, openPart } from '../src/part-library.js'
import { decodeStep, packStep, stepBudget, stepLengthUnit, stepLimit, stepPartName, unpackStep } from '../src/step-file.js'
import { readStep } from '../src/step-kernel.js'

const encode = (text) => new TextEncoder().encode(text)
const millimetre = 'SI_UNIT(.MILLI.,.METRE.)'
let plate

before(async () => {

  setOC(await initCascade({ wasmBinary: readFileSync(new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)), print() {}, printErr() {} }))

  // A 60 × 40 × 10 mm plate with a 10 mm hole.
  plate = await makeBox([0, 0, 0], [60, 40, 10]).cut(makeCylinder(5, 12, [30, 20, -1])).blobSTEP().text()
})

const near = (actual, expected, slack) => assert.ok(Math.abs(actual - expected) <= slack, actual + ' vs ' + expected)
function check(text, unit, scale) {
  assert.notEqual(text, scale === 1 ? null : plate)
  const read = readStep(encode(text))
  assert.equal(read.unit, unit)
  const [low, high] = read.solid.boundingBox.bounds
  high.forEach((value, axis) => near(value - low[axis], [60, 40, 10][axis] * scale, 1e-4 * scale))
  near(measureVolume(read.solid) / scale ** 3, 24000 - Math.PI * 250, 0.01)
  read.solid.delete()
}

test('a STEP solid is read in millimetres whatever unit the file uses', () => {
  check(plate, 'mm', 1)
  check(plate.replace(millimetre, 'SI_UNIT($,.METRE.)'), 'm', 1000)
  check(plate.replace(millimetre, 'SI_UNIT(.CENTI.,.METRE.)'), 'cm', 10)
  // An inch, given the way CAD programs write it: 25.4 of a millimetre unit.
  const inch = plate.replace(/#(\d+) = \( LENGTH_UNIT\(\) NAMED_UNIT\(\*\) SI_UNIT\(\.MILLI\.,\.METRE\.\) \);/, (_, id) =>
    `#${id} = ( CONVERSION_BASED_UNIT('INCH',#9002) LENGTH_UNIT() NAMED_UNIT(#9003) );
#9001 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#9002 = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9001);
#9003 = DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);`)
  check(inch, 'inch', 25.4)
})

test('stepLengthUnit says when a file names no unit or several', () => {
  assert.equal(stepLengthUnit('ISO-10303-21;'), null)
  const context = (id) => `#${id}0=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#${id}))REPRESENTATION_CONTEXT('',''));`
  assert.equal(stepLengthUnit(context(1) + context(2) + '#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));#2=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.));'), 'mixed')
})

test('files that are not one solid are refused with the reason', async () => {
  const two = await makeCompound([makeBox([0, 0, 0], [1, 1, 1]), makeBox([5, 0, 0], [6, 1, 1])]).blobSTEP().text()
  assert.throws(() => readStep(encode(two)), /has 2 solids/)
  const face = await makeBox([0, 0, 0], [1, 1, 1]).faces[0].blobSTEP().text()
  assert.throws(() => readStep(encode(face)), /no solid/)
  assert.throws(() => readStep(encode(plate.slice(0, plate.length / 2))), /damaged or incomplete/)
  assert.throws(() => readStep(encode('ISO-10303-21;\nHEADER;ENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n')), /no shapes/)
  // The reader still works after a failure.
  check(plate, 'mm', 1)
})

test('a STEP file is kept in the project byte for byte', async () => {
  const data = await packStep('Flange.STEP', encode('\ufeff\r\n' + plate))
  assert.equal(data.file, 'Flange.STEP')
  assert.ok(data.gzip.length < plate.length / 2)
  assert.equal(new TextDecoder().decode(await unpackStep(data)), plate)

  let library = addPart(defaultLibrary(), { kind: 'step', name: stepPartName(data.file), data })
  assert.deepEqual([library.current.step, library.active], ['part-1', 'part-1'])
  const decode = (kind, value) => kind === 'step' ? decodeStep(value) : value
  for (const active of ['part-1', 'flange-adapter']) {
    library = openPart(library, active)
    const opened = decodeLibrary(JSON.parse(JSON.stringify(encodeLibrary(library))), decode)
    assert.deepEqual(opened.parts.find((part) => part.id === 'part-1'), { id: 'part-1', name: 'Flange', kind: 'step', data })
    assert.equal(opened.active, active)
  }
  // Projects from before STEP parts have no current one.
  const old = encodeLibrary(defaultLibrary())
  delete old.current.step
  assert.equal(decodeLibrary(old, decode).current.step, null)
})

test('files and stored data that are not STEP are refused', async () => {
  await assert.rejects(packStep('a.step', encode('solid ascii stl')), /not a STEP file/)
  await assert.rejects(packStep('a.step', encode('x ISO-10303-21;')), /not a STEP file/)
  await assert.rejects(packStep('a.step', new Uint8Array(stepLimit + 1)), /larger than 20 MB/)
  const data = await packStep('a.step', encode(plate))
  for (const broken of [null, {}, { ...data, gzip: 'nope' }, { ...data, gzip: data.gzip + '!' }, { ...data, file: '' }, { ...data, bytes: 0 }]) assert.throws(() => decodeStep(broken), /invalid/)
  await assert.rejects(unpackStep({ gzip: data.gzip.slice(0, 400) }), /damaged/)
})

test('a project refuses more STEP data than its file can hold', () => {
  const data = { file: 'a.step', bytes: 1, gzip: 'H'.repeat(stepBudget / 2) }
  let library = addPart(defaultLibrary(), { kind: 'step', data })
  library = addPart(library, { kind: 'step', data })
  assert.throws(() => addPart(library, { kind: 'step', data }), /12 MB/)
  assert.equal(addPart(library, { kind: 'adapter', data: {} }).parts.length, 6)
})

test('stepPartName makes a part name from a file name', () => {
  assert.equal(stepPartName('ISO  9409 flange.stp'), 'ISO 9409 flange')
  assert.equal(stepPartName('.step'), 'STEP part')
  assert.equal(stepPartName('x'.repeat(90) + '.step').length, 60)
})
