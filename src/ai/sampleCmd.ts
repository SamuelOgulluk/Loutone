/**
 * Commande « sample » du langage Loutone Script : pilote le Sampler (chargement, découpe,
 * transformation, effets, pads, séquenceur, envoi dans l'arrangement).
 * Chargé à la demande : le Sampler n'alourdit pas le démarrage.
 */
import { bounceSequence, DEFAULT_PAD, samplerPlayer } from '@/sampler/player'
import { crop, detectOnsets, type FxSpec } from '@/sampler/dsp'
import { bufferOfClip, demoLoop, listAudioClips, sendToArrangement } from '@/sampler/send'
import { useDawStore } from '@/store/useDawStore'
import { slicesOf, useSamplerStore } from '@/store/useSamplerStore'

export const SAMPLE_FX = ['filter', 'lofi', 'drive', 'echo', 'reverb', 'gate', 'tapestop', 'bounce'] as const

const S = () => useSamplerStore.getState()
const num = (v: string | undefined) => {
  if (v === undefined) return null
  const n = Number(v.replace(',', '.'))
  return Number.isFinite(n) ? n : null
}
const need = (v: string | undefined, what: string) => {
  const n = num(v)
  if (n === null) throw new Error(`${what} attendu`)
  return n
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const on = (v: string | undefined) => v === 'on' || v === 'true' || v === '1' || v === 'yes' || v === 'oui'
const off = (v: string | undefined) => v === 'off' || v === 'false' || v === '0' || v === 'no' || v === 'non'

function loaded() {
  const b = S().buffer
  if (!b) throw new Error('aucun son chargé : commence par « sample load demo » ou « sample load <nom d’un clip audio> »')
  return b
}

function slices() {
  return slicesOf(S().markers, loaded().duration)
}

function seqState() {
  const s = S()
  return {
    buffer: loaded(),
    slices: slices().slice(0, 32),
    pads: s.pads,
    steps: s.steps,
    length: s.seqLength,
    swing: s.swing,
    bpm: useDawStore.getState().project.bpm,
  }
}

const f = (o: Record<string, string>, k: string, def: number, lo: number, hi: number) => clamp(num(o[k]) ?? def, lo, hi)

function fxFrom(type: string, o: Record<string, string>): FxSpec {
  switch (type) {
    case 'filter': {
      const mode = o.mode === 'highpass' || o.mode === 'bandpass' ? o.mode : 'lowpass'
      const freq = f(o, 'freq', 1200, 40, 18000)
      return { type: 'filter', mode, freq, freqEnd: f(o, 'freqend', freq, 40, 18000), q: f(o, 'q', 1.5, 0.3, 14) }
    }
    case 'lofi':
      return { type: 'lofi', bits: Math.round(f(o, 'bits', 7, 3, 12)), rate: f(o, 'rate', 0.45, 0.05, 1) }
    case 'drive':
      return { type: 'drive', amount: f(o, 'amount', 0.5, 0.05, 1) }
    case 'echo':
      return { type: 'echo', time: f(o, 'time', 0.3, 0.05, 1.5), feedback: f(o, 'feedback', 0.45, 0, 0.9), mix: f(o, 'mix', 0.5, 0.05, 1) }
    case 'reverb':
      return { type: 'reverb', size: f(o, 'size', 0.5, 0.05, 1), mix: f(o, 'mix', 0.35, 0.05, 1) }
    case 'gate':
      return { type: 'gate', rate: f(o, 'rate', 8, 1, 32), depth: f(o, 'depth', 1, 0.1, 1), shape: o.shape === 'smooth' ? 'smooth' : 'square' }
    case 'tapestop':
      return { type: 'tapestop', length: f(o, 'length', 1, 0.1, 4) }
    case 'bounce':
      return { type: 'bounce', speed: f(o, 'speed', 0.6, 0.2, 1) }
  }
  throw new Error(`effet de sampler inconnu « ${type} » (${SAMPLE_FX.join(', ')})`)
}

const padIndex = (v: string | undefined) => {
  const n = need(v, 'numéro de tranche (1, 2, 3…)')
  const sl = slices()
  if (n < 1 || n > sl.length) throw new Error(`tranche ${n} inexistante (il y en a ${sl.length})`)
  return { n, slice: sl[n - 1] }
}

export async function runSample(verb: string, a: string[], o: Record<string, string>): Promise<string> {
  const s = S()
  const daw = useDawStore.getState()
  daw.setMainView('sampler')
  const where = s.sel ? 'sur la sélection' : 'sur tout le son'

  switch (verb) {
    case 'load': {
      const q = a.join(' ').toLowerCase().trim()
      if (!q || q === 'demo' || q === 'exemple') {
        const d = demoLoop()
        s.load(d.name, d.buffer)
        return `Son chargé : ${d.name} (${d.buffer.duration.toFixed(1)} s)`
      }
      const refs = listAudioClips()
      const ref = refs.find((r) => r.label.toLowerCase() === q) ?? refs.find((r) => r.label.toLowerCase().includes(q))
      if (!ref) throw new Error(`aucun clip audio ne correspond à « ${q} »${refs.length ? ` (disponibles : ${refs.map((r) => r.label).join(' ; ')})` : ' (l’arrangement ne contient aucun clip audio)'}`)
      const got = bufferOfClip(ref)
      if (!got) throw new Error('clip audio introuvable')
      s.load(got.name, got.buffer)
      return `Son chargé : ${got.name} (${got.buffer.duration.toFixed(1)} s)`
    }
    case 'slice': {
      const b = loaded()
      const mode = (a[0] ?? '').toLowerCase()
      if (mode === 'attacks' || mode === 'auto') {
        s.autoSlice(clamp(num(a[1]) ?? num(o.sens) ?? 0.5, 0, 1))
        return `Découpe sur les attaques : ${slices().length} tranches`
      }
      if (mode === 'grid') {
        const div = [1, 2, 4].includes(num(a[1]) ?? 0) ? Number(a[1]) : 1
        const bpm = clamp(num(o.bpm) ?? s.detectedBpm ?? daw.project.bpm, 30, 300)
        const first = detectOnsets(b, 0.6)[0] ?? 0
        const step = 60 / bpm / div
        s.gridSlice(step, first > step * 0.5 ? first % step : first)
        return `Découpe sur la grille (${div === 1 ? 'temps' : div === 2 ? '½ temps' : '¼ de temps'}, ${bpm} BPM) : ${slices().length} tranches`
      }
      if (mode === 'equal') {
        const n = Math.round(need(a[1], 'nombre de parts'))
        if (n < 2 || n > 128) throw new Error('slice equal : entre 2 et 128 parts')
        s.equalSlices(n)
        return `${n} tranches égales`
      }
      if (mode === 'at') {
        const times = a.slice(1).map((v) => need(v, 'instant en secondes'))
        s.setMarkerTimes(times)
        return `${slices().length} tranches (repères posés à la main)`
      }
      if (mode === 'clear') {
        s.clearMarkers()
        return 'Repères effacés'
      }
      throw new Error('slice : attacks [sensibilité 0–1] | grid <1|2|4> [bpm=] | equal <n> | at <secondes…> | clear')
    }
    case 'select': {
      const b = loaded()
      const w = (a[0] ?? '').toLowerCase()
      if (w === 'all' || w === 'none') {
        s.setSel(null)
        return 'Tout le son'
      }
      if (w === 'slice') {
        const { n, slice } = padIndex(a[1])
        s.setSel({ a: slice.start, b: slice.end })
        return `Tranche ${n} sélectionnée`
      }
      const from = need(a[0], 'début (secondes)')
      const to = need(a[1], 'fin (secondes)')
      if (to <= from) throw new Error('select : la fin doit être après le début')
      s.setSel({ a: clamp(from, 0, b.duration), b: clamp(to, 0, b.duration) })
      return `Sélection ${from.toFixed(2)}–${to.toFixed(2)} s`
    }
    case 'cut':
      loaded()
      if (!s.sel) throw new Error('cut : sélectionne d’abord une zone (sample select <début> <fin>)')
      s.cutSel()
      return 'Zone supprimée'
    case 'keep':
      loaded()
      if (!s.sel) throw new Error('keep : sélectionne d’abord une zone (sample select <début> <fin>)')
      s.cropSel()
      return 'Seule la sélection est gardée'
    case 'silence':
      loaded()
      s.silenceSel()
      return `Silence ${where}`
    case 'reverse':
      loaded()
      s.reverseSel()
      return `Inversé ${where}`
    case 'normalize':
      loaded()
      s.normalizeSel()
      return `Normalisé ${where}`
    case 'fade': {
      loaded()
      const d = (a[0] ?? '').toLowerCase()
      if (d !== 'in' && d !== 'out') throw new Error('fade : fade in ou fade out')
      s.fadeSel(d)
      return `Fondu ${d === 'in' ? 'entrant' : 'sortant'} ${where}`
    }
    case 'pitch': {
      loaded()
      const st = clamp(need(a[0], 'demi-tons'), -24, 24)
      s.pitchSel(st)
      return `Hauteur ${st > 0 ? '+' : ''}${st} demi-tons ${where} (durée conservée)`
    }
    case 'stretch': {
      loaded()
      const pct = clamp(need(a[0], 'vitesse en %'), 25, 400)
      s.stretchSel(100 / pct)
      return `Vitesse ${pct} % ${where} (hauteur conservée)`
    }
    case 'fit': {
      loaded()
      const project = daw.project.bpm
      const src = num(o.bpm) ?? num(a[0]) ?? s.detectedBpm
      if (!src) throw new Error('fit : tempo du son inconnu, précise-le (sample fit bpm=92)')
      s.stretchSel(src / project)
      return `Calé de ${src} à ${project} BPM`
    }
    case 'vinyl': {
      loaded()
      const st = clamp(need(a[0], 'demi-tons'), -12, 12)
      s.varispeedSel(Math.pow(2, st / 12))
      return `Effet vinyle ${st > 0 ? '+' : ''}${st} ${where}`
    }
    case 'fx': {
      loaded()
      const type = (a[0] ?? '').toLowerCase()
      if (!type) throw new Error(`fx : sample fx <effet> [param=valeur] — effets : ${SAMPLE_FX.join(', ')}`)
      await s.applyFx(fxFrom(type, o))
      return `Effet ${type} ${where}`
    }
    case 'pad': {
      loaded()
      const { n, slice } = padIndex(a[0])
      const patch: Partial<typeof DEFAULT_PAD> = {}
      if (o.pitch !== undefined) patch.pitch = clamp(need(o.pitch, 'pitch'), -24, 24)
      if (o.gain !== undefined) patch.gain = clamp(need(o.gain, 'gain'), 0, 1.5)
      if (o.reverse !== undefined) patch.reverse = !off(o.reverse)
      if (o.loop !== undefined) patch.loop = on(o.loop)
      if (!Object.keys(patch).length) throw new Error('pad : sample pad <n> pitch= gain= reverse=on|off loop=on|off')
      s.setPad(slice.id, patch)
      s.setActiveSlice(slice.id)
      s.setTab('pads')
      return `Pad ${n} réglé`
    }
    case 'seq': {
      loaded()
      s.setTab('seq')
      const w = (a[0] ?? '').toLowerCase()
      if (w === 'clear') {
        s.setSteps(s.steps.map((r) => r.map(() => false)))
        return 'Séquence effacée'
      }
      if (w === 'length') {
        const n = num(a[1])
        if (n !== 16 && n !== 32) throw new Error('seq length : 16 ou 32')
        s.setSeqLength(n)
        return `Séquence sur ${n} pas`
      }
      if (w === 'swing') {
        s.setSwing(clamp(need(a[1], 'swing 0–0.6'), 0, 0.6))
        return 'Swing réglé'
      }
      if (w === 'order') {
        const L = s.seqLength
        const sl = slices()
        s.setSteps(s.steps.map((r, ri) => r.map((_, ci) => ri < sl.length && ci === Math.round((ri * L) / sl.length) % L)))
        return 'Tranches dans l’ordre d’origine'
      }
      const { n } = padIndex(a[0])
      const pattern = a.slice(1).join('').replace(/\|/g, '')
      if (!pattern || !/^[xXo.-]+$/.test(pattern)) throw new Error('seq : sample seq <tranche> <motif x . …> (ex. sample seq 1 x...x...x...x...)')
      if (pattern.length > 32) throw new Error('seq : 32 pas maximum')
      const L = pattern.length > 16 ? 32 : s.seqLength
      if (L !== s.seqLength) s.setSeqLength(L)
      const steps = s.steps.map((r) => r.slice())
      for (let c = 0; c < 32; c++) steps[n - 1][c] = c < pattern.length ? /[xXo]/.test(pattern[c]) : false
      s.setSteps(steps)
      return `Tranche ${n} : ${pattern}`
    }
    case 'play': {
      const b = loaded()
      const w = (a[0] ?? '').toLowerCase()
      samplerPlayer.stopAll()
      if (w === 'seq') {
        await samplerPlayer.startSequence(seqState)
        return 'Séquence en lecture'
      }
      if (w === 'pad') {
        const { n, slice } = padIndex(a[1])
        await samplerPlayer.trigger(slice.id, b, slice.start, slice.end, s.pads[slice.id] ?? DEFAULT_PAD)
        return `Pad ${n}`
      }
      const r = s.sel ? ([Math.min(s.sel.a, s.sel.b), Math.max(s.sel.a, s.sel.b)] as const) : ([0, b.duration] as const)
      await samplerPlayer.playRegion(b, r[0], r[1], on(o.loop) || s.loop)
      return s.sel ? 'Lecture de la sélection' : 'Lecture du son'
    }
    case 'stop':
      samplerPlayer.stopAll()
      return 'Sampler arrêté'
    case 'undo':
      s.undo()
      return 'Annulé'
    case 'redo':
      s.redo()
      return 'Rétabli'
    case 'send': {
      const b = loaded()
      const w = (a[0] ?? 'sound').toLowerCase()
      const name = s.name || 'Sample'
      if (w === 'sound' || w === 'son') {
        const r = s.sel ? crop(b, Math.min(s.sel.a, s.sel.b), Math.max(s.sel.a, s.sel.b)) : b
        sendToArrangement([{ name, buffer: r }])
        return 'Son envoyé dans l’arrangement (piste « Sampler »)'
      }
      if (w === 'slices') {
        const sl = slices()
        if (sl.length < 2) throw new Error('send slices : découpe d’abord le son')
        sendToArrangement(sl.map((x, i) => ({ name: `${name} ${i + 1}`, buffer: crop(b, x.start, x.end) })))
        return `${sl.length} tranches envoyées`
      }
      if (w === 'seq') {
        const bars = Math.round(clamp(num(o.bars) ?? 2, 1, 16))
        const out = await bounceSequence(seqState(), bars)
        sendToArrangement([{ name: `${name} · séquence`, buffer: out }])
        return `Séquence de ${bars} mesure${bars > 1 ? 's' : ''} envoyée`
      }
      throw new Error('send : sound | slices | seq [bars=2]')
    }
    default:
      throw new Error(`sample : action inconnue « ${verb} » (load, slice, select, cut, keep, silence, reverse, normalize, fade, pitch, stretch, fit, vinyl, fx, pad, seq, play, stop, undo, redo, send)`)
  }
}
