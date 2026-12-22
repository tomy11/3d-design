// Keeps the open project in the browser, so it is there again after a reload or in a new window.
//
// Every tab keeps its own copy, so two tabs never write over each other. A reloaded tab opens its own
// copy again; a new tab starts from the newest one. A copy is { id, savedAt, source }: source is a project
// file's text, or null for a project that was started new and not changed since.

export const keptCopies = 5

const tabKey = 'assembly-lab.tab'

// The copies in IndexedDB, which, unlike localStorage, has room for imported parts and images.
export async function openCopies() {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('assembly-lab', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  // Runs work on the store at once, so that a write started while the page closes still gets through.
  const run = (mode, work) => new Promise((resolve, reject) => {
    const transaction = database.transaction('projects', mode)
    const request = work(transaction.objectStore('projects'))
    transaction.oncomplete = () => resolve(request?.result)
    transaction.onerror = transaction.onabort = () => reject(transaction.error)
    if (mode === 'readwrite') transaction.commit?.()
  })
  return {
    all: () => run('readonly', (store) => store.getAll()),
    put: (copy) => run('readwrite', (store) => store.put(copy)),
    remove: (ids) => run('readwrite', (store) => { for (const id of ids) store.delete(id) }),
  }
}

// copies: { all, put, remove }. session: sessionStorage, which a reload keeps and a new tab does not have.
export function createAutosave(copies, session, now = Date.now) {
  let id = session.getItem(tabKey)
  let kept
  const restart = () => {
    id = crypto.randomUUID()
    session.setItem(tabKey, id)
    kept = undefined
  }
  if (!id) restart()
  return {
    // The project text to open, or null to start with a new project. Old copies are cleared out.
    async restore() {
      const found = (await copies.all()).sort((a, b) => b.savedAt - a.savedAt)
      const old = found.filter((copy, index) => index >= keptCopies && copy.id !== id)
      if (old.length) await copies.remove(old.map((copy) => copy.id))
      return (found.find((copy) => copy.id === id) ?? found[0])?.source ?? null
    },
    // Keeps source when it has changed. Returns whether there was anything to keep.
    async save(source) {
      if (source === kept) return false
      const before = kept
      kept = source
      try {
        await copies.put({ id, savedAt: now(), source })
      } catch (error) {
        // So that the next try does not take it for saved.
        if (kept === source) kept = before
        throw error
      }
      return true
    },
    // Leaves a copy that cannot be opened alone and goes on under a new one.
    restart,
  }
}
