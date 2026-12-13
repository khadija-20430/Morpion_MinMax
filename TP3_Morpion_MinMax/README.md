# TP3 — Morpion N×N : MinMax α-β, fonction d'estimation et alarmes
TD4 TPRO, exercice 6

## Lancer
* **Interface** : ouvrir `index.html` dans un navigateur (Chrome, Firefox, Edge). Aucune installation ni serveur. On joue contre l'IA, ou on la regarde jouer contre elle-même.
* **Client du tournoi** : `python client_morpion.py 8` (8 = HMAX). Le programme demande le nom, l'IP et le port du serveur du prof (`./server N M TMO`, port 12345), exactement comme `client_example.c`.

## Fichiers
| Fichier | Rôle |
|---|---|
| `index.html`, `style.css`, `app.js` | Interface : grille, choix des joueurs, réglages de l'IA, détail de sa réflexion |
| `client_morpion.py` | Le client demandé, compatible avec `server.c` : protocole TCP, MinMax α-β, estimation, alarme |

Les deux utilisent le même algorithme.

## Protocole (client)
nom → `"N M TMO X|O"` → X commence → coups `"i j\n"` → le serveur relaie `"X at i j"` / `"O at i j"` → `"gameover cost = v"`.
Le client découpe les messages sur `\n` et ignore les `\0` envoyés par le C (`send(..., strlen+1)`).

## 1. La fonction d'estimation
On considère toutes les **fenêtres** : des segments de M cases alignées dans les 4 directions E, SE, S, SO.
* Une fenêtre qui contient à la fois des X et des O est **morte** : plus personne ne pourra y aligner M symboles.
* Une fenêtre qui ne contient que k symboles d'un seul joueur est une **chance de victoire** pour lui, de poids 4ᵏ.

`S = Σ poids(fenêtres de X) − Σ poids(fenêtres de O)`.
S est mise à jour à chaque coup en ne recalculant que les fenêtres qui contiennent la case jouée. Il n'est donc pas nécessaire de reparcourir toute la grille.

On tient ensuite compte du **joueur au trait** :
* s'il a déjà M−1 symboles dans une fenêtre libre, il gagne au coup suivant → ±0,95 ;
* si l'adversaire menace de gagner sur au moins 2 cases, on ne peut pas tout bloquer → ∓0,90 ;
* sinon, `0,8·tanh(S / échelle)` + un petit bonus de trait.

Le résultat reste dans ]−1, +1[. Les valeurs ±1 sont réservées aux vraies fins de partie.

## 2. L'alarme et l'approfondissement itératif
```
armer_alarme(TMO − marge)            # alarm() : SIGALRM via signal.setitimer
pour h = 1, 2, …, HMAX :
    MinMax α-β complet de profondeur h
    meilleur_coup ← résultat de la profondeur h   (exploré en premier à l'itération suivante)
quand SIGALRM arrive : le gestionnaire met alarme = True,
    minmax_ab lève TempsEcoule et on envoie meilleur_coup
```
* La marge (max(0,25 s ; 12 % de TMO)) couvre l'envoi réseau. Le temps écoulé depuis la réception du coup adverse est aussi déduit.
* Sous Windows, `SIGALRM` n'existe pas : un minuteur (`threading.Timer`) positionne le même drapeau `alarme`.
* Dans l'interface web, l'alarme est une heure limite vérifiée pendant la recherche. La carte « Approfondissement itératif » montre les profondeurs h = 1, 2, 3… et le moment où l'alarme a sonné.

## 3. Améliorations de MinMax α-β
* **Coups candidats** : seulement les cases vides proches (rayon 2) des pions déjà posés.
* **Coups forcés** : si on peut gagner tout de suite, on ne regarde que ce coup ; si l'adversaire menace de gagner, on ne regarde que les blocages.
* **Tri des coups** (attaque + défense), et le meilleur coup de l'itération précédente est exploré en premier. Les coupes α-β sont ainsi beaucoup plus nombreuses.
* Une victoire plus rapide vaut un peu plus (1 + 0,001·h).

## Tests
* Partie complète sur un serveur 7×7, M = 4, TMO = 2 s, entre deux clients : la partie va jusqu'au bout, le délai est respecté. Le client avec HMAX = 6 bat celui avec HMAX = 3.
* Sur une grille 3×3, l'IA contre elle-même fait toujours match nul, ce qui est le résultat attendu avec un jeu parfait.
