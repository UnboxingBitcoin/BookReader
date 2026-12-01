// Kokoro text-to-speech, running fully on-device in a Web Worker.
import { KokoroTTS, env } from './vendor/kokoro.web.js'

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX'
let tts = null, loading = null, device = null
const queue = []
let busy = false

const wav16 = (f32, rate) => {
  const buf = new ArrayBuffer(44 + f32.length * 2), v = new DataView(buf)
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  w(0, 'RIFF'); v.setUint32(4, 36 + f32.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  w(36, 'data'); v.setUint32(40, f32.length * 2, true)
  for (let i = 0, o = 44; i < f32.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, f32[i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return buf
}

let readyFlag = false
const fail = m => { if (!readyFlag) postMessage({ type: 'load-error', message: m }) }
self.addEventListener('error', e => fail(String(e?.message ?? e)))
self.addEventListener('unhandledrejection', e => fail(String(e?.reason?.message ?? e?.reason ?? 'unknown error')))

async function load(pref) {
  let dev = pref === 'wasm' ? 'wasm' : null
  if (!dev) {
    try { dev = (self.navigator.gpu && await self.navigator.gpu.requestAdapter()) ? 'webgpu' : 'wasm' } catch { dev = 'wasm' }
  }
  const files = {}
  const progress_callback = p => {
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total]
      const v = Object.values(files)
      postMessage({ type: 'progress', loaded: v.reduce((a, x) => a + x[0], 0), total: v.reduce((a, x) => a + x[1], 0) })
    } else if (p.status === 'done' || p.status === 'ready') postMessage({ type: 'stage', stage: 'setup' })
  }
  postMessage({ type: 'stage', stage: 'download', device: dev })
  try {
    tts = await KokoroTTS.from_pretrained(MODEL, { dtype: dev === 'webgpu' ? 'fp32' : 'q8', device: dev, progress_callback })
  } catch (e) {
    if (dev !== 'webgpu') throw e
    dev = 'wasm'
    tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm', progress_callback })
  }
  device = dev
  postMessage({ type: 'stage', stage: 'warmup' })
  // warm up so the first real sentence is quick
  try { await tts.generate('Ready.', { voice: 'af_heart' }) } catch {}
  return dev
}

async function pump() {
  if (busy) return
  busy = true
  while (queue.length) {
    const job = queue.shift()
    if (job.cancelled) continue
    try {
      const t0 = performance.now()
      const out = await tts.generate(job.text, { voice: job.voice, speed: 1 })
      const buf = wav16(out.audio, out.sampling_rate)
      postMessage({ type: 'audio', id: job.id, wav: buf, duration: out.audio.length / out.sampling_rate, ms: performance.now() - t0 }, [buf])
    } catch (e) {
      postMessage({ type: 'error', id: job.id, message: String(e?.message ?? e) })
    }
  }
  busy = false
}

onmessage = async ({ data }) => {
  if (data.type === 'load') {
    try {
      loading ??= load(data.engine)
      const dev = await loading
      readyFlag = true
      postMessage({ type: 'ready', device: dev })
    } catch (e) {
      loading = null
      postMessage({ type: 'load-error', message: String(e?.message ?? e) })
    }
  } else if (data.type === 'gen') {
    queue.push(data); pump()
  } else if (data.type === 'cancel') {
    for (const j of queue) if (!data.keep?.includes(j.id)) j.cancelled = true
  }
}
