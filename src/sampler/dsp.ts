/**
 * Traitements audio hors-ligne du Sampler : tout travaille sur des AudioBuffer
 * et renvoie un nouvel AudioBuffer (l'original n'est jamais modifié → annuler/rétablir gratuit).
 */

export const channelsOf = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c))

export function makeBuffer(chs: Float32Array[], sampleRate: number) {
  const length = Math.max(1, chs[0]?.length ?? 1)
  const buf = new AudioBuffer({ length, sampleRate, numberOfChannels: Math.max(1, chs.length) })
  chs.forEach((c, i) => buf.copyToChannel(new Float32Array(c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength)) as Float32Array<ArrayBuffer>, i))
  return buf
}

const idx = (b: AudioBuffer, sec: number) => Math.max(0, Math.min(b.length, Math.round(sec * b.sampleRate)))

/* ── Édition simple ──────────────────────────────────────────────────── */

export function crop(b: AudioBuffer, s: number, e: number) {
  const a = idx(b, s)
  const z = Math.max(a + 1, idx(b, e))
  return makeBuffer(channelsOf(b).map((c) => c.slice(a, z)), b.sampleRate)
}

export function removeRange(b: AudioBuffer, s: number, e: number) {
  const a = idx(b, s)
  const z = idx(b, e)
  if (z <= a) return b
  const fadeN = Math.min(Math.round(b.sampleRate * 0.004), a, z - a)
  const out = channelsOf(b).map((c) => {
    const o = new Float32Array(Math.max(1, c.length - (z - a)))
    o.set(c.subarray(0, a), 0)
    o.set(c.subarray(z), a)
    // raccord en fondu enchaîné : pas de clic à la couture
    for (let i = 0; i < fadeN; i++) {
      const t = (i + 1) / (fadeN + 1)
      o[a - fadeN + i] = c[a - fadeN + i] * (1 - t) + c[z - fadeN + i] * t
    }
    return o
  })
  return makeBuffer(out, b.sampleRate)
}

export function silence(b: AudioBuffer, s: number, e: number) {
  const a = idx(b, s)
  const z = idx(b, e)
  const out = channelsOf(b).map((c) => {
    const o = c.slice()
    o.fill(0, a, z)
    return o
  })
  return makeBuffer(out, b.sampleRate)
}

export function reverse(b: AudioBuffer, s: number, e: number) {
  const a = idx(b, s)
  const z = idx(b, e)
  const out = channelsOf(b).map((c) => {
    const o = c.slice()
    for (let i = a, j = z - 1; i < z; i++, j--) o[i] = c[j]
    return o
  })
  return makeBuffer(out, b.sampleRate)
}

export function fade(b: AudioBuffer, s: number, e: number, dir: 'in' | 'out') {
  const a = idx(b, s)
  const z = idx(b, e)
  const n = Math.max(1, z - a)
  const out = channelsOf(b).map((c) => {
    const o = c.slice()
    for (let i = a; i < z; i++) {
      const t = (i - a) / n
      o[i] = c[i] * (dir === 'in' ? t : 1 - t)
    }
    return o
  })
  return makeBuffer(out, b.sampleRate)
}

export function peakOf(b: AudioBuffer, s = 0, e = b.duration) {
  let p = 0
  for (const c of channelsOf(b)) for (let i = idx(b, s); i < idx(b, e); i++) p = Math.max(p, Math.abs(c[i]))
  return p
}

export function gainRange(b: AudioBuffer, s: number, e: number, factor: number) {
  const a = idx(b, s)
  const z = idx(b, e)
  const out = channelsOf(b).map((c) => {
    const o = c.slice()
    for (let i = a; i < z; i++) o[i] = Math.max(-1, Math.min(1, c[i] * factor))
    return o
  })
  return makeBuffer(out, b.sampleRate)
}

export function normalize(b: AudioBuffer, s: number, e: number, target = 0.95) {
  const p = peakOf(b, s, e)
  return p < 1e-5 ? b : gainRange(b, s, e, target / p)
}

/** Remplace la portion [s,e] par `part` (même fréquence d'échantillonnage). */
export function replaceRange(b: AudioBuffer, s: number, e: number, part: Float32Array[]) {
  const a = idx(b, s)
  const z = idx(b, e)
  const src = channelsOf(b)
  const out = src.map((c, ch) => {
    const p = part[Math.min(ch, part.length - 1)]
    const o = new Float32Array(a + p.length + (c.length - z))
    o.set(c.subarray(0, a), 0)
    o.set(p, a)
    o.set(c.subarray(z), a + p.length)
    return o
  })
  return makeBuffer(out, b.sampleRate)
}

/* ── FFT (utilisée par la détection) ─────────────────────────────────── */

const FN = 1024
const fcos = new Float64Array(FN / 2)
const fsin = new Float64Array(FN / 2)
const frev = new Uint16Array(FN)
const fwin = new Float64Array(FN)
for (let i = 0; i < FN / 2; i++) {
  fcos[i] = Math.cos((2 * Math.PI * i) / FN)
  fsin[i] = Math.sin((2 * Math.PI * i) / FN)
}
for (let i = 0, bits = Math.log2(FN); i < FN; i++) {
  let r = 0
  for (let k = 0; k < bits; k++) if (i & (1 << k)) r |= 1 << (bits - 1 - k)
  frev[i] = r
  fwin[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FN)
}
function fftSmall(re: Float64Array, im: Float64Array) {
  for (let i = 0; i < FN; i++) {
    const j = frev[i]
    if (j > i) {
      const a = re[i]
      re[i] = re[j]
      re[j] = a
      const b = im[i]
      im[i] = im[j]
      im[j] = b
    }
  }
  for (let size = 2; size <= FN; size <<= 1) {
    const half = size >> 1
    const step = FN / size
    for (let i = 0; i < FN; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j
        const c = a + half
        const xr = re[c] * fcos[k] + im[c] * fsin[k]
        const xi = im[c] * fcos[k] - re[c] * fsin[k]
        re[c] = re[a] - xr
        im[c] = im[a] - xi
        re[a] += xr
        im[a] += xi
      }
    }
  }
}

/* ── Détection : attaques et tempo ───────────────────────────────────── */

const HOPD = 256

/** Flux spectral : une valeur par 256 échantillons, grande quand un nouveau son démarre. */
export function onsetFlux(b: AudioBuffer) {
  const n = b.length
  const mono = new Float32Array(n)
  const chs = channelsOf(b)
  for (const c of chs) for (let i = 0; i < n; i++) mono[i] += c[i] / chs.length
  const frames = Math.max(0, Math.floor((n - FN) / HOPD))
  const flux = new Float32Array(frames)
  const re = new Float64Array(FN)
  const im = new Float64Array(FN)
  const kMax = Math.min(FN / 2, Math.round((9000 * FN) / b.sampleRate))
  let prev = new Float64Array(kMax)
  const cur = new Float64Array(kMax)
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < FN; i++) {
      re[i] = mono[f * HOPD + i] * fwin[i]
      im[i] = 0
    }
    fftSmall(re, im)
    let sum = 0
    for (let k = 1; k < kMax; k++) {
      cur[k] = Math.log1p(60 * Math.hypot(re[k], im[k]) / FN)
      const d = cur[k] - prev[k]
      if (d > 0) sum += d
    }
    flux[f] = sum
    prev = Float64Array.from(cur)
  }
  return flux
}

/** Instants (s) où un nouveau son démarre. sensitivity : 0 = seulement les grosses attaques, 1 = tout. */
export function detectOnsets(b: AudioBuffer, sensitivity = 0.5, minGapSec = 0.06) {
  const flux = onsetFlux(b)
  if (flux.length < 4) return []
  const hopSec = HOPD / b.sampleRate
  // normalise par un fond glissant (≈ 0,5 s) : détecte aussi les attaques faibles dans les passages calmes
  const w = Math.max(4, Math.round(0.5 / hopSec))
  const env = new Float32Array(flux.length)
  let mean = 0
  let std = 0
  for (const v of flux) mean += v
  mean /= flux.length
  for (const v of flux) std += (v - mean) ** 2
  std = Math.sqrt(std / flux.length) || 1e-6
  for (let i = 0; i < flux.length; i++) {
    let sum = 0
    let cnt = 0
    for (let k = Math.max(0, i - w); k <= Math.min(flux.length - 1, i + w); k++) {
      sum += flux[k]
      cnt++
    }
    env[i] = flux[i] - sum / cnt
  }
  const thr = std * (1.7 - 1.45 * Math.max(0, Math.min(1, sensitivity)))
  const minGap = Math.max(1, Math.round(minGapSec / hopSec))
  const peaks: number[] = []
  for (let i = 0; i < env.length; i++) {
    if (env[i] < thr) continue
    let isMax = true
    for (let k = -2; k <= 2; k++) {
      const v = env[i + k]
      if (v !== undefined && (k < 0 ? v > env[i] : v >= env[i]) && k !== 0) isMax = false
    }
    if (!isMax) continue
    const last = peaks[peaks.length - 1]
    if (last !== undefined && i - last < minGap) {
      if (env[i] > env[last]) peaks[peaks.length - 1] = i
      continue
    }
    peaks.push(i)
  }

  // affine dans le signal : l'attaque démarre quand l'énergie (fenêtres de 2 ms) décolle
  const mono = new Float32Array(b.length)
  const chs = channelsOf(b)
  for (const c of chs) for (let i = 0; i < b.length; i++) mono[i] += c[i] / chs.length
  const win = Math.max(8, Math.round(b.sampleRate * 0.002))
  const refined = peaks.map((p) => {
    const centre = p * HOPD + FN * 0.5
    const from = Math.max(0, Math.round(centre - 0.03 * b.sampleRate))
    const to = Math.min(b.length - win, Math.round(centre + 0.03 * b.sampleRate))
    const rms: number[] = []
    let max = 0
    for (let i = from; i < to; i += win) {
      let e = 0
      for (let k = 0; k < win; k++) e += mono[i + k] * mono[i + k]
      const v = Math.sqrt(e / win)
      rms.push(v)
      max = Math.max(max, v)
    }
    let at = 0
    for (let k = 0; k < rms.length; k++) {
      if (rms[k] > max * 0.2) {
        at = k
        break
      }
    }
    // revient au début du creux juste avant
    while (at > 0 && rms[at - 1] < rms[at]) at--
    return Math.max(0, (from + at * win) / b.sampleRate)
  })
  // deux repères trop proches après affinage : on garde le premier
  return refined.filter((t, i) => i === 0 || t - refined[i - 1] >= minGapSec * 0.8)
}

/** Tempo estimé (BPM) par autocorrélation du flux, ou null si la prise n'est pas rythmée. */
export function detectBpm(b: AudioBuffer) {
  const flux = onsetFlux(b)
  if (flux.length < 200) return null
  const hopSec = HOPD / b.sampleRate
  let mean = 0
  for (const v of flux) mean += v
  mean /= flux.length
  const x = Float32Array.from(flux, (v) => Math.max(0, v - mean))
  const lagMin = Math.floor(60 / 200 / hopSec)
  const lagMax = Math.ceil(60 / 60 / hopSec)
  let best = 0
  let bestScore = -1
  let total = 0
  const scores: number[] = []
  for (let lag = lagMin; lag <= lagMax; lag++) {
    let s = 0
    for (let i = 0; i + lag < x.length; i++) s += x[i] * x[i + lag]
    s /= x.length - lag
    const bpm = 60 / (lag * hopSec)
    // préférence douce pour 70-160 BPM
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.75) ** 2)
    scores.push(s * prior)
    total += s * prior
    if (s * prior > bestScore) {
      bestScore = s * prior
      best = lag
    }
  }
  if (bestScore <= 0) return null
  // affine par interpolation parabolique
  const k = best - lagMin
  const a = scores[k - 1] ?? scores[k]
  const c = scores[k + 1] ?? scores[k]
  const den = a - 2 * scores[k] + c
  const shift = Math.abs(den) > 1e-12 ? (0.5 * (a - c)) / den : 0
  const bpm = 60 / ((best + Math.max(-1, Math.min(1, shift))) * hopSec)
  const confidence = Math.min(1, (bestScore * scores.length) / Math.max(total, 1e-9) / 4)
  return { bpm: Math.round(bpm * 10) / 10, confidence }
}

/* ── Étirement et hauteur ────────────────────────────────────────────── */

/** WSOLA : change la durée sans changer la hauteur. ratio > 1 = plus long (plus lent). */
export function timeStretch(chs: Float32Array[], ratio: number, sampleRate: number) {
  const len = chs[0].length
  if (Math.abs(ratio - 1) < 0.001 || len < 4096) return chs
  const N = Math.round(2048 * Math.max(0.75, Math.min(2, sampleRate / 44100)))
  const H = N >> 1
  const L = N >> 2
  const outLen = Math.max(1, Math.round(len * ratio))
  const win = new Float64Array(N)
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)
  const mono = new Float32Array(len)
  for (const c of chs) for (let i = 0; i < len; i++) mono[i] += c[i] / chs.length
  const out = chs.map(() => new Float32Array(outLen + N * 2))
  const norm = new Float32Array(outLen + N * 2)
  const add = (inPos: number, outPos: number) => {
    for (let i = 0; i < N; i++) {
      const o = outPos + i
      const w = win[i]
      norm[o] += w
      const s = inPos + i
      if (s < len) for (let c = 0; c < chs.length; c++) out[c][o] += chs[c][s] * w
    }
  }
  add(0, 0)
  let prev = 0
  for (let k = 1; k * H < outLen; k++) {
    const outPos = k * H
    const nominal = Math.round(outPos / ratio)
    const natural = prev + H
    let best = nominal
    if (natural + H < len) {
      let bestScore = -Infinity
      for (let d = -L; d <= L; d += 2) {
        const s = nominal + d
        if (s < 0 || s + H >= len) continue
        let dot = 0
        let e = 1e-9
        for (let i = 0; i < H; i += 4) {
          const a = mono[s + i]
          dot += a * mono[natural + i]
          e += a * a
        }
        const score = dot / Math.sqrt(e)
        if (score > bestScore) {
          bestScore = score
          best = s
        }
      }
    } else if (nominal + N >= len + N) break
    add(Math.max(0, best), outPos)
    prev = Math.max(0, best)
  }
  return out.map((c) => {
    const o = new Float32Array(outLen)
    for (let i = 0; i < outLen; i++) o[i] = norm[i] > 1e-3 ? c[i] / norm[i] : 0
    return o
  })
}

/** Lecture à une autre vitesse (hauteur ET durée changent) : factor > 1 = plus aigu et plus court. */
export function varispeed(chs: Float32Array[], factor: number) {
  const len = chs[0].length
  const outLen = Math.max(1, Math.round(len / factor))
  return chs.map((c) => {
    const o = new Float32Array(outLen)
    for (let i = 0; i < outLen; i++) {
      const p = i * factor
      const i0 = Math.floor(p)
      const f = p - i0
      o[i] = (c[i0] ?? 0) * (1 - f) + (c[i0 + 1] ?? 0) * f
    }
    return o
  })
}

/** Change la hauteur en gardant la durée. */
export function pitchShiftChannels(chs: Float32Array[], semitones: number, sampleRate: number) {
  if (Math.abs(semitones) < 0.01) return chs
  const f = Math.pow(2, semitones / 12)
  return varispeed(timeStretch(chs, f, sampleRate), f)
}

/** Applique une transformation sur une portion de l'audio. */
export function transformRange(
  b: AudioBuffer,
  s: number,
  e: number,
  fn: (chs: Float32Array[], sampleRate: number) => Float32Array[],
) {
  const a = idx(b, s)
  const z = Math.max(a + 1, idx(b, e))
  const part = channelsOf(b).map((c) => c.slice(a, z))
  return replaceRange(b, s, e, fn(part, b.sampleRate))
}

/* ── Effets ──────────────────────────────────────────────────────────── */

export type FxSpec =
  | { type: 'filter'; mode: 'lowpass' | 'highpass' | 'bandpass'; freq: number; freqEnd: number; q: number }
  | { type: 'drive'; amount: number }
  | { type: 'lofi'; bits: number; rate: number }
  | { type: 'echo'; time: number; feedback: number; mix: number }
  | { type: 'reverb'; size: number; mix: number }
  | { type: 'gate'; rate: number; depth: number; shape: 'square' | 'smooth' }
  | { type: 'tapestop'; length: number }
  | { type: 'bounce'; speed: number }

export const FX_TAIL: Partial<Record<FxSpec['type'], (fx: FxSpec) => number>> = {
  echo: (fx) => (fx.type === 'echo' ? fx.time * Math.min(8, 2 + fx.feedback * 8) : 0),
  reverb: (fx) => (fx.type === 'reverb' ? 0.6 + fx.size * 3.4 : 0),
}

function makeImpulse(ctx: BaseAudioContext, seconds: number) {
  const n = Math.max(1, Math.floor(ctx.sampleRate * seconds))
  const ir = ctx.createBuffer(2, n, ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c)
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.6)
  }
  return ir
}

/** Rend `part` (portion de signal) à travers l'effet. Renvoie des canaux (plus longs si queue d'écho/réverb). */
export async function renderFx(part: Float32Array[], sampleRate: number, fx: FxSpec): Promise<Float32Array[]> {
  const len = part[0].length
  // effets calculés à la main
  if (fx.type === 'lofi') {
    const step = Math.max(1, Math.round(1 + (1 - fx.rate) * 40))
    const lv = Math.pow(2, Math.max(2, Math.round(fx.bits)) - 1)
    return part.map((c) => {
      const o = new Float32Array(len)
      let hold = 0
      for (let i = 0; i < len; i++) {
        if (i % step === 0) hold = Math.round(c[i] * lv) / lv
        o[i] = hold
      }
      return o
    })
  }
  if (fx.type === 'gate') {
    return part.map((c) => {
      const o = new Float32Array(len)
      for (let i = 0; i < len; i++) {
        const ph = (i / sampleRate) * fx.rate
        const frac = ph - Math.floor(ph)
        const g = fx.shape === 'square' ? (frac < 0.5 ? 1 : 1 - fx.depth) : 1 - fx.depth * (0.5 - 0.5 * Math.cos(2 * Math.PI * ph))
        o[i] = c[i] * g
      }
      return o
    })
  }
  if (fx.type === 'tapestop') {
    const L = Math.max(0.05, Math.min(len / sampleRate, fx.length))
    const stopN = Math.round(L * sampleRate)
    return part.map((c) => {
      const o = new Float32Array(len)
      const start = len - stopN
      for (let i = 0; i < start; i++) o[i] = c[i]
      let pos = start
      for (let i = start; i < len; i++) {
        const t = (i - start) / stopN
        const speed = Math.max(0.01, Math.pow(1 - t, 1.6))
        const i0 = Math.floor(pos)
        const f = pos - i0
        o[i] = ((c[i0] ?? 0) * (1 - f) + (c[i0 + 1] ?? 0) * f) * (1 - t * t)
        pos += speed
      }
      return o
    })
  }
  if (fx.type === 'bounce') {
    // « balle qui rebondit » : lecture de plus en plus rapprochée, comme un sample qui s'arrête en rebondissant
    return part.map((c) => {
      const o = new Float32Array(len)
      let pos = 0
      let seg = Math.max(1, Math.round(sampleRate * 0.25))
      let w = 0
      while (w < len) {
        const n = Math.min(seg, len - w)
        for (let i = 0; i < n; i++) o[w + i] = (c[Math.min(len - 1, pos + i)] ?? 0) * (1 - i / n * 0.3)
        pos += n
        w += n
        seg = Math.max(Math.round(sampleRate * 0.012), Math.round(seg * (1 - fx.speed * 0.45)))
        pos = Math.max(0, pos - Math.round(seg * 0.2))
      }
      return o
    })
  }

  // effets via le graphe Web Audio, rendus hors-ligne
  const tail = Math.ceil((FX_TAIL[fx.type]?.(fx) ?? 0) * sampleRate)
  const total = len + tail
  const ctx = new OfflineAudioContext(part.length, total, sampleRate)
  const buf = ctx.createBuffer(part.length, len, sampleRate)
  part.forEach((c, i) => buf.copyToChannel(c as Float32Array<ArrayBuffer>, i))
  const src = ctx.createBufferSource()
  src.buffer = buf
  let node: AudioNode = src
  const dur = len / sampleRate

  if (fx.type === 'filter') {
    const f = ctx.createBiquadFilter()
    f.type = fx.mode
    f.Q.value = fx.q
    f.frequency.setValueAtTime(fx.freq, 0)
    if (Math.abs(fx.freqEnd - fx.freq) > 1) f.frequency.exponentialRampToValueAtTime(Math.max(20, fx.freqEnd), dur)
    src.connect(f)
    node = f
    if (fx.mode !== 'bandpass') {
      // pente plus raide : deux filtres en série
      const f2 = ctx.createBiquadFilter()
      f2.type = fx.mode
      f2.Q.value = 0.707
      f2.frequency.setValueAtTime(fx.freq, 0)
      if (Math.abs(fx.freqEnd - fx.freq) > 1) f2.frequency.exponentialRampToValueAtTime(Math.max(20, fx.freqEnd), dur)
      f.connect(f2)
      node = f2
    }
    node.connect(ctx.destination)
  } else if (fx.type === 'drive') {
    const sh = ctx.createWaveShaper()
    const k = 1 + fx.amount * 60
    const curve = new Float32Array(1024)
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1
      curve[i] = Math.tanh(k * x) / Math.tanh(k)
    }
    sh.curve = curve
    sh.oversample = '4x'
    const g = ctx.createGain()
    g.gain.value = 1 / (1 + fx.amount * 0.6)
    src.connect(sh)
    sh.connect(g)
    g.connect(ctx.destination)
  } else if (fx.type === 'echo') {
    const dry = ctx.createGain()
    const wet = ctx.createGain()
    dry.gain.value = 1 - fx.mix * 0.5
    wet.gain.value = fx.mix
    const delay = ctx.createDelay(4)
    delay.delayTime.value = Math.max(0.02, Math.min(3.9, fx.time))
    const fb = ctx.createGain()
    fb.gain.value = Math.min(0.92, fx.feedback)
    const tone = ctx.createBiquadFilter()
    tone.type = 'lowpass'
    tone.frequency.value = 5200
    src.connect(dry)
    src.connect(delay)
    delay.connect(tone)
    tone.connect(fb)
    fb.connect(delay)
    tone.connect(wet)
    dry.connect(ctx.destination)
    wet.connect(ctx.destination)
  } else if (fx.type === 'reverb') {
    const conv = ctx.createConvolver()
    conv.buffer = makeImpulse(ctx, 0.6 + fx.size * 3.4)
    const dry = ctx.createGain()
    const wet = ctx.createGain()
    dry.gain.value = 1 - fx.mix * 0.6
    wet.gain.value = fx.mix * 0.9
    src.connect(dry)
    src.connect(conv)
    conv.connect(wet)
    dry.connect(ctx.destination)
    wet.connect(ctx.destination)
  }
  src.start()
  const rendered = await ctx.startRendering()
  return channelsOf(rendered).map((c) => c.slice())
}

/** Applique un effet sur [s,e] ; la queue (écho, réverb) déborde, mélangée à ce qui suit. */
export async function applyFxRange(b: AudioBuffer, s: number, e: number, fx: FxSpec) {
  const a = idx(b, s)
  const z = Math.max(a + 1, idx(b, e))
  const src = channelsOf(b)
  const part = src.map((c) => c.slice(a, z))
  const wet = await renderFx(part, b.sampleRate, fx)
  const outLen = Math.max(b.length, a + wet[0].length)
  const out = src.map((c, ch) => {
    const o = new Float32Array(outLen)
    o.set(c, 0)
    const w = wet[Math.min(ch, wet.length - 1)]
    for (let i = 0; i < w.length; i++) {
      const p = a + i
      // dans la zone : remplace ; au-delà (queue) : s'ajoute à l'existant
      o[p] = p < z ? w[i] : o[p] + w[i]
    }
    return o
  })
  return makeBuffer(out, b.sampleRate)
}
