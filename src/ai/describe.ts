import { slicesOf, useSamplerStore } from '@/store/useSamplerStore'
import { useDawStore } from '@/store/useDawStore'
import { useModesStore } from '@/store/useModesStore'
import { getInstrument } from '@/instruments'
import { mixOf, type MidiClip } from '@/types/project'
import { DRUM_PITCH, type DrumLane } from './parser'

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export const midiName = (p: number) => `${NAMES[((p % 12) + 12) % 12]}${Math.floor(p / 12) - 1}`

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'piste'

const r = (n: number) => Math.round(n * 1000) / 1000

function drumLaneOf(pitch: number): DrumLane {
  if (pitch <= 36) return 'kick'
  if (pitch === 37) return 'rim'
  if (pitch === 39) return 'clap'
  if (pitch <= 40) return 'snare'
  if (pitch <= 44) return 'hat'
  if (pitch <= 46) return 'ohat'
  if (pitch <= 50) return 'tom1'
  if (pitch <= 55) return 'tom2'
  return 'tom3'
}

function describeDrumClip(clip: MidiClip, bpb: number): string[] | null {
  const steps = Math.round((clip.duration / 0.25))
  if (steps > 16 * 16) return null
  const lanes = new Map<DrumLane, string[]>()
  for (const n of clip.notes) {
    const idx = n.start / 0.25
    if (Math.abs(idx - Math.round(idx)) > 0.05) return null // pas sur la grille : description note par note
    const lane = drumLaneOf(n.pitch)
    if (!lanes.has(lane)) lanes.set(lane, Array(steps).fill('.'))
    lanes.get(lane)![Math.round(idx)] = n.velocity >= 112 ? 'X' : n.velocity < 70 ? 'o' : 'x'
  }
  void bpb
  const out: string[] = []
  for (const lane of Object.keys(DRUM_PITCH) as DrumLane[]) {
    const arr = lanes.get(lane)
    if (!arr) continue
    const bars: string[] = []
    for (let i = 0; i < arr.length; i += 16) bars.push(arr.slice(i, i + 16).join(''))
    out.push(`  ${lane} ${bars.join('|')}`)
  }
  return out
}

/** Ce que l'humain est en train de regarder : curseur, boucle, sélection. L'IA s'en sert pour « ça », « ici », « cette partie ». */
function humanContext(project: ReturnType<typeof useDawStore.getState>['project'], bpb: number): string[] {
  const { selection, positionBeat } = useDawStore.getState()
  const out: string[] = ['', '# Contexte : ce que l\'utilisateur regarde (« ça », « ici », « cette partie » = ceci)']
  out.push(`# curseur : mesure ${r(positionBeat / bpb + 1)}`)
  if (project.loopEnabled) out.push(`# boucle de travail : mesures ${r(project.loopStart / bpb + 1)}–${r(project.loopEnd / bpb)}`)
  const track = project.tracks.find((t) => t.id === selection.trackId)
  if (track) out.push(`# piste sélectionnée : « ${track.name} »`)
  const ids = selection.selectedClipIds.length ? selection.selectedClipIds : selection.clipId ? [selection.clipId] : []
  for (const id of ids.slice(0, 6)) {
    for (const t of project.tracks) {
      const c = t.midiClips.find((x) => x.id === id)
      if (c) {
        const nn = selection.noteIds.length && c.id === selection.clipId ? `, ${selection.noteIds.length} note(s) sélectionnée(s)` : ''
        out.push(`# clip sélectionné : « ${c.name} » sur « ${t.name} », mesures ${r(c.start / bpb + 1)}–${r((c.start + c.duration) / bpb)} (${c.notes.length} notes${nn})`)
      }
    }
  }
  return out
}

/** L'état du projet, écrit dans le langage lui-même : l'IA peut le relire puis le modifier. */
export function describeProject(): string {
  const { project } = useDawStore.getState()
  const modes = useModesStore.getState()
  const bpb = project.timeSignature.numerator
  const lines: string[] = []
  lines.push(`title ${project.name || 'Sans titre'}`)
  lines.push(`tempo ${project.bpm}`)
  lines.push(`time ${bpb}/${project.timeSignature.denominator}`)
  lines.push(`key ${modes.key.tonic} ${modes.key.mode === 'maj' ? 'major' : 'minor'}`)
  if (project.loopEnabled) lines.push(`loop ${r(project.loopStart / bpb + 1)} ${r(project.loopEnd / bpb)}`)
  const used = new Set<string>()
  for (const t of project.tracks) {
    if (t.type !== 'midi') continue
    let id = slug(t.name)
    while (used.has(id)) id += '2'
    used.add(id)
    const inst = t.instrumentId ?? 'piano'
    lines.push('', `track ${id} ${inst} "${t.name}"`)
    if (t.aiLocked) lines.push(`# 🔒 PROTÉGÉE par l'utilisateur : ne la modifie pas (ni clip, ni mix, ni fx, ni delete)`)
    const mix: string[] = []
    if (t.volume !== 1) mix.push(`vol=${r(t.volume)}`)
    if (t.pan) mix.push(`pan=${r(t.pan)}`)
    if (t.mute) mix.push('mute')
    if (t.solo) mix.push('solo')
    if (t.sends && (t.sends.reverb || t.sends.echo)) mix.push(`reverb=${r(t.sends.reverb)}`, `echo=${r(t.sends.echo)}`)
    if (mix.length) lines.push(`mix ${id} ${mix.join(' ')}`)
    if (t.role) lines.push(`# rôle : ${t.role}`)
    if (t.duck) {
      const src = project.tracks.find((x) => x.id === t.duck!.source)
      if (src) lines.push(`duck ${id} ${slug(src.name)} amount=${r(t.duck.amount)} release=${r(t.duck.release)}`)
    }
    if (t.feel) lines.push(`feel ${id} swing=${r(t.feel.swing)} grid=${t.feel.swingGrid} timing=${r(t.feel.timing)} velocity=${r(t.feel.velocity)} push=${r(t.feel.push)} accent=${r(t.feel.accent)}`)
    for (const lane of t.automation ?? []) {
      if (!lane.points.length) continue
      const conv = lane.target === 'pan' ? (v: number) => v * 2 - 1 : (v: number) => v
      const pts = lane.points.map((p) => `${r(p.beat / bpb + 1)}:${r(conv(p.value))}`).join(' ')
      if (lane.target === 'volume' || lane.target === 'pan') lines.push(`auto ${id} ${lane.target} ${pts}`)
      else if (lane.target.type === 'instrument') lines.push(`auto ${id} cutoff ${pts}`)
      else {
        const target = lane.target
        const fx = t.effects.find((e) => e.id === target.effectId)
        if (fx) lines.push(`auto ${id} ${fx.type}.${target.param} ${pts}`)
      }
    }
    for (const e of t.effects) {
      const p = Object.entries(e.params as Record<string, unknown>)
        .filter(([k, v]) => k !== 'enabled' && typeof v === 'number')
        .map(([k, v]) => `${k}=${r(v as number)}`)
      lines.push(`fx ${id} ${e.type}${p.length ? ' ' + p.join(' ') : ''}`)
    }
    for (const c of [...t.midiClips].sort((a, b) => a.start - b.start)) {
      lines.push(`clip ${id} ${r(c.start / bpb + 1)} ${r(c.duration / bpb)} "${c.name}"`)
      const drum = inst.startsWith('drums') ? describeDrumClip(c, bpb) : null
      if (drum) {
        lines.push(...drum)
        continue
      }
      const max = 160
      for (const n of c.notes.slice(0, max)) {
        lines.push(`  note ${midiName(n.pitch)} ${r(n.start)} ${r(n.duration)} vel=${n.velocity}`)
      }
      if (c.notes.length > max) lines.push(`  # … ${c.notes.length - max} notes de plus`)
    }
  }
  lines.push(...humanContext(project, bpb))
  const mx = mixOf(project)
  const m = mx.master
  lines.push('', '# Mixage commun', `master low=${m.low} mid=${m.mid} high=${m.high} comp=${m.comp ? 'on' : 'off'} threshold=${m.compThreshold} ratio=${m.compRatio} drive=${m.drive} width=${m.width} ceiling=${m.ceiling} volume=${m.volume}`)
  lines.push(`sends size=${mx.sends.reverbSize} echo=${mx.sends.echoBeats} feedback=${mx.sends.echoFeedback}`)
  for (const [k, pts] of Object.entries(mx.auto ?? {})) {
    if (pts?.length) lines.push(`auto master ${k} ${pts.map((p) => `${r(p.beat / bpb + 1)}:${r(p.value)}`).join(' ')}`)
  }
  const a = modes.accomp
  lines.push('', '# Structure (vue Modes)', `groove ${modes.grooveId}`)
  lines.push(`accomp ${a.style} bass=${a.bass} voicing=${a.voicing} octave=${a.octave} feel=${a.feel}${a.swing ? ' swing' : ''}`, 'sections clear')
  lines.push(`# melody ${modes.melody.style} density=${modes.melody.density} range=${modes.melody.range} inst=${modes.melody.instrument} seed=${modes.melody.seed}`)
  for (const s of modes.sections) {
    const toks = s.tokens.map((t, i) => (s.beats ? `${t}:${r(s.beats[i] ?? bpb)}` : t))
    lines.push(`section ${s.kind} ${s.bars} ${toks.join(' ')}${s.style ? ` style=${s.style}` : ''}`)
  }
  const sm = useSamplerStore.getState()
  if (sm.buffer) {
    const sl = slicesOf(sm.markers, sm.buffer.duration)
    lines.push('', '# Sampler (son courant, modifiable avec « sample … »)')
    lines.push(`# « ${sm.name} » : ${sm.buffer.duration.toFixed(2)} s${sm.detectedBpm ? `, ≈ ${sm.detectedBpm} BPM` : ''}, ${sl.length} tranche${sl.length > 1 ? 's' : ''}${sm.sel ? `, sélection ${Math.min(sm.sel.a, sm.sel.b).toFixed(2)}–${Math.max(sm.sel.a, sm.sel.b).toFixed(2)} s` : ''}`)
    if (sl.length > 1) {
      lines.push(`sample slice at ${sl.slice(1).map((x) => x.start.toFixed(3)).join(' ')}`)
      sl.slice(0, 32).forEach((_, i) => {
        const row = sm.steps[i]?.slice(0, sm.seqLength).map((on) => (on ? 'x' : '.')).join('')
        if (row && row.includes('x')) lines.push(`sample seq ${i + 1} ${row}`)
      })
    }
  }
  void getInstrument
  return lines.join('\n')
}
