/**
 * « Les oreilles » de Loutone : mesure un rendu (volume, crêtes, équilibre des fréquences, stéréo,
 * évolution mesure par mesure) et relève ce qui cloche piste par piste. Tout est local et hors ligne.
 */
import type { Project, Track } from '@/types/project'
import { mixOf } from '@/types/project'
import { renderProject } from './export'

export const BAND_EDGES = [20, 60, 250, 500, 2000, 6000, 16000]
export const BAND_NAMES = ['sub', 'basses', 'bas-médiums', 'médiums', 'haut-médiums', 'aigus']

/** Équilibre spectral « de référence » d'un mix polyvalent, en dB d'énergie de bande relativement aux médiums. */
export const REF_BALANCE = [4, 8, 3, 0, -6, -14]

/** Équilibres attendus selon le style : un lo-fi sombre n'a pas besoin d'aigus, une house en veut. */
export const STYLE_BALANCE: Record<string, number[]> = {
  flat: REF_BALANCE,
  lofi: [4, 9, 7, 0, -12, -26],
  warm: [5, 9, 5, 0, -8, -18],
  dark: [4, 8, 5, 0, -10, -22],
  bright: [3, 6, 2, 0, -4, -9],
  bass: [9, 11, 3, 0, -8, -16],
  soft: [3, 7, 4, 0, -9, -19],
}

export type BufferStats = {
  seconds: number
  peakDb: number
  rmsDb: number
  /** RMS sur les passages où le son est présent (ignore les silences) */
  activeRmsDb: number
  lufs: number
  lra: number
  crest: number
  clipped: number
  /** énergie par bande, en dB relatifs aux médiums */
  balance: number[]
  /** part d'énergie par bande (0–1) */
  share: number[]
  corr: number
  /** rapport côté/centre en dB (−∞ = mono pur) */
  sideDb: number
  barDb: number[]
  silent: boolean
}

const dbOf = (x: number) => 10 * Math.log10(Math.max(x, 1e-12))

// ───────── FFT ─────────
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k]
        const ui = im[i + k]
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr
        re[i + k] = ur + vr
        im[i + k] = ui + vi
        re[i + k + len / 2] = ur - vr
        im[i + k + len / 2] = ui - vi
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
}

/** Énergie par bande (méthode de Welch, au plus ~300 fenêtres réparties sur le morceau). */
export function bandEnergy(mono: Float32Array, rate: number): number[] {
  const N = 4096
  const win = new Float64Array(N)
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))
  const edges = BAND_EDGES.map((f) => Math.round((f * N) / rate))
  const out = new Array(BAND_NAMES.length).fill(0)
  const frames = Math.max(1, Math.floor((mono.length - N) / (N / 2)))
  const stride = Math.max(1, Math.floor(frames / 300))
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  let used = 0
  for (let f = 0; f < frames; f += stride) {
    const off = f * (N / 2)
    let e = 0
    for (let i = 0; i < N; i++) {
      const v = (mono[off + i] ?? 0) * win[i]
      re[i] = v
      im[i] = 0
      e += v * v
    }
    if (e < 1e-6) continue
    fft(re, im)
    for (let b = 0; b < BAND_NAMES.length; b++) {
      let sum = 0
      for (let k = Math.max(1, edges[b]); k < edges[b + 1]; k++) sum += re[k] * re[k] + im[k] * im[k]
      out[b] += sum
    }
    used++
  }
  return used ? out.map((v) => v / used) : out
}

// ───────── Loudness (ITU-R BS.1770 / EBU R128) ─────────
type Biquad = { b: [number, number, number]; a: [number, number] }

function kFilters(rate: number): Biquad[] {
  const f0 = 1681.974450955533
  const G = 3.999843853973347
  const Q = 0.7071752369554196
  let K = Math.tan((Math.PI * f0) / rate)
  const Vh = Math.pow(10, G / 20)
  const Vb = Math.pow(Vh, 0.4996667741545416)
  let a0 = 1 + K / Q + K * K
  const shelf: Biquad = {
    b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0],
  }
  const f1 = 38.13547087602444
  const Q1 = 0.5003270373238773
  K = Math.tan((Math.PI * f1) / rate)
  a0 = 1 + K / Q1 + K * K
  const hp: Biquad = { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / Q1 + K * K) / a0] }
  return [shelf, hp]
}

function filt(x: Float32Array, f: Biquad) {
  const y = new Float32Array(x.length)
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = f.b[0] * x[i] + f.b[1] * x1 + f.b[2] * x2 - f.a[0] * y1 - f.a[1] * y2
    y[i] = v
    x2 = x1
    x1 = x[i]
    y2 = y1
    y1 = v
  }
  return y
}

function loudness(chans: Float32Array[], rate: number) {
  const ks = kFilters(rate)
  const w = chans.map((c) => filt(filt(c, ks[0]), ks[1]))
  const block = Math.round(0.4 * rate)
  const hop = Math.round(0.1 * rate)
  const ms: number[] = []
  for (let s = 0; s + block <= w[0].length; s += hop) {
    let sum = 0
    for (const c of w) {
      let e = 0
      for (let i = s; i < s + block; i++) e += c[i] * c[i]
      sum += e / block
    }
    ms.push(sum)
  }
  const lk = (x: number) => -0.691 + dbOf(x)
  const gated = ms.filter((x) => lk(x) > -70)
  if (!gated.length) return { lufs: -70, lra: 0 }
  const rel = lk(gated.reduce((a, b) => a + b, 0) / gated.length) - 10
  const pass = gated.filter((x) => lk(x) > rel)
  const lufs = pass.length ? lk(pass.reduce((a, b) => a + b, 0) / pass.length) : -70
  // courte durée (3 s) pour l'étendue de dynamique
  const st: number[] = []
  const per = 30
  for (let i = 0; i + per <= ms.length; i += 10) {
    const m = ms.slice(i, i + per).reduce((a, b) => a + b, 0) / per
    if (lk(m) > -70) st.push(lk(m))
  }
  let lra = 0
  if (st.length > 2) {
    const mean = dbOf(st.reduce((a, b) => a + Math.pow(10, b / 10), 0) / st.length) - 20
    const kept = st.filter((x) => x > mean).sort((a, b) => a - b)
    if (kept.length > 2) lra = kept[Math.floor(kept.length * 0.95)] - kept[Math.floor(kept.length * 0.1)]
  }
  return { lufs, lra }
}

export function analyzeBuffer(buf: AudioBuffer, opts: { bpm?: number; beatsPerBar?: number } = {}): BufferStats {
  const rate = buf.sampleRate
  const L = buf.getChannelData(0)
  const R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L
  const n = L.length
  let peak = 0
  let sumSq = 0
  let clipped = 0
  let lr = 0
  let ll = 0
  let rr = 0
  let side = 0
  let mid = 0
  const mono = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const l = L[i]
    const r = R[i]
    const a = Math.max(Math.abs(l), Math.abs(r))
    if (a > peak) peak = a
    if (a >= 0.999) clipped++
    sumSq += (l * l + r * r) / 2
    lr += l * r
    ll += l * l
    rr += r * r
    const m = (l + r) / 2
    const s = (l - r) / 2
    mid += m * m
    side += s * s
    mono[i] = m
  }
  const rms = sumSq / Math.max(1, n)
  // RMS actif : fenêtres de 100 ms plus fortes que −55 dBFS
  const win = Math.round(rate * 0.1)
  let actSum = 0
  let actN = 0
  for (let s = 0; s + win <= n; s += win) {
    let e = 0
    for (let i = s; i < s + win; i++) e += (L[i] * L[i] + R[i] * R[i]) / 2
    e /= win
    if (dbOf(e) > -55) {
      actSum += e
      actN++
    }
  }
  const energy = bandEnergy(mono, rate)
  const total = energy.reduce((a, b) => a + b, 0)
  const mids = Math.max(energy[3], 1e-18)
  const ld = loudness(buf.numberOfChannels > 1 ? [L, R] : [L], rate)
  const bpm = opts.bpm ?? 0
  const barDb: number[] = []
  if (bpm > 0) {
    const bar = Math.round(((opts.beatsPerBar ?? 4) * 60 * rate) / bpm)
    for (let s = 0; s + bar <= n; s += bar) {
      let e = 0
      for (let i = s; i < s + bar; i++) e += (L[i] * L[i] + R[i] * R[i]) / 2
      barDb.push(dbOf(e / bar))
    }
  }
  return {
    seconds: n / rate,
    peakDb: dbOf(peak * peak),
    rmsDb: dbOf(rms),
    activeRmsDb: actN ? dbOf(actSum / actN) : -120,
    lufs: ld.lufs,
    lra: ld.lra,
    crest: dbOf(peak * peak) - dbOf(rms),
    clipped,
    balance: energy.map((e) => dbOf(e / mids)),
    share: energy.map((e) => (total > 0 ? e / total : 0)),
    corr: ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 1,
    sideDb: mid > 0 ? dbOf(side / mid) : -120,
    barDb,
    silent: dbOf(rms) < -70,
  }
}

// ───────── Rapport sur le projet ─────────

export type Severity = 'alerte' | 'conseil' | 'ok'
export type Finding = { level: Severity; text: string; fix?: string }

export type RoleKind = 'drums' | 'bass' | 'chords' | 'pad' | 'lead' | 'melody' | 'vocal' | 'fx' | 'texture' | 'other'

/** Niveau visé de chaque rôle (RMS actif de la piste, en dB relatifs au volume global LUFS). */
export const ROLE_TARGET: Record<RoleKind, number> = {
  drums: -4,
  bass: -5,
  chords: -9,
  pad: -13,
  lead: -7,
  melody: -7,
  vocal: -4,
  fx: -15,
  texture: -24,
  other: -9,
}

export function roleOf(track: Track): RoleKind {
  const r = track.role as RoleKind | undefined
  if (r && r in ROLE_TARGET) return r
  const id = track.instrumentId ?? ''
  if (id.startsWith('drums')) return 'drums'
  if (id.startsWith('bass')) return 'bass'
  if (id.startsWith('pads')) return 'pad'
  if (id.startsWith('tex-')) return 'texture'
  if (id.startsWith('fx-')) return 'fx'
  if (id.startsWith('lead') || id.startsWith('guitar-lead')) return 'lead'
  if (id.startsWith('strings')) return 'pad'
  return track.type === 'audio' ? 'other' : 'chords'
}

export type TrackReport = { track: Track; role: RoleKind; stats: BufferStats }

export type MixReport = {
  /** fenêtre réellement mesurée (mesures, à partir de 1) */
  window: { fromBar: number; bars: number; totalBars: number }
  /** énergie de chaque mesure du morceau, estimée d'après les notes (dB) */
  curve: number[]
  master: BufferStats
  tracks: TrackReport[]
  findings: Finding[]
  bars: number
  bpm: number
  tilt?: number[]
}

const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—')

function spark(values: number[]) {
  if (!values.length) return ''
  const live = values.filter((v) => v > -40)
  const lo = live.length ? Math.min(...live) - 3 : -40
  const hi = Math.max(...values)
  const chars = '▁▂▃▄▅▆▇█'
  return values.map((v) => (v < -70 ? '·' : chars[Math.max(0, Math.min(7, Math.round(((v - lo) / Math.max(1, hi - lo)) * 7)))])).join('')
}

export type AnalyzeOptions = {
  /** longueur de la fenêtre mesurée, en mesures (le rendu hors ligne coûte du temps) */
  bars?: number
  /** première mesure à mesurer ; par défaut, la partie la plus dense du morceau */
  from?: number
  target?: number
  refBalance?: number[]
  onProgress?: (s: string) => void
}

/** Énergie de chaque mesure d'après les notes écrites : gratuit, et suffit à voir la forme du morceau. */
export function energyCurve(project: Project): number[] {
  const bpb = project.timeSignature.numerator
  let end = 0
  for (const t of project.tracks) {
    for (const c of t.midiClips) end = Math.max(end, c.start + c.duration)
    for (const c of t.audioClips) end = Math.max(end, c.start + c.duration)
  }
  const bars = Math.max(1, Math.ceil(end / bpb))
  const e = new Array(bars).fill(0)
  const anySolo = project.tracks.some((t) => t.solo)
  for (const t of project.tracks) {
    if (anySolo ? !t.solo : t.mute) continue
    const w = Math.min(1.5, t.volume) * (roleOf(t) === 'texture' ? 0.15 : 1)
    for (const c of t.midiClips) {
      const loop = Math.max(0.25, c.loopLength > 0 ? c.loopLength : c.duration)
      const iters = Math.ceil(c.duration / loop)
      for (let i = 0; i < iters; i++) {
        for (const n of c.notes) {
          const st = c.start + i * loop + n.start
          if (n.start >= loop || st >= c.start + c.duration) continue
          const bar = Math.floor(st / bpb)
          if (bar >= 0 && bar < bars) e[bar] += Math.pow(n.velocity / 127, 2) * Math.min(2, n.duration + 0.2) * w
        }
      }
    }
    for (const c of t.audioClips) {
      for (let b = Math.floor(c.start / bpb); b < Math.min(bars, Math.ceil((c.start + c.duration) / bpb)); b++) e[b] += 4 * w
    }
  }
  return e.map((v) => dbOf(v / 6 + 1e-4))
}

function densestWindow(curve: number[], bars: number) {
  if (curve.length <= bars) return 0
  const lin = curve.map((d) => Math.pow(10, d / 10))
  let best = 0
  let bestSum = -1
  for (let i = 0; i + bars <= lin.length; i++) {
    let sum = 0
    for (let k = 0; k < bars; k++) sum += lin[i + k]
    if (sum > bestSum) {
      bestSum = sum
      best = i
    }
  }
  return best
}

export async function analyzeProject(project: Project, opts: AnalyzeOptions = {}): Promise<MixReport> {
  const bpb = project.timeSignature.numerator
  const curve = energyCurve(project)
  const len = Math.max(2, Math.round(opts.bars ?? 16))
  const from = opts.from ? Math.max(0, Math.min(curve.length - 1, Math.round(opts.from) - 1)) : densestWindow(curve, len)
  opts.onProgress?.('Rendu du mix…')
  const { master: buf, stems } = await renderProject(project, { stems: true, fromBeat: from * bpb, maxBeats: len * bpb })
  const master = analyzeBuffer(buf, { bpm: project.bpm, beatsPerBar: bpb })
  const tracks: TrackReport[] = []
  for (const st of stems) {
    const track = project.tracks.find((t) => t.id === st.trackId)
    if (!track) continue
    tracks.push({ track, role: roleOf(track), stats: analyzeBuffer(st.buffer, { bpm: project.bpm, beatsPerBar: bpb }) })
  }
  const findings = diagnose(project, master, tracks, curve, opts)
  return {
    window: { fromBar: from + 1, bars: Math.min(len, curve.length - from), totalBars: curve.length },
    curve,
    master,
    tracks,
    findings,
    bars: master.barDb.length,
    bpm: project.bpm,
    tilt: opts.refBalance,
  }
}

function diagnose(project: Project, m: BufferStats, tracks: TrackReport[], curve: number[], opts: AnalyzeOptions): Finding[] {
  const out: Finding[] = []
  const target = opts.target ?? -14
  const ref = opts.refBalance ?? REF_BALANCE
  const mix = mixOf(project)
  if (m.silent) {
    out.push({ level: 'alerte', text: 'Rien ne sonne : le mix est silencieux (pistes muettes, clips vides ?).' })
    return out
  }
  // volume
  if (m.clipped > 0 || m.peakDb > -0.2)
    out.push({ level: 'alerte', text: `Ça écrête (crête ${fmt(m.peakDb)} dBFS, ${m.clipped} échantillons saturés).`, fix: `master volume=${fmt(Math.max(0.3, mix.master.volume * 0.85), 2)}` })
  const dl = m.lufs - target
  if (dl > 3) out.push({ level: 'conseil', text: `Trop fort : ${fmt(m.lufs)} LUFS (visé ${target}).`, fix: `mix auto target=${target}` })
  else if (dl < -4) out.push({ level: 'conseil', text: `Un peu faible : ${fmt(m.lufs)} LUFS (visé ${target}).`, fix: `mix auto target=${target}` })
  else out.push({ level: 'ok', text: `Volume correct : ${fmt(m.lufs)} LUFS.` })
  if (m.crest < 7) out.push({ level: 'conseil', text: `Très compressé (écart crête/moyenne ${fmt(m.crest)} dB) : ça manque de souffle.`, fix: 'master comp=off' })
  else if (m.crest > 20) out.push({ level: 'conseil', text: `Très dynamique (${fmt(m.crest)} dB entre crête et moyenne) : quelques pics dominent, le reste paraît faible.`, fix: 'master comp=on ratio=2.5' })

  // équilibre des fréquences
  const diff = m.balance.map((b, i) => b - ref[i])
  const adv = (i: number, bad: string, fix?: string, thr = 4.5) => {
    if (Math.abs(diff[i]) > thr) out.push({ level: 'conseil', text: bad, fix })
  }
  if (diff[1] > 5 && diff[0] > 3) out.push({ level: 'conseil', text: `Trop de graves (+${fmt((diff[0] + diff[1]) / 2)} dB par rapport à un mix équilibré) : ça va gronder sur petites enceintes.`, fix: 'master eq low=-2' })
  else if (diff[1] < -6) out.push({ level: 'conseil', text: `Manque de basses (${fmt(diff[1])} dB) : le mix sonnera mince.`, fix: 'master eq low=2' })
  adv(2, diff[2] > 0 ? `Zone boueuse : trop d'énergie dans les bas-médiums 250–500 Hz (+${fmt(diff[2])} dB).` : `Les bas-médiums manquent (${fmt(diff[2])} dB) : son creux.`, diff[2] > 0 ? 'master eq mid=-1.5' : undefined)
  adv(4, diff[4] > 0 ? `Agressif : trop de haut-médiums 2–6 kHz (+${fmt(diff[4])} dB).` : `Terne : peu de présence 2–6 kHz (${fmt(diff[4])} dB).`, diff[4] > 0 ? 'master eq high=-1.5' : 'master eq high=2')
  if (diff[5] < -7) out.push({ level: 'conseil', text: `Pas d'aigus (${fmt(diff[5])} dB sous la normale) : son étouffé.`, fix: 'master eq high=2.5' })
  else if (diff[5] > 6) out.push({ level: 'conseil', text: `Trop d'aigus (+${fmt(diff[5])} dB) : ça peut siffler.`, fix: 'master eq high=-2' })

  // stéréo
  if (m.corr < 0.1) out.push({ level: 'alerte', text: `Phase douteuse (corrélation ${fmt(m.corr, 2)}) : le mix s'effondrera en mono.` })
  if (m.sideDb < -24) out.push({ level: 'conseil', text: 'Image quasi mono : pas de largeur.', fix: 'master width=1.2' })

  // pistes
  const lufs = m.lufs
  const active = tracks.filter((t) => !t.stats.silent)
  for (const t of tracks) {
    if (t.stats.silent && (t.track.midiClips.length || t.track.audioClips.length))
      out.push({ level: 'conseil', text: `« ${t.track.name} » ne produit aucun son (clips vides, volume à 0 ?).` })
  }
  for (const t of active) {
    const rel = t.stats.activeRmsDb - lufs
    const want = ROLE_TARGET[t.role]
    const d = rel - want
    const id = slugOf(t.track.name)
    if (d > 6) out.push({ level: 'conseil', text: `« ${t.track.name} » (${t.role}) est trop présent : ${fmt(d)} dB au-dessus de sa place habituelle.`, fix: `mix ${id} vol=${fmt(Math.max(0.05, t.track.volume * Math.pow(10, -d / 20)), 2)}` })
    else if (d < -7) out.push({ level: 'conseil', text: `« ${t.track.name} » (${t.role}) est noyé : ${fmt(-d)} dB sous sa place habituelle.`, fix: `mix ${id} vol=${fmt(Math.min(1.5, t.track.volume * Math.pow(10, -d / 20)), 2)}` })
  }
  // masquage dans les graves et bas-médiums
  const share = (t: TrackReport, band: number) => t.stats.share[band] * Math.pow(10, t.stats.activeRmsDb / 10)
  for (const [band, label, thr] of [[1, 'les basses (60–250 Hz)', 0.3], [2, 'les bas-médiums (250–500 Hz)', 0.22]] as const) {
    const tot = active.reduce((a, t) => a + share(t, band), 0)
    if (tot <= 0) continue
    const heavy = active.filter((t) => share(t, band) / tot > thr)
    if (heavy.length >= (band === 1 ? 2 : 3)) {
      const names = heavy.map((t) => `« ${t.track.name} »`).join(', ')
      const pad = heavy.find((t) => ['pad', 'chords', 'melody', 'lead'].includes(t.role))
      out.push({
        level: 'conseil',
        text: `${names} se disputent ${label} : le mix manque de clarté.`,
        fix: pad ? `# ${pad.track.name} : dégager le bas\nrole ${slugOf(pad.track.name)} ${pad.role}` : undefined,
      })
    }
  }
  const kick = active.find((t) => t.role === 'drums')
  const bass = active.find((t) => t.role === 'bass')
  if (kick && bass && !bass.track.duck)
    out.push({ level: 'conseil', text: 'La basse et la grosse caisse tapent au même endroit sans se laisser la place.', fix: `duck ${slugOf(bass.track.name)} ${slugOf(kick.track.name)} amount=0.5` })

  // évolution (sur tout le morceau, d'après les notes)
  const bars = curve
  if (bars.length >= 8) {
    const live = bars.filter((v) => v > -30)
    const mean = live.reduce((a, b) => a + b, 0) / Math.max(1, live.length)
    const sd = Math.sqrt(live.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, live.length))
    if (sd < 1.5) out.push({ level: 'conseil', text: `Le morceau est plat : l'énergie varie à peine (${fmt(sd)} dB) sur ${bars.length} mesures. Ajoute des montées, des cassures, des sections plus vides.`, fix: 'transition build at=<mesure> bars=2' })
    const holes = bars.map((v, i) => (v < -30 ? i + 1 : 0)).filter(Boolean)
    if (holes.length && holes.length < bars.length)
      out.push({ level: 'conseil', text: `Mesure${holes.length > 1 ? 's' : ''} sans note : ${holes.slice(0, 8).join(', ')} (voulu ?).` })
    for (let i = 1; i < bars.length; i++) {
      if (bars[i] - bars[i - 1] > 9 && bars[i - 1] > -30) {
        out.push({ level: 'conseil', text: `Saut brutal d'énergie à la mesure ${i + 1} : prépare-le avec une montée.`, fix: `transition build at=${i + 1} bars=2` })
        break
      }
    }
  }
  return out
}

export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 14) || 'piste'

export function formatReport(r: MixReport): string {
  const m = r.master
  const lines: string[] = []
  lines.push(`Analyse du mix — mesures ${r.window.fromBar}–${r.window.fromBar + r.window.bars - 1} sur ${r.window.totalBars} (la partie la plus dense ; « listen from=<mesure> bars=<n> » pour une autre)`)
  lines.push(`Volume ${fmt(m.lufs)} LUFS · crête ${fmt(m.peakDb)} dBFS · écart crête/moyenne ${fmt(m.crest)} dB · étendue ${fmt(m.lra)} LU`)
  lines.push(`Stéréo : corrélation ${fmt(m.corr, 2)} · côté/centre ${fmt(m.sideDb, 0)} dB`)
  lines.push('Équilibre (dB, 0 = médiums) : ' + BAND_NAMES.map((n, i) => `${n} ${m.balance[i] >= 0 ? '+' : ''}${fmt(m.balance[i], 0)}`).join(' · '))
  lines.push(`Forme du morceau (énergie des notes, mesure par mesure) : ${spark(r.curve)}`)
  lines.push('Pistes :')
  for (const t of r.tracks) {
    const s = t.stats
    if (s.silent) {
      lines.push(`  ${t.track.name} (${t.role}) : silencieuse`)
      continue
    }
    const top = s.share.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0])[0][1]
    lines.push(`  ${t.track.name} (${t.role}) : ${fmt(s.activeRmsDb - m.lufs)} dB vs mix · surtout ${BAND_NAMES[top]} · crête ${fmt(s.peakDb)}`)
  }
  lines.push('Diagnostic :')
  for (const f of r.findings) {
    lines.push(`  ${f.level === 'ok' ? '✓' : f.level === 'alerte' ? '✗' : '•'} ${f.text}`)
    if (f.fix) lines.push(`      → ${f.fix.replace(/\n/g, ' ; ')}`)
  }
  return lines.join('\n')
}
