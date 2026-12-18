/**
 * Kits de batterie : 808 (hip-hop / trap) et électro (909) synthétisés à la volée, hip-hop « boom bap » et lo-fi
 * (les échantillons acoustiques, salis et ralentis). Les notes suivent la table GM : 36 grosse caisse, 37 rim,
 * 38/40 caisse claire, 39 clap, 42 charley fermé, 46 charley ouvert, 48/52/57 toms.
 */
import { registerInstrument, makeSampleVoice, type VoiceHandle } from '../registry'
import { getDrumBuffer, preloadPackForInstrument } from '../sampleBank'

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>()
export function noiseBuffer(ctx: BaseAudioContext) {
  let b = noiseCache.get(ctx)
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const d = b.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
    noiseCache.set(ctx, b)
  }
  return b
}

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

function burst(
  ctx: AudioContext,
  dest: AudioNode,
  when: number,
  dur: number,
  peak: number,
  filters: { type: BiquadFilterType; freq: number; q?: number; to?: number }[],
) {
  const src = ctx.createBufferSource()
  src.buffer = noiseBuffer(ctx)
  src.loop = true
  let node: AudioNode = src
  for (const f of filters) {
    const bq = ctx.createBiquadFilter()
    bq.type = f.type
    bq.frequency.setValueAtTime(f.freq, when)
    if (f.to) bq.frequency.exponentialRampToValueAtTime(f.to, when + dur)
    bq.Q.value = f.q ?? 0.7
    node.connect(bq)
    node = bq
  }
  const g = ctx.createGain()
  g.gain.setValueAtTime(Math.max(0.0001, peak), when)
  g.gain.exponentialRampToValueAtTime(0.0001, when + dur)
  node.connect(g)
  g.connect(dest)
  src.start(when, Math.random() * 1.5)
  src.stop(when + dur + 0.03)
  return src
}

function tone(
  ctx: AudioContext,
  dest: AudioNode,
  when: number,
  type: OscillatorType,
  f0: number,
  f1: number,
  sweep: number,
  dur: number,
  peak: number,
  drive = 0,
) {
  const o = ctx.createOscillator()
  o.type = type
  o.frequency.setValueAtTime(f0, when)
  o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), when + sweep)
  const g = ctx.createGain()
  g.gain.setValueAtTime(0.0001, when)
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), when + 0.002)
  g.gain.exponentialRampToValueAtTime(0.0001, when + dur)
  let node: AudioNode = o
  if (drive > 0) {
    const sh = ctx.createWaveShaper()
    const c = new Float32Array(512)
    for (let i = 0; i < 512; i++) c[i] = Math.tanh(((i / 511) * 2 - 1) * (1 + drive * 4))
    sh.curve = c
    o.connect(sh)
    node = sh
  }
  node.connect(g)
  g.connect(dest)
  o.start(when)
  o.stop(when + dur + 0.03)
  return o
}

type Kit = {
  kick: (c: AudioContext, d: AudioNode, w: number, v: number) => Stoppable[]
  snare: (c: AudioContext, d: AudioNode, w: number, v: number) => Stoppable[]
  clap: (c: AudioContext, d: AudioNode, w: number, v: number) => Stoppable[]
  hat: (c: AudioContext, d: AudioNode, w: number, v: number, open: boolean) => Stoppable[]
  tom: (c: AudioContext, d: AudioNode, w: number, v: number, f: number) => Stoppable[]
  rim: (c: AudioContext, d: AudioNode, w: number, v: number) => Stoppable[]
}

const clapBurst = (c: AudioContext, d: AudioNode, w: number, p: number, tail: number) => [
  burst(c, d, w, 0.012, p, [{ type: 'bandpass', freq: 1250, q: 1.4 }]),
  burst(c, d, w + 0.011, 0.012, p, [{ type: 'bandpass', freq: 1250, q: 1.4 }]),
  burst(c, d, w + 0.023, 0.012, p, [{ type: 'bandpass', freq: 1250, q: 1.4 }]),
  burst(c, d, w + 0.034, tail, p * 0.8, [{ type: 'bandpass', freq: 1150, q: 1.1 }]),
]

const KIT_808: Kit = {
  kick: (c, d, w, v) => [
    tone(c, d, w, 'sine', 170, 46, 0.075, 1.0, v * 0.95, 0.35),
    burst(c, d, w, 0.012, v * 0.12, [{ type: 'lowpass', freq: 1800 }]),
  ],
  snare: (c, d, w, v) => [
    burst(c, d, w, 0.2, v * 0.55, [{ type: 'highpass', freq: 1700 }]),
    tone(c, d, w, 'triangle', 205, 160, 0.06, 0.13, v * 0.5),
  ],
  clap: (c, d, w, v) => clapBurst(c, d, w, v * 0.6, 0.16),
  hat: (c, d, w, v, open) => [
    burst(c, d, w, open ? 0.32 : 0.05, v * 0.3, [
      { type: 'highpass', freq: 7200 },
      { type: 'peaking', freq: 10500, q: 2 },
    ]),
  ],
  tom: (c, d, w, v, f) => [tone(c, d, w, 'sine', f * 1.6, f, 0.09, 0.55, v * 0.8)],
  rim: (c, d, w, v) => [tone(c, d, w, 'square', 1700, 900, 0.01, 0.03, v * 0.2), burst(c, d, w, 0.025, v * 0.2, [{ type: 'highpass', freq: 2500 }])],
}

const KIT_ELECTRO: Kit = {
  kick: (c, d, w, v) => [
    tone(c, d, w, 'sine', 200, 50, 0.05, 0.4, v * 0.95, 0.5),
    tone(c, d, w, 'triangle', 1400, 160, 0.008, 0.02, v * 0.35),
  ],
  snare: (c, d, w, v) => [
    burst(c, d, w, 0.17, v * 0.6, [{ type: 'bandpass', freq: 3200, q: 0.6 }]),
    tone(c, d, w, 'triangle', 240, 175, 0.04, 0.1, v * 0.55),
  ],
  clap: (c, d, w, v) => clapBurst(c, d, w, v * 0.65, 0.2),
  hat: (c, d, w, v, open) => [
    burst(c, d, w, open ? 0.28 : 0.04, v * 0.28, [
      { type: 'highpass', freq: 8000 },
      { type: 'bandpass', freq: 11000, q: 0.6 },
    ]),
  ],
  tom: (c, d, w, v, f) => [tone(c, d, w, 'sine', f * 1.4, f, 0.06, 0.32, v * 0.75, 0.2)],
  rim: (c, d, w, v) => [tone(c, d, w, 'square', 1800, 1100, 0.008, 0.025, v * 0.18)],
}

function hitOf(pitch: number): 'kick' | 'rim' | 'clap' | 'snare' | 'hat' | 'ohat' | 'tom1' | 'tom2' | 'tom3' {
  if (pitch <= 36) return 'kick'
  if (pitch === 37) return 'rim'
  if (pitch === 39) return 'clap'
  if (pitch <= 40) return 'snare'
  if (pitch <= 44) return 'hat'
  if (pitch <= 46) return 'ohat'
  if (pitch <= 50) return 'tom1'
  if (pitch <= 55) return 'tom2'
  return 'tom3'
}

const TOM_HZ = { tom1: 170, tom2: 125, tom3: 88 }

function synthKit(kit: Kit) {
  return (ctx: AudioContext, dest: AudioNode, pitch: number, vel: number, when: number, _dur?: number): VoiceHandle => {
    const v = Math.max(0.05, vel / 127)
    const h = hitOf(pitch)
    let parts: Stoppable[]
    if (h === 'kick') parts = kit.kick(ctx, dest, when, v)
    else if (h === 'snare') parts = kit.snare(ctx, dest, when, v)
    else if (h === 'clap') parts = kit.clap(ctx, dest, when, v)
    else if (h === 'rim') parts = kit.rim(ctx, dest, when, v)
    else if (h === 'hat') parts = kit.hat(ctx, dest, when, v, false)
    else if (h === 'ohat') parts = kit.hat(ctx, dest, when, v, true)
    else parts = kit.tom(ctx, dest, when, v, TOM_HZ[h])
    return handle(...parts)
  }
}

type Tweak = { shift: number; gain: number; filter?: number; drive?: number }

/** Les échantillons acoustiques, retravaillés : plus bas, plus sales, plus mats. */
function sampledKit(tweaks: Partial<Record<'kick' | 'snare' | 'hihat' | 'tom', Tweak>>, fallback: Kit) {
  const synth = synthKit(fallback)
  return (ctx: AudioContext, dest: AudioNode, pitch: number, vel: number, when: number, dur: number): VoiceHandle => {
    void preloadPackForInstrument('drums')
    const h = hitOf(pitch)
    const name = h === 'kick' ? 'kick' : h === 'snare' || h === 'clap' || h === 'rim' ? 'snare' : h === 'hat' || h === 'ohat' ? 'hihat' : h
    const buf = getDrumBuffer(name)
    if (!buf || h === 'clap' || h === 'rim') return synth(ctx, dest, pitch, vel, when, dur)
    const t = tweaks[name === 'kick' ? 'kick' : name === 'snare' ? 'snare' : name === 'hihat' ? 'hihat' : 'tom'] ?? { shift: 0, gain: 0.8 }
    return makeSampleVoice(ctx, dest, buf, 60 + t.shift, 60, vel, when, 0.5, {
      gain: t.gain,
      attack: 0.001,
      release: h === 'ohat' ? 0.25 : 0.1,
      filterFreq: t.filter,
      drive: t.drive,
    })
  }
}

registerInstrument({
  id: 'drums-808',
  name: 'Batterie 808 (trap)',
  category: 'drums',
  createVoice: synthKit(KIT_808),
})

registerInstrument({
  id: 'drums-electro',
  name: 'Batterie électro (909)',
  category: 'drums',
  createVoice: synthKit(KIT_ELECTRO),
})

registerInstrument({
  id: 'drums-hiphop',
  name: 'Batterie hip-hop (boom bap)',
  category: 'drums',
  createVoice: sampledKit(
    {
      kick: { shift: -3, gain: 1.15, filter: 5200, drive: 0.5 },
      snare: { shift: -2, gain: 0.95, filter: 9000, drive: 0.35 },
      hihat: { shift: 0, gain: 0.5, filter: 12000 },
      tom: { shift: -2, gain: 0.85, drive: 0.2 },
    },
    KIT_808,
  ),
})

registerInstrument({
  id: 'drums-lofi',
  name: 'Batterie lo-fi (poussiéreuse)',
  category: 'drums',
  createVoice: sampledKit(
    {
      kick: { shift: -4, gain: 1.05, filter: 2600, drive: 0.55 },
      snare: { shift: -3, gain: 0.8, filter: 3800, drive: 0.45 },
      hihat: { shift: -2, gain: 0.4, filter: 5200, drive: 0.3 },
      tom: { shift: -3, gain: 0.75, filter: 3200, drive: 0.3 },
    },
    KIT_ELECTRO,
  ),
})
