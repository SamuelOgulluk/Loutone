/** Télécharge un Blob via un lien temporaire (fallback navigateur). */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Révoquer immédiatement peut annuler le téléchargement sur certains navigateurs
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Vrai quand l'app tourne dans le shell Tauri (et pas dans un simple navigateur). */
export function isTauri() {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}
