import { useMemo } from 'react'
import type { MusicalKey } from '@/midi/progressions'
import type { AccompNote } from './accompaniment'
import { MELODY_INSTRUMENTS, MELODY_STYLES, melodyForSection, type MelodySettings, type MelodyStyleId } from './melody'

function Thumb({ notes }: { notes: AccompNote[] }) {
  const lo = 55
  const hi = 88
  return (
    <span className="md-thumb" aria-hidden>
      {notes.map((n, i) => (
        <i
          key={i}
          className="is-mel"
          style={{
            left: `${(n.start / 8) * 100}%`,
            width: `${Math.max(3, (n.duration / 8) * 100)}%`,
            bottom: `${Math.min(92, Math.max(2, ((n.pitch - lo) / (hi - lo)) * 100))}%`,
          }}
        />
      ))}
    </span>
  )
}

const KEY_C: MusicalKey = { tonic: 'C', mode: 'maj' }

type Props = {
  settings: MelodySettings
  sectionName: string
  sectionOn: boolean
  withAccomp: boolean
  onSettings: (patch: Partial<MelodySettings>) => void
  onSectionOn: (on: boolean) => void
  onWithAccomp: (on: boolean) => void
  onListen: () => void
  onSend: () => void
}

/** La mélodie : une ligne qui chante par-dessus les accords, sur sa propre piste. */
export function MelodyPicker({ settings, sectionName, sectionOn, withAccomp, onSettings, onSectionOn, onWithAccomp, onListen, onSend }: Props) {
  const demo = useMemo(() => {
    const out = new Map<MelodyStyleId, AccompNote[]>()
    for (const st of MELODY_STYLES) {
      out.set(st.id, melodyForSection(['I', 'V'], undefined, KEY_C, [4], 8, 4, { ...settings, style: st.id }, 0))
    }
    return out
  }, [settings])

  return (
    <div className="md-accomp">
      <div className="md-accomp-scope">
        <button type="button" className="btn btn-compact" onClick={onListen}>
          ▶ Écouter la mélodie
        </button>
        <button type="button" className="btn btn-compact" onClick={() => onSettings({ seed: settings.seed + 1 })} title="Garde le style, change les notes">
          🎲 Autre idée
        </button>
        <label className="md-toggle md-opt-toggle">
          <input type="checkbox" checked={withAccomp} onChange={(e) => onWithAccomp(e.target.checked)} />
          Avec l’accompagnement
        </label>
        <label className="md-toggle md-opt-toggle">
          <input type="checkbox" checked={sectionOn} onChange={(e) => onSectionOn(e.target.checked)} />
          Mélodie sur « {sectionName} »
        </label>
      </div>

      <div className="md-label">Caractère de la mélodie</div>
      <div className="md-cards md-cards-style">
        {MELODY_STYLES.map((st) => (
          <button
            key={st.id}
            type="button"
            className={`md-card-pick ${settings.style === st.id ? 'is-on' : ''}`}
            onClick={() => onSettings({ style: st.id })}
          >
            <Thumb notes={demo.get(st.id) ?? []} />
            <span className="md-card-title">{st.label}</span>
            <span className="md-card-sub">{st.feel}</span>
          </button>
        ))}
      </div>

      <div className="md-accomp-opts">
        <div className="md-opt">
          <span>Nombre de notes</span>
          <div className="md-seg">
            {(['low', 'mid', 'high'] as const).map((d) => (
              <button key={d} type="button" className={settings.density === d ? 'is-on' : ''} onClick={() => onSettings({ density: d })}>
                {d === 'low' ? 'Peu' : d === 'mid' ? 'Normal' : 'Beaucoup'}
              </button>
            ))}
          </div>
        </div>
        <div className="md-opt">
          <span>Hauteur</span>
          <div className="md-seg">
            {(['low', 'mid', 'high'] as const).map((d) => (
              <button key={d} type="button" className={settings.range === d ? 'is-on' : ''} onClick={() => onSettings({ range: d })}>
                {d === 'low' ? 'Grave' : d === 'mid' ? 'Moyenne' : 'Aiguë'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="md-label">Instrument de la mélodie</div>
      <div className="md-chips">
        {MELODY_INSTRUMENTS.map((i) => (
          <button key={i.id} type="button" className={`md-chip ${settings.instrument === i.id ? 'is-on' : ''}`} onClick={() => onSettings({ instrument: i.id })}>
            {i.label}
          </button>
        ))}
      </div>

      <div className="md-part-send">
        <button type="button" className="btn btn-accent" onClick={onSend}>
          Envoyer la mélodie dans l’arrangement →
        </button>
        <span className="md-muted">Elle arrive sur sa propre piste « Mélodie ».</span>
      </div>
    </div>
  )
}
