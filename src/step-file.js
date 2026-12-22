// Imported STEP files. A part keeps its file inside the project as { file, bytes, gzip }: the file's
// name, its size, and its contents compressed and written as base64, so a project opens again without
// the original file. The CAD worker reads the solid from it (see step-kernel.js).

// The largest file read. Exports have the same limit, so an imported part can be exported again.
export const stepLimit = 20 * 1024 * 1024
// The most compressed STEP data one project holds, which leaves room for the rest in its 16 MB.
export const stepBudget = 12 * 1024 * 1024

const megabytes = (bytes) => Math.round(bytes / 1024 / 1024) + ' MB'
const start = 'ISO-10303-21;'

async function pipe(bytes, stream, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw new Error('The STEP file is larger than ' + megabytes(limit) + '.')
    }
    chunks.push(value)
  }
  const joined = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    joined.set(chunk, at)
    at += chunk.length
  }
  return joined
}

function toBase64(bytes) {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

// Makes a part's data from a file's name and bytes. Throws when it does not look like a STEP file.
export async function packStep(name, bytes) {
  if (bytes.length > stepLimit) throw new Error('The STEP file is larger than ' + megabytes(stepLimit) + '.')
  // Some programs write a byte order mark or blank lines before the first line; the reader needs neither.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
  const at = head.indexOf(start)
  if (at < 0 || /[^\s\u00ef\u00bb\u00bf]/.test(head.slice(0, at))) throw new Error('This is not a STEP file: it does not start with ' + start)
  const contents = bytes.subarray(at)
  const file = name.trim().slice(-200) || 'part.step'
  return { file, bytes: contents.length, gzip: toBase64(await pipe(contents, new CompressionStream('gzip'))) }
}

// The STEP file's bytes from a part's data.
export async function unpackStep({ gzip }) {
  const packed = Uint8Array.from(atob(gzip), (letter) => letter.charCodeAt(0))
  try {
    return await pipe(packed, new DecompressionStream('gzip'), stepLimit)
  } catch (cause) {
    throw new Error('The STEP file stored in the project is damaged. ' + (cause?.message ?? String(cause)))
  }
}

// Checks a part's data from a project file and returns only the known fields.
export function decodeStep(data) {
  if (typeof data?.file !== 'string' || !data.file || data.file.length > 200 || !Number.isInteger(data.bytes) || data.bytes < 1 || data.bytes > stepLimit ||
    typeof data.gzip !== 'string' || !data.gzip.startsWith('H4sI') || data.gzip.length > stepBudget || data.gzip.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.gzip)) {
    throw new Error('The stored STEP file is invalid.')
  }
  return { file: data.file, bytes: data.bytes, gzip: data.gzip }
}

// A part name from a file name: "Flange_A.STEP" gives "Flange_A".
export const stepPartName = (file) => file.replace(/\.(step|stp|p21)$/i, '').trim().replace(/\s+/g, ' ').slice(0, 60).trim() || 'STEP part'

const prefixes = { MILLI: 'mm', CENTI: 'cm', DECI: 'dm', MICRO: 'µm', KILO: 'km' }
const named = { INCH: 'inch', IN: 'inch', FOOT: 'ft', FEET: 'ft', FT: 'ft', MILLIMETRE: 'mm', MILLIMETER: 'mm', MM: 'mm' }

// The length unit a STEP file's shapes are written in: 'mm', 'inch' and so on, 'mixed' when they
// differ, or null when the file does not say (it is then read as mm). The solid itself is always read
// into mm; this is to show what it was converted from.
export function stepLengthUnit(text) {
  const found = new Set()
  for (const [, list] of text.matchAll(/GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/g)) {
    for (const [, id] of list.matchAll(/#(\d+)/g)) {
      const entity = new RegExp('#' + id + '\\s*=([^;]*);').exec(text)?.[1] ?? ''
      if (!/\bLENGTH_UNIT\b/.test(entity)) continue
      const converted = /CONVERSION_BASED_UNIT\s*\(\s*'([^']*)'/.exec(entity)?.[1].trim()
      const si = /SI_UNIT\s*\(\s*(?:\.(\w+)\.|\$)\s*,\s*\.METRE\.\s*\)/.exec(entity)
      if (converted) found.add(named[converted.toUpperCase()] ?? converted.toLowerCase())
      else if (si) found.add(si[1] ? prefixes[si[1]] ?? si[1].toLowerCase() + 'metre' : 'm')
    }
  }
  return found.size > 1 ? 'mixed' : [...found][0] ?? null
}
