import { useCallback, useEffect, useRef, useState } from 'react'
import { encodeWav } from '@/audio/export'
import { crop } from '@/sampler/dsp'
import { samplerPlayer } from '@/sampler/player'
import { bufferOfClip, decodeFile, demoLoop, listAudioClips, sendToArrangement, type ClipRef } from '@/sampler/send'
import { useDawStore } from '@/store/useDawStore'
import { slicesOf, useSamplerStore } from '@/store/useSamplerStore'
import { downloadBlob } from '@/util/download'
import { FxTab, PadsTab, SeqTab, SliceTab, TransformTab } from './tabs'
import { Waveform } from './Waveform'

const TABS = [
  ['slice', '1', 'Découper', 'Poser des repères'],
  ['pads', '2', 'Pads', 'Jouer les morceaux'],
  ['transform', '3', 'Transformer', 'Hauteur, vitesse, tempo'],
  ['fx', '4', 'Effets', 'Filtre, écho, lo-fi…'],
  ['seq', '5', 'Séquenceur', 'Refaire un rythme'],
] as const

const fmtDur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${(s % 60).toFixed(0)} s` : `${s.toFixed(2)} s`)

export function SamplerPanel() {
  const st = useSamplerStore()
  const setMainView = useDawStore((s) => s.setMainView)
  const bpm = useDawStore((s) => s.project.bpm)
  const fileRef = useRef<HTMLInputElement>(null)
  const [playing, setPlaying] = useState(false)
  const [status, setStatus] = useState('')
  const [clips, setClips] = useState<ClipRef[]>([])
  const [over, setOver] = useState(false)

  const { buffer, sel, loop } = st
  const dur = buffer?.duration ?? 0
  const slices = buffer ? slicesOf(st.markers, dur) : []

  const flash = useCallback((msg: string, ms = 3500) => {
    setStatus(msg)
    window.setTimeout(() => setStatus(''), ms)
  }, [])

  const regionRange = useCallback(() => {
    const s = useSamplerStore.getState()
    if (!s.buffer) return null
    return s.sel
      ? ([Math.min(s.sel.a, s.sel.b), Math.max(s.sel.a, s.sel.b)] as const)
      : ([0, s.buffer.duration] as const)
  }, [])

  const stop = useCallback(() => {
    samplerPlayer.stopAll()
    setPlaying(false)
  }, [])

  const play = useCallback(async () => {
    const s = useSamplerStore.getState()
    const r = regionRange()
    if (!s.buffer || !r) return
    const v = await samplerPlayer.playRegion(s.buffer, r[0], r[1], s.loop)
    setPlaying(true)
    if (!s.loop) window.setTimeout(() => samplerPlayer.regionVoice() === v && setPlaying(false), (r[1] - r[0]) * 1000 + 80)
  }, [regionRange])

  const toggle = useCallback(() => (playing ? stop() : void play()), [playing, stop, play])

  const loadBuffer = useCallback(
    (name: string, b: AudioBuffer) => {
      stop()
      st.load(name, b)
      flash(`« ${name} » chargé · ${fmtDur(b.duration)}`)
    },
    [st, stop, flash],
  )

  const loadFile = useCallback(
    async (file: File) => {
      if (!/\.(wav|mp3|ogg|flac|m4a|aac|webm)$/i.test(file.name) && !file.type.startsWith('audio/')) {
        flash('Ce fichier n’est pas un son')
        return
      }
      try {
        st.load(file.name.replace(/\.[^.]+$/, ''), await decodeFile(file))
        stop()
        flash(`« ${file.name} » chargé`)
      } catch {
        flash(`Impossible de lire « ${file.name} »`)
      }
    },
    [st, stop, flash],
  )

  // raccourcis : espace = écouter, Suppr = supprimer la sélection, ⌘/Ctrl+Z annule, M = repère
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
      const mod = e.metaKey || e.ctrlKey
      if (e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        toggle()
      } else if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) useSamplerStore.getState().redo()
        else useSamplerStore.getState().undo()
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && useSamplerStore.getState().sel) {
        e.preventDefault()
        e.stopPropagation()
        useSamplerStore.getState().cutSel()
      } else if (e.code === 'KeyM' && !mod && !e.repeat) {
        const v = samplerPlayer.regionVoice()
        if (v) {
          e.stopPropagation()
          const p = v.from + Math.max(0, samplerPlayer.now() - v.startedAt) * v.rate
          useSamplerStore.getState().addMarker(p)
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [toggle])

  useEffect(() => () => samplerPlayer.stopAll(), [])

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setOver(false)
    const f = e.dataTransfer.files?.[0]
    if (f) await loadFile(f)
  }

  const exportWav = () => {
    const r = regionRange()
    if (!buffer || !r) return
    const out = sel ? crop(buffer, r[0], r[1]) : buffer
    downloadBlob(encodeWav(out, 16), `${st.name || 'sample'}.wav`)
  }

  const sendSound = () => {
    const r = regionRange()
    if (!buffer || !r) return
    const out = sel ? crop(buffer, r[0], r[1]) : buffer
    if (sendToArrangement([{ name: st.name || 'Sample', buffer: out }])) flash('Envoyé dans l’arrangement (piste « Sampler »)')
  }

  const sendSlices = () => {
    if (!buffer || !slices.length) return
    const items = slices.map((s, i) => ({ name: `${st.name || 'Sample'} ${i + 1}`, buffer: crop(buffer, s.start, s.end) }))
    if (sendToArrangement(items)) flash(`${items.length} tranches envoyées, à la suite`)
  }

  return (
    <div
      className={`sp-root panel ${over ? 'is-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <header className="md-head">
        <div className="md-title">
          <h2>Sampler</h2>
          <p>Charge un son, découpe-le, transforme-le, joue-le au clavier, puis envoie le résultat dans l’arrangement.</p>
        </div>
        <div className="md-head-actions">
          {status && (
            <span className="md-muted" role="status">
              {status}
            </span>
          )}
          <button type="button" className="btn btn-compact" onClick={() => setMainView('arrange')}>
            ← Arrangement
          </button>
        </div>
      </header>

      <div className="sp-body">
        <div className="sp-loadbar">
          <input
            ref={fileRef}
            type="file"
            accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void loadFile(f)
              e.target.value = ''
            }}
          />
          <button type="button" className="btn btn-accent" onClick={() => fileRef.current?.click()}>
            Charger un fichier…
          </button>
          <select
            className="sp-select"
            value=""
            onFocus={() => setClips(listAudioClips())}
            onMouseDown={() => setClips(listAudioClips())}
            onChange={(e) => {
              const ref = clips.find((c) => c.clipId === e.target.value)
              const got = ref && bufferOfClip(ref)
              if (got) loadBuffer(got.name, got.buffer)
            }}
          >
            <option value="">Prendre un son de l’arrangement…</option>
            {clips.map((c) => (
              <option key={c.clipId} value={c.clipId}>
                {c.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => {
              const d = demoLoop()
              loadBuffer(d.name, d.buffer)
            }}
          >
            Essayer avec une boucle d’exemple
          </button>
          {buffer && (
            <span className="sp-info mono">
              {st.name} · {fmtDur(dur)} · {buffer.numberOfChannels === 1 ? 'mono' : 'stéréo'} · {Math.round(buffer.sampleRate / 100) / 10} kHz
              {st.detectedBpm ? ` · ≈ ${st.detectedBpm} BPM` : ''}
            </span>
          )}
        </div>

        {!buffer ? (
          <div className="sp-empty">
            <div className="sp-empty-title">Dépose un son ici</div>
            <p>
              Glisse un fichier audio (wav, mp3, ogg, flac…) sur cette page, ou prends un clip déjà présent dans ton arrangement.
              <br />
              Tu pourras ensuite le <b>découper</b>, le <b>jouer sur des pads</b>, changer sa <b>hauteur et sa vitesse</b>, lui
              ajouter des <b>effets</b> et le <b>re-séquencer</b>.
            </p>
          </div>
        ) : (
          <>
            <div className="sp-toolbar">
              <button type="button" className={`md-play sp-play ${playing ? 'is-on' : ''}`} onClick={toggle}>
                <span aria-hidden>{playing ? '■' : '▶'}</span>
                {playing ? 'Arrêter' : sel ? 'Écouter la sélection' : 'Écouter'}
              </button>
              <label className="md-toggle">
                <input type="checkbox" checked={loop} onChange={(e) => st.setLoop(e.target.checked)} />
                Boucler
              </label>
              <span className="sp-sep" />
              <div className="md-seg" aria-label="Zoom">
                <button
                  type="button"
                  title="Zoom avant"
                  onClick={() => {
                    const c = (st.view.start + st.view.end) / 2
                    const half = (st.view.end - st.view.start) / 4
                    st.setView({ start: Math.max(0, c - half), end: Math.min(dur, c + half) })
                  }}
                >
                  ＋
                </button>
                <button
                  type="button"
                  title="Zoom arrière"
                  onClick={() => {
                    const c = (st.view.start + st.view.end) / 2
                    const half = (st.view.end - st.view.start)
                    st.setView({ start: Math.max(0, c - half), end: Math.min(dur, c + half) })
                  }}
                >
                  －
                </button>
                <button type="button" title="Tout voir" onClick={st.zoomAll}>
                  Tout
                </button>
                <button
                  type="button"
                  title="Zoomer sur la sélection"
                  disabled={!sel}
                  onClick={() => sel && st.setView({ start: Math.min(sel.a, sel.b), end: Math.max(sel.a, sel.b) })}
                >
                  Sélection
                </button>
              </div>
              <span className="sp-sep" />
              <button type="button" className="btn btn-compact" disabled={!st.past.length} onClick={st.undo} title="Annuler (Ctrl+Z)">
                ↶ Annuler
              </button>
              <button type="button" className="btn btn-compact" disabled={!st.future.length} onClick={st.redo} title="Rétablir (Ctrl+Maj+Z)">
                ↷ Rétablir
              </button>
              {st.busy && <span className="md-muted">{st.busy}</span>}
              <span className="sp-sel mono">
                {sel ? `Sélection : ${fmtDur(Math.abs(sel.b - sel.a))}` : `${slices.length} tranche${slices.length > 1 ? 's' : ''}`}
              </span>
            </div>

            <Waveform />

            <div className="sp-edit">
              <span className="md-label sp-edit-label">{sel ? 'Sur la sélection' : 'Sur tout le son'}</span>
              <button type="button" className="btn btn-compact" disabled={!sel} onClick={st.cropSel} title="Ne garder que la sélection">
                Garder
              </button>
              <button type="button" className="btn btn-compact" disabled={!sel} onClick={st.cutSel} title="Supprimer la sélection (Suppr)">
                Supprimer
              </button>
              <button type="button" className="btn btn-compact" onClick={st.silenceSel}>
                Silence
              </button>
              <button type="button" className="btn btn-compact" onClick={st.reverseSel} title="Lire à l’envers">
                Inverser
              </button>
              <button type="button" className="btn btn-compact" onClick={() => st.fadeSel('in')}>
                Fondu ↗
              </button>
              <button type="button" className="btn btn-compact" onClick={() => st.fadeSel('out')}>
                Fondu ↘
              </button>
              <button type="button" className="btn btn-compact" onClick={st.normalizeSel} title="Monter le volume au maximum sans saturer">
                Normaliser
              </button>
              <span className="md-muted sp-hint">Glisser = sélectionner · double-clic = repère · molette = zoom · Maj+molette = défiler</span>
            </div>

            <div className="md-parts sp-tabs" role="tablist">
              {TABS.map(([id, n, name, sub]) => (
                <button key={id} type="button" role="tab" aria-selected={st.tab === id} className={`md-part ${st.tab === id ? 'is-on' : ''}`} onClick={() => st.setTab(id)}>
                  <span className="md-step-n">{n}</span>
                  <span>
                    <b>{name}</b>
                    <small>{sub}</small>
                  </span>
                </button>
              ))}
            </div>

            <section className="md-card sp-tabbody">
              {st.tab === 'slice' && <SliceTab projectBpm={bpm} />}
              {st.tab === 'pads' && <PadsTab />}
              {st.tab === 'transform' && <TransformTab projectBpm={bpm} flash={flash} />}
              {st.tab === 'fx' && <FxTab flash={flash} />}
              {st.tab === 'seq' && <SeqTab projectBpm={bpm} flash={flash} />}
            </section>

            <section className="md-card sp-send">
              <div className="md-label">Envoyer le résultat</div>
              <div className="sp-send-row">
                <button type="button" className="btn btn-accent" onClick={sendSound}>
                  {sel ? 'La sélection' : 'Le son'} → arrangement
                </button>
                <button type="button" className="btn" disabled={slices.length < 2} onClick={sendSlices}>
                  Les {slices.length} tranches, à la suite → arrangement
                </button>
                <button type="button" className="btn" onClick={exportWav}>
                  Exporter en WAV
                </button>
                <span className="md-muted">Le son arrive sur une piste audio « Sampler », prêt à être placé, bouclé ou découpé.</span>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  )
}
