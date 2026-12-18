import { useEffect, useMemo, useRef, useState } from 'react'
import { crop, detectOnsets, makeBuffer, renderFx, timeStretch, pitchShiftChannels, type FxSpec } from '@/sampler/dsp'
import { bounceSequence, DEFAULT_PAD, samplerPlayer } from '@/sampler/player'
import { sendToArrangement } from '@/sampler/send'
import { slicesOf, useSamplerStore, type Slice } from '@/store/useSamplerStore'

type Flash = (msg: string) => void

const range = () => {
  const s = useSamplerStore.getState()
  if (!s.buffer) return null
  return s.sel
    ? { buffer: s.buffer, s: Math.min(s.sel.a, s.sel.b), e: Math.max(s.sel.a, s.sel.b) }
    : { buffer: s.buffer, s: 0, e: s.buffer.duration }
}

/** Fait entendre une version retravaillée de la zone, sans toucher au son. */
async function previewPart(make: (part: Float32Array[], sr: number) => Promise<Float32Array[]> | Float32Array[]) {
  const r = range()
  if (!r) return
  const e = Math.min(r.e, r.s + 20)
  const src = crop(r.buffer, r.s, e)
  const chs = Array.from({ length: src.numberOfChannels }, (_, c) => src.getChannelData(c).slice())
  const out = await make(chs, src.sampleRate)
  const b = makeBuffer(out, src.sampleRate)
  await samplerPlayer.playRegion(b, 0, b.duration, false)
}

const Slider = ({
  label,
  value,
  min,
  max,
  step,
  onChange,
  fmt,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  fmt?: (v: number) => string
}) => (
  <label className="sp-slider">
    <span>{label}</span>
    <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    <b className="mono">{fmt ? fmt(value) : value}</b>
  </label>
)

/* ── 1 · Découper ─────────────────────────────────────────────────────── */

export function SliceTab({ projectBpm }: { projectBpm: number }) {
  const st = useSamplerStore()
  const [sens, setSens] = useState(0.5)
  const [bpm, setBpm] = useState(st.detectedBpm ?? projectBpm)
  const [div, setDiv] = useState(4)
  const [n, setN] = useState(8)
  const [bpmTouched, setBpmTouched] = useState(false)
  useEffect(() => {
    if (!bpmTouched && st.detectedBpm) setBpm(st.detectedBpm)
  }, [st.detectedBpm, bpmTouched])
  const count = st.buffer ? slicesOf(st.markers, st.buffer.duration).length : 0

  const detect = (v: number) => {
    setSens(v)
    st.autoSlice(v)
  }

  return (
    <div className="sp-cols">
      <div className="sp-block">
        <div className="md-step-title">Sur les attaques</div>
        <p className="md-muted">Repère chaque coup (kick, caisse claire, note…) tout seul. Plus la sensibilité est haute, plus il y a de repères.</p>
        <Slider label="Sensibilité" value={sens} min={0} max={1} step={0.05} onChange={detect} fmt={(v) => `${Math.round(v * 100)} %`} />
        <button type="button" className="btn btn-accent" onClick={() => detect(sens)}>
          Détecter les attaques
        </button>
      </div>

      <div className="sp-block">
        <div className="md-step-title">Sur le tempo</div>
        <p className="md-muted">Coupe à intervalles réguliers, calés sur le tempo du son{st.detectedBpm ? ` (≈ ${st.detectedBpm} BPM détecté)` : ''}.</p>
        <label className="sp-inline">
          Tempo du son
          <input
            type="number"
            className="mono"
            min={30}
            max={300}
            step={0.5}
            value={bpm}
            onChange={(e) => {
              setBpm(Number(e.target.value) || 100)
              setBpmTouched(true)
            }}
          />
          <button type="button" className="btn btn-compact" onClick={() => (setBpm(projectBpm), setBpmTouched(true))}>
            = projet ({projectBpm})
          </button>
        </label>
        <div className="md-seg">
          {[
            [1, 'Temps'],
            [2, '½ temps'],
            [4, '¼ de temps'],
          ].map(([d, l]) => (
            <button key={d} type="button" className={div === d ? 'is-on' : ''} onClick={() => setDiv(Number(d))}>
              {l}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-accent"
          onClick={() => {
            const b = st.buffer
            if (!b) return
            // le premier coup du son donne le point de départ de la grille
            const first = detectOnsets(b, 0.6)[0] ?? 0
            const step = 60 / bpm / div
            st.gridSlice(step, first > step * 0.5 ? first % step : first)
          }}
        >
          Découper sur la grille
        </button>
      </div>

      <div className="sp-block">
        <div className="md-step-title">En parts égales</div>
        <p className="md-muted">Idéal pour une boucle : 4, 8, 16 morceaux.</p>
        <div className="md-chips">
          {[4, 8, 16, 32].map((k) => (
            <button key={k} type="button" className="md-chip" onClick={() => (setN(k), st.equalSlices(k))}>
              {k}
            </button>
          ))}
        </div>
        <label className="sp-inline">
          ou
          <input type="number" className="mono" min={2} max={128} value={n} onChange={(e) => setN(Math.max(2, Number(e.target.value) || 2))} />
          <button type="button" className="btn btn-compact" onClick={() => st.equalSlices(n)}>
            Couper
          </button>
        </label>
      </div>

      <div className="sp-block">
        <div className="md-step-title">
          Repères <span className="md-muted">({count} tranche{count > 1 ? 's' : ''})</span>
        </div>
        <p className="md-muted">
          Double-clique sur l’onde pour poser un repère à la main. Glisse un repère pour le déplacer, double-clique dessus pour… en
          poser un autre juste à côté ; le bouton ci-dessous les efface.
        </p>
        <div className="sp-row-btns">
          <button type="button" className="btn" onClick={st.clearMarkers}>
            Effacer tous les repères
          </button>
          <button type="button" className="btn" onClick={() => st.setTab('pads')} disabled={count < 2}>
            Jouer les tranches sur les pads →
          </button>
        </div>
      </div>
    </div>
  )
}

/* ── 2 · Pads ─────────────────────────────────────────────────────────── */

const PAD_KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyZ', 'KeyX', 'KeyC', 'KeyV']
const PAD_LABELS_FALLBACK = ['1', '2', '3', '4', 'Q', 'W', 'E', 'R', 'A', 'S', 'D', 'F', 'Z', 'X', 'C', 'V']

function useKeyLabels() {
  const [labels, setLabels] = useState(PAD_LABELS_FALLBACK)
  useEffect(() => {
    const kb = (navigator as unknown as { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard
    kb?.getLayoutMap?.().then((m) => setLabels(PAD_KEYS.map((c, i) => (m.get(c) ?? PAD_LABELS_FALLBACK[i]).toUpperCase()))).catch(() => {})
  }, [])
  return labels
}

function PadThumb({ slice }: { slice: Slice }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const buffer = useSamplerStore((s) => s.buffer)
  const rev = useSamplerStore((s) => s.rev)
  useEffect(() => {
    const cv = ref.current
    if (!cv || !buffer) return
    const W = 96
    const H = 36
    cv.width = W
    cv.height = H
    const g = cv.getContext('2d')!
    g.clearRect(0, 0, W, H)
    const a = Math.floor(slice.start * buffer.sampleRate)
    const z = Math.min(buffer.length, Math.floor(slice.end * buffer.sampleRate))
    const per = Math.max(1, (z - a) / W)
    const ch = buffer.getChannelData(0)
    g.fillStyle = 'rgba(230,226,217,0.8)'
    for (let x = 0; x < W; x++) {
      let lo = 0
      let hi = 0
      const s0 = Math.floor(a + x * per)
      const stride = Math.max(1, Math.floor(per / 64))
      for (let i = s0; i < Math.min(z, s0 + per); i += stride) {
        lo = Math.min(lo, ch[i])
        hi = Math.max(hi, ch[i])
      }
      g.fillRect(x, H / 2 - hi * (H / 2 - 2), 1, Math.max(1, (hi - lo) * (H / 2 - 2)))
    }
  }, [slice.start, slice.end, buffer, rev])
  return <canvas ref={ref} className="sp-thumb" />
}

export function PadsTab() {
  const st = useSamplerStore()
  const labels = useKeyLabels()
  const [bank, setBank] = useState(0)
  const slices = useMemo(() => (st.buffer ? slicesOf(st.markers, st.buffer.duration) : []), [st.buffer, st.markers])
  const banks = Math.max(1, Math.ceil(slices.length / 16))
  const cur = Math.min(bank, banks - 1)
  const visible = slices.slice(cur * 16, cur * 16 + 16)
  const active = slices.find((s) => s.id === st.activeSlice) ?? null
  const down = useRef(new Set<string>())

  const hit = (sl: Slice) => {
    const s = useSamplerStore.getState()
    if (!s.buffer) return
    s.setActiveSlice(sl.id)
    void samplerPlayer.trigger(sl.id, s.buffer, sl.start, sl.end, s.pads[sl.id] ?? DEFAULT_PAD)
  }
  const release = (sl: Slice) => samplerPlayer.release(sl.id)

  const hitRef = useRef(hit)
  hitRef.current = hit
  const visRef = useRef(visible)
  visRef.current = visible

  useEffect(() => {
    const idx = (c: string) => PAD_KEYS.indexOf(c)
    const kd = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const i = idx(e.code)
      if (i < 0) return
      e.stopPropagation()
      e.preventDefault()
      if (e.repeat) return
      const sl = visRef.current[i]
      if (sl) {
        down.current.add(e.code)
        hitRef.current(sl)
      }
    }
    const ku = (e: KeyboardEvent) => {
      const i = idx(e.code)
      if (i < 0 || !down.current.delete(e.code)) return
      const sl = visRef.current[i]
      if (sl) samplerPlayer.release(sl.id)
    }
    window.addEventListener('keydown', kd, true)
    window.addEventListener('keyup', ku, true)
    return () => {
      window.removeEventListener('keydown', kd, true)
      window.removeEventListener('keyup', ku, true)
    }
  }, [])

  if (slices.length < 2) {
    return (
      <div className="sp-hintbox">
        <p>
          Il faut d’abord <b>découper</b> le son : chaque morceau devient un pad.
        </p>
        <button type="button" className="btn btn-accent" onClick={() => st.setTab('slice')}>
          ← Aller découper
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            st.autoSlice(0.5)
            st.setTab('pads')
          }}
        >
          Découper automatiquement
        </button>
      </div>
    )
  }

  const p = active ? (st.pads[active.id] ?? DEFAULT_PAD) : null

  return (
    <div className="sp-pads-wrap">
      <div>
        {banks > 1 && (
          <div className="md-chips sp-banks">
            {Array.from({ length: banks }, (_, b) => (
              <button key={b} type="button" className={`md-chip ${cur === b ? 'is-on' : ''}`} onClick={() => setBank(b)}>
                Banque {b + 1}
              </button>
            ))}
          </div>
        )}
        <div className="sp-pads">
          {Array.from({ length: 16 }, (_, i) => {
            const sl = visible[i]
            if (!sl) return <div key={i} className="sp-pad is-empty" />
            const params = st.pads[sl.id] ?? DEFAULT_PAD
            return (
              <button
                key={sl.id}
                type="button"
                className={`sp-pad ${st.activeSlice === sl.id ? 'is-on' : ''}`}
                onPointerDown={(e) => {
                  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
                  hit(sl)
                }}
                onPointerUp={() => release(sl)}
                onPointerCancel={() => release(sl)}
              >
                <span className="sp-pad-n">{cur * 16 + i + 1}</span>
                <span className="sp-pad-key mono">{labels[i]}</span>
                <PadThumb slice={sl} />
                <span className="sp-pad-tags mono">
                  {params.reverse ? '◀' : ''}
                  {params.loop ? '⟲' : ''}
                  {params.pitch ? (params.pitch > 0 ? `+${params.pitch}` : params.pitch) : ''}
                </span>
              </button>
            )
          })}
        </div>
        <p className="md-muted sp-hint">Clique ou utilise les touches du clavier (1-4, A-Z…). Un pad en « boucle » joue tant que tu appuies.</p>
      </div>

      <div className="sp-padedit">
        {active && p ? (
          <>
            <div className="md-step-title">
              Pad {slices.findIndex((s) => s.id === active.id) + 1}
              <span className="md-muted"> · {((active.end - active.start) * 1000).toFixed(0)} ms</span>
            </div>
            <Slider label="Hauteur" value={p.pitch} min={-24} max={24} step={1} onChange={(v) => st.setPad(active.id, { pitch: v })} fmt={(v) => `${v > 0 ? '+' : ''}${v} demi-tons`} />
            <Slider label="Volume" value={p.gain} min={0} max={1.5} step={0.05} onChange={(v) => st.setPad(active.id, { gain: v })} fmt={(v) => `${Math.round(v * 100)} %`} />
            <div className="sp-row-btns">
              <label className="md-toggle">
                <input type="checkbox" checked={p.reverse} onChange={(e) => st.setPad(active.id, { reverse: e.target.checked })} />À l’envers
              </label>
              <label className="md-toggle">
                <input type="checkbox" checked={p.loop} onChange={(e) => st.setPad(active.id, { loop: e.target.checked })} />
                En boucle (tant qu’on appuie)
              </label>
            </div>
            <div className="sp-row-btns">
              <button type="button" className="btn btn-compact" onClick={() => st.setSel({ a: active.start, b: active.end })}>
                Sélectionner cette tranche
              </button>
              <button type="button" className="btn btn-compact" onClick={() => st.setPad(active.id, { ...DEFAULT_PAD })}>
                Réinitialiser
              </button>
            </div>
          </>
        ) : (
          <p className="md-muted">Clique sur un pad pour régler sa hauteur, son volume, son sens et sa boucle.</p>
        )}
      </div>
    </div>
  )
}

/* ── 3 · Transformer ──────────────────────────────────────────────────── */

export function TransformTab({ projectBpm, flash }: { projectBpm: number; flash: Flash }) {
  const st = useSamplerStore()
  const [semis, setSemis] = useState(0)
  const [pct, setPct] = useState(100)
  const [src, setSrc] = useState(st.detectedBpm ?? projectBpm)
  const [touched, setTouched] = useState(false)
  const [vinyl, setVinyl] = useState(0)
  useEffect(() => {
    if (!touched && st.detectedBpm) setSrc(st.detectedBpm)
  }, [st.detectedBpm, touched])
  const where = st.sel ? 'la sélection' : 'tout le son'
  const ratio = src / projectBpm

  const run = (fn: () => void, msg: string) => {
    st.setSel(st.sel)
    fn()
    flash(msg)
  }

  return (
    <div className="sp-cols">
      <div className="sp-block">
        <div className="md-step-title">Changer la hauteur</div>
        <p className="md-muted">Plus aigu ou plus grave, sans changer la durée ni le rythme.</p>
        <Slider label="Hauteur" value={semis} min={-12} max={12} step={1} onChange={setSemis} fmt={(v) => `${v > 0 ? '+' : ''}${v} demi-tons`} />
        <div className="sp-row-btns">
          <button type="button" className="btn" onClick={() => previewPart((c, sr) => pitchShiftChannels(c, semis, sr))}>
            ▶ Écouter
          </button>
          <button type="button" className="btn btn-accent" disabled={semis === 0} onClick={() => run(() => { st.pitchSel(semis); setSemis(0) }, `Hauteur modifiée sur ${where}`)}>
            Appliquer à {where}
          </button>
        </div>
      </div>

      <div className="sp-block">
        <div className="md-step-title">Caler sur le tempo du projet</div>
        <p className="md-muted">
          Ralentit ou accélère le son pour qu’il suive le tempo du projet ({projectBpm} BPM), sans changer sa hauteur.
        </p>
        <label className="sp-inline">
          Tempo du son
          <input
            type="number"
            className="mono"
            min={30}
            max={300}
            step={0.5}
            value={src}
            onChange={(e) => {
              setSrc(Number(e.target.value) || 100)
              setTouched(true)
            }}
          />
          <span className="md-muted mono">
            ×{(1 / ratio).toFixed(3)} {st.detectedBpm ? `· détecté ≈ ${st.detectedBpm}` : ''}
          </span>
        </label>
        <div className="sp-row-btns">
          <button type="button" className="btn" onClick={() => previewPart((c, sr) => timeStretch(c, ratio, sr))}>
            ▶ Écouter
          </button>
          <button type="button" className="btn btn-accent" disabled={Math.abs(ratio - 1) < 0.002} onClick={() => run(() => st.stretchSel(ratio), `Calé sur ${projectBpm} BPM`)}>
            Caler sur {projectBpm} BPM
          </button>
        </div>
      </div>

      <div className="sp-block">
        <div className="md-step-title">Ralentir / accélérer</div>
        <p className="md-muted">Même hauteur, autre vitesse.</p>
        <Slider label="Vitesse" value={pct} min={50} max={200} step={1} onChange={setPct} fmt={(v) => `${v} %`} />
        <div className="sp-row-btns">
          <button type="button" className="btn" onClick={() => previewPart((c, sr) => timeStretch(c, 100 / pct, sr))}>
            ▶ Écouter
          </button>
          <button type="button" className="btn btn-accent" disabled={pct === 100} onClick={() => run(() => { st.stretchSel(100 / pct); setPct(100) }, 'Vitesse modifiée')}>
            Appliquer à {where}
          </button>
        </div>
      </div>

      <div className="sp-block">
        <div className="md-step-title">Effet vinyle</div>
        <p className="md-muted">La hauteur et la vitesse changent ensemble, comme un disque qu’on accélère ou ralentit.</p>
        <Slider label="Vitesse du disque" value={vinyl} min={-12} max={12} step={1} onChange={setVinyl} fmt={(v) => `${v > 0 ? '+' : ''}${v} demi-tons`} />
        <button type="button" className="btn btn-accent" disabled={vinyl === 0} onClick={() => run(() => { st.varispeedSel(Math.pow(2, vinyl / 12)); setVinyl(0) }, 'Effet vinyle appliqué')}>
          Appliquer à {where}
        </button>
      </div>
    </div>
  )
}

/* ── 4 · Effets ───────────────────────────────────────────────────────── */

type ParamDef = { key: string; label: string; min: number; max: number; step: number; def: number; fmt?: (v: number) => string }
type FxDef = {
  id: string
  name: string
  hint: string
  params: ParamDef[]
  choices?: { key: string; label: string; options: [string, string][]; def: string }
  make: (v: Record<string, number>, c: string) => FxSpec
}
const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`)
const pc = (v: number) => `${Math.round(v * 100)} %`

const FX: FxDef[] = [
  {
    id: 'filter',
    name: 'Filtre',
    hint: 'Étouffe les aigus ou enlève les graves. Départ ≠ arrivée = balayage.',
    choices: { key: 'mode', label: 'Type', options: [['lowpass', 'Passe-bas'], ['highpass', 'Passe-haut'], ['bandpass', 'Bande']], def: 'lowpass' },
    params: [
      { key: 'freq', label: 'Départ', min: 80, max: 12000, step: 10, def: 1200, fmt: hz },
      { key: 'freqEnd', label: 'Arrivée', min: 80, max: 12000, step: 10, def: 1200, fmt: hz },
      { key: 'q', label: 'Résonance', min: 0.3, max: 14, step: 0.1, def: 1.5 },
    ],
    make: (v, c) => ({ type: 'filter', mode: c as 'lowpass', freq: v.freq, freqEnd: v.freqEnd, q: v.q }),
  },
  {
    id: 'lofi',
    name: 'Lo-fi',
    hint: 'Son sale, vieux sampler 8 bits.',
    params: [
      { key: 'bits', label: 'Résolution', min: 3, max: 12, step: 1, def: 7, fmt: (v) => `${v} bits` },
      { key: 'rate', label: 'Fréquence', min: 0.05, max: 1, step: 0.05, def: 0.45, fmt: pc },
    ],
    make: (v) => ({ type: 'lofi', bits: v.bits, rate: v.rate }),
  },
  {
    id: 'drive',
    name: 'Saturation',
    hint: 'Épaissit et fait mordre le son.',
    params: [{ key: 'amount', label: 'Quantité', min: 0.05, max: 1, step: 0.05, def: 0.5, fmt: pc }],
    make: (v) => ({ type: 'drive', amount: v.amount }),
  },
  {
    id: 'echo',
    name: 'Écho',
    hint: 'Répétitions qui s’éteignent (la queue dépasse la fin du son).',
    params: [
      { key: 'time', label: 'Délai', min: 0.05, max: 1.5, step: 0.01, def: 0.3, fmt: (v) => `${Math.round(v * 1000)} ms` },
      { key: 'feedback', label: 'Répétitions', min: 0, max: 0.9, step: 0.05, def: 0.45, fmt: pc },
      { key: 'mix', label: 'Mélange', min: 0.05, max: 1, step: 0.05, def: 0.5, fmt: pc },
    ],
    make: (v) => ({ type: 'echo', time: v.time, feedback: v.feedback, mix: v.mix }),
  },
  {
    id: 'reverb',
    name: 'Réverbération',
    hint: 'Place le son dans une pièce, une salle, une cathédrale.',
    params: [
      { key: 'size', label: 'Taille', min: 0.05, max: 1, step: 0.05, def: 0.5, fmt: pc },
      { key: 'mix', label: 'Mélange', min: 0.05, max: 1, step: 0.05, def: 0.35, fmt: pc },
    ],
    make: (v) => ({ type: 'reverb', size: v.size, mix: v.mix }),
  },
  {
    id: 'gate',
    name: 'Hachoir',
    hint: 'Coupe le son en rythme : effet trance-gate / tremolo.',
    choices: { key: 'shape', label: 'Forme', options: [['square', 'Net'], ['smooth', 'Doux']], def: 'square' },
    params: [
      { key: 'rate', label: 'Vitesse', min: 1, max: 32, step: 0.5, def: 8, fmt: (v) => `${v} Hz` },
      { key: 'depth', label: 'Profondeur', min: 0.1, max: 1, step: 0.05, def: 1, fmt: pc },
    ],
    make: (v, c) => ({ type: 'gate', rate: v.rate, depth: v.depth, shape: c as 'square' }),
  },
  {
    id: 'tapestop',
    name: 'Arrêt de bande',
    hint: 'Le son ralentit et s’éteint à la fin, comme une bande qu’on arrête.',
    params: [{ key: 'length', label: 'Durée', min: 0.1, max: 4, step: 0.1, def: 1, fmt: (v) => `${v.toFixed(1)} s` }],
    make: (v) => ({ type: 'tapestop', length: v.length }),
  },
  {
    id: 'bounce',
    name: 'Rebond',
    hint: 'Le son se répète de plus en plus vite, comme une balle qui rebondit.',
    params: [{ key: 'speed', label: 'Accélération', min: 0.2, max: 1, step: 0.05, def: 0.6, fmt: pc }],
    make: (v) => ({ type: 'bounce', speed: v.speed }),
  },
]

function FxCard({ def, flash }: { def: FxDef; flash: Flash }) {
  const st = useSamplerStore()
  const [vals, setVals] = useState<Record<string, number>>(() => Object.fromEntries(def.params.map((p) => [p.key, p.def])))
  const [choice, setChoice] = useState(def.choices?.def ?? '')
  const spec = def.make(vals, choice)
  return (
    <div className="sp-fx">
      <div className="sp-fx-head">
        <b>{def.name}</b>
        <span className="md-muted">{def.hint}</span>
      </div>
      {def.choices && (
        <div className="md-seg">
          {def.choices.options.map(([id, label]) => (
            <button key={id} type="button" className={choice === id ? 'is-on' : ''} onClick={() => setChoice(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {def.params.map((p) => (
        <Slider key={p.key} label={p.label} value={vals[p.key]} min={p.min} max={p.max} step={p.step} onChange={(v) => setVals({ ...vals, [p.key]: v })} fmt={p.fmt} />
      ))}
      <div className="sp-row-btns">
        <button type="button" className="btn btn-compact" onClick={() => previewPart((c, sr) => renderFx(c, sr, spec))}>
          ▶ Écouter
        </button>
        <button
          type="button"
          className="btn btn-compact btn-accent"
          disabled={!!st.busy}
          onClick={() => void st.applyFx(spec).then(() => flash(`${def.name} appliqué`))}
        >
          Appliquer à {st.sel ? 'la sélection' : 'tout'}
        </button>
      </div>
    </div>
  )
}

export function FxTab({ flash }: { flash: Flash }) {
  return (
    <div>
      <p className="md-muted sp-fxintro">
        Sélectionne une zone sur l’onde (ou rien pour tout le son), règle l’effet, écoute-le, puis applique-le. Chaque application peut être annulée.
      </p>
      <div className="sp-fxgrid">
        {FX.map((d) => (
          <FxCard key={d.id} def={d} flash={flash} />
        ))}
      </div>
    </div>
  )
}

/* ── 5 · Séquenceur ───────────────────────────────────────────────────── */

export function SeqTab({ projectBpm, flash }: { projectBpm: number; flash: Flash }) {
  const st = useSamplerStore()
  const [step, setStep] = useState(-1)
  const [playing, setPlaying] = useState(false)
  const [bars, setBars] = useState(2)
  const slices = useMemo(() => (st.buffer ? slicesOf(st.markers, st.buffer.duration).slice(0, 32) : []), [st.buffer, st.markers])
  const stateRef = useRef({ st, slices, projectBpm })
  stateRef.current = { st, slices, projectBpm }

  useEffect(() => {
    samplerPlayer.stepCallback = (s) => setStep(s)
    return () => {
      samplerPlayer.stepCallback = null
      samplerPlayer.stopSequence()
    }
  }, [])

  const seqState = () => {
    const { st: s, slices: sl, projectBpm: b } = stateRef.current
    return { buffer: s.buffer!, slices: sl, pads: s.pads, steps: s.steps, length: s.seqLength, swing: s.swing, bpm: b }
  }

  const toggle = async () => {
    if (playing) {
      samplerPlayer.stopSequence()
      setPlaying(false)
    } else {
      samplerPlayer.stopAll()
      await samplerPlayer.startSequence(seqState)
      setPlaying(true)
    }
  }

  if (slices.length < 2) {
    return (
      <div className="sp-hintbox">
        <p>
          Découpe d’abord le son : chaque tranche devient une ligne du séquenceur, que tu peux placer sur 16 pas pour recréer un rythme.
        </p>
        <button type="button" className="btn btn-accent" onClick={() => st.setTab('slice')}>
          ← Aller découper
        </button>
      </div>
    )
  }

  const L = st.seqLength
  const fill = (fn: (row: number, col: number) => boolean) => st.setSteps(st.steps.map((r, ri) => r.map((_, ci) => (ri < slices.length && ci < L ? fn(ri, ci) : false))))

  return (
    <div>
      <div className="sp-seqbar">
        <button type="button" className={`md-play sp-play ${playing ? 'is-on' : ''}`} onClick={toggle}>
          <span aria-hidden>{playing ? '■' : '▶'}</span>
          {playing ? 'Arrêter' : 'Jouer la séquence'}
        </button>
        <span className="md-muted mono">{projectBpm} BPM (tempo du projet)</span>
        <div className="md-seg">
          {([16, 32] as const).map((n) => (
            <button key={n} type="button" className={L === n ? 'is-on' : ''} onClick={() => st.setSeqLength(n)}>
              {n} pas
            </button>
          ))}
        </div>
        <Slider label="Swing" value={st.swing} min={0} max={0.6} step={0.05} onChange={st.setSwing} fmt={pc} />
      </div>
      <div className="sp-row-btns">
        <button
          type="button"
          className="btn btn-compact"
          title="Joue les tranches dans l’ordre d’origine : retrouve la boucle de départ"
          onClick={() => fill((r, c) => c === Math.round((r * L) / slices.length) % L)}
        >
          Ordre d’origine
        </button>
        <button type="button" className="btn btn-compact" onClick={() => fill((r, c) => (r + c) % 4 === 0 && Math.random() < 0.9)}>
          Un peu de hasard
        </button>
        <button type="button" className="btn btn-compact" onClick={() => fill(() => Math.random() < 0.16)}>
          Très aléatoire
        </button>
        <button type="button" className="btn btn-compact" onClick={() => fill(() => false)}>
          Tout effacer
        </button>
      </div>

      <div className="sp-seq" style={{ ['--cols' as string]: L }}>
        {slices.map((sl, r) => (
          <div key={sl.id} className="sp-seq-row">
            <button
              type="button"
              className={`sp-seq-name mono ${st.activeSlice === sl.id ? 'is-on' : ''}`}
              onClick={() => {
                st.setActiveSlice(sl.id)
                void samplerPlayer.trigger(sl.id, st.buffer!, sl.start, sl.end, { ...(st.pads[sl.id] ?? DEFAULT_PAD), loop: false })
              }}
              title="Écouter cette tranche"
            >
              {r + 1}
            </button>
            <div className="sp-seq-cells">
              {Array.from({ length: L }, (_, c) => (
                <button
                  key={c}
                  type="button"
                  className={`sp-cell ${st.steps[r]?.[c] ? 'is-on' : ''} ${c % 4 === 0 ? 'is-beat' : ''} ${step === c ? 'is-now' : ''}`}
                  onClick={() => st.toggleStep(r, c)}
                  aria-label={`Tranche ${r + 1}, pas ${c + 1}`}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="sp-row-btns sp-seq-send">
        <label className="sp-inline">
          Longueur
          <input type="number" className="mono" min={1} max={16} value={bars} onChange={(e) => setBars(Math.max(1, Math.min(16, Number(e.target.value) || 1)))} />
          mesure{bars > 1 ? 's' : ''}
        </label>
        <button
          type="button"
          className="btn btn-accent"
          onClick={async () => {
            if (!st.buffer) return
            flash('Calcul de la séquence…')
            const out = await bounceSequence(seqState(), bars)
            if (sendToArrangement([{ name: `${st.name || 'Sample'} · séquence`, buffer: out }])) flash(`Séquence de ${bars} mesure${bars > 1 ? 's' : ''} envoyée dans l’arrangement`)
          }}
        >
          Séquence → arrangement
        </button>
      </div>
    </div>
  )
}
