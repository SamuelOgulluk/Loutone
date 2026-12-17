import { useMemo } from 'react'
import type { MusicalKey } from '@/midi/progressions'
import {
  BASSES,
  STYLES,
  accompanimentForSection,
  type AccompNote,
  type AccompSettings,
  type BassId,
  type StyleId,
} from './accompaniment'

/** Mini piano roll d'un accord de Do joué 4 temps dans ce style. */
function Thumb({ notes }: { notes: AccompNote[] }) {
  const lo = 24
  const hi = 84
  return (
    <span className="md-thumb" aria-hidden>
      {notes.map((n, i) => (
        <i
          key={i}
          className={n.layer === 'bass' ? 'is-bass' : ''}
          style={{
            left: `${(n.start / 4) * 100}%`,
            width: `${Math.max(3, (n.duration / 4) * 100)}%`,
            bottom: `${Math.min(92, Math.max(2, ((n.pitch - lo) / (hi - lo)) * 100))}%`,
          }}
        />
      ))}
    </span>
  )
}

const KEY_C: MusicalKey = { tonic: 'C', mode: 'maj' }

type Props = {
  settings: AccompSettings
  /** style de la section choisie s'il est propre à elle */
  sectionStyle: StyleId | undefined
  sectionName: string
  onStyle: (id: StyleId, scope: 'song' | 'section') => void
  onClearSectionStyle: () => void
  onSettings: (patch: Partial<AccompSettings>) => void
  scope: 'song' | 'section'
  onScope: (s: 'song' | 'section') => void
  onListen: () => void
}

export function AccompanimentPicker({
  settings,
  sectionStyle,
  sectionName,
  onStyle,
  onClearSectionStyle,
  onSettings,
  scope,
  onScope,
  onListen,
}: Props) {
  const demo = useMemo(() => {
    const out = new Map<string, AccompNote[]>()
    for (const st of STYLES) {
      out.set(
        st.id,
        accompanimentForSection(['C'], undefined, st.id, KEY_C, [4], 4, 4, { ...settings, bass: 'off', humanize: false, swing: false }),
      )
    }
    for (const b of BASSES) {
      out.set(
        `bass-${b.id}`,
        accompanimentForSection(['C'], undefined, 'hold', KEY_C, [4], 4, 4, { ...settings, bass: b.id, humanize: false, swing: false }).filter((n) => n.layer === 'bass'),
      )
    }
    return out
  }, [settings])

  const current = scope === 'section' ? (sectionStyle ?? settings.style) : settings.style

  return (
    <div className="md-accomp">
      <div className="md-accomp-scope">
        <div className="md-seg" role="radiogroup" aria-label="Portée">
          <button type="button" className={scope === 'song' ? 'is-on' : ''} onClick={() => onScope('song')}>
            Tout le morceau
          </button>
          <button type="button" className={scope === 'section' ? 'is-on' : ''} onClick={() => onScope('section')}>
            Seulement « {sectionName} »
          </button>
        </div>
        {scope === 'section' && sectionStyle && (
          <button type="button" className="btn btn-compact" onClick={onClearSectionStyle}>
            Reprendre le style du morceau
          </button>
        )}
        <button type="button" className="btn btn-compact" onClick={onListen}>
          ▶ Écouter la section
        </button>
      </div>

      <div className="md-label">Accords (main droite / gauche)</div>
      <div className="md-cards md-cards-style">
        {STYLES.map((st) => (
          <button
            key={st.id}
            type="button"
            className={`md-card-pick ${current === st.id ? 'is-on' : ''}`}
            onClick={() => onStyle(st.id, scope)}
          >
            <Thumb notes={demo.get(st.id) ?? []} />
            <span className="md-card-title">{st.label}</span>
            <span className="md-card-sub">{st.feel}</span>
          </button>
        ))}
      </div>

      <div className="md-label">Basse (sur sa propre piste)</div>
      <div className="md-cards md-cards-style">
        {BASSES.map((b) => (
          <button
            key={b.id}
            type="button"
            className={`md-card-pick ${settings.bass === b.id ? 'is-on' : ''}`}
            onClick={() => onSettings({ bass: b.id as BassId })}
          >
            <Thumb notes={demo.get(`bass-${b.id}`) ?? []} />
            <span className="md-card-title">{b.label}</span>
            <span className="md-card-sub">{b.feel}</span>
          </button>
        ))}
      </div>

      <div className="md-accomp-opts">
        <div className="md-opt">
          <span>Nuance</span>
          <div className="md-seg">
            {(['soft', 'normal', 'strong'] as const).map((f) => (
              <button key={f} type="button" className={settings.feel === f ? 'is-on' : ''} onClick={() => onSettings({ feel: f })}>
                {f === 'soft' ? 'Douce' : f === 'normal' ? 'Normale' : 'Forte'}
              </button>
            ))}
          </div>
        </div>
        <div className="md-opt">
          <span>Disposition</span>
          <div className="md-seg">
            <button type="button" className={settings.voicing === 'close' ? 'is-on' : ''} onClick={() => onSettings({ voicing: 'close' })}>
              Serrée
            </button>
            <button type="button" className={settings.voicing === 'open' ? 'is-on' : ''} onClick={() => onSettings({ voicing: 'open' })}>
              Large
            </button>
          </div>
        </div>
        <div className="md-opt">
          <span>Hauteur</span>
          <div className="md-seg">
            {[-1, 0, 1].map((o) => (
              <button key={o} type="button" className={settings.octave === o ? 'is-on' : ''} onClick={() => onSettings({ octave: o })}>
                {o === -1 ? 'Grave' : o === 0 ? 'Normale' : 'Aiguë'}
              </button>
            ))}
          </div>
        </div>
        <label className="md-toggle md-opt-toggle">
          <input type="checkbox" checked={settings.swing} onChange={(e) => onSettings({ swing: e.target.checked })} />
          Swing
        </label>
        <label className="md-toggle md-opt-toggle">
          <input type="checkbox" checked={settings.humanize} onChange={(e) => onSettings({ humanize: e.target.checked })} />
          Jeu humain
        </label>
      </div>
    </div>
  )
}
