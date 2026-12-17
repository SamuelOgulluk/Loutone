import { describeProject } from './describe'
import { parseScript } from './parser'
import { runScript, type RunOptions } from './interpreter'
import { languageSpec } from './spec'
import { listInstruments } from '@/instruments'
import { useDawStore } from '@/store/useDawStore'

export { runScript, parseScript, describeProject, languageSpec }
export type { RunResult, LogEntry } from './interpreter'

/**
 * Expose le pilote sur `window.loutone` : n'importe quel agent capable d'exécuter du JavaScript
 * dans la page (ou la console du navigateur) peut composer en direct.
 */
export function installLoutoneApi() {
  const api = {
    /** Exécute un script Loutone. `animate` (défaut true) = construction visible pas à pas. */
    run: (script: string, opts: RunOptions = {}) => runScript(script, { animate: true, ...opts }),
    /** Vérifie un script sans rien exécuter. */
    check: (script: string) => parseScript(script).errors,
    /** L'état du projet écrit dans le langage. */
    describe: () => describeProject(),
    /** Le mode d'emploi complet du langage. */
    spec: () => languageSpec(),
    instruments: () => listInstruments().map((i) => ({ id: i.id, name: i.name, category: i.category })),
    undo: () => useDawStore.getState().undo(),
    redo: () => useDawStore.getState().redo(),
  }
  ;(window as unknown as { loutone: typeof api }).loutone = api
}
