import { useCallback, useEffect, useRef, useState } from 'react'
import { useDawStore } from '@/store/useDawStore'
import { useModesStore, type SongSection } from '@/store/useModesStore'
import { audioEngine } from '@/audio/engine'
import { applyModesToProject, type ApplyPart } from '@/project/applyModes'
import {
  SECTION_KINDS,
  SECTION_LABELS,
  cellsToStepHits,
  getGroove,
  grooveToCells,
  stepHitsToCells,
  type SectionKind,
} from '@/midi/progressions'
import { ChainEditor } from './ChainEditor'
import { ChordLibrary } from './ChordLibrary'
import { RhythmPicker } from './RhythmPicker'
import { SongTimeline } from './SongTimeline'
import { StepGrid } from './StepGrid'
import { AccompanimentPicker } from './AccompanimentPicker'
import { accompanimentForSection } from './accompaniment'
import { MelodyPicker } from './MelodyPicker'
import { melodyForSection } from './melody'
import { SECTION_COLORS, beatsFromPattern, tokensToChords } from './modesShared'

const STEPS_PER_BAR = 16
const KEY_NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

/** t0 = instant (horloge audio) où le premier son démarre réellement */
type Playback = { fromBeat: number; toBeat: number; t0: number }

export function ModesPanel() {
  const project = useDawStore((s) => s.project)
  const setBpm = useDawStore((s) => s.setBpm)
  const setMainView = useDawStore((s) => s.setMainView)

  const {
    key,
    sections,
    activeId,
    grooveId,
    rhythmCells,
    setKey,
    setActive,
    updateSection,
    addSection,
    duplicateSection,
    moveSection,
    removeSection,
    setRhythm,
    accomp,
    setAccomp,
    melody,
    setMelody,
    part,
    setPart,
  } = useModesStore()

  const [status, setStatus] = useState('')
  const [showNames, setShowNames] = useState(false)
  const [keyOpen, setKeyOpen] = useState(false)
  const [accScope, setAccScope] = useState<'song' | 'section'>('song')
  const [melWithAccomp, setMelWithAccomp] = useState(true)
  const [play, setPlay] = useState<Playback | null>(null)
  const [selChord, setSelChord] = useState<{ sectionId: string; ti: number } | null>(null)
  const [playBeat, setPlayBeat] = useState<number | null>(null)
  const keyRef = useRef<HTMLDivElement>(null)

  const beatsPerBar = project.timeSignature.numerator
  const bpm = project.bpm
  const active = sections.find((s) => s.id === activeId) ?? sections[0]
  const pattern = rhythmCells.map((c) => c.beats)
  const totalBars = sections.reduce((n, s) => n + s.bars, 0)

  const flash = (msg: string, ms = 3000) => {
    setStatus(msg)
    window.setTimeout(() => setStatus(''), ms)
  }

  /* ── Écoute : un seul bouton, une seule logique ─────────────────────── */

  const stop = useCallback(() => {
    audioEngine.stopPreview()
    setPlay(null)
    setPlayBeat(null)
  }, [])

  useEffect(() => () => audioEngine.stopPreview(), [])

  const notesOf = (sec: SongSection, k = key, pat = pattern, acc = accomp) =>
    accompanimentForSection(sec.tokens, sec.beats, sec.style, k, pat, sec.bars * beatsPerBar, beatsPerBar, acc)

  const melodyOf = (sec: SongSection, idx: number, k = key, pat = pattern, mel = melody) =>
    sec.melodyOff ? [] : melodyForSection(sec.tokens, sec.beats, k, pat, sec.bars * beatsPerBar, beatsPerBar, mel, idx)

  type PlayOpts = { k?: typeof key; pat?: number[]; acc?: typeof accomp; mel?: typeof melody; accompOn?: boolean; melodyOn?: boolean }

  /** Joue de `fromBeat` à `toBeat` (en temps, depuis le début du morceau). */
  const playRange = async (secs: SongSection[], fromBeat: number, toBeat: number, o: PlayOpts = {}) => {
    const { k = key, pat = pattern, acc = accomp, mel = melody, accompOn = true, melodyOn = false } = o
    const items: { pitch: number; start: number; duration: number; velocity: number; instrumentId: string }[] = []
    let cursor = 0
    secs.forEach((s, idx) => {
      const list = [
        ...(accompOn ? notesOf(s, k, pat, acc) : []),
        ...(melodyOn ? melodyOf(s, idx, k, pat, mel) : []),
      ]
      for (const n of list) {
        const a = cursor + n.start
        const b = a + n.duration
        if (b <= fromBeat || a >= toBeat) continue
        items.push({
          pitch: n.pitch,
          start: Math.max(a, fromBeat) - fromBeat,
          duration: Math.min(b, toBeat) - Math.max(a, fromBeat),
          velocity: n.velocity,
          instrumentId: n.layer === 'bass' ? 'bass' : n.layer === 'melody' ? mel.instrument : 'piano',
        })
      }
      cursor += s.bars * beatsPerBar
    })
    if (!items.length) {
      flash('Rien à écouter : ajoute des accords')
      return
    }
    setPlay(null)
    setPlayBeat(null)
    const startAt = await audioEngine.previewNotes(items, bpm)
    // Le curseur démarre quand le son démarre vraiment (pas quand on a cliqué)
    if (startAt != null) {
      setPlay({ fromBeat, toBeat, t0: startAt })
      setPlayBeat(fromBeat)
    }
  }

  const sectionStartBeat = (id: string) => {
    let beat = 0
    for (const s of sections) {
      if (s.id === id) break
      beat += s.bars * beatsPerBar
    }
    return beat
  }

  const playSong = () => playRange(sections, 0, totalBars * beatsPerBar, { melodyOn: true })
  const sectionRange = (s: SongSection) => {
    const start = sectionStartBeat(s.id)
    return [start, start + s.bars * beatsPerBar] as const
  }
  const playSection = (s: SongSection, o: PlayOpts = {}) => {
    const [a, b] = sectionRange(s)
    void playRange(sections, a, b, o)
  }
  const chordBeats = (sec: SongSection, ti: number) =>
    (sec.beats ?? beatsFromPattern(sec.tokens, key, pattern, beatsPerBar))[ti] ?? beatsPerBar

  const setChordBeats = (secId: string, ti: number, beats: number) => {
    const sec = useModesStore.getState().sections.find((x) => x.id === secId)
    if (!sec) return
    const base = sec.beats ? [...sec.beats] : beatsFromPattern(sec.tokens, key, pattern, beatsPerBar)
    base[ti] = beats
    updateSection(secId, { beats: base })
  }

  const playOneChord = (chord: string) => {
    void audioEngine.previewChordProgression([chord], {
      chordSecs: [((beatsPerBar * 60) / bpm) * 0.8],
      gapSec: 0,
      octave: 3,
      instrumentId: 'piano',
    })
    setPlay(null)
    setPlayBeat(null)
  }

  const playList = (chords: string[]) => {
    void audioEngine.previewChordProgression(chords, {
      chordSecs: chords.map(() => ((beatsPerBar * 60) / bpm) * 0.6),
      gapSec: 0,
      octave: 3,
      instrumentId: 'piano',
    })
    setPlay(null)
    setPlayBeat(null)
  }

  // Curseur de lecture
  useEffect(() => {
    if (!play) return
    let raf = 0
    const tick = () => {
      const beat = play.fromBeat + Math.max(0, audioEngine.audibleTime() - play.t0) * (bpm / 60)
      if (beat >= play.toBeat) {
        setPlay(null)
        setPlayBeat(null)
        return
      }
      setPlayBeat(beat)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [play, bpm])

  // Ferme le menu d'ambiance au clic extérieur
  useEffect(() => {
    if (!keyOpen) return
    const close = (e: MouseEvent) => {
      if (!keyRef.current?.contains(e.target as Node)) setKeyOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [keyOpen])

  /* ── Édition ─────────────────────────────────────────────────────── */

  const onKey = (patch: Partial<typeof key>) => {
    const next = { ...key, ...patch }
    setKey(patch)
    const tokens = tokensToChords(active.tokens, next)
    if (tokens.length) {
      void audioEngine.previewChordProgression(tokens, {
        chordSecs: tokens.map(() => ((beatsPerBar * 60) / bpm) * 0.6),
        gapSec: 0,
        octave: 3,
        instrumentId: 'piano',
      })
    }
  }

  const previewActive = (o: PlayOpts = {}) => playSection(active, o)

  const pickGroove = (id: string) => {
    const cells = grooveToCells(getGroove(id), beatsPerBar)
    setRhythm(cells, id)
    updateSection(active.id, { beats: undefined })
    previewActive({ pat: cells.map((c) => c.beats) })
  }

  const toggleStep = (index: number) => {
    if (index === 0) return
    const { hits } = cellsToStepHits(rhythmCells, beatsPerBar, STEPS_PER_BAR)
    const next = [...hits]
    next[index] = !next[index]
    const cells = stepHitsToCells(next, beatsPerBar, STEPS_PER_BAR)
    setRhythm(cells, 'custom')
    previewActive({ pat: cells.map((c) => c.beats) })
  }

  const pickProgression = (degrees: string[]) => {
    updateSection(active.id, { tokens: degrees, beats: undefined })
    // lit la section avec ses nouveaux accords (l'état n'est pas encore à jour : on recalcule)
    const start = sectionStartBeat(active.id)
    const next = sections.map((s) => (s.id === active.id ? { ...s, tokens: degrees, beats: undefined } : s))
    void playRange(next, start, start + active.bars * beatsPerBar)
  }

  const applyToProject = (parts?: ApplyPart[]) => {
    stop()
    const res = applyModesToProject(parts)
    if (!res.ok) flash(res.message)
  }

  const secColor = SECTION_COLORS[active.kind]
  const isPlaying = play !== null

  return (
    <div className="md-root panel">
      <header className="md-head">
        <div className="md-title">
          <h2>Ton morceau</h2>
          <p>Trois parties à régler séparément : les accords, l’accompagnement, la mélodie.</p>
        </div>
        <div className="md-head-actions">
          {status && (
            <span className="md-muted" role="status">
              {status}
            </span>
          )}
          <div className="md-key" ref={keyRef}>
            <button type="button" className="btn btn-compact" onClick={() => setKeyOpen((o) => !o)} aria-expanded={keyOpen}>
              {key.mode === 'maj' ? '☀ Joyeux' : '☾ Triste'} · {key.tonic}
              <span aria-hidden> ▾</span>
            </button>
            {keyOpen && (
              <div className="md-key-pop" role="dialog" aria-label="Tonalité">
                <div className="md-label">Ambiance générale</div>
                <div className="md-seg md-seg-wide">
                  <button type="button" className={key.mode === 'maj' ? 'is-on' : ''} onClick={() => onKey({ mode: 'maj' })}>
                    ☀ Joyeux (majeur)
                  </button>
                  <button type="button" className={key.mode === 'min' ? 'is-on' : ''} onClick={() => onKey({ mode: 'min' })}>
                    ☾ Triste (mineur)
                  </button>
                </div>
                <div className="md-label">Note de base (plus grave ou plus aiguë)</div>
                <div className="md-notes">
                  {KEY_NOTES.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`md-pill ${key.tonic === n ? 'is-on' : ''}`}
                      onClick={() => onKey({ tonic: n })}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <button type="button" className="btn btn-compact" onClick={() => setMainView('arrange')}>
            ← Arrangement
          </button>
          <button type="button" className="btn btn-accent" onClick={() => applyToProject()}>
            Tout envoyer dans l’arrangement →
          </button>
        </div>
      </header>

      <div className="md-body">
        <div className="md-player">
          <button
            type="button"
            className={`md-play ${isPlaying ? 'is-on' : ''}`}
            onClick={isPlaying ? stop : playSong}
            aria-label={isPlaying ? 'Arrêter' : 'Écouter le morceau'}
          >
            <span aria-hidden>{isPlaying ? '■' : '▶'}</span>
            {isPlaying ? 'Arrêter' : 'Écouter le morceau'}
          </button>
          <label className="md-tempo">
            Tempo
            <input
              type="number"
              className="mono"
              min={40}
              max={240}
              value={bpm}
              onChange={(e) => setBpm(Number(e.target.value) || 100)}
            />
            <span className="md-muted">temps / min</span>
          </label>
          <span className="md-muted mono md-total">
            {totalBars} mesures · {Math.round(((totalBars * beatsPerBar * 60) / bpm) * 10) / 10} s
          </span>
          <label className="md-toggle">
            <input type="checkbox" checked={showNames} onChange={(e) => setShowNames(e.target.checked)} />
            Afficher les noms d’accords
          </label>
        </div>

        <SongTimeline
          sections={sections}
          activeId={active.id}
          musicalKey={key}
          pattern={pattern}
          beatsPerBar={beatsPerBar}
          showNames={showNames}
          playheadBeat={playBeat}
          onSelect={setActive}
          onAdd={() => addSection()}
          onPlay={playSection}
          onResize={(id, bars) => updateSection(id, { bars })}
          view={part}
          notesOf={(sec) => notesOf(sec)}
          melodyOf={(sec) => melodyOf(sec, sections.findIndex((x) => x.id === sec.id))}
          selected={selChord}
          chordBeats={chordBeats}
          onChordSelect={(sectionId, ti, chord) => {
            setSelChord({ sectionId, ti })
            playOneChord(chord)
          }}
          onChordResize={setChordBeats}
        />

        <section className="md-card md-editor" style={{ ['--sec' as string]: secColor }}>
          <div className="md-editor-head">
            <div>
              <div className="md-editor-kicker">Section sélectionnée</div>
              <div className="md-kinds" role="radiogroup" aria-label="Type de section">
                {SECTION_KINDS.map((k: SectionKind) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={active.kind === k}
                    className={`md-kind ${active.kind === k ? 'is-on' : ''}`}
                    style={{ ['--sec' as string]: SECTION_COLORS[k] }}
                    onClick={() => updateSection(active.id, { kind: k })}
                  >
                    {SECTION_LABELS[k]}
                  </button>
                ))}
              </div>
            </div>
            <div className="md-editor-tools">
              <div className="md-stepper" aria-label="Durée">
                <button
                  type="button"
                  className="btn btn-compact"
                  aria-label="Une mesure de moins"
                  onClick={() => updateSection(active.id, { bars: Math.max(1, active.bars - 1) })}
                >
                  −
                </button>
                <span className="mono">
                  {active.bars} mesure{active.bars > 1 ? 's' : ''}
                </span>
                <button
                  type="button"
                  className="btn btn-compact"
                  aria-label="Une mesure de plus"
                  onClick={() => updateSection(active.id, { bars: Math.min(32, active.bars + 1) })}
                >
                  +
                </button>
              </div>
              <button type="button" className="btn btn-compact" onClick={() => moveSection(active.id, -1)} title="Avancer dans le morceau">
                ←
              </button>
              <button type="button" className="btn btn-compact" onClick={() => moveSection(active.id, 1)} title="Reculer dans le morceau">
                →
              </button>
              <button type="button" className="btn btn-compact" onClick={() => duplicateSection(active.id)}>
                Dupliquer
              </button>
              <button
                type="button"
                className="btn btn-compact"
                disabled={sections.length <= 1}
                onClick={() => removeSection(active.id)}
              >
                Supprimer
              </button>
            </div>
          </div>

          {selChord && selChord.sectionId === active.id && active.tokens[selChord.ti] !== undefined && (
            <div className="md-chord-edit">
              <span>Accord sélectionné</span>
              <b className="mono">{tokensToChords([active.tokens[selChord.ti]], key)[0] ?? active.tokens[selChord.ti]}</b>
              <span>dure</span>
              <div className="md-stepper">
                <button
                  type="button"
                  className="btn btn-compact"
                  aria-label="Raccourcir"
                  onClick={() => setChordBeats(active.id, selChord.ti, Math.max(0.25, chordBeats(active, selChord.ti) - 0.5))}
                >
                  −
                </button>
                <span className="mono">{chordBeats(active, selChord.ti)} temps</span>
                <button
                  type="button"
                  className="btn btn-compact"
                  aria-label="Allonger"
                  onClick={() => setChordBeats(active.id, selChord.ti, Math.min(32, chordBeats(active, selChord.ti) + 0.5))}
                >
                  +
                </button>
              </div>
              <div className="md-dur-presets">
                {[0.5, 1, 2, 4].map((b) => (
                  <button
                    key={b}
                    type="button"
                    className={`btn btn-compact ${chordBeats(active, selChord.ti) === b ? 'btn-active' : ''}`}
                    onClick={() => setChordBeats(active.id, selChord.ti, b)}
                  >
                    {b === 0.5 ? '½' : b}
                  </button>
                ))}
              </div>
              {active.beats && (
                <button type="button" className="btn btn-compact" onClick={() => updateSection(active.id, { beats: undefined })}>
                  Revenir au rythme automatique
                </button>
              )}
            </div>
          )}

          <div className="md-parts" role="tablist" aria-label="Partie à régler">
            {(
              [
                ['chords', '1', 'Accords', 'La grille d’harmonie'],
                ['accomp', '2', 'Accompagnement', 'Comment les jouer, la basse'],
                ['melody', '3', 'Mélodie', 'La ligne qui chante'],
              ] as const
            ).map(([id, n, name, sub]) => (
              <button key={id} type="button" role="tab" aria-selected={part === id} className={`md-part ${part === id ? 'is-on' : ''}`} onClick={() => setPart(id)}>
                <span className="md-step-n">{n}</span>
                <span>
                  <b>{name}</b>
                  <small>{sub}</small>
                </span>
              </button>
            ))}
          </div>

          {part === 'chords' && (
            <div className="md-part-body">
              {selChord && selChord.sectionId === active.id && active.tokens[selChord.ti] !== undefined && (
                <div className="md-chord-edit">
                  <span>Accord sélectionné</span>
                  <b className="mono">{tokensToChords([active.tokens[selChord.ti]], key)[0] ?? active.tokens[selChord.ti]}</b>
                  <span>dure</span>
                  <div className="md-stepper">
                    <button type="button" className="btn btn-compact" aria-label="Raccourcir" onClick={() => setChordBeats(active.id, selChord.ti, Math.max(0.25, chordBeats(active, selChord.ti) - 0.5))}>
                      −
                    </button>
                    <span className="mono">{chordBeats(active, selChord.ti)} temps</span>
                    <button type="button" className="btn btn-compact" aria-label="Allonger" onClick={() => setChordBeats(active.id, selChord.ti, Math.min(32, chordBeats(active, selChord.ti) + 0.5))}>
                      +
                    </button>
                  </div>
                  <div className="md-dur-presets">
                    {[0.5, 1, 2, 4].map((b) => (
                      <button key={b} type="button" className={`btn btn-compact ${chordBeats(active, selChord.ti) === b ? 'btn-active' : ''}`} onClick={() => setChordBeats(active.id, selChord.ti, b)}>
                        {b === 0.5 ? '½' : b}
                      </button>
                    ))}
                  </div>
                  {active.beats && (
                    <button type="button" className="btn btn-compact" onClick={() => updateSection(active.id, { beats: undefined })}>
                      Revenir à une mesure par accord
                    </button>
                  )}
                </div>
              )}
              <div className="md-step-title">Quelle suite d’accords pour cette section ?</div>
              <ChordLibrary tokens={active.tokens} musicalKey={key} showNames={showNames} onPick={pickProgression} />
              <details className="md-advanced">
                <summary>Composer sa propre suite, accord par accord</summary>
                <ChainEditor
                  section={active}
                  musicalKey={key}
                  onTokens={(tokens) =>
                    updateSection(active.id, {
                      tokens,
                      beats: active.beats && active.beats.length === tokens.length ? active.beats : undefined,
                    })
                  }
                  onPreview={(chords) => (chords.length === 1 ? playOneChord(chords[0]) : playList(chords))}
                />
              </details>
            </div>
          )}

          {part === 'accomp' && (
            <div className="md-part-body">
              <AccompanimentPicker
                settings={accomp}
                sectionStyle={active.style}
                sectionName={SECTION_LABELS[active.kind]}
                scope={accScope}
                onScope={setAccScope}
                onStyle={(id, scope) => {
                  if (scope === 'song') {
                    setAccomp({ style: id })
                    // un style propre à une section l'emporte : on le retire pour que le choix du morceau s'entende partout
                    for (const sec of sections) if (sec.style) updateSection(sec.id, { style: undefined })
                    const [a, b] = sectionRange(active)
                    void playRange(sections.map((x) => ({ ...x, style: undefined })), a, b, { acc: { ...accomp, style: id } })
                  } else {
                    updateSection(active.id, { style: id })
                    const [a, b] = sectionRange(active)
                    void playRange(sections.map((x) => (x.id === active.id ? { ...x, style: id } : x)), a, b)
                  }
                }}
                onClearSectionStyle={() => updateSection(active.id, { style: undefined })}
                onSettings={(patch) => {
                  setAccomp(patch)
                  previewActive({ acc: { ...accomp, ...patch } })
                }}
                onListen={() => playSection(active)}
              />
              <div className="md-step-title">
                Rythme des accords <span className="md-muted">(utilisé par le style « Rythme choisi »)</span>
              </div>
              <RhythmPicker grooveId={grooveId} onPick={pickGroove} />
              <details className="md-advanced">
                <summary>Dessiner son propre rythme</summary>
                <StepGrid cells={rhythmCells} grooveId={grooveId} beatsPerBar={beatsPerBar} onToggleStep={toggleStep} />
              </details>
              <div className="md-part-send">
                <button type="button" className="btn btn-accent" onClick={() => applyToProject(['accomp'])}>
                  Envoyer l’accompagnement dans l’arrangement →
                </button>
                <span className="md-muted">Pistes « Piano » et « Basse ».</span>
              </div>
            </div>
          )}

          {part === 'melody' && (
            <div className="md-part-body">
              <MelodyPicker
                settings={melody}
                sectionName={SECTION_LABELS[active.kind]}
                sectionOn={!active.melodyOff}
                withAccomp={melWithAccomp}
                onSettings={(patch) => {
                  setMelody(patch)
                  previewActive({ mel: { ...melody, ...patch }, melodyOn: true, accompOn: melWithAccomp })
                }}
                onSectionOn={(on) => updateSection(active.id, { melodyOff: on ? undefined : true })}
                onWithAccomp={setMelWithAccomp}
                onListen={() => previewActive({ melodyOn: true, accompOn: melWithAccomp })}
                onSend={() => applyToProject(['melody'])}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
