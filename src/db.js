// Tiny IndexedDB wrapper. Stores: books (metadata), files (original blobs),
// annotations (highlights/notes/bookmarks), stats (seconds read per day), kv (settings).
const DB_NAME = 'folio', VERSION = 1
let dbp
export const openDB = () => dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open(DB_NAME, VERSION)
  r.onupgradeneeded = () => {
    const db = r.result
    db.createObjectStore('books', { keyPath: 'id' })
    db.createObjectStore('files')
    const a = db.createObjectStore('annotations', { keyPath: 'id' })
    a.createIndex('bookId', 'bookId')
    db.createObjectStore('stats')
    db.createObjectStore('kv')
  }
  r.onsuccess = () => res(r.result)
  r.onerror = () => rej(r.error)
})
const tx = async (store, mode, fn) => {
  const db = await openDB()
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode)
    const s = t.objectStore(store)
    let out
    Promise.resolve(fn(s)).then(r => { out = r })
    t.oncomplete = () => res(out?.result !== undefined && out instanceof IDBRequest ? out.result : out)
    t.onerror = () => rej(t.error)
    t.onabort = () => rej(t.error)
  })
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
const get = async (store, key) => { const db = await openDB(); return req(db.transaction(store).objectStore(store).get(key)) }
const all = async (store) => { const db = await openDB(); return req(db.transaction(store).objectStore(store).getAll()) }
const put = (store, val, key) => tx(store, 'readwrite', s => { key === undefined ? s.put(val) : s.put(val, key) })
const del = (store, key) => tx(store, 'readwrite', s => { s.delete(key) })

export const db = {
  books: () => all('books'),
  book: id => get('books', id),
  putBook: b => put('books', b),
  file: id => get('files', id),
  putFile: (id, blob) => put('files', blob, id),
  async removeBook(id) {
    await del('books', id); await del('files', id)
    const anns = await this.annotations(id)
    for (const a of anns) await del('annotations', a.id)
  },
  async annotations(bookId) {
    const d = await openDB()
    return req(d.transaction('annotations').objectStore('annotations').index('bookId').getAll(bookId))
  },
  putAnnotation: a => put('annotations', a),
  delAnnotation: id => del('annotations', id),
  stat: day => get('stats', day),
  stats: async () => {
    const d = await openDB()
    const s = d.transaction('stats').objectStore('stats')
    const [keys, vals] = await Promise.all([req(s.getAllKeys()), req(s.getAll())])
    return Object.fromEntries(keys.map((k, i) => [k, vals[i]]))
  },
  putStat: (day, secs) => put('stats', secs, day),
  kv: k => get('kv', k),
  putKV: (k, v) => put('kv', v, k),
}
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
export const today = (d = new Date()) => d.toLocaleDateString('en-CA')
