// The projects kept in the browser: the open one is there again after a reload, and the others can be
// switched to from the Workspace panel.
//
// A project is an info, { id, name, origin, file, parts, programs, thumb, openedAt, savedAt, empty }, and a source, the
// text of its file. origin is 'new' or 'import', file the name of the file an imported one came from, and
// empty true for a project that was started new and not changed since; its source is null. Each tab has one
// project open, and holds a lock on it, so two tabs never write over each other.

export const untitled = 'Untitled project'
export const projectNameLimit = 60

const tabKey = 'assembly-lab.tab'
const lastUsed = ({ openedAt = 0, savedAt = 0 }) => Math.max(openedAt, savedAt)
const cleanName = (name) => name.trim().slice(0, projectNameLimit) || untitled

// What a list says about a project by its text: a name, and how many parts and taught programs it has.
export function describeSource(source) {
  try {
    const { library: { parts, active }, taught = [], programs } = JSON.parse(source)
    const others = programs?.list.filter(({ keys }) => keys?.length).length ?? 0
    return { name: cleanName(parts.find(({ id }) => id === active).name), parts: parts.length, programs: others + (taught.length ? 1 : 0) }
  } catch {
    return { name: untitled, parts: null, programs: null }
  }
}

// The projects in IndexedDB, which, unlike localStorage, has room for imported parts and images. The infos
// are apart from the sources, so that listing does not read every project.
export async function openStore() {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('assembly-lab', 2)
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) request.result.createObjectStore('projects', { keyPath: 'id' })
      const infos = request.result.createObjectStore('infos', { keyPath: 'id' })
      const reading = request.transaction.objectStore('projects').openCursor()
      reading.onsuccess = () => {
        const cursor = reading.result
        if (!cursor) return
        const { id, savedAt, source } = cursor.value
        infos.put({ id, origin: 'new', file: null, thumb: null, openedAt: savedAt, savedAt, empty: source === null, ...describeSource(source) })
        cursor.continue()
      }
    }
    request.onblocked = () => reject(new Error('Close the other Assembly Lab tabs and reload this one.'))
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
  // Runs work on the stores at once, so that a write started while the page closes still gets through.
  const run = (mode, work) => new Promise((resolve, reject) => {
    const transaction = database.transaction(['infos', 'projects'], mode)
    const request = work(transaction.objectStore('infos'), transaction.objectStore('projects'))
    transaction.oncomplete = () => resolve(request?.result)
    transaction.onerror = transaction.onabort = () => reject(transaction.error)
    if (mode === 'readwrite') transaction.commit?.()
  })
  return {
    infos: () => run('readonly', (infos) => infos.getAll()),
    source: async (id) => (await run('readonly', (_, projects) => projects.get(id)))?.source ?? null,
    // Without a source, only what is said about the project changes.
    put: (info, source) => run('readwrite', (infos, projects) => {
      infos.put(info)
      if (source !== undefined) projects.put({ id: info.id, source })
    }),
    remove: (id) => run('readwrite', (infos, projects) => {
      infos.delete(id)
      projects.delete(id)
    }),
  }
}

// store: see openStore. session: sessionStorage, which a reload keeps and a new tab does not have.
// locks: navigator.locks, or undefined where there are none.
export function createProjects(store, session, locks, now = Date.now) {
  const lockName = (id) => 'assembly-lab.project.' + id
  let info
  let release = () => {}
  // The text last written, or for an empty project the text it started with.
  let kept

  // Holds a project for this tab. Returns what lets it go again, or null when another tab has it. A page that
  // is just reloading may still have it, so that is waited for.
  const hold = (id, wait = false) => !locks ? Promise.resolve(() => {}) : new Promise((resolve) => {
    locks.request(lockName(id), wait ? { signal: AbortSignal.timeout(1500) } : { ifAvailable: true },
      (lock) => lock ? new Promise((done) => resolve(done)) : resolve(null)).catch(() => resolve(null))
  })
  const adopt = (next, letGo, text) => {
    release()
    release = letGo
    info = next
    kept = text
    session.setItem(tabKey, next.id)
  }
  const blank = (details) => ({ id: crypto.randomUUID(), name: untitled, origin: 'new', file: null, parts: null, programs: null, thumb: null, openedAt: now(), savedAt: now(), empty: true, ...details })
  const find = async (id) => {
    const found = (await store.infos()).find((item) => item.id === id)
    if (!found) throw new Error('This project is no longer kept in the browser.')
    return found
  }
  // An empty project is not worth keeping once it is left.
  const leave = async (before) => { if (before?.empty) await store.remove(before.id) }
  const start = async (details, source) => {
    const next = blank({ ...details, empty: source === null })
    const letGo = await hold(next.id)
    await store.put(next, source)
    const before = info
    adopt(next, letGo ?? (() => {}), source ?? undefined)
    await leave(before)
  }
  const available = () => { if (!info) throw new Error('No project is open.') }

  return {
    get current() { return info },
    // { source, fresh }: the project text to open, this tab's own or else the one used last that no other tab
    // has. source is null to start with a new project; fresh when there were projects already.
    async restore() {
      const own = session.getItem(tabKey)
      const infos = (await store.infos()).sort((a, b) => (b.id === own) - (a.id === own) || lastUsed(b) - lastUsed(a))
      for (const item of infos) {
        const letGo = await hold(item.id, item.id === own)
        if (!letGo) continue
        const source = item.empty ? null : await store.source(item.id)
        const next = { ...item, openedAt: now() }
        await store.put(next)
        adopt(next, letGo, source ?? undefined)
        return { source, fresh: source === null }
      }
      const next = blank()
      adopt(next, await hold(next.id) ?? (() => {}), undefined)
      return { source: null, fresh: infos.length > 0 }
    },
    // What an empty project looks like, so that it counts as changed only once it differs.
    begin(text) { if (info.empty) kept = text },
    // Keeps source when it has changed, with details ({ parts, programs, thumb }) for the list. Returns whether there
    // was anything to keep.
    async save(source, details = {}) {
      available()
      const changed = source !== kept
      if (!changed && (info.empty || Object.entries(details).every(([key, value]) => info[key] === value))) return false
      const [before, was] = [kept, info]
      const next = { ...info, ...details, ...(changed && { savedAt: now(), empty: false }) }
      info = next
      kept = source
      try {
        await store.put(next, changed ? source : undefined)
      } catch (error) {
        // So that the next try does not take it for saved.
        if (kept === source) kept = before
        if (info === next) info = was
        throw error
      }
      return true
    },
    // Every kept project, the last used first, each with current and elsewhere (open in another tab).
    async list() {
      const infos = await store.infos()
      if (info && !infos.some(({ id }) => id === info.id)) infos.push(info)
      const held = new Set(locks ? (await locks.query()).held.map(({ name }) => name) : [])
      return infos.sort((a, b) => lastUsed(b) - lastUsed(a))
        .map((item) => ({ ...item, current: item.id === info?.id, elsewhere: item.id !== info?.id && held.has(lockName(item.id)) }))
    },
    // Opens another project: apply(source) shows it, with source null for an empty one, and the tab only
    // moves over when that worked. The open project must have been saved.
    async open(id, apply) {
      const found = await find(id)
      const letGo = await hold(id)
      if (!letGo) throw new Error(found.name + ' is open in another tab.')
      try {
        const source = found.empty ? null : await store.source(id)
        if (!found.empty && source === null) throw new Error('Its data is missing from the browser.')
        await apply(source)
        const next = { ...found, openedAt: now() }
        const before = info
        adopt(next, letGo, source ?? undefined)
        await store.put(next)
        await leave(before)
      } catch (error) {
        if (info?.id !== id) letGo()
        throw error
      }
    },
    // Starts a new project in this tab: an empty one, or one with the text of a file.
    create: () => start({}, null),
    add: (source, { name, file }) => start({ ...describeSource(source), name: cleanName(name), origin: 'import', file }, source),
    async rename(id, name) {
      const next = { ...id === info?.id ? info : await find(id), name: cleanName(name) }
      if (id === info?.id) info = next
      // An empty project that was never written is written once it changes.
      if (id !== info?.id || !next.empty || (await store.infos()).some((item) => item.id === id)) await store.put(next)
    },
    // Names a project after the first file imported into it, unless it has a name already.
    async nameAfter(name, file) {
      if (info?.name !== untitled) return
      info = { ...info, name: cleanName(name), origin: 'import', file }
      if (!info.empty) await store.put(info)
    },
    async duplicate(id) {
      const found = await find(id)
      const source = await store.source(id)
      await store.put({ ...found, id: crypto.randomUUID(), name: cleanName(found.name.slice(0, projectNameLimit - 5) + ' copy'), openedAt: 0, savedAt: now() }, source)
    },
    async remove(id) {
      if (id === info?.id) throw new Error('Open another project before deleting this one.')
      const letGo = await hold(id)
      if (!letGo) throw new Error('This project is open in another tab.')
      try { await store.remove(id) } finally { letGo() }
    },
  }
}
