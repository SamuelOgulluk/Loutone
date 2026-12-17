import { useMemo } from 'react'
import { cellsToStepHits, type RhythmCell } from '@/midi/progressions'

const STEPS_PER_BAR = 16

type GridProps = {
  cells: RhythmCell[]
  grooveId: string
  beatsPerBar: number
  onToggleStep: (index: number) => void
}

/** Dessiner son propre rythme : une case = un moment de la mesure où l'accord peut changer. */
export function StepGrid({ cells, grooveId, beatsPerBar, onToggleStep }: GridProps) {
  const state = useMemo(() => cellsToStepHits(cells, beatsPerBar, STEPS_PER_BAR), [cells, beatsPerBar])
  return (
    <div className="md-rhythm">
      <div>
        <div className="md-card-head">
          <h3>Dessiner son rythme</h3>
          {grooveId === 'custom' && <span className="md-chip is-on">Perso</span>}
        </div>
        <p className="md-help">Clique une case pour placer ou retirer un coup. Chaque accord est rejoué selon ce motif. La première est fixe.</p>
        {Array.from({ length: state.bars }, (_, bar) => (
          <div key={bar} className="md-steps-bar">
            {state.bars > 1 && <div className="md-steps-title">Mesure {bar + 1}</div>}
            <div className="md-steps-beats" aria-hidden>
              {Array.from({ length: beatsPerBar }, (_, b) => (
                <span key={b} style={{ left: `${(b / beatsPerBar) * 100}%` }}>
                  {b + 1}
                </span>
              ))}
            </div>
            <div className="md-steps" style={{ gridTemplateColumns: `repeat(${STEPS_PER_BAR}, minmax(0, 1fr))` }}>
              {state.hits.slice(bar * STEPS_PER_BAR, (bar + 1) * STEPS_PER_BAR).map((on, k) => {
                const i = bar * STEPS_PER_BAR + k
                const onBeat = k % (STEPS_PER_BAR / beatsPerBar) < 0.01 || (k * beatsPerBar) % STEPS_PER_BAR === 0
                return (
                  <button
                    key={i}
                    type="button"
                    className={`md-step ${on ? 'is-on' : ''} ${onBeat ? 'is-beat' : ''}`}
                    title={i === 0 ? 'Départ (fixe)' : on ? 'Retirer ce coup' : 'Ajouter un coup'}
                    aria-pressed={on}
                    onClick={() => onToggleStep(i)}
                  />
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
