// A small PDF writer for line drawings. Lengths are mm from the lower left corner of the page. The file is
// plain ASCII, so it can be passed on as text. Text uses the built-in Helvetica; anything it lacks, such
// as Thai, is drawn as a picture by rasterize(text, size) -> { width, height, alpha }: size pixels to the
// em, with the baseline half an em above the bottom, alpha one byte a pixel from the top left.

const widths = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
// The other characters drawings use: their code in WinAnsi and their width.
const extra = { 'Ø': [0xd8, 778], '°': [0xb0, 400], '×': [0xd7, 584], '±': [0xb1, 584], '–': [0x96, 556], '−': [0x2d, 333], '·': [0xb7, 278] }
const glyph = (char) => {
  const code = char.charCodeAt(0)
  return code >= 32 && code < 127 ? [code, widths[code - 32]] : extra[char]
}
const em = 64
const n = (value) => String(Number(value.toFixed(4)) + 0)
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

export function createPdf({ width, height, title, rasterize }) {
  const pages = []
  const images = []
  const pictures = new Map()
  let ops

  const measure = (text, size) => {
    const glyphs = Array.from(text, glyph)
    if (!glyphs.every(Boolean) && rasterize) {
      if (!pictures.has(text)) {
        pictures.set(text, images.length)
        images.push(rasterize(text, em))
      }
      return images[pictures.get(text)].width / em * size
    }
    return glyphs.reduce((sum, item) => sum + (item?.[1] ?? 556), 0) / 1000 * size
  }

  const pdf = {
    measure,
    page() {
      ops = [n(72 / 25.4) + ' 0 0 ' + n(72 / 25.4) + ' 0 0 cm 1 J 1 j']
      pages.push(ops)
    },
    // points: [[x, y], ...]. dash: lengths of dashes and gaps.
    line(points, { weight = 0.25, dash = [] } = {}) {
      ops.push(n(weight) + ' w [' + dash.map(n).join(' ') + '] 0 d ' + points.map(([x, y], index) => n(x) + ' ' + n(y) + (index ? ' l' : ' m')).join(' ') + ' S')
    },
    fill(points) {
      ops.push(points.map(([x, y], index) => n(x) + ' ' + n(y) + (index ? ' l' : ' m')).join(' ') + ' f')
    },
    // size is the em in mm; align left, center or right; up turns the text to read upwards; clear blanks
    // out what is behind it.
    text(x, y, text, { size = 3, align = 'left', bold = false, up = false, clear = false } = {}) {
      const long = measure(text, size)
      const back = align === 'center' ? long / 2 : align === 'right' ? long : 0
      ops.push('q ' + (up ? '0 1 -1 0 ' : '1 0 0 1 ') + n(x) + ' ' + n(y) + ' cm 1 0 0 1 ' + n(-back) + ' 0 cm')
      if (clear) ops.push('1 g ' + [-0.4, -size * 0.25, long + 0.8, size * 1.1].map(n).join(' ') + ' re f 0 g')
      if (pictures.has(text)) {
        const image = pictures.get(text)
        const tall = images[image].height / em * size
        ops.push([long, 0, 0, tall, 0, -size / 2].map(n).join(' ') + ' cm /I' + image + ' Do Q')
        return
      }
      const string = Array.from(text, (char) => {
        const code = glyph(char)?.[0] ?? 63
        return code > 126 ? '\\' + code.toString(8) : '()\\'.includes(String.fromCharCode(code)) ? '\\' + String.fromCharCode(code) : String.fromCharCode(code)
      }).join('')
      ops.push('BT /' + (bold ? 'B' : 'F') + ' ' + n(size) + ' Tf (' + string + ') Tj ET Q')
    },
    // The finished file as text.
    end() {
      const objects = []
      const add = (body) => objects.push(body)
      const stream = (head, body) => '<< ' + head + ' /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream'
      const first = 6 + images.length * 2
      const font = (name) => '<< /Type /Font /Subtype /Type1 /BaseFont /' + name + ' /Encoding /WinAnsiEncoding >>'
      // UTF-16, so any title can be shown by a viewer.
      const unicode = 'FEFF' + Array.from({ length: title.length }, (_, index) => title.charCodeAt(index).toString(16).padStart(4, '0')).join('')
      add('<< /Type /Catalog /Pages 2 0 R >>')
      add('<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map((_, index) => first + index * 2 + ' 0 R').join(' ') + '] >>')
      add('<< /Title <' + unicode + '> /Producer (Assembly Lab) >>')
      add(font('Helvetica'))
      add(font('Helvetica-Bold'))
      images.forEach(({ width: across, height: down, alpha }, index) => {
        const picture = '/Type /XObject /Subtype /Image /Width ' + across + ' /Height ' + down + ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode'
        add(stream(picture + ' /SMask ' + (7 + index * 2) + ' 0 R', '00'.repeat(across * down) + '>'))
        add(stream(picture, hex(alpha) + '>'))
      })
      const resources = '<< /Font << /F 4 0 R /B 5 0 R >> /XObject << ' + images.map((_, index) => '/I' + index + ' ' + (6 + index * 2) + ' 0 R').join(' ') + ' >> >>'
      pages.forEach((page, index) => {
        add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + n(width * 72 / 25.4) + ' ' + n(height * 72 / 25.4) + '] /Resources ' + resources + ' /Contents ' + (first + index * 2 + 1) + ' 0 R >>')
        add(stream('', page.join('\n')))
      })
      let file = '%PDF-1.4\n'
      const offsets = objects.map((body, index) => {
        const offset = file.length
        file += index + 1 + ' 0 obj\n' + body + '\nendobj\n'
        return String(offset).padStart(10, '0') + ' 00000 n \n'
      })
      const table = file.length
      return file + 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.join('') +
        'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R /Info 3 0 R >>\nstartxref\n' + table + '\n%%EOF\n'
    },
  }
  return pdf
}
