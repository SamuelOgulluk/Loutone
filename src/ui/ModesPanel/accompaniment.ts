import { parseChord } from '@/midi/chords'
import type { MusicalKey } from '@/midi/progressions'
import { sectionHits, type Hit } from './modesShared'

/** Un style d'accompagnement transforme chaque accord (sa durée) en notes jouées. */
export type StyleId =
  | 'groove'
  | 'hold'
  | 'pulse'
  | 'offbeat'
  | 'arp-up'
  | 'arp-down'
  | 'arp-wave'
  | 'alberti'
  | 'ballad'
  | 'pop'
  | 'waltz'
  | 'strum'
  | 'bossa'

export type BassId = 'off' | 'whole' | 'pulse' | 'fifth' | 'sync'

export type AccompSettings = {
  style: StyleId
  bass: BassId
  voicing: 'close' | 'open'
  /** décalage d'octaves des accords (-1, 0, +1) */
  octave: number
  feel: 'soft' | 'normal' | 'strong'
  swing: boolean
  humanize: boolean
}

export const DEFAULT_ACCOMP: AccompSettings = {
  style: 'groove',
  bass: 'off',
  voicing: 'close',
  octave: 0,
  feel: 'normal',
  swing: false,
  humanize: true,
}

export const STYLES: { id: StyleId; label: string; feel: string }[] = [
  { id: 'groove', label: 'Rythme choisi', feel: 'Selon l’étape 2' },
  { id: 'hold', label: 'Tenue', feel: 'Accords longs, planant' },
  { id: 'pulse', label: 'Pulsation', feel: 'Croches régulières' },
  { id: 'offbeat', label: 'Contretemps', feel: 'Reggae, skank' },
  { id: 'arp-up', label: 'Arpège montant', feel: 'Note par note, ↑' },
  { id: 'arp-down', label: 'Arpège descendant', feel: 'Note par note, ↓' },
  { id: 'arp-wave', label: 'Arpège va-et-vient', feel: '↑↓ fluide' },
  { id: 'alberti', label: 'Alberti', feel: 'Classique, léger' },
  { id: 'ballad', label: 'Ballade', feel: 'Basse + accords posés' },
  { id: 'pop', label: 'Pop piano', feel: 'Basse + syncopes' },
  { id: 'waltz', label: 'Valse', feel: 'Basse, accord, accord' },
  { id: 'strum', label: 'Strum', feel: 'Gratté de guitare' },
  { id: 'bossa', label: 'Bossa', feel: 'Syncopé latin' },
]

export const BASSES: { id: BassId; label: string; feel: string }[] = [
  { id: 'off', label: 'Sans basse', feel: 'Seulement les accords' },
  { id: 'whole', label: 'Racines tenues', feel: 'Une note par accord' },
  { id: 'pulse', label: 'Pulsation', feel: 'Une note par temps' },
  { id: 'fifth', label: 'Racine + quinte', feel: 'Alterne grave / quinte' },
  { id: 'sync', label: 'Syncopée', feel: 'Anticipe les temps' },
]

export type AccompNote = {
  pitch: number
  start: number
  duration: number
  velocity: number
  layer: 'chords' | 'bass' | 'melody'
}

/** Aléa déterministe : l'aperçu, l'affichage et l'envoi donnent exactement les mêmes notes. */
function noise(n: number) {
  const x = Math.sin(n * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

export type Span = { start: number; dur: number; chord: string }

/** Les accords (un par bloc), sans les re-frappes du rythme. */
export function chordSpans(hits: Hit[]): Span[] {
  const out: Span[] = []
  let lastTi = -1
  for (const h of hits) {
    const last = out[out.length - 1]
    if (last && lastTi === h.ti && Math.abs(last.start + last.dur - h.start) < 0.001) last.dur += h.dur
    else out.push({ start: h.start, dur: h.dur, chord: h.chord })
    lastTi = h.ti
  }
  return out
}

const FEEL_VEL = { soft: 66, normal: 84, strong: 102 } as const

function voicingOf(chord: string, s: AccompSettings): number[] {
  const parsed = parseChord(chord, 3)
  if (!parsed) return []
  let p = [...parsed.pitches].sort((a, b) => a - b)
  if (s.voicing === 'open') p = p.map((x, i) => (i % 2 === 1 ? x + 12 : x)).sort((a, b) => a - b)
  return p.map((x) => x + 12 * s.octave)
}

function bassPitch(chord: string) {
  const root = parseChord(chord, 2)?.root
  if (root === undefined) return null
  return root > 43 ? root - 12 : root
}

type Ctx = { dur: number; pitches: number[]; bass: number | null; vel: number; bpb: number }
type Ev = { t: number; d: number; pitches: number[]; vel?: number; strum?: boolean; low?: boolean }

const range = (from: number, to: number, step: number) => {
  const out: number[] = []
  for (let t = from; t < to - 0.001; t += step) out.push(t)
  return out
}

function patternFor(style: StyleId, c: Ctx): Ev[] {
  const { dur, pitches: p, bass, bpb } = c
  const low = bass !== null ? [bass] : []
  const top = p[p.length - 1]
  const ev: Ev[] = []
  const stepNotes = (seq: number[], step: number, d = step * 0.95) =>
    range(0, dur, step).forEach((t, i) => ev.push({ t, d, pitches: [seq[i % seq.length]], vel: i % 4 === 0 ? 8 : 0 }))
  switch (style) {
    case 'hold':
      ev.push({ t: 0, d: dur * 0.98, pitches: p })
      break
    case 'pulse':
      range(0, dur, 0.5).forEach((t, i) => ev.push({ t, d: 0.45, pitches: p, vel: i % 2 === 0 ? 6 : -6 }))
      break
    case 'offbeat':
      range(0.5, dur, 1).forEach((t) => ev.push({ t, d: 0.3, pitches: p }))
      break
    case 'arp-up':
      stepNotes([...p, ...p.slice(1, -1).map((x) => x + 12)].slice(0, Math.max(p.length, 4)), 0.5)
      break
    case 'arp-down':
      stepNotes([...p].reverse(), 0.5)
      break
    case 'arp-wave': {
      const up = p
      const down = [...p].slice(1, -1).reverse()
      stepNotes([...up, ...down], 0.5)
      break
    }
    case 'alberti': {
      const [a, b = a, d3 = b] = [p[0], p[1], p[2]]
      stepNotes([a, d3, b, d3], 0.5, 0.48)
      break
    }
    case 'ballad':
      ev.push({ t: 0, d: Math.min(dur, bpb * 0.5) * 0.98, pitches: low, low: true, vel: 4 })
      for (const t of range(0, dur, bpb / 2)) ev.push({ t, d: bpb / 2 * 0.95, pitches: p, vel: t === 0 ? 4 : -6 })
      break
    case 'pop':
      for (const t of range(0, dur, bpb)) {
        ev.push({ t, d: 1.4, pitches: low, low: true, vel: 6 })
        ev.push({ t, d: 1.2, pitches: p, vel: 2 })
        if (t + 1.5 < dur) ev.push({ t: t + 1.5, d: 0.9, pitches: p, vel: -4 })
        if (t + 2.5 < dur) ev.push({ t: t + 2.5, d: 0.9, pitches: p, vel: -2 })
        if (t + 3 + 0.5 < dur) ev.push({ t: t + 3.5, d: 0.45, pitches: low, low: true, vel: -8 })
      }
      break
    case 'waltz':
      for (const t of range(0, dur, 3)) {
        ev.push({ t, d: 0.95, pitches: low, low: true, vel: 6 })
        if (t + 1 < dur) ev.push({ t: t + 1, d: 0.9, pitches: p, vel: -4 })
        if (t + 2 < dur) ev.push({ t: t + 2, d: 0.9, pitches: p, vel: -4 })
      }
      break
    case 'strum':
      for (const t of range(0, dur, bpb)) {
        for (const o of [0, 1.5, 2, 3.5]) {
          if (t + o < dur) ev.push({ t: t + o, d: o === 2 ? 1.4 : 0.9, pitches: o % 1 ? [...p].reverse() : p, strum: true, vel: o === 0 ? 6 : -2 })
        }
      }
      break
    case 'bossa':
      for (const t of range(0, dur, bpb)) {
        ev.push({ t, d: 1.4, pitches: low, low: true, vel: 4 })
        if (t + 2 < dur) ev.push({ t: t + 2, d: 1.4, pitches: low.map((x) => x + 7), low: true, vel: -2 })
        for (const o of [0.5, 1.5, 3]) if (t + o < dur) ev.push({ t: t + o, d: 0.7, pitches: p, vel: -6 })
      }
      break
    default:
      ev.push({ t: 0, d: dur * 0.95, pitches: p })
  }
  void top
  return ev
}

function bassLine(id: BassId, bass: number, dur: number, bpb: number): Ev[] {
  const ev: Ev[] = []
  switch (id) {
    case 'whole':
      ev.push({ t: 0, d: dur * 0.97, pitches: [bass], vel: 6 })
      break
    case 'pulse':
      range(0, dur, 1).forEach((t, i) => ev.push({ t, d: 0.9, pitches: [bass], vel: i % 4 === 0 ? 8 : 0 }))
      break
    case 'fifth':
      range(0, dur, 2).forEach((t, i) => ev.push({ t, d: 1.9, pitches: [bass + (i % 2 ? 7 : 0)], vel: i % 2 ? 0 : 6 }))
      break
    case 'sync':
      for (const t of range(0, dur, bpb)) {
        for (const [o, d] of [[0, 1.4], [1.5, 1], [2.5, 0.9], [3.5, 0.5]] as const) if (t + o < dur) ev.push({ t: t + o, d, pitches: [o === 2.5 ? bass + 7 : bass], vel: o === 0 ? 8 : -2 })
      }
      break
    default:
      break
  }
  return ev
}

/** Les notes d'une section, prêtes à jouer / afficher / envoyer dans l'arrangement. */
export function accompanimentForSection(
  tokens: string[],
  customBeats: number[] | undefined,
  styleOverride: StyleId | undefined,
  key: MusicalKey,
  groovePattern: number[],
  sectionBeats: number,
  bpb: number,
  settings: AccompSettings,
): AccompNote[] {
  const style = styleOverride ?? settings.style
  const hits = sectionHits(tokens, customBeats, key, groovePattern, sectionBeats, bpb)
  const base = FEEL_VEL[settings.feel]
  const out: AccompNote[] = []
  const push = (layer: AccompNote['layer'], pitch: number, start: number, duration: number, vel: number, seed: number, strumIdx = 0) => {
    let t = start + strumIdx * 0.03
    let v = vel
    if (settings.swing && Math.abs((start % 1) - 0.5) < 0.01) t += 0.12
    if (settings.humanize) {
      t += (noise(seed) - 0.5) * 0.03
      v += Math.round((noise(seed + 7.7) - 0.5) * 10)
    }
    t = Math.max(0, t)
    if (t >= sectionBeats - 0.001) return
    out.push({
      layer,
      pitch,
      start: t,
      duration: Math.max(0.1, Math.min(duration, sectionBeats - t)),
      velocity: Math.max(30, Math.min(124, v)),
    })
  }

  if (style === 'groove') {
    hits.forEach((h, i) => {
      const p = voicingOf(h.chord, settings)
      p.forEach((pitch, k) => push('chords', pitch, h.start, h.dur * 0.95, base - k * 3, h.start * 31 + k + i))
    })
  } else {
    chordSpans(hits).forEach((span, si) => {
      const p = voicingOf(span.chord, settings)
      if (!p.length) return
      const bass = bassPitch(span.chord)
      const evs = patternFor(style, { dur: span.dur, pitches: p, bass, vel: base, bpb })
      evs.forEach((e, ei) => {
        e.pitches.forEach((pitch, k) => {
          push('chords', pitch, span.start + e.t, e.d, base + (e.vel ?? 0) - (e.low ? 0 : k * 2), si * 101 + ei * 7 + k, e.strum ? k : 0)
        })
      })
    })
  }

  if (settings.bass !== 'off') {
    chordSpans(hits).forEach((span, si) => {
      const b = bassPitch(span.chord)
      if (b === null) return
      bassLine(settings.bass, b, span.dur, bpb).forEach((e, ei) => {
        push('bass', e.pitches[0], span.start + e.t, e.d, base + 4 + (e.vel ?? 0), si * 211 + ei * 13 + 5)
      })
    })
  }
  return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
}
