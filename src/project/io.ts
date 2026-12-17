import type { Project } from '@/types/project'
import { audioEngine } from '@/audio/engine'
import { downloadBlob, isTauri } from '@/util/download'

type SavedProject = Project & {
  /** Audio embarqué (WAV 16 bit en base64), indexé par bufferKey — voir saveProjectToFile. */
  audioAssets?: Record<string, string>
}

const FILE_FILTER = [{ name: 'Projet Loutone', extensions: ['json'] }]

function bytesToBase64(bytes: Uint8Array) {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

function base64ToBytes(b64: string) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** Encode les buffers audio utilisés par les clips pour qu'ils survivent à la sauvegarde. */
async function collectAudioAssets(project: Project) {
  const keys = new Set<string>()
  for (const t of project.tracks) for (const c of t.audioClips) keys.add(c.bufferKey)
  const assets: Record<string, string> = {}
  if (!keys.size) return assets
  const { encodeWav } = await import('@/audio/export')
  for (const key of keys) {
    const buffer = audioEngine.getBuffer(key)
    if (!buffer) continue
    const blob = encodeWav(buffer, 16)
    assets[key] = bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
  }
  return assets
}

export async function serializeProject(project: Project) {
  const audioAssets = await collectAudioAssets(project)
  const out: SavedProject = Object.keys(audioAssets).length ? { ...project, audioAssets } : project
  return JSON.stringify(out)
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

export function deserializeProject(json: string): { project: Project; audioAssets: Record<string, string> } {
  const data = JSON.parse(json) as SavedProject
  if (!data || data.version !== 1 || !Array.isArray(data.tracks)) {
    throw new Error('Projet invalide')
  }
  const { audioAssets, ...rest } = data
  const project: Project = {
    ...rest,
    name: typeof rest.name === 'string' ? rest.name : 'Sans titre',
    bpm: Math.max(20, Math.min(300, num(rest.bpm, 120))),
    timeSignature: {
      numerator: Math.max(1, num(rest.timeSignature?.numerator, 4)),
      denominator: Math.max(1, num(rest.timeSignature?.denominator, 4)),
    },
    loopEnabled: Boolean(rest.loopEnabled),
    loopStart: Math.max(0, num(rest.loopStart, 0)),
    loopEnd: Math.max(0.25, num(rest.loopEnd, 16)),
    lengthBeats: num(rest.lengthBeats, 64),
    tracks: rest.tracks.map((t) => ({
      ...t,
      height: num(t.height, 64),
      volume: num(t.volume, 0.85),
      pan: num(t.pan, 0),
      automation: Array.isArray(t.automation) ? t.automation : [],
      effects: t.effects ?? [],
      midiClips: (t.midiClips ?? []).map((c) => ({
        ...c,
        notes: c.notes ?? [],
        loopLength: c.loopLength && c.loopLength > 0 ? c.loopLength : c.duration,
      })),
      audioClips: (t.audioClips ?? []).map((c) => ({
        ...c,
        offset: num(c.offset, 0),
        loopLength: c.loopLength && c.loopLength > 0 ? c.loopLength : c.duration,
      })),
    })),
  }
  return { project, audioAssets: audioAssets ?? {} }
}

/** Décode l'audio embarqué dans le moteur ; renvoie le projet prêt à être chargé. */
async function hydrate(json: string) {
  const { project, audioAssets } = deserializeProject(json)
  for (const [key, b64] of Object.entries(audioAssets)) {
    if (audioEngine.hasBuffer(key)) continue
    try {
      const bytes = base64ToBytes(b64)
      await audioEngine.loadAudioFile(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    } catch (err) {
      console.warn('[projet] audio illisible', key, err)
    }
  }
  return project
}

export async function saveProjectToFile(project: Project) {
  const json = await serializeProject(project)
  const filename = `${project.name || 'projet'}.loutone.json`
  if (!isTauri()) {
    downloadBlob(new Blob([json], { type: 'application/json' }), filename)
    return true
  }
  const { save } = await import('@tauri-apps/plugin-dialog')
  const { writeTextFile } = await import('@tauri-apps/plugin-fs')
  const path = await save({ defaultPath: filename, filters: FILE_FILTER })
  if (!path) return false
  await writeTextFile(path, json)
  return true
}

/** Renvoie null si l'utilisateur annule ; lève une erreur si le fichier est invalide. */
export async function loadProjectFromFile(): Promise<Project | null> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const { readTextFile } = await import('@tauri-apps/plugin-fs')
    const path = await open({ multiple: false, filters: FILE_FILTER })
    if (!path || Array.isArray(path)) return null
    return hydrate(await readTextFile(path))
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) {
        resolve(null)
        return
      }
      try {
        resolve(await hydrate(await file.text()))
      } catch (err) {
        reject(err)
      }
    }
    input.oncancel = () => resolve(null)
    input.click()
  })
}
