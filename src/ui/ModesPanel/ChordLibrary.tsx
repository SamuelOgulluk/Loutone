import { useMemo, useState } from 'react'
import {
  GENRE_LABELS,
  GENRE_ORDER,
  MODE_EVOLUTIONS,
  evolutionChords,
  type MusicalKey,
  type ProgressionGenre,
} from '@/midi/progressions'
import { ChordShape } from './ChordShape'
import { sameTokens } from './modesShared'

type Props = {
  tokens: string[]
  musicalKey: MusicalKey
  showNames: boolean
  onPick: (degrees: string[], chords: string[]) => void
}

/** Bibliothèque d'ambiances : chaque carte montre la progression en couleurs, un clic l'applique et la joue. */
export function ChordLibrary({ tokens, musicalKey, showNames, onPick }: Props) {
  const [genre, setGenre] = useState<ProgressionGenre | 'all'>('all')
  const shown = useMemo(
    () =>
      MODE_EVOLUTIONS.filter((e) => genre === 'all' || e.genre === genre).sort(
        (a, b) => GENRE_ORDER.indexOf(a.genre) - GENRE_ORDER.indexOf(b.genre) || a.order - b.order,
      ),
    [genre],
  )
  return (
    <div>
      <div className="md-chips" role="tablist" aria-label="Genre">
        <button type="button" className={`md-chip ${genre === 'all' ? 'is-on' : ''}`} onClick={() => setGenre('all')}>
          Tous
        </button>
        {GENRE_ORDER.map((g) => (
          <button key={g} type="button" className={`md-chip ${genre === g ? 'is-on' : ''}`} onClick={() => setGenre(g)}>
            {GENRE_LABELS[g]}
          </button>
        ))}
      </div>
      <div className="md-cards">
        {shown.map((evo) => {
          const chords = evolutionChords(evo, musicalKey)
          const on = sameTokens(tokens, evo.degrees)
          return (
            <button
              key={evo.id}
              type="button"
              className={`md-card-pick ${on ? 'is-on' : ''}`}
              title="Écouter et appliquer à la section"
              onClick={() => onPick([...evo.degrees], chords)}
            >
              <span className="md-mini">
                {chords.map((c, i) => (
                  <ChordShape key={i} chord={c} musicalKey={musicalKey} label={showNames ? c : undefined} />
                ))}
              </span>
              <span className="md-card-title">{evo.label}</span>
              <span className="md-card-sub">{evo.feel}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
