import { useEffect, useRef } from 'react'
import { SECTION_LABELS, type MusicalKey } from '@/midi/progressions'
import type { SongSection } from '@/store/useModesStore'
import { ChordShape } from './ChordShape'
import type { AccompNote } from './accompaniment'
import { ROLE_INFO, ROLE_ORDER, SECTION_COLORS, chordRole, sectionHits, type Hit } from './modesShared'

type Group = Hit & { ticks: number[] }

/** Un accord = un bloc. Ses re-attaques (le rythme) sont de fines coupures à l'intérieur. */
function groupHits(hits: Hit[]): Group[] {
  const out: Group[] = []
  for (const h of hits) {
    const last = out[out.length - 1]
    if (last && last.ti === h.ti && Math.abs(last.start + last.dur - h.start) < 0.001) {
      last.ticks.push(h.start - last.start)
      last.dur += h.dur
    } else {
      out.push({ ...h, ticks: [] })
    }
  }
  return out
}

type Props = {
  sections: SongSection[]
  activeId: string
  musicalKey: MusicalKey
  pattern: number[]
  beatsPerBar: number
  showNames: boolean
  /** position de lecture en temps depuis le début du morceau, ou null à l'arrêt */
  playheadBeat: number | null
  onSelect: (id: string) => void
  onAdd: () => void
  onPlay: (section: SongSection) => void
  onResize: (id: string, bars: number) => void
  view: 'chords' | 'accomp' | 'melody'
  notesOf: (section: SongSection) => AccompNote[]
  melodyOf: (section: SongSection) => AccompNote[]
  selected: { sectionId: string; ti: number } | null
  /** durée (en temps) actuellement réglée pour cet accord */
  chordBeats: (section: SongSection, ti: number) => number
  onChordSelect: (sectionId: string, ti: number, chord: string) => void
  onChordResize: (sectionId: string, ti: number, beats: number) => void
}

/**
 * Frise du morceau. Une règle de mesures (1, 2, 3…) avec les temps, puis chaque section
 * dont la largeur est exactement sa durée, et dedans chaque accord à sa vraie durée.
 */
export function SongTimeline({
  sections,
  activeId,
  musicalKey,
  pattern,
  beatsPerBar,
  showNames,
  playheadBeat,
  onSelect,
  onAdd,
  onPlay,
  onResize,
  view,
  notesOf,
  melodyOf,
  selected,
  chordBeats,
  onChordSelect,
  onChordResize,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const totalBars = sections.reduce((n, s) => n + s.bars, 0)
  const totalBeats = totalBars * beatsPerBar

  // Suivre le curseur de lecture
  useEffect(() => {
    const el = scroller.current
    if (!el || playheadBeat === null) return
    const x = (playheadBeat / totalBeats) * (el.scrollWidth - 0) 
    if (x < el.scrollLeft + 40 || x > el.scrollLeft + el.clientWidth - 80) {
      el.scrollLeft = Math.max(0, x - el.clientWidth * 0.3)
    }
  }, [playheadBeat, totalBeats])

  const startResize = (e: React.PointerEvent, sec: SongSection) => {
    e.stopPropagation()
    e.preventDefault()
    const target = e.currentTarget as HTMLElement
    const block = target.parentElement as HTMLElement
    const barPx = block.getBoundingClientRect().width / sec.bars
    const x0 = e.clientX
    target.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const bars = Math.max(1, Math.min(32, sec.bars + Math.round((ev.clientX - x0) / barPx)))
      onResize(sec.id, bars)
    }
    const up = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }

  const startChordResize = (e: React.PointerEvent, sec: SongSection, ti: number) => {
    e.stopPropagation()
    e.preventDefault()
    const target = e.currentTarget as HTMLElement
    const hit = target.parentElement as HTMLElement
    const base = chordBeats(sec, ti)
    const px = parseFloat(getComputedStyle(hit.closest('.md-timeline') as HTMLElement).getPropertyValue('--beat')) || 1
    const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const pxPerBeat = px * remPx
    const x0 = e.clientX
    target.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const next = Math.round((base + (ev.clientX - x0) / pxPerBeat) * 4) / 4
      onChordResize(sec.id, ti, Math.max(0.25, Math.min(32, next)))
    }
    const up = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }

  let barCursor = 0
  return (
    <section className="md-card md-timeline">
      <div className="md-card-head">
        <h3>{view === 'accomp' ? 'Ton accompagnement' : view === 'melody' ? 'Ta mélodie' : 'Tes accords'}</h3>
        <div className="md-legend" aria-label="Légende des couleurs">
          {ROLE_ORDER.map((r) => (
            <span key={r} title={ROLE_INFO[r].hint} style={{ ['--role' as string]: ROLE_INFO[r].color }}>
              <i /> {ROLE_INFO[r].label}
            </span>
          ))}
        </div>
      </div>

      <div className="md-tl-scroll" ref={scroller}>
        <div className="md-tl" style={{ ['--bpb' as string]: beatsPerBar }}>
          <div className="md-ruler" style={{ width: `calc(${totalBeats} * var(--beat))` }}>
            {Array.from({ length: totalBars }, (_, i) => (
              <span key={i} className="md-ruler-bar" style={{ left: `calc(${i * beatsPerBar} * var(--beat))` }}>
                {i + 1}
              </span>
            ))}
          </div>

          <div className="md-tl-row">
            {sections.map((s) => {
              const startBar = barCursor
              barCursor += s.bars
              const beats = s.bars * beatsPerBar
              const hits = groupHits(sectionHits(s.tokens, s.beats, musicalKey, pattern, beats, beatsPerBar))
              const active = s.id === activeId
              return (
                <div
                  key={s.id}
                  role="button"
                  tabIndex={0}
                  className={`md-sec ${active ? 'is-on' : ''}`}
                  data-start-bar={startBar + 1}
                  style={{ width: `calc(${beats} * var(--beat))`, ['--sec' as string]: SECTION_COLORS[s.kind] }}
                  onClick={() => onSelect(s.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelect(s.id)
                    }
                  }}
                >
                  <div className="md-sec-head">
                    <span className="md-sec-name">{SECTION_LABELS[s.kind]}</span>
                    <button
                      type="button"
                      className="md-sec-play"
                      aria-label={`Écouter ${SECTION_LABELS[s.kind]}`}
                      title="Écouter cette section"
                      onClick={(e) => {
                        e.stopPropagation()
                        onPlay(s)
                      }}
                    >
                      ▶
                    </button>
                  </div>
                  <div className="md-sec-bars mono">
                    {s.bars} mesure{s.bars > 1 ? 's' : ''}
                  </div>
                  <div className="md-lane">
                    {hits.length === 0 && <span className="md-lane-empty">Aucun accord</span>}
                    {view === 'melody' &&
                      hits.map((h, i) => (
                        <span
                          key={`d${i}`}
                          className="md-dimchord"
                          style={{ left: `calc(${h.start} * var(--beat))`, width: `calc(${h.dur} * var(--beat))`, ['--role' as string]: ROLE_INFO[chordRole(h.chord, musicalKey)].color }}
                        />
                      ))}
                    {view === 'melody' &&
                      melodyOf(s).map((n, i) => (
                        <i
                          key={`m${i}`}
                          className="md-note is-mel"
                          style={{
                            left: `calc(${n.start} * var(--beat))`,
                            width: `calc(${n.duration} * var(--beat))`,
                            bottom: `${Math.min(94, Math.max(1, ((n.pitch - 52) / 40) * 100))}%`,
                          }}
                        />
                      ))}
                    {view === 'accomp' &&
                      notesOf(s).map((n, i) => (
                        <i
                          key={`n${i}`}
                          className={`md-note ${n.layer === 'bass' ? 'is-bass' : ''}`}
                          style={{
                            left: `calc(${n.start} * var(--beat))`,
                            width: `calc(${n.duration} * var(--beat))`,
                            bottom: `${Math.min(94, Math.max(1, ((n.pitch - 24) / 62) * 100))}%`,
                          }}
                        />
                      ))}
                    {view === 'chords' && hits.map((h, i) => (
                      <div
                        key={i}
                        className={`md-hit ${selected && selected.sectionId === s.id && selected.ti === h.ti ? 'is-sel' : ''}`}
                        style={{
                          left: `calc(${h.start} * var(--beat))`,
                          width: `calc(${h.dur} * var(--beat))`,
                        }}
                      >
                        <button
                          type="button"
                          className="md-hit-body"
                          title={`${h.dur} temps — clique pour choisir, tire le bord pour changer la durée`}
                          onClick={(e) => {
                            e.stopPropagation()
                            onSelect(s.id)
                            onChordSelect(s.id, h.ti, h.chord)
                          }}
                        >
                          <ChordShape chord={h.chord} musicalKey={musicalKey} label={showNames ? h.chord : undefined} />
                          {h.ticks.map((t, k) => (
                            <span key={k} className="md-tick" style={{ left: `calc(${t} * var(--beat))` }} />
                          ))}
                        </button>
                        <span
                          className="md-hit-handle"
                          title="Tirer pour changer la durée de l’accord"
                          onPointerDown={(e) => startChordResize(e, s, h.ti)}
                        />
                      </div>
                    ))}
                  </div>
                  <span
                    className="md-sec-handle"
                    title="Glisser pour changer la durée"
                    onPointerDown={(e) => startResize(e, s)}
                  />
                </div>
              )
            })}
            <button type="button" className="md-sec-add" onClick={onAdd} title="Ajouter une section">
              <span>+</span>
              <small>Section</small>
            </button>
          </div>

          {playheadBeat !== null && (
            <div className="md-playhead" style={{ left: `calc(${playheadBeat} * var(--beat))` }} aria-hidden />
          )}
        </div>
      </div>
      <p className="md-tl-help">
        Chaque case est un accord, sa largeur est sa durée. Les traits dessinent ses notes (plus haut = plus aigu).
        Tire le bord d’un accord pour changer sa durée, celui d’une section pour l’allonger.
      </p>
    </section>
  )
}
