import type { Project, Track } from '@/types/project'
import { clipLoopLength } from '@/types/project'
import { beatsToSeconds } from '@/midi/notes'
import { getInstrument } from '@/instruments'
import { EffectChain } from './effects'
import { applyFeel, duckTriggerBeats, MixBus, scheduleDuck, wireTrackSends } from './mixGraph'
import { mixOf } from '@/types/project'
import {
  findLane,
  interpolateAutomation,
  mapNormalizedToCutoff,
  scheduleAudioParamCurve,
  sortPoints,
} from './automation'
import { audioEngine } from './engine'
import { downloadBlob, isTauri } from '@/util/download'

const TAIL_SEC = 1.5
const DEFAULT_BEATS = 16

export type ExportFormat = 'wav' | 'mp3' | 'flac'

export type ExportOptions = {
  format: ExportFormat
  sampleRate: 44100 | 48000 | 96000
  bitDepth: 16 | 24 | 32
  mp3Bitrate: 96 | 128 | 160 | 192 | 256 | 320
  flacCompression: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
}

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  wav: 'WAV',
  mp3: 'MP3',
  flac: 'FLAC',
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  format: 'wav',
  sampleRate: 44100,
  bitDepth: 16,
  mp3Bitrate: 192,
  flacCompression: 5,
}

export function projectExportBeats(project: Project) {
  let end = Math.max(project.lengthBeats || 0, DEFAULT_BEATS)
  if (project.loopEnabled && project.loopEnd > project.loopStart) {
    end = Math.max(end, project.loopEnd)
  }
  for (const track of project.tracks) {
    for (const c of track.midiClips) end = Math.max(end, c.start + c.duration)
    for (const c of track.audioClips) end = Math.max(end, c.start + c.duration)
  }
  return end
}

export type RenderOptions = {
  rate?: number
  /** Ne rend que N temps (analyse rapide)… */
  maxBeats?: number
  /** …à partir de ce temps (0 = début du morceau). */
  fromBeat?: number
  /** Sort aussi chaque piste séparément (après le fader), pour l'analyse. */
  stems?: boolean
}

export type RenderResult = { master: AudioBuffer; stems: { trackId: string; buffer: AudioBuffer }[] }

export async function renderProject(project: Project, opts: RenderOptions = {}): Promise<RenderResult> {
  const fullBeats = projectExportBeats(project)
  const offsetBeats = Math.max(0, Math.min(opts.fromBeat ?? 0, fullBeats - 1))
  const durationBeats = opts.maxBeats ? Math.min(fullBeats - offsetBeats, opts.maxBeats) : fullBeats - offsetBeats
  const durationSec = beatsToSeconds(durationBeats, project.bpm) + TAIL_SEC
  const rate = opts.rate ?? audioEngine.ctx?.sampleRate ?? 44100
  const length = Math.max(1, Math.ceil(rate * durationSec))

  const anySolo = project.tracks.some((t) => t.solo)
  const audible = project.tracks.filter((t) => (anySolo ? t.solo : !t.mute)).slice(0, 15)
  const tapped = opts.stems ? audible : []
  const channels = opts.stems ? 2 + tapped.length * 2 : 2
  const offline = new OfflineAudioContext(channels, length, rate)
  const ctx = offline as unknown as AudioContext

  const mix = mixOf(project)
  const bus = new MixBus(ctx)
  bus.update(mix, project.bpm)
  bus.applyAutomation(mix.auto, offsetBeats, 0, project.bpm, true)

  let merger: ChannelMergerNode | null = null
  const tap = (node: AudioNode, index: number) => {
    if (!merger) return
    const split = ctx.createChannelSplitter(2)
    node.connect(split)
    split.connect(merger, 0, index)
    split.connect(merger, 1, index + 1)
  }
  if (opts.stems) {
    merger = ctx.createChannelMerger(channels)
    merger.connect(offline.destination)
    tap(bus.out, 0)
  } else {
    bus.out.connect(offline.destination)
  }

  for (const track of audible) {
    const stemIndex = tapped.indexOf(track)
    scheduleTrack(ctx, bus, track, project, offsetBeats, durationBeats, stemIndex >= 0 ? (n) => tap(n, 2 + stemIndex * 2) : undefined)
  }

  const rendered = await offline.startRendering()
  if (!opts.stems) return { master: rendered, stems: [] }

  const slice = (from: number) => {
    const out = new AudioBuffer({ length: rendered.length, numberOfChannels: 2, sampleRate: rate })
    out.copyToChannel(rendered.getChannelData(from), 0)
    out.copyToChannel(rendered.getChannelData(from + 1), 1)
    return out
  }
  return {
    master: slice(0),
    stems: tapped.map((t, i) => ({ trackId: t.id, buffer: slice(2 + i * 2) })),
  }
}

export async function bounceProject(project: Project, sampleRate?: number) {
  return (await renderProject(project, { rate: sampleRate })).master
}

function scheduleTrack(
  ctx: AudioContext,
  bus: MixBus,
  track: Track,
  project: Project,
  offset: number,
  length: number,
  onTap?: (post: AudioNode) => void,
) {
  const input = ctx.createGain()
  const instFilter = ctx.createBiquadFilter()
  instFilter.type = 'lowpass'
  instFilter.frequency.value = 18000
  instFilter.Q.value = 0.7
  const fx = new EffectChain(ctx)
  const muteGain = ctx.createGain()
  const duck = ctx.createGain()
  const panner = ctx.createStereoPanner()
  const volume = ctx.createGain()
  muteGain.gain.value = 1
  volume.gain.value = track.volume
  panner.pan.value = track.pan
  input.connect(instFilter)
  instFilter.connect(fx.input)
  fx.output.connect(muteGain)
  muteGain.connect(duck)
  duck.connect(panner)
  panner.connect(volume)
  volume.connect(bus.input)
  const sends = wireTrackSends(ctx, volume, bus)
  sends.rev.gain.value = track.sends?.reverb ?? 0
  sends.echo.gain.value = track.sends?.echo ?? 0
  onTap?.(volume)
  fx.rebuild(track.effects)

  const bpm = project.bpm
  const bpb = project.timeSignature.numerator
  const endBeat = offset + length
  const sec = (beat: number) => beatsToSeconds(beat - offset, bpm)
  const volLane = findLane(track, 'volume')
  if (volLane?.points.length) {
    scheduleAudioParamCurve(volume.gain, volLane.points, (v) => track.volume * v, offset, 0, bpm, 1)
  }
  const panLane = findLane(track, 'pan')
  if (panLane?.points.length) {
    scheduleAudioParamCurve(panner.pan, panLane.points, (v) => v * 2 - 1, offset, 0, bpm, 0.5)
  }
  const instLane = findLane(track, { type: 'instrument', param: 'cutoff' })
  if (instLane?.points.length) {
    scheduleAudioParamCurve(instFilter.frequency, instLane.points, mapNormalizedToCutoff, offset, 0, bpm, 0.85)
  } else {
    instFilter.frequency.value = 18000
  }
  for (const lane of track.automation ?? []) {
    if (typeof lane.target === 'string' || lane.target.type !== 'effect') continue
    if (!lane.points.length) continue
    const auto = fx.getAutomable(lane.target.effectId, lane.target.param)
    if (!auto) continue
    const sorted = sortPoints(lane.points)
    auto.setNormalized(interpolateAutomation(sorted, offset, 0.5), 0)
    for (const p of sorted) {
      if (p.beat < offset) continue
      auto.rampNormalized(p.value, sec(p.beat))
    }
  }

  if (track.duck) {
    const src = project.tracks.find((t) => t.id === track.duck!.source)
    if (src) {
      const whens = duckTriggerBeats(src, offset, endBeat + 1).map((b) => sec(b))
      scheduleDuck(duck.gain, whens, track.duck.amount, track.duck.release)
    }
  }

  const inst = getInstrument(track.instrumentId ?? 'piano')
  for (const clip of track.midiClips) {
    if (!inst) break
    const loopLen = clipLoopLength(clip)
    const clipEnd = clip.start + clip.duration
    for (const note of clip.notes) {
      if (note.start >= loopLen) continue
      const maxIter = Math.ceil(clip.duration / loopLen) + 1
      for (let iter = 0; iter < maxIter; iter++) {
        const rawStart = clip.start + iter * loopLen + note.start
        if (rawStart >= clipEnd || rawStart > endBeat) break
        const playDur = Math.min(note.duration, clipEnd - rawStart)
        if (playDur <= 0.001 || rawStart + playDur < offset) continue
        const felt = applyFeel(track.feel, rawStart, note.velocity, `${note.id}:${iter}`, bpm, bpb)
        const when = Math.max(0, sec(felt.start))
        const durSec = beatsToSeconds(playDur, bpm)
        inst.createVoice(ctx, input, note.pitch, felt.velocity, when, durSec)
      }
    }
  }

  for (const clip of track.audioClips) {
    const buffer = audioEngine.getBuffer(clip.bufferKey)
    if (!buffer) continue
    const loopLen = clipLoopLength(clip)
    const clipEnd = clip.start + clip.duration
    const maxIter = Math.ceil(clip.duration / loopLen) + 1
    for (let iter = 0; iter < maxIter; iter++) {
      const segStart = clip.start + iter * loopLen
      if (segStart >= clipEnd || segStart > endBeat) break
      const segDur = Math.min(loopLen, clipEnd - segStart)
      if (segDur <= 0.001 || segStart + segDur < offset) continue
      const src = ctx.createBufferSource()
      src.buffer = buffer
      src.connect(input)
      const trim = Math.max(0, offset - segStart)
      const when = Math.max(0, sec(segStart))
      const offsetSec = beatsToSeconds(clip.offset + trim, bpm)
      const durSec = beatsToSeconds(segDur - trim, bpm)
      try {
        src.start(when, offsetSec, Math.max(0.01, durSec))
      } catch { /* */ }
    }
  }
}

export function encodeWav(buffer: AudioBuffer, bitDepth: 16 | 24 | 32 = 16) {
  const numChannels = Math.min(2, buffer.numberOfChannels)
  const sampleRate = buffer.sampleRate
  const samples = buffer.length
  const ch0 = buffer.getChannelData(0)
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : ch0

  if (bitDepth === 32) {
    const bytesPerSample = 4
    const blockAlign = numChannels * bytesPerSample
    const dataSize = samples * blockAlign
    const ab = new ArrayBuffer(44 + dataSize)
    const view = new DataView(ab)
    writeStr(view, 0, 'RIFF')
    view.setUint32(4, 36 + dataSize, true)
    writeStr(view, 8, 'WAVE')
    writeStr(view, 12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 3, true)
    view.setUint16(22, numChannels, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * blockAlign, true)
    view.setUint16(32, blockAlign, true)
    view.setUint16(34, 32, true)
    writeStr(view, 36, 'data')
    view.setUint32(40, dataSize, true)
    let offset = 44
    for (let i = 0; i < samples; i++) {
      view.setFloat32(offset, ch0[i], true)
      offset += 4
      if (numChannels > 1) {
        view.setFloat32(offset, ch1[i], true)
        offset += 4
      }
    }
    return new Blob([ab], { type: 'audio/wav' })
  }

  if (bitDepth === 24) {
    const bytesPerSample = 3
    const blockAlign = numChannels * bytesPerSample
    const dataSize = samples * blockAlign
    const ab = new ArrayBuffer(44 + dataSize)
    const view = new DataView(ab)
    writeStr(view, 0, 'RIFF')
    view.setUint32(4, 36 + dataSize, true)
    writeStr(view, 8, 'WAVE')
    writeStr(view, 12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, numChannels, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * blockAlign, true)
    view.setUint16(32, blockAlign, true)
    view.setUint16(34, 24, true)
    writeStr(view, 36, 'data')
    view.setUint32(40, dataSize, true)
    let offset = 44
    for (let i = 0; i < samples; i++) {
      writeInt24(view, offset, floatToInt24(ch0[i]))
      offset += 3
      if (numChannels > 1) {
        writeInt24(view, offset, floatToInt24(ch1[i]))
        offset += 3
      }
    }
    return new Blob([ab], { type: 'audio/wav' })
  }

  const bytesPerSample = 2
  const blockAlign = numChannels * bytesPerSample
  const dataSize = samples * blockAlign
  const ab = new ArrayBuffer(44 + dataSize)
  const view = new DataView(ab)
  writeStr(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(view, 8, 'WAVE')
  writeStr(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeStr(view, 36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let i = 0; i < samples; i++) {
    view.setInt16(offset, floatToInt16(ch0[i]), true)
    offset += 2
    if (numChannels > 1) {
      view.setInt16(offset, floatToInt16(ch1[i]), true)
      offset += 2
    }
  }
  return new Blob([ab], { type: 'audio/wav' })
}

export async function encodeMp3(buffer: AudioBuffer, kbps = 192) {
  try {
    const { Mp3Encoder } = await import('@breezystack/lamejs')
    const channels = Math.min(2, buffer.numberOfChannels)
    const sampleRate = buffer.sampleRate
    const left = floatToPcm16(buffer.getChannelData(0))
    const right = channels > 1 ? floatToPcm16(buffer.getChannelData(1)) : left
    const encoder = new Mp3Encoder(channels, sampleRate, kbps)
    const blockSize = 1152
    const parts = [] as Uint8Array[]
    for (let i = 0; i < left.length; i += blockSize) {
      const l = left.subarray(i, i + blockSize)
      const buf =
        channels === 2
          ? encoder.encodeBuffer(l, right.subarray(i, i + blockSize))
          : encoder.encodeBuffer(l)
      if (buf.length > 0) parts.push(buf)
    }
    const flush = encoder.flush()
    if (flush.length > 0) parts.push(flush)
    if (parts.length === 0) throw new Error('encodeur MP3 vide')
    return new Blob(parts as BlobPart[], { type: 'audio/mpeg' })
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`Encodage MP3: ${detail}`)
  }
}

export async function encodeFlac(
  buffer: AudioBuffer,
  opts: { bitDepth?: 16 | 24; compression?: number } = {},
) {
  const bitDepth = opts.bitDepth ?? 16
  const compression = opts.compression ?? 5
  try {
    const flac = (await import('@audio/encode-flac')).default
    const channels = Math.min(2, buffer.numberOfChannels)
    const left = buffer.getChannelData(0)
    const right = channels > 1 ? buffer.getChannelData(1) : left
    const encoder = await flac({
      sampleRate: buffer.sampleRate,
      channels,
      bitDepth,
      compression,
    })
    const chunk = encoder.encode(channels === 2 ? [left, right] : [left])
    const tail = encoder.flush()
    encoder.free()
    const parts = [chunk, tail].filter((p) => p && p.length > 0) as Uint8Array[]
    if (!parts.length) throw new Error('encodeur FLAC vide')
    const total = parts.reduce((n, p) => n + p.length, 0)
    const out = new Uint8Array(total)
    let at = 0
    for (const p of parts) {
      out.set(p, at)
      at += p.length
    }
    return new Blob([out], { type: 'audio/flac' })
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`Encodage FLAC: ${detail}`)
  }
}

export async function exportProject(project: Project, options: ExportOptions = DEFAULT_EXPORT_OPTIONS) {
  const rendered = await bounceProject(project, options.sampleRate)
  const base = project.name || 'projet'
  let blob: Blob
  let filename: string
  let filters: { name: string; extensions: string[] }[]

  if (options.format === 'wav') {
    blob = encodeWav(rendered, options.bitDepth)
    filename = `${base}.wav`
    filters = [{ name: 'WAV', extensions: ['wav'] }]
  } else if (options.format === 'mp3') {
    blob = await encodeMp3(rendered, options.mp3Bitrate)
    filename = `${base}.mp3`
    filters = [{ name: 'MP3', extensions: ['mp3'] }]
  } else {
    const flacDepth = options.bitDepth === 32 ? 24 : options.bitDepth
    blob = await encodeFlac(rendered, { bitDepth: flacDepth, compression: options.flacCompression })
    filename = `${base}.flac`
    filters = [{ name: 'FLAC', extensions: ['flac'] }]
  }

  return saveAudioBlob(blob, filename, filters)
}


async function saveAudioBlob(
  blob: Blob,
  defaultPath: string,
  filters: { name: string; extensions: string[] }[],
) {
  if (!isTauri()) {
    downloadBlob(blob, defaultPath)
    return true
  }
  const { save } = await import('@tauri-apps/plugin-dialog')
  const { writeFile } = await import('@tauri-apps/plugin-fs')
  const path = await save({ defaultPath, filters })
  if (!path) return false
  await writeFile(path, new Uint8Array(await blob.arrayBuffer()))
  return true
}

function floatToInt16(sample: number) {
  const s = Math.max(-1, Math.min(1, sample))
  return s < 0 ? (s * 0x8000) | 0 : (s * 0x7fff) | 0
}

function floatToInt24(sample: number) {
  const s = Math.max(-1, Math.min(1, sample))
  return s < 0 ? Math.round(s * 0x800000) : Math.round(s * 0x7fffff)
}

function writeInt24(view: DataView, offset: number, value: number) {
  const v = value | 0
  view.setUint8(offset, v & 0xff)
  view.setUint8(offset + 1, (v >> 8) & 0xff)
  view.setUint8(offset + 2, (v >> 16) & 0xff)
}

function floatToPcm16(data: Float32Array) {
  const out = new Int16Array(data.length)
  for (let i = 0; i < data.length; i++) out[i] = floatToInt16(data[i])
  return out
}

function writeStr(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
}
