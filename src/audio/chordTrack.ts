/**
 * Reconnaissance d'accords 100 % locale : chromagramme + modèles d'accords + Viterbi.
 * Pas de réseau de neurones : quelques dizaines de ms par minute d'audio.
 */
import { toMonoTrack, TRACK_SR } from './pitchTrack'

const N = 8192
const HOP = 4096
const FRAME_SEC = HOP / TRACK_SR
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

export type ChordSegment = {
  start: number
  duration: number
  /** 0–11 */
  root: number
  quality: string
  name: string
  /** 0–1, ressemblance entre l'audio et l'accord */
  score: number
  /** notes MIDI proposées (basse + accord en position serrée) */
  pitches: number[]
}

const QUALITIES: { id: string; intervals: number[]; weights: number[]; bias: number }[] = [
  { id: '', intervals: [0, 4, 7], weights: [1, 0.8, 0.85], bias: 1 },
  { id: 'm', intervals: [0, 3, 7], weights: [1, 0.8, 0.85], bias: 1 },
  { id: '7', intervals: [0, 4, 7, 10], weights: [1, 0.8, 0.8, 0.65], bias: 0.965 },
  { id: 'maj7', intervals: [0, 4, 7, 11], weights: [1, 0.8, 0.8, 0.65], bias: 0.965 },
  { id: 'm7', intervals: [0, 3, 7, 10], weights: [1, 0.8, 0.8, 0.65], bias: 0.965 },
  { id: 'dim', intervals: [0, 3, 6], weights: [1, 0.8, 0.8], bias: 0.95 },
  { id: 'sus4', intervals: [0, 5, 7], weights: [1, 0.8, 0.85], bias: 0.94 },
  { id: 'sus2', intervals: [0, 2, 7], weights: [1, 0.8, 0.85], bias: 0.94 },
]

const TEMPLATES: { root: number; q: number; vec: Float64Array }[] = []
for (let root = 0; root < 12; root++) {
  QUALITIES.forEach((q, qi) => {
    const v = new Float64Array(12)
    q.intervals.forEach((iv, k) => (v[(root + iv) % 12] = q.weights[k]))
    let n = 0
    for (const x of v) n += x * x
    n = Math.sqrt(n)
    for (let i = 0; i < 12; i++) v[i] /= n
    TEMPLATES.push({ root, q: qi, vec: v })
  })
}
const NS = TEMPLATES.length + 1 // dernier état : pas d'accord
const NOCHORD = TEMPLATES.length

/* ── FFT (taille N) ─────────────────────────────────────────────────── */
const cos = new Float64Array(N / 2)
const sin = new Float64Array(N / 2)
for (let i = 0; i < N / 2; i++) {
  cos[i] = Math.cos((2 * Math.PI * i) / N)
  sin[i] = Math.sin((2 * Math.PI * i) / N)
}
const rev = new Uint16Array(N)
for (let i = 0, bits = Math.log2(N); i < N; i++) {
  let r = 0
  for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
  rev[i] = r
}
const hann = new Float64Array(N)
for (let i = 0; i < N; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)

function fft(re: Float64Array, im: Float64Array) {
  for (let i = 0; i < N; i++) {
    const j = rev[i]
    if (j > i) {
      const a = re[i]
      re[i] = re[j]
      re[j] = a
      const b = im[i]
      im[i] = im[j]
      im[j] = b
    }
  }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1
    const step = N / size
    for (let i = 0; i < N; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j
        const b = a + half
        const xr = re[b] * cos[k] + im[b] * sin[k]
        const xi = im[b] * cos[k] - re[b] * sin[k]
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
      }
    }
  }
}

/* ── Chromagramme ───────────────────────────────────────────────────── */

function chromagram(x: Float32Array) {
  const frames: Float64Array[] = []
  const energy: number[] = []
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  const mag = new Float64Array(N / 2)
  const lo = Math.ceil((90 * N) / TRACK_SR)
  const hi = Math.floor((2400 * N) / TRACK_SR)
  // histogramme de désaccord (en 10e de demi-ton) pour retrouver l'accordage de la prise
  const tuneHist = new Float64Array(10)
  const peaksPerFrame: { midi: number; m: number }[][] = []

  for (let start = 0; start < x.length; start += HOP) {
    let e = 0
    for (let i = 0; i < N; i++) {
      const v = start + i < x.length ? x[start + i] : 0
      re[i] = v * hann[i]
      im[i] = 0
      e += v * v
    }
    energy.push(Math.sqrt(e / N))
    fft(re, im)
    for (let k = 0; k < N / 2; k++) mag[k] = Math.hypot(re[k], im[k])
    const peaks: { midi: number; m: number }[] = []
    for (let k = Math.max(2, lo); k < hi; k++) {
      if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 1e-3) {
        const a = Math.log(mag[k - 1] + 1e-12)
        const b = Math.log(mag[k] + 1e-12)
        const c = Math.log(mag[k + 1] + 1e-12)
        const den = a - 2 * b + c
        const off = Math.abs(den) > 1e-12 ? (0.5 * (a - c)) / den : 0
        const f = ((k + off) * TRACK_SR) / N
        const midi = 69 + 12 * Math.log2(f / 440)
        // les graves sont trop larges pour être précis, les aigus sont surtout des harmoniques
        const w = f < 130 ? 0.5 : f > 1200 ? 1200 / f : 1
        const m = Math.log1p(mag[k] * 0.05) * w
        peaks.push({ midi, m })
        const frac = midi - Math.round(midi)
        tuneHist[Math.min(9, Math.max(0, Math.floor((frac + 0.5) * 10)))] += m
      }
    }
    peaksPerFrame.push(peaks)
  }
  let best = 0
  for (let i = 1; i < 10; i++) if (tuneHist[i] > tuneHist[best]) best = i
  const tuning = (best + 0.5) / 10 - 0.5

  for (const peaks of peaksPerFrame) {
    const c = new Float64Array(12)
    for (const p of peaks) {
      const m = p.midi - tuning
      const r = Math.round(m)
      // reste proche d'une note : l'énergie des pics entre deux notes est ignorée
      if (Math.abs(m - r) > 0.38) continue
      c[((r % 12) + 12) % 12] += p.m
    }
    frames.push(c)
  }
  return { frames, energy }
}

/* ── Viterbi ────────────────────────────────────────────────────────── */

function decode(chroma: Float64Array[], energy: number[]) {
  const T = chroma.length
  const loud = [...energy].sort((a, b) => a - b)[Math.floor(energy.length * 0.9)] || 0
  const BETA = 12
  const SWITCH = -3.2
  const scoreOf = new Float32Array(T * NS)
  for (let t = 0; t < T; t++) {
    const c = chroma[t]
    let n = 0
    for (const v of c) n += v * v
    n = Math.sqrt(n)
    const silent = energy[t] < loud * 0.03 || n < 1e-6
    if (silent) {
      for (let s = 0; s < TEMPLATES.length; s++) scoreOf[t * NS + s] = 0
      scoreOf[t * NS + NOCHORD] = 1
      continue
    }
    for (let s = 0; s < TEMPLATES.length; s++) {
      let dot = 0
      const v = TEMPLATES[s].vec
      for (let i = 0; i < 12; i++) dot += (c[i] / n) * v[i]
      scoreOf[t * NS + s] = dot * QUALITIES[TEMPLATES[s].q].bias
    }
    scoreOf[t * NS + NOCHORD] = 0.45
  }

  let prev = new Float64Array(NS)
  const back = new Uint8Array(T * NS)
  for (let t = 0; t < T; t++) {
    const cur = new Float64Array(NS)
    // meilleur prédécesseur pour un changement d'accord
    let bestPrev = 0
    for (let s = 1; s < NS; s++) if (prev[s] > prev[bestPrev]) bestPrev = s
    for (let s = 0; s < NS; s++) {
      const stay = prev[s]
      const sw = prev[bestPrev] + SWITCH
      if (t === 0 || stay >= sw) {
        cur[s] = stay
        back[t * NS + s] = s
      } else {
        cur[s] = sw
        back[t * NS + s] = bestPrev
      }
      cur[s] += scoreOf[t * NS + s] * BETA
    }
    prev = cur
  }
  const path = new Array<number>(T)
  let s = 0
  for (let i = 1; i < NS; i++) if (prev[i] > prev[s]) s = i
  for (let t = T - 1; t >= 0; t--) {
    path[t] = s
    s = back[t * NS + s]
  }
  return { path, scoreOf }
}

/** Notes MIDI d'un accord : basse grave + accord en position serrée autour de Do4. */
export function chordPitches(root: number, intervals: number[]) {
  const bass = 36 + ((root + 12 - 0) % 12) // Do2..Si2
  const out = [bass]
  const base = 60 + (root > 6 ? root - 12 : root) // racine entre Fa#3 et Fa#4
  for (const iv of intervals) out.push(base + iv)
  return out
}

export type ChordResult = { segments: ChordSegment[]; score: number; coverage: number }

export async function recogniseChords(buffer: AudioBuffer, opts: { minSec?: number } = {}): Promise<ChordResult> {
  const x = await toMonoTrack(buffer)
  const { frames, energy } = chromagram(x)
  if (!frames.length) return { segments: [], score: 0, coverage: 0 }
  const { path, scoreOf } = decode(frames, energy)

  type Raw = { s: number; e: number; state: number }
  let raw: Raw[] = []
  for (let t = 0; t < path.length; t++) {
    const last = raw[raw.length - 1]
    if (last && last.state === path[t]) last.e = t
    else raw.push({ s: t, e: t, state: path[t] })
  }
  // un accord trop court est avalé par son voisin le plus long
  const minFrames = Math.max(2, Math.round((opts.minSec ?? 0.3) / FRAME_SEC))
  let changed = true
  while (changed) {
    changed = false
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i]
      if (r.e - r.s + 1 >= minFrames || raw.length === 1) continue
      const a = raw[i - 1]
      const b = raw[i + 1]
      const target = !a ? b : !b ? a : a.e - a.s >= b.e - b.s ? a : b
      if (target === a) a.e = r.e
      else if (target === b) b.s = r.s
      raw.splice(i, 1)
      changed = true
      break
    }
    const merged: Raw[] = []
    for (const r of raw) {
      const last = merged[merged.length - 1]
      if (last && last.state === r.state) last.e = r.e
      else merged.push({ ...r })
    }
    if (merged.length !== raw.length) changed = true
    raw = merged
  }

  const segments: ChordSegment[] = []
  let scoreSum = 0
  let scoreDur = 0
  let covered = 0
  for (const r of raw) {
    if (r.state === NOCHORD) continue
    const tpl = TEMPLATES[r.state]
    const q = QUALITIES[tpl.q]
    let sc = 0
    for (let t = r.s; t <= r.e; t++) sc += scoreOf[t * NS + r.state] / q.bias
    sc /= r.e - r.s + 1
    const dur = (r.e - r.s + 1) * FRAME_SEC
    scoreSum += sc * dur
    scoreDur += dur
    covered += dur
    segments.push({
      start: r.s * FRAME_SEC,
      duration: dur,
      root: tpl.root,
      quality: q.id,
      name: `${NAMES[tpl.root]}${q.id}`,
      score: sc,
      pitches: chordPitches(tpl.root, q.intervals),
    })
  }
  const total = frames.length * FRAME_SEC
  return { segments, score: scoreDur ? scoreSum / scoreDur : 0, coverage: covered / total }
}
