import { useEffect, useState } from 'preact/hooks'
import { db, uid, today } from './db.js'
import { DEFAULT_SETTINGS } from './themes.js'
import { detectFormat, makeAnyBook, bookTitle, bookAuthor, shrinkCover } from './formats.js'

const state = {
  books: [], settings: { ...DEFAULT_SETTINGS }, collections: [], lib: { sort: 'recent', view: 'grid' },
  goal: 5, stats: {}, ready: false, toast: null,
}
const subs = new Set()
const emit = () => subs.forEach(f => f({ ...state }))
export const useStore = () => {
  const [s, set] = useState({ ...state })
  useEffect(() => { subs.add(set); return () => subs.delete(set) }, [])
  return s
}
export const getState = () => state

export async function init() {
  const [books, settings, collections, lib, goal, stats] = await Promise.all([
    db.books(), db.kv('settings'), db.kv('collections'), db.kv('lib'), db.kv('goal'), db.stats(),
  ])
  state.books = books
  state.settings = { ...DEFAULT_SETTINGS, ...(settings ?? {}) }
  state.collections = collections ?? []
  state.lib = { ...state.lib, ...(lib ?? {}) }
  state.goal = goal ?? 5
  state.stats = stats
  state.ready = true
  try { navigator.storage?.persist?.() } catch {}
  emit()
}

let toastT
export const toast = msg => { state.toast = msg; emit(); clearTimeout(toastT); toastT = setTimeout(() => { state.toast = null; emit() }, 2600) }

export const setSettings = patch => { state.settings = { ...state.settings, ...patch }; db.putKV('settings', state.settings); emit() }
export const setLib = patch => { state.lib = { ...state.lib, ...patch }; db.putKV('lib', state.lib); emit() }
export const setGoal = g => { state.goal = g; db.putKV('goal', g); emit() }

export async function updateBook(id, patch) {
  const i = state.books.findIndex(b => b.id === id)
  if (i < 0) return
  const b = { ...state.books[i], ...patch }
  state.books = state.books.map(x => x.id === id ? b : x)
  await db.putBook(b); emit()
  return b
}
export async function removeBooks(ids) {
  for (const id of ids) { await db.removeBook(id); coverCache.delete(id) }
  state.books = state.books.filter(b => !ids.includes(b.id)); emit()
}
export async function addCollection(name) {
  const c = { id: uid(), name: name.trim() }
  state.collections = [...state.collections, c]; await db.putKV('collections', state.collections); emit()
  return c
}
export async function renameCollection(id, name) {
  state.collections = state.collections.map(c => c.id === id ? { ...c, name } : c)
  await db.putKV('collections', state.collections); emit()
}
export async function deleteCollection(id) {
  state.collections = state.collections.filter(c => c.id !== id)
  await db.putKV('collections', state.collections)
  for (const b of state.books.filter(b => b.collections?.includes(id)))
    await updateBook(b.id, { collections: b.collections.filter(x => x !== id) })
  emit()
}

export async function addSeconds(sec) {
  const d = today()
  state.stats = { ...state.stats, [d]: (state.stats[d] ?? 0) + sec }
  await db.putStat(d, state.stats[d]); emit()
}

const coverCache = new Map()
export const coverURL = b => {
  if (!b?.cover) return null
  let c = coverCache.get(b.id)
  if (!c) { c = URL.createObjectURL(b.cover); coverCache.set(b.id, c) }
  return c
}

export async function importFiles(files, collectionId) {
  let ok = 0, bad = []
  for (const file of files) {
    const format = detectFormat(file.name)
    if (!format) { bad.push(file.name); continue }
    const dupe = state.books.find(b => b.fileName === file.name && b.size === file.size)
    if (dupe) { bad.push(`${file.name} (already in library)`); continue }
    toast(`Importing ${file.name}…`)
    const id = uid()
    let meta = {}, cover = null
    try {
      const book = await makeAnyBook(file, format)
      meta = {
        title: (t => !t || /\.(html?|pdf|docx?|txt|indd|qxd)$|^untitled|^microsoft word/i.test(t.trim()) ? file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ') : t.trim())(bookTitle(book)),
        author: bookAuthor(book),
        description: typeof book.metadata?.description === 'string' ? book.metadata.description.replace(/<[^>]+>/g, ' ').trim() : '',
        publisher: typeof book.metadata?.publisher === 'string' ? book.metadata.publisher : (book.metadata?.publisher?.name ?? ''),
        language: Array.isArray(book.metadata?.language) ? book.metadata.language[0] : (book.metadata?.language ?? ''),
        published: book.metadata?.published ?? '',
        sections: book.sections?.length ?? 0,
      }
      try { cover = await shrinkCover(await book.getCover?.()) } catch {}
      try { book.destroy?.() } catch {}
    } catch (e) {
      console.error(e); bad.push(file.name); continue
    }
    await db.putFile(id, file)
    const rec = {
      id, format, fileName: file.name, size: file.size, addedAt: Date.now(), openedAt: 0,
      progress: 0, cfi: null, cover, collections: collectionId ? [collectionId] : [],
      wantToRead: false, finished: false, finishedAt: 0, ...meta,
    }
    await db.putBook(rec)
    state.books = [...state.books, rec]; ok++; emit()
  }
  toast(bad.length ? `Added ${ok}. Couldn't add: ${bad.join(', ')}` : `Added ${ok} ${ok === 1 ? 'book' : 'books'}`)
}

export const sortBooks = (books, sort) => {
  const a = [...books]
  if (sort === 'title') a.sort((x, y) => (x.title ?? '').localeCompare(y.title ?? ''))
  else if (sort === 'author') a.sort((x, y) => (x.author ?? '').localeCompare(y.author ?? '') || (x.title ?? '').localeCompare(y.title ?? ''))
  else if (sort === 'added') a.sort((x, y) => y.addedAt - x.addedAt)
  else a.sort((x, y) => Math.max(y.openedAt, y.addedAt) - Math.max(x.openedAt, x.addedAt))
  return a
}
export const BUILTIN = [
  { id: 'all', name: 'All' }, { id: 'want', name: 'Want to Read' }, { id: 'reading', name: 'Reading' },
  { id: 'finished', name: 'Finished' }, { id: 'books', name: 'Books' }, { id: 'pdfs', name: 'PDFs' },
]
export const inCollection = (b, c) => {
  switch (c) {
    case 'all': return true
    case 'want': return b.wantToRead
    case 'reading': return b.openedAt && !b.finished
    case 'finished': return b.finished
    case 'books': return b.format !== 'pdf'
    case 'pdfs': return b.format === 'pdf'
    default: return b.collections?.includes(c)
  }
}
