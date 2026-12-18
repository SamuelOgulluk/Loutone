import { create } from 'zustand'
import {
  applyFxRange,
  crop,
  detectBpm,
  detectOnsets,
  fade,
  normalize,
  pitchShiftChannels,
  removeRange,
  reverse,
  silence,
  timeStretch,
  transformRange,
  varispeed,
  type FxSpec,
} from '@/sampler/dsp'
import { DEFAULT_PAD, type PadParams } from '@/sampler/player'
import { uid } from '@/types/project'

export type Marker = { id: string; t: number }
export type Slice = { id: string; start: number; end: number }
type Snap = { buffer: AudioBuffer; markers: Marker[] }
export const SEQ_ROWS = 32

const emptySteps = () => Array.from({ length: SEQ_ROWS }, () => Array.from({ length: 32 }, () => false))

type State = {
  name: string
  buffer: AudioBuffer | null
  /** change à chaque modification du son : sert à redessiner l'onde */
  rev: number
  past: Snap[]
  future: Snap[]
  markers: Marker[]
  pads: Record<string, PadParams>
  activeSlice: string | null
  sel: { a: number; b: number } | null
  view: { start: number; end: number }
  loop: boolean
  detectedBpm: number | null
  busy: string | null
  steps: boolean[][]
  seqLength: 16 | 32
  swing: number
  tab: 'slice' | 'pads' | 'transform' | 'fx' | 'seq'
  setTab: (t: State['tab']) => void
  load: (name: string, buffer: AudioBuffer) => void
  setSel: (s: State['sel']) => void
  setView: (v: State['view']) => void
  zoomAll: () => void
  setLoop: (b: boolean) => void
  setActiveSlice: (id: string | null) => void
  setPad: (id: string, patch: Partial<PadParams>) => void
  addMarker: (t: number) => void
  moveMarker: (id: string, t: number) => void
  removeMarker: (id: string) => void
  clearMarkers: () => void
  setMarkerTimes: (times: number[]) => void
  autoSlice: (sensitivity: number) => void
  gridSlice: (stepSec: number, offset: number) => void
  equalSlices: (n: number) => void
  toggleStep: (row: number, col: number) => void
  setSteps: (steps: boolean[][]) => void
  setSeqLength: (n: 16 | 32) => void
  setSwing: (v: number) => void
  undo: () => void
  redo: () => void
  cropSel: () => void
  cutSel: () => void
  silenceSel: () => void
  reverseSel: () => void
  fadeSel: (dir: 'in' | 'out') => void
  normalizeSel: () => void
  pitchSel: (semitones: number) => void
  stretchSel: (ratio: number) => void
  varispeedSel: (factor: number) => void
  applyFx: (fx: FxSpec) => Promise<void>
}

const MAX_HISTORY = 24

export function slicesOf(markers: Marker[], duration: number): Slice[] {
  const ms = [...markers].sort((a, b) => a.t - b.t)
  const out: Slice[] = []
  const first = ms[0]
  if (!first || first.t > 0.001) out.push({ id: 'head', start: 0, end: first ? first.t : duration })
  ms.forEach((m, i) => out.push({ id: m.id, start: m.t, end: ms[i + 1] ? ms[i + 1].t : duration }))
  return out.filter((s) => s.end - s.start > 0.004)
}

export const useSamplerStore = create<State>((set, get) => {
  const region = () => {
    const { buffer, sel } = get()
    if (!buffer) return null
    return { buffer, s: sel ? Math.min(sel.a, sel.b) : 0, e: sel ? Math.max(sel.a, sel.b) : buffer.duration, hasSel: !!sel }
  }

  /** Remplace le son (avec historique) et réajuste les repères. */
  const commit = (buffer: AudioBuffer, markers: Marker[], keepSel?: State['sel']) => {
    const st = get()
    if (!st.buffer) return
    const past = [...st.past, { buffer: st.buffer, markers: st.markers }].slice(-MAX_HISTORY)
    const dur = buffer.duration
    set({
      buffer,
      markers: markers.filter((m) => m.t >= 0 && m.t < dur - 0.004),
      past,
      future: [],
      rev: st.rev + 1,
      sel: keepSel === undefined ? null : keepSel,
      view: { start: 0, end: Math.max(dur, 0.01) },
    })
  }

  const sortM = (m: Marker[]) => [...m].sort((a, b) => a.t - b.t)

  return {
    name: '',
    buffer: null,
    rev: 0,
    past: [],
    future: [],
    markers: [],
    pads: {},
    activeSlice: null,
    sel: null,
    view: { start: 0, end: 1 },
    loop: false,
    detectedBpm: null,
    busy: null,
    steps: emptySteps(),
    seqLength: 16,
    swing: 0,
    tab: 'slice',
    setTab: (tab) => set({ tab }),

    load: (name, buffer) => {
      set({
        name,
        buffer,
        rev: get().rev + 1,
        past: [],
        future: [],
        markers: [],
        pads: {},
        activeSlice: null,
        sel: null,
        view: { start: 0, end: Math.max(buffer.duration, 0.01) },
        detectedBpm: null,
        steps: emptySteps(),
      })
      // tempo estimé en tâche de fond (n'empêche pas de travailler)
      window.setTimeout(() => {
        if (get().buffer !== buffer) return
        const r = detectBpm(buffer)
        if (get().buffer === buffer) set({ detectedBpm: r && r.confidence > 0.25 ? r.bpm : null })
      }, 30)
    },

    setSel: (sel) => set({ sel }),
    setView: (view) => set({ view }),
    zoomAll: () => set({ view: { start: 0, end: Math.max(get().buffer?.duration ?? 1, 0.01) } }),
    setLoop: (loop) => set({ loop }),
    setActiveSlice: (activeSlice) => set({ activeSlice }),
    setPad: (id, patch) => set({ pads: { ...get().pads, [id]: { ...(get().pads[id] ?? DEFAULT_PAD), ...patch } } }),

    addMarker: (t) => {
      const { buffer, markers } = get()
      if (!buffer || t <= 0.004 || t >= buffer.duration - 0.004) return
      if (markers.some((m) => Math.abs(m.t - t) < 0.01)) return
      set({ markers: sortM([...markers, { id: uid('mk'), t }]) })
    },
    moveMarker: (id, t) => {
      const { buffer, markers } = get()
      if (!buffer) return
      set({ markers: sortM(markers.map((m) => (m.id === id ? { ...m, t: Math.max(0.005, Math.min(buffer.duration - 0.01, t)) } : m))) })
    },
    removeMarker: (id) => set({ markers: get().markers.filter((m) => m.id !== id) }),
    clearMarkers: () => set({ markers: [], pads: {}, activeSlice: null }),
    setMarkerTimes: (times) => {
      const { buffer } = get()
      if (!buffer) return
      const ts = [...new Set(times.map((t) => Math.round(t * 1000) / 1000))].filter((t) => t > 0.01 && t < buffer.duration - 0.01).sort((a, b) => a - b)
      set({ markers: ts.map((t) => ({ id: uid('mk'), t })) })
    },

    autoSlice: (sensitivity) => {
      const { buffer } = get()
      if (!buffer) return
      const times = detectOnsets(buffer, sensitivity).filter((t) => t > 0.01)
      set({ markers: times.map((t) => ({ id: uid('mk'), t })) })
    },
    gridSlice: (stepSec, offset) => {
      const { buffer } = get()
      if (!buffer || stepSec < 0.01) return
      const ms: Marker[] = []
      for (let t = offset; t < buffer.duration - 0.01; t += stepSec) if (t > 0.01) ms.push({ id: uid('mk'), t })
      set({ markers: ms })
    },
    equalSlices: (n) => {
      const { buffer } = get()
      if (!buffer || n < 2) return
      const ms: Marker[] = []
      for (let i = 1; i < n; i++) ms.push({ id: uid('mk'), t: (buffer.duration * i) / n })
      set({ markers: ms })
    },

    toggleStep: (row, col) => {
      const steps = get().steps.map((r) => r.slice())
      steps[row][col] = !steps[row][col]
      set({ steps })
    },
    setSteps: (steps) => set({ steps }),
    setSeqLength: (seqLength) => set({ seqLength }),
    setSwing: (swing) => set({ swing }),

    undo: () => {
      const st = get()
      const prev = st.past[st.past.length - 1]
      if (!prev || !st.buffer) return
      set({
        buffer: prev.buffer,
        markers: prev.markers,
        past: st.past.slice(0, -1),
        future: [...st.future, { buffer: st.buffer, markers: st.markers }],
        rev: st.rev + 1,
        sel: null,
        view: { start: 0, end: Math.max(prev.buffer.duration, 0.01) },
      })
    },
    redo: () => {
      const st = get()
      const next = st.future[st.future.length - 1]
      if (!next || !st.buffer) return
      set({
        buffer: next.buffer,
        markers: next.markers,
        future: st.future.slice(0, -1),
        past: [...st.past, { buffer: st.buffer, markers: st.markers }],
        rev: st.rev + 1,
        sel: null,
        view: { start: 0, end: Math.max(next.buffer.duration, 0.01) },
      })
    },

    cropSel: () => {
      const r = region()
      if (!r || !r.hasSel) return
      commit(
        crop(r.buffer, r.s, r.e),
        get().markers.filter((m) => m.t > r.s && m.t < r.e).map((m) => ({ ...m, t: m.t - r.s })),
      )
    },
    cutSel: () => {
      const r = region()
      if (!r || !r.hasSel) return
      const len = r.e - r.s
      commit(
        removeRange(r.buffer, r.s, r.e),
        get().markers.filter((m) => m.t <= r.s || m.t >= r.e).map((m) => (m.t >= r.e ? { ...m, t: m.t - len } : m)),
      )
    },
    silenceSel: () => {
      const r = region()
      if (r) commit(silence(r.buffer, r.s, r.e), get().markers, r.hasSel ? get().sel : null)
    },
    reverseSel: () => {
      const r = region()
      if (r) commit(reverse(r.buffer, r.s, r.e), get().markers, r.hasSel ? get().sel : null)
    },
    fadeSel: (dir) => {
      const r = region()
      if (r) commit(fade(r.buffer, r.s, r.e, dir), get().markers, r.hasSel ? get().sel : null)
    },
    normalizeSel: () => {
      const r = region()
      if (r) commit(normalize(r.buffer, r.s, r.e), get().markers, r.hasSel ? get().sel : null)
    },
    pitchSel: (semitones) => {
      const r = region()
      if (!r || Math.abs(semitones) < 0.01) return
      commit(
        transformRange(r.buffer, r.s, r.e, (chs, sr) => pitchShiftChannels(chs, semitones, sr)),
        get().markers,
        r.hasSel ? get().sel : null,
      )
    },
    stretchSel: (ratio) => {
      const r = region()
      if (!r || Math.abs(ratio - 1) < 0.002) return
      const len = r.e - r.s
      const out = transformRange(r.buffer, r.s, r.e, (chs, sr) => timeStretch(chs, ratio, sr))
      const markers = get().markers.map((m) => {
        if (m.t <= r.s) return m
        if (m.t >= r.e) return { ...m, t: m.t + len * (ratio - 1) }
        return { ...m, t: r.s + (m.t - r.s) * ratio }
      })
      commit(out, markers, r.hasSel ? { a: r.s, b: r.s + len * ratio } : null)
    },
    varispeedSel: (factor) => {
      const r = region()
      if (!r || Math.abs(factor - 1) < 0.002) return
      const len = r.e - r.s
      const ratio = 1 / factor
      const out = transformRange(r.buffer, r.s, r.e, (chs) => varispeed(chs, factor))
      const markers = get().markers.map((m) => {
        if (m.t <= r.s) return m
        if (m.t >= r.e) return { ...m, t: m.t + len * (ratio - 1) }
        return { ...m, t: r.s + (m.t - r.s) * ratio }
      })
      commit(out, markers, r.hasSel ? { a: r.s, b: r.s + len * ratio } : null)
    },
    applyFx: async (fx) => {
      const r = region()
      if (!r) return
      set({ busy: 'Effet en cours…' })
      try {
        const out = await applyFxRange(r.buffer, r.s, r.e, fx)
        commit(out, get().markers, r.hasSel ? get().sel : null)
      } finally {
        set({ busy: null })
      }
    },
  }
})
