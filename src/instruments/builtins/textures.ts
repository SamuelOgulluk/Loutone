/**
 * Textures et effets de transition : disque vinyle, pluie, souffle de bande, vent, nappe sombre (drone) ;
 * montées, descentes, swell inversé et impact. Jouées par des notes comme n'importe quel instrument.
 */
import { makeSynthVoice, registerInstrument, type VoiceHandle } from '../registry'
import { noiseBuffer } from './kits'

type Stoppable = { stop: (t?: number) => void }
const handle = (...parts: Stoppable[]): VoiceHandle => ({
  stop: (t) => {
    for (const p of parts) {
      try {
        p.stop(t ?? 0)
      } catch {
        /* */
      }
    }
  },
})

const crackleCache = new WeakMap<BaseAudioContext, AudioBuffer>()
function crackleBuffer(ctx: BaseAudioContext) {
  let b = crackleCache.get(ctx)
  if (!b) {
    const rate = ctx.sampleRate
    b = ctx.createBuffer(2, rate * 4, rate)
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c)
      let pop = 0
      let sign = 1
      for (let i = 0; i < d.length; i++) {
        if (Math.random() < 28 / rate) {
          pop = Math.pow(Math.random(), 2.2) * (Math.random() < 0.08 ? 1 : 0.45)
          sign = Math.random() < 0.5 ? -1 : 1
        }
        d[i] = sign * pop * (Math.random() * 0.6 + 0.4) + (Math.random() * 2 - 1) * 0.012
        pop *= 0.9
      }
    }
    crackleCache.set(ctx, b)
  }
  return b
}

/** Source en boucle avec fondu d'entrée/sortie, filtrée. */
function bed(
  ctx: AudioContext,
  dest: AudioNode,
  buffer: AudioBuffer,
  when: number,
  dur: number,
  peak: number,
  fade: number,
  filters: { type: BiquadFilterType; freq: number; q?: number }[],
  lfo?: { rate: number; depth: number },
): VoiceHandle {
  const src = ctx.createBufferSource()
  src.buffer = buffer
  src.loop = true
  let node: AudioNode = src
  const lfoNodes: Stoppable[] = []
  filters.forEach((f, i) => {
    const bq = ctx.createBiquadFilter()
    bq.type = f.type
    bq.frequency.value = f.freq
    bq.Q.value = f.q ?? 0.7
    if (lfo && i === 0) {
      const o = ctx.createOscillator()
      o.frequency.value = lfo.rate
      const g = ctx.createGain()
      g.gain.value = lfo.depth
      o.connect(g)
      g.connect(bq.frequency)
      o.start(when)
      o.stop(when + dur + fade + 0.1)
      lfoNodes.push(o)
    }
    node.connect(bq)
    node = bq
  })
  const g = ctx.createGain()
  const end = when + dur
  g.gain.setValueAtTime(0.0001, when)
  g.gain.linearRampToValueAtTime(peak, when + Math.min(fade, dur * 0.5))
  g.gain.setValueAtTime(peak, Math.max(when + fade, end))
  g.gain.linearRampToValueAtTime(0.0001, end + fade)
  node.connect(g)
  g.connect(dest)
  src.start(when, Math.random() * (buffer.duration - 0.1))
  src.stop(end + fade + 0.05)
  return handle(src, ...lfoNodes)
}

const level = (v: number) => Math.max(0.05, v / 127)

registerInstrument({
  id: 'tex-vinyl',
  name: 'Vinyle (craquements)',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when, dur) =>
    bed(ctx, dest, crackleBuffer(ctx), when, dur, level(vel) * 0.9, 0.4, [
      { type: 'highpass', freq: 600 },
      { type: 'lowpass', freq: 9000 },
    ]),
})

registerInstrument({
  id: 'tex-rain',
  name: 'Pluie',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when, dur) =>
    bed(ctx, dest, noiseBuffer(ctx), when, dur, level(vel) * 0.16, 1.2, [
      { type: 'highpass', freq: 1400 },
      { type: 'lowpass', freq: 7500 },
      { type: 'peaking', freq: 3800, q: 0.6 },
    ]),
})

registerInstrument({
  id: 'tex-hiss',
  name: 'Souffle de bande',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when, dur) =>
    bed(ctx, dest, noiseBuffer(ctx), when, dur, level(vel) * 0.05, 0.8, [
      { type: 'highpass', freq: 400 },
      { type: 'lowpass', freq: 6000 },
    ]),
})

registerInstrument({
  id: 'tex-wind',
  name: 'Vent',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when, dur) =>
    bed(ctx, dest, noiseBuffer(ctx), when, dur, level(vel) * 0.5, 1.6, [{ type: 'bandpass', freq: 520, q: 1.6 }], { rate: 0.13, depth: 280 }),
})

registerInstrument({
  id: 'tex-drone',
  name: 'Drone sombre',
  category: 'fx',
  createVoice: (ctx, dest, pitch, vel, when, dur) => {
    const a = makeSynthVoice(ctx, dest, pitch, vel, when, dur, { type: 'sawtooth', detune: -9, filterFreq: 620, a: 1.4, d: 1, s: 0.9, r: 2.2, gain: 0.4 })
    const b = makeSynthVoice(ctx, dest, pitch, vel, when, dur, { type: 'sawtooth', detune: 8, filterFreq: 700, a: 1.6, d: 1, s: 0.9, r: 2.2, gain: 0.35 })
    const c = makeSynthVoice(ctx, dest, pitch - 12, vel, when, dur, { type: 'sine', filterFreq: 400, a: 1.2, d: 1, s: 1, r: 2.2, gain: 0.5 })
    return handle(a, b, c)
  },
})

function sweepNoise(
  ctx: AudioContext,
  dest: AudioNode,
  when: number,
  dur: number,
  f0: number,
  f1: number,
  peak: number,
  shape: 'up' | 'down',
) {
  const src = ctx.createBufferSource()
  src.buffer = noiseBuffer(ctx)
  src.loop = true
  const bp = ctx.createBiquadFilter()
  bp.type = 'bandpass'
  bp.Q.value = 1.6
  bp.frequency.setValueAtTime(f0, when)
  bp.frequency.exponentialRampToValueAtTime(f1, when + dur)
  const hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 220
  const g = ctx.createGain()
  if (shape === 'up') {
    g.gain.setValueAtTime(0.0001, when)
    g.gain.exponentialRampToValueAtTime(peak, when + dur * 0.98)
    g.gain.linearRampToValueAtTime(0.0001, when + dur + 0.03)
  } else {
    g.gain.setValueAtTime(peak, when)
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur)
  }
  src.connect(bp)
  bp.connect(hp)
  hp.connect(g)
  g.connect(dest)
  src.start(when, Math.random())
  src.stop(when + dur + 0.08)
  return src
}

registerInstrument({
  id: 'fx-riser',
  name: 'Montée (riser)',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when, dur) => {
    const d = Math.max(0.3, dur)
    const n = sweepNoise(ctx, dest, when, d, 350, 9500, level(vel) * 0.55, 'up')
    const o = ctx.createOscillator()
    o.type = 'sawtooth'
    o.frequency.setValueAtTime(140, when)
    o.frequency.exponentialRampToValueAtTime(1100, when + d)
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(500, when)
    lp.frequency.exponentialRampToValueAtTime(6000, when + d)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, when)
    g.gain.exponentialRampToValueAtTime(level(vel) * 0.1, when + d * 0.98)
    g.gain.linearRampToValueAtTime(0.0001, when + d + 0.03)
    o.connect(lp)
    lp.connect(g)
    g.connect(dest)
    o.start(when)
    o.stop(when + d + 0.08)
    return handle(n, o)
  },
})

registerInstrument({
  id: 'fx-swell',
  name: 'Swell inversé',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when, dur) => {
    const d = Math.max(0.3, dur)
    return handle(sweepNoise(ctx, dest, when, d, 2800, 12000, level(vel) * 0.5, 'up'))
  },
})

registerInstrument({
  id: 'fx-down',
  name: 'Descente (downlifter)',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when, dur) => handle(sweepNoise(ctx, dest, when, Math.max(0.3, dur), 9000, 300, level(vel) * 0.5, 'down')),
})

registerInstrument({
  id: 'fx-impact',
  name: 'Impact',
  category: 'fx',
  createVoice: (ctx, dest, _p, vel, when) => {
    const v = level(vel)
    const o = ctx.createOscillator()
    o.type = 'sine'
    o.frequency.setValueAtTime(70, when)
    o.frequency.exponentialRampToValueAtTime(30, when + 0.9)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, when)
    g.gain.exponentialRampToValueAtTime(v * 0.9, when + 0.004)
    g.gain.exponentialRampToValueAtTime(0.0001, when + 2.4)
    o.connect(g)
    g.connect(dest)
    o.start(when)
    o.stop(when + 2.5)
    const n = ctx.createBufferSource()
    n.buffer = noiseBuffer(ctx)
    n.loop = true
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(5200, when)
    lp.frequency.exponentialRampToValueAtTime(260, when + 1.6)
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(v * 0.55, when)
    ng.gain.exponentialRampToValueAtTime(0.0001, when + 1.8)
    n.connect(lp)
    lp.connect(ng)
    ng.connect(dest)
    n.start(when, Math.random())
    n.stop(when + 1.9)
    return handle(o, n)
  },
})
