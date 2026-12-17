import { useDawStore } from '@/store/useDawStore'
import { useModesStore } from '@/store/useModesStore'
import { TRACK_COLORS, uid } from '@/types/project'
import { SECTION_LABELS } from '@/midi/progressions'
import type { MidiNote } from '@/types/project'
import { accompanimentForSection } from '@/ui/ModesPanel/accompaniment'
import { melodyForSection } from '@/ui/ModesPanel/melody'

/** Envoie la structure de Modes dans l'arrangement : un clip de piano par section. */
export type ApplyPart = 'accomp' | 'melody'

/** Envoie une ou plusieurs parties de Modes dans l'arrangement, chacune sur sa propre piste. */
export function applyModesToProject(parts: ApplyPart[] = ['accomp', 'melody']): { ok: boolean; message: string } {
  const daw = useDawStore.getState()
  const { key, sections, rhythmCells, accomp, melody } = useModesStore.getState()
  const beatsPerBar = daw.project.timeSignature.numerator
  const pattern = rhythmCells.map((c) => c.beats)

  let cursor = 0
  type Clip = { name: string; start: number; duration: number; chords: MidiNote[]; bass: MidiNote[]; melody: MidiNote[] }
  const clips: Clip[] = []
  sections.forEach((section, idx) => {
    const sectionBeats = Math.max(1, section.bars) * beatsPerBar
    const toMidi = (list: { pitch: number; start: number; duration: number; velocity: number }[]) =>
      list.map((n) => ({ id: '', pitch: n.pitch, start: n.start, duration: n.duration, velocity: n.velocity }))
    const acc = parts.includes('accomp')
      ? accompanimentForSection(section.tokens, section.beats, section.style, key, pattern, sectionBeats, beatsPerBar, accomp)
      : []
    const mel =
      parts.includes('melody') && !section.melodyOff
        ? melodyForSection(section.tokens, section.beats, key, pattern, sectionBeats, beatsPerBar, melody, idx)
        : []
    if (acc.length || mel.length) {
      clips.push({
        name: SECTION_LABELS[section.kind],
        start: cursor,
        duration: sectionBeats,
        chords: toMidi(acc.filter((n) => n.layer === 'chords')),
        bass: toMidi(acc.filter((n) => n.layer === 'bass')),
        melody: toMidi(mel),
      })
    }
    cursor += sectionBeats
  })
  if (!clips.length) return { ok: false, message: 'Rien à envoyer : aucune section avec des accords valides' }

  const ensureTrack = (instrumentId: string, label: string) => {
    const tracks = () => useDawStore.getState().project.tracks
    let track = tracks().find((t) => t.type === 'midi' && t.name === label && t.instrumentId === instrumentId)
    if (!track) track = tracks().find((t) => t.type === 'midi' && t.instrumentId === instrumentId && label !== 'Mélodie' && !tracks().some((x) => x.name === 'Mélodie' && x.id === t.id))
    if (!track) {
      daw.addBlankTrack('midi')
      const trackId = useDawStore.getState().selection.trackId
      if (trackId) {
        daw.assignInstrument(trackId, instrumentId, label)
        daw.updateTrack(trackId, { name: label })
      }
      track = tracks().find((t) => t.id === trackId)
    }
    return track
  }
  const piano = parts.includes('accomp') ? ensureTrack('piano', 'Piano') : undefined
  if (parts.includes('accomp') && !piano) return { ok: false, message: 'Impossible de créer la piste piano' }
  const bassTrack = parts.includes('accomp') && clips.some((c) => c.bass.length) ? ensureTrack('bass', 'Basse') : undefined
  const melTrack = parts.includes('melody') && clips.some((c) => c.melody.length) ? ensureTrack(melody.instrument, 'Mélodie') : undefined

  const put = (track: NonNullable<typeof piano>, name: string, start: number, duration: number, notes: MidiNote[]) => {
    const id = uid('clip')
    // remplace ce qui occupe déjà cet endroit sur la piste : on peut ré-envoyer après avoir changé d'avis
    for (const c of useDawStore.getState().project.tracks.find((t) => t.id === track.id)?.midiClips ?? []) {
      if (c.start < start + duration - 0.001 && c.start + c.duration > start + 0.001) daw.removeClip(track.id, c.id)
    }
    daw.addMidiClip(track.id, {
      id,
      name,
      start,
      duration,
      loopLength: duration,
      notes: notes.map((n) => ({ ...n, id: uid('note') })),
      color: track.color || TRACK_COLORS[0],
    })
    return id
  }
  let lastClipId = ''
  let lastTrackId = ''
  for (const clip of clips) {
    if (piano && clip.chords.length) {
      lastClipId = put(piano, clip.name, clip.start, clip.duration, clip.chords)
      lastTrackId = piano.id
    }
    if (bassTrack && clip.bass.length) put(bassTrack, clip.name, clip.start, clip.duration, clip.bass)
    if (melTrack && clip.melody.length) {
      lastClipId = put(melTrack, clip.name, clip.start, clip.duration, clip.melody)
      lastTrackId = melTrack.id
    }
  }
  daw.setLoop(true, 0, cursor)
  if (lastTrackId) daw.setSelection({ trackId: lastTrackId, clipId: lastClipId, selectedClipIds: [lastClipId], noteIds: [], effectId: null })
  daw.setPianoRollOpen(true)
  daw.setMainView('arrange')
  return { ok: true, message: `${clips.length} section${clips.length > 1 ? 's' : ''} envoyée${clips.length > 1 ? 's' : ''}` }
}
