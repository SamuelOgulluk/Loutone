import { GROOVE_PRESETS } from '@/midi/progressions'

type Props = {
  grooveId: string
  onPick: (id: string) => void
}

/** Chaque groove est dessiné : une barre (= une mesure) coupée à chaque changement d'accord. */
export function RhythmPicker({ grooveId, onPick }: Props) {
  return (
    <div className="md-cards md-cards-groove">
      {grooveId === 'custom' && (
        <div className="md-card-pick is-on" aria-current>
          <span className="md-card-title">Ton rythme</span>
          <span className="md-card-sub">Dessiné à la main</span>
        </div>
      )}
      {GROOVE_PRESETS.map((g) => (
        <button
          key={g.id}
          type="button"
          className={`md-card-pick ${grooveId === g.id ? 'is-on' : ''}`}
          title="Écouter ce rythme"
          onClick={() => onPick(g.id)}
        >
          <span className="md-barshape" aria-hidden>
            {g.beats.map((b, i) => (
              <i key={i} style={{ flexGrow: b, flexBasis: 0 }} />
            ))}
          </span>
          <span className="md-card-title">{g.label}</span>
          <span className="md-card-sub">{g.feel}</span>
        </button>
      ))}
    </div>
  )
}
