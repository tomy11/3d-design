// Draws text the PDF font lacks, in the shape pdf.js asks for: the baseline is half an em above the bottom.
export function rasterizeText(text, size) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  const font = size + 'px Helvetica, "Helvetica Neue", Arial, "Sukhumvit Set", Thonburi, "Leelawadee UI", sans-serif'
  context.font = font
  canvas.width = Math.max(1, Math.ceil(context.measureText(text).width))
  canvas.height = Math.round(size * 1.9)
  context.font = font
  context.fillText(text, 0, canvas.height - size / 2)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  return { width: canvas.width, height: canvas.height, alpha: Uint8Array.from({ length: data.length / 4 }, (_, index) => data[index * 4 + 3]) }
}
