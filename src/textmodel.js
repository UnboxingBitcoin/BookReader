// Maps text offsets <-> DOM ranges inside a book page, for highlights and read-aloud.
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'RT', 'RP', 'HEAD', 'TITLE'])
const BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,dd,dt,pre,figcaption,caption,td,th,div,section,article,header,footer,aside,tr,body'

export function textNodes(doc) {
  const out = []
  const root = doc.body ?? doc.documentElement
  const w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => {
      for (let p = n.parentElement; p && p !== root; p = p.parentElement)
        if (SKIP.has(p.tagName) || p.classList?.contains('annotationLayer')) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n)
  return out
}

export function buildIndex(doc) {
  const nodes = []; let pos = 0
  for (const n of textNodes(doc)) { nodes.push({ n, s: pos }); pos += n.data.length }
  return { nodes, len: pos, doc }
}
const find = (idx, off) => {
  let lo = 0, hi = idx.nodes.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (idx.nodes[mid].s <= off) lo = mid; else hi = mid - 1 }
  return idx.nodes[lo]
}
export function rangeFrom(idx, s, e) {
  if (!idx.nodes.length) return null
  const a = find(idx, s), b = find(idx, Math.max(s, e - 1))
  const r = idx.doc.createRange()
  try {
    r.setStart(a.n, Math.min(s - a.s, a.n.data.length))
    r.setEnd(b.n, Math.min(e - b.s, b.n.data.length))
  } catch { return null }
  return r
}
export const pointToOffset = (idx, container, offset) => {
  if (container.nodeType === 3) {
    const hit = idx.nodes.find(x => x.n === container)
    if (hit) return hit.s + offset
  }
  const child = container.childNodes?.[offset]
  for (const x of idx.nodes) {
    if (child) { if (child === x.n || child.contains(x.n) || (child.compareDocumentPosition(x.n) & Node.DOCUMENT_POSITION_FOLLOWING)) return x.s }
    else if (!container.contains(x.n) && (container.compareDocumentPosition(x.n) & Node.DOCUMENT_POSITION_FOLLOWING)) return x.s
  }
  return idx.len
}
export const offsetsOf = (idx, range) =>
  [pointToOffset(idx, range.startContainer, range.startOffset), pointToOffset(idx, range.endContainer, range.endOffset)]

// Sentences for read-aloud, each with its DOM range.
export function sentences(doc, { pdf = false, lang = 'en' } = {}) {
  const win = doc.defaultView
  const hidden = new Map()
  const isHidden = el => {
    if (!el || !win) return false
    if (hidden.has(el)) return hidden.get(el)
    const cs = win.getComputedStyle(el)
    const h = cs.display === 'none' || cs.visibility === 'hidden' || isHidden(el.parentElement)
    hidden.set(el, h); return h
  }
  const blocks = new Map()
  for (const n of textNodes(doc)) {
    if (!n.data.trim() && !pdf) { /* keep whitespace for offsets */ }
    if (!pdf && isHidden(n.parentElement)) continue
    if (n.parentElement?.closest('sup a, a[epub\\:type="noteref"]')) continue
    const block = pdf ? doc.body : (n.parentElement?.closest(BLOCK) ?? doc.body)
    if (!blocks.has(block)) blocks.set(block, [])
    blocks.get(block).push(n)
  }
  const seg = new Intl.Segmenter(lang, { granularity: 'sentence' })
  const out = []
  for (const nodes of blocks.values()) {
    let str = ''; const map = []
    for (const n of nodes) {
      if (pdf && str && !/\s$/.test(str) && !/^\s/.test(n.data)) {
        if (str.endsWith('-')) { str = str.slice(0, -1); map.at(-1).len-- } else str += ' '
      }
      map.push({ n, s: str.length, len: n.data.length }); str += n.data
    }
    if (!str.trim()) continue
    const at = off => {
      let m = map[0]
      for (const x of map) { if (x.s <= off) m = x; else break }
      return [m.n, Math.max(0, Math.min(off - m.s, m.n.data.length))]
    }
    const push = (s, e) => {
      while (s < e && /\s/.test(str[s])) s++
      while (e > s && /\s/.test(str[e - 1])) e--
      const text = str.slice(s, e).replace(/\s+/g, ' ').trim()
      if (!text || !/[\p{L}\p{N}]/u.test(text)) return
      const r = doc.createRange()
      try { r.setStart(...at(s)); r.setEnd(...at(e)) } catch { return }
      out.push({ text, range: r })
    }
    for (const { index, segment } of seg.segment(str)) {
      let s = index; const end = index + segment.length
      while (end - s > 320) {   // split very long sentences at a comma/semicolon
        const sub = str.slice(s, s + 300)
        const cut = Math.max(sub.lastIndexOf(', '), sub.lastIndexOf('; '), sub.lastIndexOf(': '), sub.lastIndexOf(' — '))
        const e = cut > 80 ? s + cut + 1 : s + (sub.lastIndexOf(' ') > 80 ? sub.lastIndexOf(' ') : 300)
        push(s, e); s = e
      }
      push(s, end)
    }
  }
  return out
}
