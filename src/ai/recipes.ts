/**
 * Recettes de style : en une commande, un morceau complet (structure, accords, basse, batterie, mélodie,
 * textures, transitions) avec le mixage typique du genre (rôles, envois, sidechain, jeu humain, master).
 * Tout est construit à partir des mêmes briques que la vue Modes, puis mesuré par « listen ».
 */
import { useDawStore } from '@/store/useDawStore'
import { useModesStore, type SongSection } from '@/store/useModesStore'
import { applyRolePreset, FEEL_PRESETS, MASTER_PRESETS, setFeel } from '@/project/mixTools'
import { accompanimentForSection, type AccompNote, type AccompSettings, type BassId, type StyleId } from '@/ui/ModesPanel/accompaniment'
import { melodyForSection, type MelodySettings, type MelodyStyleId } from '@/ui/ModesPanel/melody'
import { getGroove, grooveToCells, type MusicalKey, type SectionKind } from '@/midi/progressions'
import { DRUM_PITCH, type DrumLane } from './parser'
import { runTransitionTool } from './transitions'
import { reference } from '@/audio/referenceStore'
import { uid, type MidiNote, type TrackFeel } from '@/types/project'

type Energy = 1 | 2 | 3 | 4
type Pat = Partial<Record<DrumLane, string>>
type Plan = { kind: SectionKind; bars: number; energy: Energy; prog: 0 | 1 }

type Genre = {
  id: string
  label: string
  blurb: string
  bpm: number
  key: MusicalKey
  /** [couplet, refrain] — progressions en degrés */
  progs: [string[], string[]][]
  kit: string
  drums: [Pat, Pat, Pat, Pat]
  chords: { inst: string; styles: [StyleId, StyleId, StyleId, StyleId]; groove: string; octave?: number; feel?: AccompSettings['feel'] }
  bass?: { inst: string; kind: BassId }
  pad?: { inst: string }
  melody?: { inst: string; style: MelodyStyleId; range?: MelodySettings['range'] }
  textures: string[]
  master: string
  reverbSize: number
  duck: number
  feel: { drums: string; chords: string; bass: string; melody: string }
  /** équilibre spectral attendu (voir STYLE_BALANCE) */
  tone: string
  ghost?: boolean
  build: 'riser' | 'light' | 'none'
}

const P = (kick: string, snare: string, hat: string, more: Pat = {}): Pat => ({ kick, snare, hat, ...more })

const GENRES: Record<string, Genre> = {
  lofi: {
    id: 'lofi',
    tone: 'lofi',
    label: 'Lo-fi chill',
    blurb: 'Boucle poussiéreuse, piano électrique, batterie lâche, craquements de vinyle',
    bpm: 78,
    key: { tonic: 'D', mode: 'min' },
    progs: [
      [['i9', 'iv9', 'bVIImaj7', 'bIIImaj7'], ['bVImaj7', 'bVII7', 'i9', 'i9']],
      [['i7', 'bVImaj7', 'iv7', 'bVII7'], ['bIIImaj7', 'bVImaj7', 'bVII7', 'i7']],
    ],
    kit: 'drums-lofi',
    drums: [
      P('x.......x.......', '', 'o.o.o.o.o.o.o.o.'),
      P('x.....x...x.....', '....x.......x...', 'x.o.x.o.x.o.x.o.'),
      P('x..x..x...x..x..', '....x.......x...', 'xoxoxoxoxoxoxoxo', { rim: '..o...o...o...o.' }),
      P('x..x..x..xx.....', '....X.......X..o', 'xoxoxoxoxoxoxoxo', { rim: '..o...o...o...o.', ohat: '..............o.' }),
    ],
    chords: { inst: 'epiano', styles: ['hold', 'groove', 'groove', 'pop'], groove: 'boom-bap', feel: 'soft' },
    bass: { inst: 'bass', kind: 'sync' },
    pad: { inst: 'pads-warm' },
    melody: { inst: 'lead-flute', style: 'sing', range: 'mid' },
    textures: ['tex-vinyl'],
    master: 'lofi',
    reverbSize: 0.55,
    duck: 0.25,
    feel: { drums: 'lazy', chords: 'human', bass: 'human', melody: 'loose' },
    ghost: true,
    build: 'light',
  },
  hiphop: {
    id: 'hiphop',
    tone: 'warm',
    label: 'Hip-hop boom bap',
    blurb: 'Caisse claire sèche, basse ronde, accords piano saccadés, grain de vinyle',
    bpm: 90,
    key: { tonic: 'A', mode: 'min' },
    progs: [
      [['i', 'bVI', 'bIII', 'bVII'], ['i', 'iv', 'bVI', 'V']],
      [['i7', 'bVII', 'bVI', 'V7'], ['iv7', 'bVII', 'bIIImaj7', 'bVI']],
    ],
    kit: 'drums-hiphop',
    drums: [
      P('x.......x.......', '', 'o.o.o.o.o.o.o.o.'),
      P('x.....x..x......', '....x.......x...', 'x.x.x.x.x.x.x.x.'),
      P('x..x..x..x.x....', '....x.......x..o', 'xoxoxoxoxoxoxoxo'),
      P('x..x..x..x.x..x.', '....X.......X...', 'xoxoxoxoxoxoxoxo', { clap: '....x.......x...', ohat: '..............o.' }),
    ],
    chords: { inst: 'piano', styles: ['hold', 'groove', 'groove', 'groove'], groove: 'boom-bap', feel: 'normal' },
    bass: { inst: 'bass', kind: 'sync' },
    melody: { inst: 'lead-pluck', style: 'hook', range: 'mid' },
    textures: ['tex-vinyl'],
    master: 'warm',
    reverbSize: 0.4,
    duck: 0.3,
    feel: { drums: 'swing', chords: 'human', bass: 'human', melody: 'human' },
    ghost: true,
    build: 'light',
  },
  trap: {
    id: 'trap',
    tone: 'bass',
    label: 'Trap',
    blurb: 'Tempo en demi-temps, 808 profonde, charleys en roulements, nappes froides',
    bpm: 140,
    key: { tonic: 'F', mode: 'min' },
    progs: [
      [['i', 'bVI', 'bIII', 'bVII'], ['i', 'iv', 'bVI', 'bVII']],
      [['i', 'bVII', 'bVI', 'V'], ['bVI', 'bVII', 'i', 'i']],
    ],
    kit: 'drums-808',
    drums: [
      P('x.........x.....', '', 'x...x...x...x...'),
      P('x.........x..x..', '........x.......', 'x.x.x.x.x.x.x.x.'),
      P('x..x......x..x..', '........x.......', 'x.x.xxx.x.x.xxx.', { clap: '........x.......' }),
      P('x..x..x...x..x..', '........X.......', 'XoxoXoxoXoxoXoxx', { clap: '........x.......', ohat: '..............x.' }),
    ],
    chords: { inst: 'epiano', styles: ['hold', 'hold', 'pulse', 'pulse'], groove: 'ronde', octave: 0, feel: 'soft' },
    bass: { inst: 'bass-sub', kind: 'whole' },
    pad: { inst: 'pads' },
    melody: { inst: 'lead-pluck', style: 'hook', range: 'high' },
    textures: [],
    master: 'loud',
    reverbSize: 0.6,
    duck: 0,
    feel: { drums: 'tight', chords: 'tight', bass: 'tight', melody: 'human' },
    build: 'riser',
  },
  house: {
    id: 'house',
    tone: 'flat',
    label: 'House',
    blurb: 'Quatre temps au sol, contretemps de charley, accords en coups, pompage sidechain',
    bpm: 124,
    key: { tonic: 'A', mode: 'min' },
    progs: [
      [['i7', 'bVI', 'bIII', 'bVII'], ['i7', 'bVI', 'bIII', 'bVII']],
      [['i7', 'iv7', 'bVII', 'bIII'], ['bVImaj7', 'bVII', 'i7', 'i7']],
    ],
    kit: 'drums-electro',
    drums: [
      P('x...x...x...x...', '', '..o...o...o...o.'),
      P('x...x...x...x...', '', 'o.o.o.o.o.o.o.o.', { clap: '....x.......x...', ohat: '..x...x...x...x.' }),
      P('x...x...x...x...', '', 'o.oxo.oxo.oxo.ox', { clap: '....x.......x...', ohat: '..x...x...x...x.', rim: '.x..x..x.x..x..x' }),
      P('x...x...x...x...', '', 'oxoxoxoxoxoxoxox', { clap: '....X.......X...', ohat: '..x...x...x...x.', rim: '.x..x..x.x..x..x' }),
    ],
    chords: { inst: 'epiano', styles: ['hold', 'groove', 'groove', 'groove'], groove: 'skip', feel: 'normal' },
    bass: { inst: 'bass-pluck', kind: 'sync' },
    pad: { inst: 'pads-bright' },
    melody: { inst: 'lead-saw', style: 'hook', range: 'mid' },
    textures: [],
    master: 'loud',
    reverbSize: 0.5,
    duck: 0.6,
    feel: { drums: 'tight', chords: 'tight', bass: 'tight', melody: 'tight' },
    build: 'riser',
  },
  pop: {
    id: 'pop',
    tone: 'flat',
    label: 'Pop',
    blurb: 'Piano, basse mélodique, batterie franche, refrain qui s’ouvre',
    bpm: 108,
    key: { tonic: 'C', mode: 'maj' },
    progs: [
      [['vi', 'IV', 'I', 'V'], ['I', 'V', 'vi', 'IV']],
      [['I', 'vi', 'IV', 'V'], ['IV', 'I', 'V', 'vi']],
    ],
    kit: 'drums',
    drums: [
      P('x.......x.......', '', 'x.x.x.x.x.x.x.x.'),
      P('x.......x.x.....', '....x.......x...', 'x.x.x.x.x.x.x.x.'),
      P('x.....x.x.x.....', '....x.......x...', 'xxxxxxxxxxxxxxxx'),
      P('x..x..x.x.x..x..', '....X.......X...', 'xoxoxoxoxoxoxoxo', { ohat: '..............o.' }),
    ],
    chords: { inst: 'piano', styles: ['ballad', 'pop', 'pop', 'pop'], groove: 'noires', feel: 'normal' },
    bass: { inst: 'bass', kind: 'pulse' },
    pad: { inst: 'strings' },
    melody: { inst: 'lead', style: 'sing', range: 'mid' },
    textures: [],
    master: 'clean',
    reverbSize: 0.5,
    duck: 0,
    feel: { drums: 'human', chords: 'human', bass: 'human', melody: 'human' },
    build: 'riser',
  },
  ballad: {
    id: 'ballad',
    tone: 'soft',
    label: 'Ballade',
    blurb: 'Lent et ample : piano, cordes, batterie discrète, mélodie chantée',
    bpm: 68,
    key: { tonic: 'F', mode: 'maj' },
    progs: [
      [['Imaj7', 'iii7', 'vi7', 'IVmaj7'], ['IVmaj7', 'V', 'iii7', 'vi7']],
      [['I', 'V', 'vi', 'iii'], ['IV', 'I', 'V', 'V']],
    ],
    kit: 'drums',
    drums: [
      P('', '', '', {}),
      P('x.......x.......', '', 'o...o...o...o...', { rim: '....o.......o...' }),
      P('x.....x.x.......', '....x.......x...', 'x.x.x.x.x.x.x.x.'),
      P('x.....x.x.x.....', '....x.......x...', 'x.x.x.x.x.x.x.x.', { tom1: '..............x.' }),
    ],
    chords: { inst: 'piano', styles: ['ballad', 'ballad', 'arp-wave', 'pop'], groove: 'ronde', feel: 'soft' },
    bass: { inst: 'bass', kind: 'whole' },
    pad: { inst: 'strings' },
    melody: { inst: 'strings', style: 'sustain', range: 'mid' },
    textures: [],
    master: 'soft',
    reverbSize: 0.7,
    duck: 0,
    feel: { drums: 'human', chords: 'human', bass: 'human', melody: 'lazy' },
    build: 'light',
  },
  rock: {
    id: 'rock',
    tone: 'flat',
    label: 'Rock',
    blurb: 'Guitares grattées, basse en croches, batterie qui pousse',
    bpm: 122,
    key: { tonic: 'E', mode: 'maj' },
    progs: [
      [['I', 'bVII', 'IV', 'I'], ['I', 'V', 'bVII', 'IV']],
      [['I', 'IV', 'V', 'IV'], ['vi', 'IV', 'I', 'V']],
    ],
    kit: 'drums',
    drums: [
      P('x.......x.......', '', 'x.x.x.x.x.x.x.x.'),
      P('x.......x.x.....', '....x.......x...', 'x.x.x.x.x.x.x.x.'),
      P('x.x.....x.x.....', '....x.......x...', 'xxxxxxxxxxxxxxxx'),
      P('x.x...x.x.x...x.', '....X.......X...', 'XxxxXxxxXxxxXxxx', { ohat: '..............o.' }),
    ],
    chords: { inst: 'guitar-crunch', styles: ['strum', 'strum', 'strum', 'strum'], groove: 'noires', feel: 'strong' },
    bass: { inst: 'bass', kind: 'pulse' },
    melody: { inst: 'guitar-lead', style: 'hook', range: 'high' },
    textures: [],
    master: 'loud',
    reverbSize: 0.35,
    duck: 0,
    feel: { drums: 'loose', chords: 'loose', bass: 'human', melody: 'human' },
    build: 'light',
  },
  synthwave: {
    id: 'synthwave',
    tone: 'bright',
    label: 'Synthwave',
    blurb: 'Basse en croches, nappes brillantes, caisse claire large, lead néon',
    bpm: 100,
    key: { tonic: 'A', mode: 'min' },
    progs: [
      [['i', 'bVI', 'bIII', 'bVII'], ['bVI', 'bVII', 'i', 'i']],
      [['i', 'bVII', 'bVI', 'bVII'], ['bVI', 'bIII', 'bVII', 'i']],
    ],
    kit: 'drums-electro',
    drums: [
      P('x...x...x...x...', '', 'x.x.x.x.x.x.x.x.'),
      P('x...x...x...x...', '....x.......x...', 'x.x.x.x.x.x.x.x.', { clap: '....x.......x...' }),
      P('x...x...x..xx...', '....x.......x...', 'xxxxxxxxxxxxxxxx', { clap: '....x.......x...' }),
      P('x...x...x..xx.x.', '....X.......X..x', 'xoxoxoxoxoxoxoxo', { clap: '....x.......x...', tom1: '..............x.' }),
    ],
    chords: { inst: 'pads-bright', styles: ['hold', 'hold', 'pulse', 'pulse'], groove: 'ronde', feel: 'normal' },
    bass: { inst: 'bass-pluck', kind: 'pulse' },
    pad: { inst: 'strings' },
    melody: { inst: 'lead-saw', style: 'hook', range: 'high' },
    textures: [],
    master: 'wide',
    reverbSize: 0.7,
    duck: 0.35,
    feel: { drums: 'tight', chords: 'tight', bass: 'tight', melody: 'human' },
    build: 'riser',
  },
  ambient: {
    id: 'ambient',
    tone: 'dark',
    label: 'Ambient',
    blurb: 'Sans batterie : nappes lentes, drone, pluie, quelques notes de piano',
    bpm: 60,
    key: { tonic: 'D', mode: 'maj' },
    progs: [
      [['Imaj7', 'vi7', 'IVmaj7', 'Vsus4'], ['IVmaj7', 'Imaj7', 'vi7', 'Vsus4']],
      [['Imaj7', 'IVmaj7', 'iii7', 'vi7'], ['IVmaj7', 'Vsus4', 'Imaj7', 'Imaj7']],
    ],
    kit: 'drums',
    drums: [{}, {}, {}, {}],
    chords: { inst: 'pads-warm', styles: ['hold', 'hold', 'hold', 'hold'], groove: 'ronde', feel: 'soft' },
    pad: { inst: 'strings' },
    melody: { inst: 'piano', style: 'sustain', range: 'high' },
    textures: ['tex-rain', 'tex-drone'],
    master: 'wide',
    reverbSize: 0.95,
    duck: 0,
    feel: { drums: 'tight', chords: 'tight', bass: 'tight', melody: 'lazy' },
    build: 'none',
  },
}

const FORMS: Record<string, Plan[]> = {
  short: [
    { kind: 'intro', bars: 4, energy: 1, prog: 0 },
    { kind: 'couplet', bars: 8, energy: 2, prog: 0 },
    { kind: 'refrain', bars: 8, energy: 4, prog: 1 },
    { kind: 'outro', bars: 4, energy: 1, prog: 0 },
  ],
  standard: [
    { kind: 'intro', bars: 4, energy: 1, prog: 0 },
    { kind: 'couplet', bars: 8, energy: 2, prog: 0 },
    { kind: 'refrain', bars: 8, energy: 4, prog: 1 },
    { kind: 'couplet', bars: 8, energy: 3, prog: 0 },
    { kind: 'refrain', bars: 8, energy: 4, prog: 1 },
    { kind: 'outro', bars: 4, energy: 1, prog: 0 },
  ],
  long: [
    { kind: 'intro', bars: 4, energy: 1, prog: 0 },
    { kind: 'couplet', bars: 8, energy: 2, prog: 0 },
    { kind: 'refrain', bars: 8, energy: 4, prog: 1 },
    { kind: 'couplet', bars: 8, energy: 3, prog: 0 },
    { kind: 'refrain', bars: 8, energy: 4, prog: 1 },
    { kind: 'break', bars: 4, energy: 1, prog: 0 },
    { kind: 'refrain', bars: 8, energy: 4, prog: 1 },
    { kind: 'outro', bars: 4, energy: 1, prog: 0 },
  ],
}

const daw = () => useDawStore.getState()

function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

function breathe(notes: AccompNote[], bpb: number, bars: number): AccompNote[] {
  // un souffle à la fin de chaque phrase de 4 mesures : la mélodie respire au lieu de courir sans fin
  const phrase = bpb * 4
  return notes
    .filter((n) => {
      const inPhrase = n.start % phrase
      const lastPhrase = n.start >= (Math.ceil((bars * bpb) / phrase) - 1) * phrase
      return lastPhrase || inPhrase < phrase - 0.75 || inPhrase >= phrase
    })
    .map((n) => {
      const end = n.start + n.duration
      const boundary = (Math.floor(n.start / phrase) + 1) * phrase
      return end > boundary - 0.5 && n.start < boundary - 0.75 ? { ...n, duration: Math.max(0.2, boundary - 0.55 - n.start) } : n
    })
}

function drumNotes(
  genre: Genre,
  energy: Energy,
  bars: number,
  bpb: number,
  rand: () => number,
  fillAtEnd: boolean,
): { pitch: number; start: number; duration: number; velocity: number }[] {
  const out: { pitch: number; start: number; duration: number; velocity: number }[] = []
  const pat = genre.drums[energy - 1]
  if (!Object.keys(pat).length) return out
  const velOf = (c: string) => (c === 'X' ? 122 : c === 'x' ? 98 : c === 'o' ? 56 : 0)
  for (let b = 0; b < bars; b++) {
    const lastBar = b === bars - 1
    const phraseEnd = (b + 1) % 4 === 0
    const fill = energy >= 2 && ((fillAtEnd && lastBar) || (phraseEnd && energy >= 3 && !lastBar && rand() < 0.5))
    // les motifs ont 16 pas = une mesure en 4/4 (pas de 0.25 temps)
    for (const lane of Object.keys(pat) as DrumLane[]) {
      const steps = pat[lane] ?? ''
      for (let i = 0; i < 16; i++) {
        let c = steps[i] ?? '.'
        if (fill && i >= 8 && (lane === 'kick' || lane === 'hat' || lane === 'ohat' || lane === 'clap')) c = lane === 'kick' && i === 8 ? 'x' : '.'
        if (c === '.' || c === '-') continue
        // légères variations de force : la répétition ne sonne pas mécanique
        const v = Math.max(20, Math.min(127, velOf(c) + Math.round((rand() - 0.5) * 10)))
        out.push({ pitch: DRUM_PITCH[lane], start: b * bpb + i * 0.25, duration: 0.2, velocity: v })
      }
    }
    if (fill) {
      // roulement croissant sur les deux derniers temps
      for (let i = 8; i < 16; i++) {
        out.push({ pitch: i < 12 ? DRUM_PITCH.snare : i < 14 ? DRUM_PITCH.tom2 : DRUM_PITCH.tom1, start: b * bpb + i * 0.25, duration: 0.2, velocity: Math.min(120, 58 + (i - 8) * 8) })
      }
    }
    if (genre.ghost && energy >= 2 && !fill) {
      for (let i = 1; i < 16; i += 2) {
        const busy = (pat.snare ?? '')[i] !== undefined && /[xXo]/.test((pat.snare ?? '')[i] ?? '.')
        const kicked = /[xXo]/.test((pat.kick ?? '')[i] ?? '.')
        if (!busy && !kicked && rand() < 0.14) out.push({ pitch: DRUM_PITCH.snare, start: b * bpb + i * 0.25, duration: 0.15, velocity: 34 + Math.round(rand() * 14) })
      }
    }
  }
  return out
}

function parseKey(s: string | undefined, fallback: MusicalKey): MusicalKey {
  if (!s) return fallback
  const m = s.trim().match(/^([A-Ga-g][#b]?)\s*(m|min|minor|mineur|maj|major|majeur)?$/)
  if (!m) throw new Error(`recipe : tonalité « ${s} » illisible (ex. key=Am, key=F# ou key="D minor")`)
  const tonic = m[1][0].toUpperCase() + m[1].slice(1)
  const mode = m[2] ? (/^m(in|inor|ineur)?$/.test(m[2]) ? 'min' : 'maj') : fallback.mode
  return { tonic, mode }
}

function makeTrack(name: string, inst: string, role: string) {
  daw().addBlankTrack('midi', name)
  const id = daw().selection.trackId
  if (!id) throw new Error('impossible de créer une piste')
  daw().assignInstrument(id, inst, name)
  daw().updateTrack(id, { name })
  applyRolePreset(id, role as never)
  return id
}

function putClip(trackId: string, name: string, start: number, duration: number, notes: { pitch: number; start: number; duration: number; velocity: number }[]) {
  const track = daw().project.tracks.find((t) => t.id === trackId)!
  const list: MidiNote[] = notes
    .filter((n) => n.start < duration - 0.001)
    .map((n) => ({ id: uid('note'), pitch: n.pitch, start: n.start, duration: Math.max(0.05, Math.min(n.duration, duration - n.start)), velocity: Math.max(1, Math.min(127, Math.round(n.velocity))) }))
  if (!list.length) return
  daw().addMidiClip(trackId, { name, start, duration, loopLength: duration, notes: list, color: track.color })
}

export function listRecipes() {
  return Object.values(GENRES)
    .map((g) => `  ${g.id.padEnd(10)} ${g.label} — ${g.blurb} (${g.bpm} BPM, ${g.key.tonic} ${g.key.mode === 'min' ? 'mineur' : 'majeur'})`)
    .join('\n')
}

export async function runRecipeTool(a: string[], o: Record<string, string>): Promise<string> {
  const id = (a[0] ?? '').toLowerCase()
  if (!id || id === 'list') return `Recettes disponibles (recipe <nom> [bpm= key= form=short|standard|long seed= keep=on polish=off]) :\n${listRecipes()}`
  const genre = GENRES[id]
  if (!genre) throw new Error(`recipe : recette inconnue « ${id} » (${Object.keys(GENRES).join(', ')})`)

  const bpb = daw().project.timeSignature.numerator
  const seed = Number.isFinite(Number(o.seed)) ? Number(o.seed) : Math.floor(Math.random() * 9999)
  const rand = rng(seed * 7919 + 13)
  const key = parseKey(o.key, genre.key)
  const bpm = Math.max(40, Math.min(220, Number(o.bpm) || genre.bpm))
  const form = FORMS[o.form ?? 'standard']
  if (!form) throw new Error('recipe : form=short, standard ou long')
  const progPair = genre.progs[seed % genre.progs.length]

  if (o.keep !== 'on') for (const t of [...daw().project.tracks]) daw().removeTrack(t.id)
  daw().setBpm(bpm)
  reference.style = genre.tone
  useModesStore.getState().setKey(key)
  daw().setName(`${genre.label} · ${key.tonic}${key.mode === 'min' ? 'm' : ''}`)
  daw().setMix({ master: { ...MASTER_PRESETS[genre.master], enabled: true }, sends: { reverbSize: genre.reverbSize, echoBeats: 0.75, echoFeedback: 0.35 }, auto: {} })

  const groove = grooveToCells(getGroove(genre.chords.groove), bpb).map((c) => c.beats)
  const haveDrums = genre.drums.some((p) => Object.keys(p).length)
  const tracks: Record<string, string> = {}
  if (haveDrums) tracks.drums = makeTrack('Batterie', genre.kit, 'drums')
  if (genre.bass) tracks.bass = makeTrack('Basse', genre.bass.inst, 'bass')
  tracks.chords = makeTrack('Accords', genre.chords.inst, 'chords')
  if (genre.pad) tracks.pad = makeTrack('Nappe', genre.pad.inst, 'pad')
  if (genre.melody) tracks.melody = makeTrack('Mélodie', genre.melody.inst, 'melody')
  genre.textures.forEach((tex, i) => {
    tracks[`tex${i}`] = makeTrack(tex === 'tex-vinyl' ? 'Vinyle' : tex === 'tex-rain' ? 'Pluie' : tex === 'tex-drone' ? 'Drone' : 'Texture', tex, 'texture')
  })

  const accomp = (style: StyleId, withBass: boolean): AccompSettings => ({
    style,
    bass: withBass && genre.bass ? genre.bass.kind : 'off',
    voicing: 'close',
    octave: genre.chords.octave ?? 0,
    feel: genre.chords.feel ?? 'normal',
    swing: false,
    humanize: true,
  })

  const sections: SongSection[] = []
  let cursor = 0
  let melodyIdx = 0
  const starts: { plan: Plan; start: number; beats: number }[] = []
  for (const [si, plan] of form.entries()) {
    const beats = plan.bars * bpb
    const tokens = progPair[plan.prog]
    sections.push({ id: uid('sec'), kind: plan.kind, bars: plan.bars, tokens: [...tokens], melodyOff: !genre.melody || plan.energy < 3 })
    starts.push({ plan, start: cursor, beats })
    const name = plan.kind
    const style = genre.chords.styles[plan.energy - 1]
    const acc = accompanimentForSection(tokens, undefined, style, key, groove, beats, bpb, accomp(style, plan.energy >= 2))
    const chordNotes = acc.filter((n) => n.layer === 'chords')
    const bassNotes = acc.filter((n) => n.layer === 'bass')
    putClip(tracks.chords, name, cursor, beats, chordNotes)
    if (tracks.bass && plan.energy >= 2) {
      // la basse du refrain s'appuie aussi une octave plus bas sur le premier temps pour porter le groupe
      putClip(tracks.bass, name, cursor, beats, bassNotes)
    }
    if (tracks.pad) {
      const hold = accompanimentForSection(tokens, undefined, 'hold', key, groove, beats, bpb, { ...accomp('hold', false), octave: 0 })
      putClip(tracks.pad, name, cursor, beats, hold.filter((n) => n.layer === 'chords').map((n) => ({ ...n, velocity: 62 })))
    }
    if (tracks.melody && plan.energy >= 3) {
      const mel = melodyForSection(tokens, undefined, key, groove, beats, bpb, {
        style: genre.melody!.style,
        density: plan.energy === 4 ? 'high' : 'mid',
        range: genre.melody!.range ?? 'mid',
        instrument: genre.melody!.inst,
        seed: seed + 1,
      }, melodyIdx++)
      putClip(tracks.melody, name, cursor, beats, breathe(mel, bpb, plan.bars))
    }
    if (tracks.drums) {
      const nextEnergy = form[si + 1]?.energy ?? 1
      putClip(tracks.drums, name, cursor, beats, drumNotes(genre, plan.energy, plan.bars, bpb, rand, nextEnergy > plan.energy))
    }
    cursor += beats
  }
  const total = cursor
  // textures : une seule note qui court sur tout le morceau
  genre.textures.forEach((tex, i) => {
    putClip(tracks[`tex${i}`], 'Texture', 0, total, [{ pitch: tex === 'tex-drone' ? 38 : 60, start: 0, duration: total, velocity: tex === 'tex-rain' ? 70 : 100 }])
  })
  useModesStore.getState().replaceSections(sections)

  // jeu humain par rôle
  const feelOf = (name: string): TrackFeel | undefined => FEEL_PRESETS[name]
  const apply = (track: string | undefined, preset: string) => {
    if (!track) return
    const f = feelOf(preset)
    if (f) setFeel(track, f)
  }
  apply(tracks.drums, genre.feel.drums)
  apply(tracks.chords, genre.feel.chords)
  apply(tracks.bass, genre.feel.bass)
  apply(tracks.melody, genre.feel.melody)
  if (genre.id === 'lofi') daw().updateTrack(tracks.drums, { feel: { ...FEEL_PRESETS.lazy, swing: 0.32, swingGrid: 8 } })
  if (tracks.pad) setFeel(tracks.pad, null)

  // sidechain : basse, accords et nappe respirent avec la grosse caisse
  if (tracks.drums && genre.duck > 0) {
    for (const k of ['bass', 'chords', 'pad'] as const) {
      const t = tracks[k]
      if (t) daw().updateTrack(t, { duck: { source: tracks.drums, amount: k === 'bass' ? genre.duck : genre.duck * 0.8, release: 0.18 } })
    }
  } else if (tracks.drums && tracks.bass) {
    daw().updateTrack(tracks.bass, { duck: { source: tracks.drums, amount: 0.3, release: 0.16 } })
  }

  // nappes et textures qui suivent l'énergie des sections
  const lane = (trackId: string | undefined, f: (e: Energy) => number) => {
    if (!trackId) return
    // la valeur est tenue pendant toute la section puis change net à la frontière
    const pts = starts.flatMap(({ plan, start, beats }) => [
      { id: uid('ap'), beat: start, value: f(plan.energy) },
      { id: uid('ap'), beat: start + beats - 0.02, value: f(plan.energy) },
    ])
    const t = daw().project.tracks.find((x) => x.id === trackId)!
    daw().updateTrack(trackId, { automation: [...(t.automation ?? []).filter((l) => l.target !== 'volume'), { id: uid('auto'), target: 'volume', points: pts }] })
  }
  lane(tracks.pad, (e) => [0.7, 0.55, 0.75, 1][e - 1])
  lane(tracks.chords, (e) => [0.85, 0.95, 1, 1][e - 1])
  if (tracks.tex0 && genre.id !== 'ambient') lane(tracks.tex0, (e) => [1, 0.75, 0.75, 0.6][e - 1])

  // transitions avant chaque section plus intense
  const notes: string[] = []
  if (genre.build !== 'none') {
    starts.forEach(({ plan, start }, i) => {
      if (i === 0) return
      const prev = starts[i - 1].plan
      const barNo = start / bpb + 1
      if (plan.energy > prev.energy && plan.energy >= 3) {
        try {
          if (genre.build === 'riser') {
            runTransitionTool('transition', ['riser'], { at: String(barNo), bars: '2' })
            runTransitionTool('transition', ['sweep'], { at: String(barNo), bars: '2' })
          }
          runTransitionTool('transition', ['impact'], { at: String(barNo) })
          notes.push(`transition avant la mesure ${barNo}`)
        } catch {
          /* pas bloquant */
        }
      }
      if (plan.kind === 'break') {
        try {
          runTransitionTool('transition', ['breakdown'], { at: String(barNo), bars: String(plan.bars) })
        } catch {
          /* */
        }
      }
    })
  }

  daw().setLoop(true, 0, total)
  daw().setMainView('arrange')
  daw().selectClips([])
  daw().setPositionBeat(0)

  let tail = ''
  if (o.polish !== 'off') {
    try {
      const { autoMix } = await import('@/project/mixTools')
      const res = await autoMix(Number(o.target) || -14)
      tail = `\nAuto-mix : ${res.lines[res.lines.length - 1]}`
    } catch (e) {
      tail = `\n(Auto-mix ignoré : ${e instanceof Error ? e.message : e})`
    }
  }
  const bars = total / bpb
  return `Recette « ${genre.label} » : ${bars} mesures à ${bpm} BPM en ${key.tonic} ${key.mode === 'min' ? 'mineur' : 'majeur'} (graine ${seed}). Pistes : ${Object.keys(tracks).length}${notes.length ? ` · ${notes.length} transition(s)` : ''}.${tail}\nRelance avec une autre seed= pour une autre variation, « listen » pour mesurer, « play » pour écouter.`
}
