import { makeHTMLBook, txtToHTML } from './htmlbook.js'

export const ACCEPT = '.epub,.pdf,.mobi,.azw,.azw3,.kf8,.prc,.fb2,.fbz,.cbz,.txt,.md,.markdown,.html,.htm,.xhtml,.docx,application/epub+zip,application/pdf'

export const detectFormat = name => {
  const ext = name.toLowerCase().split('.').pop()
  if (ext === 'epub') return 'epub'
  if (ext === 'pdf') return 'pdf'
  if (['mobi', 'azw', 'azw3', 'kf8', 'prc'].includes(ext)) return 'mobi'
  if (['fb2', 'fbz'].includes(ext)) return 'fb2'
  if (ext === 'cbz') return 'cbz'
  if (ext === 'txt') return 'txt'
  if (['md', 'markdown'].includes(ext)) return 'md'
  if (['html', 'htm', 'xhtml'].includes(ext)) return 'html'
  if (ext === 'docx') return 'docx'
  return null
}
export const formatLabel = f => ({ epub: 'EPUB', pdf: 'PDF', mobi: 'Kindle', fb2: 'FB2', cbz: 'Comic', txt: 'Text', md: 'Markdown', html: 'Web page', docx: 'Word' }[f] ?? f)

export const foliateURL = p => new URL(`foliate/${p}`, document.baseURI).href
let foliateReady
export const loadFoliate = () => foliateReady ??= import(/* @vite-ignore */ foliateURL('view.js'))

const loadScript = src => new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s)
})
const baseName = n => n.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim()

// Returns a foliate book object for any supported format.
export async function makeAnyBook(file, format, meta = {}) {
  const title = meta.title || baseName(file.name || 'Untitled')
  const author = meta.author || ''
  if (['txt', 'md', 'html', 'docx'].includes(format)) {
    let html
    if (format === 'txt') html = txtToHTML(await file.text())
    else if (format === 'md') { const { marked } = await import('marked'); html = marked.parse(await file.text()) }
    else if (format === 'html') html = await file.text()
    else {
      if (!window.mammoth) await loadScript(new URL('vendor/mammoth.browser.min.js', document.baseURI).href)
      html = (await window.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value
    }
    return makeHTMLBook(html, { title, author })
  }
  const { makeBook } = await loadFoliate()
  const f = file instanceof File ? file : new File([file], meta.fileName || `book.${format}`)
  return makeBook(f)
}

const langMap = x => !x ? '' : typeof x === 'string' ? x : x[Object.keys(x)[0]] ?? ''
const contrib = c => Array.isArray(c) ? c.map(contrib).filter(Boolean).join(', ') : typeof c === 'string' ? c : langMap(c?.name)
export const bookTitle = b => langMap(b?.metadata?.title)
export const bookAuthor = b => contrib(b?.metadata?.author)

export const shrinkCover = async blob => {
  if (!blob) return null
  try {
    const bmp = await createImageBitmap(blob)
    const w = Math.min(480, bmp.width), h = Math.round(bmp.height * w / bmp.width)
    const c = document.createElement('canvas'); c.width = w; c.height = h
    c.getContext('2d').drawImage(bmp, 0, 0, w, h)
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85))
  } catch { return null }
}
