import { useDawStore } from '@/store/useDawStore'

/** Demande confirmation avant d'écraser un projet modifié. */
export function confirmDiscard() {
  const { past } = useDawStore.getState()
  if (!past.length) return true
  return window.confirm('Le projet actuel a des modifications non sauvegardées. Continuer et les perdre ?')
}

export async function saveCurrentProject() {
  try {
    const { saveProjectToFile } = await import('@/project/io')
    await saveProjectToFile(useDawStore.getState().project)
  } catch (err) {
    console.error(err)
    window.alert(`Sauvegarde impossible : ${err instanceof Error ? err.message : String(err)}`)
  }
}

export async function openProjectFromDisk() {
  if (!confirmDiscard()) return
  try {
    const { loadProjectFromFile } = await import('@/project/io')
    const project = await loadProjectFromFile()
    if (project) useDawStore.getState().setProject(project)
  } catch (err) {
    console.error(err)
    window.alert(
      err instanceof SyntaxError || (err instanceof Error && err.message === 'Projet invalide')
        ? 'Ce fichier n’est pas un projet Loutone valide.'
        : `Ouverture impossible : ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export function newProjectWithConfirm() {
  if (confirmDiscard()) useDawStore.getState().newProject()
}

export function loadDemoWithConfirm() {
  if (confirmDiscard()) useDawStore.getState().loadDemo()
}
