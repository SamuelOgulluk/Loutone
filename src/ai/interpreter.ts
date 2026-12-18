import { useDawStore } from '@/store/useDawStore'
import { useModesStore, type SongSection } from '@/store/useModesStore'
import { audioEngine } from '@/audio/engine'
import { getInstrument, listInstruments } from '@/instruments'
import { EFFECT_CATALOG } from '@/audio/effects'
import { chordToNotes, parseChord } from '@/midi/chords'
import { sectionHits } from '@/ui/ModesPanel/modesShared'
import { applyModesToProject } from '@/project/applyModes'
import { uid, type EffectType, type MidiNote } from '@/types/project'
import {
  GROOVE_PRESETS,
  SECTION_KINDS,
  getGroove,
  grooveToCells,
  resolveDegreeToChord,
  type SectionKind,
} from '@/midi/progressions'
import { BASSES, STYLES, type StyleId } from '@/ui/ModesPanel/accompaniment'
import { MELODY_INSTRUMENTS, MELODY_STYLES } from '@/ui/ModesPanel/melody'
import { togglePlay } from '@/ui/hooks/useTransport'
import { DRUM_PITCH, noteToMidi, parseScript, type ClipItem, type Cmd, type ParseError } from './parser'

export type LogEntry = { line: number; level: 'ok' | 'say' | 'error'; text: string }
export type RunResult = { ok: boolean; errors: ParseError[]; log: LogEntry[] }
export type RunOptions = {
  /** Exécute pas à pas, avec des pauses, pour que l'utilisateur voie la composition se construire. */
  animate?: boolean
  signal?: AbortSignal
  onLog?: (entry: LogEntry) => void
}

const aliases = new Map<string, string>()
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const daw = () => useDawStore.getState()

const plain = (x: string) =>
  x
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '')

export function findTrackId(ref: string): string | null {
  const project = daw().project
  const byAlias = aliases.get(ref)
  if (byAlias && project.tracks.some((t) => t.id === byAlias)) return byAlias
  const byName = project.tracks.find((t) => t.name.toLowerCase() === ref || t.id === ref)
  if (byName) return byName.id
  // « melodie » désigne « Mélodie », « fx-montee » désigne « FX · montée » : accents et ponctuation ignorés
  const key = plain(ref)
  return key ? (project.tracks.find((t) => plain(t.name) === key)?.id ?? null) : null
}

class ScriptError extends Error {}
const fail = (msg: string): never => {
  throw new ScriptError(msg)
}

/** « Am:2 » = l'accord Am dure 2 temps. */
export function splitDur(token: string): { name: string; beats?: number } {
  const m = token.match(/^(.+):(\d+(?:\.\d+)?)$/)
  return m ? { name: m[1], beats: Number(m[2]) } : { name: token }
}

function chordNames(tokens: string[], line: number) {
  const { key } = useModesStore.getState()
  return tokens.map((raw) => {
    const t = splitDur(raw).name
    const chord = resolveDegreeToChord(t, key)
    if (!chord || !parseChord(chord)) fail(`ligne ${line} : accord inconnu « ${t} »`)
    return chord
  })
}

function buildNotes(items: ClipItem[], beats: number, bpb: number): MidiNote[] {
  const notes: MidiNote[] = []
  const add = (pitch: number, start: number, duration: number, velocity: number) => {
    if (start >= beats - 0.001) return
    notes.push({ id: uid('note'), pitch, start, duration: Math.max(0.05, Math.min(duration, beats - start)), velocity })
  }
  for (const item of items) {
    if (item.k === 'chords') {
      chordNames(item.chords, item.line) // valide les accords
      const parts = item.chords.map(splitDur)
      let pattern: number[] = []
      if (item.rhythm) {
        if (!GROOVE_PRESETS.some((g) => g.id === item.rhythm)) {
          fail(`ligne ${item.line} : rythme inconnu « ${item.rhythm} » (${GROOVE_PRESETS.map((g) => g.id).join(', ')})`)
        }
        pattern = grooveToCells(getGroove(item.rhythm!), bpb).map((c) => c.beats)
      }
      const manual = parts.some((p) => p.beats !== undefined) || item.every !== undefined
      const hits = sectionHits(
        parts.map((p) => p.name),
        manual ? parts.map((p) => p.beats ?? item.every ?? bpb) : undefined,
        useModesStore.getState().key,
        pattern,
        beats,
        bpb,
      )
      for (const h of hits) {
        const parsed = parseChord(h.chord, 3)
        if (parsed && h.dur > 0.05) {
          for (const n of chordToNotes(parsed, h.start, h.dur * 0.95, item.vel ?? 84)) notes.push({ ...n, id: uid('note') })
        }
      }
    } else if (item.k === 'drum') {
      const steps = item.steps.replace(/[|\s]/g, '')
      const stepBeat = 4 / 16
      for (let i = 0; i * stepBeat < beats - 0.001; i++) {
        const ch = steps[i % steps.length]
        if (ch === 'x') add(DRUM_PITCH[item.lane], i * stepBeat, 0.2, 98)
        else if (ch === 'X') add(DRUM_PITCH[item.lane], i * stepBeat, 0.2, 122)
        else if (ch === 'o') add(DRUM_PITCH[item.lane], i * stepBeat, 0.2, 56)
      }
    } else if (item.k === 'seq') {
      const stepBeat = 4 / item.grid
      const len = item.tokens.length
      if (!len) continue
      const patBeats = len * stepBeat
      for (let off = 0; off < beats - 0.001; off += patBeats) {
        let cur: { pitch: number; start: number } | null = null
        const close = (end: number) => {
          if (cur) add(cur.pitch, cur.start, end - cur.start, item.vel ?? 90)
          cur = null
        }
        for (let i = 0; i < len; i++) {
          const t = item.tokens[i]
          const at = off + i * stepBeat
          if (t === '-') continue
          close(at)
          if (t === '.') continue
          cur = { pitch: noteToMidi(t)!, start: at }
        }
        close(off + patBeats)
      }
    } else {
      add(item.pitch, item.beat, item.dur, item.vel)
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
}

/** Piste protégée par l'humain : l'IA n'y touche pas. */
function locked(ref: string): string | null {
  const id = findTrackId(ref)
  const t = id ? daw().project.tracks.find((x) => x.id === id) : null
  return t?.aiLocked ? `la piste « ${t.name} » est protégée par l'utilisateur (verrou) : ne la modifie pas, crée une autre piste à la place` : null
}

type Ctx = { animate: boolean; signal?: AbortSignal; pendingSections: SongSection[] | null }

async function exec(cmd: Cmd, ctx: Ctx): Promise<string> {
  const s = daw()
  const bpb = s.project.timeSignature.numerator
  switch (cmd.t) {
    case 'tempo':
      s.setBpm(cmd.bpm)
      return `Tempo ${cmd.bpm}`
    case 'time':
      s.setTimeSignature(cmd.num, cmd.den)
      return `Mesure ${cmd.num}/${cmd.den}`
    case 'key':
      useModesStore.getState().setKey({ tonic: cmd.tonic, mode: cmd.mode })
      return `Tonalité ${cmd.tonic} ${cmd.mode === 'maj' ? 'majeur' : 'mineur'}`
    case 'title':
      s.setName(cmd.name)
      return `Titre « ${cmd.name} »`
    case 'track': {
      const lk = locked(cmd.id)
      if (lk) return fail(lk)
      const inst = getInstrument(cmd.inst)
      if (!inst) return fail(`instrument inconnu « ${cmd.inst} » (${listInstruments().map((i) => i.id).join(', ')})`)
      let id = findTrackId(cmd.id)
      if (id) {
        s.assignInstrument(id, cmd.inst, inst.name)
      } else {
        s.addBlankTrack('midi', cmd.name ?? inst.name)
        id = daw().selection.trackId
        if (!id) return fail('impossible de créer la piste')
        s.assignInstrument(id, cmd.inst, inst.name)
      }
      aliases.set(cmd.id, id)
      if (cmd.name) daw().updateTrack(id, { name: cmd.name })
      if (ctx.animate) await sleep(450)
      return `Piste « ${cmd.name ?? inst.name} » (${inst.name})`
    }
    case 'clip': {
      const lk = locked(cmd.track)
      if (lk) return fail(lk)
      const trackId = findTrackId(cmd.track)
      if (!trackId) return fail(`piste inconnue « ${cmd.track} » : crée-la d'abord avec « track »`)
      const track = daw().project.tracks.find((t) => t.id === trackId)!
      const start = (cmd.bar - 1) * bpb
      const duration = cmd.bars * bpb
      const notes = buildNotes(cmd.body, duration, bpb)
      // Un clip remplace tout clip qui le chevauche sur la même piste
      for (const c of track.midiClips) {
        if (c.start < start + duration - 0.001 && c.start + c.duration > start + 0.001) daw().removeClip(trackId, c.id)
      }
      const clipId = uid('clip')
      daw().addMidiClip(trackId, {
        id: clipId,
        name: cmd.name ?? track.name,
        start,
        duration,
        loopLength: duration,
        notes: [],
        color: track.color,
      })
      daw().setSelection({ trackId, clipId, selectedClipIds: [clipId], noteIds: [], effectId: null })
      if (ctx.animate) {
        daw().setMainView('arrange')
        daw().setPianoRollOpen(true)
        const chunks = Math.min(notes.length, 28)
        const size = Math.max(1, Math.ceil(notes.length / Math.max(1, chunks)))
        for (let i = size; i < notes.length + size; i += size) {
          if (ctx.signal?.aborted) break
          daw().updateMidiClip(trackId, clipId, { notes: notes.slice(0, i) })
          await sleep(55)
        }
        if (ctx.signal?.aborted) return 'Interrompu'
        await sleep(250)
      } else {
        daw().updateMidiClip(trackId, clipId, { notes })
      }
      return `Clip « ${cmd.name ?? track.name} » : ${notes.length} notes, mesures ${cmd.bar}–${cmd.bar + cmd.bars - 1}`
    }
    case 'mix': {
      if (cmd.track === 'auto') {
        const { autoMix } = await import('@/project/mixTools')
        const target = Number(cmd.opts.target ?? -14)
        const res = await autoMix(Number.isFinite(target) ? target : -14)
        return `Auto-mix terminé\n${res.lines.join('\n')}`
      }
      const lk = locked(cmd.track)
      if (lk) return fail(lk)
      const trackId = findTrackId(cmd.track)
      if (!trackId) return fail(`piste inconnue « ${cmd.track} »`)
      const patch: Record<string, number | boolean> = {}
      const o = cmd.opts
      const vol = Number(o.vol ?? o.volume)
      if (Number.isFinite(vol) && (o.vol ?? o.volume) !== undefined) patch.volume = Math.max(0, Math.min(1.5, vol))
      const pan = Number(o.pan)
      if (Number.isFinite(pan) && o.pan !== undefined) patch.pan = Math.max(-1, Math.min(1, pan))
      if (o.mute === true) patch.mute = true
      if (o.unmute === true) patch.mute = false
      if (o.solo === true) patch.solo = true
      if (o.unsolo === true) patch.solo = false
      const rev = Number(o.reverb)
      const eco = Number(o.echo)
      if ((o.reverb !== undefined && Number.isFinite(rev)) || (o.echo !== undefined && Number.isFinite(eco))) {
        const cur = daw().project.tracks.find((t) => t.id === trackId)?.sends ?? { reverb: 0, echo: 0 }
        ;(patch as Record<string, unknown>).sends = {
          reverb: o.reverb !== undefined && Number.isFinite(rev) ? Math.max(0, Math.min(1, rev)) : cur.reverb,
          echo: o.echo !== undefined && Number.isFinite(eco) ? Math.max(0, Math.min(1, eco)) : cur.echo,
        }
      }
      daw().updateTrack(trackId, patch)
      return `Mixage « ${cmd.track} »`
    }
    case 'fx': {
      const lk = locked(cmd.track)
      if (lk) return fail(lk)
      const trackId = findTrackId(cmd.track)
      if (!trackId) return fail(`piste inconnue « ${cmd.track} »`)
      if (!EFFECT_CATALOG.some((e) => e.type === cmd.type)) {
        return fail(`effet inconnu « ${cmd.type} » (${EFFECT_CATALOG.map((e) => e.type).join(', ')})`)
      }
      daw().addEffect(trackId, cmd.type as EffectType)
      const track = daw().project.tracks.find((t) => t.id === trackId)!
      const fx = track.effects[track.effects.length - 1]
      if (fx && Object.keys(cmd.params).length) daw().updateEffect(trackId, fx.id, cmd.params as never)
      return `Effet ${cmd.type} sur « ${cmd.track} »`
    }
    case 'loop':
      if (cmd.off) s.setLoop(false)
      else s.setLoop(true, (cmd.from! - 1) * bpb, cmd.to! * bpb)
      return cmd.off ? 'Boucle désactivée' : `Boucle mesures ${cmd.from}–${cmd.to}`
    case 'sections-clear':
      ctx.pendingSections = []
      return 'Structure vidée'
    case 'section': {
      if (!SECTION_KINDS.includes(cmd.kind as SectionKind)) return fail(`type de section inconnu « ${cmd.kind} » (${SECTION_KINDS.join(', ')})`)
      chordNames(cmd.tokens, cmd.line)
      const parts = cmd.tokens.map(splitDur)
      const sec: SongSection = {
        id: uid('sec'),
        kind: cmd.kind as SectionKind,
        bars: Math.min(32, cmd.bars),
        tokens: parts.map((p) => p.name),
        beats: parts.some((p) => p.beats !== undefined) ? parts.map((p) => p.beats ?? bpb) : undefined,
        style: cmd.style as StyleId | undefined,
      }
      if (cmd.style && !STYLES.some((x) => x.id === cmd.style)) return fail(`style inconnu « ${cmd.style} » (${STYLES.map((x) => x.id).join(', ')})`)
      const modes = useModesStore.getState()
      if (ctx.pendingSections) {
        ctx.pendingSections.push(sec)
        modes.replaceSections([...ctx.pendingSections])
        modes.setActive(sec.id)
      } else {
        modes.replaceSections([...modes.sections, sec])
        modes.setActive(sec.id)
      }
      daw().setMainView('modes')
      if (ctx.animate) await sleep(450)
      return `Section ${cmd.kind} (${cmd.bars} mes.)`
    }
    case 'groove': {
      if (!GROOVE_PRESETS.some((g) => g.id === cmd.id)) return fail(`groove inconnu « ${cmd.id} » (${GROOVE_PRESETS.map((g) => g.id).join(', ')})`)
      useModesStore.getState().setRhythm(grooveToCells(getGroove(cmd.id), bpb), cmd.id)
      return `Groove ${cmd.id}`
    }
    case 'melody': {
      const patch: Record<string, unknown> = {}
      const o = cmd.opts
      if (o.off === true) {
        for (const sec of useModesStore.getState().sections) useModesStore.getState().updateSection(sec.id, { melodyOff: true })
        return 'Mélodie désactivée'
      }
      for (const sec of useModesStore.getState().sections) if (sec.melodyOff) useModesStore.getState().updateSection(sec.id, { melodyOff: undefined })
      if (cmd.style) {
        if (!MELODY_STYLES.some((x) => x.id === cmd.style)) return fail(`style de mélodie inconnu « ${cmd.style} » (${MELODY_STYLES.map((x) => x.id).join(', ')})`)
        patch.style = cmd.style
      }
      if (typeof o.density === 'string' && ['low', 'mid', 'high'].includes(o.density)) patch.density = o.density
      if (typeof o.range === 'string' && ['low', 'mid', 'high'].includes(o.range)) patch.range = o.range
      if (typeof o.inst === 'string') {
        if (!MELODY_INSTRUMENTS.some((x) => x.id === o.inst)) return fail(`instrument de mélodie inconnu « ${o.inst} » (${MELODY_INSTRUMENTS.map((x) => x.id).join(', ')})`)
        patch.instrument = o.inst
      }
      if (typeof o.seed === 'string' && Number.isFinite(Number(o.seed))) patch.seed = Number(o.seed)
      useModesStore.getState().setMelody(patch)
      return `Mélodie ${cmd.style ?? ''}`.trim()
    }
    case 'accomp': {
      const patch: Record<string, unknown> = {}
      if (cmd.style) {
        if (!STYLES.some((x) => x.id === cmd.style)) return fail(`style inconnu « ${cmd.style} » (${STYLES.map((x) => x.id).join(', ')})`)
        patch.style = cmd.style
      }
      const o = cmd.opts
      if (typeof o.bass === 'string') {
        if (!BASSES.some((x) => x.id === o.bass)) return fail(`basse inconnue « ${o.bass} » (${BASSES.map((x) => x.id).join(', ')})`)
        patch.bass = o.bass
      }
      if (o.voicing === 'open' || o.voicing === 'close') patch.voicing = o.voicing
      if (typeof o.feel === 'string' && ['soft', 'normal', 'strong'].includes(o.feel)) patch.feel = o.feel
      if (typeof o.octave === 'string' && Number.isFinite(Number(o.octave))) patch.octave = Math.max(-1, Math.min(1, Math.round(Number(o.octave))))
      if (o.swing === true || o.swing === 'on') patch.swing = true
      if (o.swing === 'off') patch.swing = false
      if (o.humanize === 'off') patch.humanize = false
      if (o.humanize === 'on') patch.humanize = true
      useModesStore.getState().setAccomp(patch)
      return `Accompagnement ${cmd.style ?? ''}`.trim()
    }
    case 'apply': {
      const res = applyModesToProject(cmd.part ? [cmd.part] : undefined)
      if (!res.ok) return fail(res.message)
      return res.message
    }
    case 'play': {
      if (cmd.bar !== undefined) {
        audioEngine.seek((cmd.bar - 1) * bpb)
        daw().setPositionBeat((cmd.bar - 1) * bpb)
      }
      if (!daw().playing) await togglePlay()
      return 'Lecture'
    }
    case 'stop':
      audioEngine.pause()
      daw().setPlaying(false)
      return 'Stop'
    case 'show':
      s.setMainView(cmd.view)
      return `Vue ${cmd.view}`
    case 'tool': {
      if (['role', 'duck', 'feel', 'auto'].includes(cmd.name) && cmd.args[0]) {
        const lk = locked(cmd.args[0])
        if (lk) return fail(lk)
      }
      const { runTool } = await import('./toolCmds')
      try {
        return await runTool(cmd.name, cmd.args, cmd.opts, ctx.animate)
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e))
      }
    }
    case 'sample': {
      const { runSample } = await import('./sampleCmd')
      try {
        return await runSample(cmd.verb, cmd.args, cmd.opts)
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e))
      }
    }
    case 'say':
      if (ctx.animate) await sleep(Math.min(1800, 300 + cmd.text.length * 25))
      return cmd.text
    case 'wipe': {
      const lk = locked(cmd.track)
      if (lk) return fail(lk)
      const trackId = findTrackId(cmd.track)
      if (!trackId) return fail(`piste inconnue « ${cmd.track} »`)
      const track = daw().project.tracks.find((t) => t.id === trackId)!
      for (const c of [...track.midiClips]) daw().removeClip(trackId, c.id)
      return `Clips de « ${cmd.track} » supprimés`
    }
    case 'delete': {
      const lk = locked(cmd.track)
      if (lk) return fail(lk)
      const trackId = findTrackId(cmd.track)
      if (!trackId) return fail(`piste inconnue « ${cmd.track} »`)
      daw().removeTrack(trackId)
      aliases.delete(cmd.track)
      return `Piste « ${cmd.track} » supprimée`
    }
    case 'clear':
      const kept = daw().project.tracks.filter((t) => t.aiLocked).length
      for (const t of [...daw().project.tracks]) if (!t.aiLocked) daw().removeTrack(t.id)
      aliases.clear()
      return kept ? `Projet vidé (${kept} piste(s) protégée(s) conservée(s))` : 'Projet vidé'
  }
}

export async function runScript(source: string, opts: RunOptions = {}): Promise<RunResult> {
  const { cmds, errors } = parseScript(source)
  const log: LogEntry[] = []
  const push = (e: LogEntry) => {
    log.push(e)
    opts.onLog?.(e)
  }
  // Rien n'est exécuté si le script contient une erreur de syntaxe : l'IA corrige et renvoie.
  if (errors.length) {
    for (const e of errors) push({ line: e.line, level: 'error', text: e.message })
    return { ok: false, errors, log }
  }
  const ctx: Ctx = { animate: opts.animate ?? false, signal: opts.signal, pendingSections: null }
  const runErrors: ParseError[] = []
  for (const cmd of cmds) {
    if (opts.signal?.aborted) {
      push({ line: cmd.line, level: 'error', text: 'Interrompu' })
      break
    }
    try {
      const text = await exec(cmd, ctx)
      push({ line: cmd.line, level: cmd.t === 'say' ? 'say' : 'ok', text })
      if (ctx.animate && cmd.t !== 'clip' && cmd.t !== 'track' && cmd.t !== 'say' && cmd.t !== 'section') await sleep(160)
    } catch (e) {
      const message = e instanceof ScriptError ? e.message.replace(/^ligne \d+ : /, '') : String(e)
      runErrors.push({ line: cmd.line, message })
      push({ line: cmd.line, level: 'error', text: message })
      break
    }
  }
  return { ok: runErrors.length === 0, errors: runErrors, log }
}
