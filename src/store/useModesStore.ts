import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { uid } from '@/types/project'
import { DEFAULT_MELODY, type MelodySettings } from '@/ui/ModesPanel/melody'
import { DEFAULT_ACCOMP, type AccompSettings, type StyleId } from '@/ui/ModesPanel/accompaniment'
import {
  DEFAULT_KEY,
  getEvolution,
  getGroove,
  grooveToCells,
  type MusicalKey,
  type RhythmCell,
  type SectionKind,
} from '@/midi/progressions'

/** Une section du morceau : ses accords sont des « jetons » (degrés I, vi… ou accords C, Am7…). */
export type SongSection = {
  id: string
  kind: SectionKind
  bars: number
  tokens: string[]
  /** Durée en temps de chaque accord. Absent = le rythme global décide. */
  beats?: number[]
  /** Style d'accompagnement propre à cette section (sinon celui du morceau). */
  style?: StyleId
  /** true = pas de mélodie sur cette section */
  melodyOff?: boolean
}

export type ModesPart = 'chords' | 'accomp' | 'melody'

function degrees(evoId: string) {
  return [...(getEvolution(evoId)?.degrees ?? [])]
}

export function defaultSections(): SongSection[] {
  return [
    { id: 'sec_intro', kind: 'intro', bars: 2, tokens: degrees('soul-maj9') },
    { id: 'sec_couplet', kind: 'couplet', bars: 4, tokens: degrees('riviere-jazz') },
    { id: 'sec_refrain', kind: 'refrain', bars: 4, tokens: degrees('neo-soul') },
    { id: 'sec_pont', kind: 'pont', bars: 2, tokens: degrees('alterne-sombre') },
    { id: 'sec_outro', kind: 'outro', bars: 2, tokens: degrees('soul-maj9') },
  ]
}

type ModesState = {
  key: MusicalKey
  sections: SongSection[]
  activeId: string
  grooveId: string
  rhythmCells: RhythmCell[]
  part: ModesPart
  setPart: (p: ModesPart) => void
  accomp: AccompSettings
  melody: MelodySettings
  setMelody: (patch: Partial<MelodySettings>) => void
  setAccomp: (patch: Partial<AccompSettings>) => void
  setKey: (patch: Partial<MusicalKey>) => void
  setActive: (id: string) => void
  updateSection: (id: string, patch: Partial<Omit<SongSection, 'id'>>) => void
  addSection: (kind?: SectionKind, tokens?: string[]) => void
  duplicateSection: (id: string) => void
  moveSection: (id: string, dir: -1 | 1) => void
  removeSection: (id: string) => void
  setRhythm: (cells: RhythmCell[], grooveId: string) => void
  replaceSections: (sections: SongSection[]) => void
}

export const useModesStore = create<ModesState>()(
  persist(
    (set, get) => {
      const sections = defaultSections()
      return {
        key: DEFAULT_KEY,
        sections,
        activeId: sections[1].id,
        grooveId: 'charleston',
        rhythmCells: grooveToCells(getGroove('charleston'), 4),
        part: 'chords',
        setPart: (part) => set({ part }),
        accomp: DEFAULT_ACCOMP,
        melody: DEFAULT_MELODY,
        setMelody: (patch) => set((s) => ({ melody: { ...s.melody, ...patch } })),
        setAccomp: (patch) => set((s) => ({ accomp: { ...s.accomp, ...patch } })),
        setKey: (patch) => set((s) => ({ key: { ...s.key, ...patch } })),
        setActive: (activeId) => set({ activeId }),
        updateSection: (id, patch) =>
          set((s) => ({ sections: s.sections.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
        addSection: (kind = 'couplet', tokens) => {
          const active = get().sections.find((x) => x.id === get().activeId)
          const id = uid('sec')
          set((s) => ({
            sections: [...s.sections, { id, kind, bars: 4, tokens: tokens ?? [...(active?.tokens ?? [])] }],
            activeId: id,
          }))
        },
        duplicateSection: (id) =>
          set((s) => {
            const i = s.sections.findIndex((x) => x.id === id)
            if (i < 0) return s
            const copy = {
              ...s.sections[i],
              id: uid('sec'),
              tokens: [...s.sections[i].tokens],
              beats: s.sections[i].beats ? [...s.sections[i].beats!] : undefined,
            }
            const sections = [...s.sections]
            sections.splice(i + 1, 0, copy)
            return { sections, activeId: copy.id }
          }),
        moveSection: (id, dir) =>
          set((s) => {
            const i = s.sections.findIndex((x) => x.id === id)
            const j = i + dir
            if (i < 0 || j < 0 || j >= s.sections.length) return s
            const sections = [...s.sections]
            ;[sections[i], sections[j]] = [sections[j], sections[i]]
            return { sections }
          }),
        removeSection: (id) =>
          set((s) => {
            if (s.sections.length <= 1) return s
            const sections = s.sections.filter((x) => x.id !== id)
            return { sections, activeId: s.activeId === id ? sections[0].id : s.activeId }
          }),
        setRhythm: (rhythmCells, grooveId) => set({ rhythmCells, grooveId }),
        replaceSections: (sections) =>
          set((s) => (sections.length ? { sections, activeId: sections.some((x) => x.id === s.activeId) ? s.activeId : sections[0].id } : s)),
      }
    },
    {
      name: 'loutone-modes-v1',
      partialize: (s) => ({
        key: s.key,
        sections: s.sections,
        activeId: s.activeId,
        grooveId: s.grooveId,
        rhythmCells: s.rhythmCells,
        part: s.part,
        accomp: s.accomp,
        melody: s.melody,
      }),
    },
  ),
)
