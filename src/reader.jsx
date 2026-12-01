import { useEffect, useRef, useState } from 'preact/hooks'
import { I } from './icons.jsx'
import { Sheet, Toggle } from './app.jsx'
import { useStore, updateBook, setSettings, coverURL, addSeconds, toast } from './store.js'
import { db, uid } from './db.js'
import { makeAnyBook, loadFoliate } from './formats.js'
import { THEMES, FONTS, HL_COLORS, readerCSS, themeColors, marginGap, isDark } from './themes.js'
import { buildIndex, rangeFrom, offsetsOf } from './textmodel.js'
import { ReadAloud, VOICES, engine, isIOS } from './speech.js'

const idxCache = new WeakMap()
const indexOf = doc => { let x = idxCache.get(doc); if (!x) { x = buildIndex(doc); idxCache.set(doc, x) } return x }
const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5]
const fmtMB = n => (n / 1048576).toFixed(0)

const PDF_CSS = `::highlight(f-tts){background-color:#ffd60a66}::highlight(f-search){background-color:#ff9f0a88}
${Object.entries(HL_COLORS).map(([k, c]) => `::highlight(f-hl-${k}){background-color:${c}73}`).join('')}
::highlight(f-ul){text-decoration:underline 2px #ff3b30}`

export function Reader({ book, onClose }) {
  const s = useStore()
  const st = s.settings
  const stRef = useRef(st); stRef.current = st
  const host = useRef()
  const viewRef = useRef(null)
  const ttsRef = useRef(null)
  const annsRef = useRef([])
  const uiRef = useRef({})
  const lastAct = useRef(Date.now())
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState(null)
  const [loc, setLoc] = useState(null)
  const [chrome, setChrome] = useState(false)
  const [menu, setMenu] = useState(false)
  const [sheet, setSheet] = useState(null)
  const [anns, setAnns] = useState([])
  const [sel, setSel] = useState(null)
  const [annPop, setAnnPop] = useState(null)
  const [tts, setTts] = useState({ state: 'idle' })
  const [dl, setDl] = useState(null)
  const [scrub, setScrub] = useState(null)
  const [toc, setToc] = useState([])
  const [fxl, setFxl] = useState(book.format === 'pdf' || book.format === 'cbz')
  uiRef.current = { chrome, menu, sheet, sel, annPop }

  const colors = themeColors(st)
  const ui = {
    '--rbg': colors.bg, '--rfg': colors.fg,
    '--rglass': colors.dark ? 'rgba(44,44,46,.78)' : colors.bg === '#ffffff' ? 'rgba(242,242,247,.82)' : colors.bg + 'd9',
    '--rfill': colors.dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.06)',
    background: fxl ? (colors.dark ? '#1c1c1e' : '#e9e9ee') : colors.bg, color: colors.fg,
  }

  /* ----- apply reader settings ----- */
  const apply = () => {
    const v = viewRef.current, r = v?.renderer
    if (!r) return
    const x = stRef.current
    if (v.isFixedLayout) { r.setAttribute('zoom', x.pdfZoom); return }
    r.setStyles?.(readerCSS(x))
    r.setAttribute('flow', x.flow)
    if (x.animated) r.setAttribute('animated', ''); else r.removeAttribute('animated')
    r.setAttribute('gap', marginGap(x.margins))
    r.setAttribute('margin', '44px')
    r.setAttribute('max-inline-size', x.margins === 'narrow' ? '900px' : '720px')
    r.setAttribute('max-column-count', x.columns === 'off' ? '1' : '2')
  }
  useEffect(apply, [st.theme, st.appearance, st.fontSize, st.font, st.bold, st.lineHeight, st.letterSpacing, st.wordSpacing, st.margins, st.justify, st.columns, st.flow, st.animated, st.pdfZoom, ready])
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)'); const f = () => stRef.current.appearance === 'auto' && apply()
    mq.addEventListener('change', f); return () => mq.removeEventListener('change', f)
  }, [])

  /* ----- annotations painting ----- */
  const paint = (doc, index) => {
    const win = doc?.defaultView
    if (!win?.CSS?.highlights) return
    const idx = indexOf(doc)
    const groups = {}
    for (const a of annsRef.current) {
      if (a.type !== 'highlight' || a.index !== index) continue
      const r = rangeFrom(idx, a.s, a.e); if (!r) continue
      const key = a.style === 'underline' ? 'f-ul' : 'f-hl-' + (a.color || 'yellow')
      ;(groups[key] ??= []).push(r)
    }
    for (const k of ['f-ul', ...Object.keys(HL_COLORS).map(c => 'f-hl-' + c)]) {
      if (groups[k]) win.CSS.highlights.set(k, new win.Highlight(...groups[k])); else win.CSS.highlights.delete(k)
    }
  }
  const repaint = () => { for (const c of viewRef.current?.renderer?.getContents?.() ?? []) paint(c.doc, c.index) }
  const saveAnn = async a => {
    await db.putAnnotation(a)
    annsRef.current = [...annsRef.current.filter(x => x.id !== a.id), a]; setAnns(annsRef.current); repaint()
  }
  const delAnn = async id => {
    await db.delAnnotation(id)
    annsRef.current = annsRef.current.filter(x => x.id !== id); setAnns(annsRef.current); repaint()
  }

  /* ----- position helpers ----- */
  const toParent = (doc, x, y) => {
    const fe = doc.defaultView?.frameElement
    if (!fe) return { x, y }
    const r = fe.getBoundingClientRect()
    const k = fe.offsetWidth ? r.width / fe.offsetWidth : 1
    return { x: r.left + x * k, y: r.top + y * k }
  }
  const hitAnn = (doc, index, x, y) => {
    const cr = doc.caretRangeFromPoint?.(x, y) ?? (() => { const p = doc.caretPositionFromPoint?.(x, y); if (!p) return null; const r = doc.createRange(); r.setStart(p.offsetNode, p.offset); return r })()
    if (!cr) return null
    const [off] = offsetsOf(indexOf(doc), cr)
    return annsRef.current.find(a => a.type === 'highlight' && a.index === index && a.s <= off && off < a.e)
  }

  /* ----- open book ----- */
  useEffect(() => {
    let dead = false, view, fb, timer
    ;(async () => {
      try {
        await loadFoliate()
        const file = await db.file(book.id)
        if (!file) throw new Error('This book’s file is missing. Try importing it again.')
        fb = await makeAnyBook(file, book.format, { title: book.title, author: book.author, fileName: book.fileName })
        if (dead) return
        view = document.createElement('foliate-view')
        viewRef.current = view
        host.current.prepend(view)
        view.addEventListener('relocate', onRelocate)
        view.addEventListener('load', onLoad)
        view.addEventListener('click', e => { if (e.target === view) onTap(e.clientX, e.clientY) })
        await view.open(fb)
        if (dead) return
        setFxl(view.isFixedLayout)
        const flat = []
        const walk = (items, depth) => items?.forEach(t => { flat.push({ label: (t.label ?? '').trim(), href: t.href, depth }); walk(t.subitems, depth + 1) })
        walk(fb.toc, 0); setToc(flat)
        apply()
        annsRef.current = await db.annotations(book.id); setAnns(annsRef.current)
        let opened = false
        if (book.cfi) { try { await view.init({ lastLocation: book.cfi }); opened = !!view.lastLocation } catch {} }
        if (!opened && book.progress) { try { await view.goToFraction(book.progress); opened = true } catch {} }
        if (!opened) { try { await view.goToTextStart() } catch { await view.renderer.next() } }
        setReady(true)
        updateBook(book.id, { openedAt: Date.now() })
        const t = new ReadAloud({ view, settings: () => stRef.current, meta: { title: book.title, author: book.author, cover: coverURL(book) }, isPDF: view.isFixedLayout })
        ttsRef.current = t
        t.addEventListener('state', e => setTts(x => ({ ...x, state: e.detail, err: e.detail === 'loading' ? null : x.err })))
        t.addEventListener('sentence', e => setTts(x => ({ ...x, ...e.detail })))
        t.addEventListener('error', e => { setTts(x => ({ ...x, err: e.detail })); setDl(null) })
        t.addEventListener('fallback', e => { setTts(x => ({ ...x, fallback: e.detail })); toast('Kokoro couldn’t start (' + e.detail + '). Reading with the built-in voice for now.') })
        t.addEventListener('finished', () => toast('Reached the end of the book'))
        t.addEventListener('slept', () => toast('Sleep timer: stopped reading'))
        t.addEventListener('sleep', e => setTts(x => ({ ...x, sleep: e.detail })))
      } catch (e) { console.error(e); setErr(e.message || String(e)) }
    })()
    const onProg = p => setDl(x => ({ ...(x ?? {}), ...p }))
    engine.listeners.add(onProg)
    timer = setInterval(() => {
      if (document.visibilityState !== 'visible' && ttsRef.current?.state !== 'playing') return
      if (Date.now() - lastAct.current < 180000 || ttsRef.current?.state === 'playing') addSeconds(15)
    }, 15000)
    const key = e => {
      const u = uiRef.current
      if (u.sheet) { if (e.key === 'Escape') setSheet(null); return }
      if (e.key === 'Escape' && (u.sel || u.annPop)) { setSel(null); setAnnPop(null); return }
      lastAct.current = Date.now()
      const v = viewRef.current
      if (['ArrowRight', 'PageDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey)) { e.preventDefault?.(); v?.goRight() }
      else if (['ArrowLeft', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey)) { e.preventDefault?.(); v?.goLeft() }
      else if (e.key === 'Escape') { if (uiRef.current.menu || uiRef.current.chrome) { setMenu(false); setChrome(false) } else onClose() }
    }
    addEventListener('keydown', key)
    uiRef.current.key = key
    return () => {
      dead = true; clearInterval(timer); engine.listeners.delete(onProg)
      removeEventListener('keydown', key)
      ttsRef.current?.destroy()
      try { view?.close(); view?.remove() } catch {}
      try { fb?.destroy?.() } catch {}
    }
  }, [])

  let saveT
  function onRelocate(e) {
    const d = e.detail
    lastAct.current = Date.now()
    setLoc({ ...d })
    setSel(null); setAnnPop(null)
    clearTimeout(saveT)
    saveT = setTimeout(() => {
      const patch = { cfi: d.cfi, progress: d.fraction ?? 0 }
      if ((d.fraction ?? 0) > 0.995 && !book.finished) { patch.finished = true; patch.finishedAt = Date.now(); toast('Marked as Finished') }
      updateBook(book.id, patch)
    }, 400)
    const t = ttsRef.current
    const cur = viewRef.current?.renderer?.getContents?.()[0]
    if (t && !t.navigating && (t.state === 'playing' || t.state === 'paused') && cur && cur.index !== t.sec) t.restartHere()
  }

  function onTap(px, py) {
    lastAct.current = Date.now()
    const u = uiRef.current
    if (u.menu || u.sel || u.annPop) { setMenu(false); setSel(null); setAnnPop(null); return }
    if (u.chrome) { setChrome(false); return }
    const v = viewRef.current
    const w = innerWidth
    if (stRef.current.flow === 'scrolled' && !v?.isFixedLayout) { setChrome(true); return }
    if (px < w * 0.22) v?.goLeft()
    else if (px > w * 0.78) v?.goRight()
    else setChrome(true)
  }

  function onLoad(e) {
    const { doc, index } = e.detail
    const v = viewRef.current
    if (v?.isFixedLayout) {
      const style = doc.createElement('style'); style.textContent = PDF_CSS; doc.head?.append(style)
      let sx = 0, sy = 0
      doc.addEventListener('touchstart', ev => { sx = ev.touches[0].clientX; sy = ev.touches[0].clientY }, { passive: true })
      doc.addEventListener('touchend', ev => {
        const t = ev.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && doc.getSelection().isCollapsed) { dx < 0 ? v.goRight() : v.goLeft() }
      }, { passive: true })
      if (uiRef.current.pdfQuery) markQuery(doc, uiRef.current.pdfQuery)
    }
    doc.addEventListener('keydown', ev => uiRef.current.key?.(ev))
    doc.addEventListener('click', ev => {
      if (ev.defaultPrevented) return
      const s = doc.getSelection()
      if (s && !s.isCollapsed) return
      const a = hitAnn(doc, index, ev.clientX, ev.clientY)
      const p = toParent(doc, ev.clientX, ev.clientY)
      if (a) { setAnnPop({ a, x: p.x, y: p.y }); setSel(null); return }
      onTap(p.x, p.y)
    })
    let selT
    doc.addEventListener('selectionchange', () => {
      clearTimeout(selT)
      selT = setTimeout(() => {
        const s = doc.getSelection()
        if (!s || s.isCollapsed || !s.toString().trim()) { if (uiRef.current.sel?.doc === doc && !uiRef.current.sel.keep) setSel(null); return }
        const range = s.getRangeAt(0)
        const rects = [...range.getClientRects()].filter(r => r.width > 0)
        if (!rects.length) return
        const top = toParent(doc, rects[0].left, rects[0].top)
        const bot = toParent(doc, rects.at(-1).right, rects.at(-1).bottom)
        setChrome(false); setMenu(false); setAnnPop(null)
        setSel({ doc, index, range: range.cloneRange(), text: s.toString().trim(), x: (top.x + bot.x) / 2, y: top.y, y2: bot.y })
      }, 350)
    })
    paint(doc, index)
  }

  /* ----- selection actions ----- */
  const makeAnn = (extra = {}) => {
    const { doc, index, range, text } = sel
    const [s0, e0] = offsetsOf(indexOf(doc), range)
    const v = viewRef.current
    let cfi = null; try { cfi = v.isFixedLayout ? null : v.getCFI(index, range) } catch {}
    return { id: uid(), bookId: book.id, type: 'highlight', index, s: s0, e: e0, text, color: stRef.current.hlColor, style: 'highlight', note: '', created: Date.now(), label: v.lastLocation?.tocItem?.label ?? '', fraction: v.lastLocation?.fraction ?? 0, cfi, ...extra }
  }
  const clearSel = () => { try { sel?.doc.getSelection().removeAllRanges() } catch {} setSel(null) }
  const doHighlight = async () => { const a = makeAnn(); await saveAnn(a); const p = { x: sel.x, y: sel.y }; clearSel(); setAnnPop({ a, ...p }) }
  const doNote = async () => { const a = makeAnn(); await saveAnn(a); clearSel(); setSheet({ type: 'note', a }) }
  const doCopy = async (t = sel.text) => { try { await navigator.clipboard.writeText(t); toast('Copied') } catch { toast('Couldn’t copy') } clearSel() }
  const doSpeak = () => { const r = sel.range; clearSel(); startTts(r) }

  const goToAnn = async a => {
    const v = viewRef.current
    setSheet(null)
    await v.renderer.goTo({ index: a.index, anchor: doc => (a.type === 'highlight' ? rangeFrom(indexOf(doc), a.s, a.e) : null) ?? 0 })
      .catch(() => a.cfi && v.goTo(a.cfi))
    if (a.type === 'bookmark' && a.cfi) v.goTo(a.cfi)
  }

  /* ----- bookmarks ----- */
  const curLoc = loc?.location?.current ?? null
  const curIdx = viewRef.current?.renderer?.getContents?.()[0]?.index
  const bmHere = anns.find(a => a.type === 'bookmark' && (fxl ? a.index === curIdx : (a.loc != null && curLoc != null && a.loc >= curLoc && a.loc < (loc.location.next ?? curLoc + 1))))
  const toggleBookmark = () => {
    if (bmHere) { delAnn(bmHere.id); toast('Bookmark removed'); return }
    const v = viewRef.current, l = v.lastLocation
    saveAnn({ id: uid(), bookId: book.id, type: 'bookmark', index: curIdx, loc: l?.location?.current, cfi: l?.cfi, fraction: l?.fraction ?? 0, label: l?.tocItem?.label ?? '', page: pageText(), created: Date.now() })
    toast('Bookmarked')
  }

  /* ----- read aloud ----- */
  const startTts = r => {
    const t = ttsRef.current
    if (!t) return
    setDl(null)
    setChrome(false); setMenu(false)
    t.start(r)
  }

  /* ----- labels ----- */
  const pageText = () => {
    if (!loc) return ''
    if (fxl) return `Page ${(loc.section?.current ?? curIdx ?? 0) + 1} of ${loc.section?.total ?? '?'}`
    const l = loc.location
    return l ? `${l.current + 1} of ${l.total}` : ''
  }
  const r = viewRef.current?.renderer
  let left = null
  try { if (ready && loc && !fxl && r && st.flow !== 'scrolled' && r.pages) left = Math.max(0, r.pages - 2 - r.page) } catch {}
  const leftText = left == null ? '' : left === 0 ? 'Last page in chapter' : `${left} ${left === 1 ? 'page' : 'pages'} left in chapter`
  const chap = loc?.tocItem?.label?.trim() || book.title

  const markQuery = (doc, q) => {
    const win = doc.defaultView; if (!win?.CSS?.highlights || !q) return
    const idx = indexOf(doc), text = idx.nodes.map(n => n.n.data).join('').toLowerCase()
    const rs = []; let i = 0; const ql = q.toLowerCase()
    while ((i = text.indexOf(ql, i)) > -1 && rs.length < 200) { const r = rangeFrom(idx, i, i + q.length); if (r) rs.push(r); i += q.length }
    rs.length ? win.CSS.highlights.set('f-search', new win.Highlight(...rs)) : win.CSS.highlights.delete('f-search')
  }

  const close = () => { ttsRef.current?.stop(); onClose() }
  const playing = tts.state === 'playing'
  const showPlayer = tts.state !== 'idle' || !!tts.err

  return (
    <div class={'reader opening' + (chrome ? ' chrome' : '') + (fxl ? ' fxl' : '') + (st.flow === 'scrolled' && !fxl ? ' scrolled' : '')} style={ui} ref={host}>
      {!ready && !err && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', opacity: .6 }}>Opening…</div>}
      {err && <div class="empty" style={{ position: 'absolute', inset: 0, alignContent: 'center' }}><h3>Can’t open this book</h3><p>{err}</p><button class="btn" onClick={close}>Back to Library</button></div>}
      {ready && <>
        <div class="r-head">{chap}</div>
        <div class="r-foot"><span>{pageText()}</span><span>{leftText}</span></div>
      </>}
      {bmHere && <div class="bmk" />}
      {st.brightness < 1 && <div class="dim" style={{ opacity: 1 - st.brightness }} />}

      <div class="r-top">
        <button class="circle" aria-label="Close book" onClick={close}><I n="close" /></button>
        <div class="ttl">{book.title}</div>
        <button class="circle" aria-label="Listen" onClick={() => showPlayer ? ttsRef.current.toggle() : startTts()}><I n="headphones" /></button>
      </div>
      <div class="r-bottom">
        <div class="scrub">
          <input type="range" min="0" max="1" step="0.001" aria-label="Book position" value={scrub ?? loc?.fraction ?? 0}
            onInput={e => setScrub(+e.target.value)} onChange={e => { viewRef.current?.goToFraction(+e.target.value); setScrub(null) }} />
          <div class="small">{scrub != null ? `${Math.round(scrub * 100)}%` : `${chap} · ${pageText()}`}</div>
        </div>
        <button class="circle" style={{ width: 50, height: 50 }} aria-label="Menu" onClick={() => setMenu(m => !m)}><I n="menu" /></button>
      </div>

      {menu && (
        <div class="rmenu" role="menu">
          <button class="item" onClick={() => { setMenu(false); setChrome(false); setSheet({ type: 'contents' }) }}>Contents <I n="toc" /></button>
          <button class="item" onClick={() => { setMenu(false); setChrome(false); setSheet({ type: 'search' }) }}>Search Book <I n="search" /></button>
          <button class="item" onClick={() => { setMenu(false); setChrome(false); setSheet({ type: 'themes' }) }}>Themes & Settings <I n="aa" /></button>
          <div class="icons">
            <button aria-label="Bookmark" class={bmHere ? 'on' : ''} onClick={toggleBookmark}><I n={bmHere ? 'bookmarkF' : 'bookmark'} /></button>
            <button aria-label="Listen" onClick={() => startTts()}><I n="headphones" /></button>
            <button aria-label="Highlights and notes" onClick={() => { setMenu(false); setChrome(false); setSheet({ type: 'contents', tab: 'notes' }) }}><I n="note" /></button>
          </div>
        </div>
      )}

      {showPlayer && (
        <div class="player" role="region" aria-label="Read aloud">
          <button class="pb" aria-label="Previous sentence" onClick={() => ttsRef.current.skip(-1)}><I n="back15" /></button>
          <button class="pb main" aria-label={playing ? 'Pause' : 'Play'} onClick={() => ttsRef.current.toggle()}><I n={playing ? 'pause' : 'play'} /></button>
          <button class="pb" aria-label="Next sentence" onClick={() => ttsRef.current.skip(1)}><I n="fwd15" /></button>
          <div class="info">
            {tts.err && tts.state === 'idle' ? <>
              <b>Voice didn’t start · tap ▶ to retry</b><span style={{ whiteSpace: 'normal' }}>{tts.err}</span>
            </> : tts.state === 'loading' ? <>
              <b>{dl?.stage === 'warmup' ? 'Almost ready…' : dl?.stage === 'setup' || (dl?.total && dl.loaded >= dl.total) ? 'Setting up voice… (up to a minute)' : dl?.total ? `Downloading voice · ${fmtMB(dl.loaded)} of ${fmtMB(dl.total)} MB` : 'Preparing voice…'}</b>
              <div class="loadbar"><i style={{ width: dl?.stage === 'warmup' ? '100%' : dl?.total ? `${(dl.loaded / dl.total) * 100}%` : '8%' }} /></div>
            </> : <>
              <b>{ttsRef.current?.system ? 'Device voice' : (VOICES.find(v => v[0] === st.voice)?.[1] ?? 'Voice')} · {tts.sleep ? `sleep ${tts.sleep === 'chapter' ? 'at chapter end' : tts.sleep + 'm'}` : 'Reading'}</b>
              <span>{tts.text ?? ''}</span>
            </>}
          </div>
          {tts.err && tts.state === 'idle' ? <button class="pb" aria-label="Dismiss" onClick={() => setTts(x => ({ ...x, err: null }))}><I n="close" /></button> : <button class="rate" onClick={() => { const n = RATES[(RATES.indexOf(st.rate) + 1) % RATES.length] ?? 1; setSettings({ rate: n }); ttsRef.current.setRate(n) }}>{st.rate}×</button>}
          <button class="pb" aria-label="Listening options" onClick={() => setSheet({ type: 'listen' })}><I n="more" /></button>
        </div>
      )}

      {sel && <SelMenu sel={sel} onHighlight={doHighlight} onNote={doNote} onCopy={() => doCopy()} onSpeak={doSpeak}
        onLookup={() => { const w = sel.text; clearSel(); setSheet({ type: 'lookup', word: w }) }}
        onSearch={() => { const q = sel.text; clearSel(); setSheet({ type: 'search', q }) }} />}
      {annPop && <AnnMenu pop={annPop} onClose={() => setAnnPop(null)}
        onColor={c => { const a = { ...annPop.a, color: c, style: 'highlight' }; saveAnn(a); setSettings({ hlColor: c }); setAnnPop({ ...annPop, a }) }}
        onUnderline={() => { const a = { ...annPop.a, style: 'underline' }; saveAnn(a); setAnnPop({ ...annPop, a }) }}
        onNote={() => { setSheet({ type: 'note', a: annPop.a }); setAnnPop(null) }}
        onCopy={() => { navigator.clipboard?.writeText(annPop.a.text).then(() => toast('Copied'), () => {}); setAnnPop(null) }}
        onDelete={() => { delAnn(annPop.a.id); setAnnPop(null) }} />}

      {sheet?.type === 'contents' && <ContentsSheet tab0={sheet.tab} toc={toc} loc={loc} anns={anns} onClose={() => setSheet(null)}
        goHref={h => { setSheet(null); viewRef.current.goTo(h) }} goAnn={goToAnn} delAnn={delAnn} />}
      {sheet?.type === 'themes' && <ThemesSheet st={st} fxl={fxl} onClose={() => setSheet(null)} />}
      {sheet?.type === 'search' && <SearchSheet q0={sheet.q} view={viewRef.current} fxl={fxl} onClose={() => { viewRef.current?.clearSearch(); uiRef.current.pdfQuery = null; repaintSearch(); setSheet(null) }}
        onGo={(cfi, q) => { setSheet(null); uiRef.current.pdfQuery = fxl ? q : null; viewRef.current.goTo(cfi).then(() => { if (fxl) for (const c of viewRef.current.renderer.getContents()) markQuery(c.doc, q) }) }} />}
      {sheet?.type === 'note' && <NoteSheet a={sheet.a} onSave={a => { saveAnn(a); setSheet(null) }} onClose={() => setSheet(null)} />}
      {sheet?.type === 'lookup' && <LookupSheet word={sheet.word} onClose={() => setSheet(null)} />}
      {sheet?.type === 'listen' && <ListenSheet st={st} tts={tts} t={ttsRef.current} onClose={() => setSheet(null)} />}
    </div>
  )
  function repaintSearch() { for (const c of viewRef.current?.renderer?.getContents?.() ?? []) c.doc?.defaultView?.CSS?.highlights?.delete('f-search') }
}

/* ---------- floating menus ---------- */
function place(x, y, y2, w = 360) {
  const left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2))
  const top = y > 110 ? y - 52 : Math.min(innerHeight - 60, (y2 ?? y) + 14)
  return { left, top, maxWidth: innerWidth - 16 }
}
function SelMenu({ sel, onHighlight, onNote, onCopy, onSpeak, onLookup, onSearch }) {
  const oneWord = !/\s/.test(sel.text) && sel.text.length < 40
  return (
    <div class="selmenu" style={{ ...place(sel.x, sel.y, sel.y2, oneWord ? 440 : 400), overflowX: 'auto' }} onPointerDown={e => e.preventDefault()}>
      <button onClick={onCopy}>Copy</button>
      {oneWord && <button onClick={onLookup}>Look Up</button>}
      <button onClick={onHighlight}>Highlight</button>
      <button onClick={onNote}>Note</button>
      <button onClick={onSpeak}>Speak</button>
      <button onClick={onSearch}>Search</button>
    </div>
  )
}
function AnnMenu({ pop, onColor, onUnderline, onNote, onCopy, onDelete, onClose }) {
  return (
    <>
      <div class="scrim" style={{ background: 'transparent', zIndex: 74 }} onClick={onClose} />
      <div class="selmenu" style={{ ...place(pop.x, pop.y, pop.y, 380), padding: '0 6px' }}>
        {Object.entries(HL_COLORS).map(([k, c]) => (
          <button key={k} class={'sw' + (pop.a.style !== 'underline' && pop.a.color === k ? ' on' : '')} style={{ background: c }} aria-label={k} onClick={() => onColor(k)} />
        ))}
        <button aria-label="Underline" style={{ textDecoration: 'underline', textDecorationColor: '#ff3b30', fontWeight: 700, border: pop.a.style === 'underline' ? '2px solid #fff' : 0, borderRadius: 8, height: 30, margin: '0 4px' }} onClick={onUnderline}>U</button>
        <button onClick={onNote}>Note</button>
        <button onClick={onCopy}>Copy</button>
        <button onClick={onDelete} aria-label="Delete highlight"><I n="trash" size={18} /></button>
      </div>
    </>
  )
}

/* ---------- sheets ---------- */
function ContentsSheet({ tab0, toc, loc, anns, onClose, goHref, goAnn, delAnn }) {
  const [tab, setTab] = useState(tab0 ?? 'toc')
  const cur = loc?.tocItem?.href
  const bms = anns.filter(a => a.type === 'bookmark').sort((a, b) => a.fraction - b.fraction)
  const hls = anns.filter(a => a.type === 'highlight').sort((a, b) => a.index - b.index || a.s - b.s)
  const ref = useRef()
  useEffect(() => { ref.current?.querySelector('.cur')?.scrollIntoView({ block: 'center' }) }, [tab])
  return (
    <Sheet title="Contents" onClose={onClose}>
      <div class="seg tabs3">
        {[['toc', 'Contents'], ['bm', 'Bookmarks'], ['notes', 'Highlights']].map(([k, l]) => <button key={k} class={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <div ref={ref} style={{ minHeight: 200 }}>
        {tab === 'toc' && (toc.length ? toc.map((t, k) => (
          <button key={k} class={'tocitem' + (t.href === cur ? ' cur' : '')} style={{ paddingLeft: 4 + t.depth * 18 }} onClick={() => goHref(t.href)}>
            <span>{t.label || 'Untitled'}</span>
          </button>
        )) : <p class="muted">This book has no table of contents.</p>)}
        {tab === 'bm' && (bms.length ? bms.map(a => (
          <div key={a.id} style={{ display: 'flex', alignItems: 'center' }}>
            <button class="tocitem" style={{ flex: 1 }} onClick={() => goAnn(a)}><span><I n="bookmarkF" size={16} style={{ color: 'var(--red)', display: 'inline', verticalAlign: '-3px', marginRight: 8 }} />{a.label || 'Bookmark'}</span><small>{a.page}</small></button>
            <button class="dots" onClick={() => delAnn(a.id)} aria-label="Delete bookmark"><I n="trash" size={18} /></button>
          </div>
        )) : <p class="muted">No bookmarks yet. Use the bookmark button in the menu to add one.</p>)}
        {tab === 'notes' && (hls.length ? hls.map(a => (
          <div key={a.id} style={{ display: 'flex', alignItems: 'flex-start' }}>
            <button class="anno" onClick={() => goAnn(a)}>
              <small>{a.label} · {new Date(a.created).toLocaleDateString()}</small>
              <q style={{ borderColor: a.style === 'underline' ? '#ff3b30' : HL_COLORS[a.color] }}>{a.text}</q>
              {a.note && <div class="note">{a.note}</div>}
            </button>
            <button class="dots" style={{ marginTop: 12 }} onClick={() => delAnn(a.id)} aria-label="Delete highlight"><I n="trash" size={18} /></button>
          </div>
        )) : <p class="muted">Select text in the book and tap Highlight or Note.</p>)}
        {tab === 'notes' && hls.length > 0 && (
          <button class="btn gray" style={{ marginTop: 16, width: '100%', justifyContent: 'center' }} onClick={() => {
            const txt = hls.map(a => `“${a.text}”${a.note ? `\n  Note: ${a.note}` : ''}\n  (${a.label})`).join('\n\n')
            navigator.clipboard?.writeText(txt).then(() => toast('All highlights copied'), () => toast('Couldn’t copy'))
          }}><I n="copy" /> Copy All Highlights</button>
        )}
      </div>
    </Sheet>
  )
}

function ThemesSheet({ st, fxl, onClose }) {
  const [custom, setCustom] = useState(false)
  const dark = isDark(st.appearance)
  if (custom) return <CustomizeSheet st={st} onBack={() => setCustom(false)} onClose={onClose} />
  return (
    <Sheet title="Themes & Settings" onClose={onClose}>
      {!fxl && <div class="sizes">
        <button aria-label="Smaller text" onClick={() => setSettings({ fontSize: Math.max(60, st.fontSize - 10) })} style={{ fontSize: 15 }}>A</button>
        <button aria-label="Larger text" onClick={() => setSettings({ fontSize: Math.min(260, st.fontSize + 10) })} style={{ fontSize: 24 }}>A</button>
      </div>}
      <div class="group">
        <div class="slider-row"><I n="sun" size={16} /><input type="range" min="0.3" max="1" step="0.01" value={st.brightness} aria-label="Brightness" onInput={e => setSettings({ brightness: +e.target.value })} /><I n="sun" size={24} /></div>
      </div>
      <div class="seg" style={{ marginBottom: 14 }}>
        {[['auto', 'Match Device'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => <button key={k} class={st.appearance === k ? 'on' : ''} onClick={() => setSettings({ appearance: k })}>{l}</button>)}
      </div>
      {fxl ? (
        <div class="group">
          <div class="row"><span class="grow">Page fit</span>
            <div class="seg" style={{ width: 200 }}>{[['fit-page', 'Page'], ['fit-width', 'Width']].map(([k, l]) => <button key={k} class={st.pdfZoom === k ? 'on' : ''} onClick={() => setSettings({ pdfZoom: k })}>{l}</button>)}</div>
          </div>
        </div>
      ) : <>
        <div class="themes">
          {THEMES.map(t => {
            const [bg, fg] = dark ? t.dark : t.light
            const f = FONTS.find(f => f.id === t.font)
            return (
              <button key={t.id} class={st.theme === t.id ? 'on' : ''} style={{ background: bg, color: fg }} onClick={() => setSettings({ theme: t.id, font: null, bold: false })}>
                <b style={{ fontFamily: f?.css ?? 'ui-serif, Georgia, serif', fontWeight: t.bold ? 800 : t.weight ?? 500 }}>Aa</b><span>{t.name}</span>
              </button>
            )
          })}
        </div>
        <div class="group"><button class="row" onClick={() => setCustom(true)}><I n="edit" /><span class="grow">Customize</span><I n="chevR" size={16} /></button></div>
      </>}
    </Sheet>
  )
}

function CustomizeSheet({ st, onBack, onClose }) {
  const t = THEMES.find(t => t.id === st.theme)
  const fontId = st.font ?? t.font
  const [fonts, setFonts] = useState(false)
  const slider = (label, key, min, max, step, fmt) => (
    <div class="row" style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 4, padding: '10px 16px' }}>
      <span>{label}</span><span class="muted small">{fmt(st[key])}</span>
      <input style={{ gridColumn: '1 / -1', accentColor: 'var(--accent)' }} type="range" min={min} max={max} step={step} value={st[key]} onInput={e => setSettings({ [key]: +e.target.value })} />
    </div>
  )
  if (fonts) return (
    <Sheet title="Font" onClose={onClose} right={<button class="accent" style={{ fontWeight: 600 }} onClick={() => setFonts(false)}>Done</button>}>
      <div class="group">
        {FONTS.map(f => (
          <button key={f.id} class="row" onClick={() => setSettings({ font: f.id })}>
            <span class="grow" style={{ fontFamily: f.css, fontSize: 18 }}>{f.name}</span>{fontId === f.id && <I n="check" style={{ color: 'var(--accent)' }} />}
          </button>
        ))}
      </div>
      <p class="muted small">Apple fonts show on iPhone and iPad; Android uses a close match.</p>
    </Sheet>
  )
  return (
    <Sheet title={`Customize ${t?.name ?? ''}`} onClose={onClose} right={<button class="accent" style={{ fontWeight: 600 }} onClick={onBack}>Done</button>}>
      <div class="group">
        <button class="row" onClick={() => setFonts(true)}><span class="grow">Font</span><span class="muted">{FONTS.find(f => f.id === fontId)?.name}</span><I n="chevR" size={16} /></button>
        <div class="row"><span class="grow">Bold Text</span><Toggle on={st.bold || t?.bold} onChange={v => setSettings({ bold: v })} /></div>
      </div>
      <div class="group">
        {slider('Line Spacing', 'lineHeight', 1, 2.4, 0.05, v => v.toFixed(2))}
        {slider('Character Spacing', 'letterSpacing', 0, 0.15, 0.005, v => `${Math.round(v * 1000) / 10}%`)}
        {slider('Word Spacing', 'wordSpacing', 0, 0.6, 0.02, v => `${Math.round(v * 100)}%`)}
      </div>
      <div class="group">
        <div class="row"><span class="grow">Margins</span><div class="seg" style={{ width: 210 }}>{[['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']].map(([k, l]) => <button key={k} class={st.margins === k ? 'on' : ''} onClick={() => setSettings({ margins: k })}>{l}</button>)}</div></div>
        <div class="row"><span class="grow">Justify Text</span><Toggle on={st.justify} onChange={v => setSettings({ justify: v })} /></div>
        <div class="row"><span class="grow">Allow Multiple Columns</span><Toggle on={st.columns !== 'off'} onChange={v => setSettings({ columns: v ? 'auto' : 'off' })} /></div>
      </div>
      <div class="group">
        <div class="row"><span class="grow">Page Turn</span>
          <div class="seg" style={{ width: 210 }}>
            {[['slide', 'Slide'], ['none', 'None'], ['scroll', 'Scroll']].map(([k, l]) => {
              const on = k === 'scroll' ? st.flow === 'scrolled' : st.flow !== 'scrolled' && (k === 'slide') === st.animated
              return <button key={k} class={on ? 'on' : ''} onClick={() => setSettings(k === 'scroll' ? { flow: 'scrolled' } : { flow: 'paginated', animated: k === 'slide' })}>{l}</button>
            })}
          </div>
        </div>
      </div>
      <div class="group"><button class="row danger" onClick={() => setSettings({ font: null, bold: false, lineHeight: 1.5, letterSpacing: 0, wordSpacing: 0, margins: 'normal', justify: true, columns: 'auto' })}><span class="grow">Reset Theme</span></button></div>
    </Sheet>
  )
}

function SearchSheet({ q0, view, fxl, onClose, onGo }) {
  const [q, setQ] = useState(q0 ?? '')
  const [res, setRes] = useState([])
  const [prog, setProg] = useState(null)
  const run = useRef(0)
  const go = async query => {
    const tok = ++run.current
    setRes([]); setProg(0)
    if (!query.trim()) { setProg(null); return }
    try {
      const out = []
      for await (const r of view.search({ query, matchCase: false, matchDiacritics: false, matchWholeWords: false })) {
        if (tok !== run.current) return
        if (r === 'done') break
        if (r.progress != null) setProg(r.progress)
        if (r.subitems) { out.push(r); setRes([...out]) }
      }
      setProg(null)
    } catch (e) { console.error(e); setProg(null); toast('Search isn’t available for this book') }
  }
  useEffect(() => { if (q0) go(q0) }, [])
  const total = res.reduce((n, r) => n + r.subitems.length, 0)
  return (
    <Sheet title="Search Book" onClose={onClose}>
      <form onSubmit={e => { e.preventDefault(); go(q) }}>
        <label class="searchbox"><I n="search" size={18} /><input type="search" enterkeyhint="search" placeholder="Search this book" value={q} onInput={e => setQ(e.target.value)} autoFocus={!q0} /></label>
      </form>
      {prog != null && <div class="loadbar" style={{ margin: '10px 0' }}><i style={{ width: `${prog * 100}%` }} /></div>}
      {res.length > 0 && <p class="muted small">{total} result{total === 1 ? '' : 's'}</p>}
      {res.map((r, k) => (
        <div key={k}>
          {r.label && <div class="muted small" style={{ margin: '12px 0 2px', fontWeight: 600 }}>{r.label}</div>}
          {r.subitems.map((x, j) => (
            <button key={j} class="tocitem" style={{ display: 'block' }} onClick={() => onGo(x.cfi, q)}>
              <span class="muted">{x.excerpt.pre}</span><b style={{ background: '#ff9f0a55', borderRadius: 3 }}>{x.excerpt.match}</b><span class="muted">{x.excerpt.post}</span>
            </button>
          ))}
        </div>
      ))}
      {prog == null && q && !res.length && run.current > 0 && <p class="muted">No results.</p>}
    </Sheet>
  )
}

function NoteSheet({ a, onSave, onClose }) {
  const [v, setV] = useState(a.note ?? '')
  return (
    <Sheet title="Note" onClose={onClose} right={<button class="accent" style={{ fontWeight: 600 }} onClick={() => onSave({ ...a, note: v.trim() })}>Done</button>}>
      <blockquote style={{ margin: '0 0 12px', paddingLeft: 10, borderLeft: `4px solid ${HL_COLORS[a.color] ?? '#ffd60a'}`, fontFamily: 'ui-serif, Georgia, serif', color: 'var(--ink2)', maxHeight: 120, overflow: 'auto' }}>{a.text}</blockquote>
      <textarea class="field" placeholder="Add a note" value={v} onInput={e => setV(e.target.value)} autoFocus />
    </Sheet>
  )
}

function LookupSheet({ word, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase().replace(/[^\p{L}'-]/gu, ''))}`)
      .then(r => r.ok ? r.json() : Promise.reject(r.status === 404 ? 'No definition found.' : 'Dictionary unavailable.'))
      .then(setData, e => setError(typeof e === 'string' ? e : 'You appear to be offline.'))
  }, [])
  return (
    <Sheet title={word} onClose={onClose}>
      {!data && !error && <p class="muted">Looking up…</p>}
      {error && <p class="muted">{error}</p>}
      {data?.slice(0, 2).map((e, k) => (
        <div key={k} style={{ marginBottom: 14 }}>
          {e.phonetic && <div class="muted" style={{ marginBottom: 6 }}>{e.phonetic}</div>}
          {e.meanings.slice(0, 4).map((m, j) => (
            <div key={j} class="group" style={{ padding: '12px 16px' }}>
              <i class="muted">{m.partOfSpeech}</i>
              <ol style={{ margin: '6px 0 0', paddingLeft: 20, display: 'grid', gap: 6 }}>
                {m.definitions.slice(0, 3).map((d, i) => <li key={i}>{d.definition}{d.example && <div class="muted small" style={{ marginTop: 2 }}>“{d.example}”</div>}</li>)}
              </ol>
            </div>
          ))}
        </div>
      ))}
      <a class="row group" style={{ color: 'var(--blue)', textDecoration: 'none' }} href={`https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(word)}`} target="_blank" rel="noopener">Search Wikipedia</a>
    </Sheet>
  )
}

function ListenSheet({ st, tts, t, onClose }) {
  const sleep = tts.sleep
  return (
    <Sheet title="Listening" onClose={onClose}>
      <div class="muted small" style={{ margin: '0 0 6px 4px' }}>VOICE</div>
      <div class="group voices">
        {VOICES.map(([id, name, desc]) => (
          <button key={id} class="row" onClick={() => { setSettings({ voice: id }); if (t && t.state !== 'idle') setTimeout(() => t.restartHere(), 50) }}>
            <span class="grow">{name} <small>· {desc}</small></span>{st.voice === id && <I n="check" style={{ color: 'var(--accent)' }} />}
          </button>
        ))}
      </div>
      <div class="muted small" style={{ margin: '0 0 6px 4px' }}>SLEEP TIMER</div>
      <div class="group">
        {[[null, 'Off'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], ['chapter', 'End of chapter']].map(([v, l]) => (
          <button key={l} class="row" onClick={() => t?.setSleep(v)}><span class="grow">{l}</span>{(sleep ?? null) === v && <I n="check" style={{ color: 'var(--accent)' }} />}</button>
        ))}
      </div>
      <div class="group">
        <div class="row"><span class="grow">Turn pages with the voice</span><Toggle on={st.followAlong} onChange={v => setSettings({ followAlong: v })} /></div>
        <div class="row"><span class="grow">Keep screen on while listening</span><Toggle on={st.keepAwake} onChange={v => setSettings({ keepAwake: v })} /></div>
      </div>
      <div class="muted small" style={{ margin: '0 0 6px 4px' }}>VOICE ENGINE</div>
      <div class="group">
        {[['auto', 'Automatic', isIOS ? 'Compact Kokoro on iPhone and iPad' : 'GPU Kokoro when available'],
          ['wasm', 'Kokoro Compact', '90 MB once · works on all phones'],
          ['webgpu', 'Kokoro Large', '310 MB once · faster, needs lots of memory'],
          ['system', 'Device voice', 'Instant, no download · uses the phone’s own voices']].map(([k, l, d]) => (
          <button key={k} class="row" style={{ minHeight: 58 }} onClick={() => {
            setSettings({ engine: k }); engine.reset()
            if (t && t.state !== 'idle') setTimeout(() => t.restartHere(), 50)
          }}>
            <span class="grow" style={{ display: 'grid' }}>{l}<small class="muted" style={{ fontSize: 13 }}>{d}</small></span>{st.engine === k && <I n="check" style={{ color: 'var(--accent)' }} />}
          </button>
        ))}
      </div>
      <p class="muted small" style={{ margin: '-6px 4px 14px' }}>
        {t?.system ? 'Now reading with the device voice.' : engine.device ? `Kokoro is running on this device (${engine.device === 'webgpu' ? 'GPU' : 'CPU'}).` : 'Kokoro runs on this device; nothing is sent online.'}
        {engine.lastError ? ` Last Kokoro problem: ${engine.lastError}.` : ''}
      </p>
      {tts.state !== 'idle' && <div class="group"><button class="row danger" onClick={() => { t.stop(); onClose() }}><span class="grow">Stop Reading</span><I n="stop" /></button></div>}
    </Sheet>
  )
}
