import { useState } from 'react'
import { useDawStore } from '@/store/useDawStore'
import { mixOf, type Track, type TrackFeel } from '@/types/project'
import { FEEL_PRESETS, MASTER_PRESETS, ROLES, applyRolePreset, setFeel } from '@/project/mixTools'
import { roleOf, type RoleKind } from '@/audio/analyze'

const ROLE_LABELS: Record<RoleKind, string> = {
  drums: 'Batterie',
  bass: 'Basse',
  chords: 'Accords',
  pad: 'Nappe',
  lead: 'Lead',
  melody: 'Mélodie',
  vocal: 'Voix',
  fx: 'Effets',
  texture: 'Texture',
  other: 'Autre',
}
const FEEL_LABELS: Record<string, string> = {
  tight: 'Précis',
  human: 'Humain',
  loose: 'Relâché',
  swing: 'Swing',
  lazy: 'Nonchalant',
  shuffle: 'Shuffle',
}
const MASTER_LABELS: Record<string, string> = {
  clean: 'Propre',
  warm: 'Chaud',
  loud: 'Fort',
  lofi: 'Lo-fi',
  wide: 'Large',
  soft: 'Doux',
  off: 'Désactivé',
}

function Row({ label, value, min, max, step, onChange, unit = '' }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; unit?: string }) {
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="shrink-0">{label}</span>
      <input className="flex-1 min-w-0" type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="mono text-xs w-12 text-right text-[var(--muted)]">
        {Number.isInteger(step) || step >= 1 ? value : value.toFixed(2)}
        {unit}
      </span>
    </label>
  )
}

const H = ({ children }: { children: string }) => <div className="text-[11px] uppercase tracking-wider text-[var(--muted)]">{children}</div>

/** Table de mixage commune : master, départs, et bouton d'analyse (« les oreilles »). */
export function MasterSection() {
  const project = useDawStore((s) => s.project)
  const setMix = useDawStore((s) => s.setMix)
  const mix = mixOf(project)
  const m = mix.master
  const [report, setReport] = useState('')
  const [busy, setBusy] = useState(false)

  const listen = async () => {
    setBusy(true)
    setReport('Rendu et mesure en cours…')
    try {
      const { runScript } = await import('@/ai/interpreter')
      const res = await runScript('listen')
      setReport(res.log.map((l) => l.text).join('\n'))
    } catch (e) {
      setReport(String(e))
    }
    setBusy(false)
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <H>Master</H>
        <select
          className="text-xs"
          value=""
          onChange={(e) => {
            if (e.target.value) setMix({ master: { ...MASTER_PRESETS[e.target.value], enabled: e.target.value !== 'off' } })
          }}
        >
          <option value="">Préréglage…</option>
          {Object.keys(MASTER_PRESETS).map((k) => (
            <option key={k} value={k}>
              {MASTER_LABELS[k] ?? k}
            </option>
          ))}
        </select>
      </div>
      <label className="flex items-center justify-between gap-2">
        Chaîne master active
        <input type="checkbox" checked={m.enabled} onChange={(e) => setMix({ master: { enabled: e.target.checked } })} />
      </label>
      {m.enabled && (
        <>
          <Row label="Graves" value={m.low} min={-12} max={12} step={0.5} unit=" dB" onChange={(v) => setMix({ master: { low: v } })} />
          <Row label="Médiums" value={m.mid} min={-12} max={12} step={0.5} unit=" dB" onChange={(v) => setMix({ master: { mid: v } })} />
          <Row label="Aigus" value={m.high} min={-12} max={12} step={0.5} unit=" dB" onChange={(v) => setMix({ master: { high: v } })} />
          <label className="flex items-center justify-between gap-2">
            Compresseur « colle »
            <input type="checkbox" checked={m.comp} onChange={(e) => setMix({ master: { comp: e.target.checked } })} />
          </label>
          {m.comp && <Row label="Seuil" value={m.compThreshold} min={-40} max={0} step={1} unit=" dB" onChange={(v) => setMix({ master: { compThreshold: v } })} />}
          <Row label="Chaleur" value={m.drive} min={0} max={1} step={0.05} onChange={(v) => setMix({ master: { drive: v } })} />
          <Row label="Largeur" value={m.width} min={0} max={2} step={0.05} onChange={(v) => setMix({ master: { width: v } })} />
          <Row label="Plafond" value={m.ceiling} min={-12} max={0} step={0.5} unit=" dB" onChange={(v) => setMix({ master: { ceiling: v } })} />
        </>
      )}
      <Row label="Volume" value={m.volume} min={0} max={1.5} step={0.01} onChange={(v) => setMix({ master: { volume: v } })} />
      <H>Départs partagés</H>
      <Row label="Salle" value={mix.sends.reverbSize} min={0} max={1} step={0.05} onChange={(v) => setMix({ sends: { reverbSize: v } })} />
      <Row label="Écho (temps)" value={mix.sends.echoBeats} min={0.25} max={2} step={0.25} onChange={(v) => setMix({ sends: { echoBeats: v } })} />
      <Row label="Écho (retours)" value={mix.sends.echoFeedback} min={0} max={0.85} step={0.05} onChange={(v) => setMix({ sends: { echoFeedback: v } })} />
      <button className="w-full text-xs" disabled={busy} onClick={listen}>
        {busy ? 'Mesure en cours…' : 'Écouter le mix (analyse)'}
      </button>
      {report && <pre className="text-[11px] leading-snug whitespace-pre-wrap text-[var(--muted)] max-h-72 overflow-y-auto">{report}</pre>}
    </div>
  )
}

/** Réglages de mixage d'une piste : rôle, départs, sidechain, jeu humain. */
export function TrackMixSection({ track }: { track: Track }) {
  const project = useDawStore((s) => s.project)
  const updateTrack = useDawStore((s) => s.updateTrack)
  const sends = track.sends ?? { reverb: 0, echo: 0 }
  const feel = track.feel
  const others = project.tracks.filter((t) => t.id !== track.id && t.type === 'midi')
  const presetOfFeel = feel ? (Object.entries(FEEL_PRESETS).find(([, f]) => JSON.stringify(f) === JSON.stringify(feel))?.[0] ?? 'custom') : 'off'

  return (
    <div className="space-y-2">
      <label className="flex items-center justify-between gap-2" title="L'IA ne pourra ni modifier ni supprimer cette piste">
        <span>🔒 Protéger de l'IA</span>
        <input type="checkbox" checked={!!track.aiLocked} onChange={(e) => updateTrack(track.id, { aiLocked: e.target.checked })} />
      </label>
      <H>Mixage de la piste</H>
      <label className="flex items-center justify-between gap-2">
        Rôle
        <select className="text-xs" value={track.role ?? ''} onChange={(e) => e.target.value && applyRolePreset(track.id, e.target.value as RoleKind)}>
          <option value="">{`Auto (${ROLE_LABELS[roleOf(track)]})`}</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
      </label>
      <div className="text-[11px] text-[var(--muted)]">Choisir un rôle règle volume, panoramique, envois, égalisation et compression type.</div>
      <Row label="Envoi réverb" value={sends.reverb} min={0} max={1} step={0.01} onChange={(v) => updateTrack(track.id, { sends: { ...sends, reverb: v } })} />
      <Row label="Envoi écho" value={sends.echo} min={0} max={1} step={0.01} onChange={(v) => updateTrack(track.id, { sends: { ...sends, echo: v } })} />
      {track.type === 'midi' && (
        <>
          <label className="flex items-center justify-between gap-2">
            Sidechain
            <select
              className="text-xs"
              value={track.duck?.source ?? ''}
              onChange={(e) =>
                updateTrack(track.id, { duck: e.target.value ? { source: e.target.value, amount: track.duck?.amount ?? 0.5, release: track.duck?.release ?? 0.2 } : undefined })
              }
            >
              <option value="">Aucun</option>
              {others.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          {track.duck && (
            <Row label="Creux" value={track.duck.amount} min={0.05} max={0.95} step={0.05} onChange={(v) => updateTrack(track.id, { duck: { ...track.duck!, amount: v } })} />
          )}
          <label className="flex items-center justify-between gap-2">
            Jeu humain
            <select
              className="text-xs"
              value={presetOfFeel}
              onChange={(e) => {
                const v = e.target.value
                if (v === 'off') setFeel(track.id, null)
                else if (FEEL_PRESETS[v]) setFeel(track.id, FEEL_PRESETS[v])
              }}
            >
              <option value="off">Aucun (exact)</option>
              {presetOfFeel === 'custom' && <option value="custom">Personnalisé</option>}
              {Object.keys(FEEL_PRESETS).map((k) => (
                <option key={k} value={k}>
                  {FEEL_LABELS[k] ?? k}
                </option>
              ))}
            </select>
          </label>
          {feel && (
            <>
              <Row label="Swing" value={feel.swing} min={0} max={1} step={0.05} onChange={(v) => setFeel(track.id, { swing: v } as Partial<TrackFeel>)} />
              <Row label="Irrégularité" value={feel.timing} min={0} max={30} step={1} unit=" ms" onChange={(v) => setFeel(track.id, { timing: v })} />
              <Row label="Retard / avance" value={feel.push} min={-30} max={30} step={1} unit=" ms" onChange={(v) => setFeel(track.id, { push: v })} />
            </>
          )}
        </>
      )}
    </div>
  )
}
