import { useEffect, useMemo, useState } from 'react'
import type { MusicalKey } from '@/midi/progressions'
import { parseChord } from '@/midi/chords'
import type { SongSection } from '@/store/useModesStore'
import { ChordBuilder } from './ChordBuilder'
import { tokenToChord } from './modesShared'

type Props = {
  section: SongSection
  musicalKey: MusicalKey
  onTokens: (tokens: string[]) => void
  onPreview: (chords: string[]) => void
}

export function ChainEditor({ section, musicalKey, onTokens, onPreview }: Props) {
  const [selected, setSelected] = useState<number | null>(null)
  const tokens = section.tokens

  // Quand on change de section, la sélection d'accord n'a plus de sens
  useEffect(() => setSelected(null), [section.id])

  const chords = useMemo(() => tokens.map((t) => tokenToChord(t, musicalKey)), [tokens, musicalKey])
  const playable = (list: string[]) => list.filter((c) => c && parseChord(c))

  const change = (next: string[], previewIndex?: number) => {
    onTokens(next)
    if (previewIndex !== undefined) {
      const c = tokenToChord(next[previewIndex] ?? '', musicalKey)
      if (c && parseChord(c)) onPreview([c])
    }
  }

  const add = (token: string) => {
    const next = [...tokens, token]
    change(next, next.length - 1)
    setSelected(next.length - 1)
  }
  const replaceSelected = (token: string) => {
    if (selected === null) return
    change(tokens.map((t, i) => (i === selected ? token : t)), selected)
  }
  const removeSelected = () => {
    if (selected === null) return
    const next = tokens.filter((_, i) => i !== selected)
    change(next)
    setSelected(next.length ? Math.min(selected, next.length - 1) : null)
  }
  const moveSelected = (dir: -1 | 1) => {
    if (selected === null) return
    const j = selected + dir
    if (j < 0 || j >= tokens.length) return
    const next = [...tokens]
    ;[next[selected], next[j]] = [next[j], next[selected]]
    change(next)
    setSelected(j)
  }

  return (
    <div className="md-chords">
      <section className="md-card">
        <div className="md-card-head">
          <h3>Accords de la section</h3>
          <div className="md-actions">
            {selected !== null && (
              <>
                <button type="button" className="btn btn-compact" onClick={() => moveSelected(-1)} title="Décaler vers la gauche">
                  ←
                </button>
                <button type="button" className="btn btn-compact" onClick={() => moveSelected(1)} title="Décaler vers la droite">
                  →
                </button>
                <button type="button" className="btn btn-compact" onClick={removeSelected} title="Supprimer cet accord">
                  Supprimer
                </button>
              </>
            )}
            <button
              type="button"
              className="btn btn-compact"
              disabled={!tokens.length}
              onClick={() => change([])}
              title="Vider la section"
            >
              Tout effacer
            </button>
          </div>
        </div>

        <div className="md-chain" role="list">
          {tokens.length === 0 && (
            <p className="md-empty">Choisis une progression dans la bibliothèque, ou construis-la accord par accord.</p>
          )}
          {tokens.map((token, i) => {
            const chord = chords[i]
            const ok = Boolean(chord && parseChord(chord))
            const isDegree = chord !== token
            return (
              <button
                key={`${i}-${token}`}
                type="button"
                role="listitem"
                className={`md-chord ${selected === i ? 'is-on' : ''} ${ok ? '' : 'is-bad'}`}
                title={ok ? 'Clic : sélectionner et écouter' : `Accord invalide : ${token}`}
                onClick={() => {
                  setSelected(selected === i ? null : i)
                  if (ok) onPreview([chord])
                }}
              >
                <span className="md-chord-idx">{i + 1}</span>
                <span className="md-chord-name mono">{chord || token}</span>
                {isDegree && <span className="md-chord-deg mono">{token}</span>}
              </button>
            )
          })}
        </div>
      </section>

      <div className="md-two md-two-one">
        <section className="md-card">
          <ChordBuilder
            musicalKey={musicalKey}
            selectedIndex={selected === null ? null : selected + 1}
            onAdd={add}
            onReplace={replaceSelected}
            onTypeText={(next) => {
              change(next)
              setSelected(null)
              const list = playable(next.map((t) => tokenToChord(t, musicalKey)))
              if (list.length) onPreview(list)
            }}
          />
        </section>
      </div>
    </div>
  )
}
