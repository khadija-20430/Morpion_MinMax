/* ==========================================================================
   TP3 TPRO (TD4 – Exercice 6) : morpion N×N, MinMax α-β
   - fonction d'estimation basée sur les « fenêtres » de M cases
   - délai par coup respecté grâce à une alarme + approfondissement itératif
   Même algorithme que client_morpion.py (le client du tournoi).
   ========================================================================== */
"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("visible"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("visible"), 2600); }

const X = 1, O = -1, VIDE = 0;
const sym = (p) => (p === X ? "X" : "O");
const INFINI = 2;                 // les scores sont dans [−1,x ; +1,x]
const LARGEUR = 12;               // nombre max de coups examinés par nœud

let N = 7, M = 4;
let POIDS = [];                   // POIDS[k] = 4^k : fenêtre contenant k pions d'un seul joueur

/* ==========================================================================
   CONFIGURATION DU JEU
   Une « fenêtre » = M cases alignées (directions E, SE, S, SO).
   Pour chaque fenêtre on compte les X et les O ; ces compteurs sont mis à
   jour à chaque coup (seules les fenêtres qui contiennent la case jouée
   changent), donc estimation et test de fin de partie ne parcourent pas
   toute la grille.
   ========================================================================== */
class Conf {
  constructor() {
    this.mat = new Int8Array(N * N);
    this.nb = 0;
    this.pile = [];
    this.fen = [];                                    // liste des fenêtres (tableaux de cases)
    const D = [[0, 1], [1, 1], [1, 0], [1, -1]];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (const [di, dj] of D) {
      const ie = i + di * (M - 1), je = j + dj * (M - 1);
      if (ie >= 0 && ie < N && je >= 0 && je < N)
        this.fen.push(Array.from({ length: M }, (_, r) => (i + di * r) * N + (j + dj * r)));
    }
    this.fenCase = Array.from({ length: N * N }, () => []);
    this.fen.forEach((cases, w) => cases.forEach((c) => this.fenCase[c].push(w)));
    const R = N > 3 ? 2 : 1;                          // voisinage pour les coups candidats
    this.zone = Array.from({ length: N * N }, (_, c) => {
      const i = Math.floor(c / N), j = c % N, z = [];
      for (let a = Math.max(0, i - R); a <= Math.min(N - 1, i + R); a++)
        for (let b = Math.max(0, j - R); b <= Math.min(N - 1, j + R); b++) if (a !== i || b !== j) z.push(a * N + b);
      return z;
    });
    this.cx = new Int16Array(this.fen.length);       // nombre de X dans chaque fenêtre
    this.co = new Int16Array(this.fen.length);       // nombre de O dans chaque fenêtre
    this.S = 0;                                       // Σ poids(fenêtres de X) − Σ poids(fenêtres de O)
    this.gagnes = { [X]: 0, [O]: 0 };                 // fenêtres complètes (M alignés)
    this.menaces = { [X]: new Set(), [O]: new Set() };// fenêtres à M−1 pions sans adversaire
    this.voisins = new Int16Array(N * N);             // nombre de pions autour de chaque case
  }
  contrib(w) {
    const x = this.cx[w], o = this.co[w];
    return o === 0 && x ? POIDS[x] : x === 0 && o ? -POIDS[o] : 0;
  }
  majMenace(w) {
    const x = this.cx[w], o = this.co[w];
    this.menaces[X].delete(w); this.menaces[O].delete(w);
    if (x === M - 1 && o === 0) this.menaces[X].add(w);
    else if (o === M - 1 && x === 0) this.menaces[O].add(w);
  }
  jouer(c, p) {
    this.mat[c] = p; this.nb++; this.pile.push(c);
    const cpt = p === X ? this.cx : this.co;
    for (const w of this.fenCase[c]) {
      this.S -= this.contrib(w);
      cpt[w]++;
      this.S += this.contrib(w);
      if (cpt[w] === M) this.gagnes[p]++;
      this.majMenace(w);
    }
    for (const v of this.zone[c]) this.voisins[v]++;
  }
  annuler() {
    const c = this.pile.pop(), p = this.mat[c];
    const cpt = p === X ? this.cx : this.co;
    for (const w of this.fenCase[c]) {
      if (cpt[w] === M) this.gagnes[p]--;
      this.S -= this.contrib(w);
      cpt[w]--;
      this.S += this.contrib(w);
      this.majMenace(w);
    }
    for (const v of this.zone[c]) this.voisins[v]--;
    this.mat[c] = VIDE; this.nb--;
  }
  casesMenace(p) {                                    // cases vides où p aligne M au prochain coup
    const r = new Set();
    for (const w of this.menaces[p]) for (const c of this.fen[w]) if (this.mat[c] === VIDE) r.add(c);
    return r;
  }
  ligneGagnante() {
    for (let w = 0; w < this.fen.length; w++) if (this.cx[w] === M || this.co[w] === M) return this.fen[w];
    return null;
  }
}

/* ==========================================================================
   FONCTION D'ESTIMATION  (valeur dans ]−1, +1[, positive = avantage X)
   - fenêtre avec des X et des O : morte (plus personne ne peut y gagner) ;
   - fenêtre avec k pions d'un seul joueur : chance de victoire de poids 4^k ;
   - S = Σ poids(fenêtres de X) − Σ poids(fenêtres de O).
   On tient compte du joueur au trait :
   - il a déjà M−1 pions dans une fenêtre libre : il gagne au coup suivant → ±0,95 ;
   - l'adversaire menace de gagner sur au moins 2 cases : imparable → ∓0,90 ;
   - sinon 0,8·tanh(S / échelle) + petit bonus de trait.
   Les valeurs ±1 sont réservées aux vraies fins de partie.
   ========================================================================== */
function estimation(c, trait) {
  if (c.menaces[trait].size) return 0.95 * trait;
  if (c.casesMenace(-trait).size >= 2) return -0.9 * trait;
  return 0.8 * Math.tanh(c.S / (3 * POIDS[M - 1])) + 0.03 * trait;
}

/* ---- coups candidats, du plus prometteur au moins prometteur ---- */
function valeurCoup(c, k, p) {                        // attaque + défense (pour bien trier → plus de coupes α-β)
  const moi = p === X ? c.cx : c.co, lui = p === X ? c.co : c.cx;
  let v = 0;
  for (const w of c.fenCase[k]) {
    if (lui[w] === 0) v += POIDS[moi[w] + 1];
    if (moi[w] === 0) v += 0.9 * POIDS[lui[w] + 1];
  }
  return v;
}
function genSucc(c, p, largeur) {
  const gagnants = c.casesMenace(p);
  if (gagnants.size) return [Math.min(...gagnants)];   // on gagne tout de suite
  const blocages = c.casesMenace(-p);
  if (blocages.size) return [...blocages];             // on doit bloquer
  if (c.nb === 0) return [Math.floor(N / 2) * N + Math.floor(N / 2)];
  const cand = [];
  for (let k = 0; k < N * N; k++) if (c.mat[k] === VIDE && c.voisins[k] > 0) cand.push(k);
  const v = new Map(cand.map((k) => [k, valeurCoup(c, k, p)]));
  cand.sort((a, b) => v.get(b) - v.get(a));
  return largeur ? cand.slice(0, largeur) : cand;
}

/* ==========================================================================
   MINMAX α-β + ALARME
   L'« alarme » est l'heure limite fin : dès qu'elle est dépassée, minmax
   abandonne (exception) et on garde le meilleur coup de la dernière
   profondeur complètement explorée. C'est le rôle de SIGALRM dans le client.
   ========================================================================== */
const ALARME = Symbol("alarme");
let fin = 0, noeuds = 0;

function minmax(c, trait, h, alpha, beta) {
  noeuds++;
  if ((noeuds & 255) === 0 && performance.now() > fin) throw ALARME;   // l'alarme a sonné
  if (c.gagnes[X]) return 1 + 0.001 * h;              // gagner vite vaut un peu plus
  if (c.gagnes[O]) return -1 - 0.001 * h;
  if (c.nb === N * N) return 0;
  if (h === 0) return estimation(c, trait);
  let score = trait === X ? alpha : beta;
  for (const k of genSucc(c, trait, LARGEUR)) {
    c.jouer(k, trait);
    let v;
    try { v = trait === X ? minmax(c, O, h - 1, score, beta) : minmax(c, X, h - 1, alpha, score); }
    finally { c.annuler(); }
    if (trait === X) { if (v > score) score = v; if (score >= beta) break; }   // coupe β
    else { if (v < score) score = v; if (score <= alpha) break; }             // coupe α
  }
  return score;
}

// approfondissement itératif : h = 1, 2, … HMAX tant que l'alarme n'a pas sonné
function machineJoue(c, p, tmo, hmax) {
  const t0 = performance.now();
  fin = t0 + tmo * 1000 * 0.9;                        // petite marge de sécurité
  noeuds = 0;
  let ordre = genSucc(c, p, null);
  let coup = ordre[0], valeur = estimation(c, p), hAtteinte = 0, alarme = false;
  const iterations = [];
  if (ordre.length > 1) {
    try {
      for (let h = 1; h <= hmax; h++) {
        const ti = performance.now();
        let alpha = -INFINI, beta = INFINI, best = p === X ? -INFINI : INFINI, meilleur = ordre[0];
        for (const k of ordre) {                       // un MinMax complet de profondeur h
          c.jouer(k, p);
          let v;
          try { v = minmax(c, -p, h - 1, alpha, beta); } finally { c.annuler(); }
          if (p === X ? v > best : v < best) { best = v; meilleur = k; if (p === X) alpha = Math.max(alpha, v); else beta = Math.min(beta, v); }
        }
        coup = meilleur; valeur = best; hAtteinte = h;
        ordre = [meilleur, ...ordre.filter((k) => k !== meilleur)];   // meilleur coup exploré en premier
        iterations.push({ h, coup, valeur, noeuds, temps: performance.now() - ti });
        if (Math.abs(best) >= 1) break;               // victoire ou défaite forcée trouvée
      }
    } catch (e) {
      if (e !== ALARME) throw e;
      alarme = true;                                  // on garde le résultat de la dernière profondeur complète
    }
  }
  return { coup, valeur, hAtteinte, hmax, alarme, noeuds, temps: performance.now() - t0, iterations, joueur: p };
}

/* ====================== partie ====================== */
let conf = null, trait = X, finie = false, dernier = -1, partie = 0, derniereIA = null;
const joueurs = { [X]: "humain", [O]: "ia" };

function nouvellePartie() {
  N = Math.max(3, Math.min(19, +$("#inN").value || 7));
  M = Math.max(3, Math.min(N, +$("#inM").value || 4));
  $("#inN").value = N; $("#inM").value = M;
  POIDS = [0]; for (let k = 1; k <= M + 1; k++) POIDS.push(4 ** k);
  conf = new Conf(); trait = X; finie = false; dernier = -1; derniereIA = null; partie++;
  $("#statNM").textContent = `${N}×${N}`; $("#statM").textContent = M;
  construireGrille(); rendre(); rendreCartes();
  tour();
}

function construireGrille() {
  const g = $("#grille");
  g.style.gridTemplateColumns = `repeat(${N}, 1fr)`;
  g.style.gridTemplateRows = `repeat(${N}, 1fr)`;
  g.innerHTML = "";
  for (let k = 0; k < N * N; k++) {
    const b = document.createElement("button");
    b.className = "case"; b.dataset.k = k;
    b.style.fontSize = `calc(var(--taille) / ${N} * 0.55)`;
    g.appendChild(b);
  }
}

function rendre() {
  const ligne = finie ? conf.ligneGagnante() : null;
  $$("#grille .case").forEach((b) => {
    const k = +b.dataset.k, v = conf.mat[k];
    b.textContent = v === X ? "✕" : v === O ? "◯" : "";
    b.className = "case" + (v === X ? " x" : v === O ? " o" : "") + (k === dernier ? " dernier" : "") + (ligne && ligne.includes(k) ? " gagnante" : "");
    b.disabled = finie || v !== VIDE || joueurs[trait] !== "humain";
  });
  $("#statEstim").textContent = estimation(conf, trait).toFixed(2);
}

function statut(html, cls) { const s = $("#statut"); s.innerHTML = html; s.className = "statut " + (cls || ""); }

function jouerCoup(k) {
  conf.jouer(k, trait); dernier = k;
  if (conf.gagnes[trait]) {
    finie = true;
    const humainGagne = joueurs[trait] === "humain", deuxIA = joueurs[X] === joueurs[O];
    statut(`${sym(trait) === "X" ? "✕" : "◯"} ${sym(trait)} gagne !`, deuxIA ? "gagne" : humainGagne ? "gagne" : "perdu");
  } else if (conf.nb === N * N) {
    finie = true; statut("Match nul", "");
  } else trait = -trait;
  rendre();
}

async function tour() {
  const id = partie;
  while (!finie && id === partie) {
    if (joueurs[trait] === "humain") {
      statut(`À vous de jouer (${trait === X ? "✕ X" : "◯ O"})`);
      rendre();
      return;                                         // on attend le clic
    }
    statut(`<span class="reflexion-anim"></span> L'IA (${sym(trait)}) réfléchit… (au plus ${+$("#tmo").value} s)`);
    rendre();
    await pause(joueurs[-trait] === "ia" ? 250 : 40);   // laisse le navigateur afficher le statut
    if (id !== partie) return;
    const r = machineJoue(conf, trait, +$("#tmo").value, +$("#hmax").value);
    if (id !== partie) return;
    derniereIA = r;
    jouerCoup(r.coup);
    rendreCartes();
  }
}

$("#grille").addEventListener("click", (e) => {
  const b = e.target.closest(".case");
  if (!b || b.disabled || finie || joueurs[trait] !== "humain") return;
  jouerCoup(+b.dataset.k);
  tour();
});

/* ====================== cartes ====================== */
const nomCase = (k) => `(${Math.floor(k / N)}, ${k % N})`;
function rendreCartes() {
  const r = derniereIA;
  let a = `<header><h3><span class="puce bf"></span>Dernier coup de l'IA</h3><span class="cplx">MinMax α-β</span></header>`;
  let b = `<header><h3><span class="puce hk"></span>Approfondissement itératif</h3><span class="cplx">h = 1, 2, 3… jusqu'à l'alarme</span></header>`;
  if (!r) {
    a += `<p class="attente">L'IA n'a pas encore joué.</p>`;
    b += `<p class="attente">Les profondeurs explorées s'afficheront ici.</p>`;
  } else {
    a += `<div class="cout">${r.valeur >= 0 ? "+" : ""}${r.valeur.toFixed(2)}<small>valeur pour X du coup ${sym(r.joueur)} en ${nomCase(r.coup)}</small></div><dl>`;
    a += `<div><dt>Profondeur atteinte</dt><dd>${r.hAtteinte} / ${r.hmax}</dd></div>`;
    a += `<div><dt>Nœuds explorés</dt><dd>${r.noeuds.toLocaleString("fr-FR")}</dd></div>`;
    a += `<div><dt>Temps</dt><dd>${(r.temps / 1000).toFixed(2)} s</dd></div>`;
    a += `<div><dt>Alarme</dt><dd>${r.alarme ? "⏰ a sonné" : "non (fini avant)"}</dd></div></dl>`;
    b += `<div class="iter-defil"><table class="iter"><tr><th>h</th><th>meilleur coup</th><th>valeur</th><th>nœuds</th><th>temps</th></tr>`;
    for (const it of r.iterations)
      b += `<tr><td>${it.h}</td><td>${nomCase(it.coup)}</td><td>${it.valeur.toFixed(3)}</td><td>${it.noeuds.toLocaleString("fr-FR")}</td><td>${it.temps.toFixed(0)} ms</td></tr>`;
    if (r.alarme) b += `<tr class="alarme"><td colspan="5">⏰ Alarme pendant h = ${r.hAtteinte + 1} : on garde le coup de h = ${r.hAtteinte}.</td></tr>`;
    if (!r.iterations.length) b += `<tr class="alarme"><td colspan="5">Un seul coup possible (gain ou blocage forcé) : pas de recherche.</td></tr>`;
    b += `</table></div>`;
  }
  $("#carteCoup").innerHTML = a; $("#carteIter").innerHTML = b;
}

/* ====================== réglages ====================== */
$$("#presets button").forEach((b) => b.addEventListener("click", () => {
  $$("#presets button").forEach((x) => x.classList.toggle("actif", x === b));
  const [n, m] = b.dataset.p.split(","); $("#inN").value = n; $("#inM").value = m;
  nouvellePartie();
}));
["#inN", "#inM"].forEach((s) => $(s).addEventListener("change", () => { $$("#presets button").forEach((x) => x.classList.remove("actif")); nouvellePartie(); }));
$$(".bascule[data-joueur]").forEach((g) => g.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
  joueurs[+g.dataset.joueur] = b.dataset.val;
  g.querySelectorAll("button").forEach((x) => x.classList.toggle("actif", x === b));
  nouvellePartie();
})));
const majReglages = () => { $("#valTmo").textContent = $("#tmo").value + " s"; $("#valHmax").textContent = "h ≤ " + $("#hmax").value; };
$("#tmo").addEventListener("input", majReglages);
$("#hmax").addEventListener("input", majReglages);
$("#btnNouvelle").addEventListener("click", nouvellePartie);

majReglages();
nouvellePartie();
