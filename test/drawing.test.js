import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, test } from 'node:test'
import initCascade from 'replicad-opencascadejs'
import { makeBox, makeCylinder, setOC } from 'replicad'
import { readDrawing } from '../src/drawing-kernel.js'
import { describeHole, drawSheets, drawingScale } from '../src/drawing-sheet.js'
import { cutHoles } from '../src/hole-kernel.js'
import { datumPoint, holeCsv, nameHoles } from '../src/hole-table.js'
import { readStep } from '../src/step-kernel.js'

before(async () => {
  setOC(await initCascade({ wasmBinary: readFileSync(new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)), print() {}, printErr() {} }))
})

const hole = (change) => ({ type: 'hole', diameter: 6, depth: null, at: [0, 0], pattern: { kind: 'single' }, ...change })
// 90 × 60 × 12, with one hole of each kind.
function plate() {
  const steps = [
    hole({ diameter: 6.6, at: [35, 20] }),
    hole({ diameter: 6.6, at: [-35, 20], head: { type: 'counterbore', diameter: 11, depth: 5 } }),
    hole({ diameter: 6.6, at: [-35, -20], head: { type: 'countersink', diameter: 13.2, angle: 90 } }),
    hole({ diameter: 5, at: [35.25, -20.5], depth: 7 }),
    hole({ diameter: 5, at: [10, 10], depth: 4, face: 'bottom' }),
    hole({ diameter: 8, at: [-10, 10], face: 'bottom', head: { type: 'counterbore', diameter: 14, depth: 3 } }),
    // Two blind holes that share an axis, with a web between.
    hole({ diameter: 4, at: [0, -10], depth: 5 }), hole({ diameter: 4, at: [0, -10], depth: 3, face: 'bottom' }),
    hole({ diameter: 4, at: [0, 6], depth: 10, face: 'left' }),
  ]
  return steps.reduce(cutHoles, makeBox([-45, -30, 0], [45, 30, 12]))
}
const at = (holes, x, y) => holes.filter((item) => item.x === x && item.y === y).map(({ x: _x, y: _y, ...rest }) => rest)

test('the hole table has the place, size, depth, kind and side of every hole along Z', async () => {
  const check = ({ holes, other }) => {
    assert.equal(holes.length, 8)
    assert.equal(other, 1)
    const plain = { depth: null, type: 'plain', from: null, head: null }
    assert.deepEqual(at(holes, 35, 20), [{ ...plain, diameter: 6.6 }])
    assert.deepEqual(at(holes, -35, 20), [{ ...plain, diameter: 6.6, type: 'counterbore', from: 'front', head: { diameter: 11, depth: 5 } }])
    assert.deepEqual(at(holes, -35, -20), [{ ...plain, diameter: 6.6, type: 'countersink', from: 'front', head: { diameter: 13.2, angle: 90 } }])
    assert.deepEqual(at(holes, 35.25, -20.5), [{ ...plain, diameter: 5, depth: 7, from: 'front' }])
    assert.deepEqual(at(holes, 10, 10), [{ ...plain, diameter: 5, depth: 4, from: 'back' }])
    assert.deepEqual(at(holes, -10, 10), [{ ...plain, diameter: 8, type: 'counterbore', from: 'back', head: { diameter: 14, depth: 3 } }])
    assert.deepEqual(at(holes, 0, -10).map(({ depth, from }) => [depth, from]).sort(), [[3, 'back'], [5, 'front']])
  }
  check(readDrawing(plate()))
  // The same from the STEP file that goes out with the drawing.
  check(readDrawing(readStep(new Uint8Array(await plate().blobSTEP().arrayBuffer())).solid))
})

test('a drill point does not add to the depth, and stacked heads are called stepped', () => {
  const drilled = makeBox([-20, -20, 0], [20, 20, 20]).cut(makeCylinder(3, 11, [0, 0, 10]))
    .cut(makeCylinder(3, 20, [0, 0, 0]).chamfer(2.9, (edge) => edge.inPlane('XY', 0)).translate(0, 0, 7.1))
  const [found] = readDrawing(drilled).holes
  assert.deepEqual([found.type, found.depth, found.from], ['plain', 10, 'front'])
  const twice = [hole({ head: { type: 'counterbore', diameter: 10, depth: 3 } }), hole({ face: 'bottom', head: { type: 'counterbore', diameter: 10, depth: 3 } })].reduce(cutHoles, makeBox([-20, -20, 0], [20, 20, 20]))
  assert.deepEqual(readDrawing(twice).holes.map(({ type, diameter }) => [type, diameter]), [['stepped', 6]])
})

test('views are seen from the front and the right, in third angle', () => {
  // A boss on the front, right of the middle and above it.
  const part = readDrawing(makeBox([-30, -20, 0], [30, 20, 10]).fuse(makeBox([10, 5, 10], [20, 15, 25])))
  assert.deepEqual(part.bounds, [[-30, -20, 0], [30, 20, 25]])
  assert.equal(part.round, null)
  const has = (lines, x, y) => lines.flat().some((point) => Math.hypot(point[0] - x, point[1] - y) < 1e-3)
  assert.ok(has(part.front.visible, 10, 5) && has(part.front.visible, 20, 15) && has(part.front.visible, -30, -20))
  // From +X the front, +Z, is on the left.
  assert.ok(has(part.side.visible, -25, 5) && has(part.side.visible, -25, 15) && has(part.side.visible, 0, -20))
  assert.equal(readDrawing(makeCylinder(55, 12)).round, 110)
})

test('holes alike share a letter and are measured from the chosen datum', () => {
  const one = { diameter: 6, depth: null, type: 'plain', from: null, head: null }
  const holes = [{ ...one, x: 10, y: 0 }, { ...one, diameter: 20, x: 0, y: 0 }, { ...one, x: -10, y: 0 }]
  const box = [[-45, -30, 0], [45, 30, 12]]
  assert.deepEqual(nameHoles(holes, datumPoint('origin', box)).map(({ tag, x, y }) => [tag, x, y]), [['A1', -10, 0], ['A2', 10, 0], ['B1', 0, 0]])
  const named = nameHoles(holes, datumPoint('corner', box))
  assert.deepEqual(named.map(({ tag, x, y }) => [tag, x, y]), [['A1', 35, 30], ['A2', 55, 30], ['B1', 45, 30]])
  const [head, first, , last, end] = holeCsv(named, 'corner').split('\r\n')
  assert.equal(head, '\uFEFFHole,X (mm),Y (mm),Diameter (mm),Depth (mm),Type,Head diameter (mm),Head depth (mm),Head angle (deg),From,Datum')
  assert.equal(first, 'A1,35,30,6,Through,Plain,,,,,Lower left corner')
  assert.equal(last, 'B1,45,30,20,Through,Plain,,,,,Lower left corner')
  assert.equal(end, '')
  assert.equal(describeHole({ ...one, depth: 8, from: 'back', type: 'countersink', head: { diameter: 12, angle: 90 } }), "Ø6 × 8 deep, c'sink Ø12 × 90°, from back")
  assert.equal(nameHoles(Array.from({ length: 28 }, (_, index) => ({ ...one, diameter: index + 1, x: 0, y: 0 })), [0, 0]).at(-1).tag, 'AB1')
})

test('sheets are a sound PDF at a standard scale', () => {
  assert.equal(drawingScale([90, 60, 12], { width: 150, height: 130 }), 1)
  assert.equal(drawingScale([900, 60, 12], { width: 150, height: 130 }), 1 / 10)
  const part = readDrawing(plate())
  const options = { name: 'Plate (a)', date: '2026-12-22', datum: 'origin', material: 'Steel' }
  const sound = (pdf, pages) => {
    assert.match(pdf, /^%PDF-1\.4\n[\x20-\x7e\n]*%%EOF\n$/)
    assert.equal(pdf.match(/\/Type \/Page /g).length, pages)
    const [, table] = /startxref\n(\d+)\n/.exec(pdf)
    const offsets = [...pdf.slice(Number(table)).matchAll(/^(\d{10}) 00000 n /gm)].map((match) => Number(match[1]))
    offsets.forEach((offset, index) => assert.ok(pdf.startsWith(index + 1 + ' 0 obj\n', offset)))
    for (const [, length, body] of pdf.matchAll(/\/Length (\d+) >>\nstream\n([^]*?)\nendstream/g)) assert.equal(body.length, Number(length))
  }
  const pdf = drawSheets(part, options)
  sound(pdf, 1)
  assert.ok(pdf.includes('(Plate \\(a\\)) Tj') && pdf.includes('(35.25) Tj') && pdf.includes('(1:1) Tj'))
  assert.ok(pdf.includes('1 hole does not run along Z and is not in the hole table.'))
  // Text the font lacks becomes a picture, once however often it is used.
  const drawn = []
  const thai = drawSheets(part, { ...options, name: 'แผ่นยึด', rasterize: (text) => { drawn.push(text); return { width: 2, height: 1, alpha: [0, 255] } } })
  sound(thai, 1)
  assert.deepEqual(drawn, ['แผ่นยึด'])
  // A long table goes on its own sheets.
  const many = Array.from({ length: 90 }, (_, index) => ({ ...part.holes[0], x: index }))
  sound(drawSheets({ ...part, holes: many }, options), 3)
  sound(drawSheets({ ...part, holes: [] }, options), 1)
})
