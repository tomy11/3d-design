import { datumPoint, datums, nameHoles } from './hole-table.js'
import { createPdf } from './pdf.js'

// Lays a part's drawing out on A4 landscape sheets: a front and a side view with overall dimensions, the
// datum, every hole named, and the hole table, beside the views when it is short, else on its own sheets.

const page = { width: 297, height: 210 }
const frame = { left: 10, right: 287, bottom: 10, top: 200 }
const titleTop = 34
const rowHeight = 5
const columns = [['Hole', 11], ['X', 18], ['Y', 18], ['Description', 65]]
const tableWidth = columns.reduce((sum, [, width]) => sum + width, 0)
const scales = [100, 50, 20, 10, 5, 2, 1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 50, 1 / 100, 1 / 200, 1 / 500]

const mm = (value, places = 3) => String(Number(value.toFixed(places)) + 0)
const scaleText = (scale) => scale >= 1 ? mm(scale) + ':1' : '1:' + mm(1 / scale)

export function describeHole({ diameter, depth, type, head, from }) {
  const wide = head && 'Ø' + mm(head.diameter, 2)
  return 'Ø' + mm(diameter, 2) + (depth === null ? ' through' : ' × ' + mm(depth, 2) + ' deep') +
    (type === 'counterbore' ? ', c\'bore ' + wide + ' × ' + mm(head.depth, 2) : type === 'countersink' ? ', c\'sink ' + wide + ' × ' + mm(head.angle, 1) + '°' : type === 'stepped' ? ', stepped, see model' : '') +
    (from === 'back' ? ', from back' : '')
}

// The largest standard scale that fits both views, width and depth across and height up.
export function drawingScale([width, height, depth], room) {
  return scales.find((scale) => (width + depth) * scale <= room.width && height * scale <= room.height) ?? Math.min(room.width / (width + depth), room.height / height)
}

function arrow(pdf, [x, y], [dx, dy]) {
  pdf.fill([[x, y], [x - dx * 2.2 + dy * 0.45, y - dy * 2.2 + dx * 0.45], [x - dx * 2.2 - dy * 0.45, y - dy * 2.2 - dx * 0.45]])
}

// A dimension between a and b at level: below its view, or left of it when upright.
function dimension(pdf, a, b, level, text, { from, upright = false }) {
  const at = (along, across) => upright ? [across, along] : [along, across]
  const clear = Math.sign(level - from)
  for (const end of [a, b]) pdf.line([at(end, from + clear), at(end, level + clear * 1.5)], { weight: 0.13 })
  const outside = b - a < 6
  pdf.line([at(outside ? a - 5 : a, level), at(outside ? b + 5 : b, level)], { weight: 0.13 })
  const [ahead, behind] = upright ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]]
  arrow(pdf, at(b, level), outside ? behind : ahead)
  arrow(pdf, at(a, level), outside ? ahead : behind)
  const [x, y] = at((a + b) / 2, level)
  pdf.text(upright ? x - 1.2 : x, upright ? y : y - 4.8, text, { size: 3, align: 'center', up: upright })
}

function table(pdf, left, top, rows) {
  const bottom = top - rowHeight * (rows.length + 1)
  let x = left
  for (const [name, width] of columns) {
    pdf.line([[x, top], [x, bottom]], { weight: 0.18 })
    pdf.text(x + 1.5, top - 3.6, name, { size: 2.7, bold: true })
    x += width
  }
  pdf.line([[x, top], [x, bottom]], { weight: 0.18 })
  for (let line = 0; line <= rows.length + 1; line++) pdf.line([[left, top - line * rowHeight], [x, top - line * rowHeight]], { weight: line < 2 ? 0.35 : 0.13 })
  rows.forEach((hole, index) => {
    const y = top - (index + 2) * rowHeight + 1.4
    let at = left
    for (const [cell, [, width]] of [[hole.tag, columns[0]], [mm(hole.x), columns[1]], [mm(hole.y), columns[2]], [describeHole(hole), columns[3]]]) {
      const numeric = width === columns[1][1]
      // A long description is set smaller rather than run out of its column.
      const size = Math.min(2.7, 2.7 * (width - 3) / pdf.measure(cell, 2.7))
      pdf.text(numeric ? at + width - 1.5 : at + 1.5, y, cell, { size, align: numeric ? 'right' : 'left' })
      at += width
    }
  })
}

function border(pdf, { name, scale, date, material, sheet, sheets }) {
  const { left, right, bottom, top } = frame
  pdf.line([[left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]], { weight: 0.5 })
  pdf.line([[left, titleTop], [right, titleTop]], { weight: 0.5 })
  const cells = [['Part', name, 97], ['Material', material ?? 'Not given', 50], ['Scale', scale, 26], ['Date', date, 30], ['Projection', 'Third angle', 36], ['Sheet', sheet + ' of ' + sheets, 38]]
  let x = left
  for (const [label, value, width] of cells) {
    if (x > left) pdf.line([[x, titleTop], [x, titleTop - 12]], { weight: 0.18 })
    pdf.text(x + 2, titleTop - 4, label, { size: 2.3 })
    pdf.text(x + 2, titleTop - 9.5, value, { size: Math.min(4, 4 * (width - 4) / pdf.measure(value, 4)) })
    x += width
  }
  pdf.line([[left, titleTop - 12], [right, titleTop - 12]], { weight: 0.18 })
}

// part: from readDrawing. Returns the PDF as text. material is a label or null, date is shown as given,
// and rasterize draws text the PDF font lacks (see pdf.js).
export function drawSheets(part, { name, date, datum, material = null, rasterize }) {
  const { bounds: [low, high], round, front, side, holes, other } = part
  const [width, height, depth] = high.map((value, axis) => value - low[axis])
  const [x0, y0] = datumPoint(datum, part.bounds)
  const named = nameHoles(holes, [x0, y0])
  const beside = named.length <= 24
  const perColumn = Math.floor((frame.top - 12 - titleTop - 4) / rowHeight) - 1
  const across = 2
  const extra = beside ? 0 : Math.ceil(named.length / (perColumn * across))
  const room = { left: frame.left + 18, right: (beside && named.length ? frame.right - tableWidth - 8 : frame.right) - 8, bottom: titleTop + 16, top: frame.top - 14 }
  const gap = 18
  const scale = drawingScale([width, height, depth], { width: room.right - room.left - gap, height: room.top - room.bottom })
  const title = { name, scale: scaleText(scale), date, material, sheets: 1 + extra }
  const pdf = createPdf({ ...page, title: name, rasterize })

  pdf.page()
  border(pdf, { ...title, sheet: 1 })
  // Both views together sit in the middle of the room left for them.
  const left = (room.left + room.right - (width + depth) * scale - gap) / 2
  const bottom = (room.bottom + room.top - height * scale) / 2
  const right = left + width * scale + gap
  const views = [
    { view: front, at: ([x, y]) => [left + (x - low[0]) * scale, bottom + (y - low[1]) * scale] },
    { view: side, at: ([x, y]) => [right + (x + high[2]) * scale, bottom + (y - low[1]) * scale] },
  ]
  for (const { view, at } of views) {
    for (const line of view.hidden) pdf.line(line.map(at), { weight: 0.18, dash: [1.6, 0.9] })
    for (const line of view.visible) pdf.line(line.map(at), { weight: 0.4 })
  }
  const topEdge = bottom + height * scale
  pdf.text(left + width * scale / 2, topEdge + 6, 'Front (from +Z)', { size: 3, align: 'center' })
  pdf.text(right + depth * scale / 2, topEdge + 6, 'Side (from +X)', { size: 3, align: 'center' })
  dimension(pdf, left, left + width * scale, bottom - 8, (round ? 'Ø' + mm(round, 2) : mm(width, 2)), { from: bottom })
  if (!round) dimension(pdf, bottom, topEdge, left - 8, mm(height, 2), { from: left, upright: true })
  dimension(pdf, right, right + depth * scale, bottom - 8, mm(depth, 2), { from: bottom })

  const place = views[0].at
  for (const [index, { x, y, diameter, head }] of named.entries()) {
    // Holes that share an axis share a label.
    const together = named.map((hole, at) => ({ ...hole, at })).filter((hole) => Math.hypot(hole.x - x, hole.y - y) < 1e-3)
    const label = together[0].at === index ? together.map((hole) => hole.tag).join('/') : null
    const [cx, cy] = place([x + x0, y + y0])
    const reach = Math.max(head?.diameter ?? 0, diameter) / 2 * scale
    const cross = reach + 1.2
    pdf.line([[cx - cross, cy], [cx + cross, cy]], { weight: 0.13 })
    pdf.line([[cx, cy - cross], [cx, cy + cross]], { weight: 0.13 })
    if (label) pdf.text(cx + reach * 0.75 + 0.8, cy + reach * 0.75 + 0.8, label, { size: 2.7, bold: true, clear: true })
  }
  // The datum, when it is on the part: a dot with the directions X and Y are measured in.
  const seen = x0 >= low[0] - 1e-6 && x0 <= high[0] + 1e-6 && y0 >= low[1] - 1e-6 && y0 <= high[1] + 1e-6
  if (seen) {
    const [dx, dy] = place([x0, y0])
    pdf.fill(Array.from({ length: 16 }, (_, index) => [dx + 0.8 * Math.cos(index * Math.PI / 8), dy + 0.8 * Math.sin(index * Math.PI / 8)]))
    pdf.line([[dx + 9, dy], [dx, dy], [dx, dy + 9]], { weight: 0.3 })
    arrow(pdf, [dx + 10, dy], [1, 0])
    arrow(pdf, [dx, dy + 10], [0, 1])
    pdf.text(dx + 10.6, dy - 1, 'X', { size: 2.7, clear: true })
    pdf.text(dx - 0.9, dy + 11.2, 'Y', { size: 2.7, clear: true })
  }

  const notes = [
    'Dimensions in mm. X and Y are measured from the ' + datums[datum].toLowerCase() + (seen ? ', marked on the front view.' : ', which is outside the front view.'),
    'Hole depths are measured from the opening. No tolerances, threads or surface finish are given on this drawing.',
    other ? other + (other === 1 ? ' hole does' : ' holes do') + ' not run along Z and ' + (other === 1 ? 'is' : 'are') + ' not in the hole table.' : null,
  ].filter(Boolean)
  const writeNotes = () => notes.forEach((note, index) => pdf.text(frame.left + 2, titleTop - 15.4 - index * 3.2, note, { size: 2.4 }))
  writeNotes()

  if (beside) {
    if (named.length) table(pdf, frame.right - tableWidth - 4, frame.top - 10, named)
  } else {
    pdf.text(room.right, titleTop + 4, 'Hole table on sheet' + (extra > 1 ? 's 2 to ' + (1 + extra) : ' 2'), { size: 3, align: 'right' })
    for (let sheet = 0; sheet < extra; sheet++) {
      pdf.page()
      border(pdf, { ...title, sheet: sheet + 2 })
      writeNotes()
      for (let column = 0; column < across; column++) {
        const start = (sheet * across + column) * perColumn
        const rows = named.slice(start, start + perColumn)
        if (rows.length) table(pdf, frame.left + 12 + column * (tableWidth + 28), frame.top - 8, rows)
      }
    }
  }
  return pdf.end()
}

