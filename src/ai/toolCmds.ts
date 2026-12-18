/**
 * Commandes « mixage / écoute » du langage Loutone Script : master, envois, sidechain, jeu humain,
 * rôles, analyse. Chargé à la demande.
 */
import { useDawStore } from '@/store/useDawStore'
import { analyzeProject, formatReport, STYLE_BALANCE } from '@/audio/analyze'
import { applyRolePreset, FEEL_PRESETS, MASTER_PRESETS, ROLES, ROLE_PRESETS, setFeel } from '@/project/mixTools'
import { roleOf, type RoleKind } from '@/audio/analyze'
import { mixOf, type MasterSettings, type TrackFeel } from '@/types/project'
import { findTrackId } from './interpreter'

const daw = () => useDawStore.getState()
const num = (v: string | undefined) => {
  if (v === undefined) return null
  const n = Number(v.replace(',', '.'))
  return Number.isFinite(n) ? n : null
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const isOn = (v: string | undefined) => v === 'on' || v === 'true' || v === 'oui' || v === '1'
const isOff = (v: string | undefined) => v === 'off' || v === 'false' || v === 'non' || v === '0'

function track(ref: string | undefined) {
  const id = ref ? findTrackId(ref.toLowerCase()) : null
  if (!id) throw new Error(`piste inconnue « ${ref ?? ''} »`)
  return daw().project.tracks.find((t) => t.id === id)!
}

export async function runTool(name: string, a: string[], o: Record<string, string>, _animate = false): Promise<string> {
  switch (name) {
    case 'master': {
      const words = a.map((x) => x.toLowerCase()).filter((x) => x !== 'eq')
      const preset = o.preset ?? words[0]
      const patch: Partial<MasterSettings> = {}
      let said = ''
      if (preset === 'on') patch.enabled = true
      else if (preset && MASTER_PRESETS[preset]) {
        Object.assign(patch, { enabled: true }, MASTER_PRESETS[preset])
        said = `préréglage ${preset}`
      } else if (preset) {
        throw new Error(`master : préréglage inconnu « ${preset} » (${Object.keys(MASTER_PRESETS).join(', ')}, on)`)
      }
      const n = (k: string, lo: number, hi: number, key: keyof MasterSettings) => {
        const v = num(o[k])
        if (v !== null) (patch as Record<string, unknown>)[key] = clamp(v, lo, hi)
      }
      n('low', -12, 12, 'low')
      n('mid', -12, 12, 'mid')
      n('high', -12, 12, 'high')
      n('threshold', -40, 0, 'compThreshold')
      n('ratio', 1, 12, 'compRatio')
      n('drive', 0, 1, 'drive')
      n('width', 0, 2, 'width')
      n('ceiling', -12, 0, 'ceiling')
      n('volume', 0, 1.5, 'volume')
      if (isOn(o.comp)) patch.comp = true
      if (isOff(o.comp)) patch.comp = false
      if (!Object.keys(patch).length) throw new Error('master : master <clean|warm|loud|lofi|wide|soft|off> ou low= mid= high= comp=on|off threshold= ratio= drive= width= ceiling= volume=')
      daw().setMix({ master: patch })
      const m = mixOf(daw().project).master
      return `Master ${said || 'réglé'} : EQ ${m.low}/${m.mid}/${m.high} dB · ${m.comp ? `compresseur ${m.compThreshold} dB ×${m.compRatio}` : 'sans compresseur'} · saturation ${m.drive} · largeur ${m.width} · plafond ${m.ceiling} dB · volume ${m.volume}`
    }
    case 'sends': {
      const patch: Record<string, number> = {}
      const size = num(o.size)
      if (size !== null) patch.reverbSize = clamp(size, 0, 1)
      const echo = num(o.echo)
      if (echo !== null) patch.echoBeats = clamp(echo, 0.125, 4)
      const fb = num(o.feedback)
      if (fb !== null) patch.echoFeedback = clamp(fb, 0, 0.9)
      if (!Object.keys(patch).length) throw new Error('sends : sends size=0.6 echo=0.75 feedback=0.35 (echo = durée en temps). La dose par piste : mix <piste> reverb=0.3 echo=0.1')
      daw().setMix({ sends: patch })
      return 'Départs réverb/écho réglés'
    }
    case 'duck': {
      const t = track(a[0])
      if (!a[1] || a[1].toLowerCase() === 'off') {
        daw().updateTrack(t.id, { duck: undefined })
        return `Sidechain retiré de « ${t.name} »`
      }
      const src = track(a[1])
      if (src.id === t.id) throw new Error('duck : une piste ne peut pas se creuser sur elle-même')
      const amount = clamp(num(o.amount) ?? 0.5, 0.05, 0.95)
      const release = clamp(num(o.release) ?? 0.2, 0.05, 1)
      daw().updateTrack(t.id, { duck: { source: src.id, amount, release } })
      return `« ${t.name} » se creuse de ${Math.round(amount * 100)} % à chaque coup de « ${src.name} »`
    }
    case 'feel': {
      const targets =
        (a[0] ?? '').toLowerCase() === 'all' ? daw().project.tracks.filter((t) => t.type === 'midi') : [track(a[0])]
      const word = (a[1] ?? o.preset ?? '').toLowerCase()
      if (word === 'off') {
        for (const t of targets) setFeel(t.id, null)
        return `Jeu humain retiré (${targets.map((t) => t.name).join(', ')})`
      }
      const patch: Partial<TrackFeel> = {}
      if (word) {
        if (!FEEL_PRESETS[word]) throw new Error(`feel : préréglage inconnu « ${word} » (${Object.keys(FEEL_PRESETS).join(', ')}, off)`)
        Object.assign(patch, FEEL_PRESETS[word])
      }
      const n = (k: string, lo: number, hi: number, key: keyof TrackFeel) => {
        const v = num(o[k])
        if (v !== null) (patch as Record<string, unknown>)[key] = clamp(v, lo, hi)
      }
      n('swing', 0, 1, 'swing')
      n('timing', 0, 40, 'timing')
      n('velocity', 0, 30, 'velocity')
      n('push', -40, 40, 'push')
      n('accent', 0, 1, 'accent')
      if (o.grid === '8' || o.grid === '16') patch.swingGrid = Number(o.grid) as 8 | 16
      if (!Object.keys(patch).length) throw new Error('feel : feel <piste|all> <tight|human|loose|swing|lazy|shuffle|off> ou swing= grid=8|16 timing= velocity= push= accent=')
      for (const t of targets) setFeel(t.id, patch)
      return `Jeu humain « ${word || 'perso'} » sur ${targets.map((t) => t.name).join(', ')}`
    }
    case 'role': {
      if ((a[0] ?? '').toLowerCase() === 'auto') {
        const done: string[] = []
        for (const t of daw().project.tracks) {
          const r = roleOf(t)
          applyRolePreset(t.id, r)
          done.push(`${t.name} → ${r}`)
        }
        return `Rôles et réglages appliqués : ${done.join(' · ')}`
      }
      const t = track(a[0])
      const r = (a[1] ?? o.role ?? roleOf(t)).toLowerCase() as RoleKind
      if (!ROLES.includes(r)) throw new Error(`role : rôle inconnu « ${r} » (${ROLES.join(', ')})`)
      applyRolePreset(t.id, r, { replaceEffects: o.keepfx !== 'on' })
      const p = ROLE_PRESETS[r]
      return `« ${t.name} » = ${r} : volume ${p.volume}, envois réverb ${p.reverb}/écho ${p.echo}${p.effects.length ? `, effets ${p.effects.map((e) => e.type).join('+')}` : ''}`
    }
    case 'listen': {
      const { reference } = await import('@/audio/referenceStore')
      const bars = num(o.bars) ?? 16
      const target = num(o.target) ?? reference.lufs ?? -14
      const style = (o.style ?? reference.style ?? '').toLowerCase()
      const rep = await analyzeProject(daw().project, {
        bars,
        from: num(o.from) ?? undefined,
        target,
        refBalance: reference.balance ?? STYLE_BALANCE[style],
      })
      return (reference.info ? `(comparé à la référence « ${reference.info.name} »)\n` : '') + formatReport(rep)
    }
    case 'auto':
    case 'transition': {
      const { runTransitionTool } = await import('./transitions')
      return runTransitionTool(name, a, o)
    }
    case 'recipe': {
      const { runRecipeTool } = await import('./recipes')
      return runRecipeTool(a, o)
    }
    case 'reference': {
      const { runReferenceTool } = await import('./referenceCmd')
      return runReferenceTool(a, o)
    }
  }
  throw new Error(`commande inconnue « ${name} »`)
}
