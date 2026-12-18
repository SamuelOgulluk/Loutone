import { describeProject } from './describe'
import { languageSpec } from './spec'
import { useDawStore } from '@/store/useDawStore'
import { runScript, type LogEntry, type RunResult } from './interpreter'

const KEY_STORAGE = 'loutone-anthropic-key'
export const MODEL = 'claude-sonnet-5-5'

export const getApiKey = () => localStorage.getItem(KEY_STORAGE) ?? ''
export const setApiKey = (k: string) => {
  if (k.trim()) localStorage.setItem(KEY_STORAGE, k.trim())
  else localStorage.removeItem(KEY_STORAGE)
}

export type ChatMsg = { role: 'user' | 'assistant'; text: string }

const SYSTEM_EXTRA = `
Tu es le compositeur intégré à Loutone. L'utilisateur est souvent débutant en musique : il décrit une intention
(« un rythme de batterie triste », « ajoute une basse »), toi tu composes.
Format de réponse OBLIGATOIRE : une phrase d'intention très courte en français (facultative), puis UN SEUL bloc de code \`\`\` contenant le script Loutone.
Le script est exécuté tel quel, en direct devant l'utilisateur. Ne ré-écris pas ce qui existe déjà : modifie ou ajoute seulement ce qui est demandé.
Utilise "say" dans le script pour expliquer brièvement tes choix musicaux à l'utilisateur au fil de la construction.
Tu travailles AVEC l'humain : respecte ses pistes (surtout celles marquées 🔒), reste dans la zone qu'il regarde quand il dit « ça » ou « ici », et propose plutôt que d'écraser.
Si la demande est vraiment ambiguë, pose UNE question courte (sans bloc de code) au lieu de deviner. Sinon, agis.
`

function extractScript(text: string) {
  const m = text.match(/```(?:\w+)?\n([\s\S]*?)```/)
  return m ? m[1].trim() : ''
}

async function callClaude(messages: { role: string; content: string }[], signal?: AbortSignal) {
  const key = getApiKey()
  if (!key) throw new Error('Clé API manquante')
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 6000,
      system: `${languageSpec()}\n${SYSTEM_EXTRA}\n\n# État actuel du projet\n\`\`\`\n${describeProject()}\n\`\`\``,
      messages,
    }),
  })
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.json())?.error?.message ?? ''
    } catch {
      /* */
    }
    if (res.status === 401) throw new Error('Clé API refusée (401). Vérifie-la dans les réglages.')
    throw new Error(detail || `Erreur API ${res.status}`)
  }
  const data = await res.json()
  return (data.content ?? [])
    .filter((b: { type: string }) => b.type === 'text')
    .map((b: { text: string }) => b.text)
    .join('')
}

export type AskResult = { reply: string; script: string; run: RunResult | null }

/** Pose une question à l'IA pour une mesure précise : rend le script de correction (ou rien si tout va bien). */
async function refine(
  messages: { role: string; content: string }[],
  firstReply: string,
  opts: { signal?: AbortSignal; onLog: (e: LogEntry) => void; onStatus: (s: string) => void },
) {
  opts.onStatus('J’écoute ce que j’ai fait…')
  const { analyzeProject, formatReport } = await import('@/audio/analyze')
  const { reference } = await import('@/audio/referenceStore')
  const { STYLE_BALANCE } = await import('@/audio/analyze')
  const rep = await analyzeProject(useDawStore.getState().project, {
    bars: 8,
    refBalance: reference.balance ?? STYLE_BALANCE[reference.style ?? ''],
  })
  if (rep.master.silent) return
  opts.onStatus('J’affine d’après l’écoute…')
  const convo = [
    ...messages,
    { role: 'assistant', content: firstReply },
    {
      role: 'user',
      content: `Voici la mesure de ce que tu viens de composer (tes oreilles) :\n${formatReport(rep)}\n\nCorrige UNIQUEMENT ce qui compte vraiment (3 retouches maximum, via mix/master/feel/auto…), sans toucher aux pistes protégées. Si le mix est déjà bon, réponds seulement « Rien à corriger. » sans bloc de code.`,
    },
  ]
  const text = await callClaude(convo, opts.signal)
  const script = extractScript(text)
  if (script) await runScript(script, { animate: true, signal: opts.signal, onLog: opts.onLog })
}

/**
 * Envoie la demande à Claude, exécute le script renvoyé en direct, et se corrige une fois
 * si le script contient une erreur.
 */
export async function askComposer(
  history: ChatMsg[],
  prompt: string,
  opts: { signal?: AbortSignal; onLog: (e: LogEntry) => void; onStatus: (s: string) => void; refine?: boolean },
): Promise<AskResult> {
  const messages = [...history.map((m) => ({ role: m.role, content: m.text })), { role: 'user', content: prompt }]
  opts.onStatus('Je réfléchis…')
  let text = await callClaude(messages, opts.signal)
  let script = extractScript(text)
  if (!script) return { reply: text.trim(), script: '', run: null }

  opts.onStatus('Je compose…')
  let run = await runScript(script, { animate: true, signal: opts.signal, onLog: opts.onLog })
  if (!run.ok && !opts.signal?.aborted) {
    opts.onStatus('Je corrige une erreur…')
    const errs = run.errors.map((e) => `ligne ${e.line} : ${e.message}`).join('\n')
    messages.push({ role: 'assistant', content: text })
    messages.push({
      role: 'user',
      content: `Le script a échoué :\n${errs}\nRenvoie le script complet corrigé (même format).`,
    })
    text = await callClaude(messages, opts.signal)
    script = extractScript(text) || script
    run = await runScript(script, { animate: true, signal: opts.signal, onLog: opts.onLog })
  }
  const reply = text.replace(/```[\s\S]*?```/g, '').trim()
  if (opts.refine && run.ok && !opts.signal?.aborted) {
    try {
      await refine(messages, text, opts)
    } catch {
      /* l'affinage est un bonus : on garde la composition telle quelle */
    }
  }
  return { reply, script, run }
}
