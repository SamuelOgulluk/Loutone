import type { MusicalKey } from '@/midi/progressions'
import { ROLE_INFO, chordPitches, chordRole } from './modesShared'

/** Un accord dessiné : couleur = rôle, points = notes jouées (plus haut = plus aigu). */
export function ChordShape({
  chord,
  musicalKey,
  label,
  className = '',
}: {
  chord: string
  musicalKey: MusicalKey
  label?: string
  className?: string
}) {
  const role = chordRole(chord, musicalKey)
  const pitches = chordPitches(chord)
  const lo = 40
  const span = 40
  return (
    <span
      className={`md-shape-chord ${className}`}
      style={{ ['--role' as string]: ROLE_INFO[role].color }}
      title={`${chord} — ${ROLE_INFO[role].label}`}
    >
      {pitches.map((p, i) => (
        <i key={i} style={{ bottom: `${Math.min(92, Math.max(4, ((p - lo) / span) * 100))}%` }} />
      ))}
      {label && <b>{label}</b>}
    </span>
  )
}
