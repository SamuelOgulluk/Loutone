/** Morceau de référence analysé (tempo, tonalité, volume, équilibre, énergie) : sert de cible à « listen ». */
export type ReferenceInfo = {
  name: string
  bpm: number | null
  key: { tonic: string; mode: 'maj' | 'min' } | null
  lufs: number
  crest: number
  balance: number[] | null
  barDb: number[]
  seconds: number
  /** accords reconnus (début en secondes) */
  chords: { name: string; start: number; duration: number }[]
}

export const reference: { balance: number[] | null; lufs: number | null; info: ReferenceInfo | null; style: string | null } = {
  balance: null,
  lufs: null,
  info: null,
  /** style visé par la recette en cours (équilibre attendu) quand aucune référence n'est chargée */
  style: null,
}
