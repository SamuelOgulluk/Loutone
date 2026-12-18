import { makeSampleVoice, makeSynthVoice, registerInstrument } from './registry'
import {
  findNearestSample,
  getCachedBuffer,
  getDrumBuffer,
  isPackReady,
  INSTRUMENT_TO_PACK,
  preloadPackForInstrument,
  loadSamplePack,
} from './sampleBank'

type VoiceOpts = {
  gain?: number
  attack?: number
  release?: number
  filterFreq?: number
  filterQ?: number
  detuneCents?: number
  drive?: number
  loop?: boolean
}

type SynthFallback = (
  ctx: AudioContext,
  dest: AudioNode,
  pitch: number,
  vel: number,
  when: number,
  dur: number,
) => { stop: (when?: number) => void }

const preloadPackByName = (pack: string) => loadSamplePack(pack, { concurrency: 8 })

export function registerSampleInstrument(opts: {
  id: string
  name: string
  category: 'keys' | 'bass' | 'pads' | 'drums' | 'lead' | 'strings' | 'guitar' | 'fx' | 'user'
  pack?: string
  /** Banque de secours (locale) si la principale n'est pas disponible, par ex. hors ligne. */
  fallbackPack?: string
  /** Préfère jouer le sample voisin plus aigu (ralenti = plus plein) plutôt que plus grave (accéléré = nasillard). */
  preferDown?: boolean
  voice?: VoiceOpts | ((pitch: number, vel: number) => VoiceOpts)
  fallback: SynthFallback
}) {
  const packId = opts.pack ?? INSTRUMENT_TO_PACK[opts.id]?.pack
  registerInstrument({
    id: opts.id,
    name: opts.name,
    category: opts.category,
    createVoice: (ctx, dest, pitch, vel, when, dur) => {
      void preloadPackForInstrument(opts.id)
      let usePack = packId
      if (opts.fallbackPack && (!usePack || !isPackReady(usePack))) {
        void preloadPackByName(opts.fallbackPack)
        usePack = opts.fallbackPack
      }
      if (!usePack || usePack === 'drums-kit' || !isPackReady(usePack)) {
        return opts.fallback(ctx, dest, pitch, vel, when, dur)
      }
      const nearest = findNearestSample(usePack, pitch, opts.preferDown)
      if (!nearest) return opts.fallback(ctx, dest, pitch, vel, when, dur)
      const buf = getCachedBuffer(usePack, nearest.file)
      if (!buf) return opts.fallback(ctx, dest, pitch, vel, when, dur)
      const voice = typeof opts.voice === 'function' ? opts.voice(pitch, vel) : (opts.voice ?? {})
      return makeSampleVoice(ctx, dest, buf, pitch, nearest.midi, vel, when, dur, voice)
    },
  })
}

export function registerDrumKitInstrument() {
  registerInstrument({
    id: 'drums',
    name: 'Batterie',
    category: 'drums',
    createVoice: (ctx, dest, pitch, vel, when, _dur) => {
      void preloadPackForInstrument('drums')
      let hit = 'tom1'
      if (pitch <= 36) hit = 'kick'
      else if (pitch <= 40) hit = 'snare'
      else if (pitch <= 46) hit = 'hihat'
      else if (pitch <= 50) hit = 'tom1'
      else if (pitch <= 55) hit = 'tom2'
      else hit = 'tom3'
      const buf = getDrumBuffer(hit)
      if (!buf) {
        return makeSynthVoice(ctx, dest, Math.min(pitch, 60), vel, when, 0.18, {
          type: 'sine',
          a: 0.001,
          d: 0.08,
          s: 0.1,
          r: 0.08,
          gain: 0.7,
        })
      }
      return makeSampleVoice(ctx, dest, buf, 60, 60, vel, when, 0.5, {
        gain: hit === 'kick' ? 1.1 : hit === 'hihat' ? 0.55 : 0.85,
        attack: 0.001,
        release: 0.08,
      })
    },
  })
}
