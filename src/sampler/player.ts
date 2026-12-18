import { audioEngine } from '@/audio/engine'

export type PadParams = { pitch: number; gain: number; reverse: boolean; loop: boolean }
export const DEFAULT_PAD: PadParams = { pitch: 0, gain: 1, reverse: false, loop: false }

export type Voice = { stop: (when?: number) => void; rate: number; startedAt: number; from: number; to: number; loop: boolean }

const reversedCache = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>()

function reversedSegment(ctx: BaseAudioContext, buf: AudioBuffer, start: number, end: number) {
  let m = reversedCache.get(buf)
  if (!m) reversedCache.set(buf, (m = new Map()))
  const key = `${start.toFixed(4)}-${end.toFixed(4)}`
  let seg = m.get(key)
  if (seg) return seg
  const a = Math.max(0, Math.round(start * buf.sampleRate))
  const z = Math.min(buf.length, Math.max(a + 1, Math.round(end * buf.sampleRate)))
  seg = ctx.createBuffer(buf.numberOfChannels, z - a, buf.sampleRate)
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c)
    const dst = seg.getChannelData(c)
    for (let i = 0; i < z - a; i++) dst[i] = src[z - 1 - i]
  }
  m.set(key, seg)
  return seg
}

/** Une voix de sampler : joue [start,end] (secondes) de `buf` avec hauteur, gain, sens et boucle. */
export function playSliceVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  buf: AudioBuffer,
  start: number,
  end: number,
  p: PadParams,
  when: number,
  maxDur?: number,
): Voice {
  const rate = Math.pow(2, p.pitch / 12)
  const src = ctx.createBufferSource()
  const len = Math.max(0.005, end - start)
  let offset = start
  let segDur = len
  if (p.reverse) {
    src.buffer = reversedSegment(ctx, buf, start, end)
    offset = 0
  } else src.buffer = buf
  src.playbackRate.value = rate
  if (p.loop) {
    src.loop = true
    src.loopStart = offset
    src.loopEnd = offset + segDur
  }
  const g = ctx.createGain()
  const peak = Math.max(0.0001, p.gain)
  const att = 0.003
  g.gain.setValueAtTime(0.0001, when)
  g.gain.exponentialRampToValueAtTime(peak, when + att)
  src.connect(g)
  g.connect(dest)
  const realDur = Math.min(segDur / rate, maxDur ?? Infinity)
  let stopped = false
  if (p.loop) {
    src.start(when, offset)
    if (maxDur) stopVoice(when + maxDur)
  } else {
    src.start(when, offset, segDur)
    const rel = 0.006
    g.gain.setValueAtTime(peak, Math.max(when + att, when + realDur - rel))
    g.gain.exponentialRampToValueAtTime(0.0001, when + realDur)
    src.stop(when + realDur + 0.02)
  }
  function stopVoice(t: number) {
    if (stopped) return
    stopped = true
    const rel = 0.012
    const now = Math.max(t, when + att)
    try {
      g.gain.cancelScheduledValues(now)
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value || peak), now)
      g.gain.exponentialRampToValueAtTime(0.0001, now + rel)
      src.stop(now + rel + 0.01)
    } catch { /* déjà arrêtée */ }
  }
  return {
    stop: (t) => stopVoice(t ?? ctx.currentTime),
    rate,
    startedAt: when,
    from: start,
    to: end,
    loop: p.loop,
  }
}

type SeqState = {
  buffer: AudioBuffer
  slices: { id: string; start: number; end: number }[]
  pads: Record<string, PadParams>
  steps: boolean[][]
  length: number
  swing: number
  bpm: number
}

/** Position de lecture (s) dans le sample pour une voix, ou null si finie. */
export function voicePosition(v: Voice, now: number) {
  const dt = Math.max(0, now - v.startedAt) * v.rate
  const len = v.to - v.from
  if (v.loop) return v.from + (dt % len)
  if (dt >= len) return null
  return v.from + dt
}

class SamplerPlayer {
  private region: Voice | null = null
  private pads = new Map<string, Voice>()
  private seqTimer: number | null = null
  private seqNext = 0
  private seqStep = 0
  stepCallback: ((step: number) => void) | null = null

  private async ready() {
    await audioEngine.init()
    await audioEngine.resume()
    const ctx = audioEngine.ctx!
    return { ctx, out: audioEngine.getOutputNode()! }
  }

  now() {
    return audioEngine.ctx ? audioEngine.ctx.currentTime : 0
  }

  async playRegion(buf: AudioBuffer, s: number, e: number, loop: boolean, pitch = 0) {
    const { ctx, out } = await this.ready()
    this.stopRegion()
    this.region = playSliceVoice(ctx, out, buf, s, e, { ...DEFAULT_PAD, loop, pitch, gain: 0.9 }, ctx.currentTime + 0.01)
    return this.region
  }

  stopRegion() {
    this.region?.stop()
    this.region = null
  }

  regionVoice() {
    return this.region
  }

  async trigger(id: string, buf: AudioBuffer, s: number, e: number, p: PadParams) {
    const { ctx, out } = await this.ready()
    this.pads.get(id)?.stop()
    const v = playSliceVoice(ctx, out, buf, s, e, p, ctx.currentTime + 0.005)
    this.pads.set(id, v)
    return v
  }

  release(id: string) {
    const v = this.pads.get(id)
    if (v?.loop) {
      v.stop()
      this.pads.delete(id)
    }
  }

  padVoice(id: string) {
    return this.pads.get(id) ?? null
  }

  stopAll() {
    this.stopRegion()
    for (const v of this.pads.values()) v.stop()
    this.pads.clear()
    this.stopSequence()
  }

  /* ── Séquenceur : 16 doubles-croches, programmé en avance sur l'horloge audio ── */

  async startSequence(getState: () => SeqState) {
    const { ctx, out } = await this.ready()
    this.stopSequence()
    this.seqStep = 0
    this.seqNext = ctx.currentTime + 0.06
    const tick = () => {
      const st = getState()
      const stepSec = 60 / st.bpm / 4
      while (this.seqNext < ctx.currentTime + 0.12) {
        const step = this.seqStep % st.length
        const swingOff = step % 2 === 1 ? stepSec * st.swing * 0.5 : 0
        const when = this.seqNext + swingOff
        st.slices.forEach((sl, row) => {
          if (st.steps[row]?.[step]) {
            const p = { ...(st.pads[sl.id] ?? DEFAULT_PAD), loop: false }
            playSliceVoice(ctx, out, st.buffer, sl.start, sl.end, p, when, stepSec * 16)
          }
        })
        const stepNow = step
        const delay = Math.max(0, (when - ctx.currentTime) * 1000)
        window.setTimeout(() => this.stepCallback?.(stepNow), delay)
        this.seqNext += stepSec
        this.seqStep++
      }
    }
    tick()
    this.seqTimer = window.setInterval(tick, 25)
  }

  stopSequence() {
    if (this.seqTimer != null) window.clearInterval(this.seqTimer)
    this.seqTimer = null
    this.stepCallback?.(-1)
  }

  isSequencing() {
    return this.seqTimer != null
  }
}

export const samplerPlayer = new SamplerPlayer()

/** Rend la séquence en audio (hors-ligne) sur `bars` mesures. */
export async function bounceSequence(st: SeqState, bars: number) {
  const beatsPerBar = 4
  const stepSec = 60 / st.bpm / 4
  const steps = Math.round((bars * beatsPerBar) * 4)
  const sr = st.buffer.sampleRate
  const tail = 1.5
  const total = Math.ceil((steps * stepSec + tail) * sr)
  const ctx = new OfflineAudioContext(2, total, sr)
  for (let n = 0; n < steps; n++) {
    const step = n % st.length
    const when = n * stepSec + (step % 2 === 1 ? stepSec * st.swing * 0.5 : 0)
    st.slices.forEach((sl, row) => {
      if (!st.steps[row]?.[step]) return
      const p = { ...(st.pads[sl.id] ?? DEFAULT_PAD), loop: false }
      playSliceVoice(ctx, ctx.destination, st.buffer, sl.start, sl.end, p, when)
    })
  }
  return ctx.startRendering()
}
