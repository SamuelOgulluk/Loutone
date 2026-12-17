import { parseChord } from '@/midi/chords'
import type { MusicalKey } from '@/midi/progressions'
import { sectionHits } from './modesShared'
import { chordSpans, type AccompNote } from './accompaniment'

/** La mélodie est une partie à part : elle s'écrit PAR-DESSUS les accords, sur sa propre piste. */
export type MelodyStyleId = 'sustain' | 'sing' | 'run' | 'hook'

export type MelodySettings = {
  style: MelodyStyleId
  density: 'low' | 'mid' | 'high'
  range: 'low' | 'mid' | 'high'
  instrument: string
  /** change l'idée mélodique sans changer le style */
  seed: number
}

export const DEFAULT_MELODY: MelodySettings = {
  style: 'sing',
  density: 'mid',
  range: 'mid',
  instrument: 'lead-flute',
  seed: 1,
}

export const MELODY_STYLES: { id: MelodyStyleId; label: string; feel: string }[] = [
  { id: 'sustain', label: 'Notes longues', feel: 'Planant, chanté lentement' },
  { id: 'sing', label: 'Chantée', feel: 'Phrase naturelle, comme une voix' },
  { id: 'run', label: 'Notes rapides', feel: 'Fluide, en croches' },
  { id: 'hook', label: 'Accroche', feel: 'Motif qui se répète, entêtant' },
]

export const MELODY_INSTRUMENTS: { id: string; label: string }[] = [
  { id: 'lead', label: 'Saxophone' },
  { id: 'lead-flute', label: 'Flûte' },
  { id: 'strings', label: 'Violon' },
  { id: 'lead-saw', label: 'Trompette' },
  { id: 'lead-pluck', label: 'Harpe' },
  { id: 'piano', label: 'Piano' },
  { id: 'epiano', label: 'Piano électrique' },
  { id: 'guitar-clean', label: 'Guitare' },
]

type Slot = { t: number; d: number }
const S = (...pairs: [number, number][]): Slot[] => pairs.map(([t, d]) => ({ t, d }))

const RHYTHMS: Record<MelodyStyleId, Record<'low' | 'mid' | 'high', Slot[]>> = {
  sustain: {
    low: S([0, 4]),
    mid: S([0, 2], [2, 2]),
    high: S([0, 1], [1, 1], [2, 2]),
  },
  sing: {
    low: S([0, 1.5], [1.5, 0.5], [2, 2]),
    mid: S([0, 1], [1, 0.5], [1.5, 0.5], [2, 1], [3, 1]),
    high: S([0, 0.5], [0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 1], [3, 0.5], [3.5, 0.5]),
  },
  run: {
    low: S([0, 1], [1, 1], [2, 1], [3, 1]),
    mid: S([0, 0.5], [0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 0.5], [2.5, 0.5], [3, 0.5], [3.5, 0.5]),
    high: S([0, 0.5], [0.5, 0.25], [0.75, 0.25], [1, 0.5], [1.5, 0.25], [1.75, 0.25], [2, 0.5], [2.5, 0.25], [2.75, 0.25], [3, 0.5], [3.5, 0.5]),
  },
  hook: {
    low: S([0, 0.75], [0.75, 0.75], [1.5, 2.5]),
    mid: S([0, 0.75], [0.75, 0.75], [1.5, 0.5], [2, 1], [3, 1]),
    high: S([0, 0.5], [0.5, 0.25], [0.75, 0.75], [1.5, 0.5], [2, 0.5], [2.5, 0.5], [3, 1]),
  },
}

const RANGES = { low: [55, 74], mid: [60, 81], high: [67, 88] } as const
const SCALES = { maj: [0, 2, 4, 5, 7, 9, 11], min: [0, 2, 3, 5, 7, 8, 10] } as const
const REST_PROB = { low: 0.22, mid: 0.08, high: 0 } as const

function noise(n: number) {
  const x = Math.sin(n * 78.233) * 43758.5453
  return x - Math.floor(x)
}

function pcOf(name: string) {
  const r = parseChord(name, 3)
  return r ? ((r.root % 12) + 12) % 12 : 0
}

/** Mélodie d'une section : notes de l'accord sur les temps forts, mouvement conjoint ailleurs. */
export function melodyForSection(
  tokens: string[],
  customBeats: number[] | undefined,
  key: MusicalKey,
  groovePattern: number[],
  sectionBeats: number,
  bpb: number,
  settings: MelodySettings,
  sectionIndex: number,
): AccompNote[] {
  const hits = sectionHits(tokens, customBeats, key, groovePattern, sectionBeats, bpb)
  const spans = chordSpans(hits)
  if (!spans.length) return []
  const [lo, hi] = RANGES[settings.range]
  const tonic = pcOf(key.tonic)
  const scale = SCALES[key.mode].map((x) => (x + tonic) % 12)
  const pool: number[] = []
  for (let p = lo; p <= hi; p++) if (scale.includes(p % 12)) pool.push(p)
  if (!pool.length) return []
  const center = Math.round((lo + hi) / 2)
  const nearestIdx = (target: number, allowed?: (p: number) => boolean) => {
    let best = -1
    let bd = Infinity
    pool.forEach((p, i) => {
      if (allowed && !allowed(p)) return
      const d = Math.abs(p - target)
      if (d < bd) {
        bd = d
        best = i
      }
    })
    return best
  }

  const slots = RHYTHMS[settings.style][settings.density]
  const base = settings.seed * 977 + sectionIndex * 131
  const out: AccompNote[] = []
  let cur = nearestIdx(center)

  spans.forEach((span, si) => {
    const tones = new Set((parseChord(span.chord, 3)?.pitches ?? []).map((p) => ((p % 12) + 12) % 12))
    const isTone = (p: number) => tones.has(p % 12)
    const lastSpan = si === spans.length - 1
    // « Accroche » rejoue le même contour à chaque accord : l'aléa ne dépend pas de l'accord
    const spanSeed = settings.style === 'hook' ? 0 : si * 53

    const list: { t: number; d: number }[] = []
    for (let u = 0; u < span.dur - 0.001; u += 4) {
      for (const s of slots) if (u + s.t < span.dur - 0.001) list.push({ t: u + s.t, d: Math.min(s.d, span.dur - u - s.t) })
    }
    list.forEach((slot, k) => {
      const r = noise(base + spanSeed + k * 7 + 1)
      const strong = slot.t % 2 === 0
      const isLast = lastSpan && k === list.length - 1
      if (!strong && !isLast && r < REST_PROB[settings.density]) return

      if (strong || isLast) {
        // temps fort : une note de l'accord, la plus proche de la note précédente
        const i = nearestIdx(pool[cur], isTone)
        if (i >= 0) cur = i
        if (isLast) {
          const root = nearestIdx(pool[cur], (p) => p % 12 === pcOf(span.chord))
          if (root >= 0) cur = root
        }
      } else {
        // temps faible : un pas ou deux dans la gamme, qui revient doucement vers le centre
        const pull = pool[cur] > center + 5 ? -1 : pool[cur] < center - 5 ? 1 : 0
        const choices = [-2, -1, 1, 2, -1, 1, 0]
        let step = choices[Math.floor(noise(base + spanSeed + k * 11 + 3) * choices.length)]
        if (pull !== 0 && noise(base + k * 17 + si) < 0.6) step = pull * Math.abs(step || 1)
        cur = Math.max(0, Math.min(pool.length - 1, cur + step))
      }
      const dur = isLast ? Math.max(slot.d, Math.min(span.dur - slot.t, 3)) : slot.d * 0.92
      out.push({
        layer: 'melody',
        pitch: pool[cur],
        start: span.start + slot.t,
        duration: Math.max(0.15, dur),
        velocity: Math.max(50, Math.min(120, 84 + (strong ? 8 : 0) + Math.round((noise(base + k * 5 + si) - 0.5) * 12))),
      })
    })
  })
  return out.filter((n) => n.start < sectionBeats - 0.001).sort((a, b) => a.start - b.start)
}
