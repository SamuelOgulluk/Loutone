/** Automation (volume, pan, filtre, paramètres d'effets, sortie) et transitions (montées, impacts, breaks, roulements). */
import { useDawStore } from '@/store/useDawStore'
import { defaultEffectParams, EFFECT_CATALOG } from '@/audio/effects'
import { findLane } from '@/audio/automation'
import { applyRolePreset } from '@/project/mixTools'
import { getInstrument } from '@/instruments'
import { uid, type AutomationLane, type AutomationPoint, type AutomationTarget, type EffectType, type MidiNote, type Track } from '@/types/project'
import { DRUM_PITCH } from './parser'
import { findTrackId } from './interpreter'
import { roleOf } from '@/audio/analyze'

const daw = () => useDawStore.getState()
const bpb = () => daw().project.timeSignature.numerator
const num = (v: string | undefined) => {
  if (v === undefined) return null
  const n = Number(v.replace(',', '.'))
  return Number.isFinite(n) ? n : null
}
const barToBeat = (bar: number) => (bar - 1) * bpb()

function parsePoints(tokens: string[], toValue: (v: number) => number): AutomationPoint[] {
  const pts: AutomationPoint[] = []
  for (const tok of tokens) {
    const m = tok.match(/^(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)$/)
    if (!m) throw new Error(`point d'automation invalide « ${tok} » (format mesure:valeur, ex. 5:0.3 ou 8.5:1)`)
    pts.push({ id: uid('ap'), beat: Math.max(0, barToBeat(Number(m[1]))), value: Math.max(0, Math.min(1.5, toValue(Number(m[2])))) })
  }
  return pts.sort((a, b) => a.beat - b.beat)
}

/** « step » : chaque valeur est tenue jusqu'au point suivant (marche d'escalier) au lieu d'une rampe. */
function stepify(pts: AutomationPoint[]) {
  const out: AutomationPoint[] = []
  pts.forEach((p, i) => {
    if (i > 0) out.push({ id: uid('ap'), beat: Math.max(out[out.length - 1].beat, p.beat - 0.02), value: pts[i - 1].value })
    out.push(p)
  })
  return out
}

function setLane(trackId: string, target: AutomationTarget, points: AutomationPoint[]) {
  const t = daw().project.tracks.find((x) => x.id === trackId)!
  const existing = findLane(t, target)
  const lanes: AutomationLane[] = (t.automation ?? []).filter((l) => l !== existing)
  if (points.length) lanes.push({ id: existing?.id ?? uid('auto'), target, points })
  daw().updateTrack(trackId, { automation: lanes })
}

function resolveEffectTarget(track: Track, spec: string): AutomationTarget {
  const [typeRaw, param = 'mix'] = spec.toLowerCase().split('.')
  const type = typeRaw as EffectType
  if (!EFFECT_CATALOG.some((e) => e.type === type)) throw new Error(`auto : « ${spec} » inconnu (volume, pan, cutoff, ou <effet>.<paramètre> comme reverb.mix)`)
  if (!(param in (defaultEffectParams(type) as object))) throw new Error(`auto : l'effet ${type} n'a pas de paramètre « ${param} »`)
  let fx = track.effects.find((e) => e.type === type)
  if (!fx) {
    daw().addEffect(track.id, type)
    fx = daw().project.tracks.find((t) => t.id === track.id)!.effects.find((e) => e.type === type)!
  }
  return { type: 'effect', effectId: fx.id, param }
}

function runAuto(a: string[], o: Record<string, string>) {
  const ref = (a[0] ?? '').toLowerCase()
  const param = (a[1] ?? '').toLowerCase()
  if (!ref || !param) throw new Error('auto : auto <piste|master> <volume|pan|cutoff|effet.param> <mesure:valeur …> (ex. auto pad volume 1:0 5:1) · auto <piste> <param> clear')
  const rest = a.slice(2)
  const clear = rest[0]?.toLowerCase() === 'clear'
  const step = o.step === 'on' || o.step === 'true'
  if (ref === 'master') {
    if (param !== 'volume' && param !== 'cutoff') throw new Error('auto master : volume ou cutoff')
    let pts = clear ? [] : parsePoints(rest, (v) => v)
    if (step) pts = stepify(pts)
    const cur = daw().project.mix?.auto ?? {}
    daw().setMix({ auto: { ...cur, [param]: pts.length ? pts : undefined } })
    return clear ? `Automation master ${param} effacée` : `Automation master ${param} : ${pts.length} points`
  }
  const id = findTrackId(ref)
  if (!id) throw new Error(`piste inconnue « ${ref} »`)
  const track = daw().project.tracks.find((t) => t.id === id)!
  let target: AutomationTarget
  let toValue = (v: number) => v
  if (param === 'volume') target = 'volume'
  else if (param === 'pan') {
    target = 'pan'
    toValue = (v) => (Math.max(-1, Math.min(1, v)) + 1) / 2
  } else if (param === 'cutoff') target = { type: 'instrument', param: 'cutoff' }
  else target = resolveEffectTarget(track, param)
  let pts = clear ? [] : parsePoints(rest, toValue)
  if (step) pts = stepify(pts)
  setLane(id, target, pts)
  return clear ? `Automation ${param} de « ${track.name} » effacée` : `Automation ${param} de « ${track.name} » : ${pts.length} points`
}

// ───────────── transitions ─────────────

function ensureFxTrack(name: string, instrumentId: string, role: 'fx' | 'texture' = 'fx') {
  const found = daw().project.tracks.find((t) => t.name === name)
  if (found) return found.id
  if (!getInstrument(instrumentId)) throw new Error(`instrument ${instrumentId} indisponible`)
  daw().addBlankTrack('midi', name)
  const id = daw().selection.trackId
  if (!id) throw new Error('impossible de créer la piste')
  daw().assignInstrument(id, instrumentId, name)
  daw().updateTrack(id, { name })
  applyRolePreset(id, role)
  return id
}

function putNote(trackId: string, startBeat: number, beats: number, pitch: number, vel: number, name: string) {
  const track = daw().project.tracks.find((t) => t.id === trackId)!
  const start = Math.max(0, startBeat)
  const dur = Math.max(0.25, beats)
  const note: MidiNote = { id: uid('note'), pitch, start: 0, duration: dur, velocity: vel }
  // remplace ce qui chevauche exactement la même plage (on peut réexécuter la commande)
  for (const c of track.midiClips) {
    if (c.start < start + dur - 0.001 && c.start + c.duration > start + 0.001) daw().removeClip(trackId, c.id)
  }
  daw().addMidiClip(trackId, { name, start, duration: dur, loopLength: dur, notes: [note], color: track.color })
}

function unrollClip(trackId: string, clipId: string) {
  const t = daw().project.tracks.find((x) => x.id === trackId)!
  const c = t.midiClips.find((x) => x.id === clipId)!
  if (c.loopLength >= c.duration - 0.001) return c
  const notes: MidiNote[] = []
  const reps = Math.ceil(c.duration / c.loopLength)
  for (let i = 0; i < reps; i++) {
    for (const n of c.notes) {
      const s = n.start + i * c.loopLength
      if (n.start < c.loopLength && s < c.duration) notes.push({ ...n, id: uid('note'), start: s, duration: Math.min(n.duration, c.duration - s) })
    }
  }
  daw().updateMidiClip(trackId, clipId, { notes, loopLength: c.duration })
  return { ...c, notes, loopLength: c.duration }
}

function fillNotes(style: string, beats: number): { pitch: number; start: number; duration: number; velocity: number }[] {
  const steps = Math.round(beats * 4)
  const out: { pitch: number; start: number; duration: number; velocity: number }[] = []
  const seqToms = [DRUM_PITCH.tom1, DRUM_PITCH.tom1, DRUM_PITCH.tom2, DRUM_PITCH.tom2, DRUM_PITCH.tom3, DRUM_PITCH.tom3, DRUM_PITCH.snare, DRUM_PITCH.snare]
  for (let i = 0; i < steps; i++) {
    const t = i / Math.max(1, steps - 1)
    const vel = Math.round(52 + t * 62)
    let pitch: number = DRUM_PITCH.snare
    if (style === 'toms') pitch = seqToms[Math.floor((i / steps) * seqToms.length)] ?? DRUM_PITCH.snare
    else if (style === 'hats') pitch = DRUM_PITCH.hat
    else if (style === 'sparse' && i % 2) continue
    out.push({ pitch, start: i * 0.25, duration: 0.2, velocity: Math.min(127, vel) })
  }
  // un coup de grosse caisse sur le temps final pour « fermer » le roulement
  out.push({ pitch: DRUM_PITCH.kick, start: Math.max(0, beats - 0.25), duration: 0.2, velocity: 112 })
  return out
}

function runFill(at: number, o: Record<string, string>) {
  const drums = daw().project.tracks.filter((t) => t.type === 'midi' && (t.instrumentId ?? '').startsWith('drums'))
  if (!drums.length) throw new Error('fill : il n’y a pas de piste de batterie')
  const beats = Math.max(1, Math.min(bpb(), num(o.beats) ?? 2))
  const style = (o.style ?? 'snare').toLowerCase()
  const end = barToBeat(at)
  const start = end - beats
  let done = 0
  for (const t of drums) {
    const clip = t.midiClips.find((c) => c.start < end - 0.001 && c.start + c.duration >= end - 0.001 && c.start <= start)
    if (!clip) continue
    const un = unrollClip(t.id, clip.id)
    const rel = start - un.start
    const kept = un.notes.filter((n) => n.start < rel - 0.001 || n.start >= rel + beats - 0.001)
    const add = fillNotes(style, beats).map((n) => ({ ...n, id: uid('note'), start: rel + n.start }))
    daw().updateMidiClip(t.id, clip.id, { notes: [...kept, ...add] })
    done++
  }
  if (!done) throw new Error(`fill : aucune batterie ne joue juste avant la mesure ${at}`)
  return `Roulement (${style}) sur les ${beats} derniers temps avant la mesure ${at}`
}

function runTransition(a: string[], o: Record<string, string>): string {
  const kind = (a[0] ?? '').toLowerCase()
  const at = num(o.at)
  const bars = Math.max(0.5, num(o.bars) ?? 2)
  if (!kind) throw new Error('transition : transition <riser|impact|sweep|drop|breakdown|fill|build|swell> at=<mesure> [bars=2]')
  if (at === null || at < 1) throw new Error('transition : précise la mesure d’arrivée avec at=<mesure> (ex. at=9 = le refrain qui commence à la mesure 9)')
  const dur = bars * bpb()
  const here = barToBeat(at)
  const mixAuto = () => daw().project.mix?.auto ?? {}
  const addPoints = (param: 'volume' | 'cutoff', pts: [number, number][]) => {
    const cur = mixAuto()
    const lo = Math.min(...pts.map((p) => p[0])) - 0.001
    const hi = Math.max(...pts.map((p) => p[0])) + 0.001
    // on remplace ce qui occupait déjà cette plage : relancer la commande ne s'accumule pas
    const kept = (cur[param] ?? []).filter((p) => p.beat < lo || p.beat > hi)
    const merged = [...kept, ...pts.map(([beat, value]) => ({ id: uid('ap'), beat: Math.max(0, beat), value }))].sort((x, y) => x.beat - y.beat)
    daw().setMix({ auto: { ...cur, [param]: merged } })
  }
  switch (kind) {
    case 'riser': {
      const id = ensureFxTrack('FX · montée', 'fx-riser')
      putNote(id, here - dur, dur, 60, 100, 'Montée')
      return `Montée de ${bars} mesure(s) jusqu’à la mesure ${at}`
    }
    case 'swell': {
      const id = ensureFxTrack('FX · swell', 'fx-swell')
      putNote(id, here - dur, dur, 60, 100, 'Swell')
      return `Swell inversé jusqu’à la mesure ${at}`
    }
    case 'impact': {
      const id = ensureFxTrack('FX · impact', 'fx-impact')
      putNote(id, here, 4, 36, 118, 'Impact')
      return `Impact à la mesure ${at}`
    }
    case 'sweep': {
      const up = (o.dir ?? 'up') !== 'down'
      if (up) addPoints('cutoff', [[here - dur, 0.3], [here - 0.02, 1], [here, 1]])
      else addPoints('cutoff', [[here, 1], [here + dur, 0.3]])
      return `Filtre ${up ? 'qui s’ouvre' : 'qui se ferme'} sur ${bars} mesure(s) ${up ? 'avant' : 'après'} la mesure ${at}`
    }
    case 'drop': {
      const beat = Math.min(2, num(o.beats) ?? 1)
      addPoints('volume', [[here - beat - 0.03, 1], [here - beat, 0], [here - 0.02, 0], [here, 1]])
      const id = ensureFxTrack('FX · impact', 'fx-impact')
      putNote(id, here, 4, 36, 118, 'Impact')
      return `Silence d’${beat} temps avant la mesure ${at}, puis impact`
    }
    case 'fill':
      return runFill(at, o)
    case 'breakdown': {
      // retire batterie et basse pendant `bars` mesures à partir de at, filtre le reste
      const target = daw().project.tracks.filter((t) => ['drums', 'bass'].includes(roleOf(t)))
      for (const t of target) {
        const lane = findLane(t, 'volume')
        const old = lane?.points ?? []
        const pts: AutomationPoint[] = [
          ...old,
          { id: uid('ap'), beat: here - 0.02, value: 1 },
          { id: uid('ap'), beat: here, value: 0 },
          { id: uid('ap'), beat: here + dur - 0.02, value: 0 },
          { id: uid('ap'), beat: here + dur, value: 1 },
        ].sort((x, y) => x.beat - y.beat)
        setLane(t.id, 'volume', pts)
      }
      addPoints('cutoff', [[here - 0.02, 1], [here + 1, 0.45], [here + dur - 1, 0.45], [here + dur, 1]])
      return `Break de ${bars} mesure(s) dès la mesure ${at} (${target.length} piste(s) retirée(s), filtre fermé)`
    }
    case 'build': {
      const out: string[] = []
      out.push(runTransition(['riser'], { at: String(at), bars: String(bars) }))
      out.push(runTransition(['sweep'], { at: String(at), bars: String(bars) }))
      try {
        out.push(runFill(at, { beats: '2', style: 'snare' }))
      } catch {
        /* pas de batterie : tant pis */
      }
      out.push(runTransition(['impact'], { at: String(at) }))
      return out.join('\n')
    }
  }
  throw new Error(`transition : type inconnu « ${kind} » (riser, swell, impact, sweep, drop, breakdown, fill, build)`)
}

export function runTransitionTool(name: string, a: string[], o: Record<string, string>) {
  return name === 'auto' ? runAuto(a, o) : runTransition(a, o)
}
