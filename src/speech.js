// Read-aloud controller: Kokoro in a worker, sentence highlighting, auto page turns,
// lock-screen controls, sleep timer.
import { sentences } from './textmodel.js'

export const VOICES = [
  ['af_heart', 'Heart', 'American · Female'], ['af_bella', 'Bella', 'American · Female'],
  ['af_nicole', 'Nicole', 'American · Female, soft'], ['af_sarah', 'Sarah', 'American · Female'],
  ['af_kore', 'Kore', 'American · Female'], ['af_aoede', 'Aoede', 'American · Female'],
  ['am_michael', 'Michael', 'American · Male'], ['am_fenrir', 'Fenrir', 'American · Male'],
  ['am_puck', 'Puck', 'American · Male'], ['bf_emma', 'Emma', 'British · Female'],
  ['bf_isabella', 'Isabella', 'British · Female'], ['bm_george', 'George', 'British · Male'],
  ['bm_fable', 'Fable', 'British · Male'],
]

export const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA='

class Engine {
  worker = null; ready = null; device = null; jobs = new Map(); seq = 0; pref = null; lastError = null
  listeners = new Set()
  #emit(p) { this.listeners.forEach(f => f(p)) }
  // 'auto' picks the small CPU model on iPhone/iPad (the 310 MB GPU model can run Safari out of memory)
  resolve(pref) { return pref === 'auto' ? (isIOS ? 'wasm' : 'auto') : pref }
  reset() {
    try { this.worker?.terminate() } catch {}
    for (const j of this.jobs.values()) j.rej(new Error('reset'))
    this.jobs.clear(); this.worker = null; this.ready = null; this.device = null
  }
  load(pref) {
    const want = this.resolve(pref)
    if (this.ready && this.pref === want) return this.ready
    this.reset(); this.pref = want
    this.ready = new Promise((res, rej) => {
      let last = Date.now(), stage = 'download', done = false
      const fail = msg => {
        if (done) return
        done = true; clearInterval(dog); this.lastError = msg
        try { this.worker?.terminate() } catch {}
        this.worker = null; this.ready = null
        rej(new Error(msg))
      }
      const dog = setInterval(() => {
        const limit = stage === 'download' ? 90000 : 150000
        if (Date.now() - last > limit) fail(stage === 'download' ? 'the voice download stopped' : 'setting up the voice took too long (the phone may be low on memory)')
      }, 5000)
      try { this.worker = new Worker(new URL('tts-worker.js', document.baseURI), { type: 'module' }) }
      catch (e) { fail('this browser can’t run the voice (' + e.message + ')'); return }
      this.worker.onerror = e => fail('the voice engine crashed' + (e?.message ? ': ' + e.message : ''))
      this.worker.onmessageerror = () => fail('the voice engine sent bad data')
      this.worker.onmessage = ({ data }) => {
        last = Date.now()
        if (data.type === 'progress') this.#emit({ ...data, stage: 'download' })
        else if (data.type === 'stage') { stage = data.stage; this.#emit({ stage: data.stage }) }
        else if (data.type === 'ready') { done = true; clearInterval(dog); this.device = data.device; this.lastError = null; res(data.device) }
        else if (data.type === 'load-error') fail(data.message)
        else if (data.type === 'audio' || data.type === 'error') {
          const j = this.jobs.get(data.id); this.jobs.delete(data.id)
          if (!j) return
          if (data.type === 'error') j.rej(new Error(data.message))
          else j.res({ url: URL.createObjectURL(new Blob([data.wav], { type: 'audio/wav' })), duration: data.duration, ms: data.ms })
        }
      }
      this.worker.postMessage({ type: 'load', engine: want })
    })
    return this.ready
  }
  gen(text, voice) {
    const id = ++this.seq
    const p = new Promise((res, rej) => this.jobs.set(id, { res, rej }))
    if (!this.worker) { this.jobs.get(id).rej(new Error('voice not loaded')); this.jobs.delete(id); return p }
    this.worker.postMessage({ type: 'gen', id, text, voice })
    p.id = id
    return p
  }
  cancelExcept(ids) { this.worker?.postMessage({ type: 'cancel', keep: ids }) }
}
export const engine = new Engine()

const pickVoice = lang => {
  const vs = (globalThis.speechSynthesis?.getVoices() ?? []).filter(v => v.lang?.toLowerCase().startsWith(lang))
  return vs.find(v => /premium/i.test(v.name)) ?? vs.find(v => /enhanced|siri/i.test(v.name)) ?? vs.find(v => v.default) ?? vs[0] ?? null
}

export class ReadAloud extends EventTarget {
  state = 'idle'   // idle | loading | playing | paused
  list = null; i = 0; sec = -1; doc = null; token = 0
  cache = new Map(); audio = new Audio(); wake = null; sleepAt = null; sleepEndOfChapter = false
  constructor(env) {
    super()
    this.env = env   // { view, settings(), meta: {title, author, cover}, isPDF }
    this.audio.preload = 'auto'
    this.audio.setAttribute('playsinline', '')
    this.#mediaSession()
  }
  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })) }
  #set(state) { this.state = state; this.#emit('state', state); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = state === 'playing' ? 'playing' : state === 'paused' ? 'paused' : 'none' }

  #current() { return this.env.view.renderer.getContents()[0] }
  #loadSection() {
    const c = this.#current()
    if (!c?.doc) return false
    this.doc = c.doc; this.sec = c.index
    this.list = sentences(c.doc, { pdf: this.env.isPDF, lang: c.doc.documentElement.lang?.slice(0, 2) || 'en' })
    this.#clearCache()
    return true
  }
  #clearCache() {
    for (const p of this.cache.values()) p.then(c => URL.revokeObjectURL(c.url), () => {})
    this.cache.clear(); engine.cancelExcept([])
  }
  #clip(i) {
    if (!this.cache.has(i)) {
      const p = engine.gen(this.list[i].text, this.env.settings().voice)
      p.catch(() => {})
      this.cache.set(i, p)
    }
    return this.cache.get(i)
  }
  #prefetch() {
    // Generate ahead about three pages (~4500 characters), and keep generating as reading moves on.
    let chars = 0
    for (let k = this.i; k < this.list.length && k < this.i + 60 && chars < 4500; k++) { this.#clip(k); chars += this.list[k].text.length }
    for (const [k, p] of this.cache) if (k < this.i - 1) { p.then(c => URL.revokeObjectURL(c.url), () => {}); this.cache.delete(k) }
  }
  #unlock() {
    // iOS only lets audio start inside a tap, so prime both players now
    try { this.audio.src = SILENT; this.audio.play().catch(() => {}) } catch {}
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u) } catch {}
  }
  async start(fromRange) {
    const tok = ++this.token
    this.#unlock()
    this.#set('loading')
    const pref = this.env.settings().engine
    this.system = pref === 'system'
    if (!this.system) {
      try { await engine.load(pref) }
      catch (e) {
        if (tok !== this.token) return
        if (!('speechSynthesis' in globalThis)) { this.#set('idle'); this.#emit('error', e.message); return }
        this.system = true
        this.#emit('fallback', e.message)
      }
    }
    if (tok !== this.token) return
    if (!this.#loadSection()) { this.#set('idle'); return }
    this.i = 0
    const r = fromRange ?? this.env.view.lastLocation?.range
    if (r && r.startContainer?.ownerDocument === this.doc) {
      const k = this.list.findIndex(s => s.range.compareBoundaryPoints(Range.START_TO_END, r) > 0)
      if (k >= 0) this.i = k
    }
    this.#keepAwake(true)
    this.#run(tok)
  }
  async #run(tok) {
    while (tok === this.token) {
      if (!this.list || this.i >= this.list.length) {
        if (this.sleepEndOfChapter) { this.stop(); this.#emit('slept'); return }
        const before = this.sec
        const r = this.env.view.renderer
        this.#highlight(null)
        this.navigating = true
        try { r.nextSection ? await r.nextSection() : await this.env.view.next() } catch {}
        if (tok !== this.token) { this.navigating = false; return }
        const c = this.#current()
        if (!c || c.index === before) { this.navigating = false; this.stop(); this.#emit('finished'); return }
        this.#loadSection(); this.i = 0
        this.navigating = false
        continue
      }
      this.#set(this.state === 'paused' ? 'paused' : 'playing')
      let clip
      if (this.system) clip = { system: true }
      else {
        this.#prefetch()
        try { clip = await this.#clip(this.i) } catch (e) { if (!engine.worker) { this.system = true; this.#emit('fallback', e.message); continue } this.i++; continue }
      }
      if (tok !== this.token) return
      this.#highlight(this.list[this.i].range)
      this.#emit('sentence', { i: this.i, n: this.list.length, text: this.list[this.i].text })
      await this.#play(clip, tok)
      if (tok !== this.token) return
      if (this.halt) { const m = this.halt; this.halt = null; this.stop(); this.#emit('error', m); return }
      if (this.sleepAt && Date.now() >= this.sleepAt) { this.stop(); this.#emit('slept'); return }
      this.i++
    }
  }
  #play(clip, tok) {
    if (clip.system) return new Promise(res => {
      const u = new SpeechSynthesisUtterance(this.list[this.i].text)
      const lang = this.doc?.documentElement.lang?.slice(0, 2) || 'en'
      u.voice = pickVoice(lang); u.lang = u.voice?.lang ?? lang
      u.rate = Math.min(2, this.env.settings().rate)
      let fin = false
      const t0 = Date.now(), text = this.list[this.i].text
      const done = () => { if (!fin) { fin = true; res() } }
      const check = ev => {
        // a sentence that "finishes" instantly means the voice isn't really speaking
        const bad = ev?.type === 'error' && ev.error !== 'interrupted' && ev.error !== 'canceled' || (Date.now() - t0 < 120 && text.length > 20)
        this.sysFails = bad ? (this.sysFails ?? 0) + 1 : 0
        if (this.sysFails >= 3) { this.sysFails = 0; this.halt = (engine.lastError ? `Kokoro: ${engine.lastError}. ` : '') + 'The device voice isn’t working either' }
        done()
      }
      u.onend = check; u.onerror = check
      this.onToken = () => { try { speechSynthesis.cancel() } catch {} done() }
      if (this.state !== 'paused') speechSynthesis.speak(u); else this.pendingUtter = u
    })
    return new Promise(res => {
      const a = this.audio
      a.src = clip.url
      a.playbackRate = this.env.settings().rate
      const done = () => { a.onended = null; res() }
      a.onended = done
      this.onToken = () => done()
      if (this.state !== 'paused') a.play().catch(() => { this.#set('paused') })
    })
  }
  #highlight(range) {
    const doc = this.doc, win = doc?.defaultView
    if (!win?.CSS?.highlights) return
    if (!range) { win.CSS.highlights.delete('f-tts'); return }
    win.CSS.highlights.set('f-tts', new win.Highlight(range))
    if (this.env.settings().followAlong && !this.env.isPDF) {
      const vis = this.env.view.lastLocation?.range
      const inView = vis && vis.startContainer.ownerDocument === doc &&
        range.compareBoundaryPoints(Range.START_TO_START, vis) >= 0 &&
        range.compareBoundaryPoints(Range.END_TO_START, vis) < 0
      if (!inView) this.env.view.renderer.scrollToAnchor?.(range)
    }
  }
  pause() {
    if (this.state !== 'playing') return
    if (this.system) { try { speechSynthesis.pause() } catch {} } else this.audio.pause()
    this.#set('paused'); this.#keepAwake(false)
  }
  resume() {
    if (this.state !== 'paused') return
    this.#set('playing'); this.#keepAwake(true)
    if (this.system) {
      if (this.pendingUtter) { speechSynthesis.speak(this.pendingUtter); this.pendingUtter = null }
      else try { speechSynthesis.resume() } catch {}
    } else if (this.audio.src && !this.audio.ended) this.audio.play().catch(() => {})
  }
  toggle() { this.state === 'playing' ? this.pause() : this.state === 'paused' ? this.resume() : this.start() }
  skip(d) {
    if (!this.list) return
    const tok = ++this.token
    this.onToken?.(); this.pendingUtter = null
    this.audio.pause()
    this.i = Math.max(0, Math.min(this.list.length, this.i + d))
    const paused = this.state === 'paused'
    this.#set(paused ? 'paused' : 'playing')
    this.#run(tok)
  }
  restartHere() {
    if (this.state === 'idle' || this.state === 'loading') return
    const paused = this.state === 'paused'
    this.token++; this.onToken?.(); this.audio.pause()
    this.start().then(() => { if (paused) this.pause() })
  }
  setRate(r) { this.audio.playbackRate = r }
  stop() {
    this.token++; this.onToken?.(); this.audio.pause(); this.pendingUtter = null
    if (this.system) try { speechSynthesis.cancel() } catch {}
    this.#highlight(null); this.#clearCache(); this.list = null
    this.sleepAt = null; this.sleepEndOfChapter = false
    this.#keepAwake(false); this.#set('idle')
  }
  setSleep(min) {
    this.sleepEndOfChapter = min === 'chapter'
    this.sleepAt = typeof min === 'number' ? Date.now() + min * 60000 : null
    this.#emit('sleep', min)
  }
  async #keepAwake(on) {
    try {
      if (on && this.env.settings().keepAwake && 'wakeLock' in navigator) this.wake ??= await navigator.wakeLock.request('screen')
      else if (!on && this.wake) { await this.wake.release(); this.wake = null }
    } catch {}
  }
  #mediaSession() {
    if (!('mediaSession' in navigator)) return
    const m = this.env.meta
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: m.title, artist: m.author || '', album: 'Folio', artwork: m.cover ? [{ src: m.cover, sizes: '480x720', type: 'image/jpeg' }] : [] })
      navigator.mediaSession.setActionHandler('play', () => this.state === 'idle' ? this.start() : this.resume())
      navigator.mediaSession.setActionHandler('pause', () => this.pause())
      navigator.mediaSession.setActionHandler('nexttrack', () => this.skip(1))
      navigator.mediaSession.setActionHandler('previoustrack', () => this.skip(-1))
      navigator.mediaSession.setActionHandler('seekforward', () => this.skip(3))
      navigator.mediaSession.setActionHandler('seekbackward', () => this.skip(-3))
    } catch {}
  }
  destroy() { this.stop(); this.audio.src = ''; if ('mediaSession' in navigator) navigator.mediaSession.metadata = null }
}
