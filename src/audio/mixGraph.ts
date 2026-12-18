/**
 * Table de mixage commune au moteur temps réel et à l'export : chaîne master (EQ, saturation douce,
 * compresseur « colle », largeur, limiteur), départs partagés (réverb, écho), sidechain et « jeu humain ».
 */
import type { AutomationPoint, MasterSettings, ProjectMix, SendSettings, Track, TrackFeel } from '@/types/project'
import { clipLoopLength, mixOf } from '@/types/project'
import { interpolateAutomation, scheduleAudioParamCurve } from './automation'

const db = (x: number) => Math.pow(10, x / 20)

/** Filtre de sortie : v 0–1 → 80 Hz … 20 kHz (1 = ouvert). */
export const masterCutoffHz = (v: number) => 80 * Math.pow(250, Math.max(0, Math.min(1, v)))

function impulse(ctx: BaseAudioContext, size: number) {
  const seconds = 0.5 + Math.max(0, Math.min(1, size)) * 3.2
  const rate = ctx.sampleRate
  const len = Math.floor(seconds * rate)
  const buf = ctx.createBuffer(2, len, rate)
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c)
    let lp = 0
    for (let i = 0; i < len; i++) {
      const t = i / len
      // la queue s'assombrit en s'éteignant, comme dans une vraie salle
      const k = 0.55 - 0.45 * Math.min(1, t * 1.4)
      lp += k * ((Math.random() * 2 - 1) - lp)
      const env = Math.pow(1 - t, 2.6) * Math.min(1, i / (rate * 0.012))
      d[i] = lp * env * 1.6
    }
  }
  return buf
}

function softClipCurve(ceiling: number) {
  const n = 4096
  const curve = new Float32Array(n)
  const c = Math.max(0.05, Math.min(1, ceiling))
  const k = c * 0.82
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    const a = Math.abs(x)
    const y = a <= k ? a : k + (c - k) * Math.tanh((a - k) / (c - k))
    curve[i] = Math.sign(x) * y
  }
  return curve
}

function driveCurve() {
  const n = 2048
  const curve = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    curve[i] = Math.tanh(x * 1.8) / Math.tanh(1.8)
  }
  return curve
}

export class MixBus {
  readonly input: GainNode
  readonly reverbIn: GainNode
  readonly echoIn: GainNode
  /** Sortie finale (après limiteur, filtre et volume) : à relier à la destination / aux compteurs. */
  readonly out: GainNode
  readonly autoGain: GainNode
  readonly cutoff: BiquadFilterNode

  private ctx: BaseAudioContext
  private low: BiquadFilterNode
  private mid: BiquadFilterNode
  private high: BiquadFilterNode
  private dry: GainNode
  private wet: GainNode
  private wetPre: GainNode
  private comp: DynamicsCompressorNode
  private sideL: GainNode
  private sideR: GainNode
  private limiter: DynamicsCompressorNode
  private clip: WaveShaperNode
  private conv: ConvolverNode
  private reverbSize = -1
  private delayL: DelayNode
  private delayR: DelayNode
  private feedback: GainNode[] = []
  private nodes: AudioNode[] = []

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx
    const g = (v = 1) => {
      const n = ctx.createGain()
      n.gain.value = v
      this.nodes.push(n)
      return n
    }
    this.input = g()
    this.low = ctx.createBiquadFilter()
    this.low.type = 'lowshelf'
    this.low.frequency.value = 110
    this.mid = ctx.createBiquadFilter()
    this.mid.type = 'peaking'
    this.mid.frequency.value = 1400
    this.mid.Q.value = 0.7
    this.high = ctx.createBiquadFilter()
    this.high.type = 'highshelf'
    this.high.frequency.value = 7500

    // saturation douce en parallèle
    this.dry = g()
    this.wetPre = g(2)
    this.wet = g(0)
    const shaper = ctx.createWaveShaper()
    shaper.curve = driveCurve()
    shaper.oversample = '2x'
    const sum = g()

    this.comp = ctx.createDynamicsCompressor()
    this.comp.knee.value = 12
    this.comp.attack.value = 0.03
    this.comp.release.value = 0.25

    // largeur stéréo (mid/side)
    const split = ctx.createChannelSplitter(2)
    const merge = ctx.createChannelMerger(2)
    const mid = g()
    const side = g()
    this.sideL = g(1)
    this.sideR = g(-1)
    const hL = g(0.5)
    const hR = g(0.5)
    const sL = g(0.5)
    const sR = g(-0.5)

    this.limiter = ctx.createDynamicsCompressor()
    this.limiter.knee.value = 0
    this.limiter.ratio.value = 20
    this.limiter.attack.value = 0.002
    this.limiter.release.value = 0.12
    this.clip = ctx.createWaveShaper()
    this.clip.oversample = '4x'
    this.cutoff = ctx.createBiquadFilter()
    this.cutoff.type = 'lowpass'
    this.cutoff.frequency.value = 22000
    this.cutoff.Q.value = 0.5
    this.autoGain = g()
    this.out = g(0.85)

    this.input.connect(this.low)
    this.low.connect(this.mid)
    this.mid.connect(this.high)
    this.high.connect(this.dry)
    this.high.connect(this.wetPre)
    this.wetPre.connect(shaper)
    shaper.connect(this.wet)
    this.dry.connect(sum)
    this.wet.connect(sum)
    sum.connect(this.comp)
    this.comp.connect(split)
    split.connect(hL, 0)
    split.connect(hR, 1)
    split.connect(sL, 0)
    split.connect(sR, 1)
    hL.connect(mid)
    hR.connect(mid)
    sL.connect(side)
    sR.connect(side)
    side.connect(this.sideL)
    side.connect(this.sideR)
    mid.connect(merge, 0, 0)
    mid.connect(merge, 0, 1)
    this.sideL.connect(merge, 0, 0)
    this.sideR.connect(merge, 0, 1)
    merge.connect(this.limiter)
    this.limiter.connect(this.clip)
    this.clip.connect(this.cutoff)
    this.cutoff.connect(this.autoGain)
    this.autoGain.connect(this.out)

    // ── départ réverb ──
    this.reverbIn = g()
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 220
    this.conv = ctx.createConvolver()
    const revReturn = g(0.9)
    this.reverbIn.connect(hp)
    hp.connect(this.conv)
    this.conv.connect(revReturn)
    revReturn.connect(this.input)

    // ── départ écho (ping-pong) ──
    this.echoIn = g()
    this.delayL = ctx.createDelay(2)
    this.delayR = ctx.createDelay(2)
    const tone = ctx.createBiquadFilter()
    tone.type = 'lowpass'
    tone.frequency.value = 3600
    const fbL = g(0.35)
    const fbR = g(0.35)
    this.feedback = [fbL, fbR]
    const pL = ctx.createStereoPanner()
    pL.pan.value = -0.6
    const pR = ctx.createStereoPanner()
    pR.pan.value = 0.6
    const echoReturn = g(0.8)
    this.echoIn.connect(tone)
    tone.connect(this.delayL)
    this.delayL.connect(fbL)
    fbL.connect(this.delayR)
    this.delayR.connect(fbR)
    fbR.connect(this.delayL)
    this.delayL.connect(pL)
    this.delayR.connect(pR)
    pL.connect(echoReturn)
    pR.connect(echoReturn)
    echoReturn.connect(this.input)
    this.nodes.push(pL, pR, tone, hp)
  }

  update(mix: ProjectMix, bpm: number) {
    const m: MasterSettings = mix.master
    const s: SendSettings = mix.sends
    const t = this.ctx.currentTime
    const on = m.enabled
    this.low.gain.setTargetAtTime(on ? m.low : 0, t, 0.02)
    this.mid.gain.setTargetAtTime(on ? m.mid : 0, t, 0.02)
    this.high.gain.setTargetAtTime(on ? m.high : 0, t, 0.02)
    const drive = on ? Math.max(0, Math.min(1, m.drive)) : 0
    this.wetPre.gain.setTargetAtTime(1 + drive * 2.2, t, 0.02)
    this.wet.gain.setTargetAtTime(drive * 0.55, t, 0.02)
    this.dry.gain.setTargetAtTime(1 - drive * 0.45, t, 0.02)
    const comp = on && m.comp
    this.comp.threshold.setTargetAtTime(comp ? m.compThreshold : 0, t, 0.02)
    this.comp.ratio.setTargetAtTime(comp ? Math.max(1, m.compRatio) : 1, t, 0.02)
    const w = on ? Math.max(0, Math.min(2, m.width)) : 1
    this.sideL.gain.setTargetAtTime(w, t, 0.02)
    this.sideR.gain.setTargetAtTime(-w, t, 0.02)
    const ceilLin = db(Math.min(0, m.ceiling))
    this.limiter.threshold.setTargetAtTime(Math.max(-30, m.ceiling - 3), t, 0.02)
    this.clip.curve = softClipCurve(ceilLin)
    this.out.gain.setTargetAtTime(Math.max(0, m.volume), t, 0.02)

    if (Math.abs(s.reverbSize - this.reverbSize) > 0.01) {
      this.reverbSize = s.reverbSize
      this.conv.buffer = impulse(this.ctx, s.reverbSize)
    }
    const sec = Math.max(0.03, Math.min(1.9, (s.echoBeats * 60) / Math.max(20, bpm)))
    this.delayL.delayTime.setTargetAtTime(sec, t, 0.02)
    this.delayR.delayTime.setTargetAtTime(sec, t, 0.02)
    for (const f of this.feedback) f.gain.setTargetAtTime(Math.max(0, Math.min(0.9, s.echoFeedback)), t, 0.02)
  }

  /** Volume et filtre de sortie automatisés (points en temps, valeurs 0–1). */
  applyAutomation(auto: ProjectMix['auto'], beatNow: number, audioNow: number, bpm: number, playing: boolean) {
    const run = (param: AudioParam, points: AutomationPoint[] | undefined, map: (v: number) => number, rest: number) => {
      try {
        param.cancelScheduledValues(audioNow)
      } catch {
        /* */
      }
      if (!points?.length) {
        param.setValueAtTime(rest, audioNow)
        return
      }
      if (playing) scheduleAudioParamCurve(param, points, map, beatNow, audioNow, bpm, 1)
      else param.setValueAtTime(map(interpolateAutomation(points, beatNow, 1)), audioNow)
    }
    run(this.autoGain.gain, auto?.volume, (v) => Math.max(0, v), 1)
    run(this.cutoff.frequency, auto?.cutoff, masterCutoffHz, 22000)
  }

  dispose() {
    for (const n of this.nodes) {
      try {
        n.disconnect()
      } catch {
        /* */
      }
    }
    try {
      this.out.disconnect()
    } catch {
      /* */
    }
  }
}

/** Relie une piste au master et aux départs ; renvoie les gains à régler. */
export function wireTrackSends(ctx: BaseAudioContext, from: AudioNode, bus: MixBus) {
  const rev = ctx.createGain()
  const echo = ctx.createGain()
  rev.gain.value = 0
  echo.gain.value = 0
  from.connect(rev)
  from.connect(echo)
  rev.connect(bus.reverbIn)
  echo.connect(bus.echoIn)
  return { rev, echo }
}

export function mixFor(project: { mix?: ProjectMix }) {
  return mixOf(project)
}

// ───────────────────────── Sidechain ─────────────────────────

/** Instants (en temps) où la piste source « frappe » : grosse caisse pour une batterie, toute attaque sinon. */
export function duckTriggerBeats(source: Track, from: number, to: number): number[] {
  const drums = (source.instrumentId ?? '').startsWith('drums')
  const out: number[] = []
  for (const clip of source.midiClips) {
    const loop = clipLoopLength(clip)
    const end = clip.start + clip.duration
    if (end < from || clip.start > to) continue
    for (const n of clip.notes) {
      if (drums && n.pitch > 36) continue
      if (n.start >= loop) continue
      const iters = Math.ceil(clip.duration / loop) + 1
      for (let i = 0; i < iters; i++) {
        const b = clip.start + i * loop + n.start
        if (b >= end) break
        if (b >= from && b < to) out.push(b)
      }
    }
  }
  return out.sort((a, b) => a - b)
}

/** Programme les « creux » du sidechain : descente rapide puis remontée douce. */
export function scheduleDuck(param: AudioParam, whens: number[], amount: number, release: number) {
  const a = Math.max(0, Math.min(0.95, amount))
  const rel = Math.max(0.04, release)
  for (const t of whens) {
    param.setTargetAtTime(1 - a, Math.max(0, t - 0.003), 0.003)
    param.setTargetAtTime(1, t + 0.012, rel / 3)
  }
}

// ───────────────────────── Jeu humain ─────────────────────────

function hash(str: string) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function rand(seed: number) {
  let t = (seed + 0x6d2b79f5) >>> 0
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1
}

/** Applique swing, accents, irrégularités et décalage à une note. Résultat déterministe (même rendu à chaque lecture). */
export function applyFeel(
  feel: TrackFeel | undefined,
  startBeat: number,
  velocity: number,
  seed: string,
  bpm: number,
  beatsPerBar = 4,
): { start: number; velocity: number } {
  if (!feel) return { start: startBeat, velocity }
  const h = hash(seed)
  const pos = startBeat - Math.floor(startBeat / beatsPerBar) * beatsPerBar
  const frac = startBeat - Math.floor(startBeat)
  const near = (a: number, b: number) => Math.abs(a - b) < 0.07
  let shift = 0
  if (feel.swing > 0) {
    if (feel.swingGrid === 8) {
      if (near(frac, 0.5)) shift += feel.swing * (1 / 6)
    } else {
      if (near(frac, 0.25) || near(frac, 0.75)) shift += feel.swing * (1 / 12)
    }
  }
  const msBeat = 60000 / Math.max(20, bpm)
  const jitter = ((rand(h) + rand(h ^ 0x9e3779b9)) / 2) * feel.timing
  shift += (feel.push + jitter) / msBeat
  let vel = velocity
  if (feel.velocity > 0) vel += ((rand(h ^ 0x85ebca6b) + rand(h ^ 0xc2b2ae35)) / 2) * feel.velocity * 1.4
  if (feel.accent > 0) {
    if (Math.abs(pos) < 0.05) vel += feel.accent * 12
    else if (Math.abs(pos - beatsPerBar / 2) < 0.05) vel += feel.accent * 6
    else if (near(frac, 0.5) || near(frac, 0.25) || near(frac, 0.75)) vel -= feel.accent * 7
  }
  return { start: startBeat + shift, velocity: Math.max(1, Math.min(127, Math.round(vel))) }
}
