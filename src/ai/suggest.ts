import type { Project } from '@/types/project'
import { energyCurve, roleOf } from '@/audio/analyze'

/**
 * Idées de prochaine étape d'après l'état du projet. « script » s'exécute en local, sans IA ni clé ;
 * « prompt » est une demande en français pour l'IA. Le but : toujours savoir quoi faire ensuite.
 */
export type Suggestion = { id: string; label: string; hint: string; script?: string; prompt?: string }

const STARTERS: Suggestion[] = [
  { id: 'r-lofi', label: 'Lo-fi chill', hint: 'Beat doux, accords chauds, vinyle', script: 'recipe lofi' },
  { id: 'r-hiphop', label: 'Hip-hop', hint: 'Boom-bap, basse ronde', script: 'recipe hiphop' },
  { id: 'r-house', label: 'House', hint: 'Quatre sur le plancher, sidechain', script: 'recipe house' },
  { id: 'r-ballad', label: 'Ballade piano', hint: 'Lent, émotionnel', script: 'recipe ballad' },
  { id: 'r-ambient', label: 'Ambient', hint: 'Nappes et textures', script: 'recipe ambient' },
  { id: 'r-synth', label: 'Synthwave', hint: 'Années 80, néons', script: 'recipe synthwave' },
]

export function startersList() {
  return STARTERS
}

export function suggestNext(project: Project): Suggestion[] {
  const tracks = project.tracks.filter((t) => t.midiClips.length || t.audioClips.length)
  if (!tracks.length) {
    return [
      ...STARTERS.slice(0, 4),
      { id: 'idea', label: 'J’ai une idée…', hint: 'Décris-la, l’IA la compose', prompt: 'Propose-moi un départ de morceau : un tempo, une tonalité et une boucle d’accords avec une batterie simple.' },
    ]
  }
  const roles = new Set(tracks.map((t) => roleOf(t)))
  const out: Suggestion[] = []
  const curve = energyCurve(project)
  const bars = curve.length

  if (!roles.has('drums')) out.push({ id: 'drums', label: 'Ajouter une batterie', hint: 'Un groove qui colle à ton style', prompt: 'Ajoute une batterie qui colle au style et au tempo, avec des coups légers et un peu de variation.' })
  if (!roles.has('bass') && (roles.has('chords') || roles.has('pad') || roles.has('melody')))
    out.push({ id: 'bass', label: 'Ajouter une basse', hint: 'Suit tes accords', prompt: 'Ajoute une ligne de basse qui suit mes accords et s’accorde avec la grosse caisse.' })
  if (!roles.has('chords') && !roles.has('pad')) out.push({ id: 'chords', label: 'Ajouter des accords', hint: 'Une harmonie sous tout ça', prompt: 'Ajoute une progression d’accords qui va avec ce que j’ai déjà, jouée par un instrument chaud.' })
  if (!roles.has('melody') && !roles.has('lead')) out.push({ id: 'melody', label: 'Écrire une mélodie', hint: 'Un chant par-dessus', prompt: 'Écris une mélodie simple et mémorisable par-dessus mes accords, avec de l’espace entre les phrases.' })
  if (!roles.has('texture') && tracks.length >= 3) out.push({ id: 'tex', label: 'Poser une texture', hint: 'Vinyle, pluie… de l’air', script: 'track tex tex-vinyl "Vinyle"\nclip tex 1 ' + Math.max(1, bars) + '\n  note C4 0 4 vel=60\nmix tex vol=0.25' })

  if (bars >= 8) {
    // plus grand saut d'énergie, sinon le milieu du morceau
    let at = Math.floor(bars / 2) + 1
    let best = 1
    for (let i = 1; i < bars; i++) {
      if (curve[i] - curve[i - 1] > best) {
        best = curve[i] - curve[i - 1]
        at = i + 1
      }
    }
    out.push({ id: 'build', label: `Une montée avant la mesure ${at}`, hint: 'Filtre, roulement, impact', script: `transition build at=${at} bars=2` })
  }
  if (tracks.some((t) => t.type === 'midi' && !t.feel)) {
    const ids = tracks.filter((t) => t.type === 'midi' && !t.feel && !t.aiLocked).map((t) => slugOf(t.name))
    if (ids.length) out.push({ id: 'human', label: 'Rendre ça plus humain', hint: 'Léger décalage, vélocités vivantes', script: ids.map((i) => `feel ${i} human`).join('\n') })
  }
  out.push({ id: 'listen', label: 'Écouter et diagnostiquer', hint: 'Volume, équilibre, ce qui cloche', script: 'listen' })
  if (tracks.length >= 2) out.push({ id: 'mixauto', label: 'Mixer automatiquement', hint: 'Équilibre les pistes selon leur rôle', script: 'mix auto' })
  if (tracks.length >= 2) out.push({ id: 'variation', label: 'Proposer une variation', hint: 'Une version plus énergique', prompt: 'Propose une variation plus énergique de la partie que je regarde, sans toucher aux pistes protégées.' })
  return out.slice(0, 7)
}

function slugOf(s: string) {
  return (
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'piste'
  )
}
