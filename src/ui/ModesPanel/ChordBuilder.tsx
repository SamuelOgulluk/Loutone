import { useState } from 'react'
import { formatKey, type MusicalKey } from '@/midi/progressions'
import { parseTokens, tokenToChord } from './modesShared'

const ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

const QUALITIES = [
  { id: '', label: 'Majeur' },
  { id: 'm', label: 'Mineur' },
  { id: '7', label: '7' },
  { id: 'maj7', label: 'maj7' },
  { id: 'm7', label: 'm7' },
  { id: 'maj9', label: 'maj9' },
  { id: 'm9', label: 'm9' },
  { id: '9', label: '9' },
  { id: 'sus4', label: 'sus4' },
  { id: '6', label: '6' },
  { id: 'm6', label: 'm6' },
  { id: 'dim', label: 'dim' },
  { id: 'dim7', label: 'dim7' },
  { id: 'aug', label: 'aug' },
  { id: '7(b9)', label: '7(b9)' },
]

const DEGREES = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii', 'bIII', 'bVI', 'bVII']

type Props = {
  musicalKey: MusicalKey
  /** Numéro (1-based) de l'accord sélectionné dans la chaîne, ou null. */
  selectedIndex: number | null
  onAdd: (token: string) => void
  onReplace: (token: string) => void
  onTypeText: (tokens: string[]) => void
}

/** Construit des accords un par un : par nom (racine + couleur) ou par degré de la gamme. */
export function ChordBuilder({ musicalKey, selectedIndex, onAdd, onReplace, onTypeText }: Props) {
  const [mode, setMode] = useState<'chord' | 'degree'>('chord')
  const [root, setRoot] = useState(musicalKey.tonic)
  const [quality, setQuality] = useState('')
  const [draft, setDraft] = useState('')
  const [replace, setReplace] = useState(false)

  const canReplace = selectedIndex !== null
  const replacing = canReplace && replace
  const pick = (token: string) => (replacing ? onReplace(token) : onAdd(token))
  const picked = `${root}${quality}`

  return (
    <div className="md-builder">
      <div className="md-card-head">
        <h3>Construire</h3>
        <div className="md-seg" role="tablist">
          <button type="button" className={mode === 'chord' ? 'is-on' : ''} onClick={() => setMode('chord')}>
            Accord
          </button>
          <button type="button" className={mode === 'degree' ? 'is-on' : ''} onClick={() => setMode('degree')}>
            Degré
          </button>
        </div>
      </div>

      {canReplace && (
        <div className="md-seg md-seg-wide" aria-label="Action sur la chaîne">
          <button type="button" className={!replace ? 'is-on' : ''} onClick={() => setReplace(false)}>
            Ajouter à la fin
          </button>
          <button type="button" className={replace ? 'is-on' : ''} onClick={() => setReplace(true)}>
            Remplacer l’accord {selectedIndex}
          </button>
        </div>
      )}

      {mode === 'chord' ? (
        <>
          <div className="md-label">Note</div>
          <div className="md-pill-grid md-roots">
            {ROOTS.map((r) => (
              <button
                key={r}
                type="button"
                className={`md-pill ${root === r ? 'is-on' : ''}`}
                onClick={() => setRoot(r)}
              >
                {r}
              </button>
            ))}
          </div>
          <div className="md-label">Couleur</div>
          <div className="md-pill-grid">
            {QUALITIES.map((q) => (
              <button
                key={q.id || 'maj'}
                type="button"
                className={`md-pill ${quality === q.id ? 'is-on' : ''}`}
                onClick={() => setQuality(q.id)}
              >
                {q.label}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-accent md-big-btn" onClick={() => pick(picked)}>
            {replacing ? `Remplacer par ${picked}` : `+ Ajouter ${picked}`}
          </button>
        </>
      ) : (
        <>
          <div className="md-label">Degrés en {formatKey(musicalKey)}</div>
          <div className="md-degree-grid">
            {DEGREES.map((d) => (
              <button key={d} type="button" className="md-degree" onClick={() => pick(d)}>
                <span className="md-degree-num mono">{d === 'vii' ? 'vii°' : d}</span>
                <span className="md-degree-chord mono">{tokenToChord(d, musicalKey)}</span>
              </button>
            ))}
          </div>
        </>
      )}

      <details className="md-quick">
        <summary>Saisie rapide au clavier</summary>
        <div className="md-quick-row">
          <input
            className="mono"
            value={draft}
            placeholder="C-Am-F-G  ou  I-V-vi-IV"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                onTypeText(parseTokens(draft))
                setDraft('')
              }
            }}
            aria-label="Saisie de progression"
          />
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => {
              onTypeText(parseTokens(draft))
              setDraft('')
            }}
          >
            Remplacer la chaîne
          </button>
        </div>
      </details>
    </div>
  )
}
