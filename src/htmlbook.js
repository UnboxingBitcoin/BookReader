// Builds a foliate-compatible "book" from plain HTML, so TXT, Markdown, HTML
// and DOCX open in the same reader as EPUB.
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

export const txtToHTML = text => {
  const lines = text.replace(/\r\n?/g, '\n').split(/\n{2,}/)
  return lines.map(p => {
    const t = p.trim()
    if (!t) return ''
    if (t.length < 80 && /^(chapter|part|book|prologue|epilogue|section)\b/i.test(t)) return `<h2>${esc(t)}</h2>`
    return `<p>${esc(t).replace(/\n/g, ' ')}</p>`
  }).join('\n')
}

export const makeHTMLBook = (html, { title, author, lang = 'en' }) => {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  parsed.querySelectorAll('script, iframe, object, embed').forEach(e => e.remove())
  const nodes = [...parsed.body.childNodes]
  const chunks = []
  let cur = [], size = 0
  const toc = []
  let hId = 0
  for (const n of nodes) {
    const isHead = n.nodeType === 1 && /^H[12]$/.test(n.tagName)
    const len = (n.outerHTML ?? n.textContent ?? '').length
    if ((isHead && size > 2000) || size > 80000) { chunks.push(cur); cur = []; size = 0 }
    if (isHead) {
      n.id ||= 'h' + (hId++)
      toc.push({ label: n.textContent.trim().slice(0, 80), href: `${chunks.length}#${n.id}` })
    }
    cur.push(n); size += len
  }
  if (cur.length) chunks.push(cur)
  if (!chunks.length) chunks.push([parsed.createTextNode('')])
  const urls = []
  const sections = chunks.map((c, i) => {
    const body = c.map(n => n.outerHTML ?? esc(n.textContent ?? '')).join('\n')
    const doc = `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>img{max-width:100%;height:auto}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #8884;padding:4px}</style></head><body>${body}</body></html>`
    const size = new Blob([doc]).size
    return {
      id: i, linear: 'yes', size,
      load: async () => (urls[i] ??= URL.createObjectURL(new Blob([doc], { type: 'text/html' }))),
      createDocument: async () => new DOMParser().parseFromString(doc, 'text/html'),
      unload: () => { if (urls[i]) { URL.revokeObjectURL(urls[i]); urls[i] = null } },
    }
  })
  const split = href => { const [i, id] = String(href).split('#'); return [Number(i) || 0, id] }
  return {
    metadata: { title, author, language: lang },
    sections,
    toc: toc.length ? toc : [{ label: title, href: '0' }],
    dir: 'ltr',
    resolveHref: href => { const [index, id] = split(href); return { index, anchor: doc => (id && doc.getElementById(id)) || 0 } },
    splitTOCHref: href => split(href),
    getTOCFragment: (doc, id) => doc.getElementById(id),
    isExternal: uri => /^\w+:/i.test(uri),
    destroy: () => sections.forEach(s => s.unload()),
  }
}
