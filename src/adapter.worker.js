import { runKernel } from './adapter-kernel'

self.onmessage = async ({ data: { id, kind, action, payload } }) => {
  try {
    const value = await runKernel(kind, action, payload)
    const transfer = typeof value === 'string' ? [] : Object.values(value).filter(ArrayBuffer.isView).map((array) => array.buffer)
    self.postMessage({ id, value }, transfer)
  } catch (error) {
    self.postMessage({ id, error: error?.message ?? String(error) })
  }
}
