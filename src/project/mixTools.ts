/** Mixage guidé : préréglages par rôle et par style, auto-mix mesuré, réglages du master. */
import { useDawStore } from '@/store/useDawStore'
import { createTrackEffect } from '@/audio/effects'
import { analyzeProject, roleOf, ROLE_TARGET, type RoleKind } from '@/audio/analyze'
import type { EffectParams, EffectType, MasterSettings, Track, TrackFeel } from '@/types/project'
import { DEFAULT_MASTER, mixOf } from '@/types/project'

type FxSpec = { [K in EffectType]: { type: K; params: Partial<EffectParams[K]> } }[EffectType]

export type RolePreset = {
  volume: number
  pan: number
  reverb: number
  echo: number
  effects: FxSpec[]
  feel?: Partial<TrackFeel>
}

const eq = (low: number, mid: number, high: number): FxSpec => ({ type: 'eq', params: { low, mid, high } })
const comp = (threshold: number, ratio: number, attack = 0.015, release = 0.18): FxSpec => ({
  type: 'compressor',
  params: { threshold, ratio, attack, release },
})

export const ROLE_PRESETS: Record<RoleKind, RolePreset> = {
  drums: {
    volume: 0.9, pan: 0, reverb: 0.08, echo: 0,
    effects: [eq(1, 0, 1.5), comp(-14, 3, 0.02, 0.12)],
    feel: { timing: 6, velocity: 7, accent: 0.25 },
  },
  bass: {
    volume: 0.85, pan: 0, reverb: 0, echo: 0,
    effects: [{ type: 'saturator', params: { drive: 0.3, mix: 0.35 } }, eq(1.5, -1, -4), comp(-16, 4, 0.02, 0.15)],
    feel: { timing: 4, velocity: 5, push: 4 },
  },
  chords: {
    volume: 0.7, pan: -0.12, reverb: 0.18, echo: 0,
    effects: [eq(-4, 0, 0)],
    feel: { timing: 9, velocity: 7, accent: 0.2, push: 6 },
  },
  pad: {
    volume: 0.55, pan: 0, reverb: 0.32, echo: 0,
    effects: [eq(-7, -1, -1), { type: 'chorus', params: { mix: 0.3, rate: 0.25, depth: 0.45 } }],
    feel: { timing: 0, velocity: 3 },
  },
  lead: {
    volume: 0.75, pan: 0.1, reverb: 0.22, echo: 0.18,
    effects: [eq(-6, 1.5, 1.5), comp(-18, 2.5)],
    feel: { timing: 10, velocity: 8, push: 5, accent: 0.15 },
  },
  melody: {
    volume: 0.75, pan: 0.15, reverb: 0.22, echo: 0.15,
    effects: [eq(-6, 1.5, 1.5), comp(-18, 2.5)],
    feel: { timing: 10, velocity: 8, push: 5, accent: 0.15 },
  },
  vocal: {
    volume: 0.8, pan: 0, reverb: 0.2, echo: 0.12,
    effects: [eq(-5, 0, 2), comp(-20, 3)],
  },
  fx: { volume: 0.5, pan: 0, reverb: 0.35, echo: 0.15, effects: [eq(-8, 0, 1)] },
  texture: { volume: 0.35, pan: 0, reverb: 0.1, echo: 0, effects: [eq(-9, 0, -2)] },
  other: { volume: 0.8, pan: 0, reverb: 0.1, echo: 0, effects: [] },
}

export const ROLES = Object.keys(ROLE_PRESETS) as RoleKind[]

export const FEEL_PRESETS: Record<string, TrackFeel> = {
  tight: { swing: 0, swingGrid: 16, timing: 2, velocity: 3, push: 0, accent: 0.1 },
  human: { swing: 0, swingGrid: 16, timing: 9, velocity: 8, push: 4, accent: 0.25 },
  loose: { swing: 0.1, swingGrid: 16, timing: 16, velocity: 12, push: 6, accent: 0.3 },
  swing: { swing: 0.55, swingGrid: 8, timing: 7, velocity: 8, push: 0, accent: 0.3 },
  lazy: { swing: 0.2, swingGrid: 16, timing: 10, velocity: 8, push: 16, accent: 0.25 },
  shuffle: { swing: 0.8, swingGrid: 8, timing: 5, velocity: 7, push: 0, accent: 0.35 },
}

export const MASTER_PRESETS: Record<string, Partial<MasterSettings>> = {
  clean: { low: 0, mid: 0, high: 0, comp: true, compThreshold: -16, compRatio: 2, drive: 0.1, width: 1, ceiling: -1 },
  warm: { low: 1.5, mid: 0, high: -1.5, comp: true, compThreshold: -16, compRatio: 2.2, drive: 0.3, width: 1, ceiling: -1 },
  loud: { low: 1, mid: 0, high: 1, comp: true, compThreshold: -20, compRatio: 3, drive: 0.3, width: 1.1, ceiling: -0.5 },
  lofi: { low: 1, mid: 0, high: -5, comp: true, compThreshold: -18, compRatio: 2.5, drive: 0.4, width: 0.8, ceiling: -1 },
  wide: { low: 0, mid: 0, high: 1, comp: true, compThreshold: -16, compRatio: 2, drive: 0.15, width: 1.35, ceiling: -1 },
  soft: { low: 0, mid: 0, high: -1, comp: true, compThreshold: -12, compRatio: 1.6, drive: 0.05, width: 1, ceiling: -1.5 },
  off: { enabled: false },
}

const daw = () => useDawStore.getState()

export function applyRolePreset(trackId: string, role: RoleKind, opts: { replaceEffects?: boolean; mixOnly?: boolean } = {}) {
  const p = ROLE_PRESETS[role]
  const effects = p.effects.map((spec) => {
    const fx = createTrackEffect(spec.type)
    fx.params = { ...fx.params, ...spec.params } as never
    return fx
  })
  const track = daw().project.tracks.find((t) => t.id === trackId)
  if (!track) return
  const patch: Partial<Track> = {
    role,
    volume: p.volume,
    pan: p.pan,
    sends: { reverb: p.reverb, echo: p.echo },
  }
  if (opts.replaceEffects !== false) patch.effects = effects
  if (p.feel) patch.feel = { ...FEEL_PRESETS.tight, ...p.feel }
  daw().updateTrack(trackId, patch)
}

export function setFeel(trackId: string, patch: Partial<TrackFeel> | null) {
  const track = daw().project.tracks.find((t) => t.id === trackId)
  if (!track) return
  if (!patch) return daw().updateTrack(trackId, { feel: undefined })
  daw().updateTrack(trackId, { feel: { ...FEEL_PRESETS.tight, ...(track.feel ?? {}), ...patch } })
}

export type AutoMixResult = { lines: string[]; lufs: number }

/**
 * Règle les niveaux relatifs des pistes d'après leur rôle, puis le volume de sortie pour viser un volume
 * global (LUFS). Chaque passe mesure vraiment le mix rendu.
 */
export async function autoMix(target = -14, onProgress?: (s: string) => void): Promise<AutoMixResult> {
  const lines: string[] = []
  onProgress?.('Auto-mix : mesure…')
  const rep = await analyzeProject(daw().project, { bars: 8, target })
  if (rep.master.silent) throw new Error('rien à mixer : le mix est silencieux')
  const from = rep.window.fromBar
  const live = rep.tracks.filter((t) => !t.stats.silent)
  if (live.length) {
    // Niveau visé de chaque piste (rôle) et niveau actuel mesuré ; le master est la somme (puissances) des pistes.
    const cur = live.map((t) => t.stats.activeRmsDb)
    const want = live.map((t) => ROLE_TARGET[roleOf(t.track)])
    const dbSum = (xs: number[]) => 10 * Math.log10(xs.reduce((a, x) => a + Math.pow(10, x / 10), 0))
    const offset = rep.master.lufs - dbSum(cur) // ce que la chaîne master ajoute (pondération LUFS, saturation, compression…)
    const level = target - offset - dbSum(want)
    const gains = live.map((_, i) => Math.max(-24, Math.min(24, want[i] + level - cur[i])))
    const lin = live.map((t, i) => t.track.volume * Math.pow(10, gains[i] / 20))
    const top = Math.max(...lin)
    const norm = top > 1 ? 1 / top : 1
    live.forEach((t, i) => {
      const v = Math.max(0.03, Math.min(1.5, lin[i] * norm))
      if (Math.abs(v - t.track.volume) > 0.01) {
        lines.push(`${t.track.name} : ${t.track.volume.toFixed(2)} → ${v.toFixed(2)}`)
        daw().updateTrack(t.track.id, { volume: Math.round(v * 100) / 100 })
      }
    })
    // si on a baissé tout le monde pour tenir sous 1, la sortie compense
    const mv = mixOf(daw().project).master.volume
    daw().setMix({ master: { volume: Math.max(0.2, Math.min(1.5, Math.round(mv / norm * 100) / 100)) } })
  }
  onProgress?.('Auto-mix : vérification…')
  const fin = await analyzeProject(daw().project, { bars: 8, from, target })
  let lufs = fin.master.lufs
  const diff = target - lufs
  if (Math.abs(diff) > 0.8) {
    // le compresseur et le limiteur ne sont pas linéaires : un dernier ajustement du volume de sortie
    const cur = mixOf(daw().project).master.volume
    daw().setMix({ master: { volume: Math.max(0.2, Math.min(1.5, Math.round(cur * Math.pow(10, diff / 20) * 100) / 100)) } })
    lufs += diff
  }
  lines.push(`Volume final ≈ ${lufs.toFixed(1)} LUFS (visé ${target}) · crête ${fin.master.peakDb.toFixed(1)} dBFS`)
  return { lines, lufs }
}

export { DEFAULT_MASTER }
