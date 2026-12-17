/**
 * Transcription monophonique (voix, sifflement, instrument seul) 100 % locale.
 *
 * Principe (celui de pYIN / Tony) :
 *  1. YIN sur chaque trame : plusieurs hauteurs candidates avec une probabilité
 *  2. Viterbi sur toute la mélodie : choisit le chemin le plus vraisemblable
 *     (pas de sauts d'octave au hasard, pas de notes fantômes dans le souffle)
 *  3. Découpe en notes : stabilité de hauteur, silences, ré-attaques d'énergie
 *
 * Aucun modèle à charger : une minute d'audio s'analyse en quelques dizaines de ms.
 */

export const TRACK_SR = 44100
const WIN = 2048 // trame analysée
const INT = 1024 // fenêtre d'intégration (donc lag max = 1024 → ~43 Hz)
const HOP = 441 // 10 ms
const FFT_N = 4096
const FMAX = 3500
const MIDI_LO = 38
const MIDI_HI = 108
const BINS_PER_ST = 4
const NB = (MIDI_HI - MIDI_LO) * BINS_PER_ST + 1
const FRAME_SEC = HOP / TRACK_SR

export type PitchFrame = { midi: number; voiced: boolean; rms: number; clarity: number }
export type MonoNote = { pitch: number; start: number; duration: number; velocity: number }
export type MonoOptions = {
  /** note la plus courte gardée, en secondes */
  minNoteSec?: number
  /** 0 = garde tout, 1 = très strict (moins de notes parasites) */
  strictness?: number
}

/* ── FFT ─────────────────────────────────────────────────────────────── */

const cosT = new Float64Array(FFT_N / 2)
const sinT = new Float64Array(FFT_N / 2)
for (let i = 0; i < FFT_N / 2; i++) {
  cosT[i] = Math.cos((2 * Math.PI * i) / FFT_N)
  sinT[i] = Math.sin((2 * Math.PI * i) / FFT_N)
}
const rev = new Uint16Array(FFT_N)
for (let i = 0, bits = Math.log2(FFT_N); i < FFT_N; i++) {
  let r = 0
  for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
  rev[i] = r
}

function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
  for (let i = 0; i < FFT_N; i++) {
    const j = rev[i]
    if (j > i) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  for (let size = 2; size <= FFT_N; size <<= 1) {
    const half = size >> 1
    const step = FFT_N / size
    for (let i = 0; i < FFT_N; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = cosT[k]
        const wi = inverse ? sinT[k] : -sinT[k]
        const a = i + j
        const b = a + half
        const xr = re[b] * wr - im[b] * wi
        const xi = re[b] * wi + im[b] * wr
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
      }
    }
  }
  if (inverse) for (let i = 0; i < FFT_N; i++) {
    re[i] /= FFT_N
    im[i] /= FFT_N
  }
}

/* ── Pré-traitement ──────────────────────────────────────────────────── */

/** Mono, rééchantillonné à 44,1 kHz, coupe-bas 60 Hz (souffle de micro, ronflement). */
export async function toMonoTrack(buffer: AudioBuffer): Promise<Float32Array> {
  let data: Float32Array
  if (buffer.numberOfChannels === 1) data = buffer.getChannelData(0)
  else {
    data = new Float32Array(buffer.length)
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const ch = buffer.getChannelData(c)
      for (let i = 0; i < data.length; i++) data[i] += ch[i] / buffer.numberOfChannels
    }
  }
  if (buffer.sampleRate !== TRACK_SR) {
    const len = Math.max(1, Math.ceil(buffer.duration * TRACK_SR))
    const ctx = new OfflineAudioContext(1, len, TRACK_SR)
    const b = ctx.createBuffer(1, data.length, buffer.sampleRate)
    b.copyToChannel(new Float32Array(data), 0)
    const src = ctx.createBufferSource()
    src.buffer = b
    src.connect(ctx.destination)
    src.start()
    data = (await ctx.startRendering()).getChannelData(0)
  }
  // coupe-bas du premier ordre
  const out = new Float32Array(data.length)
  const rc = 1 / (2 * Math.PI * 60)
  const dt = 1 / TRACK_SR
  const alpha = rc / (rc + dt)
  let py = 0
  let px = 0
  for (let i = 0; i < data.length; i++) {
    py = alpha * (py + data[i] - px)
    px = data[i]
    out[i] = py
  }
  return out
}

/* ── pYIN ────────────────────────────────────────────────────────────── */

// pondération beta(2,18) des seuils, comme pYIN
const THRESHOLDS: { th: number; w: number }[] = (() => {
  const list: { th: number; w: number }[] = []
  let sum = 0
  for (let i = 1; i <= 100; i++) {
    const x = i / 100
    const w = x * Math.pow(1 - x, 17)
    list.push({ th: x, w })
    sum += w
  }
  return list.map((t) => ({ th: t.th, w: t.w / sum }))
})()

const midiToBin = (m: number) => Math.round((m - MIDI_LO) * BINS_PER_ST)
const binToMidi = (b: number) => MIDI_LO + b / BINS_PER_ST

type FrameObs = { cand: { bin: number; p: number; clarity: number }[]; rms: number }

function analyseFrames(x: Float32Array): FrameObs[] {
  const frames: FrameObs[] = []
  const re = new Float64Array(FFT_N)
  const im = new Float64Array(FFT_N)
  const re2 = new Float64Array(FFT_N)
  const im2 = new Float64Array(FFT_N)
  const tauMin = Math.max(2, Math.floor(TRACK_SR / FMAX))
  const tauMax = INT - 2
  const d = new Float64Array(INT)
  const cum = new Float64Array(INT)
  const sq = new Float64Array(WIN + 1)

  for (let start = 0; start + WIN <= x.length + HOP; start += HOP) {
    // trame (complétée de zéros en fin de fichier)
    let e0 = 0
    for (let i = 0; i < WIN; i++) {
      const v = start + i < x.length ? x[start + i] : 0
      sq[i + 1] = sq[i] + v * v
      re[i] = i < INT ? v : 0
      re2[i] = v
    }
    e0 = sq[INT]
    const rms = Math.sqrt(sq[WIN] / WIN)
    for (let i = WIN; i < FFT_N; i++) {
      re[i] = 0
      re2[i] = 0
    }
    im.fill(0)
    im2.fill(0)

    if (rms < 1e-5) {
      frames.push({ cand: [], rms })
      continue
    }

    // corrélation croisée a (INT premiers échantillons) × b (trame entière)
    fft(re, im, false)
    fft(re2, im2, false)
    for (let i = 0; i < FFT_N; i++) {
      // conj(A) * B
      const ar = re[i]
      const ai = -im[i]
      const br = re2[i]
      const bi = im2[i]
      re[i] = ar * br - ai * bi
      im[i] = ar * bi + ai * br
    }
    fft(re, im, true)

    d[0] = 0
    for (let tau = 1; tau < INT; tau++) {
      const et = sq[tau + INT] - sq[tau]
      d[tau] = Math.max(0, e0 + et - 2 * re[tau])
    }
    // différence normalisée cumulée
    cum[0] = 1
    let run = 0
    for (let tau = 1; tau < INT; tau++) {
      run += d[tau]
      cum[tau] = run > 0 ? (d[tau] * tau) / run : 1
    }

    // candidats : premier creux sous chaque seuil
    const probs = new Map<number, number>()
    let globalMin = tauMin
    for (let t = tauMin; t <= tauMax; t++) if (cum[t] < cum[globalMin]) globalMin = t
    let assigned = 0
    for (const { th, w } of THRESHOLDS) {
      let tau = -1
      for (let t = tauMin; t <= tauMax; t++) {
        if (cum[t] < th) {
          while (t + 1 <= tauMax && cum[t + 1] < cum[t]) t++
          tau = t
          break
        }
      }
      if (tau < 0) {
        probs.set(globalMin, (probs.get(globalMin) ?? 0) + w * 0.01)
        assigned += w * 0.01
      } else {
        probs.set(tau, (probs.get(tau) ?? 0) + w)
        assigned += w
      }
    }
    const cand: FrameObs['cand'] = []
    for (const [tau, p] of probs) {
      // interpolation parabolique
      const a = cum[tau - 1]
      const b = cum[tau]
      const c = cum[tau + 1]
      const den = a - 2 * b + c
      const shift = Math.abs(den) > 1e-12 ? (0.5 * (a - c)) / den : 0
      const lag = tau + Math.max(-1, Math.min(1, shift))
      const midi = 69 + 12 * Math.log2(TRACK_SR / lag / 440)
      if (midi < MIDI_LO || midi > MIDI_HI) continue
      cand.push({ bin: midiToBin(midi), p: p / Math.max(assigned, 1e-9), clarity: 1 - b })
    }
    frames.push({ cand, rms })
  }
  return frames
}

/** Viterbi : une hauteur (ou « pas de son ») par trame. */
function viterbi(frames: FrameObs[], gate: number): { bin: number; clarity: number }[] {
  const T = frames.length
  const S = NB + 1 // dernier état = non voisé
  const UV = NB
  const MAXJ = 8 // ±2 demi-tons par trame de 10 ms
  // coût d'un saut de hauteur : gaussienne de ±0,6 demi-ton (le vibrato ne coûte presque rien)
  const logTri: number[] = []
  for (let j = -MAXJ; j <= MAXJ; j++) logTri.push(-(j * j) / (2 * 2.5 * 2.5))
  const logV2U = Math.log(0.03)
  const logU2U = Math.log(0.97)
  const logU2V = Math.log(0.03 / NB)

  let prev = new Float64Array(S).fill(-1e9)
  prev[UV] = 0
  const back = new Int16Array(T * S)
  const clar = new Float32Array(T * NB)
  const obsV = new Float64Array(NB)

  for (let t = 0; t < T; t++) {
    const f = frames[t]
    obsV.fill(0)
    let tot = 0
    const quiet = f.rms < gate
    if (!quiet) {
      for (const c of f.cand) {
        for (let k = -1; k <= 1; k++) {
          const b = c.bin + k
          if (b < 0 || b >= NB) continue
          const wgt = k === 0 ? 1 : 0.4
          obsV[b] += c.p * wgt
          if (k === 0) clar[t * NB + b] = Math.max(clar[t * NB + b], c.clarity)
        }
        tot += c.p
      }
    }
    const pUnvoiced = quiet ? 1 : Math.max(0.05, 1 - tot * 0.9)
    const cur = new Float64Array(S).fill(-1e9)

    // voisé → voisé
    for (let b = 0; b < NB; b++) {
      let best = -1e18
      let arg = 0
      for (let j = -MAXJ; j <= MAXJ; j++) {
        const pb = b + j
        if (pb < 0 || pb >= NB) continue
        const v = prev[pb] + logTri[j + MAXJ]
        if (v > best) {
          best = v
          arg = pb
        }
      }
      // non voisé → voisé
      const fromU = prev[UV] + logU2V
      let from = arg
      if (fromU > best) {
        best = fromU
        from = UV
      }
      cur[b] = best + Math.log(obsV[b] + 1e-4)
      back[t * S + b] = from
    }
    // → non voisé
    let bestU = prev[UV] + logU2U
    let fromU = UV
    for (let b = 0; b < NB; b++) {
      const v = prev[b] + logV2U
      if (v > bestU) {
        bestU = v
        fromU = b
      }
    }
    cur[UV] = bestU + Math.log(pUnvoiced)
    back[t * S + UV] = fromU
    prev = cur
  }

  const out: { bin: number; clarity: number }[] = new Array(T)
  let state = 0
  let bestEnd = -Infinity
  for (let s = 0; s < S; s++) if (prev[s] > bestEnd) {
    bestEnd = prev[s]
    state = s
  }
  for (let t = T - 1; t >= 0; t--) {
    out[t] = state === UV ? { bin: -1, clarity: 0 } : { bin: state, clarity: clar[t * NB + state] }
    state = back[t * S + state]
  }
  return out
}

/** Hauteur par trame (en MIDI fractionnaire) pour toute la prise. */
export function trackPitch(x: Float32Array): PitchFrame[] {
  const frames = analyseFrames(x)
  if (!frames.length) return []
  const sorted = frames.map((f) => f.rms).sort((a, b) => a - b)
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 0
  // −42 dB sous les passages forts = silence / bruit de fond
  const gate = Math.max(1e-4, loud * 0.008)
  const path = viterbi(frames, gate)
  return path.map((p, i) => {
    if (p.bin < 0) return { midi: 0, voiced: false, rms: frames[i].rms, clarity: 0 }
    // affine la hauteur : moyenne pondérée des candidats proches du bin choisi
    let num = 0
    let den = 0
    for (const c of frames[i].cand) {
      if (Math.abs(c.bin - p.bin) <= 2) {
        num += binToMidi(c.bin) * c.p
        den += c.p
      }
    }
    return { midi: den > 0 ? num / den : binToMidi(p.bin), voiced: true, rms: frames[i].rms, clarity: p.clarity }
  })
}

/* ── Découpe en notes ────────────────────────────────────────────────── */

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y)
  return s[Math.floor(s.length / 2)]
}

export function framesToNotes(frames: PitchFrame[], opts: MonoOptions = {}): MonoNote[] {
  const strict = Math.max(0, Math.min(1, opts.strictness ?? 0.5))
  const minFrames = Math.max(3, Math.round((opts.minNoteSec ?? 0.06 + strict * 0.06) / FRAME_SEC))
  const minClarity = 0.35 + strict * 0.25
  const n = frames.length

  // voisé fiable seulement ; lissage médian de la hauteur (tue les accrocs isolés)
  const ok = frames.map((f) => f.voiced && f.clarity >= minClarity)
  const smooth = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue
    const win: number[] = []
    for (let k = -2; k <= 2; k++) {
      const j = i + k
      if (j >= 0 && j < n && ok[j]) win.push(frames[j].midi)
    }
    smooth[i] = median(win)
  }

  const raw: { s: number; e: number }[] = []
  let cur: { s: number; e: number; vals: number[] } | null = null
  const close = () => {
    if (cur) raw.push({ s: cur.s, e: cur.e })
    cur = null
  }
  let gap = 0
  let outliers = 0
  for (let i = 0; i < n; i++) {
    if (!ok[i]) {
      gap++
      // petit trou (consonne, souffle) : on garde la note ouverte
      if (gap > 4) close()
      continue
    }
    if (cur) {
      const ref = median(cur.vals.slice(-14))
      const off = Math.abs(smooth[i] - ref)
      if (off > 0.7) {
        outliers++
        if (outliers >= 4) {
          // la hauteur a vraiment changé : nouvelle note, qui commence à l'écart
          const back = outliers
          cur.e = i - back
          close()
          cur = { s: i - back + 1, e: i, vals: [] }
          for (let k = i - back + 1; k <= i; k++) if (ok[k]) cur.vals.push(smooth[k])
          outliers = 0
        }
        gap = 0
        continue
      }
      outliers = 0
      // ré-attaque : creux d'énergie net puis remontée sur la même hauteur (« la la la »)
      if (gap > 0 || i - cur.s > 8) {
        const w = 10
        let lo = Infinity
        let hiBefore = 0
        for (let k = Math.max(cur.s, i - w); k < i; k++) {
          lo = Math.min(lo, frames[k].rms)
          hiBefore = Math.max(hiBefore, frames[k].rms)
        }
        const after = frames[i].rms
        if (lo < hiBefore * 0.45 && after > lo * 2.2 && i - cur.s >= minFrames + 3 && gap >= 2) {
          close()
          cur = { s: i, e: i, vals: [smooth[i]] }
          gap = 0
          continue
        }
      }
      cur.e = i
      cur.vals.push(smooth[i])
    } else {
      cur = { s: i, e: i, vals: [smooth[i]] }
    }
    gap = 0
  }
  close()

  const peak = Math.max(1e-6, ...frames.map((f) => f.rms))
  const notes: MonoNote[] = []
  for (const seg of raw) {
    if (seg.e - seg.s + 1 < minFrames) continue
    const vals: number[] = []
    const rms: number[] = []
    for (let i = seg.s; i <= seg.e; i++) if (ok[i]) {
      vals.push(smooth[i])
      rms.push(frames[i].rms)
    }
    if (vals.length < minFrames * 0.6) continue
    notes.push({
      pitch: Math.round(median(vals)),
      start: seg.s * FRAME_SEC,
      duration: (seg.e - seg.s + 1) * FRAME_SEC,
      velocity: Math.max(45, Math.min(120, Math.round(45 + 75 * Math.sqrt(median(rms) / peak)))),
    })
  }

  // même hauteur collée à la note précédente sans creux : une seule note
  const merged: MonoNote[] = []
  for (const note of notes) {
    const prev = merged[merged.length - 1]
    if (prev && prev.pitch === note.pitch && note.start - (prev.start + prev.duration) < 0.035) {
      prev.duration = note.start + note.duration - prev.start
      prev.velocity = Math.max(prev.velocity, note.velocity)
    } else merged.push({ ...note })
  }
  // glissando / attaque « en dessous » : une note brève collée à sa voisine n'est qu'un passage vers elle
  const glideMax = 0.14 + strict * 0.06
  const clean: MonoNote[] = []
  for (let i = 0; i < merged.length; i++) {
    const note = merged[i]
    const prev = clean[clean.length - 1]
    const next = merged[i + 1]
    if (note.duration < glideMax) {
      if (next && next.start - (note.start + note.duration) < 0.06 && Math.abs(note.pitch - next.pitch) <= 2) {
        // l'attaque de la note suivante commence ici
        next.duration += next.start - note.start
        next.start = note.start
        continue
      }
      if (prev && note.start - (prev.start + prev.duration) < 0.06 && Math.abs(note.pitch - prev.pitch) <= 2) {
        prev.duration = note.start + note.duration - prev.start
        continue
      }
      if (prev && next && note.start - (prev.start + prev.duration) < 0.12 && next.start - (note.start + note.duration) < 0.12) {
        const lo = Math.min(prev.pitch, next.pitch)
        const hi = Math.max(prev.pitch, next.pitch)
        if (note.pitch >= lo - 1 && note.pitch <= hi + 1) continue
      }
    }
    clean.push(note)
  }
  return clean
}

/** Part de la prise qui est une ligne mélodique claire (1 = voix / sifflement / solo). */
export function monophonyScore(frames: PitchFrame[]) {
  const sorted = frames.map((f) => f.rms).sort((a, b) => a - b)
  if (!sorted.length) return { score: 0, voicedSec: 0 }
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 0
  let active = 0
  let clear = 0
  for (const f of frames) {
    if (f.rms < loud * 0.05) continue
    active++
    if (f.voiced && f.clarity > 0.75) clear++
  }
  return { score: active ? clear / active : 0, voicedSec: clear * FRAME_SEC }
}

export async function transcribeMono(buffer: AudioBuffer, opts: MonoOptions = {}) {
  const x = await toMonoTrack(buffer)
  const frames = trackPitch(x)
  return { notes: framesToNotes(frames, opts), mono: monophonyScore(frames) }
}
