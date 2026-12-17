import { makeSynthVoice } from '../registry'
import { registerSampleInstrument } from '../sampleInstrument'

/** Vrais instruments solistes (échantillons) : sax, flûte, trompette, harpe. */
const synth = (type: OscillatorType, filterFreq: number, gain: number) =>
  (ctx: AudioContext, dest: AudioNode, pitch: number, vel: number, when: number, dur: number) =>
    makeSynthVoice(ctx, dest, pitch, vel, when, dur, { type, filterFreq, filterQ: 1, a: 0.03, d: 0.15, s: 0.6, r: 0.2, gain })

registerSampleInstrument({
  id: 'lead',
  name: 'Saxophone',
  category: 'lead',
  pack: 'saxophone',
  preferDown: true,
  voice: { gain: 0.9, attack: 0.035, release: 0.28, filterFreq: 9000, loop: true },
  fallback: synth('sawtooth', 2600, 0.45),
})

registerSampleInstrument({
  id: 'lead-flute',
  name: 'Flûte',
  category: 'lead',
  pack: 'flute',
  preferDown: true,
  voice: { gain: 1, attack: 0.05, release: 0.3, filterFreq: 10000, loop: true },
  fallback: synth('sine', 4000, 0.6),
})

registerSampleInstrument({
  id: 'lead-saw',
  name: 'Trompette',
  category: 'lead',
  pack: 'trumpet',
  preferDown: true,
  voice: { gain: 0.85, attack: 0.03, release: 0.22, filterFreq: 9500, loop: true },
  fallback: synth('sawtooth', 3200, 0.45),
})

registerSampleInstrument({
  id: 'lead-pluck',
  name: 'Harpe',
  category: 'lead',
  pack: 'harp',
  preferDown: true,
  voice: { gain: 1, attack: 0.002, release: 0.6, filterFreq: 12000 },
  fallback: synth('triangle', 4200, 0.7),
})
