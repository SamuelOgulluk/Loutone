/** Commande « reference » : analyse un morceau de référence et en tire tempo, tonalité, énergie et équilibre. */
import { analyzeBuffer, BAND_NAMES } from '@/audio/analyze'
import { recogniseChords } from '@/audio/chordTrack'
import { reference, type ReferenceInfo } from '@/audio/referenceStore'
import { detectBpm } from '@/sampler/dsp'
import { bufferOfClip, listAudioClips } from '@/sampler/send'
import { useDawStore } from '@/store/useDawStore'
import { useModesStore } from '@/store/useModesStore'
import { useSamplerStore } from '@/store/useSamplerStore'

const NOTE = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
// profils de Krumhansl-Kessler
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

function corr(a: number[], b: number[]) {
  const ma = a.reduce((x, y) => x + y, 0) / 12
  const mb = b.reduce((x, y) => x + y, 0) / 12
  let n = 0
  let da = 0
  let db = 0
  for (let i = 0; i < 12; i++) {
    n += (a[i] - ma) * (b[i] - mb)
    da += (a[i] - ma) ** 2
    db += (b[i] - mb) ** 2
  }
  return n / Math.sqrt(da * db || 1)
}

export function estimateKey(segs: { root: number; quality: string; duration: number }[]) {
  const pc = new Array(12).fill(0)
  for (const s of segs) {
    const minor = /^m(?!aj)/.test(s.quality) || s.quality.startsWith('min') || s.quality.startsWith('dim')
    pc[s.root % 12] += s.duration
    pc[(s.root + (minor ? 3 : 4)) % 12] += s.duration * 0.8
    pc[(s.root + 7) % 12] += s.duration * 0.6
  }
  let best = { tonic: 'C', mode: 'maj' as 'maj' | 'min', r: -2 }
  for (let k = 0; k < 12; k++) {
    const rot = (p: number[]) => p.map((_, i) => p[(i + k) % 12])
    for (const [mode, prof] of [['maj', MAJ], ['min', MIN]] as const) {
      const r = corr(pc, rot(prof))
      if (r > best.r) best = { tonic: NOTE[k], mode, r }
    }
  }
  return best
}

export async function runReferenceTool(a: string[], o: Record<string, string>): Promise<string> {
  const verb = (a[0] ?? '').toLowerCase()
  if (verb === 'clear') {
    reference.balance = null
    reference.lufs = null
    reference.info = null
    return 'Référence retirée'
  }
  if (verb === 'apply') {
    const info = reference.info
    if (!info) throw new Error('reference apply : aucune référence analysée (reference sampler | reference clip <nom>)')
    const out: string[] = []
    if (info.bpm) {
      useDawStore.getState().setBpm(Math.round(info.bpm))
      out.push(`tempo ${Math.round(info.bpm)}`)
    }
    if (info.key) {
      useModesStore.getState().setKey(info.key)
      out.push(`tonalité ${info.key.tonic} ${info.key.mode === 'maj' ? 'majeur' : 'mineur'}`)
    }
    return out.length ? `Réglé d'après la référence : ${out.join(', ')}. « listen » compare désormais ton mix à son équilibre et à son volume (${info.lufs.toFixed(1)} LUFS).` : 'Rien à appliquer'
  }
  let name = ''
  let buf: AudioBuffer | null = null
  if (verb === 'sampler' || !verb) {
    const s = useSamplerStore.getState()
    if (!s.buffer) throw new Error('reference sampler : charge d’abord le morceau de référence dans le Sampler (ou : reference clip <nom d’un clip audio>)')
    buf = s.buffer
    name = s.name
  } else if (verb === 'clip') {
    const q = a.slice(1).join(' ').toLowerCase()
    const refs = listAudioClips()
    const ref = refs.find((r) => r.label.toLowerCase().includes(q))
    if (!ref) throw new Error(`reference clip : aucun clip audio ne correspond à « ${q} »${refs.length ? ` (${refs.map((r) => r.label).join(' ; ')})` : ''}`)
    const got = bufferOfClip(ref)
    if (!got) throw new Error('clip introuvable')
    buf = got.buffer
    name = got.name
  } else {
    throw new Error('reference : sampler | clip <nom> | apply | clear')
  }
  const bpb = useDawStore.getState().project.timeSignature.numerator
  const bpmGuess = detectBpm(buf)
  const bpm = bpmGuess && bpmGuess.confidence > 0.25 ? bpmGuess.bpm : null
  const stats = analyzeBuffer(buf, { bpm: bpm ?? 100, beatsPerBar: bpb })
  const chords = await recogniseChords(buf)
  const key = chords.segments.length ? estimateKey(chords.segments) : null
  const info: ReferenceInfo = {
    name,
    bpm,
    key: key && key.r > 0.4 ? { tonic: key.tonic, mode: key.mode } : null,
    lufs: stats.lufs,
    crest: stats.crest,
    balance: stats.balance,
    barDb: stats.barDb,
    seconds: stats.seconds,
    chords: chords.segments.slice(0, 64).map((c) => ({ name: c.name, start: c.start, duration: c.duration })),
  }
  reference.info = info
  reference.balance = stats.balance
  reference.lufs = stats.lufs
  const lines = [
    `Référence « ${name} » (${stats.seconds.toFixed(0)} s)`,
    `Tempo ${bpm ? `≈ ${bpm.toFixed(0)} BPM` : 'incertain'} · tonalité ${info.key ? `${info.key.tonic} ${info.key.mode === 'maj' ? 'majeur' : 'mineur'}` : 'incertaine'} · ${stats.lufs.toFixed(1)} LUFS · écart crête/moyenne ${stats.crest.toFixed(1)} dB`,
    'Équilibre : ' + BAND_NAMES.map((n, i) => `${n} ${stats.balance[i] >= 0 ? '+' : ''}${stats.balance[i].toFixed(0)}`).join(' · '),
  ]
  if (info.chords.length) {
    const uniq = [...new Set(info.chords.map((c) => c.name))].slice(0, 8)
    lines.push(`Accords dominants : ${uniq.join(' ')}`)
  }
  if (stats.barDb.length >= 4) {
    const quarter = Math.ceil(stats.barDb.length / 4)
    const parts = [0, 1, 2, 3].map((i) => {
      const seg = stats.barDb.slice(i * quarter, (i + 1) * quarter)
      return seg.length ? (seg.reduce((x, y) => x + y, 0) / seg.length).toFixed(0) : '—'
    })
    lines.push(`Énergie par quart du morceau (dB) : ${parts.join(' → ')}`)
  }
  lines.push('« reference apply » règle tempo et tonalité ; « listen » compare maintenant ton mix à cette référence.')
  void o
  return lines.join('\n')
}
