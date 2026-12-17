import { parseChord } from '@/midi/chords'
import {
  resolveDegreeToChord,
  type MusicalKey,
  type SectionKind,
} from '@/midi/progressions'

/** Couleur de repère de chaque type de section. */
export const SECTION_COLORS: Record<SectionKind, string> = {
  intro: '#7a9eb5',
  couplet: '#c4a574',
  'pre-refrain': '#b58f7a',
  refrain: '#d47b5a',
  pont: '#9a8fb5',
  break: '#8fbf9a',
  outro: '#a8b57a',
}

/** « C-Am-F-G » ou « I V vi IV » → ['C', 'Am', 'F', 'G']. */
export function parseTokens(raw: string) {
  return raw
    .split(/[-–—|/·,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function tokenToChord(token: string, key: MusicalKey) {
  return resolveDegreeToChord(token, key)
}

/** Accords jouables d'une liste de jetons (les jetons invalides sont ignorés). */
export function tokensToChords(tokens: string[], key: MusicalKey) {
  return tokens.map((t) => resolveDegreeToChord(t, key)).filter((c) => c && parseChord(c))
}

export function sameTokens(a: string[], b: string[]) {
  return a.length === b.length && a.every((t, i) => t === b[i])
}

/* ── Rôle d'un accord : ce qu'il fait entendre, pas son nom ───────────── */

export type ChordRole = 'home' | 'open' | 'tension' | 'sad' | 'move' | 'color'

export const ROLE_INFO: Record<ChordRole, { label: string; hint: string; color: string }> = {
  home: { label: 'Maison', hint: 'Repos, on est « chez soi »', color: '#e0883a' },
  open: { label: 'Ouverture', hint: 'On s’éloigne, ça respire', color: '#8aa394' },
  tension: { label: 'Tension', hint: 'Ça veut retomber à la maison', color: '#d1604f' },
  sad: { label: 'Mélancolie', hint: 'Doux-amer, émotion', color: '#6f8fc0' },
  move: { label: 'Mouvement', hint: 'Ça avance, ça prépare', color: '#6fb3a8' },
  color: { label: 'Couleur', hint: 'Une surprise, un accent', color: '#a58bc4' },
}

export const ROLE_ORDER: ChordRole[] = ['home', 'open', 'tension', 'sad', 'move', 'color']

export function chordRoot(chord: string) {
  const p = parseChord(chord)
  return p ? ((p.root % 12) + 12) % 12 : null
}

export function chordRole(chord: string, key: MusicalKey): ChordRole {
  const root = chordRoot(chord)
  const tonic = chordRoot(key.tonic)
  if (root === null || tonic === null) return 'color'
  const d = (root - tonic + 12) % 12
  if (d === 0) return 'home'
  if (d === 7) return 'tension'
  if (d === 5) return 'open'
  if (key.mode === 'maj') {
    if (d === 9) return 'sad'
    if (d === 2 || d === 4) return 'move'
  } else {
    if (d === 8 || d === 3) return 'sad'
    if (d === 10 || d === 2) return 'move'
  }
  return 'color'
}

export type Hit = {
  /** début en temps, relatif à la section */
  start: number
  dur: number
  chord: string
  token: string
  /** index du jeton dans la section (pour régler sa durée) */
  ti: number
}

/**
 * Les « coups » d'accord d'une section : exactement ce que l'envoi dans l'arrangement jouera.
 * Si `beats` est donné, chaque accord dure ce qu'on a réglé et la suite se répète ; sinon c'est le rythme global.
 */
export function sectionHits(
  tokens: string[],
  beats: number[] | undefined,
  key: MusicalKey,
  pattern: number[],
  sectionBeats: number,
  beatsPerBar: number,
): Hit[] {
  const pairs = tokens
    .map((token, ti) => ({ token, ti, chord: resolveDegreeToChord(token, key) }))
    .filter((p) => p.chord && parseChord(p.chord))
  const hits: Hit[] = []
  if (!pairs.length) return hits
  let t = 0
  let guard = 0
  if (beats && beats.length) {
    while (t < sectionBeats - 0.001 && guard++ < 512) {
      for (const p of pairs) {
        if (t >= sectionBeats - 0.001) break
        const d = Math.max(0.25, beats[p.ti] ?? beatsPerBar)
        hits.push({ start: t, dur: Math.min(d, sectionBeats - t), chord: p.chord, token: p.token, ti: p.ti })
        t += d
      }
    }
    return hits
  }
  // Rythme automatique : la progression est TOUJOURS jouée en entier et dans l'ordre.
  // Chaque accord occupe une mesure (ou moins si la section est trop courte pour les contenir tous) ;
  // le rythme choisi décide seulement comment l'accord est frappé à l'intérieur de sa durée.
  const slots = pattern.filter((b) => b > 0)
  const cycle = slots.length ? slots : [beatsPerBar]
  const perChord = Math.min(beatsPerBar, sectionBeats / pairs.length)
  let k = 0
  while (t < sectionBeats - 0.001 && guard++ < 512) {
    const pair = pairs[k % pairs.length]
    const span = Math.min(perChord, sectionBeats - t)
    let u = 0
    let inner = 0
    while (u < span - 0.001 && inner++ < 256) {
      for (const cell of cycle) {
        if (u >= span - 0.001) break
        const d = Math.min(cell, span - u)
        hits.push({ start: t + u, dur: d, chord: pair.chord, token: pair.token, ti: pair.ti })
        u += cell
      }
    }
    t += perChord
    k++
  }
  return hits
}

/** Durées (par jeton) équivalentes au rythme global actuel : point de départ pour régler à la main. */
export function beatsFromPattern(
  tokens: string[],
  key: MusicalKey,
  pattern: number[],
  beatsPerBar: number,
): number[] {
  const out = tokens.map(() => 0)
  const total = pattern.filter((b) => b > 0).reduce((a, b) => a + b, 0) || beatsPerBar
  for (const h of sectionHits(tokens, undefined, key, pattern, total, beatsPerBar)) out[h.ti] += h.dur
  return out.map((d) => (d > 0 ? Math.round(d * 4) / 4 : beatsPerBar))
}

/** Hauteurs (MIDI) d'un accord, pour le mini-dessin de ses notes. */
export function chordPitches(chord: string) {
  return parseChord(chord, 3)?.pitches ?? []
}
