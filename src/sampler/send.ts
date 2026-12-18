import { audioEngine } from '@/audio/engine'
import { useDawStore } from '@/store/useDawStore'
import { crop, makeBuffer, channelsOf } from '@/sampler/dsp'
import { uid } from '@/types/project'

export type ClipRef = { trackId: string; clipId: string; label: string }

export function listAudioClips(): ClipRef[] {
  const out: ClipRef[] = []
  for (const t of useDawStore.getState().project.tracks) {
    for (const c of t.audioClips) if (audioEngine.getBuffer(c.bufferKey)) out.push({ trackId: t.id, clipId: c.id, label: `${t.name} · ${c.name}` })
  }
  return out
}

/** Copie la portion de buffer utilisée par un clip de l'arrangement. */
export function bufferOfClip(ref: ClipRef) {
  const { project } = useDawStore.getState()
  const clip = project.tracks.find((t) => t.id === ref.trackId)?.audioClips.find((c) => c.id === ref.clipId)
  if (!clip) return null
  const buf = audioEngine.getBuffer(clip.bufferKey)
  if (!buf) return null
  const sec = (beats: number) => (beats * 60) / project.bpm
  const from = sec(clip.offset)
  const to = Math.min(buf.duration, from + sec(clip.loopLength))
  return { name: clip.name, buffer: to - from > 0.01 ? crop(buf, from, to) : buf }
}

export async function decodeFile(file: File) {
  await audioEngine.init()
  const raw = await file.arrayBuffer()
  return audioEngine.ctx!.decodeAudioData(raw)
}

/** Dépose des sons à la suite sur une piste audio « Sampler » (créée au besoin). */
export function sendToArrangement(items: { name: string; buffer: AudioBuffer }[]) {
  const daw = useDawStore.getState()
  let track = daw.project.tracks.find((t) => t.type === 'audio' && t.name === 'Sampler')
  if (!track) {
    daw.addBlankTrack('audio', 'Sampler')
    const id = useDawStore.getState().selection.trackId
    track = useDawStore.getState().project.tracks.find((t) => t.id === id)
    if (track) daw.updateTrack(track.id, { name: 'Sampler' })
  }
  if (!track) return false
  const bpm = useDawStore.getState().project.bpm
  const ends = track.audioClips.map((c) => c.start + c.duration)
  // à la mesure suivante, après ce qui est déjà posé
  let cursor = ends.length ? Math.ceil(Math.max(...ends) / 4) * 4 : 0
  let lastId = ''
  for (const it of items) {
    const key = uid('buf')
    audioEngine.setBuffer(key, it.buffer)
    const duration = (it.buffer.duration * bpm) / 60
    const id = uid('clip')
    useDawStore.getState().addAudioClip(track.id, {
      id,
      name: it.name,
      start: cursor,
      duration,
      loopLength: duration,
      offset: 0,
      bufferKey: key,
      color: track.color,
    })
    lastId = id
    cursor += duration
  }
  useDawStore.getState().setSelection({ trackId: track.id, clipId: lastId, selectedClipIds: [lastId], noteIds: [], effectId: null })
  useDawStore.getState().setMainView('arrange')
  return true
}

/** Boucle de batterie synthétique : de quoi essayer le Sampler sans fichier. */
export function demoLoop() {
  const sr = 44100
  const bpm = 96
  const beat = 60 / bpm
  const x = new Float32Array(Math.ceil(beat * 8 * sr))
  const hit = (t: number, f0: number, dec: number, amp: number, noise: boolean) => {
    const i0 = Math.floor(t * sr)
    for (let i = 0; i < sr * 0.4 && i0 + i < x.length; i++) {
      const tt = i / sr
      const env = Math.exp(-tt / dec)
      const fr = f0 * (1 + 2.2 * Math.exp(-tt * 28))
      x[i0 + i] += amp * env * (noise ? Math.random() * 2 - 1 : Math.sin(2 * Math.PI * fr * tt))
    }
  }
  const bass = (t: number, midi: number, len: number) => {
    const i0 = Math.floor(t * sr)
    const f = 440 * Math.pow(2, (midi - 69) / 12)
    for (let i = 0; i < len * sr && i0 + i < x.length; i++) {
      const tt = i / sr
      x[i0 + i] += 0.28 * Math.sin(2 * Math.PI * f * tt) * Math.min(1, tt * 80) * Math.max(0, 1 - tt / len)
    }
  }
  for (let b = 0; b < 8; b++) {
    const t = b * beat
    if (b % 4 === 0 || b % 4 === 2) hit(t, 52, 0.14, 0.95, false)
    if (b % 4 === 1 || b % 4 === 3) hit(t, 190, 0.09, 0.55, true)
    hit(t, 0, 0.025, 0.16, true)
    hit(t + beat / 2, 0, 0.025, 0.12, true)
    bass(t, [33, 33, 36, 31][Math.floor(b / 2) % 4], beat * 0.9)
  }
  return { name: 'Boucle d’exemple', buffer: makeBuffer([x], sr), bpm }
}

export { channelsOf }
