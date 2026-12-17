import { useEffect, useRef, useState } from 'react'
import { runScript, type LogEntry } from '@/ai'
import { askComposer, getApiKey, setApiKey, type ChatMsg } from '@/ai/llm'
import { useAiPanel } from '@/ai/useAiPanel'

type Turn = { id: number; role: 'user' | 'assistant'; text: string; log?: LogEntry[]; error?: boolean }

const SUGGESTIONS = [
  'Un rythme de batterie triste',
  'Ajoute une ligne de basse',
  'Une mélodie douce au piano',
  'Un refrain plus énergique',
]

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
  const abort = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const idRef = useRef(0)

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [turns, status])

  if (!open) return null

  const patchLast = (fn: (t: Turn) => Turn) =>
    setTurns((all) => all.map((t, i) => (i === all.length - 1 ? fn(t) : t)))

  const send = async (text: string) => {
    const prompt = text.trim()
    if (!prompt || busy) return
    const history: ChatMsg[] = turns.filter((t) => !t.error).map((t) => ({ role: t.role, text: t.text }))
    setInput('')
    setBusy(true)
    abort.current = new AbortController()
    setTurns((all) => [
      ...all,
      { id: ++idRef.current, role: 'user', text: prompt },
      { id: ++idRef.current, role: 'assistant', text: '', log: [] },
    ])
    try {
      const res = await askComposer(history, prompt, {
        signal: abort.current.signal,
        onStatus: setStatus,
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
    setTurns((all) => [...all, { id: ++idRef.current, role: 'assistant', text: 'Script collé', log: [] }])
    const res = await runScript(manual, {
      animate: true,
      signal: abort.current.signal,
      onLog: (e) => patchLast((t) => ({ ...t, log: [...(t.log ?? []), e] })),
    })
    patchLast((t) => ({ ...t, error: !res.ok }))
    setBusy(false)
  }

  const needKey = !hasKey || editingKey

  return (
    <aside className="ai-console panel" aria-label="Compositeur IA">
      <header className="ai-head">
        <div>
          <h2>Compositeur IA</h2>
          <p>Dis ce que tu veux entendre, l’IA le compose sous tes yeux.</p>
        </div>
        <div className="ai-head-btns">
          {hasKey && !editingKey && (
            <button type="button" className="btn btn-compact" title="Réglages" onClick={() => setEditingKey(true)}>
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
            {hasKey && (
              <button type="button" className="btn btn-compact" onClick={() => setEditingKey(false)}>
                Annuler
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="ai-chat" role="log">
            {turns.length === 0 && (
              <div className="ai-empty">
                <p>Essaie par exemple :</p>
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="ai-suggest" onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
            {turns.map((t) => (
              <div key={t.id} className={`ai-turn ai-${t.role} ${t.error ? 'is-error' : ''}`}>
                {t.text && <p>{t.text}</p>}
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
              placeholder="Ex. un rythme de batterie triste"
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
