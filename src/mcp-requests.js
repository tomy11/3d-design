// Makes edit requests safe to retry. A client that times out may send the same request again;
// with the same request_id and arguments it gets the first reply instead of a second edit.

const keep = 200

// JSON with object keys sorted at every level, so key order does not change the fingerprint.
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}'
  return JSON.stringify(value)
}

export function createRequestLog() {
  const seen = new Map()

  // run() performs the edit. Calls without a request_id always run.
  return async function once(name, args, run) {
    const { request_id: id, ...rest } = args ?? {}
    if (id === undefined) return Promise.resolve().then(run)
    if (typeof id !== 'string' || !id.trim() || id.length > 128) {
      throw Object.assign(new Error('request_id must be a non-empty string of at most 128 characters.'), { code: 'INVALID_REQUEST_ID' })
    }
    const fingerprint = name + ' ' + stable(rest)
    const previous = seen.get(id)
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw Object.assign(new Error('This request_id was already used for a different edit. Use a new ID for each edit.'), { code: 'REQUEST_ID_REUSED' })
      }
      return previous.reply
    }
    // Failed edits are not remembered, so the same request may be retried after fixing the cause.
    const reply = Promise.resolve().then(run)
    seen.set(id, { fingerprint, reply })
    reply.catch(() => seen.delete(id))
    if (seen.size > keep) seen.delete(seen.keys().next().value)
    return reply
  }
}
