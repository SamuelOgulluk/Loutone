import { useEffect, useMemo, useRef, useState } from 'react'
import { useDawStore } from '@/store/useDawStore'
import { useModesStore } from '@/store/useModesStore'
import { suggestNext, type Suggestion } from '@/ai/suggest'
import type { Project } from '@/types/project'
import { runScript, type LogEntry } from '@/ai'
import { askComposer, getApiKey, setApiKey, type ChatMsg } from '@/ai/llm'
import { useAiPanel } from '@/ai/useAiPanel'

type Snapshot = { project: Project; modes: Record<string, unknown> }
type Turn = {
  id: number
  role: 'user' | 'assistant'
  text: string
  log?: LogEntry[]
  error?: boolean
  /** état d'avant la composition : permet « annuler » d'un clic */
  before?: Snapshot
  undone?: boolean
}

const takeSnapshot = (): Snapshot => {
  const m = useModesStore.getState()
  return {
    project: structuredClone(useDawStore.getState().project),
    modes: structuredClone({ key: m.key, sections: m.sections, accomp: m.accomp, melody: m.melody, grooveId: m.grooveId, rhythmCells: m.rhythmCells }),
  }
}
const restoreSnapshot = (snap: Snapshot) => {
  useDawStore.getState().restoreProject(snap.project)
  useModesStore.setState(structuredClone(snap.modes) as never)
}

/**
 * Compositeur IA intégré : on écrit ce qu'on veut, l'IA compose en direct dans l'appli.
 * Le panneau flotte sans cacher l'interface pour voir la composition se construire.
 */
export function AiConsole() {
  const open = useAiPanel((s) => s.open)
  const setOpen = useAiPanel((s) => s.setOpen)
  const [hasKey, setHasKey] = useState(() => !!getApiKey())
  const [editingKey, setEditingKey] = useState(false)
  const [keyDraft, setKeyDraft] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [manual, setManual] = useState('')
  const [refine, setRefine] = useState(false)
  const project = useDawStore((st) => st.project)
  const selection = useDawStore((st) => st.selection)
  const ideas = useMemo(() => suggestNext(project), [project])
  const abort = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const idRef = useRef(0)

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [turns, status])

  if (!open) return null

  const patchLast = (fn: (t: Turn) => Turn) =>
    setTurns((all) => all.map((t, i) => (i === all.length - 1 ? fn(t) : t)))

  /** Ce que l'IA voit comme « ça » : affiché pour que l'humain sache sur quoi elle travaille. */
  const focusLabel = (() => {
    const ids = selection.selectedClipIds.length ? selection.selectedClipIds : selection.clipId ? [selection.clipId] : []
    for (const t of project.tracks) for (const c of t.midiClips) if (ids.includes(c.id)) return `clip « ${c.name} » (${t.name})`
    const t = project.tracks.find((x) => x.id === selection.trackId)
    return t ? `piste « ${t.name} »` : ''
  })()
  const lockedCount = project.tracks.filter((t) => t.aiLocked).length

  const undoTurn = (id: number) => {
    const t = turns.find((x) => x.id === id)
    if (!t?.before || t.undone) return
    restoreSnapshot(t.before)
    setTurns((all) => all.map((x) => (x.id === id ? { ...x, undone: true } : x)))
  }

  /** Exécute un script local (sans IA, sans clé) dans le fil de la conversation. */
  const runLocal = async (label: string, script: string) => {
    if (busy) return
    setBusy(true)
    abort.current = new AbortController()
    const before = takeSnapshot()
    setTurns((all) => [
      ...all,
      { id: ++idRef.current, role: 'user', text: label },
      { id: ++idRef.current, role: 'assistant', text: '', log: [], before },
    ])
    setStatus('Je m’en occupe…')
    try {
      const res = await runScript(script, {
        animate: true,
        signal: abort.current.signal,
        onLog: (e) => patchLast((t) => ({ ...t, log: [...(t.log ?? []), e] })),
      })
      patchLast((t) => ({ ...t, text: res.ok ? 'C’est fait.' : 'Quelque chose a coincé.', error: !res.ok }))
    } finally {
      setBusy(false)
      setStatus('')
    }
  }

  const pick = (idea: Suggestion) => {
    if (idea.script) void runLocal(idea.label, idea.script)
    else if (idea.prompt) {
      if (!hasKey) setEditingKey(true)
      else void send(idea.prompt, idea.label)
    }
  }

  const send = async (text: string, shown?: string) => {
    const prompt = text.trim()
    if (!prompt || busy) return
    if (!hasKey) {
      setEditingKey(true)
      return
    }
    const before = takeSnapshot()
    const history: ChatMsg[] = turns.filter((t) => !t.error).map((t) => ({ role: t.role, text: t.text }))
    setInput('')
    setBusy(true)
    abort.current = new AbortController()
    setTurns((all) => [
      ...all,
      { id: ++idRef.current, role: 'user', text: shown ?? prompt },
      { id: ++idRef.current, role: 'assistant', text: '', log: [], before },
    ])
    try {
      const res = await askComposer(history, prompt, {
        signal: abort.current.signal,
        onStatus: setStatus,
        refine,
        onLog: (e) => patchLast((t) => ({ ...t, log: [...(t.log ?? []), e] })),
      })
      patchLast((t) => ({
        ...t,
        text: res.reply || (res.run?.ok ? 'C’est fait.' : 'Je n’ai pas réussi à finir.'),
        error: res.run ? !res.run.ok : false,
      }))
    } catch (e) {
      if (abort.current?.signal.aborted) patchLast((t) => ({ ...t, text: 'Interrompu.', error: true }))
      else patchLast((t) => ({ ...t, text: e instanceof Error ? e.message : String(e), error: true }))
    } finally {
      setBusy(false)
      setStatus('')
    }
  }

  const saveKey = () => {
    setApiKey(keyDraft)
    setHasKey(!!keyDraft.trim())
    setEditingKey(false)
    setKeyDraft('')
  }

  const runManual = async () => {
    if (!manual.trim() || busy) return
    setBusy(true)
    abort.current = new AbortController()
    setTurns((all) => [...all, { id: ++idRef.current, role: 'assistant', text: 'Script collé', log: [], before: takeSnapshot() }])
    const res = await runScript(manual, {
      animate: true,
      signal: abort.current.signal,
      onLog: (e) => patchLast((t) => ({ ...t, log: [...(t.log ?? []), e] })),
    })
    patchLast((t) => ({ ...t, error: !res.ok }))
    setBusy(false)
  }

  const needKey = editingKey

  return (
    <aside className="ai-console panel" aria-label="Compositeur IA">
      <header className="ai-head">
        <div>
          <h2>Compositeur IA</h2>
          <p>
            {hasKey ? 'Dis ce que tu veux entendre : l’IA compose avec toi, tu gardes la main.' : 'Les idées ci-dessous marchent sans clé. Ajoute une clé pour parler à l’IA.'}
          </p>
        </div>
        <div className="ai-head-btns">
          {!editingKey && (
            <button type="button" className="btn btn-compact" title={hasKey ? 'Réglages de la clé' : 'Ajouter une clé API'} onClick={() => setEditingKey(true)}>
              ⚙
            </button>
          )}
          <button type="button" className="btn btn-compact" onClick={() => setOpen(false)} aria-label="Fermer">
            ✕
          </button>
        </div>
      </header>

      {needKey ? (
        <div className="ai-setup">
          <p>
            Pour composer, Loutone a besoin d’une clé API Anthropic (une seule fois). Elle reste sur cet ordinateur et
            n’est envoyée qu’à Anthropic. Tes demandes et l’état de ton projet sont envoyés à Anthropic pour composer.
          </p>
          <input
            type="password"
            className="mono"
            placeholder="sk-ant-…"
            value={keyDraft}
            autoFocus
            onChange={(e) => setKeyDraft(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') saveKey()
            }}
            aria-label="Clé API Anthropic"
          />
          <div className="ai-actions">
            <button type="button" className="btn btn-accent" onClick={saveKey} disabled={!keyDraft.trim() && !hasKey}>
              {keyDraft.trim() ? 'Enregistrer' : hasKey ? 'Supprimer la clé' : 'Enregistrer'}
            </button>
            
              <button type="button" className="btn btn-compact" onClick={() => setEditingKey(false)}>
                Annuler
              </button>
          </div>
        </div>
      ) : (
        <>
          <div className="ai-chat" role="log">
            {turns.length === 0 && (
              <div className="ai-empty">
                <p>{project.tracks.some((t) => t.midiClips.length || t.audioClips.length) ? 'Tu as de la matière. On continue ?' : 'Par où commencer ? Un style complet, que tu modifieras ensuite :'}</p>
              </div>
            )}
            {turns.map((t) => (
              <div key={t.id} className={`ai-turn ai-${t.role} ${t.error ? 'is-error' : ''}`}>
                {t.text && <p>{t.text}</p>}
                {t.role === 'assistant' && t.before && !busy && (t.log?.length ?? 0) > 0 && (
                  <button type="button" className="btn btn-compact ai-undo" disabled={t.undone} onClick={() => undoTurn(t.id)}>
                    {t.undone ? 'Annulé' : '↶ Annuler cette composition'}
                  </button>
                )}
                {t.log && t.log.length > 0 && (
                  <ul className="ai-steps">
                    {t.log.map((e, i) => (
                      <li key={i} className={`ai-log-${e.level}`}>
                        {e.level === 'error' ? `⚠ ligne ${e.line} : ${e.text}` : e.level === 'say' ? `💬 ${e.text}` : `✓ ${e.text}`}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
            {busy && status && <div className="ai-status">{status}</div>}
            <div ref={end} />
          </div>

          {!busy && (
            <div className="ai-ideas" aria-label="Idées">
              {ideas.map((i) => (
                <button key={i.id} type="button" className="ai-chip" title={i.hint} onClick={() => pick(i)}>
                  {i.label}
                  {!i.script && !hasKey ? ' 🔑' : ''}
                </button>
              ))}
            </div>
          )}
          {(focusLabel || lockedCount > 0) && (
            <div className="ai-focus">
              {focusLabel && <span>👁 L’IA voit : {focusLabel}</span>}
              {lockedCount > 0 && <span>🔒 {lockedCount} piste{lockedCount > 1 ? 's' : ''} protégée{lockedCount > 1 ? 's' : ''}</span>}
            </div>
          )}

          <form
            className="ai-input"
            onSubmit={(e) => {
              e.preventDefault()
              void send(input)
            }}
          >
            <textarea
              rows={2}
              value={input}
              placeholder={hasKey ? 'Ex. rends le refrain plus énergique' : 'Clé API requise pour écrire à l’IA'}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation() // pas de raccourcis de l'appli pendant la saisie
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void send(input)
                }
              }}
              aria-label="Ta demande"
            />
            {busy ? (
              <button type="button" className="btn" onClick={() => abort.current?.abort()}>
                ■
              </button>
            ) : (
              <button type="submit" className="btn btn-accent" disabled={!input.trim()}>
                Envoyer
              </button>
            )}
          </form>

          <label className="ai-refine" title="Après avoir composé, l’IA mesure le mix (volume, équilibre) et corrige. Un peu plus long.">
            <input type="checkbox" checked={refine} onChange={(e) => setRefine(e.target.checked)} />
            Affiner à l’écoute
          </label>
          <details className="ai-advanced">
            <summary>Avancé : exécuter un script</summary>
            <textarea
              className="ai-script mono"
              value={manual}
              placeholder={'tempo 68\ntrack beat drums\nclip beat 1 4\n  kick x...x...x...x...'}
              spellCheck={false}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              aria-label="Script Loutone"
            />
            <button type="button" className="btn btn-compact" disabled={busy || !manual.trim()} onClick={runManual}>
              ▶ Exécuter
            </button>
          </details>
        </>
      )}
    </aside>
  )
}
