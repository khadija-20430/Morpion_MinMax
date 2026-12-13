# -*- coding: utf-8 -*-
"""
TP3 TPRO (TD4 - Exercice 6) : client Tic-Tac-Toe N x N pour le tournoi
Se connecte au serveur du prof (server.c, port 12345), comme client_example.c.

    python client_morpion.py 8        (HMAX = 8 ; nom, IP et port sont demandés)

Ce qui était demandé :
  1) une vraie fonction d'estimation (au lieu de valeurs aléatoires) ;
  2) le respect du délai TMO avec une ALARME (SIGALRM) et l'approfondissement
     itératif : MinMax alpha-bêta est relancé avec h = 1, 2, ... HMAX ; quand
     l'alarme sonne, on renvoie le meilleur coup de la dernière profondeur
     complètement explorée.

Protocole : le client envoie son nom ; le serveur répond "N M TMO X|O" ;
X commence ; un coup s'envoie sous la forme "i j\\n" ; le serveur transmet le
coup adverse "X at i j" / "O at i j" et termine par "gameover cost = v".
"""
import math
import signal
import socket
import sys
import threading
import time

N, M, tmo, HMAX = 7, 4, 5, 4
INFINI = 2.0          # les scores sont dans [-1.x, +1.x]
LARGEUR = 12          # nombre max de coups examinés par nœud
POIDS = []            # POIDS[k] = 4^k : fenêtre contenant k pions d'un seul joueur

# ---------------------------------------------------------------------------
#  ALARME : SIGALRM (Linux / macOS) ; minuteur à la place sous Windows
# ---------------------------------------------------------------------------
alarme = False
_minuteur = None


class TempsEcoule(Exception):
    pass


def gestionnaire_alarme(signum=None, frame=None):
    global alarme
    alarme = True


def armer_alarme(secondes):
    """Équivalent de alarm(secondes) : le processus reçoit SIGALRM."""
    global alarme, _minuteur
    alarme = False
    if hasattr(signal, "SIGALRM"):
        signal.signal(signal.SIGALRM, gestionnaire_alarme)
        signal.setitimer(signal.ITIMER_REAL, max(0.01, secondes))
    else:
        _minuteur = threading.Timer(max(0.01, secondes), gestionnaire_alarme)
        _minuteur.daemon = True
        _minuteur.start()


def desarmer_alarme():
    if hasattr(signal, "SIGALRM"):
        signal.setitimer(signal.ITIMER_REAL, 0)
    elif _minuteur is not None:
        _minuteur.cancel()


# ---------------------------------------------------------------------------
#  Configuration du jeu
#  Une « fenêtre » = M cases alignées (directions E, SE, S, SO). On compte les
#  X et les O de chaque fenêtre ; à chaque coup, seules les fenêtres qui
#  contiennent la case jouée changent.
# ---------------------------------------------------------------------------
class Conf:
    def __init__(self):
        self.mat = [" "] * (N * N)
        self.nb = 0
        self.pile = []
        self.fen = []
        for i in range(N):
            for j in range(N):
                for di, dj in ((0, 1), (1, 1), (1, 0), (1, -1)):
                    if 0 <= i + di * (M - 1) < N and 0 <= j + dj * (M - 1) < N:
                        self.fen.append([(i + di * r) * N + j + dj * r for r in range(M)])
        self.fen_case = [[] for _ in range(N * N)]
        for w, cases in enumerate(self.fen):
            for c in cases:
                self.fen_case[c].append(w)
        R = 2 if N > 3 else 1
        self.zone = [[a * N + b for a in range(max(0, i - R), min(N, i + R + 1))
                      for b in range(max(0, j - R), min(N, j + R + 1)) if (a, b) != (i, j)]
                     for i in range(N) for j in range(N)]
        self.cx = [0] * len(self.fen)          # nombre de X par fenêtre
        self.co = [0] * len(self.fen)          # nombre de O par fenêtre
        self.S = 0.0                           # Σ poids(fenêtres X) − Σ poids(fenêtres O)
        self.gagnes = {"X": 0, "O": 0}         # fenêtres complètes
        self.menaces = {"X": set(), "O": set()}  # fenêtres à M−1 pions sans adversaire
        self.voisins = [0] * (N * N)

    def contrib(self, w):
        x, o = self.cx[w], self.co[w]
        if o == 0 and x:
            return POIDS[x]
        if x == 0 and o:
            return -POIDS[o]
        return 0.0

    def maj_menace(self, w):
        x, o = self.cx[w], self.co[w]
        self.menaces["X"].discard(w)
        self.menaces["O"].discard(w)
        if x == M - 1 and o == 0:
            self.menaces["X"].add(w)
        elif o == M - 1 and x == 0:
            self.menaces["O"].add(w)

    def jouer(self, c, p):
        self.mat[c] = p
        self.nb += 1
        self.pile.append(c)
        cpt = self.cx if p == "X" else self.co
        for w in self.fen_case[c]:
            self.S -= self.contrib(w)
            cpt[w] += 1
            self.S += self.contrib(w)
            if cpt[w] == M:
                self.gagnes[p] += 1
            self.maj_menace(w)
        for v in self.zone[c]:
            self.voisins[v] += 1

    def annuler(self):
        c = self.pile.pop()
        p = self.mat[c]
        cpt = self.cx if p == "X" else self.co
        for w in self.fen_case[c]:
            if cpt[w] == M:
                self.gagnes[p] -= 1
            self.S -= self.contrib(w)
            cpt[w] -= 1
            self.S += self.contrib(w)
            self.maj_menace(w)
        for v in self.zone[c]:
            self.voisins[v] -= 1
        self.mat[c] = " "
        self.nb -= 1

    def cases_menace(self, p):
        """Cases vides où p aligne M symboles au prochain coup."""
        return {c for w in self.menaces[p] for c in self.fen[w] if self.mat[c] == " "}


# ---------------------------------------------------------------------------
#  Fonction d'estimation  (dans ]-1, +1[, positive = avantage X)
# ---------------------------------------------------------------------------
def estimation(c, trait):
    """- fenêtre avec des X et des O : morte ;
       - fenêtre avec k pions d'un seul joueur : chance de victoire de poids 4^k ;
       - S = Σ poids(fenêtres X) − Σ poids(fenêtres O).
       Selon le joueur au trait :
       - il a M−1 pions dans une fenêtre libre : il gagne au coup suivant -> ±0.95
       - l'adversaire menace sur au moins 2 cases : imparable          -> ∓0.90
       - sinon 0.8·tanh(S / échelle) + petit bonus de trait."""
    adv = "O" if trait == "X" else "X"
    signe = 1.0 if trait == "X" else -1.0
    if c.menaces[trait]:
        return 0.95 * signe
    if len(c.cases_menace(adv)) >= 2:
        return -0.90 * signe
    return 0.8 * math.tanh(c.S / (3.0 * POIDS[M - 1])) + 0.03 * signe


def valeur_coup(c, k, p):
    """Intérêt rapide d'un coup (attaque + défense), pour trier les coups."""
    moi, lui = (c.cx, c.co) if p == "X" else (c.co, c.cx)
    v = 0.0
    for w in c.fen_case[k]:
        if lui[w] == 0:
            v += POIDS[moi[w] + 1]
        if moi[w] == 0:
            v += 0.9 * POIDS[lui[w] + 1]
    return v


def gen_succ(c, p, largeur=None):
    """Coups candidats triés : gain immédiat, sinon blocage obligatoire,
    sinon cases vides proches (rayon 2) des pions déjà posés."""
    gagnants = c.cases_menace(p)
    if gagnants:
        return [min(gagnants)]
    blocages = c.cases_menace("O" if p == "X" else "X")
    if blocages:
        return sorted(blocages)
    if c.nb == 0:
        return [(N // 2) * N + N // 2]
    cand = [k for k in range(N * N) if c.mat[k] == " " and c.voisins[k] > 0]
    cand.sort(key=lambda k: valeur_coup(c, k, p), reverse=True)
    return cand[:largeur] if largeur else cand


# ---------------------------------------------------------------------------
#  MinMax alpha-bêta (même structure que minmax_ab du C)
# ---------------------------------------------------------------------------
noeuds = 0


def minmax_ab(c, trait, h, alpha, beta):
    global noeuds
    noeuds += 1
    if alarme:                                   # l'alarme a sonné : on abandonne
        raise TempsEcoule()
    if c.gagnes["X"]:
        return 1.0 + 0.001 * h                   # gagner vite vaut un peu plus
    if c.gagnes["O"]:
        return -1.0 - 0.001 * h
    if c.nb == N * N:
        return 0.0
    if h == 0:
        return estimation(c, trait)
    adv = "O" if trait == "X" else "X"
    score = alpha if trait == "X" else beta
    for k in gen_succ(c, trait, LARGEUR):
        c.jouer(k, trait)
        try:
            if trait == "X":
                score = max(score, minmax_ab(c, adv, h - 1, score, beta))
            else:
                score = min(score, minmax_ab(c, adv, h - 1, alpha, score))
        finally:
            c.annuler()
        if (trait == "X" and score >= beta) or (trait == "O" and score <= alpha):
            break                                # coupe bêta / alpha
    return score


def machinejoue(c, p, t_reception):
    """Approfondissement itératif sous alarme. Joue le coup et retourne (i, j, infos)."""
    global noeuds
    adv = "O" if p == "X" else "X"
    marge = max(0.25, 0.12 * tmo)                # temps pour l'envoi réseau
    ordre = gen_succ(c, p)
    coup, valeur, h_ok, sonne = ordre[0], 0.0, 0, False
    noeuds = 0
    t0 = time.time()
    if len(ordre) > 1:
        armer_alarme(tmo - marge - (time.time() - t_reception))
        try:
            for h in range(1, HMAX + 1):
                alpha, beta = -INFINI, INFINI
                best, meilleur = (-INFINI if p == "X" else INFINI), ordre[0]
                for k in ordre:                  # un MinMax complet de profondeur h
                    c.jouer(k, p)
                    try:
                        v = minmax_ab(c, adv, h - 1, alpha, beta)
                    finally:
                        c.annuler()
                    if (p == "X" and v > best) or (p == "O" and v < best):
                        best, meilleur = v, k
                        if p == "X":
                            alpha = max(alpha, v)
                        else:
                            beta = min(beta, v)
                coup, valeur, h_ok = meilleur, best, h
                ordre = [meilleur] + [k for k in ordre if k != meilleur]   # exploré en premier ensuite
                if abs(best) >= 1.0:
                    break
        except TempsEcoule:
            sonne = True                         # on garde la dernière profondeur complète
        finally:
            desarmer_alarme()
    c.jouer(coup, p)
    return coup // N, coup % N, (valeur, h_ok, noeuds, time.time() - t0, sonne)


# ---------------------------------------------------------------------------
#  Communication avec le serveur
# ---------------------------------------------------------------------------
class Lien:
    """Lecture ligne par ligne. Le serveur C envoie des chaînes terminées par
    '\\n' puis '\\0' : on découpe sur '\\n' et on retire les '\\0'."""
    def __init__(self, sock):
        self.sock, self.tampon = sock, b""

    def recevoir(self):
        while b"\n" not in self.tampon:
            morceau = self.sock.recv(1024)
            if not morceau:
                reste, self.tampon = self.tampon.replace(b"\0", b"").strip(), b""
                return reste.decode() if reste else None
            self.tampon += morceau
        ligne, self.tampon = self.tampon.split(b"\n", 1)
        ligne = ligne.replace(b"\0", b"").decode().strip()
        return ligne if ligne else self.recevoir()

    def envoyer(self, texte):
        self.sock.sendall(texte.encode() + b"\0")   # comme send(..., strlen+1) en C


def main():
    global N, M, tmo, HMAX, POIDS
    if len(sys.argv) > 1:
        HMAX = int(sys.argv[1])
    print("HMAX = %d" % HMAX)
    nom = input("Player name ? : ").strip() or "Joueur"
    ip = input("Server IP addr ? (127.0.0.1) : ").strip() or "127.0.0.1"
    port = int(input("Server Port Number ? (12345) : ").strip() or 12345)

    sock = socket.create_connection((ip, port))
    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    lien = Lien(sock)
    lien.envoyer(nom)

    p = lien.recevoir().split()                  # "N M TMO X|O"
    N, M, tmo, pl = int(p[0]), int(p[1]), int(p[2]), p[3]
    adv = "O" if pl == "X" else "X"
    POIDS = [0.0] + [4.0 ** k for k in range(1, M + 2)]
    print("param received: N=%d, M=%d, tmo=%d, pl=%s" % (N, M, tmo, pl))
    c = Conf()

    def jouer(t_rec):
        i, j, (v, h, nd, dt, sonne) = machinejoue(c, pl, t_rec)
        lien.envoyer("%d %d\n" % (i, j))
        print("my move : %s at %d %d  (valeur=%+.2f, profondeur=%d/%d, noeuds=%d, %.2fs%s)"
              % (pl, i, j, v, h, HMAX, nd, dt, ", ALARME" if sonne else ""))

    if pl == "X":                                # X commence
        jouer(time.time())
    while True:
        msg = lien.recevoir()                    # "O at i j" ou "gameover cost = v"
        t_rec = time.time()
        if msg is None or not msg.startswith(adv):
            print("fin de partie : %s" % msg)
            break
        _, _, i, j = msg.split()
        c.jouer(int(i) * N + int(j), adv)
        print("received opponent move: %s at %s %s" % (adv, i, j))
        if c.nb == N * N:
            continue
        jouer(t_rec)
    for i in range(N):
        print("".join("|" + c.mat[i * N + j] for j in range(N)) + "|")
    sock.close()


if __name__ == "__main__":
    main()
