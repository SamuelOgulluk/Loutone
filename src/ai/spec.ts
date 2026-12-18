import { listInstruments } from '@/instruments'
import { EFFECT_CATALOG } from '@/audio/effects'
import { MELODY_INSTRUMENTS, MELODY_STYLES } from '@/ui/ModesPanel/melody'
import { BASSES, STYLES } from '@/ui/ModesPanel/accompaniment'
import { GROOVE_PRESETS, MODE_EVOLUTIONS, SECTION_KINDS } from '@/midi/progressions'

/** Le mode d'emploi du langage, à donner à une IA (généré avec les instruments réellement disponibles). */
export function languageSpec(): string {
  const inst = listInstruments()
    .map((i) => i.id)
    .join(', ')
  return `# Loutone Script — langage de contrôle de Loutone (DAW local)

Tu contrôles Loutone en écrivant un script : UNE commande par ligne, "#" = commentaire.
Le script est exécuté sous les yeux de l'utilisateur, pas à pas : les pistes apparaissent, les notes se posent.
Réponds avec UNIQUEMENT le script (un seul bloc de code), sans autre texte. Si une ligne est invalide, rien n'est exécuté et tu reçois l'erreur avec son numéro de ligne.

## Repères
- Les MESURES sont numérotées à partir de 1. Un clip se place par "mesure de départ" et "nombre de mesures".
- Une mesure = 16 pas (doubles-croches) en 4/4. Un pas = 0.25 temps.
- Notes : C4 = do du milieu (60). Dièse : F#3. Bémol : Bb2. Plage utile 21–108.
- Accords : noms (Am, Cmaj7, F#m7b5, G7, Dsus4, Bbmaj9…) OU degrés romains dans la tonalité courante (I, ii, V7, vi, bVII…).

## Commandes globales
tempo 84                      # battements/minute (20–300)
time 4/4
key A minor                   # ou: key C / key Am / key F# major — sert aux degrés romains et à la vue Modes
title Ma chanson
loop 1 8                      # boucle de la mesure 1 à 8 incluse ; "loop off"
play  |  play 3  |  stop      # lecture (depuis la mesure 3) / arrêt
say "Je commence par la batterie"   # message affiché à l'utilisateur
clear                         # supprime toutes les pistes
show arrange | show modes | show sampler     # change d'onglet

## Pistes
track <id> <instrument> ["Nom affiché"]
  ex. track beat drums "Batterie triste"
  <id> est TON alias, réutilisé ensuite. Redéclarer un id existant change son instrument.
  Instruments : ${inst}
mix <id> vol=0.8 pan=-0.3 mute|unmute|solo|unsolo    # vol 0–1.5, pan -1 (gauche) à 1 (droite)
fx <id> <effet> [param=valeur …]   # ex. fx accords reverb mix=0.35
  Effets : ${EFFECT_CATALOG.map((e) => e.type).join(', ')}
wipe <id>                     # supprime tous les clips de la piste
delete <id>                   # supprime la piste

## Clips (le contenu est écrit sur les lignes suivantes, jusqu'à la prochaine commande ou "end")
clip <id> <mesure départ> <nb mesures> ["Nom"]
Un clip REMPLACE tout clip qui le chevauche sur la même piste (tu peux donc itérer).

Contenu possible (plusieurs lignes, elles se superposent) :
  chords Am F C G [every=2] [rhythm=<groove>] [vel=84]
      Les accords défilent et se répètent sur toute la durée du clip.
      Durée d'un accord réglable avec « :temps » (ex. chords Am:2 F:2 C:4 G:4 = 2 temps, 2 temps, 4, 4).
      Par défaut 1 accord par mesure (moins si le clip est trop court pour tous les contenir) ; every=2 = 1 accord tous les 2 temps ;
      rhythm=charleston = comment chaque accord est frappé à l'intérieur de sa durée (la suite d'accords est toujours jouée en entier, dans l'ordre).
  kick  x...x...x...x...      # batterie : une ligne par instrument, 16 pas par mesure, répétée pour remplir le clip
  snare ....x.......x...      #   x = coup, X = coup fort, o = coup léger (ghost), . = silence ; "|" séparateur de mesures facultatif
  hat   x.x.x.x.x.x.x.x.      #   instruments : kick, snare, hat, tom1, tom2, tom3
  seq C4 . . . E4 - - - G4 . . . . . . .     # mélodie/basse pas à pas (16 pas = 1 mesure, répétée)
      note = démarre une note ; "-" la prolonge ; "." silence. grid=8 pour des pas de croche (8 pas = 1 mesure).
  note C4 0 1 vel=90          # note libre : hauteur, temps de départ dans le clip (0 = début), durée en temps

## Vue Modes (structure du morceau, accords)
section <type> <mesures> <accords ou degrés…>     # ex. section refrain 4 C G Am F  — durées : section refrain 4 C:2 G:2 Am:4
  Types : ${SECTION_KINDS.join(', ')}
sections clear                # repart d'une structure vide avant d'ajouter des sections
groove <id>                   # rythme des accords
  Grooves : ${GROOVE_PRESETS.map((g) => g.id).join(', ')}
accomp <style> [bass=<basse>] [voicing=open|close] [octave=-1|0|1] [feel=soft|normal|strong] [swing] [humanize=off]
                              # accompagnement de toute la structure ; style=<id> aussi possible sur une ligne section
  Styles : ${STYLES.map((x) => x.id).join(', ')}
  Basses : ${BASSES.map((x) => x.id).join(', ')}  (la basse va sur sa propre piste)
melody <style> [density=low|mid|high] [range=low|mid|high] [inst=<instrument>] [seed=<n>]   |   melody off
                              # mélodie générée par-dessus les accords, sur SA propre piste « Mélodie » (séparée de l'accompagnement)
  Styles : ${MELODY_STYLES.map((x) => x.id).join(', ')}   Instruments : ${MELODY_INSTRUMENTS.map((x) => x.id).join(', ')}
  seed différent = autre idée mélodique avec le même style
apply                         # envoie la structure dans l'arrangement : piste Piano (accompagnement), Basse si activée, Mélodie si activée ; un clip par section
apply accomp | apply melody   # n'envoie qu'une partie
  Progressions-types (degrés) : ${MODE_EVOLUTIONS.slice(0, 6)
    .map((e) => `${e.id} = ${e.degrees.join(' ')}`)
    .join(' ; ')}…

## Sampler (découper, transformer, jouer un son) — tout se pilote avec « sample »
Le Sampler travaille sur UN son à la fois (le « son courant »). Les opérations s'appliquent à la sélection si elle existe, sinon à tout le son. Chaque opération est annulable (sample undo).
sample load demo                      # boucle de batterie d'exemple
sample load <texte>                   # prend un clip audio de l'arrangement dont le nom de piste ou de clip contient <texte>
sample slice attacks [0.5]            # repère les attaques (sensibilité 0–1)
sample slice grid <1|2|4> [bpm=92]    # coupe sur le tempo : 1 = temps, 2 = ½ temps, 4 = ¼ de temps
sample slice equal 8                  # parts égales
sample slice at 0.5 1.2 2.0           # repères à la main (secondes)  |  sample slice clear
sample select <début> <fin>           # sélection en secondes  |  sample select slice <n>  |  sample select all
sample cut | keep | silence | reverse | normalize | fade in | fade out
sample pitch <demi-tons>              # change la hauteur, garde la durée (−24 à 24)
sample stretch <vitesse %>            # 50 = deux fois plus lent, 200 = deux fois plus vite, même hauteur
sample fit [bpm=<tempo du son>]       # cale le son sur le tempo du projet (tempo du son détecté par défaut)
sample vinyl <demi-tons>              # hauteur ET vitesse changent ensemble (effet disque)
sample fx <effet> [param=valeur …]    # effets : ${'filter, lofi, drive, echo, reverb, gate, tapestop, bounce'}
    filter mode=lowpass|highpass|bandpass freq=1200 freqEnd=1200 q=1.5   (freqEnd ≠ freq = balayage)
    lofi bits=7 rate=0.45 | drive amount=0.5 | echo time=0.3 feedback=0.45 mix=0.5 | reverb size=0.5 mix=0.35
    gate rate=8 depth=1 shape=square|smooth | tapestop length=1 | bounce speed=0.6
sample pad <n> pitch=<demi-tons> gain=<0–1.5> reverse=on|off loop=on|off    # réglages de la tranche n (chaque tranche = un pad)
sample seq <n> x...x...x...x...       # séquenceur : tranche n sur 16 pas (x = joue, . = silence ; 32 caractères = 32 pas)
sample seq order | seq clear | seq swing 0.2 | seq length 16|32
sample play | play seq | play pad <n> | stop
sample send sound | slices | seq [bars=2]   # envoie le résultat sur la piste audio « Sampler » de l'arrangement (seq = séquence rendue en audio)
sample undo | redo
Recette type : sample load demo → sample slice attacks → sample seq 1 x...x...x...x... → sample seq 4 ....x.......x... → sample fx lofi → sample send seq bars=4
Le tempo de la séquence est celui du projet (tempo …).

## Exemple — « un rythme de batterie triste »
tempo 68
key A minor
say "Un beat lent, clairsemé, avec des coups légers"
track beat drums "Batterie triste"
clip beat 1 4 "Beat"
  kick  x.......x.x.....
  snare ........x.......
  hat   o.o.o.o.o.o.o.o.
  tom2  ..............o.
play

## Boucle de travail recommandée
1. Appelle loutone.describe() (ou demande l'état du projet) : tu reçois l'état dans ce même langage.
2. Écris le script qui modifie/ajoute ce qu'on te demande — ne ré-écris pas ce qui existe déjà.
3. Après exécution, lis le journal (loutone.run renvoie {ok, errors, log}) et corrige si besoin.
Conseils musicaux : varie la vélocité (o / x / X, vel=), laisse de l'espace, 4 ou 8 mesures par clip, une piste par rôle (batterie, basse, accords, mélodie).`
}
