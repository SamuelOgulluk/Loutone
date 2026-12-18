/**
 * Langage « Loutone Script » : un format texte, une commande par ligne, fait pour être
 * écrit par une IA (ou un humain) et exécuté sous les yeux de l'utilisateur.
 */

export type DrumLane = 'kick' | 'snare' | 'hat' | 'ohat' | 'clap' | 'rim' | 'tom1' | 'tom2' | 'tom3'
export const DRUM_PITCH: Record<DrumLane, number> = { kick: 36, snare: 38, hat: 42, ohat: 46, clap: 39, rim: 37, tom1: 48, tom2: 52, tom3: 57 }
const LANE_ALIAS: Record<string, DrumLane> = {
  kick: 'kick',
  grosse: 'kick',
  snare: 'snare',
  caisse: 'snare',
  clap: 'clap',
  rim: 'rim',
  ohat: 'ohat',
  openhat: 'ohat',
  hat: 'hat',
  hihat: 'hat',
  charley: 'hat',
  tom1: 'tom1',
  tom2: 'tom2',
  tom3: 'tom3',
  tom: 'tom1',
}

export type ClipItem =
  | { k: 'chords'; line: number; chords: string[]; rhythm?: string; every?: number; vel?: number }
  | { k: 'drum'; line: number; lane: DrumLane; steps: string }
  | { k: 'seq'; line: number; tokens: string[]; grid: number; vel?: number }
  | { k: 'note'; line: number; pitch: number; beat: number; dur: number; vel: number }

export type Cmd = { line: number } & (
  | { t: 'tempo'; bpm: number }
  | { t: 'time'; num: number; den: number }
  | { t: 'key'; tonic: string; mode: 'maj' | 'min' }
  | { t: 'title'; name: string }
  | { t: 'track'; id: string; inst: string; name?: string }
  | { t: 'clip'; track: string; bar: number; bars: number; name?: string; body: ClipItem[] }
  | { t: 'mix'; track: string; opts: Record<string, string | boolean> }
  | { t: 'fx'; track: string; type: string; params: Record<string, number | boolean> }
  | { t: 'loop'; off?: boolean; from?: number; to?: number }
  | { t: 'section'; kind: string; bars: number; tokens: string[]; style?: string }
  | { t: 'groove'; id: string }
  | { t: 'melody'; style?: string; opts: Record<string, string | boolean> }
  | { t: 'accomp'; style?: string; opts: Record<string, string | boolean> }
  | { t: 'apply'; part?: 'accomp' | 'melody' }
  | { t: 'play'; bar?: number }
  | { t: 'stop' }
  | { t: 'sample'; verb: string; args: string[]; opts: Record<string, string> }
  | { t: 'tool'; name: string; args: string[]; opts: Record<string, string> }
  | { t: 'show'; view: 'arrange' | 'modes' | 'sampler' }
  | { t: 'say'; text: string }
  | { t: 'wipe'; track: string }
  | { t: 'delete'; track: string }
  | { t: 'clear' }
  | { t: 'sections-clear' }
)

export type ParseError = { line: number; message: string }

export function tokenize(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line))) out.push(m[1] !== undefined ? `"${m[1]}` : m[2])
  return out
}

const unq = (s: string) => (s.startsWith('"') ? s.slice(1) : s)
const isQuoted = (s: string) => s.startsWith('"')

const NOTE_RE = /^([A-Ga-g])([#b]?)(-?\d)$/
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

export function noteToMidi(name: string): number | null {
  const m = name.match(NOTE_RE)
  if (!m) return null
  let pc = PC[m[1].toUpperCase()]
  if (m[2] === '#') pc += 1
  if (m[2] === 'b') pc -= 1
  return (Number(m[3]) + 1) * 12 + pc
}

function num(s: string | undefined): number | null {
  if (s === undefined) return null
  const n = Number(s.replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

/** Sépare les options `cle=valeur` des autres jetons. */
function splitOpts(tokens: string[]) {
  const rest: string[] = []
  const opts: Record<string, string> = {}
  for (const t of tokens) {
    const m = !isQuoted(t) && t.match(/^([a-zA-Z]+)=(.+)$/)
    if (m) opts[m[1].toLowerCase()] = m[2]
    else rest.push(t)
  }
  return { rest, opts }
}

export function parseScript(source: string): { cmds: Cmd[]; errors: ParseError[] } {
  const cmds: Cmd[] = []
  const errors: ParseError[] = []
  let clip: Extract<Cmd, { t: 'clip' }> | null = null
  const err = (line: number, message: string) => errors.push({ line, message })

  const lines = source.split(/\r?\n/)
  lines.forEach((raw, idx) => {
    const line = idx + 1
    const text = raw.replace(/(^|\s)#.*$/, '').trim()
    if (!text) return
    const tokens = tokenize(text)
    const head = unq(tokens[0]).toLowerCase()
    const args = tokens.slice(1)

    // ── contenu d'un clip ──
    const clipItem = (): boolean => {
      if (!clip) return false
      const { rest, opts } = splitOpts(args)
      const vel = num(opts.vel) ?? undefined
      if (head === 'chords' || head === 'accords') {
        if (!rest.length) return err(line, 'chords : donne au moins un accord (ex. chords Am F C G)'), true
        clip.body.push({
          k: 'chords',
          line,
          chords: rest,
          rhythm: opts.rhythm ?? opts.groove,
          every: num(opts.every) ?? undefined,
          vel,
        })
        return true
      }
      const lane = LANE_ALIAS[head]
      if (lane) {
        const steps = rest.join('')
        if (!/^[xXo.\-|]+$/.test(steps)) return err(line, `${head} : motif invalide, utilise x X o . (ex. ${head} x...x...x...x...)`), true
        clip.body.push({ k: 'drum', line, lane, steps })
        return true
      }
      if (head === 'seq') {
        const grid = num(opts.grid) ?? 16
        if (![4, 8, 16, 32].includes(grid)) return err(line, 'seq : grid doit valoir 4, 8, 16 ou 32'), true
        const toks = rest.filter((t) => t !== '|')
        const bad = toks.find((t) => t !== '.' && t !== '-' && noteToMidi(t) === null)
        if (bad) return err(line, `seq : « ${bad} » n’est pas une note (C4, F#3, Bb2), un silence « . » ou un prolongement « - »`), true
        clip.body.push({ k: 'seq', line, tokens: toks, grid, vel })
        return true
      }
      if (head === 'note') {
        const pitch = noteToMidi(rest[0] ?? '') ?? num(rest[0])
        const beat = num(rest[1])
        const dur = num(rest[2])
        if (pitch === null || beat === null || dur === null) return err(line, 'note : note <hauteur> <temps> <durée> [vel=] (ex. note C4 0 1)'), true
        clip.body.push({ k: 'note', line, pitch, beat, dur, vel: vel ?? 90 })
        return true
      }
      return false
    }

    if (clipItem()) return

    // une commande de premier niveau ferme le clip en cours
    if (head === 'end') {
      clip = null
      return
    }
    clip = null

    switch (head) {
      case 'tempo':
      case 'bpm': {
        const bpm = num(args[0])
        if (bpm === null || bpm < 20 || bpm > 300) return err(line, 'tempo : un nombre entre 20 et 300')
        cmds.push({ line, t: 'tempo', bpm })
        return
      }
      case 'time': {
        const m = (args[0] ?? '').match(/^(\d+)\/(\d+)$/)
        if (!m) return err(line, 'time : ex. time 4/4 ou time 3/4')
        cmds.push({ line, t: 'time', num: Number(m[1]), den: Number(m[2]) })
        return
      }
      case 'key': {
        const m = (args[0] ?? '').match(/^([A-Ga-g][#b]?)(m|min|minor|mineur)?$/)
        if (!m) return err(line, 'key : ex. key C, key Am, key F# minor')
        const tonic = m[1][0].toUpperCase() + m[1].slice(1)
        let mode: 'maj' | 'min' = m[2] ? 'min' : 'maj'
        const w = (args[1] ?? '').toLowerCase()
        if (['minor', 'min', 'mineur', 'm'].includes(w)) mode = 'min'
        if (['major', 'maj', 'majeur'].includes(w)) mode = 'maj'
        cmds.push({ line, t: 'key', tonic, mode })
        return
      }
      case 'title':
      case 'name':
        cmds.push({ line, t: 'title', name: args.map(unq).join(' ') })
        return
      case 'track': {
        if (args.length < 2) return err(line, 'track : track <id> <instrument> ["Nom"] (ex. track basse bass "Ligne de basse")')
        const nameTok = args.slice(2).find(isQuoted)
        cmds.push({ line, t: 'track', id: unq(args[0]).toLowerCase(), inst: unq(args[1]).toLowerCase(), name: nameTok ? unq(nameTok) : undefined })
        return
      }
      case 'clip': {
        const track = unq(args[0] ?? '').toLowerCase()
        const bar = num(args[1])
        const bars = num(args[2])
        if (!track || bar === null || bars === null || bar < 1 || bars < 1)
          return err(line, 'clip : clip <piste> <mesure de départ (1 = début)> <nombre de mesures> ["Nom"]')
        const nameTok = args.slice(3).find(isQuoted)
        clip = { line, t: 'clip', track, bar: Math.floor(bar), bars: Math.ceil(bars), name: nameTok ? unq(nameTok) : undefined, body: [] }
        cmds.push(clip)
        return
      }
      case 'mix': {
        const { rest, opts } = splitOpts(args.slice(1))
        const o: Record<string, string | boolean> = { ...opts }
        for (const r of rest) o[r.toLowerCase()] = true
        cmds.push({ line, t: 'mix', track: unq(args[0] ?? '').toLowerCase(), opts: o })
        return
      }
      case 'fx': {
        const { opts } = splitOpts(args.slice(2))
        const params: Record<string, number | boolean> = {}
        for (const [k, v] of Object.entries(opts)) {
          const n = num(v)
          params[k] = n !== null ? n : v === 'on' || v === 'true'
        }
        if (args.length < 2) return err(line, 'fx : fx <piste> <effet> [param=valeur] (ex. fx accords reverb mix=0.3)')
        cmds.push({ line, t: 'fx', track: unq(args[0]).toLowerCase(), type: unq(args[1]).toLowerCase(), params })
        return
      }
      case 'loop': {
        if ((args[0] ?? '').toLowerCase() === 'off') return void cmds.push({ line, t: 'loop', off: true })
        const from = num(args[0])
        const to = num(args[1])
        if (from === null || to === null || from < 1 || to < from) return err(line, 'loop : loop <mesure début> <mesure fin> ou loop off')
        cmds.push({ line, t: 'loop', from, to })
        return
      }
      case 'section': {
        const bars = num(args[1])
        if (!args[0] || bars === null || bars < 1) return err(line, 'section : section <type> <mesures> <accords…> (ex. section refrain 4 C G Am F)')
        const { rest, opts } = splitOpts(args.slice(2))
        cmds.push({ line, t: 'section', kind: unq(args[0]).toLowerCase(), bars: Math.ceil(bars), tokens: rest.map(unq), style: opts.style })
        return
      }
      case 'sections':
        if ((args[0] ?? '').toLowerCase() === 'clear') return void cmds.push({ line, t: 'sections-clear' })
        return err(line, 'sections : seule « sections clear » existe')
      case 'groove':
        if (!args[0]) return err(line, 'groove : groove <id> (ex. groove charleston)')
        cmds.push({ line, t: 'groove', id: unq(args[0]).toLowerCase() })
        return
      case 'melody': {
        const { rest, opts } = splitOpts(args)
        const o: Record<string, string | boolean> = { ...opts }
        for (const r of rest.slice(1)) o[r.toLowerCase()] = true
        cmds.push({ line, t: 'melody', style: rest[0] ? unq(rest[0]).toLowerCase() : undefined, opts: o })
        return
      }
      case 'accomp': {
        const { rest, opts } = splitOpts(args)
        const o: Record<string, string | boolean> = { ...opts }
        for (const r of rest.slice(1)) o[r.toLowerCase()] = true
        cmds.push({ line, t: 'accomp', style: rest[0] ? unq(rest[0]).toLowerCase() : undefined, opts: o })
        return
      }
      case 'apply': {
        const w = (args[0] ?? '').toLowerCase()
        cmds.push({ line, t: 'apply', part: w === 'accomp' || w === 'melody' ? w : undefined })
        return
      }
      case 'play': {
        const bar = num(args[0])
        cmds.push({ line, t: 'play', bar: bar ?? undefined })
        return
      }
      case 'stop':
        cmds.push({ line, t: 'stop' })
        return
      case 'show': {
        const v = (args[0] ?? '').toLowerCase()
        if (v !== 'arrange' && v !== 'modes' && v !== 'sampler') return err(line, 'show : show arrange, show modes ou show sampler')
        cmds.push({ line, t: 'show', view: v })
        return
      }
      case 'sample':
      case 'sampler': {
        const verb = (args[0] ?? '').toLowerCase()
        if (!verb) return err(line, 'sample : sample <action> … (ex. sample load demo, sample slice attacks, sample fx reverb)')
        const { rest, opts } = splitOpts(args.slice(1))
        cmds.push({ line, t: 'sample', verb, args: rest.map(unq), opts })
        return
      }
      case 'master':
      case 'sends':
      case 'duck':
      case 'feel':
      case 'role':
      case 'listen':
      case 'auto':
      case 'transition':
      case 'recipe':
      case 'reference': {
        const { rest, opts } = splitOpts(args)
        cmds.push({ line, t: 'tool', name: head, args: rest.map(unq), opts })
        return
      }
      case 'say':
        cmds.push({ line, t: 'say', text: args.map(unq).join(' ') })
        return
      case 'wipe':
        cmds.push({ line, t: 'wipe', track: unq(args[0] ?? '').toLowerCase() })
        return
      case 'delete':
        cmds.push({ line, t: 'delete', track: unq(args[0] ?? '').toLowerCase() })
        return
      case 'clear':
        cmds.push({ line, t: 'clear' })
        return
      default:
        err(line, `commande inconnue « ${head} »`)
    }
  })
  return { cmds, errors }
}
