/* Gestion section JSP — v1.25.0 (refonte · équipe des cours et disponibilités · envois en arrière-plan · espace Asso · espace Évaluation · étapes 1 à 4 : planning, soirée, présences, fiche de suivi, livret fédéral, APC, suivi des JSP, exports, statistiques, fin de saison)
 * Les données viennent des Google Sheets via trois API (planning, fiche de suivi, évaluation).
 * L'appareil garde une copie pour travailler hors réseau. Toute modification passe par une « file d'envoi » :
 * chaque opération porte une clé unique et le serveur l'exécute une seule fois, même renvoyée après une coupure. */
(function () {
  'use strict';
  const CFG = window.APPLI_CONFIG || {};
  const APP_V = '1.27.0'; // version de CE fichier, à garder égale à VERSION dans config.js
  const APIS = { planning: CFG.API_PLANNING, fiche: CFG.API_FICHE, eval: CFG.API_EVAL, hab: CFG.API_HAB, asso: CFG.API_ASSO };
  const STOCK = CFG.STOCK || 'appliJSP.v1'; // la copie de test garde ses données à part
  const ST = { VAL: 'Validé', ATT: 'En attente de validation', REV: 'À revoir', BROU: 'Brouillon' };
  const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const NIVEAUX_FICHE = ['JSP1', 'JSP2', 'JSP3', 'JSP4', 'JSP1+JSP2', 'JSP1+JSP3', 'JSP2+JSP3', 'JSP1+JSP2+JSP3'];
  const MAX_ONGLETS = 5, MAX_MAT = 100, NOTE_DEFAUT = 4, FIN_DEFAUT = '21:45';

  class ErreurReseau extends Error { }
  const app = document.getElementById('app');
  const couche = document.createElement('div'); couche.id = 'couche'; document.body.appendChild(couche);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12));
  const apiOk = m => !!APIS[m] && !/COLLER_ICI/.test(APIS[m]);

  /* ---------- État conservé sur l'appareil ---------- */
  let S = {};
  try { S = JSON.parse(localStorage.getItem(STOCK)) || {}; } catch (e) { S = {}; }
  S.outbox = S.outbox || []; S.refus = S.refus || [];
  S.filtres = Object.assign({ niveau: 'Tous', periode: 'avenir', mes: false }, S.filtres || {});
  // À l'ouverture : l'accueil « À faire », sauf si une soirée est en cours de saisie sur cet appareil
  let vue = S.vue === 'soiree' && S.soiree && S.soiree.onglets && S.soiree.onglets.some(o => !o.archive) ? 'soiree' : 'accueil', sousVue = 'soiree', enCours = false, horsLigne = !navigator.onLine, derniereErreur = '';
  let renduEnAttente = false, minuterie = null;
  let apercuU = null;                      // « Voir comme » un autre utilisateur : { id, nom, reel: état réel mis de côté }
  let charge = 0, tourneOn = false, tourneFin = null; // icône de chargement du bandeau
  const selection = new Set();
  let prep = null;                         // préparation d'une nouvelle soirée (non conservée)
  let matFiltre = { veh: '', q: '' }, archQ = '';

  function sauver() {
    // Appareil verrouillé sur une feuille : une synchro partie juste avant ne doit rien remettre derrière.
    if (S.em && S.em.verrou && !emCode) Object.keys(S).forEach(k => { if (['em', 'outbox', 'refus', 'filtres'].indexOf(k) < 0) delete S[k]; });
    try { localStorage.setItem(STOCK, JSON.stringify(apercuU ? apercuU.reel : S)); }
    catch (e) { // mémoire pleine : on garde au moins la file d'envoi et le code (les données se rechargeront à la prochaine synchro)
      try { localStorage.setItem(STOCK, JSON.stringify({ code: S.code, mode: S.mode, outbox: S.outbox, refus: S.refus.slice(0, 20), filtres: S.filtres, soiree: S.soiree, em: S.em })); toast('Mémoire de l\'appareil presque pleine : seuls les envois en attente et la soirée sont gardés.', true); }
      catch (e2) { toast('Mémoire de l\'appareil pleine : les données n\'ont pas pu être gardées.', true); } }
    bgMiroir();
  }
  function sauverBientot() { clearTimeout(minuterie); minuterie = setTimeout(sauver, 300); }
  window.addEventListener('pagehide', sauver);

  /* ---------- Réseau ---------- */
  async function appel(action, extra, module, delai) {
    const url = APIS[module || 'planning'];
    if (!apiOk(module || 'planning')) throw new ErreurReseau('Adresse de l\'API « ' + (module || 'planning') + ' » non réglée (config.js).');
    if (apercuU && !(extra && extra.comme) && !/^(fiche\.lire|espacejsp\.apercu|memo\.liste|memo\.encadrants|memo\.ouvrir|sante|export\.[a-z]+)$/.test(action)) throw new Error('👁 Aperçu de ' + apercuU.nom + ' : lecture seule.');
    if (CFG.TEST && (module || 'planning') !== 'asso' && !/^(sync|espace\.sync|eval\.sync|eval\.etat|fiche\.lire|espacejsp\.apercu|memo\.(liste|encadrants|ouvrir)|sante|export\.[a-z]+)$/.test(action)) throw new Error('🧪 Copie de test : seul l\'espace Asso enregistre.');
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), delai || 45000);
    charge++; majTourne();
    try {
      const r = await fetch(url, { method: 'POST', redirect: 'follow', signal: ctl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: action, code: S.code }, extra || {})) });
      const txt = await r.text();
      try { return JSON.parse(txt); } catch (e) { throw new ErreurReseau('Réponse inattendue du serveur.'); }
    } catch (e) {
      if (e instanceof ErreurReseau) throw e;
      throw new ErreurReseau(e && e.name === 'AbortError' ? 'Le serveur ne répond pas.' : 'Pas de réseau.');
    } finally { clearTimeout(t); charge = Math.max(0, charge - 1); majTourne(); }
  }
  /** Les deux flèches du bandeau tournent tant qu'un échange avec les Sheets est en cours (+ une demi-seconde pour être vues). */
  function majTourne() {
    if (charge > 0 || enCours) { clearTimeout(tourneFin); tourneFin = null; tourneOn = true; }
    else if (tourneOn && !tourneFin) tourneFin = setTimeout(() => { tourneFin = null; if (!(charge > 0 || enCours)) { tourneOn = false; majTourne(); } }, 500);
    const el = document.getElementById('tourne'); if (el) el.classList.toggle('actif', tourneOn);
  }
  const ICO_TOURNE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>';
  /** Bandeau rouge : titre à gauche, icône de chargement et logo de la section à droite. */
  /* v1.26 : bandeau illustré (saison, moment de la journée, jour spécial), sauf Mes cours et si on l'a coupé dans Plus ▸ Apparence */
  const CLE_BANDEAU = 'appliJSP.bandeau';
  const bandeauOn = () => { try { return localStorage.getItem(CLE_BANDEAU) !== 'non'; } catch (e) { return true; } };
  function sceneEntete(cls) {
    if (!window.BANDEAU || !bandeauOn() || cls === 'mc') return '';
    try {
      const c = BANDEAU.contexte(new Date(), S.data && S.data.cours), w = Math.min(document.documentElement.clientWidth || 390, 1400);
      return { ciel: BANDEAU.ciel(c.saison, c.moment), svg: BANDEAU.scene(c.saison, c.moment, c.special, w, 'e').replace('<svg class="b-scene"', '<svg class="b-scene" style="--dt:' + BANDEAU.dt() + '"') };
    } catch (e) { return ''; }
  }
  function entete(titre, sous, extra, cls) {
    const bas = extra && extra.indexOf('class="bascule"') >= 0; // v1.18 : la bascule Section | Mes cours passe sous le titre
    const sc = sceneEntete(cls);
    return '<header class="entete' + (cls ? ' ' + cls : '') + (sc ? ' scene" style="--ciel:' + sc.ciel : '') + '">' + (sc ? '<div class="ent-scene">' + sc.svg + '</div>' : '') + '<div class="ent-t"><h1>' + esc(titre) + '</h1>' + (bas ? '<div class="sous ligne-b">' + extra + '<span>' + esc(sous) + '</span></div>' : '<div class="sous">' + esc(sous) + '</div>') + '</div>' + (bas ? '' : extra || '') +
      '<button class="tourne' + (tourneOn ? ' actif' : '') + '" id="tourne" data-act="actualiser" aria-label="Actualiser" title="Actualiser">' + ICO_TOURNE + '</button>' +
      '<img class="ent-logo" src="icons/logo-connexion.png" alt="JSP UT Truchtersheim"></header>';
  }

  function ongletParId(id) { return S.soiree && S.soiree.onglets ? S.soiree.onglets.find(o => o.id === id) : null; }

  function appliquer(rep, op) {
    const m = op ? op.module || 'planning' : 'planning', meta = (op && op.meta) || {};
    if (m === 'asso') { if (rep.data) aPoser(rep.data); if (op) reuNotesRecues(op); return; }
    if (m === 'hab') { if (rep.data) S.dataH = Object.assign({ version: S.dataH ? S.dataH.version : '' }, rep.data); return; }
    if (m === 'fiche') {
      if (op.action === 'fiche.archiver' && rep.id) { const o = ongletParId(meta.onglet); if (o) { o.archive = { id: rep.id, quand: new Date().toISOString() }; if (o.archiveEnAttente === op.cle) o.archiveEnAttente = null; if (o.erreurAuto) delete o.erreurAuto['fiche|']; } }
      return;
    }
    if (m === 'eval') {
      if (/^eval\./.test(op.action)) { appliquerEval(rep, op); return; }
      if (op.action === 'seance.livret') livretEnvoye(op, rep);
      if (op.action === 'carnet.question' && rep.carnetQuestions && S.dataE) S.dataE.carnetQuestions = rep.carnetQuestions;
      if (op.action === 'quiz.enregistrer' && rep.quizEdition && S.dataE) S.dataE.quizEdition = rep.quizEdition;
      if (S.espace && op.action === 'espace.quizsuivi' && S.espace.quizSuivi) { const q = S.espace.quizSuivi.find(x => x.id === op.donnees.id); if (q) { q.fait = { score: rep.score, total: rep.total, le: new Date().toISOString(), reponses: op.donnees.reponses }; delete q.envoi; } }
      if (op.action === 'carnet.lu' && S.dataE && S.dataE.carnet) { const c = new Set(op.donnees.ids); Object.keys(S.dataE.carnet).forEach(k => S.dataE.carnet[k].forEach(e => { if (c.has(e.id)) e.lu = true; })); }
      if (op.action === 'jsp.effacer' && rep.noms && rep.noms.length && apiOk('fiche')) ajouterOp('jsp.effacer', { noms: rep.noms }, 'Effacement d\'un JSP dans les fiches de suivi', 'fiche');
      if (op.action === 'livret.reporter' && S.dataE && S.dataE.report) { const c = new Set(op.donnees.cles); S.dataE.report = S.dataE.report.filter(l => !l.cles.some(k => c.has(k))); }
      if (op.action === 'seance.presences') { const o = ongletParId(meta.onglet), p = o && o.p[meta.niveau]; if (p && p.enAttente === op.cle) { p.enAttente = null; p.envoye = new Date().toISOString(); } if (o && o.erreurAuto) delete o.erreurAuto['pres|' + meta.niveau]; }
      if (op.action === 'seance.livret') { const o = ongletParId(meta.onglet); if (o && o.erreurAuto) delete o.erreurAuto['livret|' + meta.niveau]; }
      if (S.espace && op.action === 'espace.carnet' && rep.id && meta.tmp) { const e = (S.espace.carnet || []).find(x => x.id === meta.tmp); if (e) { e.id = rep.id; delete e.cle; } }
      if (S.espace && op.action === 'espace.echange' && S.espace.habillement && S.espace.habillement.demandes) { const d = S.espace.habillement.demandes.find(x => x.cle === op.cle); if (d) { d.n = rep.n || ''; d.statut = 'Nouvelle'; delete d.cle; } }
      return;
    }
    if (!S.data) return;
    if (rep.cours) S.data.cours = rep.cours;
    if (rep.leaders) S.data.leaders = rep.leaders;
    if (rep.banque && S.dataE) S.dataE.quizBanque = rep.banque;
    if (op && op.action === 'quiz.importer' && rep.erreurs && rep.erreurs.length) setTimeout(() => ouvrirPanneau('<h2>Lignes à corriger</h2><p class="petit">Corrige-les dans l\'onglet « Import quiz », puis touche à nouveau « Intégrer ».</p>' + rep.erreurs.map(x => '<div class="petit">• ' + esc(x) + '</div>').join('') + '<div class="btns"><button class="btn principal" data-act="fermer">OK</button></div>'), 300);
    if (op && op.action === 'prep.enregistrer') prepEnregistree(op);
    if (rep.notifs) { S.data.notifs = rep.notifs; S.notifsSuppr = (S.notifsSuppr || []).filter(id => rep.notifs.some(n => n.id === id)); }
    if (rep.delegations) S.data.delegations = rep.delegations;
    if (rep.afaireMasque) S.data.afaireMasque = rep.afaireMasque;
    if (typeof rep.agenda === 'boolean') S.data.user.agenda = rep.agenda;
    if (rep.personnes) S.data.personnes = rep.personnes;
    if (rep.user) Object.assign(S.data.user, rep.user);
    if (rep.utilisateurs) {
      S.data.utilisateurs = rep.utilisateurs;
      const soi = rep.utilisateurs.find(x => x.id === S.data.user.id);
      if (soi && soi.code && soi.code !== S.code) S.code = soi.code; // mon propre code vient d'être changé
    }
  }

  function refusSurOnglet(op) {
    const meta = op.meta || {}, o = ongletParId(meta.onglet);
    if (!o) return;
    if (op.action === 'fiche.archiver') o.archiveEnAttente = null;
    if (op.action === 'seance.presences' && o.p[meta.niveau]) { o.p[meta.niveau].enAttente = null; o.p[meta.niveau].modifie = true; }
    if (op.action === 'seance.livret' && o.l && o.l[meta.niveau]) o.l[meta.niveau].enAttente = null;
    if (meta.auto && o.sig) delete o.sig[meta.auto + '|' + (meta.niveau || '')];
    if (meta.auto) { o.erreurAuto = o.erreurAuto || {}; o.erreurAuto[meta.auto + '|' + (meta.niveau || '')] = (S.refus[0] && S.refus[0].op === op ? S.refus[0].erreur : '') || 'refusé par le serveur'; }
  }

  async function synchroniser() {
    if (!S.code) return;
    if (apercuU) return chargerApercuU(apercuU.id, apercuU.nom, true);
    if (S.mode === 'jsp') {
      if (S.outbox.length) return traiterFile();
      const pAg = agjSync(); // v1.26 : assemblée générale (API asso)
      try { const t0 = Date.now(), r = await appel('espace.sync', null, 'eval'); notePerf('eval', t0, r); horsLigne = false; if (r.auth === false) return deconnexionForcee(); if (r.ok) { S.espace = r; majNotifsEspace(); S.derniereSync = new Date().toISOString(); derniereErreur = ''; sauver(); } else derniereErreur = r.erreur || ''; }
      catch (e) { horsLigne = true; }
      await pAg; rendreFond(); return;
    }
    if (S.mode === 'asso') { // bureau de l'association sans accès au reste de l'appli
      if (S.outbox.length) return traiterFile();
      try { const ra = await appel('sync', null, 'asso'); horsLigne = false; if (ra.auth === false || ra.bureau === false) return deconnexionForcee(); if (ra.ok) { S.dataA = ra; S.derniereSync = new Date().toISOString(); derniereErreur = ''; sauver(); } else derniereErreur = ra.erreur || ''; }
      catch (e) { horsLigne = true; }
      rendreFond(); return;
    }
    if (S.outbox.length) return traiterFile();
    try {
      // v1.18 : les 4 modules sont interrogés en même temps (le planning n'est plus attendu avant les autres)
      const T0 = Date.now(), autresMods = [['fiche', 'dataF'], ['eval', 'dataE'], ['hab', 'dataH']].filter(x => apiOk(x[0]) && (x[0] !== 'hab' || (S.data ? peut('habillement') : false)));
      const enParallele = !!S.data, lancer = () => autresMods.map(x => { const t0 = Date.now(); return appel('sync', null, x[0]).then(r => { notePerf(x[0], t0, r); return [x, r]; }, () => [x, null]); });
      const pAutres = enParallele ? lancer() : null;
      const t0p = Date.now();
      const rep = await appel('sync', CFG.TEST ? null : { appareil: { v: APP_V, attente: S.outbox.length, ancien: S.outbox.length ? S.outbox[0].cree : '', ua: (navigator.userAgent.match(/(iPhone|iPad|Android[^;)]*|Windows|Mac OS X)/) || [''])[0] } });
      horsLigne = false;
      if (rep.auth === false) return deconnexionForcee();
      if (!rep.ok) { derniereErreur = rep.erreur || 'Erreur du serveur.'; majEtat(); return; }
      notePerf('planning', t0p, rep);
      S.data = rep; derniereErreur = ''; assoSync();
      let autres = await Promise.all(pAutres || lancer());
      if (!enParallele && apiOk('hab') && peut('habillement') && !autres.some(a => a[0][0] === 'hab')) { const t0 = Date.now(); const rh = await appel('sync', null, 'hab').catch(() => null); notePerf('hab', t0, rh); autres = autres.concat([[['hab', 'dataH'], rh]]); }
      if (S.data && !peut('habillement')) autres = autres.filter(a => a[0][0] !== 'hab');
      autres.forEach(([x, r]) => {
        if (r && r.ok) S[x[1]] = r;
        else if (r && r.auth === false) { } // code tout juste créé ou changé : ces modules le reconnaissent sous une minute
        else if (r) derniereErreur = 'Module ' + (x[0] === 'fiche' ? 'fiche de suivi' : x[0] === 'hab' ? 'habillement' : 'évaluation') + ' : ' + r.erreur;
      });
      S.derniereSync = new Date().toISOString(); S.perfTotal = Date.now() - T0;
      sauver(); rendreFond();
      migrerCarnetVu();
    } catch (e) { horsLigne = true; derniereErreur = e.message; majEtat(); }
  }

  /** v1.25 : une file par module (planning, fiche, évaluation, habillement, association), envoyées en même temps.
   *  Dans chaque module, les opérations partent dans l'ordre, groupées par lots de 20 (un seul appel au lieu de 20).
   *  Un module injoignable ne retient plus les autres. Chaque opération garde sa clé : rejouée, elle n'est jamais exécutée deux fois. */
  const enVol = new Set(); let autoSeul = true, syncApresAuto = 0; // synchro complète reportée : on quitte la soirée, ou 1 min 30 sans saisie
  const LOT_MAX = 20, sansLot = {};
  const modDe = o => o.module || 'planning';
  const libMod = m => m === 'fiche' ? 'fiche' : m === 'hab' ? 'habillement' : m === 'asso' ? 'association' : m === 'eval' ? 'présences' : 'planning';
  async function traiterFile() {
    if (enCours || !S.code || apercuU) return;
    enCours = true; majEtat();
    let stop = false;
    try {
      for (let tour = 0; tour < 100 && S.outbox.length && !stop; tour++) {
        const mods = [...new Set(S.outbox.map(modDe))];
        const res = await Promise.all(mods.map(envoyerModule));
        if (res.indexOf('auth') >= 0) { enCours = false; enVol.clear(); deconnexionForcee(); return; }
        if (res.every(r => r === 'stop')) stop = true;
      }
    } finally { enCours = false; enVol.clear(); }
    // Après un enregistrement automatique seul, pas de synchro complète (elle redessinerait l'écran pendant la saisie) : la synchro régulière suit.
    if (!S.outbox.length && !horsLigne && !autoSeul) await synchroniser(); else { if (autoSeul) { syncApresAuto = Date.now(); } majEtat(); majEtatsAuto(); }
    autoSeul = true; bgMiroir();
  }
  /** Envoie la tête de file d'un module (un lot, ou une opération seule). Rend 'ok', 'stop' (réseau, serveur occupé) ou 'auth'. */
  async function envoyerModule(m) {
    const lot = S.outbox.filter(o => modDe(o) === m).slice(0, S.mode === 'jsp' || sansLot[m] ? 1 : LOT_MAX); if (!lot.length) return 'stop';
    lot.forEach(o => enVol.add(o.cle)); majEtatsAuto();
    let reps;
    try {
      if (lot.length === 1) reps = [await appel(lot[0].action, Object.assign({ cle: lot[0].cle }, lot[0].donnees), m)];
      else {
        const r = await appel('lot', { ops: lot.map(o => Object.assign({}, o.donnees, { cle: o.cle, action: o.action })) }, m, 120000);
        if (!r.ok && /Action inconnue : lot/.test(r.erreur || '')) { sansLot[m] = 1; lot.forEach(o => enVol.delete(o.cle)); return 'ok'; } // API pas encore mise à jour : une par une
        if (!r.ok) reps = [r];
        else { reps = r.res || []; const commun = Object.assign({}, r); delete commun.res; delete commun.ok; delete commun.ms; if (reps.length) reps[reps.length - 1] = Object.assign(commun, reps[reps.length - 1]); }
      }
    } catch (e) { horsLigne = true; derniereErreur = e.message; lot.forEach(o => { o.essais = (o.essais || 0) + 1; enVol.delete(o.cle); }); sauver(); majEtatsAuto(); return 'stop'; }
    horsLigne = false;
    let etat = 'ok';
    for (let i = 0; i < lot.length; i++) {
      const op = lot[i], rep = reps[i]; enVol.delete(op.cle);
      if (!rep) { etat = etat === 'ok' && i ? 'ok' : 'stop'; continue; } // lot interrompu (serveur occupé) : la suite repart au tour suivant
      if (!(op.meta && op.meta.auto)) autoSeul = false;
      if (rep.auth === false && (S.mode === 'jsp' || S.mode === 'asso')) return 'auth';
      if (rep.auth === false && m !== 'planning') { derniereErreur = 'Code pas encore reconnu par le module ' + libMod(m) + ', nouvel essai dans un instant'; etat = 'stop'; break; }
      if (rep.auth === false) return 'auth';
      if (!rep.ok && /occupé/i.test(rep.erreur || '')) { derniereErreur = rep.erreur; etat = 'stop'; break; }
      S.outbox = S.outbox.filter(o => o.cle !== op.cle);
      traiterReponse(op, rep);
    }
    lot.forEach(o => enVol.delete(o.cle));
    return etat;
  }
  function traiterReponse(op, rep) {
    if (rep.ok) {
      appliquer(rep, op);
      const av = rep.avertissements && rep.avertissements.length ? '\n⚠️ ' + rep.avertissements.join('\n⚠️ ') : '';
      if (rep.message && !rep.deja && !(op.meta && op.meta.auto)) toast(rep.message + av);
      else if (av) toast(av.trim());
      relancerAuto(op);
    } else {
      S.refus.unshift({ quand: new Date().toISOString(), libelle: op.libelle, erreur: rep.erreur, op: op });
      refusSurOnglet(op);
      relancerAuto(op);
      toast('Refusé : ' + rep.erreur, true);
    }
    sauver(); if (op.meta && op.meta.auto) { majEtat(); majEtatsAuto(); } else rendreFond();
  }

  /* ---------- v1.25 : envoi quand l'appli est fermée ou en arrière-plan ----------
   * Une copie de la file d'envoi est rangée dans la base de l'appareil (IndexedDB), lisible par le « service worker ».
   * Android (Chrome) : l'envoi reprend tout seul dès que le réseau revient, même appli fermée (Background Sync).
   * iPhone : au moment où l'appli passe en arrière-plan, les envois partent tout de suite (keepalive).
   * Au retour dans l'appli, ce qui est déjà parti est retiré de la file : grâce aux clés, rien n'est fait deux fois. */
  const BG_BASE = 'appli-jsp-envois', BG_CLE = STOCK;
  function bgOuvrir() { return new Promise((ok, ko) => { if (!window.indexedDB) return ko(new Error('pas d\'IndexedDB')); const r = indexedDB.open(BG_BASE, 1); r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains('file')) db.createObjectStore('file'); if (!db.objectStoreNames.contains('faits')) db.createObjectStore('faits'); }; r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); }); }
  async function bgEcrire(store, cle, val) { const db = await bgOuvrir(); return new Promise((ok, ko) => { const tx = db.transaction(store, 'readwrite'); if (val === undefined) tx.objectStore(store).delete(cle); else tx.objectStore(store).put(val, cle); tx.oncomplete = () => { db.close(); ok(); }; tx.onerror = () => { db.close(); ko(tx.error); }; }); }
  async function bgLire(store, cle) { const db = await bgOuvrir(); return new Promise((ok, ko) => { const tx = db.transaction(store, 'readonly'), r = tx.objectStore(store).get(cle); r.onsuccess = () => { db.close(); ok(r.result); }; r.onerror = () => { db.close(); ko(r.error); }; }); }
  let bgMin = null;
  function bgMiroir(tout) { clearTimeout(bgMin); bgMin = setTimeout(() => bgMiroirMaintenant(), tout ? 0 : 400); }
  function bgMiroirMaintenant() {
    if (apercuU || CFG.TEST) return Promise.resolve();
    const file = S.code ? S.outbox.map(o => ({ cle: o.cle, action: o.action, donnees: o.donnees, module: modDe(o) })) : [];
    return bgEcrire('file', BG_CLE, { code: S.code || '', jsp: S.mode === 'jsp', apis: APIS, file: file, le: Date.now() }).catch(() => { });
  }
  /** Ce que le service worker a déjà envoyé pendant que l'appli était fermée : retiré de la file, résultats appliqués. */
  async function bgRecuperer() {
    let faits; try { faits = await bgLire('faits', BG_CLE); } catch (e) { return; }
    if (!faits || !faits.liste || !faits.liste.length) return;
    try { await bgEcrire('faits', BG_CLE, undefined); } catch (e) { }
    let n = 0;
    faits.liste.forEach(f => {
      const op = S.outbox.find(o => o.cle === f.cle); if (!op || enVol.has(op.cle)) return;
      if (f.rep && f.rep.auth === false) return; // à renvoyer par l'appli
      S.outbox = S.outbox.filter(o => o.cle !== op.cle); n++;
      if (f.rep) traiterReponse(op, Object.assign({ deja: true }, f.rep));
    });
    if (n) { sauver(); majEtat(); bgMiroir(); if (!S.outbox.length) synchroniser(); }
  }
  /** L'appli passe en arrière-plan : envoi immédiat (iPhone) et demande d'envoi différé (Android). */
  function bgPartir() {
    if (!S.code || apercuU || CFG.TEST || !S.outbox.length) return;
    bgMiroirMaintenant().then(() => {
      if (swReg && swReg.sync && swReg.sync.register) swReg.sync.register('envois').catch(() => { });
    });
    if (!(swReg && swReg.sync)) { // pas de Background Sync (iPhone) : on envoie tout de suite, la page peut se fermer pendant ce temps
      const mods = [...new Set(S.outbox.filter(o => !enVol.has(o.cle)).map(modDe))];
      mods.forEach(m => {
        const lot = S.outbox.filter(o => modDe(o) === m && !enVol.has(o.cle)).slice(0, LOT_MAX), corps = S.mode === 'jsp' || lot.length === 1 ? Object.assign({ action: lot[0].action, code: S.code, cle: lot[0].cle }, lot[0].donnees) : { action: 'lot', code: S.code, ops: lot.map(o => Object.assign({}, o.donnees, { cle: o.cle, action: o.action })) };
        const txt = JSON.stringify(corps); if (txt.length > 60000 || !apiOk(m)) return; // limite des envois « keepalive »
        try { fetch(APIS[m], { method: 'POST', body: txt, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, keepalive: true, redirect: 'follow' }).catch(() => { }); } catch (e) { }
      });
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { sauver(); bgPartir(); } else bgRecuperer(); });
  window.addEventListener('pagehide', () => bgPartir());
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.t === 'envoyes') bgRecuperer(); });

  function ajouterOp(action, donnees, libelle, module, meta) {
    if (apercuU) { toast('👁 Aperçu de ' + apercuU.nom + ' : lecture seule, rien n\'est enregistré.', true); rendre(); return null; }
    if (CFG.TEST && module !== 'asso') { toast('🧪 Copie de test : seul l\'espace Asso enregistre. Rien n\'a été modifié.', true); rendre(); return null; }
    const op = { cle: uuid(), action: action, donnees: donnees, libelle: libelle, module: module || 'planning', meta: meta || null, cree: new Date().toISOString() };
    S.outbox.push(op);
    sauver(); rendre(); traiterFile();
    return op.cle;
  }

  /* ---------- « Voir comme » un autre utilisateur (responsable pédagogique) ----------
   * Les 4 API renvoient la synchro telle que la reçoit cette personne. Tout reste en lecture seule :
   * aucune opération n'est mise en file, et l'état réel de l'appareil est mis de côté puis rendu tel quel en quittant. */
  async function chargerApercuU(id, nom, rafraichir) {
    const modules = [['fiche', 'dataF'], ['eval', 'dataE'], ['hab', 'dataH']];
    let rep;
    try { rep = await appel('sync', { comme: id }); }
    catch (e) { horsLigne = true; if (!rafraichir) toast(e.message + ' L\'aperçu demande du réseau.', true); majEtat(); return; }
    horsLigne = false;
    if (!rep.ok || !rep.apercu) { toast(rep.ok ? 'API planning pas à jour (1.6.0 attendue) : aperçu impossible.' : rep.erreur, true); majEtat(); return; }
    const roles = rep.user.roles, manque = [], neuf = { data: rep };
    const r2 = await Promise.all(modules.filter(x => apiOk(x[0]) && (x[0] !== 'hab' || roles.indexOf('HAB') >= 0 || roles.indexOf('PEDA') >= 0))
      .map(x => appel('sync', { comme: id }, x[0]).then(r => [x, r], () => [x, null])));
    r2.forEach(([x, r]) => { if (r && r.ok && r.apercu) neuf[x[1]] = r; else manque.push(NOM_MODULE[x[0]]); });
    if (!apercuU) {
      const reel = S;
      S = { code: reel.code, outbox: [], refus: [], filtres: Object.assign({}, reel.filtres), carnetMigre: true, notifsSuppr: [], derniereSync: new Date().toISOString() };
      apercuU = { id: id, nom: nom, reel: reel };
      vue = 'accueil'; jspVue = 'liste';
    }
    S.data = neuf.data; S.dataF = neuf.dataF; S.dataE = neuf.dataE; S.dataH = neuf.dataH; S.derniereSync = new Date().toISOString();
    derniereErreur = manque.length ? 'Aperçu sans : ' + manque.join(', ') + ' (API pas à jour ou indisponible)' : '';
    fermerPanneau(); rendre(); if (!rafraichir) window.scrollTo(0, 0);
  }
  function quitterApercuU() {
    if (!apercuU) return;
    S = apercuU.reel; apercuU = null; derniereErreur = '';
    vue = S.vue = 'profil'; jspVue = 'liste'; fermerPanneau(); sauver(); rendre(); window.scrollTo(0, 0);
    synchroniser();
  }

  /** Règle d'un code choisi (le serveur la revérifie, avec l'unicité et le nom). '' = acceptable. */
  function regleCode(c) {
    if (!/^[A-Z0-9]+$/.test(c)) return 'Uniquement des lettres sans accent et des chiffres.';
    if (c.length < 6 || c.length > 20) return 'Le code doit faire entre 6 et 20 caractères.';
    if (!/[A-Z]/.test(c) || !/[0-9]/.test(c)) return 'Mets au moins une lettre et au moins un chiffre.';
    if (new Set(c.split('')).size < 4) return 'Code trop simple : utilise au moins 4 caractères différents.';
    if (['AZERTY', 'QWERTY', 'PASSWORD', 'MOTDEPASSE', 'ABCDEF', '123456', '234567', '345678', '456789', '987654', '654321', '000000', '111111'].some(x => c.indexOf(x) >= 0)) return 'Code trop facile à deviner, choisis-en un autre.';
    return '';
  }

  /* ---------- Connexion ---------- */
  async function connexion(code) {
    const propre = String(code || '').trim().toUpperCase().replace(/[\s-]/g, '');
    if (propre.length < 6) return 'Le code fait au moins 6 caractères.';
    const ancien = S.code; S.code = propre;
    try {
      const rep = await appel('sync');
      if (!rep.ok && rep.auth === false && apiOk('eval')) {
        const rj = await appel('espace.sync', null, 'eval');
        if (rj.ok) { S.mode = 'jsp'; S.espace = rj; majNotifsEspace(); S.data = null; S.derniereSync = new Date().toISOString(); horsLigne = false; derniereErreur = ''; espaceVue = 'accueil'; sauver(); rendre(); agjSync().then(() => { if (S.mode === 'jsp' && S.jspAg) rendre(); }); return null; }
      }
      if (!rep.ok && rep.auth === false && apiOk('asso')) {
        const ra = await appel('sync', null, 'asso');
        if (ra.ok && ra.moi && String(ra.moi.mid || '').slice(0, 2) === 'A:') { S.mode = 'asso'; S.dataA = ra; S.data = null; delete S.espace; S.asoVue = 'accueil'; S.asoOuvre = null; S.derniereSync = new Date().toISOString(); horsLigne = false; derniereErreur = ''; sauver(); rendre(); return null; }
      }
      if (!rep.ok) { S.code = ancien; return rep.erreur || 'Code refusé.'; }
      delete S.mode; delete S.espace; delete S.dataA; delete S.dataR; delete S.dataAg; delete S.jspAg; delete S.dataConf; delete S.assoNon;
      S.data = rep; S.derniereSync = new Date().toISOString(); horsLigne = false; derniereErreur = '';
      vue = S.vue = 'accueil'; sauver(); rendre();
      if (S.outbox.length) traiterFile(); else synchroniser();
      return null;
    } catch (e) { S.code = ancien; return e.message + ' La première connexion doit se faire avec du réseau.'; }
  }

  function deconnexion() {
    const nonArch = S.soiree && S.soiree.onglets ? S.soiree.onglets.filter(o => !o.archive).length : 0;
    const msg = (S.outbox.length ? S.outbox.length + ' envoi(s) en attente seront perdus.\n' : '') + (nonArch ? nonArch + ' fiche(s) de soirée non archivée(s) seront effacées de cet appareil.\n' : '');
    if (msg && !confirm(msg + 'Se déconnecter quand même ?')) return;
    S = { outbox: [], refus: [], filtres: S.filtres, em: S.em && S.em.file.length ? S.em : undefined };
    sauver(); fermerPanneau(); rendre();
  }

  function deconnexionForcee() {
    S.code = null; S.data = null; delete S.mode; delete S.espace; delete S.dataA; delete S.dataR; delete S.dataAg; delete S.jspAg; delete S.dataConf; delete S.assoNon; sauver(); fermerPanneau(); rendre();
    toast('Ton code n\'est plus valide. Demande un nouveau code au responsable pédagogique.' +
      (S.outbox.length ? '\nTes ' + S.outbox.length + ' envoi(s) en attente partiront après reconnexion.' : ''), true);
  }

  /* ---------- Outils ---------- */
  function dObj(iso) { const p = String(iso).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2], 12); }
  function auj() { const t = new Date(); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); }
  function dateLongue(iso) { const d = dObj(iso); return JOURS[d.getDay()] + ' ' + d.getDate() + ' ' + MOIS[d.getMonth()] + ' ' + d.getFullYear(); }
  function duree(h) { if (h == null || h === '' || isNaN(h)) return '?'; const m = Math.round(h * 60); return Math.floor(m / 60) + 'h' + (m % 60 ? pad(m % 60) : ''); }
  function heureCourte(iso) { const d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function quand(iso) {
    const d = new Date(iso), j = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
    return (j === 0 ? 'aujourd\'hui' : j === 1 ? 'hier' : d.getDate() + '/' + pad(d.getMonth() + 1)) + ' à ' + heureCourte(iso);
  }
  function cyclesDe(t) { if (!t || t === 'Toutes tranches') return ['JSP1', 'JSP2', 'JSP3', 'JSP4']; return t.match(/JSP[1-4]/g) || ['JSP1', 'JSP2', 'JSP3', 'JSP4']; }
  function niveauxDe(n) { return String(n || '').match(/JSP[1-4]/g) || []; }
  function normaliserTranche(t) { const c = [...new Set(cyclesDe(t))].sort(), s = c.join('+'); return NIVEAUX_FICHE.indexOf(s) >= 0 ? s : c[0]; }
  function minutes(h) { const m = String(h || '').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : null; }
  function hhmm(mn) { mn = ((mn % 1440) + 1440) % 1440; return pad(Math.floor(mn / 60)) + ':' + pad(mn % 60); }
  function classeStatut(s) { return s === ST.VAL ? 'valide' : s === ST.ATT ? 'attente' : s === ST.REV ? 'revoir' : s === ST.BROU ? 'brouillon' : 'envoi'; }
  function libStatut(s) { return s === ST.ATT ? 'À valider' : s; }
  function toast(msg, err) {
    const el = document.createElement('div'); el.className = 'toast' + (err ? ' err' : ''); el.textContent = msg;
    document.getElementById('toasts').appendChild(el);
    setTimeout(() => el.remove(), err ? 7000 : 4500);
  }
  function options(liste, choisi, vide) {
    return (vide !== undefined ? '<option value="">' + esc(vide) + '</option>' : '') +
      liste.map(x => { const v = typeof x === 'object' ? x.v : x, t = typeof x === 'object' ? x.t : x; return '<option value="' + esc(v) + '"' + (String(v) === String(choisi) ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('');
  }
  /** Un seul JSP du jour pour toute la soirée, choisi parmi TOUS les JSP actifs (un JSP1 peut l'être pendant les cours des JSP3). */
  function jspsDuJour(choisi) {
    const l = ((S.dataE && S.dataE.jsp) || []).filter(j => j.statut === 'Actif' && !enPause(j.id))
      .sort((a, b) => String(a.niveau).localeCompare(String(b.niveau)) || nomJsp(a).localeCompare(nomJsp(b), 'fr')).map(j => ({ v: nomJsp(j), t: nomJsp(j) + ' · ' + j.niveau }));
    if (choisi && !l.some(x => x.v === choisi)) l.push({ v: choisi, t: choisi });
    return l;
  }
  function nomJsp(j) { const n = String(j.nom || '').trim().toLowerCase().replace(/(^|[\s'-])\S/g, x => x.toUpperCase()), p = String(j.prenom || '').trim(); return (n + ' ' + p).trim(); }

  /* ---------- Droits (mêmes règles que le serveur) ---------- */
  const moi = () => S.data.user;
  const aRole = r => moi().roles.indexOf(r) >= 0;
  const mesDeleg = () => (S.data.delegations || []).filter(d => d.uid === moi().id);
  /** v1.16 : fonctions de l'appli de cette personne : « E » édition, « L » lecture, « N » non, et pour celles qui portent sur des JSP, les niveaux. */
  const FONCTIONS = [['presences', 'Présences et suivi des JSP'], ['livret', 'Livret fédéral'], ['fiche', 'Fiche de suivi de cours'], ['apc', 'APC (ateliers de reprise)'],
    ['stats', 'Statistiques'], ['carnets', 'Carnets de bord des JSP'], ['quizsuivi', 'Quiz de suivi'], ['quiz', 'Quiz d\'entraînement'], ['proposer', 'Proposer des cours (planning)'],
    ['programme', 'Programme'], ['habillement', 'Habillement'], ['memos', 'Fiches mémo']];
  const FONC_NIV = ['presences', 'livret', 'fiche', 'apc', 'stats', 'carnets', 'quizsuivi', 'quiz'], NIVX = ['JSP1', 'JSP2', 'JSP3', 'JSP4'];
  const FONC_MODES = { stats: ['L'], programme: ['L'] }; // les autres : édition ou lecture
  const LIB_MODE = { E: 'édition', L: 'lecture', N: 'non' };
  function foncDefaut(roles, niveaux, f) {
    const r = k => roles.indexOf(k) >= 0, nv = (niveaux || []).filter(n => NIVX.indexOf(n) >= 0);
    if (r('PEDA')) return { m: 'E', niv: NIVX.slice() };
    if (FONC_NIV.indexOf(f) >= 0) return r('NIV') && nv.length ? { m: 'E', niv: nv } : { m: 'N', niv: [] };
    if (f === 'proposer') return { m: r('PLAN') ? 'E' : 'N', niv: [] };
    if (f === 'programme') return { m: r('PLAN') || r('NIV') ? 'L' : 'N', niv: [] };
    if (f === 'habillement') return { m: r('HAB') ? 'E' : 'N', niv: [] };
    if (f === 'memos') return { m: 'L', niv: [] };
    return { m: 'N', niv: [] };
  }
  function fonc(f) {
    const u = moi(); if (!u) return { m: 'N', niv: [] };
    if (aRole('PEDA')) return { m: 'E', niv: NIVX.slice() };
    if (u.droitsF && u.droitsF[f]) return u.droitsF[f];
    const x = (u.fonctions || {})[f]; // ancienne API (1.8) : oui / non
    if (x === true) return { m: 'E', niv: FONC_NIV.indexOf(f) >= 0 ? (u.niveaux || []) : [] };
    if (x === false) return { m: 'N', niv: [] };
    return foncDefaut(u.roles || [], u.niveaux || [], f);
  }
  /** Voir (lecture ou édition). */
  function peut(f) { const d = fonc(f); return d.m !== 'N' && (FONC_NIV.indexOf(f) < 0 || d.niv.length > 0); }
  /** Modifier. */
  function peutE(f) { const d = fonc(f); return d.m === 'E' && (FONC_NIV.indexOf(f) < 0 || d.niv.length > 0); }
  const nivL = f => peut(f) ? fonc(f).niv : [], nivE = f => peutE(f) ? fonc(f).niv : [];
  /** v1.17 : le leader d'un cours validé a, ce soir-là et pour ses niveaux, les présences, le livret et la fiche de suivi. */
  const leadSoirs = () => S.data ? (S.data.cours || []).filter(c => c.statut === ST.VAL && c.leader && c.leader === moi().nom && c.date >= plusJours(auj(), -60)) : [];
  const leaderCeSoir = (date, niv) => leadSoirs().some(c => c.date === date && cyclesDe(c.tranche).indexOf(niv) >= 0);
  function droitFiche(date, niveau) {
    if (aRole('PEDA')) return true;
    const niv = niveauxDe(niveau);
    if (niv.length && niv.every(n => nivE('fiche').indexOf(n) >= 0 || leaderCeSoir(date, n))) return true;
    return mesDeleg().some(g => g.date === date && g.droits.indexOf('Fiche') >= 0 && niv.every(n => g.niveaux.indexOf(n) >= 0));
  }
  function droitPres(date, niv) {
    if (aRole('PEDA')) return true;
    if (nivE('presences').indexOf(niv) >= 0 || leaderCeSoir(date, niv)) return true;
    return mesDeleg().some(g => g.date === date && g.droits.indexOf('Présences') >= 0 && g.niveaux.indexOf(niv) >= 0);
  }
  function droitLivret(date, niv) {
    if (aRole('PEDA')) return true;
    if (nivE('livret').indexOf(niv) >= 0 || leaderCeSoir(date, niv)) return true;
    return mesDeleg().some(g => g.date === date && g.droits.indexOf('Livret') >= 0 && g.niveaux.indexOf(niv) >= 0);
  }
  const niveauxSuivis = () => (S.dataE && S.dataE.droitsLivret ? S.dataE.droitsLivret.niveaux : []);
  const lecturePres = (date, niv) => droitPres(date, niv) || nivL('presences').indexOf(niv) >= 0;
  const lectureLivret = (date, niv) => droitLivret(date, niv) || nivL('livret').indexOf(niv) >= 0;
  /** La soirée sert à quelque chose : saisir ou voir présences / livret, remplir la fiche, ou consulter les fiches archivées. */
  const saisieSoiree = () => aRole('PEDA') || nivL('presences').length > 0 || nivL('livret').length > 0 || nivE('fiche').length > 0 || mesDeleg().length > 0 || leadSoirs().length > 0;
  const droitSoiree = () => (apiOk('fiche') || apiOk('eval')) && (saisieSoiree() || peut('fiche'));

  /** Cours du serveur + modifications pas encore envoyées (affichées comme « envoi en attente »). */
  function coursAffiches() {
    const d = S.data, liste = d.cours.map(c => Object.assign({}, c)), parN = {};
    liste.forEach(c => parN[c.n] = c);
    S.outbox.forEach(op => {
      if ((op.module || 'planning') !== 'planning') return;
      const x = op.donnees || {};
      if (op.action === 'cours.enregistrer') {
        const c = Object.assign({}, x.cours, { duree: Number(String(x.cours.duree).replace(',', '.')) });
        if (c.n && parN[c.n]) Object.assign(parN[c.n], c, { envoi: 'Modification en attente d\'envoi' });
        else liste.push(Object.assign(c, { n: null, cle: op.cle, statut: 'Envoi en attente', envoi: 'Nouveau cours en attente d\'envoi' }));
      } else if (op.action === 'cours.supprimer' && parN[x.n]) parN[x.n].supprime = true;
      else if (/^cours\.(valider|revoir|soumettre)$/.test(op.action)) (x.nums || []).forEach(n => { if (parN[n]) parN[n].envoi = op.libelle + ' (en attente d\'envoi)'; });
    });
    return liste.filter(c => !c.supprime && c.date);
  }

  /* ---------- Rendu principal ---------- */
  function saisieEnCours() {
    const a = document.activeElement;
    return !!(a && app.contains(a) && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit)$/.test(a.type))));
  }
  /** Rendu déclenché en arrière-plan (synchro, envoi) : différé si l'utilisateur est en train d'écrire. */
  function rendreFond() { if (S.code && (S.data || S.espace || S.dataA) && saisieEnCours()) { renduEnAttente = true; majEtat(); return; } rendre(); }
  document.addEventListener('focusout', () => setTimeout(() => { if (renduEnAttente && !saisieEnCours()) { renduEnAttente = false; rendre(); } }, 80));

  function rendre() {
    renduEnAttente = false;
    if (S.em && S.em.verrou) return rendreEm(); // tablette verrouillée sur la feuille d'émargement
    if (apercu && S.code && S.data && S.mode !== 'jsp') return rendreEspace();
    if (syncApresAuto && vue !== 'soiree' && !(S.espaceEnc === 'mescours' && S.mcOuvert) && !enCours && S.code) { syncApresAuto = 0; setTimeout(() => { if (!S.outbox.length) synchroniser(); }, 0); }
    if (S.code && S.mode === 'jsp' && S.espace) return rendreEspace();
    if (S.code && S.mode === 'asso' && S.dataA) return rendreAsso();
    if (!S.code || !S.data) return rendreConnexion();
    if (S.espaceEnc === 'mescours' && !apercuU) { clearInterval(evTimer); evTimer = null; rendreMesCours(); verifNouv(); return; }
    if (S.espaceEnc === 'reu' && !apercuU) { if (reuVisible()) { rendreReu(); return; } S.espaceEnc = 'section'; }
    if (S.espaceEnc === 'asso' && !apercuU) { if (assoVisible()) { rendreAsso(); return; } S.espaceEnc = 'section'; }
    if (S.espaceEnc === 'ag' && !apercuU) { if (agVisible()) { rendreAg(); return; } S.espaceEnc = 'section'; }
    if (S.espaceEnc === 'evaluation' && !apercuU) { if (evVisible()) { rendreEval(); verifNouv(); return; } S.espaceEnc = 'section'; }
    clearInterval(mcTimer); mcTimer = null; clearInterval(evTimer); evTimer = null;
    const d = S.data, dr = d.droits;
    if (!d.delegations) d.delegations = [];
    const nbNotif = notifsVisibles().filter(n => !n.lu).length;
    if (vue === 'soiree' && !droitSoiree()) vue = 'planning';
    if (vue === 'jsp' && !niveauxSuivis().length && !ongletJspSansNiveau()) vue = 'planning';
    let contenu = '';
    if (vue === 'profil') vue = 'plus';
    if (vue === 'valider' && (dr.valider || aRole('PEDA'))) contenu = '<button class="btn lien" data-act="vue" data-v="accueil">‹ Accueil</button>' + vueValider();
    else if (vue === 'notifs' || vue === 'accueil') { vue = 'accueil'; contenu = vueAccueil(); }
    else if (vue === 'plus') contenu = vuePlus();
    else if (vue === 'activite' && actSuit()) contenu = vueActivite();
    else if (vue === 'soiree') contenu = vueSoiree();
    else if (vue === 'jsp') contenu = vueJsp();
    else { vue = 'planning'; contenu = vuePlanning(); }
    const onglet = (id, ico, lib, n) => '<button data-act="vue" data-v="' + id + '" class="' + (vue === id || (id === 'accueil' && vue === 'valider') ? 'actif' : '') + '"' + (vue === id ? ' aria-current="page"' : '') + '><span class="ico">' + ICO[ico] +
      '</span>' + lib + (n ? '<span class="pastille">' + n + '</span>' : '') + '</button>';
    const y = window.scrollY;
    app.innerHTML =
      '<div class="haut" id="haut">' + entete(d.section || 'Gestion section JSP', d.user.nom, basculeEnc()) +
      (apercuU ? '<div class="bandeau-apercu"><span>👁 Vue de <b>' + esc(apercuU.nom) + '</b> · ' + esc(rolesTexte(moi().roles)) + (moi().niveaux.length ? ' ' + esc(moi().niveaux.join(', ')) : '') + ' · lecture seule</span><button class="btn" data-act="apercufin">Quitter</button></div>' : '') +
      '<button class="etat" id="etat" data-act="actualiser"></button></div>' +
      '<main class="' + (vue === 'soiree' || vue === 'jsp' ? 'large' : '') + '">' + contenu + '</main>' +
      (vue === 'planning' && dr.proposer ? '<button class="fab" data-act="nouveau">＋ Cours</button>' : '') +
      '<nav class="nav">' + onglet('accueil', 'accueil', 'Accueil', nbNotif + nbAFaire()) + onglet('planning', 'planning', 'Planning') + (droitSoiree() ? onglet('soiree', 'soiree', 'Soirée') : '') +
      (niveauxSuivis().length || ongletJspSansNiveau() ? onglet('jsp', 'jsp', 'JSP', S.dataE && S.dataE.apc ? S.dataE.apc.filter(a => a.statut === 'À planifier').map(a => a.id).filter((x, i, l) => l.indexOf(x) === i).length : 0) : '') +
      onglet('plus', 'plus', 'Plus', S.refus.length || '') + '</nav>';
    window.scrollTo(0, y);
    majEtat(); majHaut();
    if (vue === 'soiree') majCalculs();
    verifNouv(); alVerif();
  }
  /** Hauteur du bloc fixe (titre + bandeau) : sert à coller le mois juste en dessous. */
  function majHaut() {
    const h = document.getElementById('haut'); if (!h) return;
    if (replie) h.classList.add('replie');
    document.documentElement.style.setProperty('--hautH', h.offsetHeight + 'px');
    // v1.27 : la hauteur suit l'en-tête pendant et après son repli (les titres de mois collés restent juste dessous)
    if (h !== hautSuivi && window.ResizeObserver) {
      if (!hautObs) hautObs = new ResizeObserver(() => { const x = document.getElementById('haut'); if (x) document.documentElement.style.setProperty('--hautH', x.offsetHeight + 'px'); });
      if (hautSuivi) hautObs.unobserve(hautSuivi); hautObs.observe(h); hautSuivi = h;
    }
  }
  let hautObs = null, hautSuivi = null;
  let replie = false; // v1.26 : le bandeau illustré se replie en barre rouge dès qu'on fait défiler
  window.addEventListener('scroll', () => {
    const y = window.scrollY, h = document.getElementById('haut'); if (!h || !h.querySelector('.entete.scene')) return;
    const v = replie ? y > 4 : y > 70; if (v === replie) return;
    if (v && document.documentElement.scrollHeight - window.innerHeight < 220) return; // page trop courte : on ne replie pas
    replie = v; h.classList.toggle('replie', v); majHaut(); setTimeout(majHaut, 260); setTimeout(majHaut, 600);
  }, { passive: true });
  window.addEventListener('resize', majHaut);

  function majEtat() {
    majTourne();
    const el = document.getElementById('etat');
    if (!el) return;
    const n = S.outbox.length, maj = S.derniereSync ? quand(S.derniereSync) : 'jamais';
    let cls = '', txt;
    if (enCours) { cls = 'attente'; txt = n ? 'Envoi en cours… (' + n + ')' : 'Mise à jour…'; }
    else if (n && horsLigne) { cls = 'attente'; txt = 'Hors réseau · ' + n + ' envoi(s) en attente, partiront tout seuls'; }
    else if (n) { cls = 'attente'; txt = n + ' envoi(s) en attente · toucher pour réessayer'; }
    else if (horsLigne) { cls = 'horsligne'; txt = 'Hors réseau · données du ' + maj; }
    else if (derniereErreur) { cls = 'erreur'; txt = derniereErreur + ' · toucher pour réessayer'; }
    else txt = 'À jour · ' + maj + (S.refus.length ? ' · ' + S.refus.length + ' refus à voir (Profil)' : '');
    el.className = 'etat ' + cls;
    el.innerHTML = '<span class="point"></span><span>' + esc(txt) + '</span>';
    majHaut();
  }

  /* ================= PLANNING ================= */
  function carteCours(c, avecCase) {
    const d = dObj(c.date), nom = moi().nom;
    const id = c.n ? 'data-n="' + c.n + '"' : 'data-cle="' + esc(c.cle) + '"';
    const st = c.envoi && c.n ? '<span class="statut envoi">⏳ envoi</span>' : '<span class="statut ' + classeStatut(c.statut) + '">' + esc(libStatut(c.statut)) + '</span>';
    const corps = '<span class="niv-bande ' + nivClasse(c.tranche) + '"></span><div class="jour"><div class="j">' + d.getDate() + '</div><div class="s">' + JOURS[d.getDay()] + '</div></div><div class="corps">' +
      '<div class="ligne-haut"><span class="badge">' + esc(c.tranche) + '</span>' + st + (c.duree == null ? '<span class="statut revoir">durée à corriger</span>' : '') + '</div>' +
      '<div class="titre">' + esc(c.theme) + '</div>' +
      '<div class="meta">' + esc(c.heure || '—') + ' · ' + duree(c.duree) + ' · ' + esc(c.lieu || '—') + '</div>' +
      '<div class="meta equipe-l">' + ligneEquipe(c) + '</div>' +
      (c.jspJour ? '<div class="meta">🎖️ JSP du jour : ' + esc(c.jspJour) + '</div>' : '') + '</div>';
    if (avecCase) return '<div class="carte selection"><input type="checkbox" data-act="sel" data-n="' + c.n + '"' + (selection.has(c.n) ? ' checked' : '') +
      ' aria-label="Sélectionner le cours n° ' + c.n + '"><button class="ouvrir" data-act="detail" data-n="' + c.n + '">' + corps + '</button></div>';
    const z = zoneLeader(c) || zoneAppui(c);
    if (z) return '<div class="carte-l"><button class="carte" data-act="detail" ' + id + '>' + corps + '</button>' + z + '</div>';
    return '<button class="carte" data-act="detail" ' + id + '>' + corps + '</button>';
  }

  function listeParMois(cours, avecCase, inverse) {
    if (!cours.length) return '';
    cours.sort((a, b) => (a.date + (a.heure || '')).localeCompare(b.date + (b.heure || '')) * (inverse ? -1 : 1));
    let h = '', m = '';
    let soir = '';
    cours.forEach(c => {
      const d = dObj(c.date), k = MOIS[d.getMonth()] + ' ' + d.getFullYear();
      if (k !== m) { m = k; h += '<div class="mois">' + esc(k) + '</div>'; }
      if (!avecCase && c.date !== soir && c.date >= auj()) { soir = c.date; h += barreSoir(c.date); }
      h += carteCours(c, avecCase);
    });
    return h;
  }

  function vuePlanning() {
    const d = S.data, f = S.filtres, nom = moi().nom, today = auj();
    let cours = coursAffiches();
    if (!d.droits.proposer && !d.droits.voirTout) cours = cours.filter(c => c.statut === ST.VAL);
    if (f.niveau !== 'Tous') cours = cours.filter(c => cyclesDe(c.tranche).indexOf(f.niveau) >= 0);
    if (f.mes) cours = cours.filter(c => equipeDe(c).indexOf(nom) >= 0);
    const nbCh = S.data.leaders ? coursAffiches().filter(c => chercheLeader(c) && (f.niveau === 'Tous' || cyclesDe(c.tranche).indexOf(f.niveau) >= 0)).length : 0;
    if (f.cherche && S.data.leaders) cours = cours.filter(chercheLeader);
    else if (f.periode === 'avenir') cours = cours.filter(c => c.date >= today);
    else if (f.periode === 'passes') cours = cours.filter(c => c.date < today);
    const puce = (k, v, lib) => '<button class="puce' + (f[k] === v ? ' actif' : '') + '" data-act="filtre" data-k="' + k + '" data-v="' + v + '">' + lib + '</button>';
    const durees = d.cours.filter(c => c.duree == null);
    const gD = !aRole('PEDA') && prochaineDeleg();
    return (gD ? '<div class="bandeau-deleg">🤝 <b>Délégation</b> pour le ' + esc(dateLongue(gD.date)) + ' · ' + esc(gD.niveaux.join(', ')) + ' : ' + esc(libDroits(gD)) +
      '. <button class="btn lien" data-act="ouvrirdeleg">Ouvrir la soirée</button></div>' : '') +
      (durees.length && d.droits.proposer ? '<div class="alerte rouge">⚠️ Durée illisible à corriger dans le Sheet : cours n° ' + durees.map(c => c.n + ' (' + esc(c.dureeInvalide) + ')').join(', ') + '.</div>' : '') +
      '<div class="filtres">' + (S.data.leaders ? '<button class="puce' + (f.cherche ? ' actif' : '') + '" data-act="cherche">🙋 Cherche un leader' + (nbCh ? ' <span class="compte">' + nbCh + '</span>' : '') + '</button>' : '') +
      ['avenir', 'passes', 'tout'].map((v, i) => '<button class="puce' + (f.periode === v && !f.cherche ? ' actif' : '') + '" data-act="filtre" data-k="periode" data-v="' + v + '">' + ['À venir', 'Passés', 'Tout'][i] + '</button>').join('') +
      '<button class="puce' + (f.mes ? ' actif' : '') + '" data-act="mes">Mes cours</button><button class="puce" data-act="pdfmois">📄 PDF du mois</button></div>' +
      '<div class="filtres">' + ['Tous', 'JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => puce('niveau', n, n === 'Tous' ? 'Tous niveaux' : n)).join('') + '</div>' +
      (listeParMois(cours, false, f.periode === 'passes' && !f.cherche) || '<div class="vide">' + (f.cherche ? '🎉 Tous les cours à venir ont un leader.' : 'Aucun cours pour ces filtres.') + '</div>');
  }

  function vueValider() {
    const cours = coursAffiches().filter(c => c.statut === ST.ATT && c.n && !c.envoi);
    [...selection].forEach(n => { if (!cours.some(c => c.n === n)) selection.delete(n); });
    const lead = blocLeadersADesigner();
    if (!S.data.droits.valider) return lead;
    if (!cours.length) return lead + '<div class="vide">✅ Aucun cours à valider.</div>';
    return lead + '<div class="btns" style="margin-top:0"><button class="btn contour" data-act="toutsel">' + (selection.size === cours.length ? 'Tout désélectionner' : 'Tout sélectionner') + '</button></div>' +
      listeParMois(cours, true) +
      '<div class="btns"><button class="btn vert" data-act="validersel"' + (selection.size ? '' : ' disabled') + '>Valider (' + selection.size + ')</button>' +
      '<button class="btn contour" data-act="revoirsel"' + (selection.size ? '' : ' disabled') + '>À revoir…</button></div>' +
      '<p class="petit">Coche les cours puis valide-les en une fois. Touche un cours pour voir son détail.</p>';
  }

  /** Une notification qui demandait une action disparaît quand c'est fait (cours validé ou renvoyé, APC terminé, délégation passée, échange archivé). */
  function notifTraitee(n) {
    const nums = (String(n.texte).match(/n° ([\d, ]+)/) || [, ''])[1].split(/[,\s]+/).filter(Boolean).map(Number), cours = coursAffiches();
    const statutDe = k => { const c = cours.find(x => x.n === k); return c ? c.statut : null; };
    if (n.type === 'a-valider') return nums.length > 0 && nums.every(k => statutDe(k) !== ST.ATT);
    if (n.type === 'a-revoir') return nums.length > 0 && nums.every(k => statutDe(k) !== ST.REV);
    if (n.type === 'delegation') { const m = String(n.texte).match(/(\d{2})\/(\d{2})\/(\d{4})/); return !!m && m[3] + '-' + m[2] + '-' + m[1] < auj(); }
    if (n.type === 'apc') { const m = String(n.texte).match(/(APC-[\w-]+)/), l = m && S.dataE && S.dataE.apc ? S.dataE.apc.filter(a => a.id === m[1]) : null; return !!(l && l.length && l.every(a => APC_OUVERTS.indexOf(a.statut) < 0)); }
    if (n.type === 'leader-relance' || (n.type === 'leader' && /désigner|à valider/.test(n.texte))) { const c = cours.find(x => x.n === Number(n.n)); return !c || !chercheLeader(c); }
    if (n.type === 'prep') { const c = cours.find(x => x.n === Number(n.n)); return !c || c.date < auj(); }
    if (n.type === 'habillement') { const L = habOk() ? S.dataH.echanges : S.dataE && S.dataE.echanges && S.dataE.echanges.liste, x = L && L.find(e => e.n === String(n.n)); return !!(x && x.archive); }
    return false;
  }
  const notifsVisibles = () => (S.data.notifs || []).filter(n => !(S.notifsSuppr || []).includes(n.id) && !notifTraitee(n));
  function vueNotifs() {
    const l = notifsVisibles();
    if (!l.length) return '<div class="vide">Aucune notification en attente.</div>';
    return l.map(n => '<div class="notif-l"><button class="notif' + (n.lu ? '' : ' nonlu') + (n.type === 'act' ? ' act' : '') + '" data-act="notif" data-type="' + esc(n.type) + '" data-n="' + esc(n.n || '') + '"><div class="quand">' + (n.type === 'act' ? actIc(actType(n)) + ' ' : '') + esc(quand(n.date)) + '</div>' + esc(n.texte) + '</button>' +
      '<button class="notif-x" data-act="notifsuppr" data-id="' + esc(n.id) + '" aria-label="Supprimer cette notification">✕</button></div>').join('') +
      (l.some(n => n.lu) ? '<div class="btns"><button class="btn lien" data-act="notifsuppr" data-id="lues">Effacer les notifications lues</button></div>' : '');
  }

  const ROLES_LIB = { PEDA: 'Responsable pédagogique', PLAN: 'Responsable planning', NIV: 'Responsable de niveau', HAB: 'Responsable habillement', ENC: 'Encadrant', RENF: 'Renfort' };
  /* ----- Aide intégrée (contenu dans aide.js) ----- */
  const AIDE_TITRES = { intro: 'Les repères de l\'appli', peda: 'Responsable pédagogique', niv: 'Responsable de niveau', hab: 'Responsable habillement', enc: 'Encadrant', jsp: 'Espace JSP' };
  function blocAide() {
    if (!window.AIDE_APPLI) return '';
    const mes = ['intro'].concat(aRole('PEDA') ? ['peda'] : []).concat(aRole('NIV') ? ['niv'] : []).concat(aRole('HAB') ? ['hab'] : []).concat(['enc']);
    const autres = ['peda', 'niv', 'hab', 'enc', 'jsp'].filter(k => mes.indexOf(k) < 0);
    const b = k => '<button class="btn contour" data-act="aide" data-k="' + k + '">' + AIDE_TITRES[k] + '</button>';
    return '<div class="bloc"><h3>❓ Aide</h3><p class="petit">Ce que l\'appli te permet de faire, selon ton rôle.</p><div class="aide-b">' + mes.map(b).join('') + '</div>' +
      (autres.length ? '<details class="aide-autres"><summary class="petit">L\'aide des autres rôles</summary><div class="aide-b">' + autres.map(b).join('') + '</div></details>' : '') + '</div>';
  }
  function ouvrirAide(k) {
    if (!window.AIDE_APPLI || !AIDE_APPLI[k]) { toast('Aide indisponible : actualise l\'appli.', true); return; }
    ouvrirPanneau('<h2>❓ ' + AIDE_TITRES[k] + '</h2><div class="aide">' + AIDE_APPLI[k] + '</div><div class="btns"><button class="btn principal" data-act="fermer">Fermer</button></div>');
    // Sur téléphone, chaque ligne de tableau devient une petite fiche : on garde le titre de chaque colonne
    document.querySelectorAll('.aide table').forEach(t => { const h = [...t.querySelectorAll('th')].map(x => x.textContent); t.querySelectorAll('tbody tr').forEach(r => [...r.children].forEach((c, i) => c.setAttribute('data-l', h[i] || ''))); });
  }
  /* ---------- v1.25 : « Plus » (l'ancien Profil, rangé par thèmes) ---------- */
  function blocCompte() {
    const u = S.data.user;
    return '<div class="bloc"><h3>' + esc(u.nom) + '</h3><div class="petit">' + u.roles.map(r => ROLES_LIB[r]).filter(Boolean).reverse().join(' · ') + (u.niveaux.length ? ' (' + u.niveaux.join(', ') + ')' : '') + '</div>' +
      '<div class="petit">' + esc(u.email || 'Pas d\'e-mail enregistré') + '</div><div class="btns"><button class="btn contour" data-act="monmail">' + (u.email ? 'Modifier mon e-mail' : 'Ajouter mon e-mail') + '</button>' +
      '<button class="btn contour" data-act="moncode">Changer mon code d\'accès</button></div></div>';
  }
  function blocAgenda() {
    const d = S.data, u = d.user;
    return '<div class="bloc"><h3>Agenda de la section</h3><p class="petit">Les cours validés de « ' + esc(d.agenda && d.agenda.nom || 'Planning JSP') + ' » dans ton propre agenda, mis à jour automatiquement.</p>' +
      (u.agenda ? '<div class="btns"><a class="btn principal" style="text-align:center;text-decoration:none" href="' + esc(d.agenda.lien) + '" target="_blank" rel="noopener">Ouvrir dans Google Agenda</a>' +
        '<button class="btn contour" data-act="agenda" data-v="non">Me désabonner</button></div>'
        : '<div class="btns"><button class="btn principal" data-act="agenda" data-v="oui"' + (u.email ? '' : ' disabled') + '>M\'abonner</button></div>' + (u.email ? '' : '<p class="petit">Ajoute d\'abord ton e-mail (Plus ▸ Mon compte).</p>')) + '</div>';
  }
  function blocEnvois() {
    const file = S.outbox.length ? '<ul class="file">' + S.outbox.map(o => '<li>' + esc(o.libelle) + ' <span class="petit">(' + esc(quand(o.cree)) + ')</span></li>').join('') + '</ul>' : '<p class="petit">Rien en attente : tout est envoyé.</p>';
    const refus = S.refus.length ? '<div class="bloc"><h3>Envois refusés par le serveur</h3>' + S.refus.map((r, i) =>
      '<div class="alerte rouge"><b>' + esc(r.libelle) + '</b><br>' + esc(r.erreur) + '<br>' +
      (r.op.action === 'cours.enregistrer' ? '<button class="btn lien" data-act="reprendre" data-i="' + i + '">Reprendre la saisie</button> · ' : '') +
      '<button class="btn lien" data-act="oublierrefus" data-i="' + i + '">Effacer</button></div>').join('') + '</div>' : '';
    const bg = 'serviceWorker' in navigator && window.indexedDB ? (swReg && swReg.sync ? 'Si tu fermes l\'appli avant la fin, les envois repartent tout seuls dès que le réseau revient.' : 'Si tu quittes l\'appli, les envois partent tout de suite en arrière-plan ; le reste repart à la prochaine ouverture.') : '';
    return refus + '<div class="bloc"><h3>Synchronisation</h3><p class="petit">Dernière mise à jour : ' + (S.derniereSync ? esc(quand(S.derniereSync)) : 'jamais') + '</p>' + file + (bg ? '<p class="petit">' + bg + '</p>' : '') +
      '<div class="btns"><button class="btn contour" data-act="actualiser">Actualiser</button></div></div>';
  }
  const PLUS = {
    dispos: ['Mes disponibilités', () => vueMesDispos()], alertes: ['Alertes sur mon téléphone', () => blocAlertes()], compte: ['Mon compte', () => blocCompte()], agenda: ['Agenda de la section', () => blocAgenda()],
    apparence: ['Apparence et taille du texte', () => blocApparence() + blocTaille()], activite: ['Notifications d\'activité', () => blocActiviteProfil()],
    soirs: ['Soirs et disponibilités', () => vueSoirs()], leaders: ['Leaders de cours', () => blocLeadersProfil()], users: ['Utilisateurs et codes', () => blocUtilisateurs()],
    deleg: ['Délégations', () => blocDelegations()], sante: ['Santé de l\'appli', () => blocSante()], envois: ['Envois', () => blocEnvois()], aide: ['Guide d\'utilisation', () => blocAide()]
  };
  function vuePlus() {
    const k = S.plusVue;
    if (k && PLUS[k]) return '<button class="btn lien" data-act="plusvue" data-v="">‹ Plus</button><h2 class="titre-vue">' + PLUS[k][0] + '</h2>' + PLUS[k][1]();
    S.plusVue = '';
    const u = S.data.user, peda = aRole('PEDA'), sr = soirsSansReponse().length;
    const ligne = (v, ico, t, sous, n, act) => '<button class="ligne-m" data-act="' + (act || 'plusvue') + '" data-v="' + v + '"><span class="ligne-ic">' + ICO[ico] + '</span><span class="ligne-t"><b>' + t + '</b>' + (sous ? '<small>' + sous + '</small>' : '') + '</span>' + (n ? '<span class="compte">' + n + '</span>' : '') + '<span class="chev" aria-hidden="true">›</span></button>';
    const groupe = (t, l) => { l = l.filter(Boolean); return l.length ? '<h3 class="groupe-t">' + t + '</h3><div class="liste-m">' + l.join('') + '</div>' : ''; };
    return '<div class="bloc moi-b"><span class="av grand">' + esc(initiales(u.nom)) + '</span><div><b>' + esc(u.nom) + '</b><div class="petit">' + esc(rolesTexte(u.roles)) + (u.niveaux.length ? ' · ' + esc(u.niveaux.join(', ')) : '') + '</div></div></div>' +
      groupe('Mon compte', [jeSuisEncadrant() && S.data.leaders ? ligne('dispos', 'dispo', 'Mes disponibilités', sr ? sr + ' soir(s) sans réponse' : 'À jour', sr) : '',
        AL() ? ligne('alertes', 'cloche', 'Alertes sur mon téléphone', !AL().pret ? (AL().mail ? 'Par e-mail' : 'Pas encore réglées') : alEtat() === 'actif' ? 'Activées sur cet appareil' : 'Pas activées ici', alAFaire() ? '!' : '') : '', ligne('compte', 'cle', 'E-mail et code d\'accès', u.email || 'Pas d\'e-mail'), ligne('agenda', 'planning', 'Agenda de la section', u.agenda ? 'Abonné' : 'Pas abonné')]) +
      groupe('Mes espaces', [agVisible() ? ligne('ag', 'asso', 'Assemblée générale', agQuoi() ? 'Le ' + aDateC(agQuoi().date) + ' · présence, procuration' : 'Convocations et procès-verbaux', '', 'agmouvrir') : '', reuVisible() ? ligne('reu', 'reunion', 'Réunions d\'encadrement', 'Points, décisions, comptes rendus', '', 'espenc') : '', actSuit() ? ligne('activite', 'activite', 'Activité', 'Ce que font les JSP et l\'équipe', '', 'vue') : '']) +
      groupe('Réglages', [ligne('apparence', 'apparence', 'Apparence et taille du texte', (themeChoisi() === 'clair' ? 'Clair' : themeChoisi() === 'auto' ? 'Comme le téléphone' : 'Sombre') + ' · texte ' + ({ n: 'normal', g: 'grand', tg: 'très grand' }[tailleChoisie()])), actSuit() ? ligne('activite', 'cloche', 'Notifications d\'activité', 'Ce que je reçois') : '']) +
      (peda ? groupe('Gestion · visible pour toi seul', [S.data.leaders ? ligne('soirs', 'dispo', 'Soirs et disponibilités', 'Qui est disponible, alertes') : '', S.data.leaders ? ligne('leaders', 'etoile', 'Leaders de cours', 'Leader par défaut, délais, alertes') : '', ligne('users', 'users', 'Utilisateurs et codes'), ligne('deleg', 'deleg', 'Délégations'), ligne('sante', 'sante', 'Santé de l\'appli')]) : '') +
      groupe('Envois', [ligne('envois', 'envoi', 'Envois et synchronisation', S.outbox.length ? S.outbox.length + ' en attente' : 'Tout est envoyé', S.refus.length)]) +
      groupe('Aide', [ligne('aide', 'aide', 'Guide d\'utilisation'), ligne('', 'etincelle', 'Nouveautés de la version ' + NOUV_V, '', '', 'nouveautes'), ligne('', 'visite', 'Revoir la visite guidée', '', '', 'visite')]) +
      '<div class="btns"><button class="btn contour" data-act="actualiser">Actualiser</button><button class="btn contour" data-act="deconnexion">Se déconnecter</button></div>' +
      '<p class="petit" style="text-align:center">Gestion section JSP · version ' + APP_V + ' · API planning ' + esc(S.data.version || '') +
      (S.dataF ? ' · fiche ' + esc(S.dataF.version) : '') + (S.dataE ? ' · évaluation ' + esc(S.dataE.version) : '') + (S.dataH ? ' · habillement ' + esc(S.dataH.version) : '') + '</p>';
  }

  /* ---------- Utilisateurs (Profil, responsable pédagogique seulement) ---------- */
  function blocUtilisateurs() {
    if (!aRole('PEDA')) return '';
    const l = S.data.utilisateurs;
    if (!l) return '<div class="bloc"><h3>Utilisateurs</h3><p class="petit">La liste apparaîtra à la prochaine mise à jour (il faut l\'API planning 1.2).</p></div>';
    const att = S.outbox.filter(x => /^user\./.test(x.action)).length;
    const nbA = l.filter(x => x.actif).length;
    return '<div class="bloc"><div class="bloc-tete"><h3>Utilisateurs</h3><span class="petit">' + nbA + ' actif(s) · ' + (l.length - nbA) + ' désactivé(s)</span></div>' +
      (att ? '<div class="alerte" style="margin:8px 0">⏳ ' + att + ' modification(s) en attente d\'envoi : la liste se mettra à jour ensuite.</div>' : '') +
      l.map(x => '<button class="user' + (x.actif ? '' : ' inactif') + '" data-act="userouvrir" data-id="' + esc(x.id) + '"><div class="user-l1"><b>' + esc(x.nom) + '</b>' +
        (x.actif ? '' : '<span class="statut brouillon">désactivé</span>') + (x.roles.indexOf('RENF') >= 0 ? '<span class="badge">renfort</span>' : '') + '</div>' +
        '<div class="petit">' + esc(rolesTexte(x.roles)) + (x.niveaux.length ? ' · ' + esc(x.niveaux.join(', ')) : '') + '</div>' +
        '<div class="petit">' + (x.code ? 'Code <span class="code-mini">' + esc(x.code) + '</span>' : 'Sans code') + (x.email ? ' · ' + esc(x.email) : ' · pas d\'e-mail') + '</div></button>').join('') +
      '<div class="btns"><button class="btn principal" data-act="userajout">＋ Ajouter un utilisateur</button></div></div>';
  }
  function rolesTexte(r) { const l = ['PEDA', 'PLAN', 'NIV', 'HAB', 'RENF'].filter(k => r.indexOf(k) >= 0).map(k => ROLES_LIB[k]); return l.length ? l.join(' · ') : ROLES_LIB.ENC; }

  function formUtilisateur(x) {
    const soi = !!x && x.id === moi().id, r = x ? x.roles : [], nv = x ? x.niveaux : [];
    const code = !x ? '' : '<div class="code-bloc"><div class="petit">Code personnel</div>' + (x.code ?
      '<div class="code">' + esc(x.code) + '</div><div class="btns"><button class="btn contour" type="button" data-act="usercopier" data-id="' + esc(x.id) + '">Copier</button>' +
      '<button class="btn contour" type="button" data-act="userpartager" data-id="' + esc(x.id) + '">Envoyer</button>' +
      '<button class="btn contour" type="button" data-act="usercode" data-id="' + esc(x.id) + '">Nouveau code</button></div>' :
      '<p class="petit">Pas de code : cette personne ne peut pas se connecter à l\'appli.</p><div class="btns"><button class="btn contour" type="button" data-act="usercode" data-id="' + esc(x.id) + '">Créer un code</button></div>') + '</div>';
    return '<h2>' + (x ? esc(x.nom) : 'Nouvel utilisateur') + '</h2>' +
      (x && !soi ? '<div class="btns"><button class="btn contour" type="button" data-act="voircomme" data-id="' + esc(x.id) + '" data-nom="' + esc(x.nom) + '">👁 Voir l\'appli comme ' + esc(x.nom) + '</button></div>' : '') +
      (x ? '<div class="petit">' + (x.actif ? 'Accès actif' : 'Accès désactivé') + ' · ' + (x.connexion ? 'dernière connexion le ' + esc(x.connexion) : 'jamais connecté(e)') + (x.agenda ? ' · abonné(e) à l\'agenda' : '') + '</div>' : '') +
      code +
      '<form id="fUser" class="champs" style="margin-top:12px" onsubmit="return false">' +
      (x ? '' : '<div class="champ large"><label>Nom Prénom <span class="oblig">*</span></label><input name="nom" placeholder="ex. Dupont Marie" autocomplete="off" autocapitalize="words">' +
        '<div class="petit">Comme dans le planning : nom puis prénom. Il ne pourra plus être changé depuis l\'appli.</div></div>') +
      '<div class="champ large"><label>E-mail</label><input type="email" name="email" value="' + esc(x ? x.email : '') + '" autocomplete="off" autocapitalize="none" spellcheck="false"></div>' +
      '<div class="champ large"><label>Rôles</label><div class="cases">' + ['PEDA', 'PLAN', 'NIV', 'HAB', 'RENF'].map(k => '<label><input type="checkbox" name="role" value="' + k + '"' +
        (r.indexOf(k) >= 0 ? ' checked' : '') + (soi && k === 'PEDA' ? ' disabled' : '') + '> ' + ROLES_LIB[k] + (k === 'RENF' ? ' (SPV)' : '') + '</label>').join('') +
      '</div><div class="petit">Sans rôle coché : encadrant. Les rôles se cumulent.</div></div>' +
      '<div class="champ large"><label>Responsable des niveaux</label><div class="cases">' + ['JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => '<label><input type="checkbox" name="niv" value="' + n + '"' +
        (nv.indexOf(n) >= 0 ? ' checked' : '') + '> ' + n + '</label>').join('') + '</div><div class="petit">Pour un responsable de niveau : il saisit les présences de ces niveaux.</div></div>' +
      (x && !soi && (x.roles || []).indexOf('PEDA') < 0 ? blocFonctions(x) : '') +
      (x ? '<div class="champ large"><div class="cases"><label><input type="checkbox" name="mails"' + (x.mails ? ' checked' : '') + '> Reçoit les e-mails de l\'appli</label>' +
        '<label><input type="checkbox" name="actif"' + (x.actif ? ' checked' : '') + (soi ? ' disabled' : '') + '> Accès actif</label></div>' +
        (soi ? '<div class="petit">Tu ne peux ni désactiver ton propre accès ni retirer ton rôle de responsable pédagogique.</div>' : '<div class="petit">Désactiver bloque la connexion sans rien effacer ; la personne peut être réactivée plus tard.</div>') + '</div>'
        : '<div class="champ large"><div class="cases"><label><input type="checkbox" name="avecCode"> Créer un code aussi pour un renfort</label></div><div class="petit">Un code est créé d\'office pour tous, sauf pour un renfort.</div></div>') +
      '<p id="errUser" class="alerte rouge champ large" style="display:none;margin:0"></p>' +
      '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="userenreg" data-id="' + (x ? esc(x.id) : '') + '">' + (x ? 'Enregistrer' : 'Ajouter') + '</button>' +
      '<button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>';
  }
  /** v1.16 : fonctions de l'appli d'un encadrant : pour chacune « selon le rôle », édition, lecture ou non, et ses niveaux. */
  function blocFonctions(x) {
    const ex = x.fonctions || {};
    const lire = k => { const v = ex[k]; return v === true ? { m: 'E', niv: null } : v === false ? { m: 'N', niv: null } : v && v.m ? v : null; };
    const defTxt = d => LIB_MODE[d.m] + (d.m !== 'N' && d.niv.length ? ' ' + d.niv.join(', ') : '');
    return '<div class="champ large"><label>Fonctions de l\'appli</label><div class="fonc-l">' + FONCTIONS.map(([k, lib]) => {
      const v = lire(k), def = foncDefaut(x.roles || [], x.niveaux || [], k), modes = FONC_MODES[k] || ['E', 'L'];
      const nivs = v && v.niv ? v.niv : (def.niv.length ? def.niv : (x.niveaux || []));
      return '<div class="fonc" data-fonc="' + k + '"><span>' + esc(lib) + '</span><select name="fonc-' + k + '" data-act-change="foncmode">' +
        options([{ v: '', t: 'Selon le rôle (' + defTxt(def) + ')' }].concat(modes.map(m => ({ v: m, t: m === 'E' ? '✏️ Édition' : '👁 Lecture' }))).concat([{ v: 'N', t: '🚫 Non' }]), v ? v.m : '') + '</select>' +
        (FONC_NIV.indexOf(k) >= 0 ? '<div class="fonc-niv cases"' + (v && v.m !== 'N' ? '' : ' hidden') + '>' + NIVX.map(n => '<label><input type="checkbox" name="foncniv-' + k + '" value="' + n + '"' + (nivs.indexOf(n) >= 0 ? ' checked' : '') + '> ' + n + '</label>').join('') + '</div>' : '') + '</div>';
    }).join('') + '</div><div class="petit">« Selon le rôle » suit les rôles et niveaux cochés plus haut. Sinon, choisis Édition (voir et modifier), Lecture (voir seulement) ou Non, puis les niveaux des JSP concernés. ' +
      'Exemple : un encadrant qui n\'est pas responsable peut saisir les présences JSP2 et lire le livret JSP2.</div></div>';
  }
  const MAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
  function texteCode(x) { return 'Bonjour ' + x.nom.split(' ').slice(-1)[0] + ', voici ton code personnel pour l\'appli Gestion section JSP : ' + x.code + '\nAdresse de l\'appli : ' + location.origin + location.pathname.replace(/index\.html$/, ''); }
  async function copier(t) {
    try { await navigator.clipboard.writeText(t); toast('Copié.'); } catch (e) { window.prompt('Copie ce texte :', t); }
  }

  /* ---------- Délégations (Profil) ---------- */
  function blocDelegations() {
    const l = S.data.delegations || [], peda = aRole('PEDA');
    if (!peda && !l.length) return '';
    const ligne = g => '<div class="deleg"><div><b>' + esc(g.date.split('-').reverse().join('/')) + '</b> · ' + esc(g.nom) + '<div class="petit">' +
      esc(g.droits.join(', ')) + ' · ' + esc(g.niveaux.join(', ')) + '</div></div>' +
      (peda ? '<button class="btn lien" data-act="delegsuppr" data-id="' + esc(g.id) + '">Retirer</button>' : '') + '</div>';
    if (!peda) return '<div class="bloc"><h3>Mes délégations</h3>' + l.map(ligne).join('') + '</div>';
    const pers = (S.data.personnes || []).filter(p => p.code && p.id !== moi().id);
    return '<div class="bloc"><h3>Délégations</h3><p class="petit">Pour une date donnée, une personne peut remplir la fiche de suivi, saisir les présences ou (étape 3) noter le livret d\'un niveau.</p>' +
      (l.length ? l.map(ligne).join('') : '<p class="petit">Aucune délégation à venir.</p>') +
      '<form id="fDeleg" class="champs" style="margin-top:12px">' +
      '<div class="champ"><label>Date</label><input type="date" name="date" value="' + auj() + '"></div>' +
      '<div class="champ"><label>Personne</label><select name="uid">' + options(pers.map(p => ({ v: p.id, t: p.nom })), '', '— Choisir —') + '</select></div>' +
      '<div class="champ large"><label>Niveaux</label><div class="cases">' + ['JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => '<label><input type="checkbox" name="niv" value="' + n + '"> ' + n + '</label>').join('') + '</div></div>' +
      '<div class="champ large"><label>Droits</label><div class="cases">' + ['Fiche', 'Présences', 'Livret'].map(n => '<label><input type="checkbox" name="droit" value="' + n + '"> ' + n + '</label>').join('') + '</div></div>' +
      '<div class="champ large"><button class="btn principal" type="button" data-act="delegajout">Ajouter la délégation</button></div></form></div>';
  }

  function rendreConnexion() {
    fermerPanneau();
    app.innerHTML = '<div class="connexion"><img class="logo" src="icons/logo-connexion.png" alt="Logo JSP UT Truchtersheim"><h1 style="margin:0">Gestion section JSP</h1>' +
      '<p class="petit">Section JSP de Truchtersheim</p>' +
      '<form id="fConnexion"><input id="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="CODE" aria-label="Code personnel">' +
      '<button class="btn principal" type="submit">Se connecter</button></form><p id="errConnexion" class="alerte rouge" style="display:none"></p>' +
      '<p class="petit">Ton code personnel t\'est donné par le responsable pédagogique.</p></div>';
    const f = document.getElementById('fConnexion');
    f.onsubmit = async ev => {
      ev.preventDefault();
      const b = f.querySelector('button'), e = document.getElementById('errConnexion');
      b.disabled = true; b.textContent = 'Connexion…'; e.style.display = 'none';
      const err = await connexion(document.getElementById('code').value);
      if (err) { b.disabled = false; b.textContent = 'Se connecter'; e.textContent = err; e.style.display = 'block'; }
    };
  }

  /* ================= SOIRÉE : onglets, présences, fiche de suivi ================= */

  /** Prochaine délégation reçue (aujourd'hui ou plus tard). */
  function prochaineDeleg() { const a = auj(); return mesDeleg().filter(g => g.date >= a).sort((x, y) => x.date.localeCompare(y.date))[0] || null; }
  const libDroits = g => g.droits.map(d => d === 'Presences' || d === 'Présences' ? 'présences' : d === 'Fiche' ? 'fiche de suivi' : d === 'Livret' ? 'livret' : d).join(', ');
  function soireeOccupee() { const so = S.soiree; return !!(so && so.onglets && so.onglets.some(x => ongletModifie(x) || x.archiveEnAttente || Object.values(x.p || {}).some(p => p.enAttente))); }
  /** Prépare tout seul la soirée d'un encadrant qui a reçu une délégation : un onglet par niveau délégué. */
  function preparerDelegation() {
    if (aRole('PEDA')) return false;
    const g = prochaineDeleg(); if (!g || !g.niveaux.length || S.delegIgnoree === g.id) return false;
    const so = S.soiree;
    if (so && so.date === g.date) {
      let ajout = false;
      g.niveaux.forEach(n => { if (!so.onglets.some(o => niveauxDe(o.niveau).indexOf(n) >= 0) && so.onglets.length < MAX_ONGLETS) { so.onglets.push(nouvelOnglet(g.date, n)); ajout = true; } });
      so.onglets.forEach(o => { if (niveauxDe(o.niveau).some(n => g.niveaux.indexOf(n) >= 0)) o.deleg = g.id; });
      if (ajout) sauver();
      return ajout;
    }
    if (so && so.onglets && so.onglets.length && (soireeOccupee() || so.date >= auj())) return false;
    const p = propositions(g.date), niv = [];
    p.niveaux.forEach(t => { if (niveauxDe(t).every(n => g.niveaux.indexOf(n) >= 0) && niv.indexOf(t) < 0) niv.push(t); });
    g.niveaux.forEach(n => { if (!niv.some(t => niveauxDe(t).indexOf(n) >= 0)) niv.push(n); });
    const onglets = niv.slice(0, MAX_ONGLETS).map(n => { const o = nouvelOnglet(g.date, n); o.deleg = g.id; return o; });
    S.soiree = { date: g.date, onglets: onglets, actif: onglets[0].id, deleg: g.id };
    sauver();
    return true;
  }
  function bandeauDeleg(o) {
    if (aRole('PEDA')) return '';
    const g = mesDeleg().find(x => x.date === S.soiree.date && niveauxDe(o.niveau).some(n => x.niveaux.indexOf(n) >= 0));
    if (!g && niveauxDe(o.niveau).some(n => leaderCeSoir(S.soiree.date, n))) return '<div class="bandeau-deleg">🎯 <b>Leader du cours</b> du ' + esc(dateLongue(S.soiree.date)) + '<br><span>Comme leader, tu as ce soir les présences, le livret et la fiche de suivi de ce cours.</span></div>';
    return g ? '<div class="bandeau-deleg">🤝 <b>Délégation</b> du responsable pédagogique pour le ' + esc(dateLongue(g.date)) + ' · ' + esc(g.niveaux.join(', ')) +
      '<br><span>Tu remplis : ' + esc(libDroits(g)) + '.</span></div>' : '';
  }

  function vueSoiree() {
    const bascule = '<div class="filtres"><button class="puce' + (sousVue === 'soiree' ? ' actif' : '') + '" data-act="sousvue" data-v="soiree">Soirée</button>' +
      (S.dataF ? '<button class="puce' + (sousVue === 'archives' ? ' actif' : '') + '" data-act="sousvue" data-v="archives">Fiches archivées</button>' : '') + '</div>';
    if (!saisieSoiree() && S.dataF) sousVue = 'archives'; // fiche de suivi en lecture seulement : les fiches archivées
    if (sousVue === 'archives' && S.dataF) return (saisieSoiree() ? bascule : '') + vueArchives();
    preparerDelegation();
    const so = S.soiree, gD = prochaineDeleg();
    const autreDeleg = gD && !aRole('PEDA') && so && so.date !== gD.date ? '<div class="alerte">🤝 Tu as une délégation pour le ' + esc(dateLongue(gD.date)) + ' (' + esc(gD.niveaux.join(', ') ) + '). ' +
      'Termine ou envoie la soirée en cours, elle sera ensuite préparée toute seule. <button class="btn lien" data-act="ouvrirdeleg">Ouvrir quand même</button></div>' : '';
    if (!so || !so.onglets || !so.onglets.length) return bascule + vuePreparation();
    let o = ongletParId(so.actif) || so.onglets[0]; so.actif = o.id;
    const tabs = so.onglets.map(x => '<button class="tab' + (x.id === o.id ? ' actif' : '') + (x.archive ? ' archivee-tab' : '') + '" data-act="tab" data-id="' + x.id + '">' + esc(x.niveau || '?') +
      (x.archive ? ' ✓' : x.archiveEnAttente ? ' ⏳' : '') + '</button>').join('') +
      (so.onglets.length < MAX_ONGLETS ? '<button class="tab plus" data-act="ajouteronglet" aria-label="Ajouter un onglet">＋</button>' : '');
    const lv = niveauxDe(o.niveau), peutF = droitFiche(so.date, o.niveau), presOk = lv.some(n => lecturePres(so.date, n));
    const livOk = !!(S.dataE && S.dataE.ref) && lv.some(n => lectureLivret(so.date, n));
    const dispo = [presOk && 'presences', livOk && 'livret', peutF && 'fiche'].filter(Boolean);
    if (dispo.length && dispo.indexOf(o.section) < 0 && o.section !== 'envoi') o.section = dispo[0];
    const verrou = !!(o.archive || o.archiveEnAttente);
    return bascule + autreDeleg +
      '<div class="soiree-tete"><div><b>Soirée du ' + esc(dateLongue(so.date)) + '</b><div class="petit">' + so.onglets.length + ' fiche(s) · enregistré sur cet appareil à chaque modification</div></div>' +
      '<button class="btn lien" data-act="nouvellesoiree">Changer de soirée</button></div>' +
      '<div class="tabs">' + tabs + '</div>' +
      '<div class="onglet-tete"><div class="champ"><label>Niveau de cette fiche</label><select data-act-change="ongletniveau"' + (verrou ? ' disabled' : '') + '>' +
      options(NIVEAUX_FICHE, o.niveau) + '</select></div>' +
      '<button class="btn lien" data-act="fermeronglet">Fermer cet onglet</button></div>' + bandeauDeleg(o) +
      (dispo.length ? etapesSoiree(o, dispo.concat(['envoi'])) : '') +
      (!dispo.length ? '<div class="alerte">Tu n\'as pas de droit sur ' + esc(o.niveau) + ' ce jour-là.</div>' :
        (o.section === 'envoi' ? vueEnvoiSoiree(o, lv) : o.section === 'fiche' ? vueFiche(o) : o.section === 'livret' ? vueLivret(o) : vuePresences(o)) + suivantSoiree(o, dispo.concat(['envoi'])));
  }

  /* ----- v1.25 : la soirée en étapes (Présences, Livret, Fiche, Envoi), on passe librement de l'une à l'autre ----- */
  const ETAPES = { presences: 'Présences', livret: 'Livret', fiche: 'Fiche', envoi: 'Envoi' };
  function etapeFaite(o, k, lv) {
    if (k === 'presences') return lv.every(n => !o.p[n] || o.p[n].envoye);
    if (k === 'livret') return !livretAEnvoyer(o);
    if (k === 'fiche') return !!o.archive;
    return !S.outbox.length;
  }
  function etapesSoiree(o, l) {
    const lv = niveauxDe(o.niveau), i0 = l.indexOf(o.section);
    return '<ol class="etapes" aria-label="Étapes de la soirée">' + l.map((k, i) => { const fait = k !== o.section && etapeFaite(o, k, lv);
      return '<li><button class="etape' + (k === o.section ? ' on' : fait ? ' fait' : '') + '" data-act="section" data-v="' + k + '"' + (k === o.section ? ' aria-current="step"' : '') + '><span class="etape-n">' + (fait ? '✓' : i + 1) + '</span><span>' + ETAPES[k] + '</span></button></li>'; }).join('') + '</ol>' +
      (i0 > 0 ? '' : '');
  }
  function suivantSoiree(o, l) {
    const i = l.indexOf(o.section), p = l[i - 1], s = l[i + 1];
    return '<div class="pied-etapes">' + (p ? '<button class="btn contour" data-act="section" data-v="' + p + '">‹ ' + ETAPES[p] + '</button>' : '<span></span>') +
      (s ? '<button class="btn principal" data-act="section" data-v="' + s + '">Suivant : ' + (s === 'envoi' ? 'l\'envoi' : ETAPES[s].toLowerCase()) + ' ›</button>' : '') + '</div>';
  }
  function vueEnvoiSoiree(o, lv) {
    const ligne = (t, etat) => '<div class="env-l"><span>' + t + '</span>' + etat + '</div>';
    const att = S.outbox.length, bg = swReg && swReg.sync;
    return '<div class="bloc"><h3>Où en sont les envois ?</h3>' +
      lv.filter(n => droitPres(S.soiree.date, n)).map(n => ligne('Présences ' + n, o.p[n] && o.p[n].envoye ? '<span class="statut valide">✓ envoyées</span>' : boiteEtat('pres', o, n))).join('') +
      lv.filter(n => S.dataE && S.dataE.ref && lectureLivret(S.soiree.date, n)).map(n => ligne('Livret ' + n, livretAEnvoyer(o) ? boiteEtat('livret', o, n) : '<span class="statut valide">✓ à jour</span>')).join('') +
      (droitFiche(S.soiree.date, o.niveau) ? ligne('Fiche de suivi', o.archive ? '<span class="statut valide">✓ ' + esc(o.archive.id) + '</span>' : boiteEtat('fiche', o, '')) : '') + '</div>' +
      '<div class="bloc env-' + (att ? 'att' : 'ok') + '"><h3>' + (att ? att + ' envoi(s) en route' : 'Tout est envoyé') + '</h3><p class="petit">' +
      (att ? (bg ? 'Tu peux fermer l\'appli : les envois partiront tout seuls, dès que le réseau le permet.' : 'Tu peux quitter l\'appli : les envois partent tout de suite en arrière-plan. S\'il reste quelque chose, il repartira à la prochaine ouverture.') :
        'Les présences, le livret et la fiche sont dans les Sheets. Tu peux revenir sur une étape à tout moment pour corriger : la même fiche est mise à jour.') + '</p>' +
      (att ? '<div class="btns"><button class="btn contour" data-act="actualiser">Envoyer maintenant</button></div>' : '') + '</div>';
  }

  /* ----- Préparation d'une soirée ----- */
  function propositions(date) {
    const vus = [], l = [];
    (S.data.cours || []).filter(c => c.date === date && c.statut !== ST.REV).sort((a, b) => (a.heure || '').localeCompare(b.heure || '')).forEach(c => {
      const t = normaliserTranche(c.tranche);
      l.push(c);
      if (vus.indexOf(t) < 0) vus.push(t);
    });
    return { niveaux: vus, cours: l };
  }
  function vuePreparation() {
    if (!prep) { const p = propositions(auj()); prep = { date: auj(), n: Math.max(1, Math.min(MAX_ONGLETS, p.niveaux.length)), niveaux: p.niveaux.slice() }; }
    const p = propositions(prep.date);
    while (prep.niveaux.length < prep.n) prep.niveaux.push(p.niveaux.find(x => prep.niveaux.indexOf(x) < 0) || 'JSP1');
    return '<div class="bloc"><h3>Préparer la soirée</h3>' +
      '<div class="champs"><div class="champ"><label>Date</label><input type="date" data-act-change="prepdate" value="' + esc(prep.date) + '"></div>' +
      '<div class="champ"><label>Nombre de fiches</label><select data-act-change="prepn">' + options([1, 2, 3, 4, 5], prep.n) + '</select></div></div>' +
      (p.cours.length ? '<div class="info" style="margin-top:12px"><b>Au planning ce jour-là :</b><br>' + p.cours.map(c => esc(c.tranche) + ' · ' + esc(c.theme) + ' (' + esc(c.heure || '—') + ', ' + duree(c.duree) + ')' +
        (c.statut !== ST.VAL ? ' — ' + esc(libStatut(c.statut).toLowerCase()) : '')).join('<br>') + '</div>' : '<p class="petit" style="margin-top:12px">Aucun cours au planning ce jour-là : choisis les niveaux toi-même.</p>') +
      '<div class="champs" style="margin-top:12px">' + prep.niveaux.slice(0, prep.n).map((n, i) => '<div class="champ"><label>Fiche ' + (i + 1) + '</label><select data-act-change="prepniv" data-i="' + i + '">' +
        options(NIVEAUX_FICHE, n) + '</select></div>').join('') + '</div>' +
      '<div class="btns"><button class="btn principal" data-act="ouvrirsoiree">Ouvrir la soirée</button></div></div>';
  }

  function ficheVide() {
    return { scrib: moi().nom, lieux: [], debut: '', fin: FIN_DEFAUT, effectif: '', effectifManuel: false, jspDuJour: '', conditions: '',
      encadrants: {}, intervenants: [{}, {}, {}], notesEncadrement: '', sequences: ['', '', '', ''],
      theorique: false, pratique: false, msp: false, at: false, autres: false, autresPrecision: '', respectPlanning: '',
      sportEncadrePar: '', sportDescription: '', sportObservation: '', implication: '', niveauJsp: '', difficultes: '',
      pointsARevoir: '', besoinMateriel: false, besoinOrganisation: false, besoinFormation: false, besoinAutre: false, detailsBesoins: '',
      risques: '', ecarts: '', comprehension: '', respectConsignes: '', materiel: [], pointsPositifs: '', amelioration: '', incidents: '',
      sinistre: false, charge: '', cohesion: '', discipline: '', fatigue: '', noteLibre: '', confirme: false };
  }

  /** Pré-remplit une fiche avec les cours du planning du jour pour ce(s) niveau(x). */
  function preremplir(f, date, niveau) {
    const lv = niveauxDe(niveau);
    const cours = (S.data.cours || []).filter(c => c.date === date && c.statut !== ST.REV && cyclesDe(c.tranche).some(x => lv.indexOf(x) >= 0))
      .sort((a, b) => (a.heure || '').localeCompare(b.heure || ''));
    if (!cours.length) return f;
    const lieux = S.dataF ? S.dataF.listes.lieux : [];
    const deb = cours.map(c => minutes(c.heure)).filter(x => x != null);
    if (deb.length) f.debut = hhmm(Math.min(...deb));
    cours.forEach(c => { if (c.lieu && lieux.indexOf(c.lieu) >= 0 && f.lieux.indexOf(c.lieu) < 0) f.lieux.push(c.lieu); });
    const jj = cours.map(c => c.jspJour).filter(Boolean); if (jj.length && !f.jspDuJour) f.jspDuJour = jj[0];
    // Encadrement : rien n'est coché d'office, c'est à cocher selon qui est vraiment là.
    if (S.dataF) {
      const seqs = [];
      cours.forEach(c => S.dataF.programme.filter(p => p.intitule === c.theme && lv.indexOf(p.cycle) >= 0).forEach(p => { if (seqs.indexOf(p.lib) < 0) seqs.push(p.lib); }));
      seqs.slice(0, 4).forEach((s, i) => f.sequences[i] = s);
    }
    // v1.17 : le déroulé et le matériel préparés dans « Mes cours » remplissent la fiche
    const preps = S.data ? prepPourFiche(date, niveau) : [], ps = [], ld = leaderDuCoursDate(date, niveau);
    preps.forEach(p => (p.sequences || []).forEach(q => { if (q.titre && ps.indexOf(q.titre) < 0) ps.push(q.titre); }));
    if (ps.length) { f.sequences = ['', '', '', '']; ps.slice(0, 4).forEach((t, i) => f.sequences[i] = t); }
    preps.forEach(p => (p.materiel || []).forEach(m => { if (m.lib && f.materiel.length < MAX_MAT && !f.materiel.some(x => x.des === m.lib)) f.materiel.push({ ref: '', veh: m.lieu || '', des: m.lib, operationnel: 'Oui', etat: 'Conforme', rearmement: 'OK', respAcquisition: ld, respRearmement: ld, remarques: '' }); }));
    return f;
  }

  function leaderDuCoursDate(date, niveau) { const lv = niveauxDe(niveau), c = (S.data && S.data.cours || []).find(x => x.date === date && x.statut === ST.VAL && x.leader && cyclesDe(x.tranche).some(y => lv.indexOf(y) >= 0)); return c ? c.leader : ''; }
  /** Leader du cours : celui coché dans la fiche, sinon celui prévu au planning ce jour-là pour ce niveau. */
  function leaderDuCours(o) {
    const coche = Object.keys(o.f.encadrants).find(n => o.f.encadrants[n].leader);
    if (coche) return coche;
    const lv = niveauxDe(o.niveau), c = (S.data.cours || []).filter(x => x.date === S.soiree.date && x.statut !== ST.REV && x.leader && cyclesDe(x.tranche).some(y => lv.indexOf(y) >= 0))
      .sort((a, b) => (a.heure || '').localeCompare(b.heure || ''))[0];
    return c ? c.leader : '';
  }

  function nouvelOnglet(date, niveau, base) {
    const f = base || preremplir(ficheVide(), date, niveau);
    const lv = niveauxDe(niveau);
    return { id: uuid(), niveau: niveau, section: lv.some(n => lecturePres(date, n)) ? 'presences' : lv.some(n => lectureLivret(date, n)) ? 'livret' : 'fiche', f: f, p: {}, l: {}, archive: null, archiveEnAttente: null };
  }

  function ongletActif() { return S.soiree && ongletParId(S.soiree.actif); }

  function ongletModifie(o) {
    // v1.15 : ce qui est déjà dans la file d'envoi n'est pas perdu en fermant l'onglet
    const pres = Object.values(o.p || {}).some(p => p.modifie) || Object.values(o.l || {}).some(l => Object.values(l.cells).some(c => c.modifie && !c.envoi));
    return pres || (!o.archive && !o.archiveEnAttente && JSON.stringify(o.f) !== JSON.stringify(preremplir(ficheVide(), S.soiree.date, o.niveau)));
  }

  /* ----- v1.15 : enregistrement automatique (présences, livret, fiche de suivi) -----
   * Chaque modification relance un délai de 2,5 s ; ensuite une seule opération part. Si une opération du même type attend encore
   * (pas encore partie), elle est remplacée par l'état le plus récent ; si elle est en route, un nouvel envoi suit dès son retour.
   * Le serveur met à jour la même séance / la même fiche : rien n'est jamais en double. */
  const DELAI_AUTO = 2500, minAuto = {};
  const cleAuto = (type, oid, niv) => type + '|' + oid + '|' + (niv || '');
  function planifierAuto(type, o, niv) {
    if (!o || apercuU) return;
    const k = cleAuto(type, o.id, niv);
    clearTimeout(minAuto[k]); minAuto[k] = setTimeout(() => { delete minAuto[k]; envoiAuto(type, o.id, niv); }, DELAI_AUTO);
    majEtatsAuto();
  }
  /** Envoie tout de suite ce qui attend son délai (on quitte l'écran, on change de soirée, l'appli passe en arrière-plan). */
  function viderAuto() { Object.keys(minAuto).forEach(k => { clearTimeout(minAuto[k]); delete minAuto[k]; const x = k.split('|'); if (x[0] === 'prep') prepEnvoyer(Number(x[1])); else if (x[0] === 'ev') evEnvoyer(x.slice(1).join('|')); else envoiAuto(x[0], x[1], x[2] || ''); }); }
  function envoiAuto(type, oid, niv) {
    if (apercuU) return;
    const o = ongletParId(oid); if (!o) return;
    niv = niv || '';
    const i = S.outbox.findIndex(x => x.meta && x.meta.auto === type && x.meta.onglet === oid && (x.meta.niveau || '') === niv), x = i >= 0 ? S.outbox[i] : null;
    if (x && (enVol.has(x.cle) || x.essais)) { (o.relance = o.relance || {})[type + '|' + niv] = 1; sauver(); majEtatsAuto(); return; }
    const r = AUTO[type](o, niv);
    if (!r) { if (x) { S.outbox.splice(i, 1); } sauver(); majEtatsAuto(); return; }
    // Rien n'a changé depuis le dernier envoi réussi (ex. un champ qui perd le focus) : pas de nouvel envoi
    const kk = type + '|' + niv, sig = JSON.stringify(r.donnees, (c, v) => c === 'id' && type === 'fiche' ? undefined : v); o.sig = o.sig || {};
    if (!x && o.sig[kk] === sig && !(o.erreurAuto && o.erreurAuto[kk])) { if (r.inchange) r.inchange(); sauver(); majEtatsAuto(); return; }
    o.sig[kk] = sig;
    let cle;
    if (x) { cle = x.cle = uuid(); x.donnees = r.donnees; x.libelle = r.libelle; x.cree = new Date().toISOString(); }
    else { cle = uuid(); S.outbox.push({ cle: cle, action: r.action, donnees: r.donnees, libelle: r.libelle, module: r.module, meta: { onglet: oid, niveau: niv, auto: type }, cree: new Date().toISOString() }); }
    r.marquer(cle);
    if (type === 'fiche') constaterFiche(oid, r.donnees.fiche);
    sauver(); majEtat(); majEtatsAuto(); traiterFile();
  }
  /** v1.27 : la fiche de suivi fait foi. Les encadrants présents sur la fiche sont notés disponibles ce soir-là ;
   *  ceux qui s'étaient dits disponibles sans y être passent « Pas dispo » (pour le report dans GestJSP). */
  function constaterFiche(oid, f) {
    if (!f || !f.date || !S.data.leaders) return;
    const don = { date: f.date, niveau: f.niveau, presents: (f.encadrants || []).filter(e => e.present || e.leader).map(e => e.nom) };
    const j = S.outbox.findIndex(y => y.meta && y.meta.auto === 'dispoFiche' && y.meta.onglet === oid && !enVol.has(y.cle) && !y.essais);
    if (j >= 0) { S.outbox[j].cle = uuid(); S.outbox[j].donnees = don; S.outbox[j].cree = new Date().toISOString(); }
    else S.outbox.push({ cle: uuid(), action: 'dispo.constater', donnees: don, libelle: 'Encadrants présents ' + f.niveau + ' du ' + dFr(f.date), module: 'planning', meta: { onglet: oid, auto: 'dispoFiche' }, cree: new Date().toISOString() });
  }
  /** Une modification est arrivée pendant l'envoi : on renvoie l'état à jour. */
  function relancerAuto(op) {
    const meta = op.meta || {}; if (!meta.auto) return;
    const o = ongletParId(meta.onglet), k = meta.auto + '|' + (meta.niveau || '');
    if (o && o.relance && o.relance[k]) { delete o.relance[k]; planifierAuto(meta.auto, o, meta.niveau || ''); }
  }
  function enAttenteAuto(type, o, niv) {
    const k = cleAuto(type, o.id, niv);
    if (minAuto[k]) return 'delai';
    const x = S.outbox.find(y => y.meta && y.meta.auto === type && y.meta.onglet === o.id && (y.meta.niveau || '') === (niv || ''));
    if (x) return enVol.has(x.cle) ? 'vol' : horsLigne || x.essais ? 'reseau' : 'file';
    return o.relance && o.relance[type + '|' + (niv || '')] ? 'file' : '';
  }
  /** Texte d'état affiché en tête de chaque bloc (mis à jour sans redessiner l'écran). */
  function etatAuto(type, o, niv) {
    const a = enAttenteAuto(type, o, niv), err = o.erreurAuto && o.erreurAuto[type + '|' + (niv || '')];
    if (a === 'delai' || a === 'file') return '<span class="statut attente">✎ enregistrement…</span>';
    if (a === 'vol') return '<span class="statut envoi">⏳ envoi…</span>';
    if (a === 'reseau') return '<span class="statut envoi">📴 enregistré sur l\'appareil, envoi dès que le réseau revient</span>';
    if (err) return '<span class="statut revoir" title="' + esc(err) + '">⚠️ refusé : ' + esc(err) + '</span>';
    if (type === 'pres') { const p = o.p[niv]; return !p ? '' : p.envoye ? '<span class="statut valide">✓ enregistré' + (p.envoye === 'serveur' ? '' : ' ' + esc(quand(p.envoye))) + '</span>' : '<span class="statut brouillon">rien d\'enregistré pour l\'instant</span>'; }
    if (type === 'livret') { const L = o.l && o.l[niv], n = L ? Object.values(L.cells).filter(c => c.res).length : 0; return n ? '<span class="statut valide">✓ enregistré</span>' : '<span class="statut brouillon">aucun résultat ce soir</span>'; }
    if (type === 'fiche') {
      if (o.archive) return '<span class="statut valide">✓ enregistrée dans le Sheet · ' + esc(o.archive.id) + ' · ' + esc(quand(o.archive.quand)) + '</span>';
      const m = manqueFiche(o); return m.length ? '<span class="statut brouillon">Pas encore dans le Sheet : il manque ' + esc(m.join(', ')) + '</span>' : '<span class="statut brouillon">prête</span>';
    }
    return '';
  }
  function majEtatsAuto() {
    document.querySelectorAll('.tab[data-act=tab]').forEach(b => {
      const o = ongletParId(b.getAttribute('data-id')); if (!o) return;
      const t = (o.niveau || '?') + (o.archive ? ' ✓' : o.archiveEnAttente ? ' ⏳' : '');
      if (b.textContent !== t) b.textContent = t; b.classList.toggle('archivee-tab', !!o.archive);
    });
    document.querySelectorAll('[data-etat-auto]').forEach(el => {
      const [type, oid, niv] = el.getAttribute('data-etat-auto').split('|'), o = ongletParId(oid);
      if (o) { const h = etatAuto(type, o, niv); if (el.innerHTML !== h) el.innerHTML = h; }
    });
  }
  const boiteEtat = (type, o, niv) => '<span class="etat-auto" data-etat-auto="' + type + '|' + o.id + '|' + (niv || '') + '">' + etatAuto(type, o, niv) + '</span>';
  const AUTO = {
    pres(o, niv) {
      const p = o.p[niv]; if (!p || !droitPres(S.soiree.date, niv)) return null;
      const icpOk = estICP(p.type);
      const lignes = jspDuNiveau(niv).map(j => { const x = Object.assign({ jid: j.id }, p.lignes[j.id] || ligneDefaut()); if (!icpOk) { delete x.icp; delete x.icpObs; } return x; });
      if (!lignes.length) return null;
      return { action: 'seance.presences', module: 'eval', libelle: 'Présences ' + niv + ' du ' + dFr(S.soiree.date),
        donnees: { seance: { date: S.soiree.date, niveau: niv, type: p.type, intitule: p.intitule, encadrants: moi().nom, remarque: p.remarque || '', lignes: lignes } },
        marquer: cle => { p.enAttente = cle; p.modifie = false; if (o.archive && droitFiche(S.soiree.date, o.niveau)) planifierAuto('fiche', o); }, inchange: () => { p.modifie = false; } };
    },
    livret(o, niv) {
      const L = o.l && o.l[niv]; if (!L || !droitLivret(S.soiree.date, niv)) return null;
      const cells = Object.keys(L.cells).filter(k => L.cells[k].modifie).map(k => { const [jid, iid] = k.split('|'); return { jid: jid, iid: iid, res: L.cells[k].res, obs: L.cells[k].obs || '' }; });
      if (!cells.length) return null;
      return { action: 'seance.livret', module: 'eval', libelle: 'Livret ' + niv + ' du ' + dFr(S.soiree.date) + ' (' + cells.length + ' case(s))',
        donnees: { livret: { date: S.soiree.date, niveau: niv, cellules: cells } },
        marquer: cle => { L.enAttente = cle; cells.forEach(c => L.cells[c.jid + '|' + c.iid].envoi = cle); } };
    },
    fiche(o) {
      if (!droitFiche(S.soiree.date, o.niveau) || manqueFiche(o).length) return null;
      const f = o.f, auto = effectifAuto(o), eff = f.effectifManuel ? f.effectif : (auto != null ? auto : f.effectif);
      const p = Object.assign({}, f, { date: S.soiree.date, niveau: o.niveau, effectif: Number(eff),
        encadrants: Object.keys(f.encadrants).map(n => ({ nom: n, present: !!f.encadrants[n].present, leader: !!f.encadrants[n].leader })),
        sequences: f.sequences.filter(Boolean) });
      delete p.confirme; delete p.effectifManuel;
      if (o.archive) p.id = o.archive.id;
      return { action: 'fiche.archiver', module: 'fiche', libelle: 'Fiche de suivi ' + o.niveau + ' du ' + dFr(S.soiree.date), donnees: { fiche: p },
        marquer: cle => { o.archiveEnAttente = cle; } };
    }
  };
  function manqueFiche(o) {
    const f = o.f, auto = effectifAuto(o), eff = f.effectifManuel ? f.effectif : (auto != null ? auto : f.effectif);
    const manque = [];
    if (!f.scrib) manque.push('le scrib'); if (!f.lieux.length) manque.push('le lieu');
    if (eff === '' || eff == null || isNaN(Number(eff))) manque.push('l\'effectif'); if (!Object.keys(f.encadrants).some(n => f.encadrants[n].present || f.encadrants[n].leader)) manque.push('au moins un encadrant présent');
    return manque;
  }

  /* ----- Présences ----- */
  function initPres(o, niv) {
    if (o.p[niv]) return o.p[niv];
    const date = S.soiree.date, k = date + '|' + niv, srv = S.dataE && S.dataE.seancesAppli ? S.dataE.seancesAppli[k] : null;
    const cours = (S.data.cours || []).filter(c => c.date === date && c.statut !== ST.REV && cyclesDe(c.tranche).indexOf(niv) >= 0);
    const lignes = {};
    jspDuNiveau(niv).forEach(j => lignes[j.id] = ligneDefaut());
    if (srv) srv.lignes.forEach(l => { lignes[l.jid] = Object.assign(ligneDefaut(), { disc: '', motiv: '' }, l); lignes[l.jid].icp = icpAffiche(l.icp); });
    o.p[niv] = { type: 'Cours / manœuvre', intitule: cours.map(c => c.theme).filter((x, i, a) => a.indexOf(x) === i).join(' + '), lignes: lignes,
      remarque: srv && srv.remarque ? srv.remarque : '', envoye: srv ? 'serveur' : null, modifie: false, enAttente: null };
    return o.p[niv];
  }
  function ligneDefaut() { return { pres: 'Présent', presObs: '', disc: NOTE_DEFAUT, discObs: '', motiv: NOTE_DEFAUT, motivObs: '', rem: '' }; }
  function jspDuNiveau(niv) {
    const o = S.soiree && vue === 'soiree' ? ongletActif() : null, inc = (o && o.inclus) || [];
    return (S.dataE ? S.dataE.jsp : []).filter(j => j.niveau === niv && j.statut === 'Actif' && (!enPause(j.id) || inc.indexOf(j.id) >= 0)).sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  }
  function notePauses(o, niv) {
    const l = pausesDuNiveau(niv).filter(j => !((o.inclus || []).indexOf(j.id) >= 0));
    return l.length ? '<div class="pause-note">⏸ Mis de côté : ' + l.map(j => esc(nomJsp(j)) + (S.dataE.pauses[j.id].motif ? ' <span class="petit">(' + esc(S.dataE.pauses[j.id].motif) + ')</span>' : '') +
      ' <button class="btn lien" data-act="inclure" data-jid="' + esc(j.id) + '">Il/elle est là ce soir</button>').join(' · ') + '</div>' : '';
  }

  function ligneJsp(o, niv, j, l) {
    const seg = ['Présent', 'Retard', 'Absent'].map(v => '<button class="seg-b' + (l.pres === v ? ' on ' + v.toLowerCase() : '') + '" data-act="pres" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" data-v="' + v + '">' + v + '</button>').join('');
    const notes = k => [1, 2, 3, 4].map(n => '<button class="note' + (Number(l[k]) === n ? ' on' : '') + '" data-act="note" data-k="' + k + '" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" data-v="' + n + '">' + n + '</button>').join('');
    return '<div class="jsp" id="jsp-' + niv + '-' + esc(j.id) + '"><div class="jsp-haut"><span class="nom">' + esc(j.label) + '</span><div class="seg">' + seg + '</div></div>' +
      (l.pres !== 'Présent' ? '<input class="petit-champ" data-pl="presObs" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" value="' + esc(l.presObs) + '" placeholder="Motif (facultatif)">' : '') +
      (l.pres !== 'Absent' ? '<div class="notes"><span class="grp"><span>Discipline</span>' + notes('disc') + '</span><span class="grp"><span>Motivation</span>' + notes('motiv') + '</span></div>' : '') +
      (estICP(o.p[niv] && o.p[niv].type) && l.pres !== 'Absent' ? blocICP(niv, j, l) : '') +
      '<input class="petit-champ" data-pl="rem" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" value="' + esc(l.rem) + '" placeholder="Remarque (facultatif)"></div>';
  }
  const ICP = [['ICP_LL', 'Luc Léger', 'palier'], ['ICP_COOP', 'Cooper', 'm'], ['ICP_POMP', 'Pompes', 'nb'], ['ICP_TRAC', 'Tractions', 'nb'], ['ICP_KILLY', 'Killy', 'm:s'], ['ICP_GAIN', 'Gainage', 'm:s']];
  const estICP = t => /ICP/i.test(String(t || ''));
  const mmss = x => x === '' || x == null || isNaN(x) ? '' : Math.floor(x / 60) + ':' + pad(Math.round(x) % 60);
  function icpAffiche(v) { const o = {}; ICP.forEach(k => { const x = v ? v[k[0]] : ''; o[k[0]] = x === '' || x == null ? '' : k[2] === 'm:s' ? mmss(Number(x)) : String(x); }); return o; }
  function blocICP(niv, j, l) {
    const v = l.icp || {};
    return '<div class="icp">' + ICP.map(k => '<label><span>' + k[1] + ' <i>' + k[2] + '</i></span><input data-icp="' + k[0] + '" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" value="' + esc(v[k[0]] || '') + '"' +
      ' inputmode="' + (k[2] === 'm:s' ? 'text' : 'decimal') + '" placeholder="' + (k[2] === 'm:s' ? '1:25' : '—') + '"></label>').join('') +
      '<input class="petit-champ" data-pl="icpObs" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" value="' + esc(l.icpObs || '') + '" placeholder="Observation ICP (facultatif)"></div>';
  }

  function vuePresences(o) {
    if (!S.dataE) return '<div class="alerte">Liste des JSP indisponible : connecte-toi une fois avec du réseau pour la charger.</div>';
    const date = S.soiree.date;
    return niveauxDe(o.niveau).map(niv => {
      if (!lecturePres(date, niv)) return '<div class="alerte">Présences ' + niv + ' : pas de droit pour toi ce jour-là.</div>';
      const p = initPres(o, niv), jsps = jspDuNiveau(niv), ls = !droitPres(date, niv);
      const c = { Présent: 0, Retard: 0, Absent: 0 }; jsps.forEach(j => c[(p.lignes[j.id] || {}).pres || 'Présent']++);
      return '<div class="bloc"><div class="bloc-tete"><h3>Présences ' + niv + '</h3>' + (ls ? '<span class="statut brouillon">👁 lecture seule</span>' : boiteEtat('pres', o, niv)) + '</div>' +
        (ls ? '<p class="petit">Tu vois ce qui a été enregistré pour ' + niv + ' sans pouvoir le modifier.</p><fieldset class="lecture-seule" disabled>' : '') +
        '<div class="petit" id="cpt-' + niv + '">' + c.Présent + ' présent(s) · ' + c.Retard + ' retard(s) · ' + c.Absent + ' absent(s)</div>' +
        '<div class="champs" style="margin:10px 0"><div class="champ"><label>Type de séance</label><select data-pf="type" data-niv="' + niv + '">' + options(S.dataE.types, p.type) + '</select></div>' +
        '<div class="champ"><label>Intitulé (contenu)</label><input data-pf="intitule" data-niv="' + niv + '" value="' + esc(p.intitule) + '"></div></div>' +
        (jsps.length ? jsps.map(j => ligneJsp(o, niv, j, p.lignes[j.id] || (p.lignes[j.id] = ligneDefaut()))).join('')
          : '<div class="vide">Aucun JSP actif en ' + niv + '.</div>') + notePauses(o, niv) +
        '<div class="champs" style="margin-top:12px"><div class="champ large"><label>Remarque générale : motivation et discipline des JSP pendant le cours</label>' +
        '<textarea data-pf="remarque" data-niv="' + niv + '" placeholder="Ambiance du groupe, implication, comportement… (facultatif, jamais visible par les JSP)">' + esc(p.remarque || '') + '</textarea></div></div>' +
        (ls ? '</fieldset>' : '<p class="petit">💾 Tout s\'enregistre automatiquement quelques secondes après chaque modification (sur l\'appareil, puis dans le Sheet dès qu\'il y a du réseau).</p>') +
        '<p class="petit">Discipline et motivation : 1 = insuffisant · 2 = fragile · 3 = bien · 4 = très bien. Tout le monde part à 4 : ne change que ce qui s\'en écarte. Toucher à nouveau une note l\'efface.</p></div>';
    }).join('');
  }

  function majLigneJsp(o, niv, jid) {
    const el = document.getElementById('jsp-' + niv + '-' + jid), j = jspDuNiveau(niv).find(x => x.id === jid);
    if (el && j) el.outerHTML = ligneJsp(o, niv, j, o.p[niv].lignes[jid]);
    const c = { Présent: 0, Retard: 0, Absent: 0 }; jspDuNiveau(niv).forEach(x => c[(o.p[niv].lignes[x.id] || {}).pres || 'Présent']++);
    const cpt = document.getElementById('cpt-' + niv); if (cpt) cpt.textContent = c.Présent + ' présent(s) · ' + c.Retard + ' retard(s) · ' + c.Absent + ' absent(s)';
  }

  /** Effectif présent (présents + retards) connu pour l'onglet : saisie locale, sinon séances déjà enregistrées. */
  function effectifAuto(o) {
    let total = 0, connu = false;
    niveauxDe(o.niveau).forEach(niv => {
      const p = o.p[niv];
      if (p && (p.envoye || p.modifie || p.enAttente)) { connu = true; Object.values(p.lignes).forEach(l => { if (l.pres !== 'Absent') total++; }); return; }
      const s = S.dataE && (S.dataE.seances || []).filter(x => x.date === S.soiree.date && x.niveau === niv).pop();
      if (s) { connu = true; total += s.presents + s.retards; }
    });
    return connu ? total : null;
  }

  /* ----- Fiche de suivi ----- */
  function vueFiche(o) {
    if (!S.dataF) return '<div class="alerte">Listes de la fiche indisponibles : connecte-toi une fois avec du réseau pour les charger.</div>';
    const f = o.f, F = S.dataF, Op = F.options, lv = niveauxDe(o.niveau);
    const txt = (k, lab, large, ph) => '<div class="champ' + (large ? ' large' : '') + '"><label>' + lab + '</label><input data-f="' + k + '" value="' + esc(f[k]) + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '></div>';
    const zone = (k, lab) => '<div class="champ large"><label>' + lab + '</label><textarea data-f="' + k + '">' + esc(f[k]) + '</textarea></div>';
    const sel = (k, lab, l, large) => '<div class="champ' + (large ? ' large' : '') + '"><label>' + lab + '</label><select data-f="' + k + '">' + options(l, f[k], '—') + '</select></div>';
    const cas = (k, lab) => '<label><input type="checkbox" data-f="' + k + '"' + (f[k] ? ' checked' : '') + '> ' + lab + '</label>';
    const pers = (S.data.personnes || []).slice().sort((a, b) => (a.renfort - b.renfort) || a.nom.localeCompare(b.nom, 'fr'));
    Object.keys(f.encadrants).forEach(n => { if (!pers.some(p => p.nom === n)) pers.push({ nom: n, renfort: false }); });
    const noms = pers.map(p => p.nom);
    const jsps = jspsDuJour(f.jspDuJour);
    const auto = effectifAuto(o), eff = f.effectifManuel ? f.effectif : (auto != null ? auto : f.effectif);
    const progr = F.programme.filter(p => lv.indexOf(p.cycle) >= 0).map(p => p.lib);
    return '<div class="fiche">' +
      '<div class="bloc"><div class="bloc-tete"><h3>Enregistrement</h3>' + boiteEtat('fiche', o, '') + '</div>' +
      '<p class="petit" style="margin:4px 0 0">💾 La fiche s\'enregistre toute seule dans le Sheet dès que le scrib, le lieu, l\'effectif et au moins un encadrant présent sont remplis. Chaque modification ensuite met à jour la même fiche.</p></div>' +
      '<div class="bloc"><h3>Informations générales</h3><div class="champs">' +
      '<div class="champ"><label>Scrib <span class="oblig">*</span></label><select data-f="scrib">' + options(noms, f.scrib, '—') + '</select></div>' +
      '<div class="champ"><label>JSP du jour</label><select data-f="jspDuJour">' + options(jsps, f.jspDuJour, '—') + '</select></div>' +
      '<div class="champ large"><label>Lieu(x) <span class="oblig">*</span></label><div class="cases">' + F.listes.lieux.map(l => '<label><input type="checkbox" data-lieu="' + esc(l) + '"' + (f.lieux.indexOf(l) >= 0 ? ' checked' : '') + '> ' + esc(l) + '</label>').join('') + '</div></div>' +
      '<div class="champ"><label>Début</label><input type="time" data-f="debut" value="' + esc(f.debut) + '"></div>' +
      '<div class="champ"><label>Fin</label><input type="time" data-f="fin" value="' + esc(f.fin) + '"></div>' +
      '<div class="champ"><label>Effectif JSP présents <span class="oblig">*</span></label><input type="number" min="0" step="1" inputmode="numeric" data-f="effectif" value="' + esc(eff) + '"></div>' +
      '<div class="champ"><label>&nbsp;</label><div class="petit" id="calcDuree"></div></div>' +
      '<div class="champ large petit" id="effAuto">' + (auto != null ? 'Effectif d\'après les présences : ' + auto + (f.effectifManuel && String(f.effectif) !== String(auto) ? ' · <button class="btn lien" data-act="effauto">reprendre ce chiffre</button>' : '') : 'Effectif calculé automatiquement dès que les présences sont saisies.') + '</div>' +
      zone('conditions', 'Conditions particulières (météo, contraintes…)') + '</div></div>' +

      '<div class="bloc"><h3>Encadrement</h3><div class="enc-tete"><span></span><span>Présent</span><span>Leader</span></div>' +
      '<p class="petit">Rien n\'est coché d\'avance : coche ceux qui sont là. Les repères ★ leader, appui et dispo viennent du planning de la soirée.</p>' +
      pers.map(p => { const e = f.encadrants[p.nom] || {}, cs = (S.data.cours || []).filter(c => c.date === S.soiree.date && auPlanning(c)), rep = cs.some(c => c.leader === p.nom) ? '<span class="statut attente">★ leader</span>' : cs.some(c => appuisDe(c).indexOf(p.nom) >= 0) ? '<span class="statut attente">appui</span>' : estDispo(S.soiree.date, p.nom) ? '<span class="statut valide">dispo</span>' : '';
        return '<div class="enc"><span>' + esc(p.nom) + (p.renfort ? ' <span class="badge">renfort</span>' : '') + ' ' + rep + '</span>' +
        '<input type="checkbox" data-enc="' + esc(p.nom) + '" data-k="present"' + (e.present ? ' checked' : '') + ' aria-label="Présent">' +
        '<input type="checkbox" data-enc="' + esc(p.nom) + '" data-k="leader"' + (e.leader ? ' checked' : '') + ' aria-label="Leader"></div>'; }).join('') +
      '<div class="info" id="calcEnc" style="margin-top:8px"></div>' +
      '<details' + (f.intervenants.some(i => i && (i.nom || i.structure || i.role)) ? ' open' : '') + '><summary>Intervenants extérieurs</summary>' +
      [0, 1, 2].map(i => { const v = f.intervenants[i] || {}; return '<div class="iv"><div class="iv-titre">Intervenant ' + (i + 1) + '</div><div class="champs">' +
        [['nom', 'Nom'], ['structure', 'Structure'], ['role', 'Rôle']].map(k => '<div class="champ"><label>' + k[1] + '</label><input data-iv="' + i + '" data-k="' + k[0] + '" value="' + esc(v[k[0]]) + '"></div>').join('') + '</div></div>'; }).join('') +
      '</details>' + '<div class="champs" style="margin-top:8px">' + zone('notesEncadrement', 'Notes encadrement') + '</div></div>' +

      '<div class="bloc"><h3>Organisation du cours</h3><div class="champs">' +
      [0, 1, 2, 3].map(i => '<div class="champ large"><label>Séquence ' + (i + 1) + '</label><select data-seq="' + i + '">' + options(progr.concat(f.sequences[i] && progr.indexOf(f.sequences[i]) < 0 ? [f.sequences[i]] : []), f.sequences[i], '—') + '</select></div>').join('') +
      '<div class="champ large"><label>Méthodes pédagogiques</label><div class="cases">' + cas('theorique', 'Théorique') + cas('pratique', 'Pratique') + cas('msp', 'MSP') + cas('at', 'AT') + cas('autres', 'Autres') + '</div></div>' +
      txt('autresPrecision', 'Autres : précisez', true) + sel('respectPlanning', 'Respect du planning', Op.respectPlanning) + '</div></div>' +

      '<div class="bloc"><h3>Séance de sport</h3><div class="champs">' + sel('sportEncadrePar', 'Encadrée par', noms) +
      zone('sportDescription', 'Description de la séance') + zone('sportObservation', 'Observation / remarque') + '</div></div>' +

      '<div class="bloc"><h3>Déroulement pédagogique</h3><div class="champs">' + sel('implication', 'Implication / motivation', Op.implication) +
      sel('niveauJsp', 'Niveau des JSP', Op.niveauJsp) + zone('difficultes', 'Difficultés rencontrées') + '</div></div>' +

      '<div class="bloc"><h3>Suivi et actions</h3><div class="champs">' + zone('pointsARevoir', 'Points à revoir lors de la prochaine séance') +
      '<div class="champ large"><label>Besoins identifiés</label><div class="cases">' + cas('besoinMateriel', 'Matériel') + cas('besoinOrganisation', 'Organisation') +
      cas('besoinFormation', 'Formation encadrants') + cas('besoinAutre', 'Autre') + '</div></div>' + zone('detailsBesoins', 'Détails des besoins') + '</div></div>' +

      '<div class="bloc"><h3>Sécurité</h3><div class="champs">' + zone('risques', 'Risques identifiés') + zone('ecarts', 'Écarts de comportement') + '</div>' +
      '<div class="champs paire">' + sel('comprehension', 'Compréhension des consignes', Op.ouiNon) + sel('respectConsignes', 'Respect des consignes', Op.ouiNon) + '</div></div>' +

      blocMateriel(o) +

      '<div class="bloc"><h3>Bilan qualitatif</h3><div class="champs">' + zone('pointsPositifs', 'Points positifs') + zone('amelioration', 'Amélioration') +
      zone('incidents', 'Incidents / faits marquants') + '<div class="champ large"><div class="cases">' + cas('sinistre', 'Déclaration de sinistre créée') + '</div>' +
      (f.sinistre ? '<div class="alerte rouge" style="margin:6px 0 0">🚨 Sinistre déclaré : à signaler au responsable de section.</div>' : '') + '</div></div></div>' +

      '<div class="bloc"><h3>Charge pédagogique et ambiance</h3><div class="champs">' + sel('charge', 'Charge pédagogique', Op.charge) + sel('cohesion', 'Cohésion', Op.etoiles) +
      sel('discipline', 'Discipline', Op.etoiles) + sel('fatigue', 'Fatigue', Op.etoiles) + '</div></div>' +

      '<div class="bloc"><h3>Note libre</h3><div class="champs">' + zone('noteLibre', 'Note libre') + '</div></div>' +

      '<div class="bloc"><div class="bloc-tete"><h3>Enregistrement</h3>' + boiteEtat('fiche', o, '') + '</div><div class="btns">' +
      (S.soiree.onglets.length < MAX_ONGLETS ? '<button class="btn contour" data-act="dupliquer">Nouvelle fiche, autre niveau (garder les infos communes)</button>' : '') +
      (o.archive || o.archiveEnAttente ? '' : '<button class="btn contour" data-act="viderfiche">Vider la fiche</button>') + '</div>' +
      '<p class="petit">Pas de bouton « Enregistrer » : chaque modification part toute seule. Une correction faite plus tard (même un autre jour) met à jour la fiche du Sheet tant que cet onglet est ouvert ; sinon, elle s\'ajoute comme erratum depuis « Fiches archivées ».' +
      (o.archive || o.archiveEnAttente ? '' : ' « Vider » remet la fiche comme à l\'ouverture (infos du planning) ; les présences ne sont pas touchées.') + '</p></div></div>';
  }

  function blocMateriel(o) {
    const f = o.f, F = S.dataF, noms = (S.data.personnes || []).map(p => p.nom);
    f.materiel.forEach(m => ['respAcquisition', 'respRearmement'].forEach(k => { if (m[k] && noms.indexOf(m[k]) < 0) noms.push(m[k]); }));
    const lignes = f.materiel.map((m, i) => '<div class="mat"><div class="mat-tete"><b>' + esc((m.veh ? m.veh + ' · ' : '') + m.des) + '</b><button class="btn lien" data-act="delmat" data-i="' + i + '">Retirer</button></div><div class="champs">' +
      [['operationnel', 'Opérationnel', F.options.ouiNon], ['etat', 'État après cours', F.options.etat], ['rearmement', 'Réarmement', F.options.rearmement],
        ['respAcquisition', 'Resp. acquisition', noms], ['respRearmement', 'Resp. réarmement', noms]].map(x =>
        '<div class="champ"><label>' + x[1] + '</label><select data-mat="' + i + '" data-k="' + x[0] + '">' + options(x[2], m[x[0]], '—') + '</select></div>').join('') +
      '<div class="champ large"><label>Remarques / problèmes</label><input data-mat="' + i + '" data-k="remarques" value="' + esc(m.remarques) + '"></div></div></div>').join('');
    return '<div class="bloc"><h3>Matériel et logistique <span class="petit">(' + f.materiel.length + '/' + MAX_MAT + ')</span></h3>' +
      '<p class="petit" style="margin-top:0">Responsable acquisition et réarmement : le leader du cours est proposé, à changer si besoin.</p>' + lignes +
      (f.materiel.length < MAX_MAT ? '<div class="champs" style="margin-top:8px"><div class="champ"><label>Véhicule / emplacement</label><select data-act-change="matveh">' + options(F.listes.vehicules, matFiltre.veh, 'Tous') + '</select></div>' +
        '<div class="champ"><label>Rechercher</label><input id="matq" data-matq="1" value="' + esc(matFiltre.q) + '" placeholder="ex. lance, ARI, lot…"></div></div>' +
        '<div id="matRes">' + resultatsMateriel() + '</div>' +
        '<div class="champs" style="margin-top:8px"><div class="champ large"><label>Autre matériel (hors inventaire)</label><input id="matLibre" placeholder="Désignation libre"></div></div>' +
        '<div class="btns" style="margin-top:6px"><button class="btn contour" data-act="addmatlibre">Ajouter ce matériel</button></div>' : '') + '</div>';
  }

  function resultatsMateriel() {
    const q = matFiltre.q.trim().toLowerCase();
    if (!q && !matFiltre.veh) return '<p class="petit">Choisis un véhicule ou tape un mot pour trouver le matériel.</p>';
    const l = S.dataF.materiel.filter(m => (!matFiltre.veh || m.veh === matFiltre.veh) && (!q || (m.des + ' ' + m.cat).toLowerCase().indexOf(q) >= 0)).slice(0, 30);
    if (!l.length) return '<p class="petit">Aucun matériel ne correspond.</p>';
    return '<div class="mat-res">' + l.map(m => '<button class="mat-item" data-act="addmat" data-ref="' + esc(m.ref) + '"><span>' + esc(m.veh) + ' · ' + esc(m.des) + '</span><span class="petit">' + esc(m.cat) + ' ＋</span></button>').join('') + '</div>';
  }

  /** Mises à jour légères (sans tout redessiner) : durée, encadrement suffisant. */
  function majCalculs() {
    const o = ongletActif(); if (!o || vue !== 'soiree') return;
    const f = o.f, d = document.getElementById('calcDuree'), e = document.getElementById('calcEnc');
    if (d) { const a = minutes(f.debut), b = minutes(f.fin); d.textContent = a != null && b != null ? 'Durée : ' + duree(((b - a + 1440) % 1440) / 60) : ''; }
    if (e) {
      const nb = Object.values(f.encadrants).filter(x => x.present || x.leader).length;
      const auto = effectifAuto(o), eff = Number(f.effectifManuel ? f.effectif : (auto != null ? auto : f.effectif)) || 0;
      const req = eff <= 6 ? 1 : eff <= 12 ? 2 : eff <= 18 ? 3 : Math.ceil(eff / 6);
      e.className = nb >= req ? 'info' : 'alerte';
      e.textContent = nb + ' encadrant(s) présent(s) · ' + (eff ? (nb >= req ? '✅ encadrement suffisant' : '⚠️ ' + req + ' encadrants requis pour ' + eff + ' JSP') : 'effectif non renseigné') +
        ' · repère RIOFE : 1 encadrant jusqu\'à 6 JSP, 2 jusqu\'à 12, 3 jusqu\'à 18.';
    }
  }

  /** Copie des infos communes (comme l'option « Même cours – autre niveau » du Sheet). */
  function infosCommunes(f) {
    const n = ficheVide();
    ['scrib', 'lieux', 'debut', 'fin', 'conditions', 'encadrants', 'intervenants', 'notesEncadrement', 'sportEncadrePar', 'sportDescription', 'sportObservation']
      .forEach(k => n[k] = JSON.parse(JSON.stringify(f[k])));
    return n;
  }

  /* ----- Fiches archivées ----- */
  function vueArchives() {
    const q = archQ.trim().toLowerCase();
    const l = S.dataF.index.filter(x => !q || [x.id, x.date.split('-').reverse().join('/'), x.niveau, x.scrib, x.lieu, x.encadrants, x.sequences.join(' ')].join(' ').toLowerCase().indexOf(q) >= 0);
    return '<div class="champ" style="margin-bottom:10px"><input id="archq" data-archq="1" value="' + esc(archQ) + '" placeholder="Rechercher : date, niveau, encadrant, séquence…"></div>' +
      '<div id="archRes">' + listeArchives(l) + '</div>';
  }
  function listeArchives(l) {
    if (!l.length) return '<div class="vide">Aucune fiche archivée ne correspond.</div>';
    return l.map(x => '<button class="carte" data-act="lirefiche" data-id="' + esc(x.id) + '"><div class="jour"><div class="j">' + dObj(x.date).getDate() + '</div><div class="s">' + MOIS[dObj(x.date).getMonth()].slice(0, 4) + '.</div></div>' +
      '<div class="corps"><div class="ligne-haut"><span class="badge">' + esc(x.niveau) + '</span>' + (x.anomalies ? '<span class="statut revoir">' + x.anomalies + ' anomalie(s) matériel</span>' : '') +
      (x.sinistre ? '<span class="statut revoir">sinistre</span>' : '') + (x.errata ? '<span class="statut attente">' + x.errata + ' erratum</span>' : '') + '</div>' +
      '<div class="titre">' + esc(x.sequences[0] || x.id) + '</div><div class="meta">' + esc(x.id) + ' · ' + esc(x.effectif) + ' JSP · scrib ' + esc(x.scrib) + '</div></div></button>').join('');
  }

  async function lireFiche(id) {
    ouvrirPanneau('<h2>' + esc(id) + '</h2><p class="petit">Chargement…</p>');
    let rep;
    try { rep = await appel('fiche.lire', { id: id }, 'fiche'); } catch (e) { ouvrirPanneau('<h2>' + esc(id) + '</h2><div class="alerte">' + esc(e.message) + ' La consultation d\'une fiche archivée demande du réseau.</div>'); return; }
    if (!rep.ok) { ouvrirPanneau('<h2>' + esc(id) + '</h2><div class="alerte rouge">' + esc(rep.erreur) + '</div>'); return; }
    const c = rep.fiche.champs, sauf = ['ID fiche', 'Texte de recherche'];
    const lignes = Object.keys(c).filter(k => sauf.indexOf(k) < 0 && c[k] !== '' && c[k] !== 'Non' && c[k] != null).map(k => '<dt>' + esc(k) + '</dt><dd>' + esc(c[k]) + '</dd>').join('');
    const mat = rep.fiche.materiel.length ? '<h3>Matériel</h3>' + rep.fiche.materiel.map(m => '<div class="alerte' + (m['État après cours'] === 'Anomalies' ? ' rouge' : '') + '" style="margin-bottom:6px"><b>' + esc((m['Véhicule / emplacement'] ? m['Véhicule / emplacement'] + ' · ' : '') + m['Matériel']) + '</b><br>' +
      esc(['Opérationnel : ' + (m['Opérationnel'] || '—'), m['État après cours'], m['Réarmement'], m['Remarques / problèmes']].filter(Boolean).join(' · ')) + '</div>').join('') : '';
    const err = rep.fiche.errata.length ? '<h3>Errata</h3>' + rep.fiche.errata.map(x => '<div class="info" style="margin-bottom:6px"><b>' + esc(quand(x.date)) + ' · ' + esc(x.auteur) + '</b><br>' + esc(x.texte) + '</div>').join('') : '';
    const peut = aRole('PEDA') || c['Scrib'] === moi().nom;
    ouvrirPanneau('<div class="detail"><h2>' + esc(id) + '</h2><dl>' + lignes + '</dl>' + mat + err +
      (peut ? '<h3>Ajouter un erratum</h3><div class="champ large"><textarea id="erratum" placeholder="Correction à ajouter (la fiche d\'origine ne change pas)"></textarea></div>' +
        '<div class="btns"><button class="btn principal" data-act="erratum" data-id="' + esc(id) + '">Ajouter l\'erratum</button></div>' : '') +
      (aRole('PEDA') ? '<div class="btns"><button class="btn contour" data-act="pdfsuivi" data-id="' + esc(id) + '">📄 Fiche de suivi (PDF)</button></div>' : '') + '</div>');
  }

  /* ================= LIVRET FÉDÉRAL (soirée) ================= */
  const RES = ['A', 'EVA', 'NA'], RES_LIB = { A: 'Acquis', EVA: 'En voie d\'acquisition', NA: 'Non acquis' };
  let lvCeSoir = false, lvMode = 'noter', lvQ = '', lvFermees = new Set(), evMemo = null, evMemoSrc = null;

  /** Dernière évaluation connue : « JSP|ligne|niveau » → [résultat, date, nb d'évaluations, observation, encadrant]. */
  function evIdx() {
    if (evMemoSrc === S.dataE && evMemo) return evMemo;
    evMemo = {}; evMemoSrc = S.dataE;
    const e = (S.dataE && S.dataE.evals) || {};
    Object.keys(e).forEach(jid => e[jid].forEach(x => { evMemo[jid + '|' + x[0] + '|' + x[1]] = [x[2], x[3], x[4], x[5], x[6]]; }));
    return evMemo;
  }
  /** Auto-positionnement du JSP sur une ligne : ['S'|'P'|'A', date] ou undefined. */
  function apDe(jid, iid) { const a = S.dataE && S.dataE.autopos && S.dataE.autopos[jid]; return a ? a[iid] : undefined; }
  function refNiveau(niv) { const d = String(niv).slice(3); return ((S.dataE && S.dataE.ref) || []).filter(i => i.niv.indexOf(d) >= 0).sort((a, b) => a.ordre - b.ordre); }
  function nomCourt(j) { return (j.prenom || '') + ' ' + String(j.nom || '').trim().charAt(0).toUpperCase() + '.'; }
  function livretAEnvoyer(o) { let n = 0; Object.values(o.l || {}).forEach(l => Object.values(l.cells).forEach(c => { if (c.modifie) n++; })); return n; }

  /** État du livret du soir pour un niveau : résultats du serveur + modifications faites sur cet appareil. */
  function initLivret(o, niv) {
    o.l = o.l || {};
    const L = o.l[niv] = o.l[niv] || { cells: {}, enAttente: null };
    const k = S.soiree.date + '|' + niv, srv = S.dataE && S.dataE.seancesAppli && S.dataE.seancesAppli[k];
    const vus = {};
    ((srv && srv.livret) || []).forEach(c => {
      const key = c.jid + '|' + c.iid; vus[key] = 1;
      const loc = L.cells[key];
      if (!loc || !loc.modifie) L.cells[key] = { res: c.res, obs: c.obs, rep: c.rep, enc: c.enc };
    });
    Object.keys(L.cells).forEach(key => { if (!vus[key] && !L.cells[key].modifie) delete L.cells[key]; });
    return L;
  }
  function absentsDu(o, niv) {
    const a = {}, p = o.p && o.p[niv];
    if (p) Object.keys(p.lignes).forEach(j => { if (p.lignes[j].pres === 'Absent') a[j] = 1; });
    else { const srv = S.dataE && S.dataE.seancesAppli && S.dataE.seancesAppli[S.soiree.date + '|' + niv]; ((srv && srv.lignes) || []).forEach(l => { if (l.pres === 'Absent') a[l.jid] = 1; }); }
    return a;
  }

  function vueLivret(o) {
    if (!S.dataE || !S.dataE.ref) return '<div class="alerte">Livret indisponible : connecte-toi une fois avec du réseau pour le charger.</div>';
    const date = S.soiree.date;
    const outils = '<div class="lv-outils"><div class="seg"><button class="seg-b' + (lvMode === 'noter' ? ' on présent' : '') + '" data-act="lvmode" data-v="noter">Toucher = résultat</button>' +
      '<button class="seg-b' + (lvMode === 'obs' ? ' on présent' : '') + '" data-act="lvmode" data-v="obs">Toucher = observation</button></div>' +
      '<input class="lv-q" data-lvq="1" value="' + esc(lvQ) + '" placeholder="Chercher une connaissance…"></div>';
    return outils + '<div id="lvTables">' + tablesLivret(o) + '</div>';
  }
  function tablesLivret(o) {
    const date = S.soiree.date;
    return niveauxDe(o.niveau).map(niv => {
      if (!lectureLivret(date, niv)) return '<div class="alerte">Livret ' + niv + ' : pas de droit pour toi ce jour-là.</div>';
      const lsL = !droitLivret(date, niv);
      const L = initLivret(o, niv), jsps = jspDuNiveau(niv), abs = absentsDu(o, niv), soir = lignesCeSoir(niv);
      const lignes = refNiveau(niv).filter(it => !lvCeSoir || !soir.size || soir.has(it.id));
      const etat = lsL ? '<span class="statut brouillon">👁 lecture seule</span>' : boiteEtat('livret', o, niv);
      let corps = '', partie = '';
      const q = lvQ.trim().toLowerCase();
      lignes.forEach(it => {
        if (q && (it.lib + ' ' + it.partie).toLowerCase().indexOf(q) < 0) return;
        if (it.partie !== partie) {
          partie = it.partie; const ferme = lvFermees.has(niv + '|' + partie) && !q;
          const nb = lignes.filter(x => x.partie === partie).length;
          corps += '<tr class="lv-partie"><th data-act="lvpartie" data-k="' + esc(niv + '|' + partie) + '">' + (ferme ? '▸ ' : '▾ ') + esc(partie) + ' <span>(' + nb + ')</span></th><td colspan="' + jsps.length + '"></td></tr>';
        }
        if (lvFermees.has(niv + '|' + it.partie) && !q) return;
        corps += '<tr' + (soir.has(it.id) ? ' class="ce-soir"' : '') + '><th class="lv-lib" title="' + esc(it.lib) + '"><div>' + (soir.has(it.id) ? '★ ' : '') + esc(it.lib) + '</div></th>' + jsps.map(j => celluleLivret(L, niv, j, it, abs[j.id])).join('') + '</tr>';
      });
      return '<div class="bloc"><div class="bloc-tete"><h3>Livret ' + niv + '</h3>' + etat + '</div>' +
        '<div class="petit" style="margin:4px 0 8px">' + lignes.length + ' connaissances · ' + jsps.length + ' JSP. En gris : dernier résultat connu. Touche une case : vide → A → EVA → NA → vide.' +
        (soir.size ? ' ★ = liée au cours de ce soir.' : '') + '</div>' +
        (soir.size ? '<div class="filtres" style="margin:0 0 8px"><button class="puce' + (lvCeSoir ? ' actif' : '') + '" data-act="lvcesoir">★ Seulement ce soir (' + soir.size + ')</button></div>' : '') +
        notePauses(o, niv) +
        (jsps.length ? '<div class="lv-wrap"><table class="lv"><thead><tr><th class="lv-coin">Connaissance</th>' +
          jsps.map(j => '<th class="lv-jsp' + (abs[j.id] ? ' abs' : '') + '" title="' + esc(j.label) + '">' + esc(nomCourt(j)) + (abs[j.id] ? '<small>absent</small>' : '') + '</th>').join('') +
          '</tr></thead><tbody>' + (corps || '<tr><td class="petit" style="padding:12px">Aucune connaissance ne correspond.</td></tr>') + '</tbody></table></div>' : '<div class="vide">Aucun JSP actif en ' + niv + '.</div>') +
        '<div class="lv-legende"><span class="res-A">A</span> acquis <span class="res-EVA">EVA</span> en voie <span class="res-NA">NA</span> non acquis (crée un APC) · <span class="lv-obs-ex">•</span> observation · ✓ déjà reporté dans GestJSP · ' + AP.S[0] + AP.P[0] + AP.A[0] + ' ressenti du JSP (Espace JSP)</div>' +
        '<p class="petit">💾 Chaque case s\'enregistre toute seule quelques secondes après avoir été touchée. Un « NA » crée ou complète l\'APC automatiquement.</p></div>';
    }).join('');
  }

  function celluleLivret(L, niv, j, it, absent) {
    const c = L.cells[j.id + '|' + it.id], prev = evIdx()[j.id + '|' + it.id + '|' + niv];
    const id = 'lc-' + niv + '-' + j.id + '-' + it.id;
    if (absent && !(c && c.res)) return '<td class="lc abs" id="' + esc(id) + '"></td>';
    const res = c && c.res, ap = apDe(j.id, it.id);
    const prevTxt = !res && prev ? '<span class="prec res-' + prev[0] + '">' + prev[0] + '</span>' : '';
    return '<td class="lc' + (res ? ' res-' + res : '') + (c && c.modifie ? ' mod' : '') + '" id="' + esc(id) + '" data-act="lcell" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" data-iid="' + it.id + '"' +
      ' title="' + esc(j.label + ' — ' + it.lib + (prev ? ' · dernier : ' + prev[0] + ' le ' + prev[1].split('-').reverse().join('/') + ' (' + prev[2] + ' éval.)' : '') + (c && c.obs ? ' · ' + c.obs : '') + (ap ? ' · le JSP se sent : ' + AP[ap[0]][1] + ' (' + dFr(ap[1]) + ')' : '')) + '">' +
      (res ? '<b>' + res + '</b>' : prevTxt) + (c && c.obs ? '<i class="lv-obs"></i>' : '') + (c && c.rep ? '<i class="lv-rep">✓</i>' : '') + (ap ? '<i class="lv-ap ap-' + ap[0] + '">' + AP[ap[0]][0] + '</i>' : '') + '</td>';
  }
  function majCellule(o, niv, jid, iid) {
    const el = document.getElementById('lc-' + niv + '-' + jid + '-' + iid), j = jspDuNiveau(niv).find(x => x.id === jid), it = refNiveau(niv).find(x => x.id === iid);
    if (el && j && it) el.outerHTML = celluleLivret(o.l[niv], niv, j, it, absentsDu(o, niv)[jid]);
  }
  function changerCellule(o, niv, jid, iid, res, obs) {
    const L = o.l[niv], key = jid + '|' + iid, c = L.cells[key] || (L.cells[key] = { res: '', obs: '' });
    c.res = res; c.obs = res ? (obs !== undefined ? obs : c.obs) : ''; c.modifie = true;
    majCellule(o, niv, jid, iid); sauverBientot(); planifierAuto('livret', o, niv);
  }
  function panneauObs(o, niv, jid, iid) {
    const j = jspDuNiveau(niv).find(x => x.id === jid), it = refNiveau(niv).find(x => x.id === iid), c = o.l[niv].cells[jid + '|' + iid] || {}, prev = evIdx()[jid + '|' + iid + '|' + niv];
    ouvrirPanneau('<h2>' + esc(j ? j.label : jid) + '</h2><div class="petit">' + esc(it ? it.partie + ' › ' + it.lib : iid) + '</div>' +
      (prev ? '<div class="info" style="margin-top:8px">Dernier résultat : <b>' + prev[0] + '</b> le ' + prev[1].split('-').reverse().join('/') + ' (' + prev[2] + ' évaluation(s))' + (prev[3] ? '<br>« ' + esc(prev[3]) + ' »' : '') + '</div>' : '') +
      (c.rep ? '<div class="alerte" style="margin-top:8px">Déjà reporté dans GestJSP : une correction sera ajoutée comme nouvelle évaluation.</div>' : '') +
      '<div class="seg lv-choix" style="margin-top:12px">' + RES.map(r => '<button class="seg-b res-' + r + (c.res === r ? ' on' : '') + '" data-act="lvres" data-v="' + r + '">' + r + '</button>').join('') + '</div>' +
      '<div class="champ large" style="margin-top:10px"><label>Observation</label><textarea id="lvObs" placeholder="Ce qui a été observé (facultatif)">' + esc(c.obs || '') + '</textarea></div>' +
      '<div class="btns"><button class="btn principal" data-act="lvobsok" data-niv="' + niv + '" data-jid="' + esc(jid) + '" data-iid="' + iid + '">OK</button>' +
      '<button class="btn contour" data-act="lvobsok" data-vider="1" data-niv="' + niv + '" data-jid="' + esc(jid) + '" data-iid="' + iid + '">Effacer le résultat</button></div>');
    lvChoix = c.res || '';
  }
  let lvChoix = '';

  /** Après un envoi réussi : la copie locale du serveur est mise à jour (pas besoin d'attendre la prochaine synchro). */
  function livretEnvoye(op, rep) {
    const meta = op.meta || {}, o = ongletParId(meta.onglet), d = op.donnees.livret, k = d.date + '|' + d.niveau;
    if (S.dataE) {
      S.dataE.seancesAppli = S.dataE.seancesAppli || {};
      const srv = S.dataE.seancesAppli[k] = S.dataE.seancesAppli[k] || { sea: rep.sea, lignes: [], livret: [] };
      srv.livret = srv.livret || [];
      d.cellules.forEach(c => {
        const i = srv.livret.findIndex(x => x.jid === c.jid && x.iid === c.iid);
        if (!c.res) { if (i >= 0 && !srv.livret[i].rep) srv.livret.splice(i, 1); return; }
        const v = { jid: c.jid, iid: c.iid, res: c.res, obs: c.obs, enc: moi().nom, rep: false };
        if (i >= 0) srv.livret[i] = v; else srv.livret.push(v);
      });
    }
    if (o && o.l && o.l[d.niveau]) {
      const L = o.l[d.niveau];
      if (L.enAttente === op.cle) L.enAttente = null;
      d.cellules.forEach(c => { const x = L.cells[c.jid + '|' + c.iid]; if (x && x.envoi === op.cle) { delete x.envoi; if (x.res === c.res && (x.obs || '') === (c.obs || '')) { x.modifie = false; if (vue === 'soiree' && document.getElementById('lc-' + d.niveau + '-' + c.jid + '-' + c.iid)) majCellule(o, d.niveau, c.jid, c.iid); } } });
    }
  }

  /* ================= SUIVI DES JSP : livret individuel, APC, report GestJSP ================= */
  let jspVue = 'liste', jspSel = null, jspNiv = 'Tous', jspQ = '', apcTous = false, jspRetires = false;
  const STATUT_APC_CLS = { 'À planifier': 'revoir', 'Planifié': 'attente', 'À reconduire': 'revoir', 'Réalisé – acquis': 'valide', 'Réalisé – en voie': 'brouillon', 'Acquis en séance': 'valide', 'Annulé': 'brouillon' };
  const APC_OUVERTS = ['À planifier', 'Planifié', 'À reconduire'];
  const resBadge = r => r ? '<span class="rb res-' + r + '">' + r + '</span>' : '<span class="rb ne">—</span>';
  const dFr = iso => iso ? iso.split('-').reverse().join('/') : '';

  function synthese(jid, niv) {
    const st = { A: 0, EVA: 0, NA: 0, NE: 0, total: 0 }, idx = evIdx();
    refNiveau(niv).forEach(it => { st.total++; const d = idx[jid + '|' + it.id + '|' + niv]; if (d && st[d[0]] !== undefined) st[d[0]]++; else st.NE++; });
    return st;
  }
  function barreSynthese(st) {
    const pc = k => st.total ? (100 * st[k] / st.total) : 0;
    return '<div class="synth-barre"><span class="res-A" style="width:' + pc('A') + '%"></span><span class="res-EVA" style="width:' + pc('EVA') + '%"></span><span class="res-NA" style="width:' + pc('NA') + '%"></span></div>' +
      '<div class="petit">' + st.A + ' acquis · ' + st.EVA + ' en voie · ' + st.NA + ' non acquis · ' + st.NE + ' non évalué(s) sur ' + st.total + '</div>';
  }

  /** Onglet JSP pour ceux qui ne suivent aucun niveau : responsable planning (programme), responsable habillement (échanges). */
  const ongletJspSansNiveau = () => !!(S.dataE && (S.dataE.progEval || S.dataE.echanges)) || habOk() || (apiOk('eval') && !!S.dataE && peut('memos')) || !!(S.dataE && (S.dataE.quizSuivi || []).length && peut('quizsuivi'));
  function vueJsp() {
    const E = S.dataE;
    if ((!E || !E.ref && !E.echanges && !(E.quizSuivi && peut('quizsuivi'))) && !habOk() && !(E && peut('memos'))) return '<div class="alerte">Données du livret indisponibles : connecte-toi une fois avec du réseau.</div>';
    const Ez = E || {}, peda = Ez.droitsLivret && Ez.droitsLivret.report, suit = niveauxSuivis().length > 0;
    const nApc = (Ez.apc || []).filter(a => APC_OUVERTS.indexOf(a.statut) >= 0).map(a => a.id).filter((x, i, l) => l.indexOf(x) === i).length;
    const nEch = habOk() ? S.dataH.echanges.filter(x => !x.archive).length : Ez.echanges ? (Ez.echanges.liste || []).filter(x => !x.archive).length : 0;
    // Toutes les vues en tuiles (plus de bande à faire glisser)
    const T = [];
    if (suit) T.push(['liste', '🎓', 'JSP']);
    if (Ez.apc && peut('apc')) T.push(['apc', '🧩', 'APC', nApc]);
    if (Ez.carnet) T.push(['carnets', '✍️', 'Carnets', nbCarnetsNouveaux()]);
    if (Ez.quiz || nivE('quiz').length) T.push(['quiz', '🧠', 'Quiz d\'entraînement', peda && Ez.quiz ? Ez.quiz.erreurs.length : 0]);
    if (Ez.quizSuivi && peut('quizsuivi')) T.push(['quizsuivi', '🎯', 'Quiz de suivi']);
    if (peda) T.push(['report', '📤', 'À reporter GestJSP', (Ez.report || []).length]);
    if (peda || (suit && Ez.stats)) T.push(['stats', '📊', 'Statistiques']);
    if (Ez.progEval && Ez.ref) T.push(['programme', '🗺️', 'Programme']);
    if (Ez.echanges || habOk()) T.push(['habillement', '🧥', 'Habillement', nEch]);
    if (peutE('memos')) T.push(['memos', '📄', 'Fiches mémo']); else if (peut('memos')) T.push(['memosenc', '📄', 'Fiches mémo']);
    if (peda && !apercuU) T.push(['connexions', '👋', 'Connexions']);
    if (peda) T.push(['passage', '🏁', 'Fin de saison']);
    const ok = v => T.some(t => t[0] === v) || (v === 'fiche' && suit);
    if (!ok(jspVue) && jspVue !== 'outils') jspVue = T.length ? T[0][0] : 'liste';
    // v1.25 : « Les JSP » d'un côté, les outils rangés en 3 groupes de l'autre
    const outils = T.filter(t => t[0] !== 'liste');
    if (jspVue === 'outils' && outils.length) return (suit ? segJsp('outils') : '') + vueOutilsJsp(outils);
    const tool = outils.find(t => t[0] === jspVue);
    const tete = tool ? (suit ? segJsp('outils') : '') + (suit || outils.length > 1 ? '<button class="btn lien" data-act="jspvue" data-v="outils">‹ Outils</button>' : '') + '<h2 class="titre-vue">' + esc(tool[2]) + '</h2>' : suit && outils.length ? segJsp('liste') : '';
    if (jspVue === 'apc') return tete + vueApc();
    if (jspVue === 'quiz') return tete + vueQuizEnc();
    if (jspVue === 'carnets') return tete + vueCarnets();
    if (jspVue === 'stats') return tete + vueStats();
    if (jspVue === 'passage') return tete + vuePassage();
    if (jspVue === 'programme') return tete + vueProgramme();
    if (jspVue === 'habillement') return tete + vueEchanges();
    if (jspVue === 'memos') return tete + vueMemos();
    if (jspVue === 'memosenc') return tete + vueMemosEnc();
    if (jspVue === 'quizsuivi') return tete + vueQuizSuivi();
    if (jspVue === 'report') return tete + vueReport();
    if (jspVue === 'connexions') return tete + vueConnexions();
    if (jspVue === 'fiche' && jspSel) return tete + vueFicheJsp(jspSel);
    jspVue = 'liste';
    return tete + vueListeJsp();
  }
  const segJsp = v => '<div class="seg2" role="tablist"><button role="tab" class="' + (v === 'liste' ? 'on' : '') + '" data-act="jspvue" data-v="liste">Les JSP</button><button role="tab" class="' + (v === 'outils' ? 'on' : '') + '" data-act="jspvue" data-v="outils">Outils</button></div>';
  const OUTILS_G = [['Suivre les JSP', ['apc', 'carnets', 'quizsuivi', 'connexions']], ['Réviser et préparer', ['quiz', 'memos', 'memosenc', 'programme']], ['Gérer la section', ['stats', 'report', 'habillement', 'passage']]];
  const OUTILS_S = { apc: ['puzzle', 'Ateliers personnalisés à planifier et suivre'], carnets: ['crayon', 'Notes et ressentis écrits par les JSP'], quizsuivi: ['cible', 'Quiz envoyés après un cours'], connexions: ['onde', 'Qui ouvre son espace JSP'],
    quiz: ['ampoule', 'Banque de questions d\'entraînement'], memos: ['livre', 'Fiches mémo par cours et par thème'], memosenc: ['livre', 'Fiches mémo par cours et par thème'], programme: ['carte', 'Couverture du programme par niveau'],
    stats: ['stats', 'Présences, livret, encadrants'], report: ['envoi', 'Évaluations à recopier dans GestJSP'], habillement: ['tenue', 'Demandes, dotations et stock'], passage: ['trophee', 'Passage de niveau en fin de saison'] };
  function vueOutilsJsp(T) {
    return OUTILS_G.map(([g, ids]) => { const l = T.filter(t => ids.indexOf(t[0]) >= 0); return l.length ? '<h3 class="groupe-t">' + g + '</h3><div class="liste-m">' + l.map(t => '<button class="ligne-m" data-act="jspvue" data-v="' + t[0] + '"><span class="ligne-ic">' + ICO[(OUTILS_S[t[0]] || ['grille'])[0]] + '</span><span class="ligne-t"><b>' + esc(t[2]) + '</b><small>' + esc((OUTILS_S[t[0]] || ['', ''])[1]) + '</small></span>' + (t[3] ? '<span class="compte">' + t[3] + '</span>' : '') + '<span class="chev" aria-hidden="true">›</span></button>').join('') + '</div>' : ''; }).join('');
  }

  /* ----- v1.12 : gestion de l'habillement (API du Sheet habillement : responsable habillement et responsable pédagogique) ----- */
  let habVue = 'demandes', habQ = '', habNiv = 'Tous';
  const habOk = () => !!(S.dataH && S.dataH.jsps);
  const sansRef = l => String(l || '').replace(/^ART-\d+ · /, '');
  function vueHab() {
    const H = S.dataH, enCours = H.echanges.filter(x => !x.archive), incompl = Object.keys(H.dotation).filter(k => H.dotation[k].manque.length).length;
    const alertes = H.stock.filter(s => /Rupture|commander|Déficit/i.test(s.reco)).length;
    const p = (v, lib, n) => '<button class="puce' + (habVue === v ? ' actif' : '') + '" data-act="habvue" data-v="' + v + '">' + lib + (n ? ' <span class="compte">' + n + '</span>' : '') + '</button>';
    const attente = S.outbox.filter(o => o.module === 'hab').length;
    return '<div class="filtres">' + p('demandes', 'Demandes', enCours.length) + p('jsp', 'JSP et dotations', incompl) + p('stock', 'Stock', alertes) + '</div>' +
      (attente ? '<div class="alerte">⏳ ' + attente + ' opération(s) d\'habillement en attente d\'envoi.</div>' : '') +
      (habVue === 'jsp' ? habListeJsp() : habVue === 'stock' ? habStock() : habDemandes()) +
      '<p class="petit">Le Sheet « ' + esc(H.classeur) + ' » reste la référence : inventaire, nouvelles références, comptages et paramètres s\'y font. <a href="' + esc(H.url) + '" target="_blank" rel="noopener">Ouvrir le Sheet</a></p>';
  }
  function habDemandes() {
    const H = S.dataH, enCours = H.echanges.filter(x => !x.archive), arch = H.echanges.filter(x => x.archive), l = echArch ? arch : enCours;
    const carte = x => '<div class="bloc"><div class="bloc-tete"><b>' + esc(x.jsp) + '</b><span class="statut ' + STATUT_HAB(x.statut) + '">' + esc(x.statut || '—') + '</span></div>' +
      '<div><b>' + esc(x.cat) + '</b>' + (x.actuelle || x.souhaitee ? ' · ' + esc(x.actuelle || '?') + ' → ' + esc(x.souhaitee || '?') : '') + (x.motif ? ' · ' + esc(x.motif) : '') + '</div>' +
      (x.precisions ? '<div class="petit">' + esc(x.precisions) + '</div>' : '') +
      '<div class="petit">' + esc(x.n) + ' · demandé le ' + dFr(x.date) + (x.traitePar ? ' · ' + esc(x.traitePar) : '') + (x.traite ? ' · traité le ' + dFr(x.traite) : '') + (x.aff ? ' · ' + esc(x.aff) : '') + '</div>' +
      (x.reponse ? '<div class="obj hab-rep">💬 ' + esc(x.reponse) + '</div>' : '') +
      (x.archive || x.cle ? (x.cle ? '<div class="petit">⏳ envoi en attente</div>' : '') : '<div class="btns-l"><button class="btn lien" data-act="habremettre" data-j="' + esc(x.jspId) + '" data-cat="' + esc(x.cat) + '" data-ech="' + esc(x.n) + '">Remettre un article</button>' +
        '<button class="btn lien" data-act="habtraiter" data-n="' + esc(x.n) + '">Statut et réponse</button></div>') + '</div>';
    return '<div class="filtres"><button class="puce' + (echArch ? '' : ' actif') + '" data-act="echarch" data-v="0">En cours (' + enCours.length + ')</button><button class="puce' + (echArch ? ' actif' : '') + '" data-act="echarch" data-v="1">Archivées (' + arch.length + ')</button></div>' +
      '<p class="petit">« Remettre un article » enregistre la remise, la reprise de l\'ancien et clôture la demande en une fois. « Statut et réponse » suffit pour un refus ou une simple réponse.' +
      (H.mailsOk ? ' Une demande clôturée ou refusée prévient la famille par e-mail.' : ' E-mails aux familles coupés (notifications du planning).') + '</p>' +
      (l.length ? l.map(carte).join('') : '<div class="vide">' + (echArch ? 'Aucune demande archivée.' : 'Aucune demande en cours.') + '</div>');
  }
  function habListeJsp() {
    const H = S.dataH, q = habQ.trim().toLowerCase(), actifs = H.jsps.filter(j => j.statut === 'Actif');
    const l = actifs.filter(j => (habNiv === 'Tous' || j.niveau === habNiv) && (!q || j.nom.toLowerCase().indexOf(q) >= 0)).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
    const nivs = ['Tous'].concat([...new Set(actifs.map(j => j.niveau).filter(Boolean))].sort());
    const aRecup = H.jsps.filter(j => j.statut !== 'Actif' && H.encours.some(a => a.jspId === j.id));
    return '<div class="filtres">' + nivs.map(n => '<button class="puce' + (habNiv === n ? ' actif' : '') + '" data-act="habniv" data-v="' + n + '">' + n + '</button>').join('') + '</div>' +
      '<div class="champ" style="margin-bottom:8px"><input data-habq="1" value="' + esc(habQ) + '" placeholder="Chercher un JSP…"></div><div id="habRes">' +
      l.map(j => { const d = H.dotation[j.id] || { nb: 0, manque: [] }; return '<button class="carte hab-j" data-act="habjsp" data-j="' + esc(j.id) + '"><div class="corps"><b>' + esc(j.nom) + '</b> <span class="badge">' + esc(j.niveau) + '</span>' +
        '<div class="petit">' + d.nb + ' article(s) · ' + (d.manque.length ? '<span class="txt-rouge">❌ manque : ' + esc(d.manque.join(', ')) + '</span>' : '<span class="txt-vert">✅ dotation complète</span>') + '</div></div></button>'; }).join('') + '</div>' +
      (aRecup.length ? '<div class="bloc"><h3>📦 Articles à récupérer (JSP sortis)</h3>' + aRecup.map(j => '<button class="btn lien" data-act="habjsp" data-j="' + esc(j.id) + '">' + esc(j.nom) + ' (' + esc(j.statut) + ') · ' +
        H.encours.filter(a => a.jspId === j.id).length + ' article(s)</button>').join('<br>') + '</div>' : '');
  }
  function habStock() {
    const H = S.dataH, ordre = s => /Rupture|Déficit/i.test(s.reco) ? 0 : /commander/i.test(s.reco) ? 1 : /Surstock/i.test(s.reco) ? 2 : 3;
    const l = H.stock.slice().sort((a, b) => ordre(a) - ordre(b) || a.cat.localeCompare(b.cat, 'fr') || a.etiq.localeCompare(b.etiq, 'fr'));
    if (!l.length) return '<div class="vide">Onglet « Suivi stock » vide.</div>';
    let h = '', cat = null;
    l.forEach(s => {
      const k = ordre(s) < 3 ? 'Alertes' : s.cat;
      if (k !== cat) { cat = k; h += '<div class="mois">' + esc(k) + '</div>'; }
      h += '<div class="ligne-j stock-l"><div><b>' + esc(s.etiq) + '</b> · ' + esc([s.cat, s.modele, s.taille, s.couleur].filter(Boolean).join(' · ')) + '</div>' +
        '<div class="petit">En réserve <b>' + esc(s.dispo) + '</b> / ' + esc(s.total) + ' · affecté ' + esc(s.aff) + (Number(s.aEquiper) ? ' · ' + esc(s.aEquiper) + ' JSP à équiper' : '') + '</div>' +
        '<div><span class="statut ' + (ordre(s) === 0 ? 'revoir' : ordre(s) === 1 ? 'attente' : ordre(s) === 2 ? 'brouillon' : 'valide') + '">' + esc(s.reco) + (Number(s.qte) ? ' · ' + esc(s.qte) : '') + '</span></div></div>';
    });
    return '<p class="petit">Calculé par le Sheet (onglet « Suivi stock ») d\'après les tailles des JSP et le stock en réserve.</p>' + h;
  }
  /** Fiche habillement d'un JSP : articles détenus (à reprendre), remise d'un article, demande liée. Reprend les règles du panneau « Affecter » du Sheet. */
  function panneauHab(jid, pre) {
    const H = S.dataH, j = H.jsps.find(x => x.id === jid); if (!j) { toast('JSP introuvable : actualise l\'appli.', true); return; }
    pre = pre || {};
    const det = H.encours.filter(a => a.jspId === jid), dem = H.echanges.filter(e => e.jspId === jid && !e.archive && !e.cle), d = H.dotation[jid];
    const motifDef = pre.ech && H.motifs.indexOf('Demande d\'échange') >= 0 ? 'Demande d\'échange' : H.motifs[0];
    ouvrirPanneau('<h2>🧥 ' + esc(j.nom) + ' <span class="badge">' + esc(j.niveau) + '</span></h2>' + (j.statut !== 'Actif' ? '<div class="alerte">' + esc(j.statut) + ' : articles à récupérer.</div>' : '') +
      (d && d.manque.length ? '<div class="petit txt-rouge">❌ Manque : ' + esc(d.manque.join(', ')) + '</div>' : '') +
      '<form id="fHab" onsubmit="return false"><div class="bloc"><h3>Articles détenus</h3>' + (det.length ? '<p class="petit">Coche ceux qui sont rendus et choisis leur état.</p>' + det.map(a => '<div class="hab-ret"><label><input type="checkbox" name="ret" value="' + esc(a.id) + '"> <span><b>' + esc(a.cat) + '</b> · ' + esc(a.detail) + (a.qte > 1 ? ' ×' + a.qte : '') +
        '<br><span class="petit">' + esc(a.id) + ' · remis le ' + esc(a.date) + '</span></span></label><select name="etat_' + esc(a.id) + '">' + options(H.etatsRetour, H.etatsRetour[0]) + '</select></div>').join('') : '<p class="petit">Aucun article détenu.</p>') + '</div>' +
      (j.statut === 'Actif' ? '<div class="bloc"><h3>Remettre un article</h3><div class="champs">' +
        '<div class="champ large"><label>Catégorie</label><select name="cat" data-act-change="hcat">' + options(H.categories, pre.cat || '', '— Toutes —') + '</select></div>' +
        '<div class="champ large"><label>Article</label><select name="art" id="hArt" data-act-change="hart">' + habOptArt(pre.cat || '') + '</select></div>' +
        '<div class="champ large" id="hExB" style="display:none"><label>🏷️ N° de l\'exemplaire remis</label><select name="ex" id="hEx"></select></div>' +
        '<div class="champ large" id="hQB"><label>Quantité</label><input type="number" name="qte" min="1" value="1" inputmode="numeric"></div>' +
        '<div class="champ large"><label>Motif</label><select name="motif">' + options(H.motifs, motifDef) + '</select></div>' +
        '<div class="champ large"><label>Demande liée</label><select name="ech">' + options(dem.map(e => ({ v: e.n, t: e.n + ' · ' + e.cat + (e.souhaitee ? ' → ' + e.souhaitee : '') })), pre.ech || '', dem.length ? '— Aucune —' : '— Aucune demande en cours —') + '</select></div>' +
        '<div class="champ large"><label>Commentaire</label><input name="com" maxlength="500"></div></div></div>' : '') +
      '<p class="petit">Remis par : ' + esc(moi().nom) + '. Une demande liée est clôturée en même temps' + (H.mailsOk ? ' et la famille prévenue par e-mail' : '') + '.</p>' +
      '<div class="btns"><button class="btn principal" type="button" data-act="hok" data-j="' + esc(jid) + '">Enregistrer</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></form>');
    habMajEx();
  }
  function habOptArt(cat) {
    const l = S.dataH.articles.filter(a => !cat || a.cat === cat);
    return '<option value="">— Aucun (reprise seule) —</option>' + l.map(a => { const ko = !(a.dispo > 0); return '<option value="' + esc(a.label) + '"' + (ko ? ' disabled' : '') + '>' + (ko ? '⛔ ' : '') + esc(sansRef(a.label)) + ' [' + esc(a.etiq) + '] — ' + (ko ? 'rupture' : 'dispo ' + a.dispo) + '</option>'; }).join('');
  }
  function habMajEx() {
    const f = document.getElementById('fHab'); if (!f || !f.elements.art) return;
    const a = S.dataH.articles.find(x => x.label === f.elements.art.value), u = !!(a && a.unite);
    document.getElementById('hExB').style.display = u ? '' : 'none'; document.getElementById('hQB').style.display = u ? 'none' : '';
    if (u) { const ex = S.dataH.exemplaires.filter(e => e.ref === a.ref).map(e => e.code); document.getElementById('hEx').innerHTML = options(ex, '', ex.length ? '— Choisir le n° —' : '— Aucun exemplaire en réserve —'); }
  }
  function panneauHabEch(n) {
    const H = S.dataH, e = H.echanges.find(x => x.n === n); if (!e) return;
    ouvrirPanneau('<h2>Demande ' + esc(e.n) + '</h2><p><b>' + esc(e.jsp) + '</b> · ' + esc(e.cat) + (e.actuelle || e.souhaitee ? ' · ' + esc(e.actuelle || '?') + ' → ' + esc(e.souhaitee || '?') : '') + ' · ' + esc(e.motif) + '</p>' +
      (e.precisions ? '<p class="petit">' + esc(e.precisions) + '</p>' : '') +
      '<form id="fHabE" class="champs" onsubmit="return false"><div class="champ large"><label>Statut</label><select name="statut">' + options(H.statuts, e.statut) + '</select></div>' +
      '<div class="champ large"><label>Réponse au JSP</label><textarea name="reponse" maxlength="1000" placeholder="Il la lit dans son Espace JSP">' + esc(e.reponse) + '</textarea></div>' +
      '<p class="petit champ large">' + (H.mailsOk ? '« ' + esc(H.clos.join(' » ou « ')) + ' » archive la demande et prévient la famille par e-mail (avec ta réponse).' : '« ' + esc(H.clos.join(' » ou « ')) + ' » archive la demande (e-mails aux familles coupés).') + '</p>' +
      '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="hechok" data-n="' + esc(n) + '">Enregistrer</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>');
  }

  /* ----- v1.11 : demandes d'échange de tenue (responsable pédagogique et responsable habillement, lecture seule) ----- */
  let echArch = false;
  function vueEchanges() {
    if (habOk()) return vueHab();
    const X = S.dataE.echanges || {}, L = X.liste || [];
    if (X.erreur) return '<div class="alerte rouge">Sheet habillement illisible : ' + esc(X.erreur) + '</div>';
    if (X.relie === false) return '<div class="vide">Le Sheet habillement n\'est pas encore relié à l\'appli (EAPI_HAB_ID dans l\'API du livret).</div>';
    const enCours = L.filter(x => !x.archive), arch = L.filter(x => x.archive), l = echArch ? arch : enCours;
    const carte = x => '<div class="bloc"><div class="bloc-tete"><b>' + esc(x.jsp) + '</b><span class="statut ' + STATUT_HAB(x.statut) + '">' + esc(x.statut || '—') + '</span></div>' +
      '<div><b>' + esc(x.cat) + '</b>' + (x.actuelle || x.souhaitee ? ' · ' + esc(x.actuelle || '?') + ' → ' + esc(x.souhaitee || '?') : '') + (x.motif ? ' · ' + esc(x.motif) : '') + '</div>' +
      (x.precisions ? '<div class="petit">' + esc(x.precisions) + '</div>' : '') +
      '<div class="petit">' + esc(x.n) + ' · demandé le ' + dFr(x.date) + (x.traite ? ' · traité le ' + dFr(x.traite) + (x.traitePar ? ' par ' + esc(x.traitePar) : '') : '') + '</div>' +
      (x.reponse ? '<div class="obj hab-rep">💬 ' + esc(x.reponse) + '</div>' : '') + '</div>';
    return '<div class="filtres"><button class="puce' + (echArch ? '' : ' actif') + '" data-act="echarch" data-v="0">En cours (' + enCours.length + ')</button><button class="puce' + (echArch ? ' actif' : '') + '" data-act="echarch" data-v="1">Archivées (' + arch.length + ')</button></div>' +
      '<p class="petit">Le suivi se fait dans le Sheet « ' + esc(X.nom || 'Suivi habillement') + ' », onglet Échanges : change le Statut et écris la « Réponse au JSP » (il la voit dans son Espace). Une demande passe dans « Archivées » quand l\'article est remis ou la demande refusée.' +
      (X.url ? ' <a href="' + esc(X.url) + '" target="_blank" rel="noopener">Ouvrir le Sheet</a>' : '') + '</p>' +
      (l.length ? l.map(carte).join('') : '<div class="vide">' + (echArch ? 'Aucune demande archivée.' : 'Aucune demande en cours.') + '</div>');
  }

  function vueListeJsp() {
    const E = S.dataE, nivs = niveauxSuivis();
    if (jspNiv !== 'Tous' && nivs.indexOf(jspNiv) < 0) jspNiv = 'Tous';
    const q = jspQ.trim().toLowerCase();
    const voirRetires = jspRetires && E.droitsLivret && E.droitsLivret.report;
    const l = E.jsp.filter(j => (j.statut === 'Actif' || voirRetires) && nivs.indexOf(j.niveau) >= 0 && (jspNiv === 'Tous' || j.niveau === jspNiv) && (!q || j.label.toLowerCase().indexOf(q) >= 0))
      .sort((a, b) => a.niveau.localeCompare(b.niveau) || a.label.localeCompare(b.label, 'fr'));
    const apcO = {}; (E.apc || []).forEach(a => { if (APC_OUVERTS.indexOf(a.statut) >= 0) apcO[a.jid] = (apcO[a.jid] || 0) + 1; });
    let h = '', niv = '';
    l.forEach(j => {
      if (j.niveau !== niv) { niv = j.niveau; h += '<div class="mois">' + esc(niv) + '</div>'; }
      const st = synthese(j.id, j.niveau), su = (E.suivi || {})[j.id] || { ratt: [] }, nR = su.ratt.filter(x => x.statut === 'À rattraper').length;
      h += '<button class="carte jspc' + (j.statut === 'Actif' ? '' : ' retire') + '" data-act="jspfiche" data-id="' + esc(j.id) + '"><div class="corps"><div class="ligne-haut"><span class="titre">' + esc(nomJsp(j)) + '</span>' + (j.statut === 'Actif' ? '' : '<span class="statut brouillon">retiré</span>') +
        (apcO[j.id] ? '<span class="statut revoir">' + apcO[j.id] + ' APC</span>' : '') + (nR ? '<span class="statut revoir">' + nR + ' à rattraper</span>' : '') +
        (enPause(j.id) ? '<span class="statut brouillon">⏸ de côté</span>' : '') + ((E.alertes || []).some(x => x.jid === j.id) && !enPause(j.id) ? '<span class="statut alerte-b">⚠️ alerte</span>' : '') + '</div>' + barreSynthese(st) + '</div></button>';
    });
    return '<div class="filtres">' + ['Tous'].concat(nivs).map(n => '<button class="puce' + (jspNiv === n ? ' actif' : '') + '" data-act="jspniv" data-v="' + n + '">' + (n === 'Tous' ? 'Tous niveaux' : n) + '</button>').join('') + '</div>' +
      '<div class="champ" style="margin-bottom:6px"><input data-jspq="1" value="' + esc(jspQ) + '" placeholder="Chercher un JSP…"></div>' +
      (E.droitsLivret && E.droitsLivret.report ? '<label class="petit coche-retires"><input type="checkbox" data-act-change="jspretires"' + (jspRetires ? ' checked' : '') + '> Voir aussi les JSP retirés</label>' : '') +
      '<div id="jspRes">' + (h || '<div class="vide">Aucun JSP.</div>') + '</div>';
  }
  function listeJspSeule() { const t = document.createElement('div'); t.innerHTML = vueListeJsp(); const r = t.querySelector('#jspRes'); return r ? r.innerHTML : ''; }

  function vueFicheJsp(jid) {
    const E = S.dataE, j = E.jsp.find(x => x.id === jid);
    if (!j) { jspVue = 'liste'; return vueListeJsp(); }
    const su = (E.suivi || {})[jid] || { saisons: {}, ratt: [], icp: [], rem: [] }, idx = evIdx();
    const cycles = ['JSP1', 'JSP2', 'JSP3', 'JSP4'].filter(n => n === j.niveau || refNiveau(n).some(it => idx[jid + '|' + it.id + '|' + n]));
    const cyc = cycles.indexOf(S.jspCycle) >= 0 ? S.jspCycle : j.niveau;
    let lignes = '', partie = '';
    refNiveau(cyc).forEach(it => {
      if (it.partie !== partie) { partie = it.partie; lignes += '<div class="lj-partie">' + esc(partie) + '</div>'; }
      const d = idx[jid + '|' + it.id + '|' + cyc];
      const ap = apDe(jid, it.id);
      lignes += '<div class="lj"><div class="lj-lib">' + esc(it.lib) + (d && d[3] ? '<div class="petit">« ' + esc(d[3]) + ' »</div>' : '') + (ap ? '<div><span class="apb ap-' + ap[0] + '">' + AP[ap[0]][0] + ' ' + AP[ap[0]][1] + ' · ' + dFr(ap[1]) + '</span></div>' : '') + '</div><div class="lj-res">' + resBadge(d && d[0]) +
        (d ? '<div class="petit">' + dFr(d[1]) + (d[2] > 1 ? ' · ' + d[2] + ' éval.' : '') + '</div>' : '') + '</div></div>';
    });
    const apc = (E.apc || []).filter(a => a.jid === jid);
    const saisons = Object.keys(su.saisons).sort().reverse();
    const f1 = x => x == null ? '—' : String(Math.round(x * 10) / 10).replace('.', ',');
    const nR = su.ratt.filter(x => x.statut === 'À rattraper');
    return '<button class="btn lien" data-act="jspvue" data-v="liste">← Tous les JSP</button>' +
      '<div class="bloc' + (j.statut === 'Actif' ? '' : ' retire') + '"><h3>' + esc(nomJsp(j)) + '</h3><div class="petit">' + esc(j.niveau) + ' · ' + esc(j.id) + (j.statut === 'Actif' ? '' : ' · <b>retiré de la section</b>') + '</div><div style="margin-top:8px">' + barreSynthese(synthese(jid, j.niveau)) + '</div>' +
      '<div class="btns"><button class="btn contour" data-act="pdfbilan" data-jid="' + esc(jid) + '">📄 Bilan individuel (PDF)</button></div></div>' +
      (E.alertes || []).filter(x => x.jid === jid && !enPause(jid)).map(x => '<div class="alerte rouge">' + (x.type === 'absences' ? '🚪 ' : '📉 ') + esc(x.texte) + '</div>').join('') +
      (enPause(jid) ? '<div class="alerte">⏸ Mis(e) de côté' + (E.pauses[jid].jusqua ? ' jusqu\'au ' + dFr(E.pauses[jid].jusqua) : '') + (E.pauses[jid].motif ? ' · ' + esc(E.pauses[jid].motif) : '') + '</div>' : '') +
      (nR.length ? '<div class="bloc"><h3>Cours à rattraper (' + nR.length + ')</h3>' + nR.map(x => '<div class="deleg"><div><b>' + dFr(x.date) + '</b> · ' + esc(x.lib) + '</div>' +
        '<button class="btn lien" data-act="rattrape" data-sea="' + esc(x.sea) + '" data-jid="' + esc(jid) + '">Rattrapé</button></div>').join('') + '</div>' : '') +
      '<div class="bloc"><div class="bloc-tete"><h3>Livret fédéral</h3>' + (cycles.length > 1 ? '<div class="seg">' + cycles.map(n => '<button class="seg-b' + (n === cyc ? ' on présent' : '') + '" data-act="jspcycle" data-v="' + n + '">' + n + '</button>').join('') + '</div>' : '') + '</div>' +
      (cyc !== j.niveau ? '<div style="margin:6px 0">' + barreSynthese(synthese(jid, cyc)) + '</div>' : '') + resumeAutopos(jid) + lignes + '</div>' +
      (apc.length ? '<div class="bloc"><h3>APC</h3>' + apc.map(a => '<button class="apc-l" data-act="apcouvrir" data-id="' + esc(a.id) + '"><span class="statut ' + (STATUT_APC_CLS[a.statut] || '') + '">' + esc(a.statut) + '</span> <b>' + esc(a.id) + '</b> · ' + esc(a.lib) +
        (a.prevu ? ' · prévu le ' + dFr(a.prevu) : '') + '</button>').join('') + '</div>' : '') +
      '<div class="bloc"><h3>Présences et comportement</h3>' + (saisons.length ? '<table class="tab-suivi"><tr><th>Saison</th><th>Présent</th><th>Retard</th><th>Absent</th><th>Discipline</th><th>Motivation</th></tr>' +
        saisons.map(s => { const z = su.saisons[s], n = z.P + z.R + z.A; return '<tr><td>' + esc(s) + '</td><td>' + z.P + (n ? ' <small>(' + Math.round(100 * (z.P + z.R) / n) + ' %)</small>' : '') + '</td><td>' + z.R + '</td><td>' + z.A + '</td><td>' + f1(z.disc) + '</td><td>' + f1(z.motiv) + '</td></tr>'; }).join('') + '</table>' +
        '<div class="petit" style="margin-top:6px">Tendance discipline : ' + esc(su.discStat ? su.discStat.tend : '—') + ' · motivation : ' + esc(su.motivStat ? su.motivStat.tend : '—') + '</div>' : '<p class="petit">Aucune séance enregistrée.</p>') + '</div>' +
      (su.icp.length ? '<div class="bloc"><h3>Tests ICP</h3><div class="lv-wrap"><table class="tab-suivi"><tr><th>Date</th>' + ICP.map(k => '<th>' + k[1] + '</th>').join('') + '</tr>' +
        su.icp.slice().reverse().map(x => '<tr><td>' + dFr(x.date) + '</td>' + ICP.map(k => '<td>' + (x[k[0]] === '' ? '—' : k[2] === 'm:s' ? mmss(x[k[0]]) : x[k[0]]) + '</td>').join('') + '</tr>').join('') + '</table></div></div>' : '') +
      (su.rem.length ? '<div class="bloc"><h3>Remarques récentes</h3>' + su.rem.map(x => '<div class="deleg"><div><b>' + dFr(x.date) + '</b> · ' + esc(x.txt) + '<div class="petit">' + esc(x.enc) + '</div></div></div>').join('') + '</div>' : '') +
      blocEntretiens(j) + blocCarnetJsp(j) + blocQuizJsp(j) + blocEspaceJsp(j) + blocPause(j) +
      (E.droitsLivret && E.droitsLivret.report && !/^jsp retir/i.test(j.nom) ? '<div class="bloc"><h3>Départ de la section</h3>' + (j.statut === 'Actif' ?
        '<p class="petit">« Retirer » : le JSP n\'apparaît plus dans les séances, son nom reste visible en gris et tout son historique est gardé.</p><div class="btns"><button class="btn contour" data-act="jspretirer" data-jid="' + esc(jid) + '">Retirer de la section</button></div>' :
        '<div class="btns"><button class="btn contour" data-act="jspreintegrer" data-jid="' + esc(jid) + '">Réintégrer en ' + esc(j.niveau) + '</button></div>') +
        '<p class="petit" style="margin-top:10px">« Effacer » (définitif) : le nom devient « JSP retiré » partout, la date de naissance et les textes écrits sont supprimés ; les résultats et présences restent, anonymes, pour les statistiques.</p>' +
        '<div class="btns"><button class="btn danger" data-act="jspeffacer" data-jid="' + esc(jid) + '">Effacer définitivement</button></div></div>' : '');
  }

  function vueApc() {
    const E = S.dataE, par = {};
    (E.apc || []).forEach(a => (par[a.id] = par[a.id] || []).push(a));
    const ids = Object.keys(par).filter(id => apcTous || par[id].some(a => APC_OUVERTS.indexOf(a.statut) >= 0)).sort().reverse();
    return (nivE('apc').length ? '<div class="btns"><button class="btn principal" data-act="apcnouveau">＋ Ajouter un APC</button></div>' : '') +
      '<div class="filtres"><button class="puce' + (!apcTous ? ' actif' : '') + '" data-act="apctous" data-v="0">À traiter</button><button class="puce' + (apcTous ? ' actif' : '') + '" data-act="apctous" data-v="1">Tous</button></div>' +
      (ids.length ? ids.map(id => {
        const l = par[id], a = l[0], st = {}; l.forEach(x => st[x.statut] = (st[x.statut] || 0) + 1);
        return '<button class="carte" data-act="apcouvrir" data-id="' + esc(id) + '"><div class="corps"><div class="ligne-haut"><span class="badge">' + esc(a.niv) + '</span><b>' + esc(id) + '</b>' +
          Object.keys(st).map(k => '<span class="statut ' + (STATUT_APC_CLS[k] || '') + '">' + esc(k) + (l.length > 1 ? ' (' + st[k] + ')' : '') + '</span>').join('') + '</div>' +
          '<div class="titre">' + esc(a.lib) + '</div><div class="meta">' + (l.length > 1 ? '👥 ' : '👤 ') + esc(l.map(x => x.jnom).join(', ')) + '</div>' +
          '<div class="meta">Détecté le ' + dFr(a.detect) + (a.prevu ? ' · prévu le ' + dFr(a.prevu) : ' · date à fixer') + (a.enc ? ' · ' + esc(a.enc) : '') + '</div></div></button>';
      }).join('') : '<div class="vide">🎯 Aucun APC ' + (apcTous ? '' : 'à traiter') + '.</div>');
  }

  /** v1.16 : ajouter un APC à la main (un ou plusieurs JSP, ligne du livret ou sujet libre). */
  let apcNv = null;
  function panneauNouvelApc() {
    const nivs = nivE('apc'); if (!nivs.length) return;
    const Z = apcNv = apcNv && nivs.indexOf(apcNv.niv) >= 0 ? apcNv : { niv: nivs[0], type: 'livret' }, F = Z.f || {};
    const jsps = ((S.dataE && S.dataE.jsp) || []).filter(j => j.niveau === Z.niv && j.statut === 'Actif').sort((a, b) => nomJsp(a).localeCompare(nomJsp(b), 'fr'));
    const lignes = refNiveau(Z.niv), parties = [];
    lignes.forEach(it => { if (parties.indexOf(it.partie) < 0) parties.push(it.partie); });
    ouvrirPanneau('<h2>＋ Ajouter un APC</h2><form id="fApcN" class="champs" onsubmit="return false">' +
      '<div class="champ"><label>Niveau</label><select name="niv" data-act-change="apcnniv">' + options(nivs, Z.niv) + '</select></div>' +
      '<div class="champ"><label>Date prévue (facultatif)</label><input type="date" name="prevu" value="' + esc(F.prevu || '') + '"></div>' +
      '<div class="champ large"><label>JSP concerné(s)</label><div class="cases apc-jsp">' + (jsps.map(j => '<label><input type="checkbox" name="jid" value="' + esc(j.id) + '"' + ((F.jids || []).indexOf(j.id) >= 0 ? ' checked' : '') + '> ' + esc(nomJsp(j)) + '</label>').join('') || '<span class="petit">Aucun JSP actif.</span>') + '</div></div>' +
      '<div class="champ large"><label>Sujet</label><div class="seg">' + [['livret', 'Une ligne du livret'], ['libre', 'Sujet libre']].map(([v, t]) => '<button type="button" class="seg-b' + (Z.type === v ? ' on présent' : '') + '" data-act="apcntype" data-v="' + v + '">' + t + '</button>').join('') + '</div></div>' +
      (Z.type === 'livret' ? '<div class="champ large"><label>Ligne du livret ' + esc(Z.niv) + '</label>' + (lignes.length ? '<select name="iid"><option value="">— Choisir —</option>' +
        parties.map(pt => '<optgroup label="' + esc(pt) + '">' + lignes.filter(it => it.partie === pt).map(it => '<option value="' + esc(it.id) + '">' + esc(it.lib) + '</option>').join('') + '</optgroup>').join('') + '</select>'
        : '<p class="petit">Livret indisponible pour toi : choisis « Sujet libre ».</p>') + '</div>'
        : '<div class="champ large"><label>Sujet de l\'APC</label><input name="sujet" maxlength="200" placeholder="ex. Reprise des nœuds"></div>') +
      '<div class="champ large"><label>Encadrant(s) de l\'APC</label><input name="enc" value="' + esc(F.enc != null ? F.enc : moi().nom) + '" list="listePers2"><datalist id="listePers2">' + (S.data.personnes || []).map(p => '<option value="' + esc(p.nom) + '">').join('') + '</datalist></div>' +
      '<div class="champ large"><label>Objectif (facultatif)</label><textarea name="obj" maxlength="1000">' + esc(F.obj || '') + '</textarea></div>' +
      '<div class="champ large"><label>Pourquoi cet APC ? (facultatif)</label><input name="note" maxlength="500" placeholder="Ce qui a été observé" value="' + esc(F.note || '') + '"></div>' +
      '<p id="errApcN" class="alerte rouge champ large" style="display:none;margin:0"></p>' +
      '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="apcnok">Créer l\'APC</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>');
  }
  function lireApcN() {
    const f = document.getElementById('fApcN'); if (!f || !apcNv) return; const v = k => f.elements[k] ? f.elements[k].value : '';
    apcNv.f = { jids: [...f.querySelectorAll('[name=jid]:checked')].map(x => x.value), prevu: v('prevu'), enc: v('enc'), obj: v('obj'), note: v('note') };
  }
  function ouvrirApc(id) {
    const l = (S.dataE.apc || []).filter(a => a.id === id);
    if (!l.length) { toast('APC introuvable.', true); return; }
    const fermeDroit = nivE('apc').indexOf(l[0].niv) < 0, lecture = fermeDroit || (!aRole('PEDA') && l.every(x => APC_OUVERTS.indexOf(x.statut) < 0));
    const a = l[0], ch = (k, lab, zone) => '<div class="champ large"><label>' + lab + '</label>' + (zone ? '<textarea name="' + k + '">' + esc(a[k]) + '</textarea>' : '<input name="' + k + '" value="' + esc(a[k]) + '"' + (k === 'enc' ? ' list="listePers"' : '') + '>') + '</div>';
    ouvrirPanneau('<h2>' + esc(id) + ' · ' + esc(a.niv) + '</h2><div class="petit">' + (l.length > 1 ? '👥 APC de groupe (' + l.length + ' JSP)' : '👤 APC individuel') + ' · détecté le ' + dFr(a.detect) + ' (' + esc(a.sea) + ')</div>' +
      '<div class="info" style="margin-top:8px"><b>' + esc(a.part) + '</b><br>' + esc(a.lib) + (a.obso ? '<br>Observation d\'origine : « ' + esc(a.obso) + ' »' : '') + '</div>' +
      (lecture ? '<div class="alerte" style="margin-top:8px">' + (fermeDroit ? '👁 APC en lecture seule pour toi.' : '🔒 APC terminé : seul le responsable pédagogique peut le modifier.') + '</div>' : '') +
      '<form id="fApc" class="champs" style="margin-top:12px" onsubmit="return false"><fieldset class="champs" style="border:0;padding:0;margin:0;grid-column:1/-1"' + (lecture ? ' disabled' : '') + '>' +
      '<div class="champ"><label>Date prévue</label><input type="date" name="prevu" value="' + esc(a.prevu) + '"></div>' + ch('enc', 'Encadrant(s) APC') +
      '<datalist id="listePers">' + (S.data.personnes || []).map(p => '<option value="' + esc(p.nom) + '">').join('') + '</datalist>' +
      ch('obj', 'Objectif pédagogique', 1) + ch('der', 'Déroulé / contenu', 1) + ch('mat', 'Matériel / lieu') + ch('bilan', 'Bilan général', 1) +
      '<div class="champ large"><label>Résultats après l\'atelier</label>' + l.map(x => '<div class="apc-jsp"><div class="ligne-haut"><b>' + esc(x.jnom) + '</b><span class="statut ' + (STATUT_APC_CLS[x.statut] || '') + '">' + esc(x.statut) + '</span></div>' +
        '<div class="seg">' + [''].concat(RES).map(r => '<label class="seg-b' + ((x.statut === 'Acquis en séance' ? 'A' : x.res) === r ? ' on présent' : '') + '"><input type="radio" name="res-' + esc(x.jid) + '" value="' + r + '"' + ((x.statut === 'Acquis en séance' ? 'A' : x.res) === r ? ' checked' : '') + '> ' + (r || '—') + '</label>').join('') + '</div>' +
        '<input class="petit-champ" name="obs-' + esc(x.jid) + '" value="' + esc(x.obs) + '" placeholder="Observation">' +
        '<label class="petit"><input type="checkbox" name="annule-' + esc(x.jid) + '"' + (x.statut === 'Annulé' ? ' checked' : '') + '> APC annulé pour ce JSP</label></div>').join('') + '</div>' +
      '<div class="champ large"><label class="petit"><input type="checkbox" name="versLivret" checked> Ajouter les résultats au livret (ils iront dans « À reporter GestJSP »)</label></div>' +
      '</fieldset><div class="champ large"><div class="btns">' + (lecture ? '' : '<button class="btn principal" type="button" data-act="apcenreg" data-id="' + esc(id) + '">Enregistrer l\'APC</button>') +
      '<button class="btn contour" type="button" data-act="fermer">' + (lecture ? 'Fermer' : 'Annuler') + '</button></div></div></form>');
  }

  function vueReport() {
    const l = S.dataE.report || [];
    if (!l.length) return '<div class="vide">✅ Tout est à jour dans GestJSP.</div>';
    const par = {}; l.forEach(x => (par[x.jsp] = par[x.jsp] || []).push(x));
    return '<p class="petit">' + l.length + ' case(s) à recopier dans GestJSP pour ' + Object.keys(par).length + ' JSP. Coche une case une fois recopiée.</p>' +
      Object.keys(par).map(jn => '<div class="bloc"><div class="bloc-tete"><h3>' + esc(jn) + '</h3><button class="btn lien" data-act="reporttout" data-j="' + esc(jn) + '">Tout reporté</button></div>' +
        par[jn].map(x => '<label class="rep-l"><input type="checkbox" data-act="reporter" data-cles="' + esc(x.cles.join(',')) + '"><div><div>' + resBadge(x.res) + ' <b>' + esc(x.lib) + '</b></div>' +
          '<div class="petit">' + esc(x.cycle) + ' › ' + esc(x.partie) + ' · <b>' + esc(x.caseG) + '</b> · ' + dFr(x.date) + ' · ' + esc(x.enc) + '</div>' + (x.obs ? '<div class="petit">« ' + esc(x.obs) + ' »</div>' : '') + '</div></label>').join('') + '</div>').join('');
  }

  /* ================= ÉTAPE 4 : EXPORTS PDF ================= */
  let pdfCourants = [];
  async function exporter(action, extra, module, titre) {
    if (!navigator.onLine) { toast('Il faut du réseau pour créer un PDF.', true); return; }
    ouvrirPanneau('<h2>📄 ' + esc(titre) + '</h2><p class="petit">Création du PDF par le Sheet… compte 10 à 30 secondes.</p><div class="attente-pdf"></div>');
    let rep;
    try { rep = await appel(action, extra, module, 150000); }
    catch (e) { ouvrirPanneau('<h2>📄 ' + esc(titre) + '</h2><div class="alerte rouge">' + esc(e.message) + '</div>'); return; }
    if (!rep.ok) { ouvrirPanneau('<h2>📄 ' + esc(titre) + '</h2><div class="alerte rouge">' + esc(rep.erreur || 'Erreur') + '</div>'); return; }
    pdfCourants.forEach(f => URL.revokeObjectURL(f.url));
    pdfCourants = (rep.fichiers || [{ nom: rep.nom, pdf: rep.pdf }]).map(f => {
      const bin = atob(f.pdf), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      const blob = new Blob([a], { type: 'application/pdf' });
      return { nom: f.nom, nomSur: nomFichierSur(f.nom), blob: blob, url: URL.createObjectURL(blob) };
    });
    let partage = false;
    try { partage = !!(navigator.canShare && window.File && navigator.canShare({ files: [new File([pdfCourants[0].blob], pdfCourants[0].nomSur, { type: 'application/pdf' })] })); } catch (e) { }
    ouvrirPanneau('<h2>📄 ' + esc(titre) + '</h2><p class="petit">PDF prêt. Une copie est aussi rangée dans le dossier Drive des exports du Sheet.</p>' +
      pdfCourants.map((f, i) => '<div class="pdf-l"><div>📄 <b>' + esc(f.nom) + '</b> <span class="petit">(' + Math.max(1, Math.round(f.blob.size / 1024)) + ' Ko)</span></div><div class="btns">' +
        '<a class="btn principal" href="' + f.url + '" download="' + esc(f.nomSur) + '" target="_blank" rel="noopener">Ouvrir / enregistrer</a>' +
        (partage ? '<button class="btn contour" data-act="partagerpdf" data-i="' + i + '">Partager</button>' : '') + '</div></div>').join(''));
  }
  /** Nom de fichier sans accents ni caractères spéciaux (« · », « / »…) : Android refuse parfois de partager les autres. */
  function nomFichierSur(n) {
    const base = String(n || 'document.pdf').replace(/\.pdf$/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[·•]/g, '-').replace(/[^A-Za-z0-9 _.-]+/g, ' ').replace(/\s*-\s*(-\s*)+/g, ' - ').replace(/\s+/g, ' ').trim();
    return (base || 'document').slice(0, 90) + '.pdf';
  }
  function moisSaison() {
    const t = new Date(), y = t.getMonth() >= 8 ? t.getFullYear() : t.getFullYear() - 1, l = [];
    for (let i = 0; i < 12; i++) { const d = new Date(y, 8 + i, 1); l.push({ v: d.getFullYear() + '-' + pad(d.getMonth() + 1), t: MOIS[d.getMonth()] + ' ' + d.getFullYear() }); }
    return l;
  }
  function saisonDe(iso) { const d = dObj(iso), y = d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1; return y + '-' + (y + 1); }

  /* ================= ÉTAPE 4 : STATISTIQUES ================= */
  let statSaison = null;
  function vueStats() {
    const peda = aRole('PEDA'), mesNiv = peda ? ['JSP1', 'JSP2', 'JSP3', 'JSP4'] : niveauxSuivis();
    const E = S.dataE, st = E.stats || { presences: {}, icp: {} }, cours = (S.data.cours || []).filter(c => c.statut === ST.VAL && c.date && c.date <= auj() && cyclesDe(c.tranche).some(n => mesNiv.indexOf(n) >= 0));
    const saisons = [...new Set(Object.keys(st.presences).concat(cours.map(c => saisonDe(c.date))).concat([st.saisonCourante || saisonDe(auj())]))].filter(x => /^\d{4}-\d{4}$/.test(x)).sort().reverse();
    if (!statSaison || saisons.indexOf(statSaison) < 0) statSaison = saisons[0];
    const S0 = statSaison, nivs = mesNiv, pc = (a, b) => b ? Math.round(100 * a / b) + ' %' : '—', f1 = x => x == null ? '—' : String(Math.round(x * 10) / 10).replace('.', ',');
    const choix = '<div class="filtres">' + saisons.map(s => '<button class="puce' + (s === S0 ? ' actif' : '') + '" data-act="statsaison" data-v="' + s + '">' + s + '</button>').join('') + '</div>';
    // Présences
    const P = st.presences[S0] || {};
    const tP = '<table class="tab-suivi"><tr><th>Niveau</th><th>Séances</th><th>Présence</th><th>Retards</th><th>Absences</th></tr>' + nivs.filter(n => P[n]).map(n => { const z = P[n], tot = z.P + z.R + z.A; return '<tr><td>' + n + '</td><td>' + z.seances + '</td><td><b>' + pc(z.P + z.R, tot) + '</b></td><td>' + z.R + '</td><td>' + z.A + '</td></tr>'; }).join('') + '</table>';
    const comp = saisons.length > 1 ? '<table class="tab-suivi" style="margin-top:10px"><tr><th>Présence</th>' + saisons.slice().reverse().map(s => '<th>' + s + '</th>').join('') + '</tr>' +
      nivs.map(n => '<tr><td>' + n + '</td>' + saisons.slice().reverse().map(s => { const z = (st.presences[s] || {})[n]; return '<td>' + (z ? pc(z.P + z.R, z.P + z.R + z.A) : '—') + '</td>'; }).join('') + '</tr>').join('') + '</table>' : '';
    // Livret
    const tL = nivs.map(n => {
      const js = E.jsp.filter(j => j.statut === 'Actif' && j.niveau === n && !enPause(j.id)); if (!js.length) return '';
      const tot = { A: 0, EVA: 0, NA: 0, NE: 0, total: 0 }, parLigne = {}, idx = evIdx();
      js.forEach(j => { const s = synthese(j.id, n); Object.keys(tot).forEach(k => tot[k] += s[k]); refNiveau(n).forEach(it => { const d = idx[j.id + '|' + it.id + '|' + n]; const z = parLigne[it.id] = parLigne[it.id] || { it: it, NA: 0, EVA: 0, A: 0 }; if (d) z[d[0]]++; }); });
      const pires = Object.values(parLigne).filter(z => z.NA + z.EVA).sort((a, b) => (b.NA - a.NA) || (b.EVA - a.EVA)).slice(0, 4);
      return '<div class="stat-niv"><div class="ligne-haut"><b>' + n + '</b><span class="petit">' + js.length + ' JSP</span></div>' + barreSynthese(tot) +
        (pires.length ? '<div class="petit" style="margin-top:4px">Le moins acquis : ' + pires.map(z => esc(z.it.lib) + ' (' + (z.NA ? z.NA + ' NA' : '') + (z.NA && z.EVA ? ', ' : '') + (z.EVA ? z.EVA + ' EVA' : '') + ')').join(' · ') + '</div>' : '') + '</div>';
    }).join('');
    // Encadrants (planning : cours validés et passés de la saison)
    const enc = {};
    cours.filter(c => saisonDe(c.date) === S0).forEach(c => {
      const h = Number(c.duree) || 0;
      [[c.leader, 'L']].concat(appuisDe(c).map(x => [x, 'E'])).forEach(([n, r]) => { if (!n) return; const z = enc[n] = enc[n] || { L: 0, E: 0, h: 0 }; z[r]++; z.h += h; });
    });
    const listeEnc = (S.data.listes && S.data.listes.encadrants) || [];
    const tE = Object.keys(enc).length ? '<table class="tab-suivi"><tr><th>Encadrant</th><th>Leader</th><th>Encadrant</th><th>Heures</th><th></th></tr>' +
      Object.keys(enc).sort((a, b) => enc[b].h - enc[a].h).map(n => '<tr><td>' + esc(n) + '</td><td>' + enc[n].L + '</td><td>' + enc[n].E + '</td><td><b>' + duree(enc[n].h) + '</b></td><td>' +
        (peda && listeEnc.indexOf(n) >= 0 ? '<button class="btn lien" data-act="pdfrapport" data-nom="' + esc(n) + '">PDF</button>' : '') + '</td></tr>').join('') + '</table>' : '<p class="petit">Aucun cours validé et passé sur cette saison.</p>';
    // APC
    const apc = (E.apc || []).filter(a => saisonDe(a.detect) === S0), ids = {}; apc.forEach(a => (ids[a.id] = ids[a.id] || []).push(a));
    const ouverts = Object.keys(ids).filter(id => ids[id].some(a => APC_OUVERTS.indexOf(a.statut) >= 0)).length;
    const delais = apc.filter(a => a.real && a.detect).map(a => (dObj(a.real) - dObj(a.detect)) / 864e5);
    const tA = '<div class="kpis"><div><b>' + Object.keys(ids).length + '</b><span>APC</span></div><div><b>' + ouverts + '</b><span>à traiter</span></div><div><b>' + apc.filter(a => /^Réalisé|Acquis/.test(a.statut)).length + '</b><span>JSP remis à niveau</span></div><div><b>' + (delais.length ? Math.round(delais.reduce((x, y) => x + y, 0) / delais.length) + ' j' : '—') + '</b><span>délai moyen</span></div></div>';
    // ICP
    const I = st.icp[S0] || {};
    const tI = Object.keys(I).length ? '<div class="lv-wrap"><table class="tab-suivi"><tr><th>Niveau</th>' + ICP.map(k => '<th>' + k[1] + '<br><small>moy. / meilleur</small></th>').join('') + '</tr>' +
      nivs.filter(n => I[n]).map(n => '<tr><td>' + n + '</td>' + ICP.map(k => { const z = I[n][k[0]]; return '<td>' + (z ? (k[2] === 'm:s' ? mmss(z.moy) + ' / ' + mmss(z.max) : f1(z.moy) + ' / ' + z.max) : '—') + '</td>'; }).join('') + '</tr>').join('') + '</table></div>' : '<p class="petit">Aucun test ICP sur cette saison.</p>';
    return choix + (peda ?
      '<div class="btns" style="margin-top:0;margin-bottom:12px"><button class="btn contour" data-act="pdfstats" data-m="planning">📄 Statistiques planning (PDF)</button><button class="btn contour" data-act="pdfstats" data-m="fiche">📄 Statistiques fiches (PDF)</button></div>' :
      '<p class="petit">Statistiques de ' + (mesNiv.length > 1 ? 'tes niveaux' : 'ton niveau') + ' : ' + mesNiv.join(', ') + '. Encadrants : cours validés de ' + (mesNiv.length > 1 ? 'ces niveaux' : 'ce niveau') + '.</p>') +
      '<div class="bloc"><h3>Présences ' + S0 + '</h3>' + (Object.keys(P).length ? tP : '<p class="petit">Aucune séance.</p>') + comp + '</div>' +
      '<div class="bloc"><h3>Avancement du livret (JSP actifs)</h3>' + (tL || '<p class="petit">Aucun JSP actif.</p>') + '</div>' +
      '<div class="bloc"><h3>Encadrants ' + S0 + '</h3>' + tE + '</div>' +
      '<div class="bloc"><h3>APC ' + S0 + '</h3>' + tA + '</div>' +
      '<div class="bloc"><h3>Tests ICP ' + S0 + '</h3>' + tI + '</div>';
  }

  /* ================= ÉTAPE 4 : FIN DE SAISON ================= */
  let passage = null;
  const PASSAGE_LIB = { passe: 'Passe', redouble: 'Redouble', quitte: 'Quitte la section', fin: 'Fin de cursus', spv: 'Devient SPV' };
  function vuePassage() {
    const E = S.dataE, actifs = E.jsp.filter(j => j.statut === 'Actif').sort((a, b) => a.niveau.localeCompare(b.niveau) || a.label.localeCompare(b.label, 'fr'));
    passage = passage || {};
    actifs.forEach(j => { if (!passage[j.id]) passage[j.id] = j.niveau === 'JSP4' ? 'fin' : 'passe'; });
    Object.keys(passage).forEach(k => { if (!actifs.some(j => j.id === k)) delete passage[k]; });
    const nRep = (E.report || []).length, cpt = {}; Object.values(passage).forEach(v => cpt[v] = (cpt[v] || 0) + 1);
    let h = '', niv = '';
    actifs.forEach(j => {
      if (j.niveau !== niv) { niv = j.niveau; h += '<div class="mois">' + niv + '</div>'; }
      const i = ['JSP1', 'JSP2', 'JSP3', 'JSP4'].indexOf(j.niveau), opts = (i < 3 ? [{ v: 'passe', t: 'Passe en JSP' + (i + 2) }] : [{ v: 'fin', t: 'Fin de cursus' }])
        .concat([{ v: 'redouble', t: 'Redouble ' + j.niveau }, { v: 'spv', t: 'Devient SPV' }, { v: 'quitte', t: 'Quitte la section' }]);
      const seul = passage[j.id] !== (j.niveau === 'JSP4' ? 'fin' : 'passe');
      h += '<div class="pass-l"><span>' + esc(nomJsp(j)) + (enPause(j.id) ? ' <span class="statut brouillon">⏸</span>' : '') + '</span><div class="pass-d"><select data-act-change="passage" data-jid="' + esc(j.id) + '" class="pass-' + passage[j.id] + '">' + options(opts, passage[j.id]) + '</select>' +
        (seul ? '<button class="btn lien" data-act="passageseul" data-jid="' + esc(j.id) + '">Appliquer maintenant</button>' : '') + '</div></div>';
    });
    return '<div class="bloc"><h3>Passage de niveau</h3><p class="petit">En cours d\'année (un JSP qui quitte la section ou devient SPV) : choisis pour lui et touche « Appliquer maintenant », seul ce JSP est modifié. ' +
      'En fin de saison, quand tout est reporté dans GestJSP, valide pour tout le monde : chaque JSP est réglé sur « passe » (JSP4 : fin de cursus). ' +
      '« Quitte », « fin de cursus » et « devient SPV » retirent le JSP : son nom reste en gris, son historique est gardé.</p>' +
      (nRep ? '<div class="alerte">⚠️ ' + nRep + ' évaluation(s) encore à reporter dans GestJSP. <button class="btn lien" data-act="jspvue" data-v="report">Voir</button></div>' : '') +
      h + '<div class="info" style="margin-top:12px">' + Object.keys(PASSAGE_LIB).filter(k => cpt[k]).map(k => PASSAGE_LIB[k] + ' : ' + cpt[k]).join(' · ') + '</div>' +
      '<div class="btns"><button class="btn principal" data-act="passageok">Valider le passage de niveau</button><button class="btn contour" data-act="passagereset">Tout remettre par défaut</button></div></div>';
  }

  /* ================= v1.7 : ACCUEIL « À FAIRE », SANTÉ, MISE DE CÔTÉ, ENTRETIENS, PROGRAMME ================= */
  const VERSIONS_API = { asso: '1.8.0', planning: '1.14.0', fiche: '1.9.0', eval: '1.15.0', hab: '1.5.0' };
  const NOM_MODULE = { planning: 'Planning', fiche: 'Fiche de suivi', eval: 'Livret', livret: 'Livret', hab: 'Habillement', asso: 'Association' };
  function versionInf(a, b) { const x = String(a || '0').split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; }
  const enPause = jid => !!(S.dataE && S.dataE.pauses && S.dataE.pauses[jid]);
  const pausesDuNiveau = niv => (S.dataE ? S.dataE.jsp : []).filter(j => j.niveau === niv && j.statut === 'Actif' && enPause(j.id));

  /** Liste « À faire » : ce qui demande une action, du plus urgent au moins urgent. */
  /** Empreinte courte d'un texte (clé d'une tâche de l'accueil). */
  function empreinte(t) { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
  /** Tâches masquées : une tâche revient si son texte change (ex. « 3 APC » devient « 4 APC »). */
  const masquee = x => { const m = (S.data && S.data.afaireMasque) || {}; return !!(m[x.k] && m[x.k][0] === x.sig); };
  const aFaireVisibles = () => aFaire().filter(x => !masquee(x));
  function aFaire() {
    const l = [], a = auj(), peda = aRole('PEDA'), E = S.dataE, d = S.data, add = (niv, ic, txt, act, extra) => {
      const o = Object.assign({ niv: niv, ic: ic, txt: txt, act: act }, extra || {});
      o.k = 't' + empreinte(ic + '|' + act + '|' + (o.v || o.id || o.n || o.date || '') + '|' + txt.replace(/\d+/g, '#')); o.sig = empreinte(txt);
      l.push(o);
    };
    if (peda) [['planning', S.data], ['fiche', S.dataF], ['eval', S.dataE], ['hab', S.dataH]].forEach(([m, x]) => {
      if (x && x.version && versionInf(x.version, VERSIONS_API[m])) add('rouge', '🛠️', 'API ' + NOM_MODULE[m] + ' en version ' + x.version + ' (attendue ' + VERSIONS_API[m] + ') : colle le dernier fichier Api et publie une nouvelle version.', 'plusvue', { v: 'sante' });
    });
    if (S.refus.length) add('rouge', '⛔', S.refus.length + ' envoi(s) refusé(s) par le serveur : à regarder dans Plus ▸ Envois.', 'plusvue', { v: 'envois' });
    if (S.outbox.length) add('orange', '⏳', S.outbox.length + ' envoi(s) en attente sur cet appareil (réseau).', 'actualiser');
    const g = !peda && prochaineDeleg();
    if (g) add('violet', '🤝', 'Délégation le ' + dateLongue(g.date) + ' (' + g.niveaux.join(', ') + ') : ' + libDroits(g) + '.', 'ouvrirdeleg');
    if (d.droits.valider) { const n = coursAffiches().filter(c => c.statut === ST.ATT).length; if (n) add('orange', '✅', n + ' cours à valider.', 'vue', { v: 'valider' }); }
    // Soirées des 3 dernières semaines : présences et fiches manquantes
    const debut = new Date(Date.now() - 21 * 864e5), dDeb = debut.getFullYear() + '-' + pad(debut.getMonth() + 1) + '-' + pad(debut.getDate());
    const soirs = {}; (d.cours || []).filter(c => c.statut === ST.VAL && c.date >= dDeb && c.date < a).forEach(c => cyclesDe(c.tranche).forEach(n => (soirs[c.date] = soirs[c.date] || {})[n] = 1));
    Object.keys(soirs).sort().forEach(dt => {
      const pres = [], fic = [];
      Object.keys(soirs[dt]).sort().forEach(n => {
        if (E && E.seances && droitPres(dt, n) && !E.seances.some(x => x.date === dt && x.niveau === n)) pres.push(n);
        if (peda && S.dataF && S.dataF.index && !S.dataF.index.some(x => x.date === dt && String(x.niveau).indexOf(n) >= 0)) fic.push(n);
      });
      if (pres.length || fic.length) add('orange', '📋', 'Soirée du ' + dateLongue(dt) + ' : ' + [pres.length ? 'présences ' + pres.join(', ') + ' non saisies' : '', fic.length ? 'fiche de suivi ' + fic.join(', ') + ' non archivée' : ''].filter(Boolean).join(' · ') + '.', 'soireedate', { date: dt });
    });
    if (E && E.apc) {
      const ids = {}; E.apc.forEach(x => (ids[x.id] = ids[x.id] || []).push(x));
      const aPlan = Object.keys(ids).filter(id => ids[id].some(x => x.statut === 'À planifier' || x.statut === 'À reconduire')).length;
      const enRetard = Object.keys(ids).filter(id => ids[id].some(x => x.statut === 'Planifié' && x.prevu && x.prevu < a)).length;
      if (aPlan) add('orange', '🎯', aPlan + ' APC à planifier.', 'jspvue', { v: 'apc' });
      if (enRetard) add('orange', '🎯', enRetard + ' APC passé(s) sans résultat : à compléter.', 'jspvue', { v: 'apc' });
    }
    if (E && E.alertes) E.alertes.filter(x => !enPause(x.jid)).forEach(x => { const j = E.jsp.find(y => y.id === x.jid); if (j) add('rouge', x.type === 'absences' ? '🚪' : '📉', nomJsp(j) + ' (' + j.niveau + ') : ' + x.texte + '.', 'jspfiche', { id: x.jid }); });
    if (E && E.suivi) { const n = Object.keys(E.suivi).reduce((t, k) => t + (enPause(k) ? 0 : E.suivi[k].ratt.filter(r => r.statut === 'À rattraper').length), 0); if (n) add('info', '🔁', n + ' cours à rattraper (onglet JSP, fiche de chaque JSP).', 'jspvue', { v: 'liste' }); }
    if (E && E.autopos && E.jsp) {
      const ev = evIdx();
      E.jsp.filter(j => j.statut === 'Actif' && niveauxSuivis().indexOf(j.niveau) >= 0 && !enPause(j.id)).forEach(j => {
        const ap = E.autopos[j.id] || {}, n = Object.keys(ap).filter(iid => { if (ap[iid][0] !== 'A') return false; const e = ev[j.id + '|' + iid + '|' + j.niveau]; return !(e && e[0] === 'A' && e[1] >= ap[iid][1]); }).length;
        if (n) add('info', '🙋', nomJsp(j) + ' (' + j.niveau + ') demande de l\'aide sur ' + n + ' connaissance(s) du livret.', 'jspfiche', { id: j.id });
      });
    }
    { const L = habOk() ? S.dataH.echanges : E && E.echanges && E.echanges.liste; const n = L ? L.filter(x => !x.archive).length : 0; if (n) add(aRole('HAB') ? 'orange' : 'info', '🧥', n + ' demande(s) d\'échange de tenue en cours.', 'jspvue', { v: 'habillement' }); }
    if (habOk() && aRole('HAB')) { const n = S.dataH.stock.filter(s => /Rupture|Déficit/i.test(s.reco)).length; if (n) add('orange', '⛔', n + ' référence(s) d\'habillement en rupture de stock.', 'jspvue', { v: 'habillement' }); }
    { const n = nbCarnetsNouveaux(); if (n) add('info', '✍️', n + ' nouvelle(s) note(s) dans les carnets de bord des JSP.', 'jspvue', { v: 'carnets' }); }
    if (peda && E && E.quiz && E.quiz.erreurs.length) add('orange', '🧠', E.quiz.erreurs.length + ' question(s) de quiz à corriger dans l\'onglet « _AppliQuiz ».', 'jspvue', { v: 'quiz' });
    if (peda && E && E.report && E.report.length) add('info', '📤', E.report.length + ' évaluation(s) à reporter dans GestJSP.', 'jspvue', { v: 'report' });
    // Mes prochains cours comme leader
    const fin = new Date(Date.now() + 14 * 864e5), dFin = fin.getFullYear() + '-' + pad(fin.getMonth() + 1) + '-' + pad(fin.getDate());
    (d.cours || []).filter(c => c.statut === ST.VAL && c.leader === moi().nom && c.date >= a && c.date <= dFin).sort((x, y) => x.date.localeCompare(y.date))
      .forEach(c => { const pr = prepDe(c.n), dem = LD().prepMode === 'demandee' && joursAvant(c.date) <= 7 && !(pr && Object.values(partiesDe(pr.prep)).some(Boolean));
        add(dem ? 'orange' : 'info', '📅', 'Tu es leader le ' + dateLongue(c.date) + ' : ' + c.theme + ' (' + c.tranche + ').' + (dem ? ' Préparation demandée : à faire dans « Mes cours ».' : ' À préparer dans « Mes cours » si tu veux.'), 'mcprep', { n: c.n }); });
    // v1.17 : relances « leader recherché » reçues, tant que le cours cherche un leader et que je ne me suis pas positionné(e)
    notifsVisibles().filter(x => x.type === 'leader-relance').forEach(x => { const c = coursAffiches().find(y => y.n === Number(x.n)); if (c && chercheLeader(c) && !monChoix(c.n)) add('orange', '🙋', 'Leader recherché : ' + c.theme + ' (' + c.tranche + ', ' + dateLongue(c.date) + '). Positionne-toi si ce thème te plaît.', 'detail', { n: c.n }); });
    // v1.25 : alertes sur le téléphone, disponibilités, avis pour les entretiens, réunions d'encadrement
    agAFaireSection(add); // v1.26 : assemblée générale
    if (alAFaire()) add('orange', '🔔', alEtat() === 'ios-ecran' ? 'Installe l\'appli sur l\'écran d\'accueil pour recevoir les alertes sur ton iPhone.' : alEtat() === 'refuse' ? 'Les notifications de l\'appli sont bloquées sur ce téléphone : débloque-les pour recevoir les alertes.' : 'Active les alertes sur ce téléphone : nouveaux cours, manque d\'encadrants, carnets…', 'alertesouvrir');
    { const l2 = soirsSansReponse(); if (l2.length) add('orange', '🗓️', l2.length === 1 ? 'Soir de cours du ' + dateLongue(l2[0]) + ' : es-tu disponible ?' : l2.length + ' soirs de cours sans réponse : indique tes disponibilités.', 'mesdispos'); }
    if (peda && S.data.leaders) { const A = LD().alerte || { seuil: 3, jours: 7 }, peu = soirsAVenir().filter(dt => joursAvant(dt) <= A.jours && presentsSoir(dt).length < A.seuil);
      if (peu.length) add('rouge', '⚠️', 'Peu d\'encadrants : ' + peu.map(dt => dFr(dt).slice(0, 5) + ' (' + presentsSoir(dt).length + ')').join(', ') + ' · il en faut ' + A.seuil + '.', 'soirs'); }
    if (E && E.avis) {
      const af = E.avis.aFaire.filter(x => !x.repondu); if (af.length) add('orange', '💬', af.length === 1 ? af[0].par + ' te demande ton avis sur ' + af[0].jsp + ' avant le ' + dFr(af[0].pour) + '.' : af.length + ' avis demandés pour des entretiens individuels.', 'avisliste');
      E.avis.demandes.filter(x => !x.close && x.par === moi().nom).forEach(x => { const r = x.avis.filter(a => a.repondu).length; if (r) add('info', '💬', 'Entretien de ' + x.jsp + ' : ' + r + ' avis reçu(s) sur ' + x.avis.length + '.', 'jspfiche', { id: x.jid }); });
    }
    if (reuVisible()) { const R = RD(), x = R.liste.find(k => k.id === R.prochaine);
      if (x && x.demande && x.jusqua >= a && !R.moi.resp && !x.resp && !R.points.some(p => p.rid === x.id && p.uid === R.moi.uid)) add('orange', '🗒️', 'Réunion d\'encadrement du ' + dateLongue(x.date) + ' : propose tes points avant le ' + dFr(x.jusqua) + '.', 'rxouvrir');
      if (x && x.resp && !R.moi.resp && x.date >= a) add('violet', '🤝', 'Tu remplaces Alexis pour la réunion d\'encadrement du ' + dateLongue(x.date) + '.', 'rxouvrir'); }
    if (peda && S.data.leaders) {
      const nb = nbLeadersUrgents(); if (nb) add('orange', '🎯', nb + ' cours : leader à désigner (candidats ou pas de leader par défaut).', 'vue', { v: 'valider' });
      if (LD().prepMode === 'demandee') { const np = (d.cours || []).filter(c => c.statut === ST.VAL && c.leader && c.date >= a && joursAvant(c.date) <= 7 && !(prepEntree(c.n) && Object.values(prepEntree(c.n).parties || {}).some(Boolean))).length; if (np) add('info', '📋', np + ' cours de la semaine pas encore préparé(s) dans « Mes cours ».', 'mcutil'); }
    }
    return l;
  }
  const RANG = { rouge: 0, violet: 1, orange: 2, info: 3 };
  function vueAccueil() {
    const tout = aFaire(), l = tout.filter(x => !masquee(x)).sort((x, y) => RANG[x.niv] - RANG[y.niv]), nbM = tout.length - l.length;
    const items = l.length ? l.map(x => '<div class="notif-l"><button class="todo ' + x.niv + '" data-act="todo" data-a="' + x.act + '"' + (x.v ? ' data-v="' + x.v + '"' : '') + (x.id ? ' data-id="' + esc(x.id) + '"' : '') +
      (x.n ? ' data-n="' + x.n + '"' : '') + (x.date ? ' data-date="' + x.date + '"' : '') + '><span class="todo-ic">' + x.ic + '</span><span>' + esc(x.txt) + '</span></button>' +
      '<button class="notif-x" data-act="todox" data-k="' + x.k + '" data-sig="' + x.sig + '" aria-label="Masquer cette tâche" title="Masquer cette tâche (elle revient si elle change)">✕</button></div>').join('') : '<div class="vide">✅ Rien à faire pour l\'instant.</div>';
    const nNl = notifsVisibles().filter(n => !n.lu).length || notifsVisibles().length;
    return bandeauLeaderDispo() + dcCarte() + secAccueil('afaire', 'À traiter', l.filter(x => x.niv !== 'info').length || l.length, items +
      (nbM ? '<div class="btns"><button class="btn lien" data-act="todoreaff">Réafficher ' + (nbM > 1 ? 'les ' + nbM + ' tâches masquées' : 'la tâche masquée') + '</button></div>' : '')) +
      agCarteSection() + reuCarte() + secAccueil('notifs', 'Notifications', nNl, vueNotifs() + (actSuit() ? '<div class="btns"><button class="btn lien" data-act="activite">Tout voir dans Activité ›</button></div>' : ''));
  }
  const nbAFaire = () => aFaireVisibles().filter(x => x.niv !== 'info').length + dcNb();

  /* ----- Santé de l'appli (Profil, responsable pédagogique) ----- */
  let sante = null, santeEnCours = false;
  async function chargerSante() {
    if (!navigator.onLine) { toast('Il faut du réseau pour vérifier l\'état de l\'appli.', true); return; }
    santeEnCours = true; rendre();
    const mods = ['planning', 'fiche', 'eval', 'hab'].filter(m => apiOk(m));
    const res = await Promise.all(mods.map(m => appel('sante', null, m, 60000).then(r => [m, r], e => [m, { ok: false, erreur: e.message }])));
    sante = { quand: new Date().toISOString(), mods: {} }; res.forEach(([m, r]) => sante.mods[m] = r);
    santeEnCours = false; rendre();
  }
  function blocSante() {
    if (!aRole('PEDA')) return '';
    return blocSanteV() + blocPerf();
  }
  function blocSanteV() {
    const tete = '<div class="bloc-tete"><h3>Santé de l\'appli</h3><button class="btn lien" data-act="sante"' + (santeEnCours ? ' disabled' : '') + '>' + (santeEnCours ? 'Vérification…' : sante ? 'Revérifier' : 'Vérifier') + '</button></div>';
    if (!sante) return '<div class="bloc">' + tete + '<p class="petit">Versions des API, sauvegardes, erreurs des 7 derniers jours, codes faux, envois bloqués sur les téléphones.</p></div>';
    const age = iso => iso ? Math.floor((Date.now() - new Date(iso)) / 864e5) : null;
    const mods = Object.keys(sante.mods).map(m => {
      const r = sante.mods[m];
      if (!r.ok) return '<div class="sante-m rouge"><b>' + NOM_MODULE[m] + '</b> : ' + esc(r.erreur || 'injoignable') + (/Action inconnue/.test(r.erreur || '') ? ' → l\'API n\'est pas à jour : colle le dernier fichier Api et publie une nouvelle version.' : '') + '</div>';
      const vOk = !versionInf(r.version, VERSIONS_API[m]), s = age(r.derniereSauvegarde), sOk = s != null && s <= 8, dOk = r.declencheurs.indexOf('appliSauvegardeAuto') >= 0;
      const lignes = [
        (vOk ? '✅' : '⛔') + ' Version ' + esc(r.version) + (vOk ? '' : ' (attendue ' + VERSIONS_API[m] + ' : publie la nouvelle version)'),
        (sOk ? '✅' : '⚠️') + ' Dernière sauvegarde : ' + (s == null ? 'jamais' : s === 0 ? 'aujourd\'hui' : 'il y a ' + s + ' jour(s)') + (dOk ? '' : ' · sauvegarde automatique non installée (relance la fonction d\'installation)'),
        (r.echecsJour > 10 ? '⚠️' : '✅') + ' Codes faux aujourd\'hui : ' + r.echecsJour,
        m === 'planning' ? (r.declencheurs.indexOf('appliRappelsLeaders') >= 0 ? '✅ Rappels aux leaders actifs' : '⚠️ Rappels aux leaders non installés (lance majAppliV14)') : '',
        r.declencheurs.indexOf(m === 'hab' ? 'gererEdition' : 'surEdition') >= 0 ? '' : '⚠️ Déclencheur « ' + (m === 'hab' ? 'gererEdition' : 'surEdition') + ' » du Sheet absent : les automatismes du Sheet ne marchent plus (lance la fonction d\'installation de l\'API).',
        m === 'eval' && r.habillement ? (/^relié/.test(r.habillement) ? '✅ Habillement ' : '⚠️ Habillement ') + esc(r.habillement) : '',
        m === 'eval' && r.quizErreurs ? '⚠️ ' + r.quizErreurs + ' question(s) de quiz à corriger (JSP ▸ Quiz)' : '',
        (r.erreurs.length ? '⚠️ ' + r.erreurs.length + ' erreur(s) sur 7 jours' : '✅ Aucune erreur sur 7 jours')
      ].filter(Boolean);
      return '<div class="sante-m"><div class="ligne-haut"><b>' + NOM_MODULE[m] + '</b><span class="petit">' + esc(r.classeur) + '</span></div>' + lignes.map(x => '<div>' + x + '</div>').join('') +
        (r.erreurs.length ? '<details><summary class="petit">Voir les erreurs</summary>' + r.erreurs.map(e => '<div class="petit sante-err"><b>' + esc(quand(e.date)) + ' · ' + esc(e.qui) + '</b> · ' + esc(e.quoi) + '<br>' + esc(e.detail) + '</div>').join('') + '</details>' : '') +
        '<div class="btns"><button class="btn contour" data-act="sauvegarder" data-m="' + m + '">Sauvegarder maintenant</button></div></div>';
    }).join('');
    const P = sante.mods.planning && sante.mods.planning.ok ? sante.mods.planning : null;
    const app = P ? P.appareils.slice().sort((a, b) => b.attente - a.attente || a.nom.localeCompare(b.nom)).map(x => {
      const bloque = x.attente > 0 && age(x.ancien) >= 2;
      return '<tr class="' + (bloque ? 'rouge' : '') + '"><td>' + esc(x.nom) + '</td><td>' + esc(x.version) + (versionInf(x.version, String(CFG.VERSION || '0').replace(/-.*/, '')) ? ' ⚠️' : '') + '</td><td>' + (x.attente ? '<b>' + x.attente + '</b>' + (bloque ? ' depuis ' + age(x.ancien) + ' j' : '') : '0') + '</td><td>' + esc(quand(x.synchro)) + '</td></tr>';
    }).join('') : '';
    const jamais = P ? P.utilisateurs.filter(u => u.actif && u.code && !u.connexion).map(u => u.nom) : [];
    return '<div class="bloc">' + tete + '<p class="petit">Vérifié ' + esc(quand(sante.quand)) + '.</p>' + mods +
      (P ? '<h3 style="margin-top:12px">Appareils</h3>' + (app ? '<div class="lv-wrap"><table class="tab-suivi"><tr><th>Qui</th><th>Appli</th><th>En attente</th><th>Dernière synchro</th></tr>' + app + '</table></div>' : '<p class="petit">Aucun appareil n\'a encore donné de nouvelles (version 1.7 ou plus).</p>') +
        (jamais.length ? '<p class="petit">Jamais connecté(s) : ' + esc(jamais.join(', ')) + '.</p>' : '') : '') + '</div>';
  }

  /* ----- Liens planning ↔ livret, couverture du programme ----- */
  const MOTS_VIDES = new Set('les des une aux sur pour par avec dans son ses leur leurs que qui est sont the mise oeuvre etre'.split(' '));
  const SYN = { ari: ['appareil', 'respiratoire', 'isolant'], lspcc: ['lot', 'sauvetage', 'protection', 'chute'], epi: ['equipement', 'protection', 'individuel'], dai: ['defense', 'incendie'], pse: ['premier', 'secours'] };
  function motsCles(t) {
    const base = String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/œ/g, 'oe').split(/[^a-z0-9]+/).filter(w => w.length > 2 && !MOTS_VIDES.has(w));
    const out = new Set(); base.forEach(w => { out.add(w.replace(/(aux|s|x)$/, '')); (SYN[w] || []).forEach(s => out.add(s)); });
    return out;
  }
  let liensMemo = null, liensSrc = null;
  /** Thèmes du planning liés à chaque ligne du livret : choix manuel s'il existe, sinon rapprochement automatique des mots. */
  function liensLivret() {
    if (liensMemo && liensSrc === S.dataE + '|' + (S.data.referentiel || []).length) return liensMemo;
    const E = S.dataE, man = (E && E.liens) || {}, ref = S.data.referentiel || [], out = {};
    const mref = ref.map(r => ({ cycle: r.cycle, theme: r.theme, m: motsCles(r.theme) }));
    ((E && E.ref) || []).forEach(it => {
      if (man[it.id]) { out[it.id] = { themes: man[it.id], manuel: true }; return; }
      const mi = motsCles(it.lib + ' ' + (/cycle de formation/i.test(it.partie) ? '' : it.partie)), cyc = it.niv.split('').map(d => 'JSP' + d);
      const th = mref.filter(r => cyc.indexOf(r.cycle) >= 0).filter(r => {
        let inter = 0; r.m.forEach(w => { if (mi.has(w)) inter++; });
        const mini = Math.min(r.m.size, mi.size);
        return mini && (inter >= 2 && inter / mini >= 0.5 || inter === mini && inter >= 1 && mini <= 2);
      }).map(r => r.theme);
      out[it.id] = { themes: [...new Set(th)], manuel: false };
    });
    liensMemo = out; liensSrc = S.dataE + '|' + ref.length;
    return out;
  }
  function lignesCeSoir(niv) {
    const th = new Set((S.data.cours || []).filter(c => c.date === S.soiree.date && c.statut !== ST.REV && cyclesDe(c.tranche).indexOf(niv) >= 0).map(c => c.theme));
    if (!th.size) return new Set();
    const L = liensLivret(), out = new Set();
    refNiveau(niv).forEach(it => { if ((L[it.id] ? L[it.id].themes : []).some(t => th.has(t))) out.add(it.id); });
    return out;
  }
  let progNiv = 'JSP1', progVu = false;
  function vueProgramme() {
    const E = S.dataE, L = liensLivret(), a = auj(), saison = saisonDe(a), PE = (E.progEval || {})[progNiv] || {}, peda = aRole('PEDA');
    if (!peda && !progVu) { progVu = true; const m = niveauxSuivis().concat(aRole('NIV') ? (moi().niveaux || []) : []); if (m.length) progNiv = m[0]; }
    const lignes = refNiveau(progNiv), cours = (S.data.cours || []).filter(c => c.statut !== ST.REV && c.date && saisonDe(c.date) === saison && cyclesDe(c.tranche).indexOf(progNiv) >= 0);
    const groupes = { rien: [], prevue: [], faite: [], evaluee: [] };
    lignes.forEach(it => {
      const th = L[it.id] ? L[it.id].themes : [], cs = cours.filter(c => th.indexOf(c.theme) >= 0).sort((x, y) => x.date.localeCompare(y.date));
      const ev = !!PE[it.id];
      const futur = cs.find(c => c.date >= a), passe = cs.filter(c => c.date < a).pop();
      const k = ev ? 'evaluee' : futur ? 'prevue' : passe ? 'faite' : 'rien';
      groupes[k].push({ it: it, th: th, manuel: L[it.id] && L[it.id].manuel, futur: futur, passe: passe });
    });
    const ligne = x => '<div class="prog-l"><div><div>' + esc(x.it.lib) + '</div><div class="petit">' + (x.th.length ? '🔗 ' + esc(x.th.join(' · ')) + (x.manuel ? '' : ' <i>(auto)</i>') : '🔗 aucun thème du planning lié') +
      (x.futur ? ' · 📅 prévu le ' + dFr(x.futur.date) : x.passe ? ' · fait le ' + dFr(x.passe.date) : '') + '</div></div>' + (peda ? '<button class="btn lien" data-act="lienedit" data-iid="' + x.it.id + '">Liens</button>' : '') + '</div>';
    const bloc = (k, titre, cls) => groupes[k].length ? '<div class="bloc"><h3 class="' + cls + '">' + titre + ' (' + groupes[k].length + ')</h3>' + groupes[k].map(ligne).join('') + '</div>' : '';
    return '<div class="filtres">' + ['JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => '<button class="puce' + (progNiv === n ? ' actif' : '') + '" data-act="prognv" data-v="' + n + '">' + n + '</button>').join('') + '</div>' +
      '<p class="petit">Saison ' + saison + ' · ' + lignes.length + ' connaissances du livret en ' + progNiv + '. Le lien avec le planning se fait par le thème des cours' + (peda ? ' ; corrige-le avec « Liens » si besoin.' : ' (réglé par le responsable pédagogique). Lecture seule.') + '</p>' +
      '<div class="kpis"><div><b>' + groupes.rien.length + '</b><span>ni prévues ni évaluées</span></div><div><b>' + groupes.prevue.length + '</b><span>prévues</span></div><div><b>' + groupes.faite.length + '</b><span>faites, pas évaluées</span></div><div><b>' + groupes.evaluee.length + '</b><span>évaluées</span></div></div>' +
      bloc('rien', '⚠️ Ni prévues ni évaluées cette saison', 'txt-rouge') + bloc('faite', 'Cours faits, pas encore évalués', 'txt-orange') + bloc('prevue', '📅 Prévues au planning', '') + bloc('evaluee', '✅ Évaluées cette saison', 'txt-vert');
  }
  function panneauLiens(iid) {
    const it = (S.dataE.ref || []).find(x => x.id === iid); if (!it) return;
    const L = liensLivret()[iid] || { themes: [] }, cyc = it.niv.split('').map(d => 'JSP' + d);
    const themes = [...new Set((S.data.referentiel || []).filter(r => cyc.indexOf(r.cycle) >= 0).map(r => r.cycle + '|' + r.theme))];
    ouvrirPanneau('<h2>Liens avec le planning</h2><div class="info">' + esc(it.partie) + ' › <b>' + esc(it.lib) + '</b></div>' +
      '<p class="petit">Coche les thèmes du planning où cette connaissance est travaillée. ' + (L.manuel ? 'Liens choisis à la main.' : 'Actuellement : rapprochement automatique.') + '</p>' +
      '<div class="liens-l">' + themes.map(x => { const [c, t] = x.split('|'); return '<label><input type="checkbox" name="lt" value="' + esc(t) + '"' + (L.themes.indexOf(t) >= 0 ? ' checked' : '') + '> <span class="badge">' + c + '</span> ' + esc(t) + '</label>'; }).join('') + '</div>' +
      '<div class="btns"><button class="btn principal" data-act="lienok" data-iid="' + iid + '">Enregistrer</button>' + (L.manuel ? '<button class="btn contour" data-act="lienauto" data-iid="' + iid + '">Revenir à l\'automatique</button>' : '') + '</div>');
  }

  /* ----- v1.10 : ce que le JSP a fait dans son Espace (fiche JSP, vues Quiz et Carnets) ----- */
  function resumeAutopos(jid) {
    const a = (S.dataE.autopos || {})[jid]; if (!a) return '';
    const n = { S: 0, P: 0, A: 0 }; Object.keys(a).forEach(k => n[a[k][0]]++);
    return '<div class="info" style="margin:6px 0">Ressenti du JSP (Espace JSP) : ' + ['A', 'P', 'S'].filter(k => n[k]).map(k => AP[k][0] + ' ' + n[k] + ' ' + AP[k][1].toLowerCase()).join(' · ') + '</div>';
  }
  const zoneTexte = (t, v) => v ? '<div class="ent-c"><b>' + t + '</b><div>' + esc(v).replace(/\n/g, '<br>') + '</div></div>' : '';
  function blocCarnetJsp(j) {
    if (!S.dataE.carnet) return '';
    const l = S.dataE.carnet[j.id];
    return '<div class="bloc"><h3>✍️ Carnet de bord</h3>' + (l && l.length ? l.slice(0, 6).map((e, i) => '<details class="ent"' + (i && carnetLu(e) ? '' : ' open') + '><summary><b>' + dFr(e.date) + '</b>' + (e.cours ? ' · ' + esc(e.cours) : '') + ' ' + btnLu(e) + '</summary>' + zoneTexte('💡 Retenu', e.retenu) + zoneTexte('🧗 Difficile', e.difficile) + btnMarquerLu(e) + '</details>').join('') +
      (l.length > 6 ? '<p class="petit">' + (l.length - 6) + ' note(s) plus ancienne(s) : JSP ▸ Carnets, ou onglet « _AppliCarnet » du Sheet Livret.</p>' : '') : '<p class="petit">Le JSP n\'a encore rien écrit dans son carnet (Espace JSP).</p>') + '</div>';
  }
  const NIVEAUX_Q = ['JSP1', 'JSP2', 'JSP3', 'JSP4'];
  function blocQuizJsp(j) {
    const Q = S.dataE.quiz; if (!Q || !Q.themes.length) return '';
    const f = Q.faits[j.id] || {}, d = NIVEAUX_Q.indexOf(j.niveau), dispo = Q.themes.filter(k => { const n = k.split('|')[0]; return n === 'TOUS' || NIVEAUX_Q.indexOf(n) <= d; });
    const faits = dispo.filter(k => f[k]);
    return '<div class="bloc"><h3>🧠 Quiz de révision</h3><div class="petit">' + faits.length + ' quiz fait(s) sur ' + dispo.length + ' disponible(s). Les scores restent privés au JSP.</div>' +
      faits.map(k => '<div class="deleg"><div>' + esc(k.slice(k.indexOf('|') + 1)) + ' <span class="badge">' + esc(k.split('|')[0]) + '</span></div><div class="petit">' + f[k].nb + ' fois · ' + dFr(f[k].der) + '</div></div>').join('') + '</div>';
  }
  function vueQuizEnc() {
    if (qrel) return vueRelecture();
    const E = S.dataE, Q = E.quiz || { themes: [], questions: [], stat: {}, faits: {}, erreurs: [] }, peda = E.droitsLivret && E.droitsLivret.report, nivs = niveauxSuivis();
    const QE = E.quizEdition || [], editable = (niv, th) => QE.some(q => q.niv === niv && q.theme === th);
    const enPrep = []; QE.forEach(q => { const k = q.niv + '|' + q.theme; if (Q.themes.indexOf(k) < 0 && enPrep.indexOf(k) < 0) enPrep.push(k); });
    const actifs = E.jsp.filter(j => j.statut === 'Actif' && nivs.indexOf(j.niveau) >= 0 && !enPause(j.id));
    const aide = '<details class="bloc"' + (Q.themes.length ? '' : ' open') + '><summary><b>Comment ajouter des questions ?</b></summary><p class="petit">Dans le Sheet du livret, onglet <b>« _AppliQuiz »</b> : une ligne par question. Niveau (JSP1 à JSP4, ou TOUS), Thème (= le nom du quiz : reprends le thème du planning pour que la fiche mémo s\'affiche à côté), Question, 2 à 4 réponses, la lettre de la bonne réponse, une explication (montrée après la réponse), une image (lien Drive) si besoin, et Active = Oui.</p>' +
      '<p class="petit">Laisse la colonne ID vide : l\'appli la remplit. Un quiz tire au hasard 10 questions au plus et mélange l\'ordre des réponses. Les JSP voient les quiz de leur niveau et des niveaux d\'avant.</p></details>';
    const err = peda && Q.erreurs.length ? '<div class="alerte rouge"><b>Questions à corriger (pas montrées aux JSP) :</b>' + Q.erreurs.map(x => '<div>• ' + esc(x) + '</div>').join('') + '</div>' : '';
    const h = Q.themes.slice().sort().map(k => {
      const niv = k.split('|')[0], th = k.slice(k.indexOf('|') + 1), qs = Q.questions.filter(q => q.niv === niv && q.theme === th);
      const cible = actifs.filter(j => niv === 'TOUS' || j.niveau === niv), faits = cible.filter(j => (Q.faits[j.id] || {})[k]);
      const rates = qs.map(q => ({ q: q, s: Q.stat[q.id] || [0, 0] })).filter(x => x.s[1] >= 2 && x.s[0] / x.s[1] >= 0.3).sort((a, b) => b.s[0] / b.s[1] - a.s[0] / a.s[1]).slice(0, 3);
      return '<div class="bloc"><div class="bloc-tete"><h3>' + esc(th) + '</h3><span class="badge">' + esc(niv === 'TOUS' ? 'Tous' : niv) + '</span>' +
        (editable(niv, th) ? '<button class="btn lien" data-act="qemodif" data-niv="' + esc(niv) + '" data-th="' + esc(th) + '">Modifier</button>' : '') + '</div><div class="petit">' + ((Q.nb || {})[k] || qs.length) + ' question(s) · fait par ' + faits.length + ' JSP sur ' + cible.length + (niv === 'TOUS' ? '' : ' en ' + niv) + '</div>' +
        (rates.length ? '<div class="ent-c"><b>Les plus ratées</b>' + rates.map(x => '<div class="petit">• ' + esc(x.q.q) + ' — <b>' + Math.round(100 * x.s[0] / x.s[1]) + ' %</b> d\'erreurs (' + x.s[1] + ' réponses) · bonne réponse : ' + esc(x.q.bonne) + '</div>').join('') + '</div>' : '') +
        (cible.length ? '<details><summary class="petit">Qui l\'a fait ?</summary><div class="petit">✅ ' + (faits.map(nomJsp).join(', ') || 'personne') + '</div><div class="petit">⬜ ' + (cible.filter(j => faits.indexOf(j) < 0).map(nomJsp).join(', ') || 'personne') + '</div></details>' : '') + '</div>';
    }).join('');
    const prep = enPrep.length ? '<div class="bloc"><h3>En préparation (aucune question active)</h3>' + enPrep.map(k => { const niv = k.split('|')[0], th = k.slice(k.indexOf('|') + 1);
      return '<div class="prog-l"><div>' + esc(th) + ' <span class="badge">' + esc(niv === 'TOUS' ? 'Tous' : niv) + '</span></div><button class="btn lien" data-act="qemodif" data-niv="' + esc(niv) + '" data-th="' + esc(th) + '">Modifier</button></div>'; }).join('') + '</div>' : '';
    return blocBanque() + (mesNiveauxQE().length ? '<div class="btns"><button class="btn principal" data-act="qenouveau">＋ Nouveau quiz d\'entraînement</button></div>' : '') +
      '<p class="petit">Les quiz d\'entraînement servent aux JSP à réviser seuls, autant de fois qu\'ils veulent (score vu par eux seuls). Le thème du quiz reprend celui du planning : la fiche mémo s\'affiche alors à côté.</p>' +
      err + (h || '<div class="vide">Aucun quiz actif pour l\'instant.</div>') + prep + (peda ? aide : '');
  }
  /* ----- v1.16 : écrire les quiz d'entraînement dans l'appli (questions, réponses, explication, photo) ----- */
  let qeEdit = null;
  const mesNiveauxQE = () => nivE('quiz').concat(aRole('PEDA') ? ['TOUS'] : []);
  function imgVue(x) {
    if (x.imgData) return x.imgData;
    const m = String(x.img || '').match(/(?:\/d\/|[?&]id=)([\w-]{20,})/);
    return m ? 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w400' : /^https:\/\//.test(x.img || '') ? x.img : '';
  }
  function panneauQE() {
    const Z = qeEdit, nivs = mesNiveauxQE();
    const themes = ((S.data && S.data.referentiel) || []).filter(r => Z.niv === 'TOUS' || r.cycle === Z.niv).map(r => r.theme).filter((x, i, a) => a.indexOf(x) === i);
    ouvrirPanneau('<h2>' + (Z.ancienTheme ? 'Modifier le quiz' : 'Nouveau quiz d\'entraînement') + '</h2><form id="fQE" class="champs" onsubmit="return false">' +
      '<div class="champ"><label>Niveau</label><select name="niv" data-act-change="qeniv"' + (Z.ancienTheme ? ' disabled' : '') + '>' + options(nivs.map(n => ({ v: n, t: n === 'TOUS' ? 'Pour tous' : n })), Z.niv) + '</select></div>' +
      '<div class="champ large"><label>Thème (nom du quiz)</label><input name="theme" maxlength="120" list="qeThemes" value="' + esc(Z.theme) + '" placeholder="Reprends le thème du planning"><datalist id="qeThemes">' + themes.map(t => '<option value="' + esc(t) + '">').join('') + '</datalist></div>' +
      Z.questions.map((x, i) => '<div class="qs-q champ large' + (x.actif === false ? ' qe-inactif' : '') + '"><div class="bloc-tete"><b>Question ' + (i + 1) + '</b>' + (Z.questions.length > 1 ? '<button type="button" class="btn lien" data-act="qesupq" data-i="' + i + '">Retirer</button>' : '') + '</div>' +
        '<textarea name="q' + i + '" maxlength="500" placeholder="La question">' + esc(x.q) + '</textarea>' +
        [0, 1, 2, 3].map(k => '<label class="qs-c"><input type="radio" name="b' + i + '" value="' + k + '"' + (x.bon === k ? ' checked' : '') + ' title="Bonne réponse"><input name="c' + i + '_' + k + '" maxlength="200" value="' + esc(x.rep[k] || '') + '" placeholder="Réponse ' + 'ABCD'.charAt(k) + (k < 2 ? '' : ' (facultatif)') + '"></label>').join('') +
        '<input name="e' + i + '" maxlength="500" value="' + esc(x.expl || '') + '" placeholder="Explication montrée après la réponse (facultatif)">' +
        (imgVue(x) ? '<img class="qe-img" src="' + esc(imgVue(x)) + '" alt="" referrerpolicy="no-referrer"><button type="button" class="btn lien" data-act="qeimgsuppr" data-i="' + i + '">Retirer la photo</button>' : '') +
        '<label class="petit">📷 ' + (imgVue(x) ? 'Changer la photo' : 'Ajouter une photo (facultatif)') + ' <input type="file" accept="image/*" data-act-change="qeimg" data-i="' + i + '"></label>' +
        '<label class="petit"><input type="checkbox" name="a' + i + '"' + (x.actif === false ? '' : ' checked') + '> Question active (montrée aux JSP)</label></div>').join('') +
      '<div class="champ large"><div class="btns"><button type="button" class="btn contour" data-act="qeajq">＋ Ajouter une question</button></div><p class="petit">Coche le rond devant la bonne réponse. Un quiz tire 10 questions au plus et mélange les réponses.</p></div>' +
      '<p id="errQE" class="alerte rouge champ large" style="display:none;margin:0"></p>' +
      '<div class="champ large"><div class="btns"><button type="button" class="btn principal" data-act="qeok">Enregistrer le quiz</button>' +
      (Z.ancienTheme ? '<button type="button" class="btn contour" data-act="qesuppr">Supprimer le quiz</button>' : '') + '<button type="button" class="btn contour" data-act="fermer">Annuler</button></div></div></form>');
  }
  function lireQE() {
    const f = document.getElementById('fQE'); if (!f) return;
    const Z = qeEdit, v = n => f.elements[n] ? f.elements[n].value : '';
    if (!Z.ancienTheme) Z.niv = v('niv') || Z.niv; Z.theme = v('theme');
    Z.questions = Z.questions.map((x, i) => { const b = f.querySelector('[name=b' + i + ']:checked');
      return Object.assign(x, { q: v('q' + i), rep: [0, 1, 2, 3].map(k => v('c' + i + '_' + k)), bon: b ? Number(b.value) : -1, expl: v('e' + i), actif: !!(f.elements['a' + i] && f.elements['a' + i].checked) }); });
  }
  function reduireImage(file) {
    return new Promise((ok, ko) => {
      const r = new FileReader();
      r.onload = () => { const im = new Image(); im.onload = () => { const k = Math.min(1, 1000 / Math.max(im.width, im.height)), c = document.createElement('canvas');
        c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); ok(c.toDataURL('image/jpeg', 0.75)); };
        im.onerror = () => ko(new Error('Image illisible.')); im.src = r.result; };
      r.onerror = () => ko(new Error('Fichier illisible.')); r.readAsDataURL(file);
    });
  }
  /** Note de carnet lue par moi : marquée dans le Sheet (Livret 1.8), en attente d'envoi, ou (ancienne API) vue avant la dernière ouverture des carnets. */
  function carnetLu(e) {
    if (S.outbox.some(op => op.action === 'carnet.lu' && op.donnees.ids.indexOf(e.id) >= 0)) return true;
    return typeof e.lu === 'boolean' ? e.lu : e.ecrit <= (S.carnetVu || '');
  }
  function notesCarnet() {
    const C = (S.dataE && S.dataE.carnet) || {}, nivs = niveauxSuivis(), l = [];
    Object.keys(C).forEach(jid => { const j = S.dataE.jsp.find(x => x.id === jid); if (j && nivs.indexOf(j.niveau) >= 0) C[jid].forEach(e => l.push(Object.assign({ j: j }, e))); });
    return l.sort((a, b) => b.ecrit.localeCompare(a.ecrit));
  }
  const nbCarnetsNouveaux = () => notesCarnet().filter(e => !carnetLu(e)).length;
  const btnLu = e => carnetLu(e) ? '' : '<span class="statut revoir">nouveau</span>';
  const btnMarquerLu = e => carnetLu(e) ? '' : '<div class="btns-l"><button class="btn contour petit-b" data-act="carnetlu" data-ids="' + esc(e.id) + '">✓ Marquer comme lu</button></div>';
  /** Passage à la v1.13 : les notes déjà « vues » avec l'ancien système sont marquées comme lues une fois pour toutes. */
  function migrerCarnetVu() {
    if (apercuU || S.carnetMigre || !S.dataE || !S.dataE.carnet || versionInf(S.dataE.version || '0', '1.8.0')) return;
    S.carnetMigre = true;
    const ids = notesCarnet().filter(e => e.lu === false && S.carnetVu && e.ecrit <= S.carnetVu).map(e => e.id);
    if (ids.length) ajouterOp('carnet.lu', { ids: ids }, 'Carnets : notes déjà vues', 'eval'); else sauver();
  }
  function vueCarnets() {
    const l = notesCarnet(), nv = l.filter(e => !carnetLu(e));
    return '<div class="btns"><button class="btn contour" data-act="cqgerer">💭 Questions d\'aide du carnet (' + ((S.dataE.carnetQuestions || []).length) + ')</button></div><p class="petit">Notes écrites par les JSP dans leur Espace, les plus récentes d\'abord. Lues par toi et les responsables du niveau. « Marquer comme lu » ne vaut que pour toi ; le JSP voit seulement que sa note a été lue.</p>' +
      (nv.length > 1 ? '<div class="btns"><button class="btn contour" data-act="carnetlu" data-ids="' + esc(nv.map(e => e.id).join(',')) + '">✓ Tout marquer comme lu (' + nv.length + ')</button></div>' : '') +
      (l.length ? l.slice(0, 40).map(e => '<div class="bloc"><div class="bloc-tete"><button class="btn lien" data-act="jspfiche" data-id="' + esc(e.j.id) + '">' + esc(nomJsp(e.j)) + ' <span class="badge">' + esc(e.j.niveau) + '</span></button>' + btnLu(e) + '</div>' +
        '<div class="petit">Cours du ' + dFr(e.date) + (e.cours ? ' · ' + esc(e.cours) : '') + (e.modif ? ' · modifiée par le JSP' : '') + '</div>' + zoneTexte('💡 Retenu', e.retenu) + zoneTexte('🧗 Difficile', e.difficile) + btnMarquerLu(e) + '</div>').join('') : '<div class="vide">Aucune note pour l\'instant.</div>');
  }

  /* ----- v1.15 : fiches mémo pour tous les encadrants (lecture) ----- */
  let memosEnc = null, memoEncQ = '';
  async function chargerMemosEnc() {
    if (!navigator.onLine) { memosEnc = { erreur: 'Il faut du réseau pour lire la liste des fiches mémo.' }; rendre(); return; }
    memosEnc = 'charge'; rendre();
    try { const r = await appel('memo.encadrants', null, 'eval', 60000); memosEnc = r.ok ? r : { erreur: r.erreur }; if (r.ok) { S.memosEnc = r; sauver(); } }
    catch (e) { memosEnc = S.memosEnc || { erreur: e.message }; }
    rendre();
  }
  function vueMemosEnc() {
    if (!memosEnc) { if (S.memosEnc) memosEnc = S.memosEnc; chargerMemosEnc(); if (!memosEnc) return '<p class="petit">Chargement…</p>'; }
    if (memosEnc === 'charge') return '<p class="petit">Lecture du dossier des fiches mémo…</p>';
    if (memosEnc.erreur) return '<div class="alerte rouge">' + esc(memosEnc.erreur) + '</div>';
    return '<p class="petit">Toutes les fiches mémo de la section (dossier Drive du compte de la section). Touche une fiche pour l\'ouvrir en PDF (réseau nécessaire).</p>' +
      '<div class="champ" style="margin-bottom:8px"><input data-memoencq="1" value="' + esc(memoEncQ) + '" placeholder="Chercher une fiche…"></div><div id="memoEncRes">' + listeMemosEnc() + '</div>';
  }
  function listeMemosEnc() {
    const q = memoEncQ.trim().toLowerCase(), l = (memosEnc.fichiers || []).filter(f => !q || f.nom.toLowerCase().indexOf(q) >= 0).sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true }));
    if (!l.length) return '<div class="vide">Aucune fiche ne correspond.</div>';
    return l.map(f => '<button class="carte memo-c" data-act="memo" data-id="' + esc(f.id) + '"><span>📄</span><span>' + esc(f.nom) +
      (f.themes && f.themes.length ? '<span class="petit"> · ' + esc(f.themes.map(t => t.replace('|', ' ')).slice(0, 3).join(' ; ')) + '</span>' : f.tous ? '<span class="petit"> · pour tous</span>' : '') + '</span></button>').join('');
  }

  /* ----- v1.15 : quiz de suivi (créés par le responsable pédagogique et les responsables de niveau) ----- */
  let qsOuvert = null, qsEdit = null;
  const mesNiveauxQS = () => nivE('quizsuivi');
  const peutEditerQS = q => aRole('PEDA') || (q.niveaux.length && q.niveaux.every(n => nivE('quizsuivi').indexOf(n) >= 0));
  function vueQuizSuivi() {
    const E = S.dataE, L = (E.quizSuivi || []).slice().sort((a, b) => String(b.le).localeCompare(String(a.le)));
    const jsps = (E.jsp || []).filter(j => j.statut === 'Actif'), att = S.outbox.filter(o => o.action === 'quizsuivi.enregistrer').length;
    return '<p class="petit">Un quiz de suivi vérifie ce que les JSP ont retenu. Chaque JSP du niveau le trouve dans son Espace (rubrique Réviser) : une seule tentative, puis il voit sa note et la correction. ' +
      'Les résultats ne sont visibles que par le responsable pédagogique et les responsables du niveau.</p>' +
      (att ? '<div class="alerte">⏳ ' + att + ' modification(s) de quiz en attente d\'envoi.</div>' : '') +
      (mesNiveauxQS().length ? '<div class="btns"><button class="btn principal" data-act="qsnouveau">＋ Nouveau quiz de suivi</button></div>' : '') +
      (L.length ? L.map(q => carteQS(q, jsps)).join('') : '<div class="vide">Aucun quiz de suivi pour l\'instant.</div>');
  }
  function carteQS(q, jsps) {
    const cibles = jsps.filter(j => q.niveaux.indexOf(j.niveau) >= 0), R = q.resultats || [], ed = peutEditerQS(q);
    const moy = R.length ? Math.round(10 * R.reduce((a, r) => a + r.score / (r.total || 1), 0) / R.length * 20) / 10 : null;
    let detail = '';
    if (qsOuvert === q.id) {
      const parJ = {}; R.forEach(r => parJ[r.jid] = r);
      const taux = q.questions.map((x, i) => R.length ? Math.round(100 * R.filter(r => r.reponses[i] === x.bonne).length / R.length) : null);
      detail = '<div class="lv-wrap" style="margin-top:8px"><table class="tab-suivi"><tr><th>JSP</th><th>Note</th><th>Le</th></tr>' +
        cibles.sort((a, b) => a.label.localeCompare(b.label, 'fr')).map(j => { const r = parJ[j.id]; return '<tr><td>' + esc(nomJsp(j)) + ' <span class="badge">' + esc(j.niveau) + '</span></td><td>' +
          (r ? '<b>' + r.score + '</b> / ' + r.total : '<span class="petit">pas encore</span>') + '</td><td>' + (r ? esc(dFr(String(r.le).slice(0, 10))) : '') + '</td></tr>'; }).join('') + '</table></div>' +
        '<h3 style="margin-top:12px">Réussite par question</h3>' + q.questions.map((x, i) => '<div class="ligne-j"><div>' + (i + 1) + '. ' + esc(x.q) + '</div><div class="petit">✔ ' + esc(x.choix[x.bonne]) +
          (taux[i] != null ? ' · <b class="' + (taux[i] >= 70 ? 'txt-vert' : 'txt-orange') + '">' + taux[i] + ' % de bonnes réponses</b>' : '') + '</div></div>').join('');
    }
    return '<div class="bloc"><div class="bloc-tete"><b>🎯 ' + esc(q.titre) + '</b>' + (q.ouvert ? '<span class="statut valide">ouvert aux JSP</span>' : '<span class="statut brouillon">fermé</span>') + '</div>' +
      '<div class="petit">' + esc(q.niveaux.join(', ')) + ' · ' + q.questions.length + ' question(s) · créé par ' + esc(q.par) + (q.le ? ' le ' + esc(dFr(String(q.le).slice(0, 10))) : '') + '</div>' +
      '<div class="petit"><b>' + R.length + ' / ' + cibles.length + '</b> JSP ont répondu' + (moy != null ? ' · moyenne <b>' + moy + ' / 20</b>' : '') + '</div>' +
      '<div class="btns-l"><button class="btn lien" data-act="qsres" data-id="' + esc(q.id) + '">' + (qsOuvert === q.id ? 'Masquer les résultats' : 'Voir les résultats') + '</button>' +
      (ed ? '<button class="btn lien" data-act="qsouvrir" data-id="' + esc(q.id) + '" data-v="' + (q.ouvert ? '0' : '1') + '">' + (q.ouvert ? 'Fermer' : 'Ouvrir aux JSP') + '</button>' +
        (R.length ? '' : '<button class="btn lien" data-act="qsmodif" data-id="' + esc(q.id) + '">Modifier</button>') +
        '<button class="btn lien" data-act="qssuppr" data-id="' + esc(q.id) + '">Supprimer</button>' : '') + '</div>' + detail + '</div>';
  }
  function panneauQS() {
    const Z = qsEdit, nivs = mesNiveauxQS();
    ouvrirPanneau('<h2>' + (Z.id ? 'Modifier le quiz' : 'Nouveau quiz de suivi') + '</h2><form id="fQS" class="champs" onsubmit="return false">' +
      '<div class="champ large"><label>Titre</label><input name="titre" maxlength="120" value="' + esc(Z.titre) + '" placeholder="ex. Les EPI – contrôle du 15/12"></div>' +
      '<div class="champ large"><label>Niveaux</label><div class="cases">' + nivs.map(n => '<label><input type="checkbox" name="niv" value="' + n + '"' + (Z.niveaux.indexOf(n) >= 0 ? ' checked' : '') + '> ' + n + '</label>').join('') + '</div></div>' +
      Z.questions.map((x, i) => '<div class="qs-q champ large"><div class="bloc-tete"><b>Question ' + (i + 1) + '</b>' + (Z.questions.length > 1 ? '<button type="button" class="btn lien" data-act="qssupq" data-i="' + i + '">Retirer</button>' : '') + '</div>' +
        '<textarea name="q' + i + '" maxlength="400" placeholder="La question">' + esc(x.q) + '</textarea>' +
        [0, 1, 2, 3].map(k => '<label class="qs-c"><input type="radio" name="b' + i + '" value="' + k + '"' + (x.bonne === k ? ' checked' : '') + ' title="Bonne réponse"><input name="c' + i + '_' + k + '" maxlength="200" value="' + esc(x.choix[k] || '') + '" placeholder="Réponse ' + 'ABCD'.charAt(k) + (k < 2 ? '' : ' (facultatif)') + '"></label>').join('') +
        '<input name="e' + i + '" maxlength="400" value="' + esc(x.expl || '') + '" placeholder="Explication montrée avec la correction (facultatif)"></div>').join('') +
      '<div class="champ large"><div class="btns"><button type="button" class="btn contour" data-act="qsajq">＋ Ajouter une question</button></div><p class="petit">Coche le rond devant la bonne réponse.</p></div>' +
      '<div class="champ large"><div class="cases"><label><input type="checkbox" name="ouvert"' + (Z.ouvert ? ' checked' : '') + '> Ouvert aux JSP (sinon : préparé, mais invisible pour eux)</label></div></div>' +
      '<p id="errQS" class="alerte rouge champ large" style="display:none;margin:0"></p>' +
      '<div class="champ large"><div class="btns"><button type="button" class="btn principal" data-act="qsok">Enregistrer le quiz</button><button type="button" class="btn contour" data-act="fermer">Annuler</button></div></div></form>');
  }
  /** Relit le formulaire du quiz (sans le valider). */
  function lireQS() {
    const f = document.getElementById('fQS'); if (!f) return;
    const Z = qsEdit, v = n => f.elements[n] ? f.elements[n].value : '';
    Z.titre = v('titre'); Z.niveaux = [...f.querySelectorAll('[name=niv]:checked')].map(x => x.value); Z.ouvert = f.elements.ouvert.checked;
    Z.questions = Z.questions.map((x, i) => { const b = f.querySelector('[name=b' + i + ']:checked'); return { q: v('q' + i), choix: [0, 1, 2, 3].map(k => v('c' + i + '_' + k)), bonne: b ? Number(b.value) : -1, expl: v('e' + i) }; });
  }

  /* ----- v1.15 : questions d'aide du carnet de bord (liste générale et questions d'un cours) ----- */
  const peutQuestionsCours = c => aRole('PEDA') || c.leader === moi().nom || (cyclesDe(c.tranche).length && cyclesDe(c.tranche).every(n => nivE('carnets').indexOf(n) >= 0));
  function panneauQuestions(n) {
    const Q = (S.dataE && S.dataE.carnetQuestions) || [], c = n ? trouverCours(Number(n)) : null, peda = aRole('PEDA');
    const supp = q => peda || q.par === moi().nom ? '<button class="btn lien" data-act="cqsuppr" data-id="' + esc(q.id) + '" data-n="' + esc(n || '') + '">✕</button>' : '';
    const ligne = q => '<div class="prog-l"><div>' + esc(q.question) + (q.portee === 'COURS' ? '<div class="petit">' + esc(dFr(q.date)) + ' · ' + esc(q.niveaux.join(', ')) + ' · ' + esc(q.par) + '</div>' : '') + '</div>' + supp(q) + '</div>';
    let h = '<h2>💭 Questions d\'aide du carnet</h2><p class="petit">Les JSP les voient en écrivant leur note de carnet, pour savoir quoi raconter. Elles ne sont pas des devoirs : ils répondent s\'ils le veulent.</p>';
    if (c) {
      const l = Q.filter(q => q.portee === 'COURS' && q.date === c.date && q.niveaux.some(x => cyclesDe(c.tranche).indexOf(x) >= 0));
      h += '<h3>' + esc(c.theme) + ' · ' + esc(dFr(c.date)) + ' (' + esc(cyclesDe(c.tranche).join(', ')) + ')</h3>' + (l.length ? l.map(ligne).join('') : '<p class="petit">Aucune question pour ce cours.</p>') +
        '<div class="champ large" style="margin-top:8px"><textarea id="cqTxt" maxlength="300" placeholder="ex. Quelle pièce de l\'ARI vérifies-tu en premier ?"></textarea></div>' +
        '<div class="btns"><button class="btn principal" data-act="cqajout" data-n="' + c.n + '">Ajouter cette question au cours</button></div>';
      h += '<h3 style="margin-top:14px">Liste générale (tous les cours)</h3>' + (Q.filter(q => q.portee === 'TOUS').map(ligne).join('') || '<p class="petit">Vide.</p>');
    } else {
      h += '<h3>Liste générale (tous les cours)</h3>' + (Q.filter(q => q.portee === 'TOUS').map(ligne).join('') || '<p class="petit">Aucune question générale pour l\'instant.</p>') +
        (peda ? '<div class="champ large" style="margin-top:8px"><textarea id="cqTxt" maxlength="300" placeholder="ex. Qu\'est-ce que tu as appris de nouveau ce soir ?"></textarea></div><div class="btns"><button class="btn principal" data-act="cqajout">Ajouter à la liste générale</button></div>' : '<p class="petit">La liste générale est tenue par le responsable pédagogique.</p>');
      const parCours = Q.filter(q => q.portee === 'COURS').sort((a, b) => b.date.localeCompare(a.date));
      h += '<h3 style="margin-top:14px">Questions des cours</h3>' + (parCours.length ? parCours.slice(0, 40).map(ligne).join('') : '<p class="petit">Aucune.</p>') +
        '<p class="petit">Pour ajouter des questions à un cours : ouvre le cours dans le planning, puis « 💭 Questions pour le carnet ».</p>';
    }
    ouvrirPanneau(h);
  }

  /* ----- Entretiens individuels et mise de côté (fiche JSP) ----- */
  const peutSuivreJ = j => aRole('PEDA') || nivE('presences').indexOf(j.niveau) >= 0 || nivE('livret').indexOf(j.niveau) >= 0;
  function blocEntretiens(j) {
    const l = ((S.dataE && S.dataE.entretiens) || []).filter(e => e.jid === j.id), der = l[0], ed = peutSuivreJ(j);
    const champ = (t, v) => v ? '<div class="ent-c"><b>' + t + '</b><div>' + esc(v).replace(/\n/g, '<br>') + '</div></div>' : '';
    const fiche = (e, ouvert) => '<details class="ent"' + (ouvert ? ' open' : '') + '><summary><b>' + dFr(e.date) + '</b> · ' + esc(e.par) + '</summary>' + champ('🎯 Objectifs fixés <span class="partage">👁 vu par le JSP</span>', e.objectifs) + champ('👍 Points forts <span class="partage">👁 vu par le JSP</span>', e.forts) +
      champ('📈 Axes de progrès <span class="partage">👁 vu par le JSP</span>', e.progres) + champ('📝 Notes <span class="prive">🔒 privé</span>', e.notes) + (ed ? '<button class="btn lien" data-act="entretien" data-jid="' + esc(j.id) + '" data-id="' + esc(e.id) + '">Corriger</button>' : '') + '</details>';
    return blocAvis(j, ed) + '<div class="bloc"><div class="bloc-tete"><h3>Entretiens individuels</h3>' + (ed ? '<button class="btn lien" data-act="entretien" data-jid="' + esc(j.id) + '">＋ Nouvel entretien</button>' : '') + '</div>' +
      (der ? (der.objectifs ? '<div class="info">🎯 <b>Objectifs fixés le ' + dFr(der.date) + '</b><br>' + esc(der.objectifs).replace(/\n/g, '<br>') + '</div>' : '') + l.map((e, i) => fiche(e, false)).join('') : '<p class="petit">Aucun entretien enregistré. La fiche ci-dessus (livret, présences, comportement, ICP) sert de base pour le préparer.</p>') + '</div>';
  }
  function panneauEntretien(jid, id) {
    const j = S.dataE.jsp.find(x => x.id === jid), l = (S.dataE.entretiens || []).filter(e => e.jid === jid), e = id ? l.find(x => x.id === id) : null, prec = e ? null : l[0];
    const z = (k, lab, ph) => '<div class="champ large"><label>' + lab + '</label><textarea name="' + k + '" placeholder="' + ph + '">' + esc(e ? e[k] : '') + '</textarea></div>';
    ouvrirPanneau('<h2>' + (e ? 'Entretien du ' + dFr(e.date) : 'Nouvel entretien') + '</h2><div class="petit">' + esc(nomJsp(j)) + ' · ' + esc(j.niveau) + '</div>' +
      (prec && prec.objectifs ? '<div class="info" style="margin-top:8px">🎯 Objectifs fixés le ' + dFr(prec.date) + ' :<br>' + esc(prec.objectifs).replace(/\n/g, '<br>') + '</div>' : '') + avisReprisPour(jid) +
      '<form id="fEnt" class="champs" style="margin-top:10px" onsubmit="return false"><div class="champ"><label>Date</label><input type="date" name="date" value="' + esc(e ? e.date : auj()) + '"></div>' +
      '<p class="petit champ large">👁 = visible par le JSP et sa famille dans l\'Espace JSP · 🔒 = reste privé.</p>' +
      z('forts', 'Points forts <span class="partage">👁 vu par le JSP</span>', 'Ce qui va bien') + z('progres', 'Axes de progrès <span class="partage">👁 vu par le JSP</span>', 'Ce qu\'il faut travailler') +
      z('objectifs', 'Objectifs jusqu\'au prochain entretien <span class="partage">👁 vu par le JSP</span>', 'Objectifs concrets, vérifiables') + z('notes', 'Notes <span class="prive">🔒 privé</span>', 'Ce que le JSP a exprimé, contexte…') +
      '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="entretienok" data-jid="' + esc(jid) + '" data-id="' + esc(id || '') + '">Enregistrer</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>');
  }
  /* ----- v1.25 : avis des encadrants pour préparer un entretien (privés : jamais vus par le JSP ni les autres encadrants) ----- */
  const AVL = () => (S.dataE && S.dataE.avis) || { aFaire: [], demandes: [] };
  function avisSuggeres(j) { // responsables du niveau, et ceux qui ont eu le JSP en cours ces 6 dernières semaines
    const P = (S.data.personnes || []).filter(p => !p.renfort && p.id !== moi().id), lim = plusJours(auj(), -42), vus = new Set();
    (S.data.cours || []).filter(c => c.statut === ST.VAL && c.date >= lim && c.date <= auj() && cyclesDe(c.tranche).indexOf(j.niveau) >= 0).forEach(c => equipeDe(c).forEach(x => vus.add(x)));
    return P.filter(p => (p.roles || []).indexOf('NIV') >= 0 && (p.niveaux || []).indexOf(j.niveau) >= 0 || vus.has(p.nom)).map(p => p.id);
  }
  function blocAvis(j, ed) {
    const D = AVL().demandes.filter(x => x.jid === j.id && !x.close); if (!ed && !D.length) return '';
    const champ = (t, v) => v ? '<div class="ent-c"><b>' + t + '</b><div>' + esc(v).replace(/\n/g, '<br>') + '</div></div>' : '';
    const carte = (x, a) => '<div class="avis-c' + (a.repris ? ' repris' : '') + '"><div class="bloc-tete"><b>' + esc(a.enc) + '</b>' + (a.repondu ? '<span class="petit">le ' + dFr(a.repondu) + '</span>' : '<span class="statut brouillon">en attente</span>') + '</div>' +
      (a.repondu ? champ('Points forts', a.forts) + champ('À travailler', a.travailler) + champ('À aborder', a.aborder) +
        '<label class="interr-l"><button class="interr' + (a.repris ? ' on' : '') + '" data-act="avisrepris" data-id="' + esc(a.id) + '" aria-label="Reprendre dans l\'entretien"></button>Reprendre dans l\'entretien</label>' : '') + '</div>';
    return '<div class="bloc avis-b"><div class="bloc-tete"><h3>Avis des encadrants <span class="prive">🔒 privé</span></h3>' + (ed ? '<button class="btn lien" data-act="avisdemander" data-jid="' + esc(j.id) + '">＋ Demander des avis</button>' : '') + '</div>' +
      (D.length ? D.map(x => '<div class="petit">Demandé le ' + dFr(x.le) + ' pour le ' + dFr(x.pour) + (x.msg ? ' · « ' + esc(x.msg) + ' »' : '') + ' · ' + x.avis.filter(a => a.repondu).length + ' / ' + x.avis.length + ' reçu(s)</div>' +
        x.avis.map(a => carte(x, a)).join('') + '<div class="btns"><button class="btn lien" data-act="avisclore" data-id="' + esc(x.id) + '">Entretien fait : clore la demande</button></div>').join('')
        : '<p class="petit">Avant un entretien, demande leur avis aux encadrants qui connaissent le JSP. Seuls toi et le responsable pédagogique les lisez.</p>') + '</div>';
  }
  function avisReprisPour(jid) {
    const l = []; AVL().demandes.filter(x => x.jid === jid && !x.close).forEach(x => x.avis.filter(a => a.repris).forEach(a => l.push(a)));
    return l.length ? '<details class="info" open style="margin-top:8px"><summary><b>Avis à reprendre (' + l.length + ')</b></summary>' + l.map(a => '<div class="petit"><b>' + esc(a.enc) + '</b> · ' + esc([a.forts && '👍 ' + a.forts, a.travailler && '📈 ' + a.travailler, a.aborder && '💬 ' + a.aborder].filter(Boolean).join(' · ')) + '</div>').join('') + '</details>' : '';
  }
  function panneauAvisDemander(jid) {
    const j = S.dataE.jsp.find(x => x.id === jid), sug = avisSuggeres(j), P = (S.data.personnes || []).filter(p => !p.renfort && p.id !== moi().id).sort((a, b) => (sug.indexOf(b.id) >= 0) - (sug.indexOf(a.id) >= 0) || a.nom.localeCompare(b.nom, 'fr'));
    ouvrirPanneau('<h2>Demander des avis</h2><div class="petit">' + esc(nomJsp(j)) + ' · ' + esc(j.niveau) + '</div>' +
      '<p class="petit" style="margin-top:8px">Cochés d\'office : les responsables du ' + esc(j.niveau) + ' et ceux qui ont eu ' + esc(j.prenom || 'le JSP') + ' en cours ces 6 dernières semaines. Change la liste comme tu veux.</p>' +
      '<div class="chips-sel">' + P.map(p => '<label class="chip-c"><input type="checkbox" name="avisEnc" value="' + esc(p.id) + '"' + (sug.indexOf(p.id) >= 0 ? ' checked' : '') + '><span>' + esc(p.nom) + '</span></label>').join('') + '</div>' +
      '<div class="champs" style="margin-top:10px"><div class="champ"><label for="avisPour">Avis souhaités avant le</label><input type="date" id="avisPour" value="' + plusJours(auj(), 7) + '"></div>' +
      '<div class="champ large"><label for="avisMsg">Message (facultatif)</label><textarea id="avisMsg" rows="2" placeholder="Ex. : entretien de mi-saison"></textarea></div></div>' +
      '<div class="btns"><button class="btn principal" data-act="avisdemok" data-jid="' + esc(jid) + '">Envoyer la demande</button><button class="btn contour" data-act="fermer">Annuler</button></div>' +
      '<p class="petit">Chacun reçoit une notification et voit la demande dans son « À traiter ». Les avis restent privés.</p>');
  }
  function panneauAvisListe() {
    const L = AVL().aFaire;
    ouvrirPanneau('<h2>Avis pour des entretiens</h2><p class="petit">Ton avis aide à préparer l\'entretien individuel du JSP. Il reste privé : seuls celui qui le demande et le responsable pédagogique le lisent, jamais le JSP ni sa famille.</p>' +
      (L.length ? L.map(x => '<div class="bloc"><div class="bloc-tete"><h3>' + esc(x.jsp) + '</h3><span class="petit">avant le ' + dFr(x.pour) + '</span></div><div class="petit">Demandé par ' + esc(x.par) + (x.msg ? ' · « ' + esc(x.msg) + ' »' : '') + (x.repondu ? ' · <b>déjà répondu le ' + dFr(x.repondu) + '</b>, tu peux corriger' : '') + '</div>' +
        '<div class="champs"><div class="champ large"><label>👍 Points forts</label><textarea id="avF' + esc(x.id) + '" rows="2">' + esc(x.forts) + '</textarea></div><div class="champ large"><label>📈 Points à travailler</label><textarea id="avT' + esc(x.id) + '" rows="2">' + esc(x.travailler) + '</textarea></div>' +
        '<div class="champ large"><label>💬 Points à aborder</label><textarea id="avA' + esc(x.id) + '" rows="2">' + esc(x.aborder) + '</textarea></div></div><div class="btns"><button class="btn principal" data-act="avisdonner" data-id="' + esc(x.id) + '">Envoyer mon avis</button></div></div>').join('')
        : '<div class="vide">Aucune demande d\'avis pour l\'instant.</div>') + '<div class="btns"><button class="btn contour" data-act="fermer">Fermer</button></div>');
  }

  function blocPause(j) {
    if (j.statut !== 'Actif' || !peutSuivreJ(j)) return '';
    const p = S.dataE.pauses && S.dataE.pauses[j.id];
    return '<div class="bloc"><h3>Mise de côté temporaire</h3>' + (p ?
      '<div class="alerte">⏸ Mis(e) de côté depuis le ' + dFr(p.depuis) + (p.jusqua ? ' jusqu\'au ' + dFr(p.jusqua) : '') + (p.motif ? ' · ' + esc(p.motif) : '') + '</div><div class="btns"><button class="btn contour" data-act="reprise" data-jid="' + esc(j.id) + '">Reprend maintenant</button></div>' :
      '<p class="petit">Blessure, longue absence… Le JSP reste dans la section et dans les Sheets, mais n\'apparaît plus dans les présences, le livret du soir, les statistiques et les alertes, jusqu\'à la date choisie.</p><div class="btns"><button class="btn contour" data-act="pause" data-jid="' + esc(j.id) + '">⏸ Mettre de côté</button></div>') + '</div>';
  }

  /* ================= v1.8 : ESPACE JSP (lecture seule, pour le JSP et sa famille) ================= */
  let espaceVue = 'accueil', espaceCycle = null, apercu = null;
  const ED = () => apercu || S.espace;
  function evIdxEspace(D) { const m = {}; (D.evals || []).forEach(x => m[x[0] + '|' + x[1]] = { res: x[2], date: x[3], nb: x[4] }); return m; }
  function refCycle(D, niv) { const d = niv.slice(3); return (D.ref || []).filter(i => i.niv.indexOf(d) >= 0).sort((a, b) => a.ordre - b.ordre); }
  function syntheseEspace(D, niv) { const m = evIdxEspace(D), st = { A: 0, EVA: 0, NA: 0, NE: 0, total: 0 }; refCycle(D, niv).forEach(it => { st.total++; const e = m[it.id + '|' + niv]; if (e && st[e.res] !== undefined) st[e.res]++; else st.NE++; }); return st; }
  function memosUniques(D) { const vus = {}, out = []; (D.memos || []).forEach(m => { if (vus[m.id]) { if (vus[m.id].cycles.indexOf(m.cycle) < 0) vus[m.id].cycles.push(m.cycle); return; } vus[m.id] = { id: m.id, nom: m.nom, url: m.url, cycles: [m.cycle] }; out.push(vus[m.id]); }); return out; }
  function memoPour(D, theme) { const vus = {}; return (D.memos || []).filter(x => x.theme === theme && !vus[x.id] && (vus[x.id] = 1)); }
  const lienMemo = m => '<a class="btn lien" href="' + esc(m.url) + '" target="_blank" rel="noopener">📄 ' + esc(m.nom) + '</a>';
  const boutonMemo = l => (l || []).map(lienMemo).join('');
  const boutonIcs = c => '<button class="btn lien" data-act="ics" data-d="' + esc(c.date) + '" data-h="' + esc(c.heure || '19:00') + '" data-du="' + (c.duree || 2) + '" data-t="' + esc(c.theme) + '" data-l="' + esc(c.lieu) + '">📅 Ajouter à mon agenda</button>';
  const dLong = iso => { const d = dObj(iso); return JOURS[d.getDay()] + ' ' + d.getDate() + ' ' + MOIS[d.getMonth()].toLowerCase(); };

  /* ----- v1.10 : auto-positionnement, quiz, carnet de bord, tenue, jalons ----- */
  const AP = { S: ['👍', 'Je sais faire'], P: ['🤔', 'Pas encore sûr'], A: ['🙋', 'Besoin d\'aide'] };
  const lectureSeule = () => !!apercu;
  function rafraichirEspace() { rendre(); }
  const texteBr = t => esc(t).replace(/\n/g, '<br>');
  function apBoutons(D, iid) {
    const v = (D.autopos || {})[iid], cur = v ? v[0] : '';
    return '<div class="ap-b">' + ['S', 'P', 'A'].map(k => '<button class="ap ap-' + k + (cur === k ? ' on' : '') + '" data-act="autopos" data-iid="' + esc(iid) + '" data-v="' + k + '"' + (lectureSeule() ? ' disabled' : '') + '>' + AP[k][0] + ' ' + AP[k][1] + '</button>').join('') + '</div>';
  }
  function envoyerAutopos(iid, v) {
    const libre = S.outbox.find((op, i) => op.action === 'espace.autopos' && !(enCours && i === 0));
    if (libre) { libre.donnees.pos[iid] = v; sauver(); rendre(); return; }
    ajouterOp('espace.autopos', { pos: { [iid]: v } }, 'Mon livret : comment je me sens', 'eval');
  }

  /* Jalons : calculés sur l'appareil à partir du livret et des quiz (rien n'est envoyé). */
  function jalons(D) {
    const out = [], m = evIdxEspace(D), dA = (it, niv) => { const e = m[it.id + '|' + niv]; return e && e.res === 'A' ? e.date : null; };
    ['JSP1', 'JSP2', 'JSP3', 'JSP4'].filter(n => n <= D.jsp.niveau).forEach(niv => {
      const L = refCycle(D, niv); if (!L.length) return;
      const dates = L.map(it => dA(it, niv)).filter(Boolean).sort();
      [25, 50, 75, 100].forEach(p => { const k = Math.ceil(L.length * p / 100); if (k && dates.length >= k) out.push({ id: niv + '-' + p, ic: p === 100 ? '🏆' : '⭐', titre: p === 100 ? 'Livret ' + niv + ' entièrement acquis !' : p + ' % du livret ' + niv + ' acquis', date: dates[k - 1] }); });
      const parties = {}; L.forEach(it => (parties[it.partie] = parties[it.partie] || []).push(it));
      Object.keys(parties).forEach(pt => { const d = parties[pt].map(it => dA(it, niv)); if (parties[pt].length >= 2 && d.every(Boolean)) out.push({ id: niv + '-P-' + pt, ic: '🎖️', titre: pt + ' : tout est acquis', date: d.sort().pop() }); });
    });
    const R = (D.quiz && D.quiz.res) || {}, ks = Object.keys(R).filter(k => R[k].nb), parfaits = ks.filter(k => R[k].sur && R[k].meilleur === R[k].sur);
    if (ks.length) out.push({ id: 'Q1', ic: '🧠', titre: 'Premier quiz terminé', date: ks.map(k => R[k].der).sort()[0] });
    if (parfaits.length) out.push({ id: 'Q100', ic: '💯', titre: 'Un quiz sans aucune faute', date: parfaits.map(k => R[k].der).sort()[0] });
    if (parfaits.length >= 5) out.push({ id: 'Q5', ic: '🧠', titre: '5 quiz sans faute', date: parfaits.map(k => R[k].der).sort()[4] });
    return out.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }
  function jalonsNouveaux(D) {
    const l = jalons(D);
    if (!S.jalonsVus) { const lim = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10); S.jalonsVus = l.filter(x => x.date && x.date < lim).map(x => x.id); sauver(); }
    return l.filter(x => S.jalonsVus.indexOf(x.id) < 0);
  }
  const ligneJalon = x => '<div class="jalon"><span class="jalon-ic">' + x.ic + '</span><div><b>' + esc(x.titre) + '</b>' + (x.date ? '<div class="petit">' + dFr(x.date) + '</div>' : '') + '</div></div>';

  function espaceAccueil(D) {
    const e = (D.entretiens || [])[0], c = (D.prochains || [])[0], st = syntheseEspace(D, D.jsp.niveau);
    const nouv = lectureSeule() ? [] : jalonsNouveaux(D), tous = jalons(D);
    const ap = D.autopos || {}, nAide = Object.keys(ap).filter(k => ap[k][0] === 'A').length;
    const qz = quizDispo(D), aFaire = qz.filter(x => !x.res).length;
    return '<h2 class="titre-vue">Bonjour ' + esc(D.jsp.prenom) + ' 👋</h2>' + (lectureSeule() ? '' : agjCarte()) +
      (nouv.length ? '<div class="bloc jalon-new"><h3>🎉 Bravo !</h3>' + nouv.slice(0, 3).map(ligneJalon).join('') + (nouv.length > 3 ? '<p class="petit">… et ' + (nouv.length - 3) + ' autre(s).</p>' : '') +
        '<div class="btns"><button class="btn principal" data-act="jalonsvus">Super !</button></div></div>' : '') +
      (D.pause ? '<div class="alerte">⏸ Tu es en pause pour le moment' + (D.pause.jusqua ? ' (jusqu\'au ' + dFr(D.pause.jusqua) + ')' : '') + '. Prends soin de toi !</div>' : '') +
      '<div class="bloc"><h3>🎯 Mes objectifs</h3>' + (e ? '<div class="petit">Fixés lors de mon entretien du ' + dFr(e.date) + '</div>' +
        (e.objectifs ? '<div class="obj">' + texteBr(e.objectifs) + '</div>' : '') +
        (e.forts ? '<div class="ent-c"><b>👍 Mes points forts</b><div>' + texteBr(e.forts) + '</div></div>' : '') +
        (e.progres ? '<div class="ent-c"><b>📈 Ce que je travaille</b><div>' + texteBr(e.progres) + '</div></div>' : '') :
        '<p class="petit">Tes objectifs apparaîtront ici après ton prochain entretien avec ton responsable.</p>') + '</div>' +
      espacePhotos(D) +
      (c ? '<div class="bloc"><h3>📅 Mon prochain cours</h3><div class="cours-j"><b>' + esc(dLong(c.date)) + (c.heure ? ' · ' + esc(c.heure) : '') + '</b><div>' + esc(c.theme) + '</div><div class="petit">' + esc(c.lieu) + '</div>' + jjTexte(c.jspJour) +
        '<div class="btns-l">' + boutonIcs(c) + boutonMemo(memoPour(D, c.theme)) + '</div></div></div>' : '') +
      ((D.rattrapages || []).length ? '<div class="bloc"><h3>🔁 À rattraper</h3><p class="petit">Tu as manqué ces cours : lis la fiche mémo et parles-en à ton encadrant.</p>' +
        D.rattrapages.map(r => '<div class="ligne-j"><div><b>' + dFr(r.date) + '</b> · ' + esc(r.lib) + '</div><div class="btns-l">' + (r.themes || []).map(t => boutonMemo(memoPour(D, t))).join('') + '</div></div>').join('') + '</div>' : '') +
      ((D.apc || []).length ? '<div class="bloc"><h3>🧩 Mes ateliers de reprise (APC)</h3><p class="petit">Un petit atelier pour reprendre une notion qui n\'est pas encore acquise.</p>' +
        D.apc.map(a => '<div class="ligne-j"><div>' + esc(a.lib) + '</div><div class="petit">' + (a.prevu ? 'Prévu le ' + dFr(a.prevu) : 'Date à venir') + '</div></div>').join('') + '</div>' : '') +
      '<div class="bloc"><h3>📘 Mon livret ' + esc(D.jsp.niveau) + '</h3>' + barreSynthese(st) +
        '<p class="petit">' + (Object.keys(ap).length ? 'Tu t\'es positionné(e) sur ' + Object.keys(ap).length + ' connaissance(s)' + (nAide ? ', dont ' + nAide + ' où tu demandes de l\'aide' : '') + '.' : '👋 Dis à tes encadrants comment tu te sens sur chaque connaissance : ouvre ton livret.') + '</p>' +
        '<div class="btns"><button class="btn contour" data-act="evue" data-v="livret">Voir mon livret</button></div></div>' +
      (quizSuiviAFaire(D).length ? '<div class="bloc jalon-new"><h3>🎯 Quiz de suivi à faire</h3>' + quizSuiviAFaire(D).map(q => '<div class="ligne-j"><b>' + esc(q.titre) + '</b> <span class="petit">· ' + q.questions.length + ' question(s)</span></div>').join('') +
        '<div class="btns"><button class="btn principal" data-act="qsvoir">J\'y vais</button></div></div>' : '') +
      (qz.length ? '<div class="bloc"><h3>🧠 Réviser</h3><p class="petit">' + qz.length + ' quiz d\'entraînement disponible(s)' + (aFaire ? ', dont ' + aFaire + ' que tu n\'as pas encore fait(s)' : '') + '.</p><div class="btns"><button class="btn contour" data-act="evue" data-v="reviser">Faire un quiz</button></div></div>' : '') +
      (tous.length ? '<div class="bloc"><h3>🏅 Mes jalons (' + tous.length + ')</h3>' + tous.slice(0, 3).map(ligneJalon).join('') + (tous.length > 3 ? '<div class="btns"><button class="btn lien" data-act="evue" data-v="livret">Tous mes jalons</button></div>' : '') + '</div>' : '');
  }
  /** v1.20 : photographie des séances d'évaluation validées (si le responsable pédagogique a ouvert l'espace Évaluation). */
  function espacePhotos(D) {
    const l = D.evalPhotos || []; if (!l.length) return '';
    const R = { NA: 0, EVA: 1, A: 2 }, b = r => '<span class="ev-r res-' + r + '">' + r + '</span>';
    const une = (p, prev, grand) => {
      const forts = p.ateliers.filter(a => a.res === 'A').map(a => a.nom), revoir = p.ateliers.filter(a => a.res === 'NA').map(a => a.nom).concat(p.lignes.filter(x => x.res === 'NA').map(x => x.lib)).filter((x, i, t) => t.indexOf(x) === i);
      let up = 0, down = 0; if (prev) p.lignes.forEach(x => { const y = prev.lignes.find(z => z.lib === x.lib); if (y) { if (R[x.res] > R[y.res]) up++; if (R[x.res] < R[y.res]) down++; } });
      const v = p.lignes.map(x => x.res), n = v.length || 1;
      return '<div class="ev-photo"><div class="bloc-tete"><b>' + esc(p.titre) + '</b><span class="petit">' + dFr(p.date) + '</span></div>' +
        '<div class="ev-barre-c ev-barre-h"><span class="ev-fA" style="flex:' + v.filter(x => x === 'A').length + '"></span><span class="ev-fE" style="flex:' + v.filter(x => x === 'EVA').length + '"></span><span class="ev-fN" style="flex:' + v.filter(x => x === 'NA').length + '"></span></div>' +
        '<div class="petit">' + Math.round(v.filter(x => x === 'A').length / n * 100) + ' % acquis' + (p.qcm ? ' · QCM ' + p.qcm.pct + ' %' : '') + (prev ? ' · par rapport à la fois d\'avant : ' + (up ? up + ' ▲ ' : '') + (down ? down + ' ▼' : '') + (!up && !down ? 'pareil' : '') : '') + '</div>' +
        (grand ? '<div class="ev-photo-at">' + p.ateliers.map(a => '<span>' + esc(a.nom) + ' ' + b(a.res) + '</span>').join('') + '</div>' +
          (forts.length ? '<div class="ent-c"><b>👍 Mes points forts</b><div>' + esc(forts.join(', ')) + '</div></div>' : '') +
          (revoir.length ? '<div class="ent-c"><b>📈 À retravailler</b><div>' + esc(revoir.slice(0, 6).join(' · ')) + '</div></div>' : '') : '') + '</div>';
    };
    return '<div class="bloc"><h3>📸 Ma photographie d\'évaluation</h3><p class="petit">Ce que montre ta dernière séance d\'évaluation, pour toi et pour tes encadrants.</p>' + une(l[0], l[1], true) +
      (l.length > 1 ? '<details><summary class="petit">Mes séances précédentes (' + (l.length - 1) + ')</summary>' + l.slice(1).map((p, i) => une(p, l[i + 2], false)).join('') + '</details>' : '') + '</div>';
  }
  function espaceLivret(D) {
    const m = evIdxEspace(D), cycles = ['JSP1', 'JSP2', 'JSP3', 'JSP4'].filter(n => n <= D.jsp.niveau);
    const cyc = cycles.indexOf(espaceCycle) >= 0 ? espaceCycle : D.jsp.niveau, lignes = refCycle(D, cyc), actuel = cyc === D.jsp.niveau;
    const grp = k => lignes.filter(it => { const e = m[it.id + '|' + cyc]; return k === 'NE' ? !e : e && e.res === k; });
    const liste = (l, vide) => l.length ? l.map(it => { const e = m[it.id + '|' + cyc]; return '<div class="lj' + (actuel ? ' lj-ap' : '') + '"><div class="lj-lib">' + esc(it.lib) + '<div class="petit">' + esc(it.partie) + '</div></div><div class="lj-res">' + resBadge(e && e.res) + (e ? '<div class="petit">' + dFr(e.date) + '</div>' : '') + '</div>' + (actuel ? apBoutons(D, it.id) : '') + '</div>'; }).join('') : '<p class="petit">' + vide + '</p>';
    const ICPs = (D.icp || []).slice().reverse(), J = jalons(D);
    return (cycles.length > 1 ? '<div class="filtres">' + cycles.map(n => '<button class="puce' + (n === cyc ? ' actif' : '') + '" data-act="ecycle" data-v="' + n + '">' + n + '</button>').join('') + '</div>' : '') +
      '<div class="bloc"><h3>Mon livret ' + cyc + '</h3>' + barreSynthese(syntheseEspace(D, cyc)) + '<p class="petit">A = acquis · EVA = en voie d\'acquisition · NA = pas encore acquis.</p>' +
      (actuel ? '<div class="info">👋 Pour chaque connaissance, dis comment tu te sens : 👍 je sais faire, 🤔 pas encore sûr, 🙋 besoin d\'aide. Tes encadrants le voient dans le livret et peuvent t\'aider. Touche à nouveau pour enlever.</div>' : '') + '</div>' +
      '<div class="bloc"><h3 class="txt-orange">📈 À retravailler</h3>' + liste(grp('NA').concat(grp('EVA')), grp('NE').length === lignes.length ? 'Pas encore d\'évaluation sur ce cycle.' : 'Rien à retravailler pour l\'instant, bravo !') + '</div>' +
      (actuel ? '<div class="bloc"><h3>⬜ Pas encore évalué (' + grp('NE').length + ')</h3>' + liste(grp('NE'), 'Tout a été évalué !') + '</div>' : '') +
      '<div class="bloc"><h3 class="txt-vert">✅ Ce que je maîtrise</h3>' + liste(grp('A'), 'Pas encore de connaissance acquise sur ce cycle.') + '</div>' +
      (!actuel ? '<details class="bloc"><summary><b>⬜ Pas encore évalué (' + grp('NE').length + ')</b></summary>' + liste(grp('NE'), '') + '</details>' : '') +
      (J.length ? '<div class="bloc"><h3>🏅 Mes jalons</h3>' + J.map(ligneJalon).join('') + '</div>' : '') +
      (ICPs.length ? '<div class="bloc"><h3>🏃 Mes tests sportifs (ICP)</h3><div class="lv-wrap"><table class="tab-suivi"><tr><th>Date</th>' + ICP.map(k => '<th>' + k[1] + '</th>').join('') + '</tr>' +
        ICPs.map(x => '<tr><td>' + dFr(x.date) + '</td>' + ICP.map(k => '<td>' + (x[k[0]] === '' ? '—' : k[2] === 'm:s' ? mmss(x[k[0]]) : x[k[0]]) + '</td>').join('') + '</tr>').join('') + '</table></div><p class="petit">Compare-toi seulement à toi-même : chaque progrès compte.</p></div>' : '');
  }
  const jjTexte = j => !j ? '' : j.moi ? '<div class="jj-e moi">🎖️ JSP du jour : <b>c\'est toi !</b></div>' : '<div class="jj-e">🎖️ JSP du jour : ' + esc(j.nom) + '</div>';
  const PRES = { P: ['✅', 'Présent', 'valide'], R: ['⏰', 'En retard', 'attente'], A: ['❌', 'Absent', 'revoir'] };
  function blocPresences(D) {
    const P = D.presences; if (!P || !P.liste) return '';
    const tot = P.P + P.R + P.A, ar = P.liste.filter(x => x.pres !== 'P');
    return '<div class="bloc"><h3>📋 Mes présences ' + esc(P.saison) + '</h3>' + (tot ? '<div class="kpis"><div><b>' + P.P + '</b><span>présent(e)</span></div><div><b>' + P.R + '</b><span>retard(s)</span></div><div><b>' + P.A + '</b><span>absence(s)</span></div><div><b>' + Math.round(100 * (P.P + P.R) / tot) + ' %</b><span>de présence</span></div></div>' +
      (ar.length ? '<h3 style="margin-top:12px">Mes absences et retards</h3>' + ar.map(x => '<div class="ligne-j pres-l"><span class="statut ' + PRES[x.pres][2] + '">' + PRES[x.pres][0] + ' ' + PRES[x.pres][1] + '</span><div><b>' + dFr(x.date) + '</b> · ' + esc(x.lib) + '</div></div>').join('') :
        '<p class="petit">Aucune absence ni aucun retard cette saison. Bravo !</p>') +
      '<p class="petit">Saisi par tes encadrants à chaque séance. Une erreur ? Parles-en à ton responsable de niveau.</p>' : '<p class="petit">Pas encore de séance saisie cette saison.</p>') + '</div>';
  }
  function espaceCours(D) {
    const l = D.prochains || [], pas = (D.passes || []).slice(0, 6), pres = {}; ((D.presences && D.presences.liste) || []).forEach(x => pres[x.date] = x.pres);
    return '<h2 class="titre-vue">Mes prochains cours (' + esc(D.jsp.niveau) + ')</h2>' + (l.length ? l.map(c => '<div class="bloc cours-j' + (c.jspJour && c.jspJour.moi ? ' jj-moi' : '') + '"><b>' + esc(dLong(c.date)) + (c.heure ? ' · ' + esc(c.heure) : '') + '</b><div>' + esc(c.theme) + '</div>' + (c.leader ? '<div class="petit lead-nom">★ Leader : ' + esc(c.leader) + '</div>' : '') + '<div class="petit">' + esc(c.lieu) +
      (c.duree ? ' · ' + duree(c.duree) : '') + '</div>' + jjTexte(c.jspJour) + '<div class="btns-l">' + boutonIcs(c) + boutonMemo(memoPour(D, c.theme)) + '</div>' + blocLignesCours(D, c, false) + '</div>').join('') : '<div class="vide">Aucun cours validé à venir pour l\'instant.</div>') +
      blocPresences(D) +
      (pas.length ? '<div class="bloc"><h3>🕘 Mes derniers cours</h3>' + pas.map((c, i) => '<div class="ligne-j"><div><b>' + dFr(c.date) + '</b> · ' + esc(c.theme) + (pres[c.date] ? ' <span class="statut ' + PRES[pres[c.date]][2] + '">' + PRES[pres[c.date]][0] + ' ' + PRES[pres[c.date]][1] + '</span>' : '') + '</div>' + jjTexte(c.jspJour) + (i < 3 ? blocLignesCours(D, c, i === 0 && pres[c.date] !== 'A') : '') + '</div>').join('') + '</div>' : '');
  }
  let memoQ = '';
  function espaceFiches(D) {
    const l = memosUniques(D), q = memoQ.trim().toLowerCase(), f = l.filter(m => !q || m.nom.toLowerCase().indexOf(q) >= 0);
    if (!l.length) return '<div class="vide">Les fiches mémo arrivent bientôt.</div>';
    const rang = m => m.cycles.indexOf('TOUS') >= 0 ? 9 : Math.max(...m.cycles.map(c => +c.slice(3)));
    const carte = m => '<a class="carte memo-c" href="' + esc(m.url) + '" target="_blank" rel="noopener"><span>📄</span><span>' + esc(m.nom) + '</span></a>';
    return '<div class="champ" style="margin-bottom:8px"><input data-memoq="1" value="' + esc(memoQ) + '" placeholder="Chercher une fiche…"></div><div id="memoRes">' +
      [[9, 'Pour tous'], [4, 'JSP4'], [3, 'JSP3'], [2, 'JSP2'], [1, 'JSP1']].map(([r, t]) => { const x = f.filter(m => rang(m) === r).sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true })); return x.length ? '<div class="mois">' + t + '</div>' + x.map(carte).join('') : ''; }).join('') + '</div>';
  }

  /* ----- v1.15 : nouveautés de l'Espace JSP (cloche du bandeau) -----
   * Calculées sur l'appareil en comparant les données reçues avec celles déjà vues. Gardées à part (par JSP) :
   * sur la tablette de la section, chacun retrouve ses nouveautés après la déconnexion d'un autre. */
  const VUS_K = 'appliJSP.vus';
  function vusLire() { try { return JSON.parse(localStorage.getItem(VUS_K) || '{}'); } catch (e) { return {}; } }
  function vusEcrire(m) { try { const k = Object.keys(m); if (k.length > 40) k.sort((a, b) => (m[a].t || '').localeCompare(m[b].t || '')).slice(0, k.length - 40).forEach(x => delete m[x]); localStorage.setItem(VUS_K, JSON.stringify(m)); } catch (e) { } }
  function elementsEspace(D) {
    const out = [], ref = {}; (D.ref || []).forEach(i => ref[i.id] = i);
    (D.evals || []).forEach(x => { const it = ref[x[0]]; if (it) out.push({ k: 'ev|' + x[0] + '|' + x[1] + '|' + x[3] + '|' + x[2], txt: '📘 Évaluation ' + x[2] + ' : « ' + it.lib + ' »', v: 'livret', d: x[3] }); });
    memosUniques(D).forEach(m => out.push({ k: 'memo|' + m.id, txt: '📄 Nouvelle fiche mémo : ' + m.nom, v: 'fiches' }));
    quizDispo(D).forEach(q => out.push({ k: 'quiz|' + q.niv + '|' + q.theme, txt: '🧠 Nouveau quiz d\'entraînement : ' + q.theme, v: 'reviser' }));
    (D.quizSuivi || []).filter(q => q.ouvert && !q.fait).forEach(q => out.push({ k: 'qs|' + q.id, txt: '🎯 Quiz de suivi à faire : ' + q.titre, v: 'suivi' }));
    (D.carnet || []).filter(e => e.lue).forEach(e => out.push({ k: 'lu|' + e.id, txt: '✍️ Tes encadrants ont lu ta note du ' + dFr(e.date), v: 'carnet' }));
    ((D.habillement && D.habillement.demandes) || []).filter(d => d.n).forEach(d => out.push({ k: 'hab|' + d.n + '|' + d.statut + '|' + (d.reponse ? 1 : 0), txt: '🧥 Ta demande d\'échange (' + d.cat + ') : ' + d.statut + (d.reponse ? ' · réponse reçue' : ''), v: 'moi' }));
    (D.prochains || []).forEach(c => { out.push({ k: 'c|' + c.date + '|' + c.theme, txt: '📅 Nouveau cours le ' + dLong(c.date) + ' : ' + c.theme, v: 'cours' });
      if (c.jspJour && c.jspJour.moi) out.push({ k: 'jj|' + c.date, txt: '🎖️ Tu es JSP du jour le ' + dLong(c.date) + ' !', v: 'cours' }); });
    (D.entretiens || []).forEach(e => out.push({ k: 'ent|' + e.date, txt: '🎯 Tes objectifs ont été mis à jour (entretien du ' + dFr(e.date) + ')', v: 'accueil' }));
    (D.apc || []).forEach(a => out.push({ k: 'apc|' + a.lib + '|' + (a.prevu || ''), txt: '🧩 Atelier de reprise : ' + a.lib + (a.prevu ? ' (prévu le ' + dFr(a.prevu) + ')' : ''), v: 'accueil' }));
    (D.carnetQuestions || []).filter(q => q.portee === 'COURS').forEach(q => out.push({ k: 'cq|' + q.date + '|' + q.question, txt: '💭 Une question t\'attend pour ton carnet (cours du ' + dFr(q.date) + ')', v: 'carnet' }));
    return out;
  }
  function majNotifsEspace() {
    const D = S.espace; if (!D || !D.jsp || apercu) return;
    const m = vusLire(), e = m[D.jsp.id], l = elementsEspace(D), now = new Date().toISOString();
    if (!e) { m[D.jsp.id] = { vus: l.map(x => x.k), notifs: [], t: now }; vusEcrire(m); return; } // première fois sur cet appareil : pas d'avalanche
    const vus = new Set(e.vus), neuf = l.filter(x => !vus.has(x.k));
    if (neuf.length) e.notifs = neuf.map(x => ({ k: x.k, txt: x.txt, v: x.v, t: now, lu: false })).concat(e.notifs || []).slice(0, 40);
    e.vus = l.map(x => x.k); e.t = now; vusEcrire(m);
  }
  function notifsEspace() { const D = ED(); if (!D || !D.jsp) return []; const e = vusLire()[D.jsp.id]; return (e && e.notifs) || []; }
  function marquerNotifsEspace(k) {
    const D = S.espace; if (!D) return; const m = vusLire(), e = m[D.jsp.id]; if (!e) return;
    (e.notifs || []).forEach(x => { if (!k || x.k === k) x.lu = true; }); vusEcrire(m);
  }
  function panneauNotifsEspace() {
    const l = notifsEspace();
    ouvrirPanneau('<h2>🔔 Nouveautés</h2>' + (l.length ? l.map(x => '<button class="carte notif-e' + (x.lu ? ' lu' : '') + '" data-act="enotif" data-k="' + esc(x.k) + '" data-v="' + esc(x.v) + '"><span>' + esc(x.txt) + '</span><span class="petit">' + esc(quand(x.t)) + '</span></button>').join('') +
      (l.some(x => !x.lu) ? '<div class="btns"><button class="btn contour" data-act="enotiflu">✓ Tout marquer comme lu</button></div>' : '') :
      '<div class="vide">Rien de nouveau pour l\'instant. Ici s\'affichent tes nouvelles évaluations, fiches mémo, quiz, cours, réponses de tes encadrants…</div>'));
  }

  /** Lignes du livret travaillées pendant un cours (pour savoir où s'auto-évaluer). */
  function blocLignesCours(D, c, apres) {
    const ref = {}; (D.ref || []).forEach(i => ref[i.id] = i);
    const l = (c.lignes || []).map(id => ref[id]).filter(Boolean); if (!l.length) return '';
    const m = evIdxEspace(D);
    return '<details class="lignes-c"' + (apres ? ' open' : '') + '><summary>📘 ' + (apres ? 'Après ce cours, dis comment tu te sens' : 'Dans ton livret, ce cours travaille') + ' (' + l.length + ')</summary>' +
      l.slice(0, 12).map(it => { const e = m[it.id + '|' + D.jsp.niveau]; return '<div class="lj lj-ap"><div class="lj-lib">' + esc(it.lib) + '<div class="petit">' + esc(it.partie) + '</div></div><div class="lj-res">' + resBadge(e && e.res) + '</div>' +
        (it.niv.indexOf(D.jsp.niveau.slice(3)) >= 0 ? apBoutons(D, it.id) : '') + '</div>'; }).join('') + '</details>';
  }

  /** Questions d'aide du carnet pour le cours choisi. */
  function questionsCarnet(D, choix) {
    const Q = D.carnetQuestions || [], d = choix && choix !== 'autre' ? choix.split('|')[0] : '';
    const l = Q.filter(q => q.portee === 'COURS' && d && q.date === d).concat(Q.filter(q => q.portee === 'TOUS'));
    return l.length ? '<div class="info cq-aide"><b>💭 Pour t\'aider à écrire</b><ul>' + l.map(q => '<li>' + esc(q.question) + (q.portee === 'COURS' ? ' <span class="badge">ce cours</span>' : '') + '</li>').join('') + '</ul></div>' : '';
  }

  /* Quiz de suivi (créés par les encadrants : une seule tentative, note et correction ensuite) */
  let qsJ = null;
  function quizSuiviAFaire(D) { return (D.quizSuivi || []).filter(q => q.ouvert && !q.fait && !q.envoi); }
  function espaceQuizSuivi(D) {
    if (qsJ) return ecranQuizSuivi(D);
    const L = D.quizSuivi || [];
    if (!L.length) return '<div class="vide">Pas de quiz de suivi pour l\'instant. Tes encadrants en proposeront après certains cours.</div>';
    return '<p class="petit">Les quiz de suivi sont préparés par tes encadrants : <b>une seule tentative</b>. Ta note et la correction s\'affichent ensuite ; tes encadrants voient ta note.</p>' +
      L.map(q => '<div class="bloc"><div class="bloc-tete"><b>🎯 ' + esc(q.titre) + '</b>' + (q.fait ? '<span class="statut valide">' + q.fait.score + ' / ' + q.fait.total + '</span>' : q.envoi ? '<span class="statut envoi">⏳ envoyé</span>' : '<span class="statut revoir">à faire</span>') + '</div>' +
        '<div class="petit">' + q.questions.length + ' question(s)' + (q.fait && q.fait.le ? ' · fait le ' + esc(dFr(String(q.fait.le).slice(0, 10))) : '') + '</div>' +
        (q.fait ? (q.questions[0] && q.questions[0].bonne !== undefined ? '<details><summary>Voir la correction</summary>' + q.questions.map((x, i) => { const r = (q.fait.reponses || [])[i], ok = r === x.bonne;
          return '<div class="ligne-j"><div>' + (i + 1) + '. ' + esc(x.q) + '</div><div class="' + (ok ? 'txt-vert' : 'txt-orange') + '">' + (ok ? '✔ ' : '✘ ') + 'Ta réponse : ' + esc(r != null && x.choix[r] != null ? x.choix[r] : '—') + '</div>' +
            (ok ? '' : '<div class="txt-vert">✔ Bonne réponse : ' + esc(x.choix[x.bonne]) + '</div>') + (x.expl ? '<div class="petit">' + texteBr(x.expl) + '</div>' : '') + '</div>'; }).join('') + '</details>' : '<p class="petit">La correction s\'affichera à la prochaine mise à jour.</p>')
          : q.envoi ? '<p class="petit">Tes réponses partent dès qu\'il y a du réseau : ta note s\'affichera ici.</p>'
          : q.ouvert && !lectureSeule() ? '<div class="btns"><button class="btn principal" data-act="qsgo" data-id="' + esc(q.id) + '">Répondre</button></div>' : '') + '</div>').join('');
  }
  function ecranQuizSuivi(D) {
    const q = (D.quizSuivi || []).find(x => x.id === qsJ.id); if (!q) { qsJ = null; return espaceQuizSuivi(D); }
    const fait = qsJ.rep.filter(x => x != null).length;
    return '<div class="quiz-tete"><button class="btn lien" data-act="qsquitter">✕ Plus tard</button><span class="petit">' + esc(q.titre) + ' · ' + fait + ' / ' + q.questions.length + '</span></div>' +
      q.questions.map((x, i) => '<div class="bloc quiz-q"><h3>' + (i + 1) + '. ' + texteBr(x.q) + '</h3>' + x.choix.map((c, k) => '<button class="quiz-r' + (qsJ.rep[i] === k ? ' choisi' : '') + '" data-act="qsrep" data-i="' + i + '" data-k="' + k + '">' + 'ABCD'.charAt(k) + '. ' + esc(c) + '</button>').join('') + '</div>').join('') +
      '<div class="btns"><button class="btn principal" data-act="qsenvoi"' + (fait < q.questions.length ? ' disabled' : '') + '>Envoyer mes réponses</button></div>' +
      '<p class="petit">Une seule tentative : vérifie avant d\'envoyer.</p>';
  }

  /* Quiz de révision */
  let quiz = null, revVue = 'quiz';
  const melanger = l => { const a = l.slice(); for (let i = a.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [a[i], a[k]] = [a[k], a[i]]; } return a; };
  /** Quiz proposés au JSP : son niveau d'abord, puis les niveaux d'avant, puis « pour tous ». */
  function quizDispo(D) {
    const Q = D.quiz || { questions: [], res: {} }, par = {};
    if (Q.themes) Q.themes.forEach(t => { par[t.niv + '|' + t.theme] = { niv: t.niv, theme: t.theme, nb: t.nb }; }); // v1.19 : liste des quiz sans les questions
    (Q.questions || []).forEach(q => { const k = q.niv + '|' + q.theme; (par[k] = par[k] || { niv: q.niv, theme: q.theme, nb: 0 }).nb++; });
    const rang = n => n === D.jsp.niveau ? 0 : n === 'TOUS' ? 9 : 5 - +n.slice(3);
    return Object.keys(par).map(k => Object.assign(par[k], { res: (Q.res || {})[k] })).sort((a, b) => rang(a.niv) - rang(b.niv) || a.theme.localeCompare(b.theme, 'fr', { numeric: true }));
  }
  function quizListe(D) {
    const l = quizDispo(D);
    if (!l.length) return '<div class="vide">Pas encore de quiz. Ils arrivent bientôt !</div>';
    let h = '', niv = '';
    l.forEach(x => {
      if (x.niv !== niv) { niv = x.niv; h += '<div class="mois">' + (niv === 'TOUS' ? 'Pour tous' : niv) + '</div>'; }
      const r = x.res, parfait = r && r.sur && r.meilleur === r.sur;
      h += '<button class="carte quiz-c" data-act="qgo" data-niv="' + esc(x.niv) + '" data-th="' + esc(x.theme) + '"><span class="quiz-ic">' + (parfait ? '💯' : r ? '🧠' : '✨') + '</span><div class="corps"><b>' + esc(x.theme) + '</b><div class="petit">' +
        Math.min(x.nb, 10) + ' question(s) · ' + (r ? 'meilleur score ' + r.meilleur + '/' + r.sur + (r.nb > 1 ? ' (' + r.nb + ' essais)' : '') : 'pas encore fait') + '</div></div></button>';
    });
    return '<p class="petit">Révise à ton rythme : tu peux refaire un quiz autant de fois que tu veux. Ton score n\'est vu que par toi.</p>' + blocsLibre(D) + h;
  }
  function demarrerQuiz(D, niv, theme) {
    const l = ((D.quiz && D.quiz.questions) || []).filter(q => q.niv === niv && q.theme === theme);
    if (!l.length) { toast('Ce quiz n\'existe plus.', true); return; }
    quiz = { niv: niv, theme: theme, i: 0, choix: null, rates: [], fini: false,
      qs: melanger(l).slice(0, 10).map(q => { const rep = q.rep.map((t, k) => ({ t: t, ok: k === q.bon })); return { id: q.id, q: q.q, img: q.img, expl: q.expl, rep: q.rep.some(t => /toutes|aucune|les deux/i.test(t)) ? rep : melanger(rep) }; }) };
  }
  function quizEcran(D) {
    const Z = quiz, n = Z.qs.length;
    if (Z.fini) {
      const bon = n - Z.rates.length, pc = bon / n, rates = Z.qs.filter(q => Z.rates.indexOf(q.id) >= 0);
      return '<div class="bloc quiz-fin"><div class="quiz-score">' + (pc === 1 ? '💯' : pc >= .7 ? '👏' : '💪') + '<b>' + bon + ' / ' + n + '</b></div><h3>' + esc(Z.theme) + '</h3>' +
        '<p>' + (pc === 1 ? 'Sans faute, bravo !' : pc >= .7 ? 'Très bien ! Encore un petit effort pour le sans-faute.' : 'Continue : relis la fiche mémo et recommence, tu vas progresser.') + '</p>' +
        (rates.length ? '<h3>À retenir</h3>' + rates.map(q => '<div class="ligne-j"><div>' + esc(q.q) + '</div><div class="txt-vert"><b>✔ ' + esc(q.rep.find(r => r.ok).t) + '</b></div>' + (q.expl ? '<div class="petit">' + texteBr(q.expl) + '</div>' : '') + '</div>').join('') : '') +
        (Z.mode === 'theme' || !Z.mode ? '<div class="btns-l">' + boutonMemo(memoPour(D, Z.theme)) + '</div>' : '') +
        (lectureSeule() ? '<p class="petit">Aperçu : résultat non enregistré.</p>' : '') +
        '<div class="btns"><button class="btn principal" data-act="' + (Z.mode === 'libre' ? 'qlibre' : Z.mode === 'erreurs' ? 'qerreurs' : 'qgo') + '" data-niv="' + esc(Z.niv) + '" data-th="' + esc(Z.theme) + '">' + (Z.mode === 'libre' ? 'Encore 10 questions' : 'Recommencer') + '</button><button class="btn contour" data-act="qfin">Autres quiz</button></div></div>';
    }
    const q = Z.qs[Z.i], c = Z.choix;
    return '<div class="quiz-tete"><button class="btn lien" data-act="qfin">✕ Arrêter</button><span class="petit">' + esc(Z.theme) + ' · ' + (Z.i + 1) + ' / ' + n + '</span></div>' +
      '<div class="synth-barre"><span class="res-A" style="width:' + (100 * Z.i / n) + '%"></span></div>' +
      '<div class="bloc quiz-q">' + (q.img ? '<img class="quiz-img" src="' + esc(q.img) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '') + '<h3>' + texteBr(q.q) + '</h3>' +
      q.rep.map((r, k) => '<button class="quiz-r' + (c === null ? '' : r.ok ? ' bon' : c === k ? ' faux' : ' grise') + '" data-act="qrep" data-k="' + k + '"' + (c === null ? '' : ' disabled') + '>' + 'ABCD'.charAt(k) + '. ' + esc(r.t) + (c !== null && r.ok ? ' ✔' : c === k && !r.ok ? ' ✘' : '') + '</button>').join('') +
      (c !== null ? '<div class="' + (q.rep[c].ok ? 'info quiz-ok' : 'alerte rouge') + '" style="margin-top:10px"><b>' + (q.rep[c].ok ? 'Bonne réponse !' : 'Pas tout à fait.') + '</b>' + (q.expl ? '<div>' + texteBr(q.expl) + '</div>' : '') + '</div>' +
        '<div class="btns"><button class="btn principal" data-act="qsuite">' + (Z.i + 1 < n ? 'Question suivante' : 'Voir mon résultat') + '</button></div>' : '') + '</div>';
  }
  function finirQuiz() {
    const Z = quiz; Z.fini = true;
    if (lectureSeule() || !S.espace) return;
    const D = S.espace, k = Z.niv + '|' + Z.theme, bon = Z.qs.length - Z.rates.length;
    D.quiz = D.quiz || { questions: [], res: {} }; D.quiz.res = D.quiz.res || {};
    const r = D.quiz.res[k] = D.quiz.res[k] || { meilleur: 0, sur: 0, nb: 0, der: '' };
    r.nb++; r.der = auj(); if (!r.sur || bon / Z.qs.length >= r.meilleur / r.sur) { r.meilleur = bon; r.sur = Z.qs.length; }
    if (Z.mode === 'erreurs' && D.quiz.nbErreurs) D.quiz.nbErreurs = Math.max(0, D.quiz.nbErreurs - bon);
    ajouterOp('espace.quiz', { niv: Z.niv, theme: Z.theme, poses: Z.qs.map(q => q.id), rates: Z.rates.slice() }, 'Quiz « ' + Z.theme + ' »', 'eval');
  }
  function espaceReviser(D) {
    if (quiz) return quizEcran(D);
    const p = (v, lib) => '<button class="puce' + (revVue === v ? ' actif' : '') + '" data-act="revvue" data-v="' + v + '">' + lib + '</button>';
    const nS = quizSuiviAFaire(D).length;
    if (revVue === 'suivi' && !(D.quizSuivi || []).length) revVue = 'quiz';
    return '<h2 class="titre-vue">Réviser</h2><div class="filtres">' + p('quiz', '🧠 Quiz d\'entraînement') + ((D.quizSuivi || []).length ? p('suivi', '🎯 Quiz de suivi' + (nS ? ' <span class="compte">' + nS + '</span>' : '')) : '') + p('fiches', '📄 Fiches mémo') + '</div>' +
      (revVue === 'fiches' ? espaceFiches(D) : revVue === 'suivi' ? espaceQuizSuivi(D) : quizListe(D));
  }

  /* Carnet de bord */
  function espaceCarnet(D) {
    const l = D.carnet || [], z = (t, v) => v ? '<div class="ent-c"><b>' + t + '</b><div>' + texteBr(v) + '</div></div>' : '';
    return '<h2 class="titre-vue">Mon carnet de bord</h2><div class="info">✍️ Après un cours, note ce que tu as retenu et ce qui a été difficile. Ton responsable pédagogique et tes responsables de niveau lisent ce carnet : il les aide à t\'accompagner et à préparer tes entretiens.</div>' +
      (lectureSeule() ? '' : '<div class="btns"><button class="btn principal" data-act="cnouveau">＋ Nouvelle note</button></div>') +
      (l.length ? l.map(e => '<div class="bloc"><div class="bloc-tete"><b>' + esc(dLong(e.date)) + '</b>' + (e.cle ? '<span class="statut envoi">⏳ envoi en attente</span>' : e.lue ? '<span class="statut valide">✓ Lue par tes encadrants</span>' : '') + '</div>' + (e.cours ? '<div class="petit">' + esc(e.cours) + '</div>' : '') +
        z('💡 Ce que j\'ai retenu', e.retenu) + z('🧗 Ce qui a été difficile', e.difficile) +
        (lectureSeule() || e.cle ? '' : '<div class="btns-l"><button class="btn lien" data-act="cmodif" data-id="' + esc(e.id) + '">Modifier</button><button class="btn lien" data-act="csuppr" data-id="' + esc(e.id) + '">Supprimer</button></div>') + '</div>').join('') :
        '<div class="vide">Ton carnet est vide. Écris ta première note après ton prochain cours !</div>');
  }
  function panneauCarnet(id) {
    const D = S.espace, e = id ? (D.carnet || []).find(x => x.id === id) : null, P = D.passes || [];
    const opts = P.map(c => ({ v: c.date + '|' + c.theme, t: dFr(c.date).slice(0, 5) + ' · ' + c.theme }));
    const choisi = e ? (P.some(c => c.date === e.date && c.theme === e.cours) ? e.date + '|' + e.cours : 'autre') : (opts[0] ? opts[0].v : 'autre');
    const cache = choisi === 'autre' ? '' : ' style="display:none"';
    ouvrirPanneau('<h2>' + (e ? 'Modifier ma note' : 'Nouvelle note') + '</h2><form id="fCar" class="champs" onsubmit="return false">' +
      '<div class="champ large"><label>Cours</label><select name="choix" data-act-change="ccours">' + options(opts, choisi) + '<option value="autre"' + (choisi === 'autre' ? ' selected' : '') + '>Autre cours…</option></select></div>' +
      '<div class="champ c-autre"' + cache + '><label>Date</label><input type="date" name="date" value="' + esc(e ? e.date : auj()) + '"></div>' +
      '<div class="champ c-autre"' + cache + '><label>Thème</label><input name="cours" maxlength="200" value="' + esc(e && choisi === 'autre' ? e.cours : '') + '" placeholder="De quoi parlait le cours ?"></div>' +
      '<div class="champ large" id="carQ">' + questionsCarnet(D, choisi) + '</div>' +
      '<div class="champ large"><label>💡 Ce que j\'ai retenu</label><textarea name="retenu" maxlength="1500" placeholder="En quelques phrases, avec tes mots">' + esc(e ? e.retenu : '') + '</textarea></div>' +
      '<div class="champ large"><label>🧗 Ce qui a été difficile (facultatif)</label><textarea name="difficile" maxlength="1500" placeholder="Ce que tu n\'as pas bien compris, ce que tu veux revoir">' + esc(e ? e.difficile : '') + '</textarea></div>' +
      '<p class="petit champ large">Lu par ton responsable pédagogique et tes responsables de niveau.</p>' +
      '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="cok" data-id="' + esc(id || '') + '">Enregistrer</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>');
  }

  /* Ma tenue (habillement) */
  const STATUT_HAB = s => /termin|remis$|r[ée]alis/i.test(s) ? 'valide' : /refus|annul/i.test(s) ? 'brouillon' : /attente d'envoi/i.test(s) ? 'envoi' : /remettre/i.test(s) ? 'attente' : 'revoir';
  function blocTenue(D) {
    const H = D.habillement; if (!H) return '';
    if (H.erreur) return '<div class="bloc"><h3>🧥 Ma tenue</h3><p class="petit">' + esc(H.erreur) + '</p></div>';
    if (!H.relie) return '<div class="bloc"><h3>🧥 Ma tenue</h3><p class="petit">Ta fiche d\'habillement n\'est pas encore reliée à l\'appli : parles-en au responsable habillement.</p></div>';
    return '<div class="bloc"><h3>🧥 Ma tenue</h3>' + (H.articles.length ? H.articles.map(a => '<div class="ligne-j"><b>' + esc(a.cat) + '</b><div class="petit">' + esc(a.detail) + (a.depuis ? ' · reçu le ' + dFr(a.depuis) : '') + '</div></div>').join('') : '<p class="petit">Aucun article enregistré à ton nom.</p>') +
      (H.demandes.length ? '<h3 style="margin-top:12px">Mes demandes d\'échange</h3>' + H.demandes.map(d => '<div class="ligne-j"><div><b>' + esc(d.cat) + '</b>' + (d.actuelle || d.souhaitee ? ' · ' + esc(d.actuelle || '?') + ' → ' + esc(d.souhaitee || '?') : '') + ' <span class="statut ' + STATUT_HAB(d.statut) + '">' + esc(d.statut) + '</span></div>' +
        '<div class="petit">' + (d.n ? esc(d.n) + ' · ' : '') + 'demandé le ' + dFr(d.date) + (d.motif ? ' · ' + esc(d.motif) : '') + '</div>' + suiviDemande(d) + (d.reponse ? '<div class="obj hab-rep">💬 ' + texteBr(d.reponse) + '</div>' : '') + '</div>').join('') : '') +
      (lectureSeule() ? '' : '<div class="btns"><button class="btn contour" data-act="techange">🔁 Demander un échange</button></div>') + '</div>';
  }
  /** v1.25 : où en est ma demande d'échange (envoyée, prise en charge, prête, réglée). */
  function suiviDemande(d) {
    const st = String(d.statut || ''), k = !d.n && d.cle ? 0 : /refus|annul/i.test(st) ? -1 : /termin|clos|remis|régl|fait/i.test(st) ? 4 : /prêt|pret|dispo/i.test(st) ? 3 : /cours|trait|command|attente/i.test(st) ? 2 : 1;
    if (k < 0) return '<div class="suivi-d"><span class="statut revoir">' + esc(st || 'Refusée') + '</span></div>';
    const E = ['Envoyée', 'Prise en charge', 'Prête', 'Réglée'];
    return '<ol class="suivi-d" aria-label="Suivi de la demande">' + E.map((e, i) => '<li class="' + (i < k ? 'fait' : '') + (i === k - 1 ? ' cur' : '') + '">' + e + '</li>').join('') + '</ol>' +
      (k >= 2 && k < 4 ? '<div class="petit">Prise en charge par le responsable habillement.</div>' : k === 0 ? '<div class="petit">⏳ Part dès que le réseau le permet.</div>' : '');
  }
  function panneauEchange() {
    const H = S.espace.habillement, mes = H.articles.map(a => a.cat), cats = mes.concat(H.categories.filter(c => mes.indexOf(c) < 0));
    const taille = tailleHab;
    ouvrirPanneau('<h2>Demander un échange</h2><form id="fEch" class="champs" onsubmit="return false">' +
      '<div class="champ large"><label>Article concerné</label><select name="cat" data-act-change="tcat">' + options(cats, cats[0]) + '</select></div>' +
      '<div class="champ"><label>Taille / modèle actuel</label><input name="actuelle" maxlength="60" value="' + esc(taille(cats[0])) + '"></div>' +
      '<div class="champ"><label>Taille souhaitée</label><select name="souhaitee">' + options(H.tailles, '', '—') + '</select></div>' +
      '<div class="champ large"><label>Motif</label><select name="motif">' + options(H.motifs, H.motifs[0]) + '</select></div>' +
      '<div class="champ large"><label>Précisions (facultatif)</label><textarea name="precisions" maxlength="500" placeholder="Ce qui ne va pas"></textarea></div>' +
      '<p class="petit champ large">La demande part au responsable habillement. Sa réponse s\'affichera ici.</p>' +
      '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="tok">Envoyer la demande</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>');
  }
  function tailleHab(c) { const a = S.espace.habillement.articles.find(x => x.cat === c); return a ? (String(a.detail).split(' · ')[1] || '').trim() : ''; }

  function espaceMoi(D) {
    const att = S.outbox.length && !lectureSeule() ? '<div class="alerte">⏳ ' + S.outbox.length + ' envoi(s) en attente : ils partiront dès qu\'il y aura du réseau.</div>' : '';
    return att + blocTenue(D) + (lectureSeule() ? '' : blocApparence(true) + blocTaille()) + '<div class="bloc"><h3>' + esc(D.jsp.prenom) + ' · ' + esc(D.jsp.niveau) + '</h3><p class="petit">Tes résultats viennent du livret tenu par tes encadrants. Une question, une erreur ? Parles-en à ton responsable de niveau.</p>' +
      '<p class="petit">Ce code est personnel : ne le donne qu\'à ta famille.</p>' + (lectureSeule() ? '' : '<div class="btns"><button class="btn contour" data-act="ecode">🔑 Changer mon code</button></div><div class="btns"><button class="btn contour" data-act="nouveautes">✨ Nouveautés</button><button class="btn contour" data-act="aide" data-k="jsp">❓ Aide de l\'Espace JSP</button><button class="btn contour" data-act="deconnexion">Se déconnecter</button></div>') + '</div>' +
      '<p class="petit" style="text-align:center">Gestion section JSP · version ' + APP_V + '</p>';
  }
  function contenuEspace(D) {
    if (espaceVue === 'fiches') { espaceVue = 'reviser'; revVue = 'fiches'; }
    if (espaceVue === 'ag') return agjVue();
    return espaceVue === 'livret' ? espaceLivret(D) : espaceVue === 'cours' ? espaceCours(D) : espaceVue === 'reviser' ? espaceReviser(D) : espaceVue === 'carnet' ? espaceCarnet(D) : espaceVue === 'moi' ? espaceMoi(D) : espaceAccueil(D);
  }
  function rendreEspace() {
    const D = ED(), y = window.scrollY;
    const ong = (v, ic, lib) => '<button class="' + (espaceVue === v ? 'actif' : '') + '" data-act="evue" data-v="' + v + '"><span class="ico">' + ic + '</span>' + lib + '</button>';
    const nN = apercu ? 0 : notifsEspace().filter(x => !x.lu).length;
    const cloche = apercu ? '' : '<button class="cloche' + (nN ? ' actif' : '') + '" data-act="enotifs" aria-label="Nouveautés" title="Nouveautés">🔔' + (nN ? '<span class="compte">' + nN + '</span>' : '') + '</button>';
    const bandeau = apercu ? '<div class="bandeau-apercu"><span>👁 Espace de <b>' + esc(D.jsp.prenom + ' ' + (D.jsp.nom || '')) + '</b> · ' + esc(D.jsp.niveau) + ' · lecture seule (les quiz s\'essaient sans rien enregistrer)</span><button class="btn" data-act="apercujfin">Quitter</button></div>' : '';
    const moiB = '<button class="moi-pastille' + (espaceVue === 'moi' ? ' actif' : '') + '" data-act="evue" data-v="moi" aria-label="Moi : mon code, mes réglages" title="Moi">' + esc((D.jsp.prenom || '?').charAt(0).toUpperCase()) + '</button>';
    app.innerHTML = '<div class="haut" id="haut">' + entete('Espace JSP', D.jsp.prenom + ' · ' + D.jsp.niveau, cloche + moiB) + bandeau + '<button class="etat" id="etat" data-act="actualiser"></button></div>' +
      '<main class="esp">' + contenuEspace(D) + '</main><nav class="nav">' + ong('accueil', ICO.accueil, 'Accueil') + ong('cours', ICO.planning, 'Cours') + ong('reviser', ICO.ampoule, 'Réviser') + ong('livret', ICO.livre, 'Livret') + ong('carnet', ICO.crayon, 'Carnet') + '</nav>';
    window.scrollTo(0, y); majEtat(); majHaut(); verifNouv();
  }
  function ics(c) {
    const p = c.d.replace(/-/g, ''), [h, mi] = c.h.split(':').map(Number), fin = new Date(2000, 0, 1, h, mi + Math.round(Number(c.du || 2) * 60));
    const t = x => String(x).replace(/[\\,;]/g, m => '\\' + m).replace(/\n/g, ' ');
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Section JSP Truchtersheim//Appli//FR', 'BEGIN:VEVENT', 'UID:' + uuid() + '@jsp-truch', 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z',
      'DTSTART:' + p + 'T' + pad(h) + pad(mi) + '00', 'DTEND:' + p + 'T' + pad(fin.getHours()) + pad(fin.getMinutes()) + '00', 'SUMMARY:' + t('JSP – ' + c.t), 'LOCATION:' + t(c.l), 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  }

  /* ----- Côté encadrement : code de l'Espace JSP, aperçu, fiches mémo ----- */
  function blocEspaceJsp(j) {
    if (!(S.dataE.droitsLivret && S.dataE.droitsLivret.report) || j.statut !== 'Actif') return '';
    const c = (S.dataE.codesJsp || {})[j.id];
    return '<div class="bloc"><div class="bloc-tete"><h3>Espace JSP</h3><button class="btn lien" data-act="apercu" data-jid="' + esc(j.id) + '">👁 Voir comme ' + esc(j.prenom) + '</button></div>' +
      (c ? '<div class="code-bloc"><div class="petit">Code de ' + esc(j.prenom) + ' (et de sa famille) · ' + (c.actif ? 'actif' : '<b>désactivé</b>') + ' · ' + (c.connexion ? 'dernière visite le ' + esc(c.connexion) : 'jamais connecté') + '</div>' +
        '<div class="code">' + esc(c.code) + '</div><div class="btns"><button class="btn contour" data-act="jspcodepartager" data-jid="' + esc(j.id) + '">Envoyer</button>' +
        '<button class="btn contour" data-act="jspcode" data-op="nouveau" data-jid="' + esc(j.id) + '">Nouveau code</button><button class="btn contour" data-act="jspcode" data-op="' + (c.actif ? 'desactiver' : 'activer') + '" data-jid="' + esc(j.id) + '">' + (c.actif ? 'Désactiver' : 'Réactiver') + '</button></div></div>' :
        '<p class="petit">Le JSP et sa famille voient : son livret (sans observations), ses objectifs, points forts et axes de progrès d\'entretien (jamais les notes), ses APC, ses cours à rattraper, ses tests ICP, ses prochains cours, les fiches mémo, les quiz et sa tenue. Il peut indiquer son ressenti sur le livret, tenir son carnet de bord et demander un échange de tenue.</p>' +
        '<div class="btns"><button class="btn principal" data-act="jspcode" data-op="creer" data-jid="' + esc(j.id) + '">Créer un code</button></div>') + '</div>';
  }
  let memoListe = null;
  async function chargerMemos() {
    if (!navigator.onLine) { toast('Il faut du réseau.', true); return; }
    memoListe = 'charge'; rendre();
    try { const r = await appel('memo.liste', null, 'eval', 60000); memoListe = r.ok ? r : { erreur: r.erreur }; } catch (e) { memoListe = { erreur: e.message }; }
    rendre();
  }
  const courtMemo = n => String(n).replace(/^JSP\s*\d?\s*-\s*Fiche m[ée]mo\s*-\s*/i, '').trim();
  /** Thèmes proposés pour une fiche : mots en commun avec les thèmes du planning (et le cycle s'il est dans le nom). */
  function suggestionsMemo(f, themes) {
    const c = (String(f.nom).match(/^JSP\s*(\d)/i) || [])[1], mf = motsCles(courtMemo(f.nom));
    return themes.filter(t => !c || t.cycle === 'JSP' + c).filter(t => {
      const mt = motsCles(t.theme); let inter = 0; mt.forEach(w => { if (mf.has(w)) inter++; });
      const mini = Math.min(mt.size, mf.size); return mini && inter >= 1 && inter / mini >= 0.5;
    }).map(t => t.cycle + '|' + t.theme);
  }
  function vueMemos() {
    if (!memoListe) { chargerMemos(); return '<p class="petit">Chargement…</p>'; }
    if (memoListe === 'charge') return '<p class="petit">Lecture du dossier Drive…</p>';
    if (memoListe.erreur) return '<div class="alerte rouge">' + esc(memoListe.erreur) + '</div>';
    const r = memoListe, A = r.assoc || {}, fi = r.fichiers.slice().sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true }));
    const aFaire = fi.filter(f => !A[f.id]), faits = fi.filter(f => A[f.id]);
    const desc = a => a.mode === 'tous' ? '<span class="statut valide">pour tous les JSP</span>' : a.mode === 'masquer' ? '<span class="statut brouillon">cachée aux JSP</span>' : a.themes.map(t => '<span class="badge">' + esc(t.slice(0, 4)) + '</span> ' + esc(t.slice(5))).join(' · ');
    const ligne = (f, a) => '<div class="prog-l"><div><div>📄 ' + esc(courtMemo(f.nom)) + (f.taille ? ' <span class="petit">(' + Math.round(f.taille / 1e5) / 10 + ' Mo)</span>' : '') + '</div><div class="petit">' +
      (a ? desc(a) : (suggestionsMemo(f, r.themes).length ? '💡 ' + esc(suggestionsMemo(f, r.themes).map(x => x.replace('|', ' · ')).join(' ; ')) : 'aucune suggestion')) + '</div></div>' +
      '<button class="btn ' + (a ? 'lien' : 'contour') + '" data-act="memoassoc" data-id="' + esc(f.id) + '">' + (a ? 'Modifier' : 'Associer') + '</button></div>';
    const couverts = new Set(); faits.forEach(f => { const a = A[f.id]; if (a.mode === 'themes') a.themes.forEach(t => couverts.add(t)); });
    return '<div class="info">Fiches lues dans le dossier Drive <b>« ' + esc(r.nomDossier) + ' »</b>' + (r.dossier ? '' : ' : <b>⚠️ dossier introuvable</b>') +
      '. Associe chaque fiche à ses thèmes du planning (ou « pour tous ») : les JSP la voient alors dans leur Espace, avec leurs cours et leurs rattrapages. Une fiche associée passe en « lecteur avec le lien ».</div>' +
      '<div class="kpis" style="margin:10px 0"><div><b>' + fi.length + '</b><span>fiches</span></div><div><b>' + aFaire.length + '</b><span>à associer</span></div><div><b>' + faits.length + '</b><span>associées</span></div><div><b>' + couverts.size + '</b><span>thèmes couverts</span></div></div>' +
      '<p class="petit"><button class="btn lien" data-act="memorecharger">Relire le dossier</button> (après avoir ajouté des fiches)</p>' +
      (aFaire.length ? '<div class="bloc"><h3>À associer (' + aFaire.length + ')</h3>' + aFaire.map(f => ligne(f, null)).join('') + '</div>' : '') +
      (faits.length ? '<div class="bloc"><h3>Associées (' + faits.length + ')</h3>' + faits.map(f => ligne(f, A[f.id])).join('') + '</div>' : '') +
      '<details class="bloc"><summary><b>Thèmes du planning sans fiche</b></summary>' + ['JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => { const l = r.themes.filter(t => t.cycle === n && !couverts.has(n + '|' + t.theme)); return l.length ? '<div class="petit" style="margin-top:8px"><b>' + n + '</b> : ' + l.map(t => esc(t.theme)).join(' · ') + '</div>' : ''; }).join('') + '</details>';
  }
  function panneauMemo(id) {
    const r = memoListe, f = r.fichiers.find(x => x.id === id); if (!f) return;
    const a = (r.assoc || {})[id], mode = a ? a.mode : 'themes', coches = new Set(a ? a.themes : suggestionsMemo(f, r.themes));
    const parCycle = ['JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => { const l = [...new Set(r.themes.filter(t => t.cycle === n).map(t => t.theme))]; return l.length ? '<div class="mois" style="position:static">' + n + '</div>' +
      l.map(t => '<label><input type="checkbox" name="mt" value="' + esc(n + '|' + t) + '"' + (coches.has(n + '|' + t) ? ' checked' : '') + '> ' + esc(t) + '</label>').join('') : ''; }).join('');
    ouvrirPanneau('<h2>Associer la fiche</h2><div class="info">📄 <b>' + esc(f.nom) + '</b></div>' +
      '<div class="seg" style="margin:10px 0">' + [['themes', 'Thèmes du planning'], ['tous', 'Pour tous les JSP'], ['masquer', 'Ne pas montrer']].map(([v, t]) => '<label class="seg-b' + (mode === v ? ' on présent' : '') + '"><input type="radio" name="mmode" value="' + v + '"' + (mode === v ? ' checked' : '') + ' style="display:none"> ' + t + '</label>').join('') + '</div>' +
      '<input class="lv-q" id="memoFiltre" placeholder="Filtrer les thèmes…" style="width:100%">' + (!a && coches.size ? '<p class="petit">💡 Thèmes pré-cochés d\'après le nom de la fiche : vérifie.</p>' : '') +
      '<div class="liens-l" id="memoThemes">' + parCycle + '</div>' +
      '<div class="btns"><button class="btn principal" data-act="memoassocok" data-id="' + esc(id) + '">Enregistrer</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
    const filtre = document.getElementById('memoFiltre');
    filtre.addEventListener('input', () => { const q = filtre.value.toLowerCase(); document.querySelectorAll('#memoThemes label').forEach(l => l.style.display = !q || l.textContent.toLowerCase().indexOf(q) >= 0 ? '' : 'none'); });
    document.querySelectorAll('input[name=mmode]').forEach(x => x.addEventListener('change', () => { document.querySelectorAll('input[name=mmode]').forEach(y => y.parentNode.classList.toggle('on', y.checked)); document.querySelectorAll('input[name=mmode]').forEach(y => y.parentNode.classList.toggle('présent', y.checked)); document.getElementById('memoThemes').style.opacity = x.value === 'themes' ? 1 : .4; }));
  }

  /* ---------- Panneaux (détail, formulaire, commentaire) ---------- */

  /* =====================================================================
   * v1.17 — APPARENCE (thème sombre / clair / comme le téléphone)
   * Réglé pour l'appareil (et non pour la personne) : sur la tablette de la section, il vaut pour tous.
   * ===================================================================== */
  const CLE_THEME = 'appliJSP.theme';
  function themeChoisi() { try { return localStorage.getItem(CLE_THEME) || 'sombre'; } catch (e) { return 'sombre'; } }
  function appliquerTheme() {
    const c = themeChoisi(), t = c === 'auto' ? (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'clair' : 'sombre') : c;
    document.documentElement.setAttribute('data-theme', t);
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.setAttribute('content', t === 'sombre' ? '#991B1B' : '#B91C1C');
  }
  appliquerTheme();
  try { matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (themeChoisi() === 'auto') appliquerTheme(); }); } catch (e) { }
  function blocApparence(jsp) {
    const c = themeChoisi(), b = (v, cls, lib) => '<button class="' + (c === v ? 'on' : '') + '" data-act="theme" data-v="' + v + '"><span class="ap-ech ' + cls + '"></span>' + lib + '</button>';
    const bo = bandeauOn();
    return '<div class="bloc"><h3>🎨 Apparence</h3><div class="app-choix">' + b('sombre', 's', 'Sombre') + b('clair', 'c', 'Clair') + b('auto', 'a', 'Comme mon téléphone') + '</div>' +
      '<label class="al-cat"><span class="ligne-t"><b>Bandeau illustré</b><small>Les JSP et le camion, selon la saison, l\'heure et les jours de fête</small></span><input type="checkbox" class="sw" data-act-change="bandeau"' + (bo ? ' checked' : '') + '></label>' +
      '<p class="petit">Réglé pour cet appareil : le choix reste sur le téléphone ou la tablette, même après une déconnexion.' + (jsp ? '' : ' Sur la tablette de la section, il s\'applique à tous ceux qui s\'y connectent.') + '</p></div>';
  }

  /* =====================================================================
   * v1.25 — ICÔNES, TAILLE DU TEXTE, VISITE GUIDÉE
   * ===================================================================== */
  const SV = p => '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const ICO = {
    euro: SV('<circle cx="12" cy="12" r="9"/><path d="M15 8.5a4 4 0 1 0 0 7M7 11h6M7 13.5h6"/>'), doc: SV('<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/>'), horloge: SV('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'), main: SV('<path d="M7 11V5.5a1.5 1.5 0 0 1 3 0V11M10 10V4a1.5 1.5 0 0 1 3 0v6M13 10.5V5.5a1.5 1.5 0 0 1 3 0V13M16 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L4.3 14a1.5 1.5 0 0 1 2.5-1.7L8 14"/>'), asso: SV('<path d="M3 10l9-6 9 6M5 10v9M19 10v9M9 10v9M15 10v9M3 21h18"/>'),
    accueil: SV('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>'), planning: SV('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
    soiree: SV('<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9zM9 12h6M9 16h4"/>'), jsp: SV('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><circle cx="17.5" cy="9" r="2.5"/><path d="M17 14.5c2.3.2 3.9 1.8 4.5 4.5"/>'),
    plus: SV('<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>'),
    dispo: SV('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8.5 15l2.5 2.5 4.5-4.5"/>'), cle: SV('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>'),
    reunion: SV('<path d="M4 5h16v11H8l-4 4z"/><path d="M8 9h8M8 12h5"/>'), activite: SV('<path d="M3 12h4l3-8 4 16 3-8h4"/>'), apparence: SV('<circle cx="12" cy="12" r="9"/><path d="M12 3v18M12 7h7M12 12h9M12 17h7"/>'),
    cloche: SV('<path d="M6 16V11a6 6 0 0112 0v5l2 2H4z"/><path d="M10 20a2 2 0 004 0"/>'), etoile: SV('<path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.3L12 17.5 6.5 20.4l1-6.3L3 9.7l6.2-.9z"/>'),
    users: SV('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.5a3.5 3.5 0 010 7M19 14.5c1.4.8 2.2 2.4 2.5 4.5"/>'), deleg: SV('<path d="M7 7h11l-3-3M17 17H6l3 3"/>'),
    sante: SV('<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>'), envoi: SV('<path d="M4 12l16-8-6 17-3-7z"/><path d="M11 14l9-10"/>'), aide: SV('<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 015 .5c0 1.7-2.5 2-2.5 4M12 17h.01"/>'),
    etincelle: SV('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>'), visite: SV('<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>'),
    puzzle: SV('<path d="M5 8h3a2 2 0 114 0h3v3a2 2 0 110 4v3H5v-3a2 2 0 100-4z"/>'), crayon: SV('<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>'), cible: SV('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".5"/>'),
    onde: SV('<path d="M7 11V6a1.5 1.5 0 013 0v5M10 10V4.5a1.5 1.5 0 013 0V10M13 10V5.5a1.5 1.5 0 013 0V12M16 9a1.5 1.5 0 013 0v4a7 7 0 01-7 7h-1a6 6 0 01-5-3l-2.5-4a1.5 1.5 0 012.5-1.6L7 13"/>'),
    ampoule: SV('<path d="M9 18h6M10 21h4M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0012 3z"/>'), livre: SV('<path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2z"/><path d="M4 19a2 2 0 012-2h13"/>'),
    carte: SV('<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>'), stats: SV('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'), tenue: SV('<path d="M8 3l4 3 4-3 5 4-3 3v11H6V10L3 7z"/>'),
    trophee: SV('<path d="M8 4h8v5a4 4 0 01-8 0zM8 6H4a3 3 0 004 4M16 6h4a3 3 0 01-4 4M12 13v4M8 21h8"/>'), grille: SV('<rect x="4" y="4" width="16" height="16" rx="3"/>')
  };
  const CLE_TAILLE = 'appliJSP.taille';
  function tailleChoisie() { try { return localStorage.getItem(CLE_TAILLE) || 'n'; } catch (e) { return 'n'; } }
  function appliquerTaille() { document.documentElement.setAttribute('data-taille', tailleChoisie()); }
  appliquerTaille();
  function blocTaille() {
    const t = tailleChoisie(), b = (v, lib, px) => '<button class="' + (t === v ? 'on' : '') + '" data-act="taille" data-v="' + v + '" aria-pressed="' + (t === v) + '"><span style="font-size:' + px + 'px;font-weight:800">Aa</span>' + lib + '</button>';
    return '<div class="bloc"><h3>Taille du texte</h3><div class="app-choix">' + b('n', 'Normal', 16) + b('g', 'Grand', 19) + b('tg', 'Très grand', 22) + '</div><p class="petit">Agrandit tout l\'écran de l\'appli sur cet appareil : texte, boutons et icônes.</p></div>';
  }
  /** Message bien visible à l'Accueil : je suis leader d'un cours sans avoir dit que j'étais disponible. */
  function bandeauLeaderDispo() {
    const l = leaderSansDispo(); if (!l.length || apercuU) return '';
    const c = l[0];
    return '<div class="bandeau-leader"><div class="bl-ic">' + ICO.etoile + '</div><div class="bl-t"><b>Tu es leader le ' + esc(dateLongue(c.date)) + '</b><span>' + esc(c.tranche + ' · ' + c.theme) + (l.length > 1 ? ' (et ' + (l.length - 1) + ' autre(s) cours)' : '') + '. Indique que tu es disponible ce soir-là.</span></div>' +
      '<div class="bl-b"><button class="btn principal" data-act="dispo" data-d="' + c.date + '" data-v="1">Je suis disponible</button><button class="btn lien" data-act="dispo" data-d="' + c.date + '" data-v="0">Je ne peux pas</button></div></div>';
  }
  /** Visite guidée : 5 étapes, une fois après la mise à jour, puis depuis Plus ▸ Aide. */
  const CLE_VISITE = 'appliJSP.visite125';
  const VISITE = [['accueil', 'Accueil', 'Ce qui t\'attend : les choses à traiter en premier (cours à valider, disponibilités, avis demandés…), puis les notifications.'],
    ['planning', 'Planning', 'Les cours, soir par soir. Dis si tu es disponible d\'un geste, et viens en appui sur n\'importe quel cours, même s\'il a déjà un leader.'],
    ['soiree', 'Soirée', 'Le soir du cours, 4 étapes : présences, livret, fiche, envoi. Tu passes librement de l\'une à l\'autre, tout s\'enregistre seul.'],
    ['jsp', 'JSP', 'La liste des JSP et leur fiche ; les outils sont rangés en 3 groupes (suivre, réviser, gérer).'],
    ['plus', 'Plus', 'Ton compte, tes disponibilités, l\'apparence et la taille du texte, les envois, l\'aide et la gestion.']];
  let visiteI = -1;
  function visite(i) {
    const l = VISITE.filter(v => document.querySelector('.nav [data-v="' + v[0] + '"]'));
    document.querySelectorAll('.visite-cible').forEach(e => e.classList.remove('visite-cible'));
    const vo = document.getElementById('visite'); if (vo) vo.remove();
    if (i < 0 || i >= l.length) { visiteI = -1; try { localStorage.setItem(CLE_VISITE, '1'); } catch (e) { } return; }
    visiteI = i; const v = l[i], cible = document.querySelector('.nav [data-v="' + v[0] + '"]'); if (cible) cible.classList.add('visite-cible');
    const d = document.createElement('div'); d.id = 'visite'; d.className = 'visite'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Visite guidée');
    d.innerHTML = '<div class="visite-b"><div class="petit">Étape ' + (i + 1) + ' sur ' + l.length + '</div><h3>' + v[1] + '</h3><p>' + v[2] + '</p><div class="btns"><button class="btn contour" data-vis="fin">Passer</button><button class="btn principal" data-vis="suite">' + (i + 1 < l.length ? 'Suivant' : 'C\'est parti') + '</button></div></div>';
    d.addEventListener('click', e => { const b = e.target.closest('[data-vis]'); if (!b) return; visite(b.getAttribute('data-vis') === 'fin' ? -1 : visiteI + 1); });
    document.body.appendChild(d);
  }
  function visiteAuto() { let vu = '1'; try { vu = localStorage.getItem(CLE_VISITE); } catch (e) { } if (!vu && S.data && !apercuU && !document.querySelector('.panneau') && document.querySelector('.nav')) setTimeout(() => { if (!document.querySelector('.panneau') && !document.getElementById('visite')) visite(0); }, 700); }
  function agirV125(act, el) {
    switch (act) {
      case 'plusvue': S.plusVue = el.getAttribute('data-v') || ''; vue = S.vue = 'plus'; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'taille': try { localStorage.setItem(CLE_TAILLE, el.getAttribute('data-v')); } catch (e) { } appliquerTaille(); if (S.mode === 'jsp' || apercu) rendreEspace(); else rendre(); return true;
      case 'visite': visite(0); return true;
      case 'avisliste': panneauAvisListe(); return true;
      case 'avisdemander': panneauAvisDemander(el.getAttribute('data-jid')); return true;
      case 'avisdemok': {
        const ids = [...document.querySelectorAll('input[name=avisEnc]:checked')].map(x => x.value), pour = (document.getElementById('avisPour') || {}).value, msg = ((document.getElementById('avisMsg') || {}).value || '').trim(), jid = el.getAttribute('data-jid');
        if (!ids.length) { toast('Coche au moins un encadrant.', true); return true; } if (!pour) { toast('Indique la date.', true); return true; }
        const j = S.dataE.jsp.find(x => x.id === jid), P = S.data.personnes || [];
        AVL().demandes.unshift({ id: 'tmp-' + uuid().slice(0, 8), jid: jid, jsp: nomJsp(j), par: moi().nom, le: auj(), pour: pour, msg: msg, close: '', avis: ids.map(id => ({ id: '', eid: id, enc: (P.find(p => p.id === id) || {}).nom || id, repondu: '', repris: false })) });
        fermerPanneau(); ajouterOp('avis.demander', { jid: jid, encadrants: ids, pour: pour, message: msg }, 'Demande d\'avis : ' + nomJsp(j), 'eval'); return true;
      }
      case 'avisdonner': {
        const id = el.getAttribute('data-id'), v = k => ((document.getElementById(k + id) || {}).value || '').trim(), x = AVL().aFaire.find(a => a.id === id);
        if (!v('avF') && !v('avT') && !v('avA')) { toast('Écris au moins une ligne.', true); return true; }
        const av = { id: id, forts: v('avF'), travailler: v('avT'), aborder: v('avA') };
        if (x) Object.assign(x, av, { id: id, repondu: auj() });
        fermerPanneau(); ajouterOp('avis.donner', av, 'Mon avis sur ' + (x ? x.jsp : 'un JSP'), 'eval'); return true;
      }
      case 'avisrepris': { const id = el.getAttribute('data-id'); if (!id) { toast('Demande en cours d\'envoi : réessaie dans un instant.', true); return true; } el.classList.toggle('on'); const on = el.classList.contains('on');
        AVL().demandes.forEach(x => x.avis.forEach(a => { if (a.id === id) a.repris = on; })); ajouterOp('avis.repris', { id: id, repris: on }, 'Avis ' + (on ? 'repris' : 'retiré') + ' pour l\'entretien', 'eval'); return true; }
      case 'avisclore': { const id = el.getAttribute('data-id'); if (/^tmp-/.test(id)) { toast('Demande en cours d\'envoi : réessaie dans un instant.', true); return true; } if (!confirm('Clore cette demande d\'avis ? Les encadrants n\'auront plus de rappel.')) return true;
        AVL().demandes.forEach(x => { if (x.id === id) x.close = auj(); }); ajouterOp('avis.clore', { dem: id }, 'Demande d\'avis close', 'eval'); return true; }
    }
    return false;
  }

  /* =====================================================================
   * v1.17 — NOUVEAUTÉS DE LA VERSION (s'ouvre une fois par personne et par version, même sur la tablette partagée)
   * ===================================================================== */
  const NOUV_V = '1.27', CLE_NOUV = 'appliJSP.nouveautes';
  let nouvMontre = false;
  function nouvQui() { return S.mode === 'jsp' ? (S.espace && S.espace.jsp ? 'j' + (S.espace.jsp.id || S.espace.jsp.prenom) : '') : S.mode === 'asso' ? (S.dataA && S.dataA.moi ? 'a' + S.dataA.moi.nom : '') : (S.data && S.data.user ? 'u' + S.data.user.id : ''); }
  function nouvLu() { try { return JSON.parse(localStorage.getItem(CLE_NOUV) || '{}'); } catch (e) { return {}; } }
  function verifNouv() {
    if (nouvMontre || apercuU || apercu || !S.code || couche.innerHTML) return;
    const q = nouvQui(); if (!q) return;
    const l = nouvLu(); if (l[q] === NOUV_V || l['*'] === NOUV_V) { nouvMontre = true; if (S.mode !== 'jsp' && !alerteAuto()) visiteAuto(); return; }
    const avant = l[q] || l['*'] || ''; nouvMontre = true; l[q] = NOUV_V; try { localStorage.setItem(CLE_NOUV, JSON.stringify(l)); } catch (e) { }
    setTimeout(() => { if (!couche.innerHTML) voirNouveautes(true, avant); }, 400);
  }
  function voirNouveautes(puisVisite, avant) {
    const jsp = S.mode === 'jsp', seul = S.mode === 'asso', peda = !jsp && !seul && aRole('PEDA'), bureau = !!(S.dataA && S.dataA.moi && S.dataA.moi.fonction);
    const it = (ic, t, d) => '<div class="nv-i"><span class="nv-ic">' + ic + '</span><div><b>' + t + '</b><div class="petit">' + d + '</div></div></div>';
    // v1.26 en tête ; les nouveautés de la v1.25 restent pour qui ne les a pas encore vues
    const nB = it('🚒', 'Un nouveau bandeau', 'Les JSP et le camion changent avec les saisons, le lever et le coucher du soleil, et les jours de fête. Tu peux le couper dans Plus ▸ Apparence.');
    const n26 = jsp ? [nB, it('🏛️', 'L\'assemblée générale', 'Quand l\'association te convoque, une carte apparaît sur ton accueil : dis si tu viens, lis l\'ordre du jour et télécharge la convocation pour tes parents. Les procès-verbaux y sont aussi.')] :
      [it('📌', 'Confié à toi', 'Une décision de réunion t\'est confiée ? Elle arrive en haut de ton accueil, en orange. Écris où tu en es, puis touche « C\'est fait » : c\'est repris à la réunion suivante.')].concat(seul ? [] : [nB, it('🏛️', 'L\'assemblée générale dans l\'appli', 'Convocation, ordre du jour, réponse « je viens » ou « absent », procuration (tu demandes, le membre accepte, tu signes au doigt) et procès-verbaux publiés : Plus ▸ Assemblée générale.')]).concat(bureau ? [
        it('🗂️', 'L\'espace Asso redessiné', '5 onglets avec Plus, qui regroupe le Dossier, la gestion et l\'exercice. « À traiter » en tête de l\'accueil, avec la prochaine assemblée.'),
        it('📋', 'Les réponses à l\'assemblée', 'Étape « Réponses » : qui vient, qui a donné procuration, liste nominative des JSP, relance en un geste. Le président publie le PV aux membres quand il est relu et signé.')] : []);
    // v1.27 : disponibilités en trois états
    const n27 = jsp || seul ? [] : [it('🙋', 'Dispo, Pas dispo… ou pas encore répondu', 'Chaque soir de cours, touche « Dispo » ou « Pas dispo ». Tant que tu n\'as rien touché, tu es « sans réponse » et l\'appli te le rappelle.')].concat(peda ? [
      it('👀', 'Qui vient, qui ne vient pas', 'Plus ▸ Soirs et disponibilités : ✅ Dispo, ❌ Pas dispo et ⏳ Sans réponse pour chaque soir, avec un bouton pour relancer ceux qui n\'ont pas répondu.'),
      it('🔔', 'Alerte quand quelqu\'un se retire', 'Un encadrant qui était disponible passe à « Pas dispo » pour un soir proche : tu es prévenu tout de suite.')] : []);
    if (avant === '1.26') { if (n27.length) ouvrirNouveautes(n27, false); return; }
    if (avant === '1.25' || jsp && avant) { ouvrirNouveautes(n27.concat(n26), puisVisite && !jsp && !seul && avant !== '1.25'); return; }
    const l = jsp ? [
      it('🎨', 'Un nouveau look', 'Ton espace est plus clair et plus lisible. Le thème sombre reste le réglage de départ ; tu peux agrandir le texte dans « Moi ».'),
      it('★', 'Qui mène ton cours', 'Dans « Cours », tu vois maintenant le leader de chaque cours à venir.')
    ] : [
      it('🧭', '5 onglets, toujours les mêmes', 'Accueil, Planning, Soirée, JSP et Plus. « À valider » est dans l\'Accueil (« À traiter ») et le Profil devient « Plus », rangé par thèmes.'),
      it('🙋', 'Venir en appui, sans limite', 'Sur n\'importe quel cours à venir, même s\'il a déjà un leader : « ＋ Je viens en appui ». Plus de limite à deux encadrants.'),
      it('🗓️', 'Tes disponibilités', 'Dans le planning, chaque soir de cours a un bouton « Dispo / Pas dispo ». Par défaut tu es noté(e) « pas disponible ». T\'inscrire à un cours te rend disponible.'),
      it('📝', 'La soirée en 4 étapes', 'Présences, Livret, Fiche, Envoi : on passe librement de l\'une à l\'autre, tout s\'enregistre seul.'),
      it('📶', 'Les envois partent même appli fermée', 'Plus besoin d\'attendre la fin des envois avant de quitter : ils continuent en arrière-plan.'),
      it('🔠', 'Texte plus grand', 'Plus ▸ Apparence et taille du texte : Normal, Grand ou Très grand.'),
      it('🔔', 'Des alertes sur ton téléphone', 'Nouveau cours, leader ou appui, manque d\'encadrants, carnets des JSP, avis, réunions : l\'appli te prévient. Active-les dès que l\'appli te le propose (Plus ▸ Alertes).')
    ].concat(peda ? [
      it('⚠️', 'Alerte « peu d\'encadrants »', 'Moins de 3 encadrants disponibles à 7 jours d\'un soir : tu es prévenu. Réglable dans Plus ▸ Leaders de cours. Le planning trie les disponibles en premier quand tu désignes un leader.'),
      it('🗒️', 'Réunions d\'encadrement', 'Rappel par e-mail 7 jours avant, demande de points aux encadrants avec une date limite, remplaçant si tu es absent, horaires notés pendant la séance et compte rendu envoyé en PDF.'),
      it('💬', 'Avis pour les entretiens', 'Fiche du JSP ▸ Entretiens : « Demander des avis » aux encadrants qui le connaissent. Les avis restent privés.')
    ] : []);
    ouvrirNouveautes(n27.concat(n26, seul ? [] : l), puisVisite);
  }
  function ouvrirNouveautes(l, puisVisite) {
    const jsp = S.mode === 'jsp';
    ouvrirPanneau('<h2>✨ Nouveautés de la version ' + NOUV_V + '</h2><p class="petit">Ce qui change pour toi avec cette mise à jour.</p><div class="nv">' + l.join('') + '</div>' +
      '<div class="btns"><button class="btn principal" data-act="fermer"' + (puisVisite && !jsp ? ' data-puis="visite"' : '') + '>' + (puisVisite && !jsp ? 'Faire la visite guidée' : 'C\'est parti !') + '</button></div><p class="petit" style="text-align:center">Tu retrouves cette fenêtre dans ' + (jsp ? '« Moi »' : 'Plus ▸ Aide') + '.</p>');
  }

  /* =====================================================================
   * v1.25 — ALERTES SUR LE TÉLÉPHONE (notifications Firebase ; sans elles, l'e-mail)
   *  À l'ouverture, tant que ce téléphone ne reçoit pas les alertes, une fenêtre propose de les activer (« Plus tard » : elle revient à la prochaine ouverture).
   *  Le jeton du téléphone est vérifié une fois par jour et renvoyé au planning s'il a changé.
   * ===================================================================== */
  const CLE_AL = 'appliJSP.alertes', FB_V = '10.12.2';
  const AL_CATS = [['planning', '📅', 'Planning', 'Nouveau cours publié, cours modifié'], ['equipe', '🎯', 'Leader et appui', 'Tu es désigné(e) leader ou mis(e) en appui, rappel de préparation'],
    ['dispos', '🙋', 'Disponibilités', 'Nouveau soir de cours, manque d\'encadrants, relance, un encadrant se retire'], ['carnet', '📓', 'Carnets de bord', 'Un JSP de ton niveau écrit dans son carnet'],
    ['avis', '💬', 'Avis d\'entretien', 'On te demande ton avis sur un JSP'], ['reunion', '🗓️', 'Réunions d\'encadrement', 'Proposer tes points avant la réunion'], ['asso', '🏛️', 'Association', 'Convocation à l\'AG, procuration, procès-verbal publié'], ['decisions', '📌', 'Décisions', 'Une décision t\'est confiée, rappels avant la date et la réunion', true]];
  const alLoc = () => { try { return JSON.parse(localStorage.getItem(CLE_AL) || '{}') || {}; } catch (e) { return {}; } };
  const alSet = o => { const l = Object.assign(alLoc(), o); try { localStorage.setItem(CLE_AL, JSON.stringify(l)); } catch (e) { } return l; };
  const AL = () => (S.data && S.data.alertes) || null;
  const alIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const alAutonome = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  const alSupporte = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const alConcerne = () => !!(S.data && !apercuU && !apercu && S.mode !== 'jsp' && S.mode !== 'asso' && AL() && AL().pret);
  /** 'off' (pas réglé) · 'actif' · 'inactif' · 'refuse' · 'ios-ecran' (iPhone : à ajouter à l'écran d'accueil) · 'nonsupporte' */
  function alEtat() {
    const A = AL(); if (!A || !A.pret) return 'off';
    if (alIOS() && !alAutonome()) return 'ios-ecran';
    if (!alSupporte()) return 'nonsupporte';
    if (Notification.permission === 'denied' || (alPermQ === 'denied' && Notification.permission !== 'granted')) return 'refuse';
    const l = alLoc();
    return Notification.permission === 'granted' && l.aid && (A.appareils || []).some(a => a.id === l.aid) ? 'actif' : 'inactif';
  }
  const alAFaire = () => alConcerne() && ['inactif', 'refuse', 'ios-ecran'].indexOf(alEtat()) >= 0 && !alLoc().partage;
  function alNomAppareil() {
    const u = navigator.userAgent;
    if (/iPad/.test(u) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad'; if (/iPhone/.test(u)) return 'iPhone';
    const m = u.match(/Android[^;]*;\s*([^;)]+?)(?:\sBuild|\))/); if (/Android/.test(u)) return 'Android' + (m && m[1] && !/^K$|wv/.test(m[1]) ? ' · ' + m[1].trim().slice(0, 30) : '');
    return /Windows/.test(u) ? 'Ordinateur Windows' : /Mac/.test(u) ? 'Mac' : 'Ordinateur';
  }
  /* v1.26 : l'API Permissions suit l'autorisation même quand Chrome ne réaffiche plus la demande (après un « Bloquer »),
   * et prévient quand elle change dans les réglages du téléphone : l'activation reprend alors toute seule. */
  let alPermQ = '', alAttente = false, alVuEtat = '';
  try { if (navigator.permissions && navigator.permissions.query) navigator.permissions.query({ name: 'notifications' }).then(q => { alPermQ = q.state; q.onchange = () => { alPermQ = q.state; alReprise(); }; }).catch(() => { }); } catch (e) { }
  function alReprise() {
    if (!alConcerne()) return;
    if (alAttente && Notification.permission === 'granted' && alEtat() === 'inactif') { alAttente = false; alActiver(true); return; }
    const e = alEtat(); if (alVuEtat && e !== alVuEtat && !couche.innerHTML && !saisieEnCours()) rendre(); // l'état a changé dans les réglages
    alVuEtat = e;
  }
  let alFb = null;
  async function alJeton() {
    const w = AL().web;
    if (!alFb) {
      const [A, M] = await Promise.all([import('https://www.gstatic.com/firebasejs/' + FB_V + '/firebase-app.js'), import('https://www.gstatic.com/firebasejs/' + FB_V + '/firebase-messaging.js')]);
      const fapp = A.getApps().find(a => a.name === 'jsp') || A.initializeApp({ apiKey: w.apiKey, authDomain: w.authDomain, projectId: w.projectId, messagingSenderId: w.messagingSenderId, appId: w.appId }, 'jsp');
      alFb = { M: M, m: M.getMessaging(fapp) };
    }
    const reg = swReg || await navigator.serviceWorker.ready;
    return alFb.M.getToken(alFb.m, { vapidKey: w.vapidKey, serviceWorkerRegistration: reg });
  }
  async function alEnvoyerJeton(jeton) {
    const l = alSet({ aid: alLoc().aid || uuid(), jeton: jeton });
    const rep = await appel('alertes.abonner', { jeton: jeton, appareilId: l.aid, appareil: alNomAppareil(), url: location.origin + location.pathname });
    if (!rep.ok) throw new Error(rep.erreur || 'refusé par le serveur');
    S.data.alertes = rep.alertes; alSet({ vu: auj(), desactive: false }); sauver();
  }
  /** Le bouton « Activer » : la demande d'autorisation part tout de suite (geste de l'utilisateur), avant tout le reste. */
  async function alActiver(reprise) {
    if (apercuU) { toast('👁 Aperçu : lecture seule.', true); return; }
    const e = alEtat();
    if (e === 'ios-ecran' || e === 'nonsupporte') { alPanneau(); return; }
    if (e === 'refuse') { alAide('refuse'); return; } // le navigateur ne redemande plus : on explique où autoriser
    let perm = Notification.permission;
    if (perm !== 'granted') {
      document.querySelectorAll('[data-act="alactiver"]').forEach(b => { b.disabled = true; b.textContent = '⏳ Réponds à la demande du téléphone…'; });
      // Après un refus, Chrome peut ne plus afficher la demande (ou la cacher) : sans réponse en 10 s, on aide
      try { perm = await Promise.race([Notification.requestPermission(), new Promise(ok => setTimeout(() => ok('sansreponse'), 10e3))]); } catch (er) { perm = Notification.permission; }
      if (perm !== 'granted' && Notification.permission === 'granted') perm = 'granted';
    }
    if (perm !== 'granted') { alAide(perm === 'denied' || Notification.permission === 'denied' ? 'refuse' : 'muette'); rendre(); return; }
    if (!navigator.onLine) { toast('Il faut du réseau pour activer les alertes.', true); return; }
    const b = document.querySelector('[data-act="alactiver"]'); if (b) { b.disabled = true; b.textContent = '⏳ Activation…'; }
    try {
      const jeton = await alJeton(); if (!jeton) throw new Error('le téléphone n\'a pas donné de jeton');
      await alEnvoyerJeton(jeton);
      alAttente = false;
      ouvrirPanneau('<div class="al-pop"><div class="al-cloche ok">✅</div><h2>Alertes activées !</h2><p>Ce téléphone sera prévenu des nouveautés de l\'appli JSP. Tu choisis ce que tu reçois dans <b>Plus ▸ Alertes</b>.</p>' +
        '<div class="btns col"><button class="btn principal" data-act="altester">Recevoir une alerte d\'essai</button><button class="btn contour" data-act="alfin">Continuer</button></div></div>');
      rendre();
    } catch (er) {
      if (b) { b.disabled = false; b.textContent = '🔔 Réessayer'; }
      toast('Activation impossible : ' + (er && er.message || er) + '. Réessaie dans un instant.', true);
    }
  }
  /** Une fois par jour (ou si ce téléphone n'est plus connu du planning) : le jeton est revérifié, sans rien demander. */
  let alVerifFait = false, alMinut = null, alMontre = false;
  async function alRafraichir() {
    try {
      if (!alSupporte() || Notification.permission !== 'granted' || (alIOS() && !alAutonome()) || !navigator.onLine) return;
      const l = alLoc(), connu = l.aid && (AL().appareils || []).some(a => a.id === l.aid);
      if ((connu && l.vu === auj()) || (!connu && (l.desactive || l.partage))) return;
      const jeton = await alJeton(); if (!jeton) return;
      if (connu && jeton === l.jeton) { alSet({ vu: auj() }); return; }
      await alEnvoyerJeton(jeton); rendre();
    } catch (e) { }
  }
  /** Appelé à chaque affichage : vérification du jeton une fois, puis la fenêtre d'activation une fois par ouverture. */
  function alVerif() {
    if (!alConcerne()) return;
    if (!alVerifFait) { alVerifFait = true; alRafraichir(); }
    if (alMontre || alMinut || !nouvMontre || !alAFaire() || alLoc().desactive) return;
    alMinut = setTimeout(() => { alMinut = null; if (!alMontre && !couche.innerHTML && !document.getElementById('visite') && document.querySelector('.nav')) alerteAuto(); }, 1500);
  }
  function alerteAuto() {
    if (alMontre || !alAFaire() || alLoc().desactive || (alEtat() === 'inactif' && Notification.permission === 'granted')) return false;
    alMontre = true; alPanneau(true); return true;
  }
  const AL_LISTE = '<ul class="al-l"><li><span>📅</span>un nouveau cours au planning</li><li><span>🎯</span>tu es leader ou en appui</li><li><span>🙋</span>il manque des encadrants un soir</li><li><span>📓</span>un JSP de ton niveau écrit dans son carnet</li><li><span>💬</span>on te demande un avis, une réunion approche</li></ul>';
  function alPanneau(auto) {
    const e = alEtat(), suite = auto ? ' data-puis="visite"' : '';
    const plusTard = '<button class="btn lien" data-act="alplustard"' + suite + '>Plus tard</button>';
    if (e === 'ios-ecran') return ouvrirPanneau('<div class="al-pop"><div class="al-cloche">🔔</div><h2>Reçois les alertes sur ton iPhone</h2>' +
      '<p>Sur iPhone, les alertes marchent quand l\'appli est installée sur l\'écran d\'accueil. C\'est rapide&nbsp;:</p>' +
      '<ol class="al-et"><li><b>Touche le bouton Partager</b> <span class="al-k">⬆</span> en bas de Safari.</li><li>Choisis <b>« Sur l\'écran d\'accueil »</b>, puis « Ajouter ».</li><li><b>Ouvre l\'appli depuis la nouvelle icône</b> et touche « Activer les alertes ».</li></ol>' +
      '<p class="petit">Ton code te sera demandé une fois dans l\'appli installée.</p><div class="btns col"><button class="btn principal" data-act="alfin"' + suite + '>J\'ai compris</button></div></div>');
    if (e === 'refuse') return alAide('refuse', auto);
    if (e === 'nonsupporte') return ouvrirPanneau('<div class="al-pop"><div class="al-cloche">🔕</div><h2>Pas de notifications sur cet appareil</h2><p>Ce navigateur ne sait pas recevoir les notifications de l\'appli. ' +
      (AL() && AL().mail ? 'Tu reçois les alertes par e-mail.' : 'Ajoute ton e-mail (Plus ▸ E-mail et code) pour recevoir les alertes par e-mail.') + '</p><p class="petit">Sur Android, ouvre l\'appli dans Chrome.</p><div class="btns col"><button class="btn principal" data-act="alfin"' + suite + '>OK</button></div></div>');
    ouvrirPanneau('<div class="al-pop"><div class="al-cloche">🔔</div><h2>Active les alertes</h2>' +
      '<p>Pour ne rater aucune info de la section, l\'appli te prévient <b>directement sur ce téléphone</b> quand :</p>' + AL_LISTE +
      '<div class="al-2"><div><b>1</b>Touche « Activer les alertes »</div><div><b>2</b>Puis <b>« Autoriser »</b> quand le téléphone le demande</div></div>' +
      '<div class="btns col"><button class="btn principal grand" data-act="alactiver">🔔 Activer les alertes</button>' + plusTard + '</div>' +
      (auto ? '<button class="btn lien al-partage" data-act="alpartage">Appareil partagé : ne plus demander ici</button>' : '') + '</div>');
  }
  /** v1.26 : aide quand l'autorisation a été refusée (« Bloquer » touché par erreur) ou que la demande ne s'affiche plus. */
  function alAide(raison, auto) {
    alAttente = true;
    const site = location.host, installee = alAutonome(), suite = auto ? ' data-puis="visite"' : '';
    const etapes = alIOS() ? '<ol class="al-et"><li>Ouvre <b>Réglages</b> ▸ <b>Notifications</b>.</li><li>Choisis l\'appli <b>JSP Truch</b>.</li><li>Active <b>« Autoriser les notifications »</b>, puis reviens ici.</li></ol>'
      : '<ol class="al-et">' + (installee ? '<li><b>Appui long sur l\'icône</b> de l\'appli sur l\'écran d\'accueil ▸ <b>ⓘ Infos sur l\'appli</b> ▸ <b>Notifications</b> ▸ active <b>« Autoriser les notifications »</b>.</li>' : '') +
        '<li>' + (installee ? 'Si ce n\'est pas suffisant, dans ' : 'Dans ') + '<b>Chrome</b> : <b>⋮</b> en haut à droite ▸ <b>Paramètres</b> ▸ <b>Paramètres des sites</b> ▸ <b>Notifications</b>. Dans « Bloqués », touche <b>' + esc(site) + '</b> ▸ <b>Autoriser</b>.</li>' +
        (installee ? '' : '<li>Plus rapide : le <b>cadenas 🔒</b> (ou ⚙) à gauche de l\'adresse ▸ <b>Autorisations</b> ▸ Notifications ▸ <b>Autoriser</b>.</li>') +
        '<li>Reviens dans l\'appli : l\'activation reprend toute seule.</li></ol><p class="petit">Autre navigateur (Samsung Internet, Firefox…) : même principe, dans ses paramètres ▸ notifications des sites.</p>';
    ouvrirPanneau('<div class="al-pop"><div class="al-cloche">🔕</div><h2>' + (raison === 'muette' ? 'Le téléphone n\'a pas affiché la demande' : 'Les notifications sont bloquées') + '</h2>' +
      '<p>' + (raison === 'muette' ? 'Après un refus, le navigateur ne repose plus toujours la question. Autorise l\'appli à la main, c\'est rapide :' : 'Le navigateur ne repose plus la question après un « Bloquer ». Autorise l\'appli à la main :') + '</p>' + etapes +
      '<div class="btns col"><button class="btn principal" data-act="alactiver">J\'ai autorisé : activer</button><button class="btn lien" data-act="alplustard"' + suite + '>Plus tard</button></div>' +
      '<p class="petit">En attendant, ' + (AL() && AL().mail ? 'les alertes arrivent par e-mail.' : 'tu ne reçois pas les alertes : ajoute ton e-mail dans Plus ▸ E-mail et code.') + '</p></div>');
  }
  /* ----- Plus ▸ Alertes ----- */
  function blocAlertes() {
    const A = AL(), peda = aRole('PEDA');
    if (!A) return '<div class="bloc"><p class="petit">Les alertes arrivent avec la prochaine synchronisation (API planning 1.12).</p></div>';
    const e = alEtat(), l = alLoc(), reg = A.reglages || {}; alVuEtat = e;
    const etat = !A.pret ? '<div class="alerte">Les notifications ne sont pas encore réglées' + (peda ? ' : c\'est plus bas, dans « Réglage des notifications ».' : ' par le responsable pédagogique.') + ' En attendant, les alertes partent ' + (A.mail ? 'par e-mail.' : '… nulle part : ajoute ton e-mail.') + '</div>'
      : e === 'actif' ? '<div class="al-etat on"><span>🔔</span><div><b>Activées sur cet appareil</b><div class="petit">' + esc(alNomAppareil()) + '</div></div></div><div class="btns"><button class="btn contour" data-act="altester">Alerte d\'essai</button><button class="btn lien" data-act="aldesact">Désactiver ici</button></div>'
      : '<div class="al-etat"><span>🔕</span><div><b>Pas activées sur cet appareil</b><div class="petit">' + ({ refuse: 'Les notifications sont bloquées par le téléphone.', 'ios-ecran': 'Sur iPhone, ajoute d\'abord l\'appli à l\'écran d\'accueil.', nonsupporte: 'Ce navigateur ne reçoit pas de notifications.' }[e] || (A.mail ? 'Tu reçois les alertes par e-mail en attendant.' : 'Sans e-mail ni notifications, tu ne reçois aucune alerte.')) + '</div></div></div>' +
        (e !== 'nonsupporte' ? '<div class="btns"><button class="btn principal" data-act="' + (e === 'inactif' ? 'alactiver' : 'alpanneau') + '">🔔 Activer les alertes</button></div>' +
          (e === 'inactif' || e === 'refuse' ? '<div class="btns-l"><button class="btn lien" data-act="alaide">La demande ne s\'affiche pas ou j\'ai touché « Bloquer »</button></div>' : '') : '');
    const autres = (A.appareils || []).filter(a => a.id !== l.aid);
    const cats = '<div class="bloc"><h3>Ce que je reçois</h3>' + AL_CATS.map(c => c[4] ? '<div class="al-cat"><span class="al-ic">' + c[1] + '</span><span class="ligne-t"><b>' + c[2] + '</b><small>' + c[3] + '</small></span><span class="statut valide">Toujours active</span></div>' : '<label class="al-cat"><span class="al-ic">' + c[1] + '</span><span class="ligne-t"><b>' + c[2] + '</b><small>' + c[3] + '</small></span>' +
      '<input type="checkbox" class="sw" data-act-change="alreg" data-k="' + c[0] + '"' + (reg[c[0]] === false ? '' : ' checked') + '></label>').join('') +
      '<p class="petit">' + (A.mail ? 'Sans notifications sur ton téléphone, ces alertes arrivent par e-mail (les carnets dans un résumé à 19 h).' : 'Pas d\'e-mail enregistré : sans notifications, tu ne reçois pas ces alertes.') + '</p></div>';
    return '<div class="bloc"><h3>Cet appareil</h3>' + etat + (autres.length ? '<p class="petit">Aussi activées sur : ' + autres.map(a => esc(a.appareil)).join(', ') + '.</p>' : '') + '</div>' + cats + (peda ? blocAlertesPeda() : '');
  }
  function blocAlertesPeda() {
    const A = AL(), c = A.config || {}, eq = A.equipe || [], sans = eq.filter(x => !x.push);
    const badge = x => x.push ? '<span class="al-b on">🔔 ' + (x.push > 1 ? x.push + ' appareils' : 'activées') + '</span>' : x.mail ? '<span class="al-b">✉️ e-mail</span>' : '<span class="al-b rouge">⚠️ rien</span>';
    return '<h3 class="groupe-t">Gestion · visible pour toi seul</h3>' +
      '<div class="bloc"><div class="bloc-tete"><h3>Qui a activé les alertes ?</h3><span class="petit">' + (eq.length - sans.length) + ' / ' + eq.length + '</span></div>' +
      '<div class="al-qui">' + eq.map(x => '<div class="al-p"><span>' + esc(x.nom) + '</span>' + badge(x) + '</div>').join('') + '</div>' +
      '<p class="petit">✉️ : reçoit les alertes par e-mail · ⚠️ : ni notifications ni e-mail, ne reçoit rien.</p>' +
      (sans.length && A.pret ? '<div class="btns"><button class="btn contour" data-act="alrelancer">✉️ Relancer par e-mail (' + sans.length + ')</button></div>' : '') + '</div>' +
      '<div class="bloc"><h3>Réglage des notifications (Firebase)</h3>' +
      '<div class="al-conf"><span>' + (c.web ? '✅' : '⬜') + ' Configuration de l\'appli web</span><span>' + (c.sa ? '✅' : '⬜') + ' Clé du compte de service</span>' + (c.projet ? '<span class="petit">Projet : ' + esc(c.projet) + '</span>' : '') + '</div>' + (c.ecart ? '<div class="alerte rouge">La clé et la configuration web viennent de deux projets Firebase différents : refais l\'étape qui ne correspond pas.</div>' : '') +
      '<div class="btns"><button class="btn ' + (A.pret ? 'contour' : 'principal') + '" data-act="alconfig">' + (A.pret ? 'Modifier le réglage' : 'Régler les notifications') + '</button></div>' +
      '<p class="petit">Les étapes sont dans la notice d\'installation v1.25. Sans ce réglage, les alertes partent par e-mail.</p></div>';
  }
  function alPanneauConfig() {
    ouvrirPanneau('<h2>Réglage des notifications</h2><p class="petit">Dans la console Firebase du projet créé avec le compte de l\'asso (voir la notice v1.25).</p>' +
      '<div class="champ large"><label>1. Configuration de l\'appli web</label><textarea id="alWeb" rows="6" placeholder="Colle ici tout le bloc const firebaseConfig = { apiKey: … }" spellcheck="false" autocapitalize="none"></textarea><div class="petit">Paramètres du projet ▸ Général ▸ Vos applications ▸ « Config ».</div></div>' +
      '<div class="champ large"><label>2. Clé Web Push</label><input id="alVapid" spellcheck="false" autocapitalize="none" placeholder="BK…"><div class="petit">Paramètres du projet ▸ Cloud Messaging ▸ Certificats Web Push ▸ Paire de clés.</div></div>' +
      '<div class="champ large"><label>3. Clé du compte de service (fichier .json)</label><input type="file" id="alSa" accept=".json,application/json"><div class="petit">Paramètres du projet ▸ Comptes de service ▸ « Générer une nouvelle clé privée ». Elle reste dans le Sheet du planning, jamais sur GitHub.</div></div>' +
      '<p id="alErr" class="alerte rouge" style="display:none"></p>' +
      '<div class="btns"><button class="btn principal" data-act="alconfigok">Enregistrer</button><button class="btn contour" data-act="fermer">Annuler</button></div>' +
      (AL() && AL().config && (AL().config.web || AL().config.sa) ? '<div class="btns"><button class="btn lien" data-act="aleffacer">Effacer le réglage</button></div>' : ''));
  }
  function alLireConfig(txt, vapid) {
    const t = String(txt || ''), g = k => { const m = t.match(new RegExp('["\']?' + k + '["\']?\\s*:\\s*["\']([^"\']+)["\']')); return m ? m[1] : ''; };
    return { apiKey: g('apiKey'), authDomain: g('authDomain'), projectId: g('projectId'), messagingSenderId: g('messagingSenderId'), appId: g('appId'), vapidKey: String(vapid || '').trim() };
  }
  async function alConfigOk() {
    const err = m => { const p = document.getElementById('alErr'); if (p) { p.textContent = m; p.style.display = ''; } };
    const txt = (document.getElementById('alWeb') || {}).value || '', vapid = (document.getElementById('alVapid') || {}).value || '', f = (document.getElementById('alSa') || {}).files;
    const extra = { url: location.origin + location.pathname };
    if (txt.trim() || vapid.trim()) { extra.web = alLireConfig(txt, vapid); if (!extra.web.apiKey) return err('Je ne trouve pas « apiKey » dans la configuration collée.'); if (!extra.web.vapidKey) return err('Colle aussi la clé Web Push (étape 2).'); }
    if (f && f[0]) { if (f[0].size > 20000) return err('Ce fichier est trop gros pour une clé de compte de service.'); extra.sa = await f[0].text(); }
    if (!extra.web && !extra.sa) return err('Remplis au moins une des étapes.');
    if (!navigator.onLine) return err('Il faut du réseau.');
    const b = document.querySelector('[data-act="alconfigok"]'); if (b) { b.disabled = true; b.textContent = '⏳ Vérification…'; }
    try { const rep = await appel('alertes.config', extra); if (!rep.ok) { if (b) { b.disabled = false; b.textContent = 'Enregistrer'; } return err(rep.erreur); } S.data.alertes = rep.alertes; alFb = null; sauver(); fermerPanneau(); toast(rep.message); rendre(); }
    catch (e) { if (b) { b.disabled = false; b.textContent = 'Enregistrer'; } err(e.message); }
  }
  /** Lien d'une alerte (notification touchée ou bouton d'un e-mail) : ?ouvrir=… */
  function alOuvrir(o) {
    if (!S.data || S.mode === 'jsp' || S.mode === 'asso') return;
    const faux = v => ({ getAttribute: k => (k === 'data-v' ? v : null) });
    fermerPanneau();
    if (o === 'planning') { vue = S.vue = 'planning'; S.espaceEnc = 'section'; }
    else if (o === 'dispos' && S.data.leaders) { vue = S.vue = 'plus'; S.plusVue = 'dispos'; }
    else if (o === 'alertes') { vue = S.vue = 'plus'; S.plusVue = 'alertes'; }
    else if (o === 'carnets') { vue = S.vue = 'jsp'; jspVue = 'carnets'; S.carnetVuAvant = S.carnetVu || ''; S.carnetVu = new Date().toISOString(); }
    else if (o === 'reunion' && reuVisible()) { agir('espenc', faux('reu')); return; }
    else if (o === 'ag') { if (agVisible()) S.espaceEnc = 'ag'; else vue = S.vue = 'accueil'; }
    else if (o === 'decisions') { S.espaceEnc = 'section'; vue = S.vue = 'accueil'; }
    else if (o === 'avis') { vue = S.vue = 'accueil'; if (S.dataE && S.dataE.avis) setTimeout(panneauAvisListe, 300); }
    else vue = S.vue = 'accueil';
    sauver(); rendre(); window.scrollTo(0, 0);
  }
  function agirAlertes(act, el) {
    switch (act) {
      case 'alactiver': alActiver(); return true;
      case 'alpanneau': case 'alertesouvrir': alPanneau(); return true;
      case 'alaide': alAide(alEtat() === 'refuse' ? 'refuse' : 'muette'); return true;
      case 'alplustard': case 'alfin': fermerPanneau(); if (el.getAttribute('data-puis') === 'visite' || act === 'alfin') setTimeout(visiteAuto, 300); return true;
      case 'alpartage': alSet({ partage: true }); fermerPanneau(); toast('D\'accord, l\'appli ne le demandera plus sur cet appareil.'); rendre(); setTimeout(visiteAuto, 300); return true;
      case 'altester': (async () => { if (!navigator.onLine) return toast('Il faut du réseau.', true); try { const r = await appel('alertes.tester'); if (!r.ok) toast(r.erreur, true); else { S.data.alertes = r.alertes; toast(r.message); } } catch (e) { toast(e.message, true); } })(); return true;
      case 'aldesact': (async () => { if (!confirm('Ne plus recevoir les alertes sur cet appareil ?')) return; try { const r = await appel('alertes.desabonner', { appareilId: alLoc().aid }); if (!r.ok) return toast(r.erreur, true); S.data.alertes = r.alertes; alSet({ desactive: true }); sauver(); toast(r.message); rendre(); } catch (e) { toast(e.message, true); } })(); return true;
      case 'alconfig': alPanneauConfig(); return true;
      case 'alconfigok': alConfigOk(); return true;
      case 'aleffacer': (async () => { if (!confirm('Effacer le réglage des notifications ? Les alertes partiront par e-mail.')) return; try { const r = await appel('alertes.config', { effacer: true }); if (!r.ok) return toast(r.erreur, true); S.data.alertes = r.alertes; sauver(); fermerPanneau(); toast(r.message); rendre(); } catch (e) { toast(e.message, true); } })(); return true;
      case 'alrelancer': (async () => { if (!confirm('Envoyer un e-mail aux encadrants qui n\'ont pas encore activé les alertes ?')) return; el.disabled = true; try { const r = await appel('alertes.relancer', { cle: uuid() }); toast(r.ok ? r.message : r.erreur, !r.ok); } catch (e) { toast(e.message, true); } el.disabled = false; })(); return true;
    }
    return false;
  }
  function alReglageChange(el) {
    const A = AL(); if (!A) return;
    const g = {}; document.querySelectorAll('[data-act-change="alreg"]').forEach(x => { if (!x.checked) g[x.getAttribute('data-k')] = false; });
    A.reglages = g; ajouterOp('alertes.reglages', { reglages: g }, 'Réglages des alertes');
  }
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', e => {
    if (!e.data) return;
    if (e.data.t === 'alerte' && S.code && !enCours) synchroniser();
    if (e.data.t === 'ouvrir') { alOuvrir(e.data.o); if (S.code) synchroniser(); }
  });


  /* =====================================================================
   * v1.17 — LEADERS DE COURS
   * ===================================================================== */
  const MOISC = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const LD = () => (S.data && S.data.leaders) || { cand: [], delai: 14, prepMode: 'facultative', defauts: {} };
  function chercheLeader(c) { return !!(c && c.n && !c.cle && !c.envoi && c.date && c.date >= auj() && !String(c.leader || '').trim() && (c.statut === ST.VAL || c.statut === ST.ATT)); }
  const candDe = n => LD().cand.filter(x => x.n === n);
  const monChoix = n => { const x = LD().cand.find(y => y.n === n && y.nom === moi().nom); return x ? x.choix : ''; };
  const prenomDe = nom => String(nom || '').trim().split(/\s+/).slice(1).join(' ') || String(nom || '');
  const initiales = nom => { const p = String(nom || '').trim().split(/\s+/); return ((p[1] || '').charAt(0) + (p[0] || '').charAt(0)).toUpperCase(); };
  const joursAvant = d => Math.round((dObj(d) - dObj(auj())) / 864e5);
  const nivPremier = c => cyclesDe(c.tranche).slice().sort()[0];
  function dateCourte(iso) { const d = dObj(iso); return JOURS[d.getDay()] + ' ' + d.getDate() + ' ' + MOISC[d.getMonth()]; }
  const Maj = s => String(s).charAt(0).toUpperCase() + String(s).slice(1);
  function plusJours(iso, j) { const d = dObj(iso); d.setDate(d.getDate() + j); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function actifsNoms() { return ((S.data.utilisateurs || []).filter(u => u.actif).map(u => u.nom).sort((a, b) => a.localeCompare(b, 'fr'))); }
  const nbCoursSaison = nom => { const s = saisonDe(auj()); return (S.data.cours || []).filter(c => c.leader === nom && c.statut === ST.VAL && c.date && saisonDe(c.date) === s).length; };

  /** Sous la carte d'un cours sans leader : qui s'est positionné, et les boutons pour se positionner. */
  function zoneLeader(c) {
    if (!chercheLeader(c) || apercuU || !S.data.leaders) return '';
    const l = candDe(c.n), lead = l.filter(x => x.choix === 'LEADER'), app = l.filter(x => x.choix === 'APPUI'), mc = monChoix(c.n), ld = LD(), nom = moi().nom;
    const qui = x => x.nom === nom ? 'toi' : prenomDe(x.nom);
    let info;
    if (l.length) info = (lead.length ? 'Leader : ' + lead.map(qui).join(', ') : 'Personne ne prend encore le leader') + ' · ' + (app.length ? 'en appui : ' + app.map(qui).join(', ') : 'personne en appui') +
      (mc === 'LEADER' ? '. <b>En attente de validation par le responsable pédagogique.</b>' : '.');
    else {
      const niv = nivPremier(c), def = (ld.defauts || {})[niv], bas = plusJours(c.date, -ld.delai);
      info = 'Personne pour l\'instant. ' + (joursAvant(c.date) <= ld.delai ? 'Le responsable pédagogique va désigner quelqu\'un.' : def ? 'Sans candidat le ' + dateCourte(bas) + ' (J-' + ld.delai + ') : ' + esc(prenomDe(def)) + ', leader par défaut des ' + niv + '.' : 'Pas de leader par défaut en ' + niv + ' : le responsable pédagogique désignera quelqu\'un.');
    }
    const b = (ch, lib, cls) => '<button class="btn ' + cls + '" data-act="leadpos" data-n="' + c.n + '" data-c="' + ch + '">' + lib + '</button>';
    let btns = mc === 'LEADER' ? b('APPUI', 'Plutôt en appui', 'contour') + b('', 'Me retirer', 'contour')
      : mc === 'APPUI' ? b('LEADER', 'Prendre le leader', 'principal') + b('', 'Me retirer', 'contour')
      : b('LEADER', 'Je prends le leader', 'principal') + b('APPUI', '＋ En appui', 'contour');
    if (aRole('PEDA')) btns = '<button class="btn principal" data-act="leadvalider" data-n="' + c.n + '" data-nom="' + esc(nom) + '">Je le prends</button><button class="btn contour" data-act="leaddesigner" data-n="' + c.n + '">Désigner…</button>';
    return '<div class="lead-z"><div class="ligne-haut"><span class="statut cherche">🙋 Leader à pourvoir</span>' + (mc ? '<span class="statut valide">' + (mc === 'LEADER' ? 'Tu prends le leader' : 'Tu viens en appui') + '</span>' : '') + '</div>' +
      '<div class="meta">' + info + '</div><div class="lead-b">' + btns + '</div></div>';
  }
  function positionner(n, choix) {
    const ld = S.data.leaders; if (!ld) return;
    const nom = moi().nom; ld.cand = ld.cand.filter(x => !(x.n === n && x.nom === nom));
    if (choix) ld.cand.push({ n: n, nom: nom, choix: choix, le: new Date().toISOString() });
    const c = (S.data.cours || []).find(x => x.n === n);
    if (c) { c.appuis = appuisDe(c).filter(x => x !== nom); if (choix === 'APPUI') c.appuis.push(nom); if (choix) dispoLocale(c.date, nom, true); }
    ajouterOp('leader.positionner', { n: n, choix: choix }, choix === 'LEADER' ? 'Je prends le leader du n° ' + n : choix === 'APPUI' ? 'Je viens en appui (n° ' + n + ')' : 'Je me retire du n° ' + n);
  }
  function designer(n, nom) {
    const c = (S.data.cours || []).find(x => x.n === n); if (c) { c.appuis = appuisDe(c).filter(x => x !== nom); c.leader = nom; }
    if (S.data.leaders) S.data.leaders.cand = S.data.leaders.cand.filter(x => !(x.n === n && x.nom === nom)).map(x => x.n === n && x.choix === 'LEADER' ? Object.assign({}, x, { choix: 'APPUI' }) : x);
    fermerPanneau();
    ajouterOp('leader.designer', { n: n, nom: nom }, 'Leader du n° ' + n + ' : ' + nom);
  }
  /** Responsable pédagogique : cours à désigner (des candidats, ou bientôt au délai sans leader par défaut). */
  function leadersADesigner(tous) {
    const ld = LD();
    return coursAffiches().filter(chercheLeader).filter(c => tous || candDe(c.n).length || joursAvant(c.date) <= ld.delai + 7)
      .sort((a, b) => a.date.localeCompare(b.date));
  }
  const nbLeadersUrgents = () => aRole('PEDA') && S.data.leaders ? leadersADesigner().filter(c => candDe(c.n).length || joursAvant(c.date) <= LD().delai).length : 0;
  let leadTous = false;
  function blocLeadersADesigner() {
    if (!aRole('PEDA') || !S.data.leaders) return '';
    const ld = LD(), l = leadersADesigner(leadTous), autres = leadersADesigner(true).length - leadersADesigner(false).length;
    const carte = c => {
      const cand = candDe(c.n).sort((a, b) => (a.choix === 'LEADER' ? 0 : 1) - (b.choix === 'LEADER' ? 0 : 1)), nL = cand.filter(x => x.choix === 'LEADER').length, nA = cand.length - nL;
      const tete = '<div class="ligne-haut"><span class="badge">' + esc(Maj(dateCourte(c.date))) + ' · ' + esc(c.tranche) + '</span><span class="statut ' + (cand.length ? 'attente' : 'revoir') + '">' +
        (cand.length ? [nL ? nL + ' leader' + (nL > 1 ? 's' : '') : '', nA ? nA + ' en appui' : ''].filter(Boolean).join(' · ') : 'Aucun candidat') + '</span></div><div class="titre"><b>' + esc(c.theme) + '</b></div>';
      const lignes = cand.map(x => '<div class="cand"><span class="av">' + esc(initiales(x.nom)) + '</span><div class="qui">' + esc(x.nom) + '<small>' + (x.choix === 'LEADER' ? 'prend le leader' : 'assiste si besoin') + ' · ' + nbCoursSaison(x.nom) + ' cours cette saison</small></div>' +
        '<button class="btn ' + (x.choix === 'LEADER' ? 'vert' : 'contour') + '" data-act="leadvalider" data-n="' + c.n + '" data-nom="' + esc(x.nom) + '">' + (x.choix === 'LEADER' ? 'Valider' : 'Leader') + '</button></div>').join('');
      const def = (ld.defauts || {})[nivPremier(c)];
      const vide = cand.length ? '' : '<p class="petit">' + (joursAvant(c.date) <= ld.delai ? 'Déjà dans le délai de J-' + ld.delai + ' : à toi de désigner quelqu\'un.' : def ? 'Sans candidat le ' + dateCourte(plusJours(c.date, -ld.delai)) + ' : ' + esc(def) + ' devient leader par défaut.' : 'Pas de leader par défaut en ' + nivPremier(c) + ' : à toi de désigner quelqu\'un.') + '</p>';
      return '<div class="bloc"><button class="lead-c" data-act="detail" data-n="' + c.n + '"><span class="lead-ct">' + tete + '<span class="petit">' + esc(plage(c) || c.heure || '') + (c.lieu ? ' · ' + esc(c.lieu) : '') + '</span></span><span class="lead-voir">Voir le cours ›</span></button>' + lignes + vide + '<div class="lead-b">' + (cand.length ? '' : '<button class="btn principal" data-act="leadvalider" data-n="' + c.n + '" data-nom="' + esc(moi().nom) + '">Je le prends</button>') +
        '<button class="btn contour" data-act="leaddesigner" data-n="' + c.n + '">Désigner…</button><button class="btn contour" data-act="leadrelance" data-n="' + c.n + '">Relancer l\'équipe</button></div></div>';
    };
    return '<h2 class="titre-vue">Leaders à désigner</h2><p class="petit">Réservé au responsable pédagogique · ' + l.length + ' cours' + (leadTous ? ' sans leader' : ' (candidats, ou à moins de ' + (ld.delai + 7) + ' jours)') + '</p>' +
      (l.length ? l.map(carte).join('') : '<div class="vide">Aucun cours à désigner pour l\'instant.</div>') +
      (autres > 0 || leadTous ? '<div class="btns"><button class="btn lien" data-act="leadtous">' + (leadTous ? 'Seulement les cours proches ou avec candidats' : 'Voir aussi les ' + autres + ' autre(s) cours sans leader') + '</button></div>' : '') +
      '<h2 class="titre-vue" style="margin-top:18px">Cours à valider</h2>';
  }
  function panneauDesigner(n) {
    const c = trouverCours(n); if (!c) return;
    const cand = candDe(n), enc = (S.data.listes.encadrants || []), act = actifsNoms().filter(x => enc.indexOf(x) >= 0);
    const rang = x => cand.some(k => k.nom === x && k.choix === 'LEADER') ? 0 : estDispo(c.date, x) ? 1 : 2;
    const l = act.slice().sort((x, y) => rang(x) - rang(y) || x.localeCompare(y, 'fr'));
    const etat = x => { const k = cand.find(z => z.nom === x); return (k && k.choix === 'LEADER' ? '<span class="statut attente">candidat leader</span>' : '') + (appuisDe(c).indexOf(x) >= 0 ? '<span class="statut attente">en appui</span>' : '') +
      (estDispo(c.date, x) ? '<span class="statut valide">disponible</span>' : '<span class="statut brouillon">pas de réponse</span>') + (c.leader === x ? '<span class="statut valide">leader actuel</span>' : ''); };
    ouvrirPanneau('<h2>Désigner le leader</h2><div class="petit">' + esc(c.theme) + ' · ' + esc(c.tranche) + ' · ' + esc(dateLongue(c.date)) + '</div>' +
      '<p class="petit" style="margin-top:10px">Les candidats et les encadrants disponibles ce soir-là sont en premier.</p>' +
      '<div class="liste-des">' + l.map(x => '<div class="cand"><span class="av">' + esc(initiales(x)) + '</span><div class="qui">' + esc(x) + '<small>' + etat(x) + ' · ' + nbCoursSaison(x) + ' cours menés cette saison</small></div>' +
        (c.leader === x ? '' : '<button class="btn ' + (rang(x) < 2 ? 'vert' : 'contour') + '" data-act="leadvalider" data-n="' + n + '" data-nom="' + esc(x) + '">Désigner</button>') + '</div>').join('') + '</div>' +
      '<div class="btns"><button class="btn contour" data-act="fermer">Fermer</button></div>' +
      '<p class="petit">La personne reçoit une notification (et un e-mail si elle les a acceptés). Si elle n\'a pas indiqué qu\'elle est disponible, elle est invitée à le faire.</p>');
  }
  function panneauRelance(n) {
    const c = trouverCours(n); if (!c) return;
    const r = (LD().relance || {})[n] || { niveau: 0, tous: 0, le: '' }, niv = cyclesDe(c.tranche).join(', ');
    const recent = r.le && Date.now() - new Date(r.le).getTime() < 3 * 864e5;
    const msg = 'Le cours « ' + c.theme + ' » (' + c.tranche + ', ' + dateLongue(c.date) + ') cherche encore un leader. Si ce thème te plaît, positionne-toi dans le planning. Merci !';
    ouvrirPanneau('<h2>Relancer l\'équipe</h2><div class="petit">' + esc(c.theme) + ' · ' + esc(c.tranche) + ' · ' + esc(dateCourte(c.date)) + ' · ' + (candDe(n).length ? candDe(n).length + ' candidat(s)' : 'aucun candidat') + '</div>' +
      (recent ? '<div class="alerte" style="margin-top:10px">Déjà relancé ' + esc(quand(r.le)) + ' : une relance par cours tous les 3 jours au plus.</div>' : '') +
      '<div class="champ large" style="margin-top:10px"><label>Qui reçoit la relance ?</label>' +
      '<label class="radio-c on"><input type="radio" name="relC" value="niveau" checked data-act-change="relcible" data-nb="' + r.niveau + '"><span>Les encadrants qui suivent les ' + esc(niv) + '<small>' + r.niveau + ' personne(s)</small></span></label>' +
      '<label class="radio-c"><input type="radio" name="relC" value="tous" data-act-change="relcible" data-nb="' + r.tous + '"><span>Toute l\'équipe active<small>' + r.tous + ' personne(s), sauf ceux déjà candidats</small></span></label></div>' +
      '<div class="champ large" style="margin-top:10px"><label>Message</label><textarea id="relMsg" rows="4">' + esc(msg) + '</textarea></div>' +
      '<div class="info" style="margin-top:10px"><b>Ce qu\'ils reçoivent</b><br>• Une notification dans l\'appli : dans leur « À faire » à l\'Accueil, avec la pastille rouge, et un bouton qui ouvre directement le cours.<br>• Un e-mail, seulement pour ceux qui ont accepté les e-mails de l\'appli.<br>La notification disparaît dès qu\'un leader est désigné.</div>' +
      '<div class="btns"><button class="btn contour" data-act="fermer">Annuler</button><button class="btn principal" id="relOk" data-act="leadrelok" data-n="' + n + '"' + (recent ? ' disabled' : '') + '>Envoyer à ' + r.niveau + ' personne(s)</button></div>');
  }
  function panneauParamsLeaders() {
    const p = LD().params; if (!p) { toast('Paramètres pas encore chargés : actualise l\'appli.', true); return; }
    const noms = actifsNoms();
    ouvrirPanneau('<h2>Paramètres des leaders</h2><div class="petit">Réservé au responsable pédagogique</div>' +
      '<div class="bloc" style="margin-top:10px"><h3>Leader par défaut de chaque niveau</h3><p class="petit">Désigné tout seul quand un cours n\'a aucun candidat au délai ci-dessous. Choisis dans la liste des encadrants actifs, ou « Aucun ».</p>' +
      '<div class="champs">' + NIVX.map(n => '<div class="champ"><label>' + n + '</label><select id="ldef' + n + '">' + options(noms.concat(p.defauts[n] && noms.indexOf(p.defauts[n]) < 0 ? [p.defauts[n]] : []), p.defauts[n] || '', 'Aucun') + '</select></div>').join('') + '</div>' +
      '<p class="petit">Pour un cours de plusieurs niveaux, c\'est le leader par défaut du premier niveau qui est pris. « Aucun » : le cours t\'est signalé pour que tu désignes quelqu\'un.</p></div>' +
      '<div class="bloc"><h3>Délai avant le leader par défaut</h3><div class="pas-pas"><button data-act="ldelai" data-d="-1">−</button><b id="ldelai">' + p.delai + '</b><span>jours avant le cours</span><button data-act="ldelai" data-d="1">+</button></div>' +
      '<p class="petit">Entre 3 et 60 jours. Les candidatures restent ouvertes jusqu\'à ce délai.</p></div>' +
      '<div class="bloc"><div class="prete"><h3>Relance automatique</h3><button class="interr' + (p.relanceAuto ? ' on' : '') + '" id="lrel" data-act="interr" aria-label="Relance automatique"></button></div>' +
      '<p class="petit">7 jours avant le délai, si un cours n\'a encore aucun candidat, l\'équipe qui suit ce niveau reçoit la même relance que le bouton « Relancer l\'équipe ».</p></div>' +
      '<div class="bloc"><div class="prete"><h3>Leader par défaut seulement s\'il est disponible</h3><button class="interr' + (p.defautSiDispo ? ' on' : '') + '" id="ldispo" data-act="interr" aria-label="Seulement s\'il est disponible"></button></div>' +
      '<p class="petit">Désactivé : le leader par défaut est désigné et reçoit un message lui demandant d\'indiquer qu\'il est disponible. Activé : s\'il n\'est pas disponible, le cours t\'est signalé.</p></div>' +
      '<div class="bloc"><div class="prete"><h3>Prévenir l\'équipe d\'un nouveau soir</h3><button class="interr' + (p.prevenirSoir !== false ? ' on' : '') + '" id="lsoir" data-act="interr" aria-label="Prévenir d\'un nouveau soir"></button></div>' +
      '<p class="petit">Quand un soir de cours arrive au planning, chaque encadrant reçoit une notification pour donner sa disponibilité.</p></div>' +
      '<div class="bloc"><h3>Alerte : peu d\'encadrants</h3><div class="pas-pas"><button data-act="lpas" data-k="lseuil" data-min="1" data-max="15" data-d="-1">−</button><b id="lseuil">' + (p.alerteSeuil || 3) + '</b><span>encadrants au moins</span><button data-act="lpas" data-k="lseuil" data-min="1" data-max="15" data-d="1">+</button></div>' +
      '<div class="pas-pas"><button data-act="lpas" data-k="ljours" data-min="1" data-max="30" data-d="-1">−</button><b id="ljours">' + (p.alerteJours || 7) + '</b><span>jours avant le soir</span><button data-act="lpas" data-k="ljours" data-min="1" data-max="30" data-d="1">+</button></div>' +
      '<p class="petit">Tu reçois une notification et un e-mail s\'il y a moins d\'encadrants disponibles que ce nombre, à ce nombre de jours du soir.</p></div>' +
      '<div class="btns"><button class="btn principal" data-act="leadparamsok">Enregistrer</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
  }

  /* =====================================================================
   * v1.25 — ÉQUIPE DES COURS ET DISPONIBILITÉS
   *  • Autant d'encadrants « en appui » que nécessaire, même quand le cours a un leader.
   *  • Chaque soir de cours, chacun indique s'il est disponible (par défaut : pas de réponse = indisponible).
   *  • S'inscrire à un cours rend disponible ; le leader ne se rend pas indisponible seul (il prévient Alexis).
   * ===================================================================== */
  function appuisDe(c) { const l = (Array.isArray(c.appuis) ? c.appuis : [c.enc2, c.enc3]).filter(Boolean); return l.filter((x, i) => x !== c.leader && l.indexOf(x) === i); }
  function equipeDe(c) { return [c.leader].filter(Boolean).concat(appuisDe(c)); }
  const NIVC = { JSP1: 'n1', JSP2: 'n2', JSP3: 'n3', JSP4: 'n4' };
  function nivClasse(t) { const c = cyclesDe(t); return c.length === 1 ? NIVC[c[0]] || '' : c.length ? 'nm' : ''; }
  const dispos = () => LD().dispos || {};
  const estDispo = (d, nom) => (dispos()[d] || []).indexOf(nom) >= 0;
  /** v1.27 : « Pas dispo » est noté ; sans réponse, on ne sait pas. */
  const indispos = () => LD().indispos || {};
  const estIndispo = (d, nom) => (indispos()[d] || []).indexOf(nom) >= 0 && !presentsSoir(d).includes(nom);
  const etatDispo = (d, nom) => presentsSoir(d).indexOf(nom) >= 0 ? 'oui' : estIndispo(d, nom) ? 'non' : '';
  /** Encadrants dont on attend une réponse (code actif dans l'appli). */
  const encsAppli = () => LD().encs || ((S.data.listes || {}).encadrants || []);
  function etatsSoir(d) {
    const oui = presentsSoir(d), non = (indispos()[d] || []).filter(x => oui.indexOf(x) < 0);
    return { oui: oui, non: non, sans: encsAppli().filter(x => oui.indexOf(x) < 0 && non.indexOf(x) < 0) };
  }
  const jeSuisEncadrant = () => ((S.data.listes || {}).encadrants || []).indexOf(moi().nom) >= 0;
  const auPlanning = c => c && c.n && !c.cle && !c.envoi && c.date && (c.statut === ST.VAL || c.statut === ST.ATT);
  function coursDuSoir(d) { return coursAffiches().filter(c => c.date === d && auPlanning(c)); }
  function soirsAVenir() { const a = auj(); return [...new Set(coursAffiches().filter(c => c.date >= a && auPlanning(c)).map(c => c.date))].sort(); }
  function presentsSoir(d) { const s = new Set(dispos()[d] || []); coursDuSoir(d).forEach(c => equipeDe(c).forEach(x => s.add(x))); return [...s].sort((a, b) => a.localeCompare(b, 'fr')); }
  function dispoLocale(d, nom, oui) {
    const L = LD(); if (!L.dispos) L.dispos = {}; if (!L.indispos) L.indispos = {};
    const l = (L.dispos[d] || []).filter(x => x !== nom), n = (L.indispos[d] || []).filter(x => x !== nom);
    (oui ? l : n).push(nom); L.dispos[d] = l; L.indispos[d] = n;
  }
  const prenomInitiale = nom => { const p = String(nom || '').trim().split(/\s+/); return p.length < 2 ? p.join('') : p.slice(1).join(' ') + ' ' + p[0].charAt(0).toUpperCase() + '.'; };
  /** Ligne « équipe » d'une carte de cours. */
  function ligneEquipe(c) {
    const nom = moi().nom, ap = appuisDe(c), qui = x => x === nom ? '<b>toi</b>' : esc(prenomInitiale(x));
    if (!c.leader && !ap.length) return 'Aucun encadrant pour l\'instant';
    return (c.leader ? '<span class="lead-nom">★ ' + qui(c.leader) + '</span>' : '<span class="statut cherche">Leader à pourvoir</span>') +
      (ap.length ? ' · en appui : ' + (ap.length > 3 ? ap.slice(0, 3).map(qui).join(', ') + ' +' + (ap.length - 3) : ap.map(qui).join(', ')) : ' · personne en appui');
  }
  /** Sous la carte d'un cours qui a un leader : venir en appui, ou se retirer. */
  function zoneAppui(c, detail) {
    if (apercuU || !S.data.leaders || !auPlanning(c) || c.date < auj() || chercheLeader(c) || !jeSuisEncadrant()) return '';
    const nom = moi().nom, mien = appuisDe(c).indexOf(nom) >= 0;
    if (c.leader === nom) return estDispo(c.date, nom) ? (detail ? '<div class="lead-z ok"><span class="statut valide">★ Tu es leader de ce cours</span></div>' : '') :
      '<div class="lead-z alerte-dispo"><div class="meta"><b>Tu es leader de ce cours.</b> Indique que tu es disponible ce soir-là.</div><div class="lead-b"><button class="btn principal" data-act="dispo" data-d="' + c.date + '" data-v="1">Je suis disponible</button></div></div>';
    const b = mien ? '<span class="statut valide">Tu viens en appui</span><button class="btn lien" data-act="leadpos" data-n="' + c.n + '" data-c="">Me retirer</button>'
      : '<button class="btn contour" data-act="leadpos" data-n="' + c.n + '" data-c="APPUI">＋ Je viens en appui</button>';
    return '<div class="lead-z appui"><div class="lead-b">' + b + (aRole('PEDA') && detail ? '<button class="btn lien" data-act="leaddesigner" data-n="' + c.n + '">Changer le leader</button>' : '') + '</div></div>';
  }
  /** Équipe complète, dans le détail d'un cours. */
  function blocEquipe(c) {
    const ap = appuisDe(c), nom = moi().nom, ligne = (x, r) => '<div class="eq-l"><span class="av">' + esc(initiales(x)) + '</span><span class="qui">' + esc(x) + (x === nom ? ' (toi)' : '') + '</span>' + r +
      (c.date >= auj() ? { oui: '<span class="statut valide">disponible</span>', non: '<span class="statut revoir">pas dispo</span>', '': '<span class="statut brouillon">⏳ sans réponse</span>' }[etatDispo(c.date, x) || ''] : '') + '</div>';
    return '<div class="bloc equipe"><div class="bloc-tete"><h3>L\'équipe</h3><span class="petit">' + equipeDe(c).length + ' personne(s)</span></div>' +
      (c.leader ? ligne(c.leader, '<span class="statut attente">★ Leader</span>') : '<div class="petit">Pas encore de leader.</div>') + ap.map(x => ligne(x, '<span class="statut attente">En appui</span>')).join('') + '</div>';
  }
  /** v1.27 : qui est disponible ce soir-là, avec les noms (tous les encadrants le voient, dans le détail d'un cours). */
  function blocDisposSoir(c) {
    if (!S.data.leaders || !auPlanning(c) || c.date < auj()) return '';
    const E = etatsSoir(c.date), nom = moi().nom, ch = (l, cls) => l.map(x => '<span class="chip ' + cls + '">' + (x === nom ? 'toi' : esc(prenomInitiale(x))) + '</span>').join('');
    const nc = coursDuSoir(c.date).length;
    return '<div class="bloc ds-bloc"><div class="bloc-tete"><h3>Encadrants ce soir-là</h3><span class="petit">' + (nc > 1 ? nc + ' cours ce soir' : dFr(c.date)) + '</span></div>' +
      '<div class="ds-g"><div class="ds-t">✅ Dispo · ' + E.oui.length + '</div><div class="chips">' + (E.oui.length ? ch(E.oui, 'ds-oui') : '<span class="petit">Personne pour l\'instant.</span>') + '</div></div>' +
      (E.non.length ? '<div class="ds-g"><div class="ds-t">❌ Pas dispo · ' + E.non.length + '</div><div class="chips">' + ch(E.non, 'ds-non') + '</div></div>' : '') +
      (E.sans.length ? '<div class="ds-g"><div class="ds-t">⏳ Sans réponse · ' + E.sans.length + '</div><div class="chips">' + ch(E.sans, 'ds-sans') + '</div></div>' : '') + '</div>';
  }
  /** Bandeau d'un soir de cours dans le planning : mes disponibilités en un geste. */
  function barreSoir(d) {
    if (!S.data.leaders || !jeSuisEncadrant() || apercuU) return '';
    const nom = moi().nom, et = etatDispo(d, nom), on = et === 'oui', non = et === 'non', cs = coursDuSoir(d), n = presentsSoir(d).length; if (!cs.length) return '';
    const lead = cs.some(c => c.leader === nom), A = LD().alerte || { seuil: 3, jours: 7 }, peu = n < A.seuil && joursAvant(d) <= A.jours;
    return '<div class="soir' + (on ? ' on' : '') + '"><div class="soir-t"><b>' + esc(Maj(dateLongue(d))) + '</b><span>' + cs.length + ' cours · ' + n + ' encadrant' + (n > 1 ? 's' : '') + ' disponible' + (n > 1 ? 's' : '') +
      (peu ? ' · <span class="txt-rouge">il en faut ' + A.seuil + '</span>' : '') + (lead ? ' · tu es leader' : '') + (!et ? ' · <span class="dispo-att">⏳ tu n\'as pas répondu</span>' : '') + '</span></div>' +
      '<div class="dispo-sw' + (!et ? ' vide' : '') + '" role="group" aria-label="Ma disponibilité le ' + esc(dFr(d)) + '"><button class="' + (non ? 'on non' : '') + '" data-act="dispo" data-d="' + d + '" data-v="0" aria-pressed="' + non + '">Pas dispo</button>' +
      '<button class="' + (on ? 'on oui' : '') + '" data-act="dispo" data-d="' + d + '" data-v="1" aria-pressed="' + on + '">Dispo</button></div></div>';
  }
  function changerDispo(d, oui, confirme) {
    const nom = moi().nom, cs = coursDuSoir(d);
    if (oui) { dispoLocale(d, nom, true); ajouterOp('dispo.changer', { date: d, dispo: true }, 'Disponible le ' + dFr(d)); return; }
    if (estIndispo(d, nom)) return;
    const lead = cs.filter(c => c.leader === nom);
    if (lead.length) {
      ouvrirPanneau('<h2>Tu es leader ce soir-là</h2><div class="petit">' + esc(lead.map(c => c.tranche + ' · ' + c.theme).join(', ')) + ' · ' + esc(dateLongue(d)) + '</div>' +
        '<p>Le leader ne se retire pas seul : préviens Alexis, il désignera quelqu\'un d\'autre. Tu restes leader en attendant.</p>' +
        '<div class="champ large"><label for="prevMsg">Un mot pour Alexis (facultatif)</label><textarea id="prevMsg" rows="3" placeholder="Ex. : imprévu professionnel"></textarea></div>' +
        '<div class="btns"><button class="btn principal" data-act="dispoprevenir" data-d="' + d + '">Prévenir Alexis</button><button class="btn contour" data-act="fermer">Annuler</button></div>'); return;
    }
    const ap = cs.filter(c => appuisDe(c).indexOf(nom) >= 0);
    if (ap.length && !confirme) {
      ouvrirPanneau('<h2>Pas disponible le ' + esc(dFr(d)) + ' ?</h2><p>Tu es inscrit(e) en appui pour <b>' + esc(ap.map(c => c.theme).join(', ')) + '</b>. Tu en seras retiré(e).</p>' +
        '<div class="btns"><button class="btn principal" data-act="dispoconf" data-d="' + d + '">Oui, je ne suis pas disponible</button><button class="btn contour" data-act="fermer">Garder ma place</button></div>'); return;
    }
    dispoLocale(d, nom, false); ap.forEach(c => { const x = (S.data.cours || []).find(k => k.n === c.n); if (x) x.appuis = appuisDe(x).filter(k => k !== nom); });
    ajouterOp('dispo.changer', { date: d, dispo: false }, 'Pas disponible le ' + dFr(d));
  }
  /** Cours dont je suis leader sans avoir indiqué ma disponibilité (message bien visible à l'Accueil). */
  function leaderSansDispo() { if (!S.data.leaders) return []; const nom = moi().nom; return coursAffiches().filter(c => auPlanning(c) && c.date >= auj() && c.leader === nom && !estDispo(c.date, nom)).sort((a, b) => a.date.localeCompare(b.date)); }
  /** Soirs à venir (8 semaines) où je n'ai pas encore dit que j'étais disponible. */
  function soirsSansReponse() { if (!S.data.leaders || !jeSuisEncadrant()) return []; const lim = plusJours(auj(), 56), nom = moi().nom; return soirsAVenir().filter(d => d <= lim && !etatDispo(d, nom)); }
  function vueMesDispos() {
    const l = soirsAVenir().filter(d => d <= plusJours(auj(), 84));
    return '<p class="petit">Pour chaque soir, touche « Dispo » ou « Pas dispo » : Alexis voit qui vient, qui ne vient pas et qui n\'a pas encore répondu. T\'inscrire à un cours te rend disponible.</p>' +
      (l.length ? l.map(d => barreSoir(d) + '<div class="soir-cours">' + coursDuSoir(d).map(c => '<button class="mini-c" data-act="detail" data-n="' + c.n + '"><span class="niv-pt ' + nivClasse(c.tranche) + '"></span><b>' + esc(c.tranche) + '</b> ' + esc(c.theme) + '<small>' + ligneEquipe(c) + '</small></button>').join('') + '</div>').join('')
        : '<div class="vide">Aucun soir de cours au planning pour l\'instant.</div>');
  }
  /** Responsable pédagogique : les soirs à venir, qui est disponible, et ceux qui manquent d'encadrants. */
  function vueSoirs() {
    const A = LD().alerte || { seuil: 3, jours: 7 }, l = soirsAVenir().filter(d => d <= plusJours(auj(), 84));
    const moiN = moi().nom, rel = LD().relDispo || {}, ch = (l, cls) => l.map(x => '<span class="chip ' + cls + '">' + esc(prenomInitiale(x)) + '</span>').join('');
    return '<p class="petit">✅ Dispo = a dit « Dispo » ou est inscrit à un cours du soir · ❌ a dit « Pas dispo » · ⏳ n\'a pas encore répondu. Alerte sous ' + A.seuil + ' encadrants à ' + A.jours + ' jours, et dès que quelqu\'un se retire d\'un soir proche.</p>' +
      (l.length ? l.map(d => {
        const p = presentsSoir(d), peu = p.length < A.seuil, proche = joursAvant(d) <= A.jours;
        return '<div class="bloc soir-b' + (peu && proche ? ' alerte-b' : '') + '"><div class="bloc-tete"><h3>' + esc(Maj(dateLongue(d))) + '</h3><span class="statut ' + (peu ? (proche ? 'revoir' : 'attente') : 'valide') + '">' + p.length + ' disponible' + (p.length > 1 ? 's' : '') + '</span></div>' +
          coursDuSoir(d).map(c => '<button class="mini-c" data-act="detail" data-n="' + c.n + '"><span class="niv-pt ' + nivClasse(c.tranche) + '"></span><b>' + esc(c.tranche) + '</b> ' + esc(c.theme) + '<small>' + ligneEquipe(c) + '</small></button>').join('') +
          (() => {
            const E = etatsSoir(d), aRel = E.sans.filter(x => x !== moiN), dejaRel = rel[d] === auj();
            return '<div class="ds-g"><div class="ds-t">✅ Dispo · ' + E.oui.length + '</div><div class="chips">' + (E.oui.length ? ch(E.oui, 'ds-oui') : '<span class="petit">Personne pour l\'instant.</span>') + '</div></div>' +
              (E.non.length ? '<div class="ds-g"><div class="ds-t">❌ Pas dispo · ' + E.non.length + '</div><div class="chips">' + ch(E.non, 'ds-non') + '</div></div>' : '') +
              (E.sans.length ? '<div class="ds-g"><div class="ds-t">⏳ Sans réponse · ' + E.sans.length + '</div><div class="chips">' + ch(E.sans, 'ds-sans') + '</div>' +
                (aRel.length ? (dejaRel ? '<div class="petit ds-rel">🔔 Relancés aujourd\'hui</div>' : '<button class="btn contour petit-btn ds-rel" data-act="dispxrel" data-d="' + d + '">🔔 Relancer ' + (aRel.length > 1 ? 'les ' + aRel.length + ' sans réponse' : prenomInitiale(aRel[0])) + '</button>') : '') + '</div>'
                : '<div class="petit ds-ok">Tout le monde a répondu.</div>');
          })() + '</div>';
      }).join('') : '<div class="vide">Aucun soir de cours au planning.</div>') + blocSoirsPasses();
  }
  /** v1.27 : soirs passés, tels que la fiche de suivi les a constatés (pour le report des disponibilités dans GestJSP). */
  function blocSoirsPasses() {
    const P = LD().passes || {}, l = Object.keys(P).filter(d => d < auj() || P[d].fiche).sort().reverse(); if (!l.length) return '';
    const ch = (x, cls) => x.map(n => '<span class="chip ' + cls + '">' + esc(prenomInitiale(n)) + '</span>').join('');
    return '<h3 class="ds-passes">Soirs passés · pour GestJSP</h3><p class="petit">La fiche de suivi fait foi : les encadrants cochés présents sont notés disponibles, ceux qui s\'étaient dits disponibles sans être cochés passent « Pas dispo ».</p>' +
      l.map(d => { const x = P[d];
        return '<div class="bloc soir-b"><div class="bloc-tete"><h3>' + esc(Maj(dateLongue(d))) + '</h3><span class="statut ' + (x.fiche ? 'valide">📋 fiche ' + esc(x.niveaux.join(', ')) : 'attente">fiche non reçue') + '</span></div>' +
          '<div class="ds-g"><div class="ds-t">' + (x.fiche ? '✅ Présents' : '✅ Se disaient dispo') + ' · ' + x.oui.length + '</div><div class="chips">' + (x.oui.length ? ch(x.oui, 'ds-oui') : '<span class="petit">Personne.</span>') + '</div></div>' +
          (x.absents.length ? '<div class="ds-g"><div class="ds-t">⚠️ Dispo mais absents (corrigé) · ' + x.absents.length + '</div><div class="chips">' + ch(x.absents, 'ds-non') + '</div></div>' : '') + '</div>';
      }).join('');
  }

  /* ----- Utilisation de « Mes cours » (responsable pédagogique) ----- */
  function panneauUtilisation() {
    const s = saisonDe(auj()), a = auj(), preps = S.data.preps || [], idx = {}; preps.forEach(p => idx[p.n] = p);
    const cours = (S.data.cours || []).filter(c => c.statut === ST.VAL && c.leader && c.date && saisonDe(c.date) === s);
    const faits = cours.filter(c => c.date <= a), prepares = cours.filter(c => idx[c.n] && Object.values(idx[c.n].parties || {}).some(Boolean));
    const soirs = cours.filter(c => idx[c.n] && idx[c.n].modeCours).length, bilans = cours.filter(c => idx[c.n] && idx[c.n].bilan).length;
    const rep = cours.map(c => idx[c.n] && idx[c.n].aide).filter(Boolean), aide = rep.filter(x => x !== 'pas').length;
    const lead = {}; cours.forEach(c => { const x = lead[c.leader] = lead[c.leader] || { n: 0, p: 0, aide: [] }; x.n++; if (prepares.indexOf(c) >= 0) x.p++; if (idx[c.n] && idx[c.n].aide) x.aide.push(idx[c.n].aide); });
    const LIB = { beaucoup: 'Beaucoup', unpeu: 'Un peu', pas: 'Pas vraiment' };
    const majo = l => { if (!l.length) return '—'; const c = {}; l.forEach(x => c[x] = (c[x] || 0) + 1); return LIB[Object.keys(c).sort((x, y) => c[y] - c[x])[0]]; };
    const parts = [['deroule', 'Déroulé'], ['materiel', 'Matériel'], ['objectifs', 'Objectifs'], ['mode', 'Mode cours'], ['ressources', 'Ressources']].map(([k, lib]) => [lib, cours.filter(c => idx[c.n] && (k === 'mode' ? idx[c.n].modeCours : idx[c.n].parties && idx[c.n].parties[k])).length]);
    const max = Math.max(1, ...parts.map(x => x[1])), mode = LD().prepMode;
    ouvrirPanneau('<h2>Utilisation de « Mes cours »</h2><div class="petit">Saison ' + s + ' · visible par toi seul</div>' +
      '<div class="kpis4"><div><b>' + prepares.length + ' / ' + cours.length + '</b><span>cours préparés dans l\'appli</span></div><div><b>' + soirs + '</b><span>soirs en mode cours</span></div><div><b>' + bilans + ' / ' + faits.length + '</b><span>bilans remplis (cours passés)</span></div><div><b>' + (rep.length ? Math.round(100 * aide / rep.length) + ' %' : '—') + '</b><span>« ça m\'a aidé » (beaucoup ou un peu)</span></div></div>' +
      '<div class="bloc"><h3>Par leader</h3>' + (Object.keys(lead).length ? '<table class="tab-u"><tr><th>Leader</th><th>Cours</th><th>Préparés</th><th>Aidé ?</th></tr>' +
        Object.keys(lead).sort((x, y) => lead[y].n - lead[x].n).map(k => '<tr><td>' + esc(k) + '</td><td>' + lead[k].n + '</td><td>' + lead[k].p + '</td><td>' + majo(lead[k].aide) + '</td></tr>').join('') + '</table>' : '<p class="petit">Pas encore de cours avec leader cette saison.</p>') + '</div>' +
      '<div class="bloc"><h3>Ce que les leaders utilisent</h3>' + parts.map(([lib, n]) => '<div class="barre-u"><span>' + lib + '</span><div><span style="width:' + Math.round(100 * n / max) + '%"></span></div><b>' + n + '</b></div>').join('') +
      '<p class="petit">Nombre de cours où la partie a été remplie. Ce qui sert peu pourra être simplifié ou retiré.</p></div>' +
      '<div class="bloc"><h3>Préparation dans l\'appli</h3>' +
      '<label class="radio-c' + (mode !== 'demandee' ? ' on' : '') + '"><input type="radio" name="pmode" value="facultative"' + (mode !== 'demandee' ? ' checked' : '') + ' data-act-change="prepmode"><span>Facultative (aide)</span></label>' +
      '<label class="radio-c' + (mode === 'demandee' ? ' on' : '') + '"><input type="radio" name="pmode" value="demandee"' + (mode === 'demandee' ? ' checked' : '') + ' data-act-change="prepmode"><span>Demandée</span></label>' +
      '<p class="petit">« Demandée » : le leader reçoit un rappel à J-7 s\'il n\'a encore rien préparé, et le cours apparaît dans ton « À faire ». Tu changes d\'avis quand tu veux.</p></div>' +
      '<div class="btns"><button class="btn principal" data-act="fermer">Fermer</button></div>');
  }
  function blocLeadersProfil() {
    if (!aRole('PEDA') || !S.data.leaders) return '';
    return '<div class="bloc"><h3>🎯 Leaders de cours</h3><p class="petit">Leader par défaut de chaque niveau, délai, relance automatique, et l\'utilisation de l\'espace « Mes cours » par l\'équipe.</p>' +
      '<div class="btns"><button class="btn contour" data-act="leadparams">⚙️ Paramètres des leaders</button><button class="btn contour" data-act="mcutil">📊 Utilisation de Mes cours</button></div></div>';
  }

  /* =====================================================================
   * v1.17 — ESPACE « MES COURS » (préparer, mode cours le soir, bilan)
   * ===================================================================== */
  const METHODES = ['Exposé', 'Démonstration', 'Pratique', 'Jeu', 'Mise en situation', 'Évaluation', 'Autre'];
  const basculeEnc = () => apercuU ? '' : '<div class="bascule"><button class="' + (['mescours', 'evaluation', 'asso'].indexOf(S.espaceEnc) < 0 ? 'on' : '') + '" data-act="espenc" data-v="section">Section</button><button class="' + (S.espaceEnc === 'mescours' ? 'on' : '') + '" data-act="espenc" data-v="mescours">Mes cours</button>' +
    (evVisible() ? '<button class="' + (S.espaceEnc === 'evaluation' ? 'on' : '') + '" data-act="espenc" data-v="evaluation"' + (S.dataE && S.dataE.evalOuvert ? '' : ' title="Masqué pour les autres" aria-label="Évaluation (masqué pour les autres)"') + '>' + (S.dataE && S.dataE.evalOuvert ? '' : '🔒 ') + '<span class="bl">Évaluation</span><span class="bc">Éval.</span></button>' : '') +
    (assoVisible() ? '<button class="' + (S.espaceEnc === 'asso' ? 'on' : '') + '" data-act="espenc" data-v="asso">Asso</button>' : '') + '</div>';
  const monRole = c => c.leader === moi().nom ? 'leader' : appuisDe(c).indexOf(moi().nom) >= 0 ? 'appui' : '';
  const mesCoursMC = () => (S.data.cours || []).filter(c => c.n && c.date && c.statut === ST.VAL && monRole(c));
  const prepVide = () => ({ objectifs: '', lignes: [], sequences: [], materiel: [], docs: [], mot: '' });
  function prepEntree(n) { return (S.data.preps || []).find(p => p.n === n) || null; }
  function prepDe(n) {
    const l = S.prepLoc && S.prepLoc[n]; if (l) return l;
    const e = prepEntree(n); return e && e.prep ? { prep: Object.assign(prepVide(), JSON.parse(JSON.stringify(e.prep))), prete: !!e.prete } : null;
  }
  function prepEdit(n) { S.prepLoc = S.prepLoc || {}; if (!S.prepLoc[n]) S.prepLoc[n] = prepDe(n) || { prep: prepVide(), prete: false }; return S.prepLoc[n]; }
  function partiesDe(p) { return { objectifs: !!(p && (p.objectifs || (p.lignes || []).length)), deroule: !!(p && (p.sequences || []).length), materiel: !!(p && (p.materiel || []).length), ressources: !!(p && ((p.docs || []).length || p.mot)) }; }
  function prepSauver(n) {
    const x = prepEdit(n); x.t = Date.now(); sauver();
    const k = 'prep|' + n; clearTimeout(minAuto[k]); minAuto[k] = setTimeout(() => { delete minAuto[k]; prepEnvoyer(n); }, 2000);
    const e = document.getElementById('prepEtat'); if (e) e.innerHTML = etatAutoTexte('delai');
  }
  function prepEnvoyer(n) {
    const x = S.prepLoc && S.prepLoc[n]; if (!x || apercuU) return;
    const d = { n: n, prep: JSON.parse(JSON.stringify(x.prep)), prete: !!x.prete, t: x.t || Date.now() };
    const op = S.outbox.find(o => o.action === 'prep.enregistrer' && o.donnees.n === n && !enVol.has(o.cle) && !o.essais);
    if (op) { op.donnees = d; op.cree = new Date().toISOString(); }
    else S.outbox.push({ cle: uuid(), action: 'prep.enregistrer', donnees: d, libelle: 'Préparation du cours n° ' + n, module: 'planning', meta: { auto: 'prep' }, cree: new Date().toISOString() });
    sauver(); majEtat(); traiterFile();
  }
  function prepEnregistree(op) {
    const n = op.donnees.n, l = S.data.preps = S.data.preps || [];
    let e = l.find(p => p.n === n); if (!e) { e = { n: n }; l.push(e); }
    e.prep = op.donnees.prep; e.prete = op.donnees.prete; e.parties = partiesDe(op.donnees.prep); e.nbSeq = op.donnees.prep.sequences.length; e.nbMat = op.donnees.prep.materiel.length;
    const x = S.prepLoc && S.prepLoc[n]; if (x && (x.t || 0) <= op.donnees.t && !minAuto['prep|' + n]) delete S.prepLoc[n];
    const el = document.getElementById('prepEtat'); if (el) el.innerHTML = etatAutoTexte('ok');
  }
  function etatAutoTexte(a) { return a === 'delai' ? '<span class="statut attente">✎ enregistrement…</span>' : '<span class="statut valide">✓ enregistré</span>'; }
  function lignesTheme(c) {
    if (!S.dataE || !S.dataE.ref) return null;
    const L = liensLivret(), out = [];
    cyclesDe(c.tranche).forEach(niv => refNiveau(niv).forEach(it => { if ((L[it.id] ? L[it.id].themes : []).indexOf(c.theme) >= 0 && !out.some(x => x.id === it.id)) out.push(it); }));
    return out;
  }
  function plage(c) { const d = minutes(c.heure); return d == null ? '' : hhmm(d) .replace(':', 'h') + '–' + hhmm(d + Math.round((c.duree || 2) * 60)).replace(':', 'h'); }
  const dureeMin = m => m >= 60 ? Math.floor(m / 60) + ' h ' + pad(m % 60) : m + ' min';
  let mcPrepQ = '';

  function rendreMesCours() {
    const y = window.scrollY, v = S.mcVue = S.mcVue || 'avenir';
    const o = S.mcOuvert, c = o && (S.data.cours || []).find(x => x.n === o.n);
    if (o && !c) S.mcOuvert = null;
    let contenu;
    if (S.mcOuvert && c) contenu = o.m === 'soir' ? vueSoir(c) : o.m === 'bilan' ? vueBilan(c) : vuePrep(c);
    else contenu = v === 'soir' ? mcCeSoir() : v === 'preps' ? mcPreps() : v === 'passes' ? mcPasses() : mcAvenir();
    const ong = (id, ic, lib) => '<button data-act="mcvue" data-v="' + id + '" class="' + (v === id && !S.mcOuvert ? 'actif' : '') + '"><span class="ico">' + ic + '</span>' + lib + '</button>';
    app.innerHTML = '<div class="haut" id="haut">' + entete('Mes cours', moi().nom, basculeEnc(), 'mc') + '<button class="etat" id="etat" data-act="actualiser"></button></div>' +
      '<main>' + contenu + '</main><nav class="nav">' + ong('avenir', '📅', 'À venir') + ong('soir', '⏱️', 'Ce soir') + ong('preps', '📋', 'Préparations') + ong('passes', '🗂️', 'Passés') + '</nav>';
    window.scrollTo(0, y); majEtat(); majHaut(); majChrono();
  }
  function carteMC(c, bouton) {
    const d = dObj(c.date), r = monRole(c), e = prepEntree(c.n), p = prepDe(c.n), pa = partiesDe(p && p.prep), nb = Object.values(pa).filter(Boolean).length, j = joursAvant(c.date);
    const autres = equipeDe(c).filter(x => x !== moi().nom).map(prenomDe);
    return '<div class="carte-l"><div class="mc-c"><div class="mc-d"><small>' + JOURS[d.getDay()] + '</small><b>' + d.getDate() + '</b><small>' + MOISC[d.getMonth()] + '</small></div><div style="flex:1;min-width:0">' +
      '<div class="titre"><b>' + esc(c.theme) + '</b></div><div class="meta">' + esc(plage(c) || c.heure || '') + ' · ' + esc(c.tranche) + (j === 0 ? ' · <b>ce soir</b>' : j > 0 ? ' · dans ' + j + ' jour' + (j > 1 ? 's' : '') : '') + '</div>' +
      '<div class="ligne-haut" style="margin-top:4px"><span class="statut ' + (r === 'leader' ? 'valide' : 'attente') + '">' + (r === 'leader' ? 'Leader' : 'En appui') + '</span>' + (r === 'leader' ? (autres.length ? '<span class="petit">avec ' + esc(autres.join(', ')) + '</span>' : '') : '<span class="petit">leader : ' + esc(prenomDe(c.leader)) + '</span>') +
      ((p && p.prete) || (e && e.prete) ? '<span class="statut valide">✓ prête</span>' : '') + (e && e.bilan ? '<span class="statut brouillon">bilan fait</span>' : '') + '</div>' +
      (bouton !== false ? '<div class="mc-av"><span style="width:' + (25 * nb) + '%"></span></div><div class="petit">' + nb + ' / 4 préparé</div>' : '') + '</div></div>' +
      '<div class="lead-b">' + (bouton || '<button class="btn ' + (r === 'leader' ? 'principal' : 'contour') + '" data-act="mcprep" data-n="' + c.n + '">' + (r === 'leader' ? (nb ? 'Continuer' : 'Préparer') : 'Voir son déroulé') + '</button>') + '</div></div>';
  }
  function mcAvenir() {
    const a = auj(), l = mesCoursMC().filter(c => c.date >= a).sort((x, y) => (x.date + x.heure).localeCompare(y.date + y.heure));
    const mesNiv = moi().niveaux && moi().niveaux.length ? moi().niveaux : NIVX;
    const ch = coursAffiches().filter(c => chercheLeader(c) && cyclesDe(c.tranche).some(n => mesNiv.indexOf(n) >= 0)).length;
    return '<p class="petit">' + (l.length ? l.length + ' cours à venir' : 'Aucun cours à venir') + ' · une aide pour préparer, à utiliser selon tes besoins' + (LD().prepMode === 'demandee' ? ' (préparation demandée par le responsable pédagogique)' : '') + '.</p>' +
      (l.map(c => carteMC(c)).join('') || '<div class="vide">Tu n\'es leader ni en appui d\'aucun cours à venir.<br>Positionne-toi sur le planning !</div>') +
      (ch ? '<button class="todo orange" data-act="mccherche"><span class="todo-ic">🙋</span><span><b>' + ch + ' cours de tes niveaux</b> cherche' + (ch > 1 ? 'nt' : '') + ' un leader ›</span></button>' : '');
  }
  function mcCeSoir() {
    const a = auj(), l = mesCoursMC().filter(c => c.date === a);
    if (!l.length) { const pr = mesCoursMC().filter(c => c.date > a).sort((x, y) => x.date.localeCompare(y.date))[0]; return '<div class="vide">Pas de cours pour toi ce soir.' + (pr ? '<br>Prochain : ' + esc(pr.theme) + ', ' + esc(dateLongue(pr.date)) + '.' : '') + '</div>'; }
    return l.map(c => carteMC(c, '<button class="btn principal" data-act="mcsoir" data-n="' + c.n + '">⏱️ Mode cours</button><button class="btn contour" data-act="mcprep" data-n="' + c.n + '">Préparation</button>')).join('');
  }
  function mcPasses() {
    const a = auj(), l = mesCoursMC().filter(c => c.date < a).sort((x, y) => y.date.localeCompare(x.date)).slice(0, 40);
    return (l.map(c => { const e = prepEntree(c.n); return carteMC(c, (monRole(c) === 'leader' && !(e && e.bilan) ? '<button class="btn principal" data-act="mcbilan" data-n="' + c.n + '">Faire le bilan</button>' : '') + '<button class="btn contour" data-act="mcprep" data-n="' + c.n + '">' + (e && e.bilan ? 'Voir la préparation et le bilan' : 'Voir la préparation') + '</button>'); }).join('') ||
      '<div class="vide">Pas encore de cours passé comme leader ou en appui.</div>');
  }
  function mcPreps() {
    const q = mcPrepQ.trim().toLowerCase(), mien = new Set(mesCoursMC().map(c => c.n)), cours = {}; (S.data.cours || []).forEach(c => cours[c.n] = c);
    const l = (S.data.preps || []).filter(p => (p.nbSeq || p.nbMat || (p.parties && Object.values(p.parties).some(Boolean)))).filter(p => !q || (p.theme + ' ' + p.leader + ' ' + (p.niveaux || []).join(' ')).toLowerCase().indexOf(q) >= 0)
      .sort((x, y) => String((cours[y.n] || {}).date || '').localeCompare(String((cours[x.n] || {}).date || '')));
    const li = p => { const c = cours[p.n] || {}; return '<button class="todo info" data-act="mcvoirprep" data-n="' + p.n + '"><span class="todo-ic">📋</span><span><b>' + esc(p.theme) + '</b> <span class="badge">' + esc((p.niveaux || []).join('+')) + '</span><br><span class="petit">' +
      esc(p.leader || '') + (c.date ? ' · ' + esc(dateCourte(c.date)) : '') + ' · ' + (p.nbSeq || 0) + ' séquence(s) · ' + (p.nbMat || 0) + ' matériel' + (p.bilan ? ' · bilan fait' : '') + '</span></span></button>'; };
    const a = l.filter(p => mien.has(p.n)), b = l.filter(p => !mien.has(p.n));
    return '<div class="champ" style="margin-bottom:10px"><input type="search" data-mcq="1" placeholder="Chercher un thème, un leader, un niveau…" value="' + esc(mcPrepQ) + '"></div><div id="mcPrepRes">' +
      '<h2 class="titre-vue">Mes préparations</h2>' + (a.map(li).join('') || '<div class="vide">Aucune pour l\'instant.</div>') +
      '<h2 class="titre-vue" style="margin-top:16px">Préparations de l\'équipe</h2><p class="petit">Un futur leader du même thème peut reprendre une préparation : ouvre-la, puis « Copier dans un de mes cours ».</p>' + (b.map(li).join('') || '<div class="vide">Aucune pour l\'instant.</div>') + '</div>';
  }
  async function voirPrepAutre(n) {
    const e = prepEntree(n); let prep = e && e.prep;
    if (!prep) {
      if (!navigator.onLine) { toast('Il faut du réseau pour ouvrir cette préparation.', true); return; }
      try { const r = await appel('prep.lire', { n: n }); if (!r.ok) { toast(r.erreur, true); return; } prep = r.prep; } catch (er) { toast(er.message, true); return; }
    }
    const a = auj(), cibles = mesCoursMC().filter(c => c.date >= a && monRole(c) === 'leader' && c.n !== n);
    const p = Object.assign(prepVide(), prep);
    ouvrirPanneau('<h2>📋 ' + esc(e ? e.theme : '') + '</h2><div class="petit">' + esc(e ? e.leader : '') + '</div>' +
      (p.objectifs ? '<div class="bloc" style="margin-top:10px"><h3>Objectifs</h3><div style="white-space:pre-line">' + esc(p.objectifs) + '</div></div>' : '') +
      (p.sequences.length ? '<div class="bloc"><h3>Déroulé</h3>' + p.sequences.map(s => '<div class="seq-m"><span>' + esc(s.titre) + '</span><span>' + s.duree + ' min' + (s.methode ? ' · ' + esc(s.methode) : '') + '</span></div>').join('') + '</div>' : '') +
      (p.materiel.length ? '<div class="bloc"><h3>Matériel</h3>' + p.materiel.map(m => '<div class="seq-m"><span>' + esc(m.lib) + '</span><span>' + esc(m.lieu) + '</span></div>').join('') + '</div>' : '') +
      (p.docs.length ? '<div class="bloc"><h3>Documents</h3>' + p.docs.map(d => '<div class="seq-m"><a href="' + esc(d.url) + '" target="_blank" rel="noopener">' + esc(d.titre || d.url) + '</a></div>').join('') + '</div>' : '') +
      (cibles.length ? '<div class="champ" style="margin-top:10px"><label>Copier dans un de mes cours</label><select id="mcCible">' + options(cibles.map(c => ({ v: c.n, t: dateCourte(c.date) + ' · ' + c.tranche + ' · ' + c.theme }))) + '</select></div>' +
        '<div class="btns"><button class="btn principal" data-act="mccopier" data-n="' + n + '">Copier</button><button class="btn contour" data-act="fermer">Fermer</button></div><p class="petit">Copie les objectifs, le déroulé (sans les encadrants), le matériel et les documents. Ce qui est déjà dans ta préparation est remplacé.</p>'
        : '<div class="btns"><button class="btn contour" data-act="fermer">Fermer</button></div>'));
    mcCopie = p;
  }
  let mcCopie = null;

  /* ----- Préparer ----- */
  function vuePrep(c) {
    const x = prepDe(c.n) || { prep: prepVide(), prete: false }, p = x.prep, r = monRole(c), peda = aRole('PEDA'), lect = !r && !peda;
    const pa = partiesDe(p), equipe = equipeDe(c), dCours = Math.round((c.duree || 2) * 60), e = prepEntree(c.n);
    const ch = (k, lib, i) => '<a href="#prep' + i + '" class="' + (pa[k] ? 'ok' : '') + '">' + (pa[k] ? '✓ ' : '') + lib + '</a>';
    // 1. Objectifs
    const lt = lignesTheme(c);
    const obj = '<div class="bloc prep-s" id="prep1"><h3><span class="num">1</span>Objectifs</h3><div class="champ large"><textarea rows="3" data-pc="objectifs" placeholder="À la fin du cours, le JSP sait…">' + esc(p.objectifs || c.objectifs || '') + '</textarea></div>' +
      (c.objectifs ? '<p class="petit">Repris du planning. Tu peux le reformuler.</p>' : '') +
      (lt === null ? '' : '<div class="lignes-p"><div class="petit" style="margin-top:8px"><b>Lignes du livret visées</b></div>' + (lt.length ? lt.map(it => '<label><input type="checkbox" data-pc="ligne" value="' + esc(it.id) + '"' + (p.lignes.indexOf(it.id) >= 0 ? ' checked' : '') + '> <span>' + esc(it.lib) + '</span></label>').join('') : '<p class="petit">Aucune ligne du livret reliée à ce thème.</p>') + '</div>') + '</div>';
    // 2. Déroulé
    let t = minutes(c.heure); const tot = p.sequences.reduce((s, q) => s + (Number(q.duree) || 0), 0);
    const seqs = p.sequences.map((s, i) => { const h = t != null ? hhmm(t).replace(':', 'h') : ''; if (t != null) t += Number(s.duree) || 0;
      return '<div class="seq"><span class="h">' + h + '</span><div class="seq-c"><input data-pc="seq" data-i="' + i + '" data-k="titre" value="' + esc(s.titre) + '" placeholder="Séquence (ex. Accueil, appel, tenue)">' +
        '<div class="l2"><input type="number" min="0" max="300" step="5" data-pc="seq" data-i="' + i + '" data-k="duree" value="' + esc(s.duree || '') + '" placeholder="min">' +
        '<select data-pc="seq" data-i="' + i + '" data-k="methode">' + options(METHODES, s.methode, 'Méthode') + '</select><select data-pc="seq" data-i="' + i + '" data-k="enc">' + options(['Tous'].concat(equipe), s.enc, 'Qui ?') + '</select></div></div>' +
        '<div class="seq-x"><button data-act="mcseq" data-op="haut" data-i="' + i + '" aria-label="Monter">↑</button><button data-act="mcseq" data-op="suppr" data-i="' + i + '" aria-label="Retirer">✕</button></div></div>'; }).join('');
    const ecart = tot - dCours, totCls = !tot ? '' : Math.abs(ecart) <= 5 ? 'res-A' : ecart > 0 ? 'res-NA' : 'res-EVA';
    const der = '<div class="bloc prep-s" id="prep2"><h3><span class="num">2</span>Déroulé</h3>' + (seqs || '<p class="petit">Découpe ton cours en séquences : l\'heure de chacune se calcule toute seule.</p>') +
      '<div class="btns"><button class="btn contour" data-act="mcseq" data-op="ajout">＋ Ajouter une séquence</button></div>' +
      (tot ? '<div class="total ' + totCls + '"><span>Total ' + dureeMin(tot) + '</span><span>' + (Math.abs(ecart) <= 5 ? 'pile la durée du cours' : ecart > 0 ? dureeMin(ecart) + ' de plus que le cours (' + dureeMin(dCours) + ')' : 'reste ' + dureeMin(-ecart) + ' sur ' + dureeMin(dCours)) + '</span></div>' : '') +
      '<p class="petit">Partagé avec ' + (equipe.length > 1 ? 'l\'équipe du cours' : 'l\'encadrant en appui') + '. Le soir, le déroulé remplit les séquences de la fiche de suivi.</p></div>';
    // 3. Matériel
    const mat = '<div class="bloc prep-s" id="prep3"><h3><span class="num">3</span>Matériel</h3>' + p.materiel.map((m, i) => '<div class="mat-l"><input type="checkbox" data-pc="mat" data-i="' + i + '" data-k="ok"' + (m.ok ? ' checked' : '') + ' aria-label="Prêt">' +
      '<input data-pc="mat" data-i="' + i + '" data-k="lib" value="' + esc(m.lib) + '" placeholder="Quoi (ex. 8 casques F1)"><input data-pc="mat" data-i="' + i + '" data-k="lieu" value="' + esc(m.lieu) + '" placeholder="Où"><button data-act="mcmat" data-op="suppr" data-i="' + i + '" aria-label="Retirer">✕</button></div>').join('') +
      '<div class="btns"><button class="btn contour" data-act="mcmat" data-op="ajout">＋ Ajouter du matériel</button>' + (c.materiel && !p.materiel.length ? '<button class="btn contour" data-act="mcmat" data-op="planning">Reprendre le matériel du planning</button>' : '') + '</div>' +
      '<p class="petit">Coche ce qui est prêt. Repris dans le tableau matériel de la fiche de suivi.</p></div>';
    // 4. Ressources
    const Q = S.dataE && S.dataE.quiz, qk = Q ? Q.themes.filter(k => k.slice(k.indexOf('|') + 1) === c.theme) : [], nvQE = typeof mesNiveauxQE === 'function' ? mesNiveauxQE() : [];
    const nbCQ = S.dataE && S.dataE.carnetQuestions ? S.dataE.carnetQuestions.filter(q => q.portee === 'COURS' && q.date === c.date && q.niveaux.some(x => cyclesDe(c.tranche).indexOf(x) >= 0)).length : 0;
    const res = '<div class="bloc prep-s" id="prep4"><h3><span class="num">4</span>Ressources</h3>' +
      qk.map(k => { const niv = k.split('|')[0], nq = (Q.nb || {})[k] || (Q.questions || []).filter(q => q.niv === niv && q.theme === c.theme).length; return '<div class="res-l"><span>🧠 Quiz d\'entraînement « ' + esc(c.theme) + ' » <span class="petit">· ' + esc(niv === 'TOUS' ? 'tous' : niv) + ' · ' + nq + ' questions</span></span>' + (nvQE.indexOf(niv) >= 0 ? '<button class="btn lien" data-act="qemodif" data-niv="' + esc(niv) + '" data-th="' + esc(c.theme) + '">Modifier</button>' : '') + '</div>'; }).join('') +
      (!qk.length && nvQE.length ? '<div class="res-l"><span>🧠 Quiz d\'entraînement sur ce thème</span><button class="btn lien" data-act="mcquiz" data-n="' + c.n + '">＋ Créer</button></div>' : '') +
      (S.dataE && S.dataE.carnetQuestions && peutQuestionsCours(c) ? '<div class="res-l"><span>💭 Questions pour le carnet <span class="petit">· ' + nbCQ + '</span></span><button class="btn lien" data-act="cqcours" data-n="' + c.n + '">＋ Ajouter</button></div>' : '') +
      '<div class="petit" style="margin-top:10px"><b>Documents (Drive, vidéo…)</b></div>' + p.docs.map((d, i) => '<div class="doc-l"><input data-pc="doc" data-i="' + i + '" data-k="titre" value="' + esc(d.titre) + '" placeholder="Titre"><input type="url" data-pc="doc" data-i="' + i + '" data-k="url" value="' + esc(d.url) + '" placeholder="https://…"><button data-act="mcdoc" data-op="suppr" data-i="' + i + '" aria-label="Retirer">✕</button></div>').join('') +
      '<div class="btns"><button class="btn contour" data-act="mcdoc" data-op="ajout">＋ Lien</button></div>' +
      '<div class="champ large" style="margin-top:10px"><label>Mot pour l\'équipe du cours</label><textarea rows="2" data-pc="mot" placeholder="Rendez-vous 18h45 pour sortir le matériel…">' + esc(p.mot) + '</textarea></div></div>';
    const bil = e && e.bilanDetail ? '<div class="bloc"><h3>Bilan</h3>' + [['Ce qui a bien marché', 'ok'], ['À améliorer', 'ameliorer'], ['Points à revoir avec les JSP', 'revoir']].filter(z => e.bilanDetail[z[1]]).map(z => '<div class="petit"><b>' + z[0] + '</b></div><div style="white-space:pre-line;margin-bottom:6px">' + esc(e.bilanDetail[z[1]]) + '</div>').join('') + '</div>' : '';
    return '<button class="btn lien" data-act="mcfermer">‹ Mes cours</button>' +
      '<div class="bloc"><h2 style="margin:0">' + esc(c.theme) + '</h2><div class="petit">' + esc(Maj(dateCourte(c.date))) + ' · ' + esc(plage(c) || c.heure) + ' · ' + esc(c.tranche) + (c.lieu ? ' · ' + esc(c.lieu) : '') + '</div>' +
      '<div class="ligne-haut" style="margin-top:6px"><span class="statut valide">Leader : ' + esc(prenomDe(c.leader)) + '</span>' + appuisDe(c).map(z => '<span class="statut attente">Appui : ' + esc(prenomDe(z)) + '</span>').join('') + '<span id="prepEtat"></span></div>' +
      '<p class="petit">Enregistré au fur et à mesure. Rien n\'est obligatoire : remplis ce qui t\'aide.</p><div class="parts">' + ch('objectifs', 'Objectifs', 1) + ch('deroule', 'Déroulé', 2) + ch('materiel', 'Matériel', 3) + ch('ressources', 'Ressources', 4) + '</div></div>' +
      '<fieldset class="prep-fs' + (lect ? ' lecture-seule' : '') + '"' + (lect ? ' disabled' : '') + '>' + obj + der + mat + res + '</fieldset>' + bil +
      (lect ? '' : '<div class="bloc"><div class="prete"><div><b>Ma préparation est prête</b><div class="petit">Pour toi seul : rien n\'est envoyé pour relecture.</div></div><button class="interr' + (x.prete ? ' on' : '') + '" data-act="mcprete" data-n="' + c.n + '" aria-label="Ma préparation est prête"></button></div></div>') +
      '<div class="btns"><button class="btn contour" data-act="pdffiche" data-n="' + c.n + '">📄 Fiche de cours PDF</button><button class="btn principal" data-act="mcsoir" data-n="' + c.n + '">⏱️ Mode cours</button></div>';
  }
  /** Saisie dans la préparation : gardée sur l'appareil, envoyée 2 s après la dernière frappe, sans redessiner l'écran. */
  function majPrep(el, ev) {
    const o = S.mcOuvert; if (!o) return;
    const d = el.dataset, x = prepEdit(o.n), p = x.prep, i = Number(d.i);
    if (d.pc === 'objectifs' || d.pc === 'mot') p[d.pc] = el.value;
    else if (d.pc === 'ligne') { const k = p.lignes.indexOf(el.value); if (el.checked && k < 0) p.lignes.push(el.value); if (!el.checked && k >= 0) p.lignes.splice(k, 1); }
    else if (d.pc === 'seq' && p.sequences[i]) { p.sequences[i][d.k] = d.k === 'duree' ? Math.max(0, Math.min(300, Math.round(Number(el.value) || 0))) : el.value; if (d.k === 'duree' && ev.type === 'change') { prepSauver(o.n); rendre(); return; } }
    else if (d.pc === 'mat' && p.materiel[i]) p.materiel[i][d.k] = d.k === 'ok' ? el.checked : el.value;
    else if (d.pc === 'doc' && p.docs[i]) p.docs[i][d.k] = el.value.trim();
    prepSauver(o.n);
  }
  /** Le déroulé et le matériel préparés pré-remplissent la fiche de suivi du soir. */
  function prepPourFiche(date, niveau) {
    const lv = niveauxDe(niveau);
    return (S.data.cours || []).filter(c => c.date === date && c.statut === ST.VAL && cyclesDe(c.tranche).some(x => lv.indexOf(x) >= 0)).map(c => prepDe(c.n)).filter(Boolean).map(x => x.prep);
  }

  /* ----- Mode cours (le soir) : minuteur par séquence, retard sur le déroulé, accès aux présences, au livret, à la fiche ----- */
  let mcTimer = null;
  function soirEtat(n) { const s = S.mcSoir; return s && s.n === n ? s : null; }
  function vueSoir(c) {
    const x = prepDe(c.n), p = x ? x.prep : prepVide(), seqs = p.sequences, s = soirEtat(c.n), r = monRole(c);
    const tuile = (act, lib, sous) => '<button data-act="' + act + '" data-n="' + c.n + '"><b>' + lib + '</b><small>' + sous + '</small></button>';
    const nOk = p.materiel.filter(m => m.ok).length;
    const tuiles = '<div class="tuiles-mc">' + tuile('mcpres', '📋 Présences', 'appel du soir') + tuile('mclivret', '📘 Livret', 'lignes de ce cours') + tuile('mcfiche', '📝 Fiche de suivi', seqs.length ? 'déroulé déjà repris' : 'fiche du soir') +
      tuile('mcmatsoir', '🧰 Matériel', p.materiel.length ? nOk + ' / ' + p.materiel.length + ' prêts' : 'rien de noté') + '</div>' +
      (r === 'leader' ? '<p class="petit">Le soir de son cours, le leader a automatiquement les présences, le livret et la fiche de suivi de ce cours.</p>' : '');
    let corps;
    if (!seqs.length) corps = '<div class="alerte">Pas de déroulé préparé pour ce cours : le minuteur a besoin des séquences. <button class="btn lien" data-act="mcprep" data-n="' + c.n + '">Préparer le déroulé</button></div>';
    else if (!s) corps = '<div class="bloc">' + seqs.map((q, i) => '<div class="seq-m"><span>' + (i + 1) + '. ' + esc(q.titre) + '</span><span>' + q.duree + ' min</span></div>').join('') +
      '<div class="btns"><button class="btn principal" data-act="mcdemarrer" data-n="' + c.n + '">▶ Démarrer le cours</button></div></div>';
    else {
      const i = Math.min(s.i, seqs.length - 1), q = seqs[i];
      let h0 = minutes(c.heure); const debuts = []; seqs.forEach(z => { debuts.push(h0); if (h0 != null) h0 += Number(z.duree) || 0; });
      corps = '<div class="chrono"><div class="t" id="chrono">--:--</div><div class="sur">sur ' + (q.duree || 0) + ' min' + (s.pauseA ? ' · en pause' : '') + '</div></div>' +
        '<div class="seq-act"><div class="k">Séquence ' + (i + 1) + ' / ' + seqs.length + (debuts[i] != null ? ' · ' + hhmm(debuts[i]).replace(':', 'h') : '') + '</div><div class="ti">' + esc(q.titre) + '</div><div class="petit">' + esc([q.methode, q.enc].filter(Boolean).join(' · ')) + '</div>' +
        '<div class="btns">' + (i < seqs.length - 1 ? '<button class="btn principal" data-act="mcsuivant" data-n="' + c.n + '">Séquence suivante</button>' : '') + '<button class="btn contour" data-act="mcpause" data-n="' + c.n + '">' + (s.pauseA ? 'Reprendre' : 'Pause') + '</button></div></div>' +
        seqs.map((z, k) => k === i ? '' : '<div class="seq-m' + (k < i ? ' fait' : '') + '"><span>' + (debuts[k] != null ? hhmm(debuts[k]).replace(':', 'h') + ' · ' : '') + esc(z.titre) + (k < i ? ' ✓' : '') + '</span><span>' + z.duree + ' min</span></div>').join('') +
        '<div class="total" id="retard"></div>';
    }
    return '<button class="btn lien" data-act="mcprep" data-n="' + c.n + '">‹ Préparation</button><div class="bloc"><h2 style="margin:0">Ce soir · ' + esc(c.theme) + '</h2><div class="petit">' + esc(c.tranche) + ' · ' + esc(plage(c) || c.heure) + (r === 'leader' ? ' · tu es leader' : '') + '</div></div>' +
      corps + tuiles + '<div class="btns"><button class="btn vert" data-act="mcbilan" data-n="' + c.n + '">Terminer le cours et faire le bilan</button></div>';
  }
  function tempsSoir(s) { const now = s.pauseA || Date.now(); return { seq: now - s.debutSeq - (s.pauseSeq || 0), cours: now - s.debut - (s.pauseTot || 0) }; }
  function majChrono() {
    clearInterval(mcTimer); mcTimer = null;
    const o = S.mcOuvert; if (S.espaceEnc !== 'mescours' || !o || o.m !== 'soir' || !soirEtat(o.n)) return;
    const tic = () => {
      const s = soirEtat(o.n), el = document.getElementById('chrono'); if (!s || !el) { clearInterval(mcTimer); mcTimer = null; return; }
      const c = (S.data.cours || []).find(x => x.n === o.n), x = prepDe(o.n); if (!c || !x) return;
      const seqs = x.prep.sequences, i = Math.min(s.i, seqs.length - 1), t = tempsSoir(s), sec = Math.max(0, Math.floor(t.seq / 1000));
      el.textContent = pad(Math.floor(sec / 60)) + ':' + pad(sec % 60); el.classList.toggle('depasse', sec > (Number(seqs[i].duree) || 0) * 60);
      const prevu = seqs.slice(0, i).reduce((a, q) => a + (Number(q.duree) || 0), 0) * 60 + Math.min(sec, (Number(seqs[i].duree) || 0) * 60);
      const ec = Math.round((t.cours / 1000 - prevu) / 60), r = document.getElementById('retard');
      if (r) { r.className = 'total ' + (ec >= 3 ? 'res-EVA' : ec <= -3 ? 'res-A' : 'res-A'); r.textContent = ec >= 3 ? ec + ' min de retard sur le déroulé' : ec <= -3 ? (-ec) + ' min d\'avance sur le déroulé' : 'Dans les temps'; }
    };
    tic(); mcTimer = setInterval(tic, 1000);
  }
  /** Ouvre la soirée du cours (présences, livret ou fiche) sur le bon niveau. */
  function ouvrirSoireeCours(c, section) {
    const dt = c.date, niv = normaliserTranche(c.tranche);
    if (S.soiree && S.soiree.date !== dt && soireeOccupee() && !confirm('La soirée du ' + dateLongue(S.soiree.date) + ' contient des saisies non envoyées : la fermer pour ouvrir celle du ' + dateLongue(dt) + ' ?')) return;
    if (!S.soiree || S.soiree.date !== dt) { const pr = propositions(dt); const ong = (pr.niveaux.length ? pr.niveaux : [niv]).slice(0, MAX_ONGLETS).map(n => nouvelOnglet(dt, n)); S.soiree = { date: dt, onglets: ong, actif: ong[0].id }; }
    let o = S.soiree.onglets.find(x => niveauxDe(x.niveau).some(n => cyclesDe(c.tranche).indexOf(n) >= 0));
    if (!o && S.soiree.onglets.length < MAX_ONGLETS) { o = nouvelOnglet(dt, niv); S.soiree.onglets.push(o); }
    if (o) { S.soiree.actif = o.id; o.section = section; }
    S.espaceEnc = 'section'; vue = S.vue = 'soiree'; sousVue = 'soiree'; sauver(); rendre(); window.scrollTo(0, 0);
    toast('Pour revenir au mode cours : « Mes cours » en haut de l\'écran.');
  }

  /* ----- Bilan ----- */
  let mcAide = '';
  function vueBilan(c) {
    const s = soirEtat(c.n), x = prepDe(c.n), nbs = x ? x.prep.sequences.length : 0, e = prepEntree(c.n), b = (e && e.bilanDetail) || {};
    const prevu = x ? x.prep.sequences.reduce((a, q) => a + (Number(q.duree) || 0), 0) : 0, reel = s ? Math.round(tempsSoir(s).cours / 60000) : 0;
    if (!mcAide && e && e.aide) mcAide = e.aide;
    const ab = (v, lib) => '<button class="' + (mcAide === v ? 'on' : '') + '" data-act="mcaide" data-v="' + v + '">' + lib + '</button>';
    return '<button class="btn lien" data-act="' + (s ? 'mcsoir' : 'mcprep') + '" data-n="' + c.n + '">‹ ' + (s ? 'Mode cours' : 'Préparation') + '</button>' +
      '<div class="bloc"><h2 style="margin:0">Bilan · ' + esc(c.theme) + '</h2><div class="petit">' + esc(Maj(dateLongue(c.date))) + ' · ' + esc(c.tranche) + ' · ' + (LD().prepMode === 'demandee' ? 'demandé' : 'facultatif') + '</div>' +
      (s && nbs ? '<div class="total res-A" style="margin-top:8px"><span>' + Math.min(s.i + 1, nbs) + ' séquence(s) sur ' + nbs + ' · ' + dureeMin(reel) + '</span><span>prévu ' + dureeMin(prevu) + '</span></div>' : '') + '</div>' +
      '<div class="bloc"><div class="champ large"><label>Ce qui a bien marché</label><textarea id="bOk" rows="3">' + esc(b.ok || '') + '</textarea></div>' +
      '<div class="champ large" style="margin-top:8px"><label>À améliorer la prochaine fois</label><textarea id="bAm" rows="3">' + esc(b.ameliorer || '') + '</textarea></div>' +
      '<div class="champ large" style="margin-top:8px"><label>Points à revoir avec les JSP</label><textarea id="bRe" rows="3">' + esc(b.revoir || '') + '</textarea></div>' +
      '<p class="petit">Ces réponses remplissent « Points positifs », « Amélioration » et « Points à revoir » de la fiche de suivi de ce soir, si elles sont encore vides.</p></div>' +
      '<div class="bloc"><h3>L\'espace Mes cours t\'a-t-il aidé pour ce cours ?</h3><div class="aide3">' + ab('beaucoup', 'Beaucoup') + ab('unpeu', 'Un peu') + ab('pas', 'Pas vraiment') + '</div>' +
      '<p class="petit">Une question, une touche : ta réponse aide le responsable pédagogique à juger si cet outil est utile.</p></div>' +
      '<div class="btns"><button class="btn principal" data-act="mcbilanok" data-n="' + c.n + '">Enregistrer le bilan</button></div><p class="petit" style="text-align:center">La préparation est gardée : un futur leader du même thème pourra la reprendre.</p>';
  }
  function enregistrerBilan(c) {
    const v = id => (document.getElementById(id) || {}).value || '', s = soirEtat(c.n), x = prepDe(c.n);
    const bilan = { ok: v('bOk').trim(), ameliorer: v('bAm').trim(), revoir: v('bRe').trim(), minutes: s ? Math.round(tempsSoir(s).cours / 60000) : 0, faites: s ? s.i + 1 : 0, modeCours: !!s };
    // Fiche de suivi du soir ouverte sur l'appareil : on complète les rubriques encore vides
    if (S.soiree && S.soiree.date === c.date) {
      const o = S.soiree.onglets.find(z => !z.archive && niveauxDe(z.niveau).some(n => cyclesDe(c.tranche).indexOf(n) >= 0));
      if (o) { let m = false; [['pointsPositifs', bilan.ok], ['amelioration', bilan.ameliorer], ['pointsARevoir', bilan.revoir]].forEach(([k, t]) => { if (t && !String(o.f[k] || '').trim()) { o.f[k] = t; m = true; } }); if (m) planifierAuto('fiche', o); }
    }
    const e = prepEntree(c.n) || (S.data.preps = S.data.preps || [], S.data.preps.push({ n: c.n, theme: c.theme }), prepEntree(c.n));
    e.bilan = true; e.bilanDetail = bilan; e.aide = mcAide; e.modeCours = bilan.modeCours;
    if (S.mcSoir && S.mcSoir.n === c.n) S.mcSoir = null;
    S.mcOuvert = null; S.mcVue = 'passes'; const a = mcAide; mcAide = '';
    ajouterOp('prep.bilan', { n: c.n, bilan: bilan, aide: a }, 'Bilan du cours n° ' + c.n);
  }

  /** Actions de la v1.17. Renvoie true si l'action est traitée ici. */
  function agirMC(act, el) {
    if (agirV118(act, el)) return true;
    const n = el.getAttribute('data-n') ? Number(el.getAttribute('data-n')) : null, c = n ? (S.data && (S.data.cours || []).find(x => x.n === n)) : null;
    switch (act) {
      case 'theme': try { localStorage.setItem(CLE_THEME, el.getAttribute('data-v')); } catch (e) { } appliquerTheme(); if (S.mode === 'jsp' || apercu) rendreEspace(); else rendre(); return true;
      case 'nouveautes': voirNouveautes(); return true;
      case 'espenc': S.espaceEnc = el.getAttribute('data-v'); sauver(); viderAuto(); rendre(); window.scrollTo(0, 0); return true;
      case 'mcvue': S.mcVue = el.getAttribute('data-v'); S.mcOuvert = null; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'mcfermer': viderAuto(); S.mcOuvert = null; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'mcprep': fermerPanneau(); S.espaceEnc = 'mescours'; S.mcOuvert = { n: n, m: 'prep' }; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'mcsoir': S.mcOuvert = { n: n, m: 'soir' }; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'mcbilan': S.espaceEnc = 'mescours'; S.mcOuvert = { n: n, m: 'bilan' }; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'mcbilanok': if (c) enregistrerBilan(c); return true;
      case 'mcaide': mcAide = el.getAttribute('data-v'); document.querySelectorAll('.aide3 button').forEach(b => b.classList.toggle('on', b === el)); return true;
      case 'mcdemarrer': S.mcSoir = { n: n, i: 0, debut: Date.now(), debutSeq: Date.now(), pauseTot: 0, pauseSeq: 0, pauseA: null }; sauver(); rendre(); return true;
      case 'mcsuivant': { const s = soirEtat(n); if (!s) return true; if (s.pauseA) { s.pauseTot += Date.now() - s.pauseA; s.pauseA = null; } s.i++; s.debutSeq = Date.now(); s.pauseSeq = 0; sauver(); rendre(); return true; }
      case 'mcpause': { const s = soirEtat(n); if (!s) return true; if (s.pauseA) { const d = Date.now() - s.pauseA; s.pauseTot += d; s.pauseSeq += d; s.pauseA = null; } else s.pauseA = Date.now(); sauver(); rendre(); return true; }
      case 'mcpres': case 'mclivret': case 'mcfiche': if (c) ouvrirSoireeCours(c, act === 'mcpres' ? 'presences' : act === 'mclivret' ? 'livret' : 'fiche'); return true;
      case 'mcmatsoir': {
        const x = prepDe(n); if (!x || !x.prep.materiel.length) { toast('Aucun matériel noté dans la préparation.'); return true; }
        ouvrirPanneau('<h2>🧰 Matériel</h2>' + x.prep.materiel.map((m, i) => '<label class="cases" style="display:flex;gap:8px;padding:6px 0;border-top:1px solid var(--bord)"><input type="checkbox" data-pcm="' + i + '"' + (m.ok ? ' checked' : '') + '> ' + esc(m.lib) + (m.lieu ? ' <span class="petit">· ' + esc(m.lieu) + '</span>' : '') + '</label>').join('') +
          '<div class="btns"><button class="btn principal" data-act="fermermat">Fermer</button></div>');
        return true;
      }
      case 'fermermat': fermerPanneau(); rendre(); return true;
      case 'mcprete': { const x = prepEdit(n); x.prete = !x.prete; el.classList.toggle('on', x.prete); prepSauver(n); return true; }
      case 'mcseq': {
        const o = S.mcOuvert; if (!o) return true; const p = prepEdit(o.n).prep, i = Number(el.getAttribute('data-i')), op = el.getAttribute('data-op');
        if (op === 'ajout') { if (p.sequences.length >= 25) { toast('25 séquences au plus.', true); return true; } p.sequences.push({ titre: '', duree: 10, methode: '', enc: '' }); }
        if (op === 'suppr') p.sequences.splice(i, 1);
        if (op === 'haut' && i > 0) { const z = p.sequences[i]; p.sequences[i] = p.sequences[i - 1]; p.sequences[i - 1] = z; }
        prepSauver(o.n); rendre(); return true;
      }
      case 'mcmat': {
        const o = S.mcOuvert; if (!o) return true; const p = prepEdit(o.n).prep, op = el.getAttribute('data-op');
        if (op === 'ajout') p.materiel.push({ lib: '', lieu: '', ok: false });
        if (op === 'suppr') p.materiel.splice(Number(el.getAttribute('data-i')), 1);
        if (op === 'planning') { const cc = (S.data.cours || []).find(x => x.n === o.n); String(cc && cc.materiel || '').split(/\n|;|,(?![^(]*\))/).map(s => s.trim()).filter(Boolean).slice(0, 50).forEach(s => p.materiel.push({ lib: s.slice(0, 150), lieu: '', ok: false })); }
        prepSauver(o.n); rendre(); return true;
      }
      case 'mcdoc': {
        const o = S.mcOuvert; if (!o) return true; const p = prepEdit(o.n).prep, op = el.getAttribute('data-op');
        if (op === 'ajout') p.docs.push({ titre: '', url: '' }); if (op === 'suppr') p.docs.splice(Number(el.getAttribute('data-i')), 1);
        prepSauver(o.n); rendre(); return true;
      }
      case 'mcquiz': { const nv = mesNiveauxQE(); if (!nv.length || !c) return true; const niv = nv.find(v => cyclesDe(c.tranche).indexOf(v) >= 0) || nv[0];
        qeEdit = { niv: niv, theme: c.theme, ancienTheme: '', questions: [{ q: '', rep: ['', '', '', ''], bon: 0, expl: '', img: '', actif: true }] }; panneauQE(); return true; }
      case 'mccherche': S.espaceEnc = 'section'; vue = S.vue = 'planning'; S.filtres.cherche = true; S.filtres.niveau = 'Tous'; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'mcvoirprep': voirPrepAutre(n); return true;
      case 'mccopier': {
        const cible = Number((document.getElementById('mcCible') || {}).value); if (!cible || !mcCopie) return true;
        const x = prepEdit(cible); x.prep = Object.assign(prepVide(), JSON.parse(JSON.stringify(mcCopie))); x.prep.sequences.forEach(s => s.enc = ''); x.prep.materiel.forEach(m => m.ok = false); x.prep.lignes = []; x.prete = false;
        prepSauver(cible); fermerPanneau(); S.mcOuvert = { n: cible, m: 'prep' }; sauver(); rendre(); window.scrollTo(0, 0); toast('Préparation copiée : adapte-la à ton cours.'); return true;
      }
      case 'mcutil': panneauUtilisation(); return true;
      // Leaders
      case 'leadpos': positionner(n, el.getAttribute('data-c') || ''); return true;
      case 'leadvalider': { const nom = el.getAttribute('data-nom'); if (!confirm('Désigner ' + nom + ' comme leader de ce cours ?')) return true; designer(n, nom); return true; }
      case 'leaddesigner': panneauDesigner(n); return true;
      case 'leadselok': { const nom = (document.getElementById('leadSel') || {}).value; if (!nom) { toast('Choisis un encadrant.', true); return true; } designer(n, nom); return true; }
      case 'leadrelance': panneauRelance(n); return true;
      case 'leadrelok': {
        const cible = (document.querySelector('input[name=relC]:checked') || {}).value || 'niveau', msg = (document.getElementById('relMsg') || {}).value || '';
        const r = (LD().relance || {})[n]; if (r) r.le = new Date().toISOString();
        fermerPanneau(); ajouterOp('leader.relancer', { n: n, cible: cible, message: msg.trim() }, 'Relance de l\'équipe (n° ' + n + ')'); return true;
      }
      case 'leadtous': leadTous = !leadTous; rendre(); return true;
      case 'leadparams': panneauParamsLeaders(); return true;
      case 'ldelai': { const b = document.getElementById('ldelai'); if (b) b.textContent = Math.min(60, Math.max(3, Number(b.textContent) + Number(el.getAttribute('data-d')))); return true; }
      case 'interr': el.classList.toggle('on'); return true;
      case 'lpas': { const b = document.getElementById(el.getAttribute('data-k')); if (b) b.textContent = Math.min(Number(el.getAttribute('data-max')), Math.max(Number(el.getAttribute('data-min')), Number(b.textContent) + Number(el.getAttribute('data-d')))); return true; }
      case 'dispo': changerDispo(el.getAttribute('data-d'), el.getAttribute('data-v') === '1'); return true;
      case 'dispoprevenir': { const d = el.getAttribute('data-d'), m = ((document.getElementById('prevMsg') || {}).value || '').trim(); fermerPanneau(); ajouterOp('dispo.prevenir', { date: d, message: m }, 'Prévenir Alexis (' + dFr(d) + ')'); return true; }
      case 'dispooui': { const d = el.getAttribute('data-d'); fermerPanneau(); changerDispo(d, true); return true; }
      case 'dispxrel': { const d = el.getAttribute('data-d'), L = LD(); if (!L.relDispo) L.relDispo = {}; L.relDispo[d] = auj(); ajouterOp('dispo.relancer', { date: d }, 'Relance des disponibilités du ' + dFr(d)); rendre(); return true; }
      case 'dispoconf': { const d = el.getAttribute('data-d'); fermerPanneau(); changerDispo(d, false, true); return true; }
      case 'soirs': S.plusVue = 'soirs'; vue = S.vue = 'plus'; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'mesdispos': S.plusVue = 'dispos'; vue = S.vue = 'plus'; sauver(); rendre(); window.scrollTo(0, 0); return true;
      case 'leadparamsok': {
        const on = id => !!(document.getElementById(id) || { classList: { contains: () => false } }).classList.contains('on');
        const p = { defauts: {}, delai: Number((document.getElementById('ldelai') || {}).textContent) || 14, relanceAuto: on('lrel'), defautSiDispo: on('ldispo'), prevenirSoir: on('lsoir'),
          alerteSeuil: Number((document.getElementById('lseuil') || {}).textContent) || 3, alerteJours: Number((document.getElementById('ljours') || {}).textContent) || 7 };
        NIVX.forEach(v => p.defauts[v] = (document.getElementById('ldef' + v) || {}).value || '');
        if (S.data.leaders) { S.data.leaders.delai = p.delai; S.data.leaders.defauts = p.defauts; if (S.data.leaders.params) Object.assign(S.data.leaders.params, p); }
        fermerPanneau(); ajouterOp('leaders.parametres', { params: p }, 'Paramètres des leaders'); return true;
      }
    }
    return false;
  }
  function agirChangeMC(act, el) {
    if (act === 'relcible') { document.querySelectorAll('.radio-c').forEach(l => l.classList.toggle('on', l.contains(el))); const b = document.getElementById('relOk'); if (b) b.textContent = 'Envoyer à ' + el.getAttribute('data-nb') + ' personne(s)'; return true; }
    if (act === 'prepmode') {
      document.querySelectorAll('.radio-c').forEach(l => l.classList.toggle('on', l.contains(el)));
      if (S.data.leaders) { S.data.leaders.prepMode = el.value; if (S.data.leaders.params) S.data.leaders.params.prepMode = el.value; }
      ajouterOp('leaders.parametres', { params: { prepMode: el.value } }, 'Préparation dans l\'appli : ' + (el.value === 'demandee' ? 'demandée' : 'facultative')); return true;
    }
    return false;
  }


  /* =====================================================================
   * v1.18 — ACCUEIL REPLIABLE · FIL D'ACTIVITÉ · « CE QUI ME PRÉVIENT » · CONNEXIONS DES JSP · TEMPS DE CHARGEMENT
   * ===================================================================== */
  const CLE_REPLI = 'appliJSP.replie';
  function replis() { try { return JSON.parse(localStorage.getItem(CLE_REPLI) || '{}'); } catch (e) { return {}; } }
  /** Une partie de l'Accueil qui se replie ou se développe ; repliée, son nombre reste visible. Retenu sur l'appareil. */
  function secAccueil(k, titre, nb, contenu) {
    const r = !!replis()[k];
    return '<section class="sec-a"><button class="sec-t" data-act="replier" data-k="' + k + '" aria-expanded="' + !r + '"><span class="sec-titre">' + titre +
      (nb ? ' <span class="sec-n">' + nb + '</span>' : '') + '</span><span class="sec-l">' + (r ? 'Développer' : 'Replier') + '</span><span class="sec-f">' + (r ? '▾' : '▴') + '</span></button>' +
      (r ? '' : '<div class="sec-c">' + contenu + '</div>') + '</section>';
  }
  const actSuit = () => !apercuU && S.mode !== 'jsp' && (aRole('PEDA') || aRole('NIV'));
  const ACT_T = {
    quizsuivi: ['🎯', 'Quiz de suivi rendu', 'note obtenue', 1], quiz: ['🧠', 'Quiz d\'entraînement fait', 'score', 1], memo: ['📄', 'Fiche mémo ouverte', '', 1],
    carnet: ['✍️', 'Note de carnet écrite', '', 1], ressenti: ['💬', 'Ressenti sur le livret', '« Besoin d\'aide », « Pas encore sûr »', 1], tenue: ['🧥', 'Demande d\'échange de tenue', '', 1],
    connexion: ['👋', 'Connexion à l\'Espace', 'une par jour au plus', 1],
    presences: ['📋', 'Présences remplies', 'par niveau et par soir', 0], livret: ['📘', 'Livret évalué', '', 0], fiche: ['📝', 'Fiche de suivi remplie', '', 0],
    quizcree: ['🧠', 'Quiz créé ou modifié', 'entraînement ou suivi', 0], apc: ['🧩', 'APC créé ou mis à jour', '', 0], prep: ['🎯', 'Préparation « Mes cours »', 'prête, bilan fait', 0],
    cours: ['📅', 'Cours proposé au planning', '', 0]
  };
  const actIc = t => (ACT_T[t] || ['🔔'])[0];
  const actType = n => String(n && n.n || '').split('|')[0];
  const actLien = n => String(n && n.n || '').split('|').slice(1).join('|');
  function ouvrirLienAct(lien) {
    const m = String(lien || '').match(/^(jsp|cours):(.+)$/);
    if (m && m[1] === 'jsp' && niveauxSuivis().length && S.dataE && (S.dataE.jsp || []).some(j => j.id === m[2])) { vue = S.vue = 'jsp'; jspSel = m[2]; jspVue = 'fiche'; S.jspCycle = null; sauver(); rendre(); window.scrollTo(0, 0); return true; }
    if (m && m[1] === 'cours' && trouverCours(Number(m[2]))) { ouvrirDetail(Number(m[2])); return true; }
    return false;
  }

  /* ----- Fil d'activité ----- */
  let actF = { qui: 'tout', t: '' }, actCharge = false;
  async function chargerActivite(jours) {
    if (!navigator.onLine) { toast('Il faut du réseau pour mettre à jour l\'activité.', true); return; }
    actCharge = true; if (vue === 'activite') rendre();
    try { const r = await appel('activite.lire', { jours: jours || 30 }); if (r.ok) { S.act = { quand: new Date().toISOString(), jours: r.jours, liste: r.activite }; sauver(); } else toast(r.erreur, true); }
    catch (e) { toast(e.message, true); }
    actCharge = false; if (vue === 'activite') rendre();
  }
  function vueActivite() {
    const A = S.act, peda = aRole('PEDA');
    if (!A) { if (!actCharge) setTimeout(() => chargerActivite(30), 0); return '<button class="btn lien" data-act="vue" data-v="accueil">‹ Accueil</button><div class="vide">Chargement de l\'activité…</div>'; }
    let l = A.liste.filter(x => actF.qui === 'tout' || (actF.qui === 'jsp' ? x.jsp : !x.jsp)).filter(x => !actF.t || x.t === actF.t || (actF.t === 'quiz' && /^quiz/.test(x.t)));
    const nJ = A.liste.filter(x => x.jsp).length, nE = A.liste.length - nJ;
    const p = (k, v, lib) => '<button class="puce' + (actF[k] === v ? ' actif' : '') + '" data-act="actf" data-k="' + k + '" data-v="' + v + '">' + lib + '</button>';
    const types = [['quiz', 'Quiz'], ['memo', 'Fiches mémo'], ['carnet', 'Carnet'], ['ressenti', 'Ressenti'], ['tenue', 'Tenue'], ['connexion', 'Connexions']].concat(peda ? [['presences', 'Présences'], ['livret', 'Livret'], ['fiche', 'Fiche'], ['apc', 'APC'], ['prep', 'Mes cours']] : []);
    const jour = d => { const a = auj(), k = Utilities_jour(d); return k === a ? 'Aujourd\'hui' : k === plusJours(a, -1) ? 'Hier' : Maj(dateLongue(k)); };
    let cur = '', h = '';
    l.slice(0, 400).forEach(x => {
      const k = Utilities_jour(x.d); if (k !== cur) { if (cur) h += '</div>'; cur = k; h += '<div class="act-j">' + esc(jour(x.d)) + '</div><div class="bloc act-l">'; }
      const tx = esc(x.texte).replace(/^([^(]+?)( \(JSP[1-4]\))? (a |demande )/, '<b>$1</b>$2 $3');
      h += '<button class="act-i" data-act="actlien" data-l="' + esc(x.lien) + '"' + (x.lien ? '' : ' disabled') + '><span class="act-ic">' + actIc(x.t) + '</span><span class="act-tx">' + tx +
        '<span class="petit">' + esc(hhmmDe(x.d)) + ' · ' + (x.jsp ? 'Espace JSP' : 'Encadrant') + (x.moi ? ' · toi' : '') + '</span></span>' + (x.lien ? '<span class="act-f">›</span>' : '') + '</button>';
    });
    if (cur) h += '</div>';
    return '<button class="btn lien" data-act="vue" data-v="accueil">‹ Accueil</button><div class="ligne-haut" style="justify-content:space-between"><h2 class="titre-vue" style="margin:0">Activité</h2><button class="btn lien" data-act="actprefs">⚙️ Ce qui me prévient</button></div>' +
      '<p class="petit">' + (peda ? 'Toutes les actions des JSP et des encadrants' : 'Les actions des JSP de tes niveaux (' + esc(moi().niveaux.join(', ')) + ')') + ' · ' + A.jours + ' derniers jours · ' + (actCharge ? 'mise à jour…' : 'à jour ' + esc(quand(A.quand))) + '</p>' +
      '<div class="filtres">' + p('qui', 'tout', 'Tout · ' + A.liste.length) + p('qui', 'jsp', '🎓 JSP · ' + nJ) + (peda ? p('qui', 'enc', '👥 Encadrants · ' + nE) : '') + '</div>' +
      '<div class="filtres">' + p('t', '', 'Tous les types') + types.map(t => p('t', t[0], t[1])).join('') + '</div>' +
      (h || '<div class="vide">Rien pour ces filtres.</div>') +
      '<div class="btns">' + (A.jours < 90 ? '<button class="btn contour" data-act="actplus">Voir 90 jours</button>' : '') + '<button class="btn contour" data-act="actmaj"' + (actCharge ? ' disabled' : '') + '>Actualiser</button></div>' +
      '<p class="petit">Tout est gardé 90 jours. Seules les actions réglées sur 🔔 t\'envoient une notification.</p>';
  }
  function Utilities_jour(iso) { const d = new Date(iso); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function hhmmDe(iso) { const d = new Date(iso); return pad(d.getHours()) + 'h' + pad(d.getMinutes()); }

  /* ----- Ce qui me prévient ----- */
  let actPrefsLoc = null;
  function panneauActPrefs() {
    const peda = aRole('PEDA'), p = actPrefsLoc = Object.assign({}, S.data.actPrefs || {});
    const ligne = k => { const m = p[k] || 'notif', t = ACT_T[k];
      return '<div class="pref-l"><span class="pref-t">' + t[0] + ' ' + t[1] + (t[2] ? '<small>' + esc(t[2]) + '</small>' : '') + '</span><span class="seg" data-k="' + k + '">' +
        [['notif', '🔔'], ['fil', 'Fil'], ['non', '—']].map(([v, lib]) => '<button class="' + (m === v ? 'on' : '') + '" data-act="actpref" data-k="' + k + '" data-v="' + v + '" aria-label="' + (v === 'notif' ? 'Notification' : v === 'fil' ? 'Fil seulement' : 'Pas suivi') + '">' + lib + '</button>').join('') + '</span></div>'; };
    const J = Object.keys(ACT_T).filter(k => ACT_T[k][3]), E = Object.keys(ACT_T).filter(k => !ACT_T[k][3]);
    ouvrirPanneau('<h2>Ce qui me prévient</h2><p class="petit">🔔 notification (Accueil + pastille) · <b>Fil</b> : visible dans Activité, sans notification · <b>—</b> : pas suivi</p>' +
      (peda ? '' : '<div class="info">🎯 Tes niveaux : <b>' + esc(moi().niveaux.join(', ') || 'aucun') + '</b>. Tu es prévenu(e) de ce que font les JSP de tes niveaux.</div>') +
      '<div class="bloc" style="margin-top:10px"><h3>' + (peda ? 'JSP' : 'JSP de tes niveaux') + '</h3>' + J.map(ligne).join('') + '</div>' +
      (peda ? '<div class="bloc"><h3>Encadrants</h3>' + E.map(ligne).join('') + '</div>' : '') +
      '<p class="petit">' + (peda ? 'Responsable pédagogique : tout est en 🔔 au départ, pour tous les niveaux.' : 'Ce que font les encadrants reste visible par le responsable pédagogique seul.') + ' Tes propres actions ne te notifient jamais.</p>' +
      '<div class="btns"><button class="btn principal" data-act="actprefsok">Enregistrer</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
  }
  function blocActiviteProfil() {
    if (!actSuit()) return '';
    return '<div class="bloc"><h3>📰 Activité</h3><p class="petit">' + (aRole('PEDA') ? 'Ce que font les JSP et les encadrants' : 'Ce que font les JSP de tes niveaux') + ', et les actions qui te préviennent.</p>' +
      '<div class="btns"><button class="btn contour" data-act="vue" data-v="activite">📰 Voir l\'activité</button><button class="btn contour" data-act="actprefs">🔔 Ce qui me prévient</button></div></div>';
  }

  /* ----- Connexions des JSP (onglet JSP, responsable pédagogique) ----- */
  let cxNiv = 'Tous', cxTri = 'recents', cxCharge = false;
  async function chargerConnexions() {
    if (!navigator.onLine) { toast('Il faut du réseau pour voir les connexions.', true); return; }
    cxCharge = true; rendre();
    try { const r = await appel('jsp.connexions', null, 'eval'); if (r.ok) { S.cx = { quand: new Date().toISOString(), liste: r.connexions }; sauver(); } else toast(r.erreur, true); }
    catch (e) { toast(e.message, true); }
    cxCharge = false; rendre();
  }
  function vueConnexions() {
    if (!S.cx) { if (!cxCharge) setTimeout(chargerConnexions, 0); return '<div class="vide">Chargement des connexions…</div>'; }
    const L = S.cx.liste, now = Date.now(), age = x => x.derniere ? (now - new Date(x.derniere)) / 864e5 : Infinity;
    const semaine = L.filter(x => age(x) <= 7).length, absents = L.filter(x => x.derniere && age(x) > 10).length, jamais = L.filter(x => !x.derniere).length, sansCode = L.filter(x => !x.derniere && !x.code).length;
    let l = L.filter(x => cxNiv === 'Tous' || x.niveau === cxNiv);
    l = l.slice().sort(cxTri === 'moins' ? (a, b) => a.n30 - b.n30 || age(b) - age(a) : (a, b) => age(a) - age(b) || a.label.localeCompare(b.label));
    const q = x => { if (!x.derniere) return ['statut brouillon', x.code ? 'Jamais connecté' : 'Pas de code'];
      const d = new Date(x.derniere), j = Utilities_jour(x.derniere), a = auj(), h = hhmmDe(x.derniere), n = Math.floor(age(x));
      return [age(x) <= 7 ? 'statut valide' : 'statut attente', j === a ? 'Aujourd\'hui à ' + h : j === plusJours(a, -1) ? 'Hier à ' + h : n <= 7 ? Maj(JOURS[d.getDay()]) + ' ' + d.getDate() + ' ' + MOISC[d.getMonth()] + ' à ' + h : 'Il y a ' + n + ' jours']; };
    const p = (v, lib, k) => '<button class="puce' + ((k === 'tri' ? cxTri : cxNiv) === v ? ' actif' : '') + '" data-act="cxf" data-k="' + (k || 'niv') + '" data-v="' + v + '">' + lib + '</button>';
    return '<h2 class="titre-vue">Connexions à l\'Espace JSP</h2><p class="petit">Visible par toi seul · ' + (cxCharge ? 'mise à jour…' : 'à jour ' + esc(quand(S.cx.quand))) + ' · <button class="btn lien" data-act="cxmaj">Actualiser</button></p>' +
      '<div class="kpis3"><div><b>' + semaine + '<small> / ' + L.length + '</small></b><span>connectés cette semaine</span></div><div><b>' + absents + '</b><span>pas venus depuis 10 jours</span></div><div><b>' + jamais + '</b><span>jamais connectés' + (sansCode ? ' (dont ' + sansCode + ' sans code)' : '') + '</span></div></div>' +
      '<div class="filtres">' + ['Tous'].concat(NIVX).map(v => p(v, v)).join('') + '</div><div class="filtres">' + p('recents', 'Plus récents', 'tri') + p('moins', 'Moins actifs d\'abord', 'tri') + '</div>' +
      '<div class="bloc">' + (l.map(x => { const s = q(x);
        return '<button class="cx-l" data-act="jspfiche" data-id="' + esc(x.id) + '"><span class="av">' + esc(x.label.split(/\s+/).map(w => w.charAt(0)).join('').slice(0, 2).toUpperCase()) + '</span><span class="cx-q"><b>' + esc(x.label) + '</b> <span class="badge">' + esc(x.niveau) + '</span>' +
          '<small>' + (x.n30 ? x.n30 + ' jour' + (x.n30 > 1 ? 's' : '') + ' d\'ouverture sur 30' : 'Aucune ouverture sur 30 jours') + '</small><span class="frise">' + x.frise.map(v => '<i class="' + (v ? 'on' : '') + '"></i>').join('') + '</span></span><span class="' + s[0] + '">' + esc(s[1]) + '</span></button>'; }).join('') || '<div class="vide">Aucun JSP.</div>') + '</div>' +
      '<p class="petit">Un jour d\'ouverture = l\'Espace ouvert au moins une fois dans la journée. Les carrés montrent les 14 derniers jours (le plus récent à droite). Toucher un JSP ouvre sa fiche.</p>';
  }

  /* ----- Temps de chargement (mesurés à chaque synchro sur cet appareil) ----- */
  function notePerf(mod, t0, rep) { try { S.perf = S.perf || {}; S.perf[mod] = { total: Date.now() - t0, serveur: rep && typeof rep.ms === 'number' ? rep.ms : null, le: new Date().toISOString() }; } catch (e) { } }
  function blocPerf() {
    const P = S.perf; if (!P || !Object.keys(P).length) return '';
    const s = ms => (ms / 1000).toFixed(1).replace('.', ',') + ' s', mods = ['planning', 'eval', 'fiche', 'hab'].filter(m => P[m]);
    const tot = Math.max.apply(null, mods.map(m => P[m].total));
    return '<div class="bloc"><h3>⏱️ Temps de chargement</h3><p class="petit">Dernière synchro sur cet appareil' + (S.perfTotal ? ' · ' + s(S.perfTotal) + ' en tout' : '') + '</p>' +
      mods.map(m => '<div class="perf-l"><span>' + NOM_MODULE[m] + '</span><span><b>' + s(P[m].total) + '</b>' + (P[m].serveur != null ? ' <small>dont serveur ' + s(P[m].serveur) + '</small>' : '') + '</span></div>').join('') +
      '<p class="petit">Les modules sont interrogés en même temps : l\'attente totale est celle du plus lent (' + s(tot) + ').</p></div>';
  }

  function agirV118(act, el) {
    switch (act) {
      case 'replier': { const k = el.getAttribute('data-k'), r = replis(); r[k] = !r[k]; try { localStorage.setItem(CLE_REPLI, JSON.stringify(r)); } catch (e) { } rendre(); return true; }
      case 'activite': vue = S.vue = 'activite'; sauver(); rendre(); window.scrollTo(0, 0); chargerActivite(S.act ? S.act.jours : 30); return true;
      case 'actf': actF[el.getAttribute('data-k')] = el.getAttribute('data-v'); rendre(); return true;
      case 'actplus': chargerActivite(90); return true;
      case 'actmaj': chargerActivite(S.act ? S.act.jours : 30); return true;
      case 'actlien': ouvrirLienAct(el.getAttribute('data-l')); return true;
      case 'actprefs': panneauActPrefs(); return true;
      case 'actpref': { const k = el.getAttribute('data-k'), v = el.getAttribute('data-v'); actPrefsLoc[k] = v; el.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); return true; }
      case 'actprefsok': { S.data.actPrefs = Object.assign({}, actPrefsLoc); fermerPanneau(); ajouterOp('activite.prefs', { prefs: actPrefsLoc }, 'Réglages « Ce qui me prévient »'); return true; }
      case 'cxf': if (el.getAttribute('data-k') === 'tri') cxTri = el.getAttribute('data-v'); else cxNiv = el.getAttribute('data-v'); rendre(); return true;
      case 'cxmaj': chargerConnexions(); return true;
    }
    return false;
  }


  /* =====================================================================
   * v1.19 — BANQUE DE QUESTIONS : intégrer un import, relire et activer ; côté JSP, entraînement libre et erreurs
   * ===================================================================== */
  let qChargement = false;
  /** Côté JSP : les 10 questions sont tirées par le serveur au moment de jouer (thème, libre, erreurs). */
  async function tirerQuiz(mode, niv, theme) {
    const D = ED(); if (!D) return;
    if (!navigator.onLine) { toast('Il faut du réseau pour lancer un quiz.', true); return; }
    if (qChargement) return; qChargement = true;
    const b = document.querySelector('[data-act="' + (mode === 'theme' ? 'qgo' : mode === 'libre' ? 'qlibre' : 'qerreurs') + '"]'); if (b) { b.disabled = true; b.classList.add('charge'); }
    try {
      const r = await appel('espace.quiz.tirer', { mode: mode, niv: niv, theme: theme }, 'eval');
      if (!r.ok) { toast(r.erreur, true); return; }
      const nv = mode === 'libre' ? 'LIBRE' : mode === 'erreurs' ? 'ERREURS' : niv, th = mode === 'libre' ? 'Entraînement libre' : mode === 'erreurs' ? 'Revoir mes erreurs' : theme;
      quiz = { niv: nv, theme: th, mode: mode, i: 0, choix: null, rates: [], fini: false,
        qs: r.qs.map(q => { const rep = q.rep.map((t, k) => ({ t: t, ok: k === q.bon })).filter(x => String(x.t).trim()); return { id: q.id, q: q.q, img: q.img, expl: q.expl, th: q.theme, rep: rep.some(x => /toutes|aucune|les deux/i.test(x.t)) ? rep : melanger(rep) }; }) };
      rafraichirEspace(); if (!apercu) window.scrollTo(0, 0);
    } catch (e) { toast(e.message, true); }
    finally { qChargement = false; if (b) { b.disabled = false; b.classList.remove('charge'); } }
  }
  function blocsLibre(D) {
    const Q = D.quiz || {}, R = Q.res || {}, l = R['LIBRE|Entraînement libre'], nE = Q.nbErreurs || 0;
    if (!(Q.themes || []).length) return '';
    const niv = D.jsp.niveau, avant = NIVX.filter(n => NIVX.indexOf(n) <= NIVX.indexOf(niv));
    return '<button class="carte quiz-libre" data-act="qlibre"><span class="quiz-ic">🎲</span><div class="corps"><b>Entraînement libre</b><div class="petit">10 questions au hasard sur tout ce que tu as vu (' + esc(avant.join(', ')) + '). Les questions ratées reviennent plus souvent.' +
      (l ? ' · meilleur score ' + l.meilleur + '/' + l.sur : '') + '</div></div><span class="btn principal">C\'est parti !</span></button>' +
      (nE ? '<button class="carte quiz-c" data-act="qerreurs"><span class="quiz-ic">🔁</span><div class="corps"><b>Revoir mes erreurs</b><div class="petit">' + nE + ' question' + (nE > 1 ? 's' : '') + ' ratée' + (nE > 1 ? 's' : '') + ' à retravailler</div></div></button>' : '') +
      '<div class="mois">Par thème</div>';
  }

  /* ----- Responsable pédagogique : banque de questions ----- */
  let qrel = null;
  function blocBanque() {
    const B = S.dataE && S.dataE.quizBanque; if (!B) return '';
    const imp = B.import ? '<div class="bloc banque-imp"><div class="ligne-haut"><span style="font-size:28px">📥</span><div style="flex:1"><b>' + B.import.n + ' question' + (B.import.n > 1 ? 's' : '') + ' prête' + (B.import.n > 1 ? 's' : '') + ' à intégrer</b>' +
      '<div class="petit">Onglet « Import quiz » du Sheet du livret · ' + Object.keys(B.import.niveaux).sort().map(n => n + ' : ' + B.import.niveaux[n]).join(' · ') + ' · ' + B.import.themes + ' thème(s)</div></div></div>' +
      '<div class="btns"><button class="btn principal" data-act="qbimport">Intégrer les ' + B.import.n + ' questions</button></div>' +
      '<p class="petit">Elles arrivent « À relire » : aucun JSP ne les voit avant que tu les actives. Les questions déjà présentes (même texte) sont ignorées. L\'onglet d\'import est ensuite supprimé.</p></div>' : '';
    if (!B.themes.length) return imp;
    const l = B.themes.slice().sort((a, b) => (b.relire ? 1 : 0) - (a.relire ? 1 : 0) || a.niv.localeCompare(b.niv) || a.theme.localeCompare(b.theme, 'fr'));
    return imp + '<details class="bloc"' + (B.relire ? ' open' : '') + '><summary><b>📚 Banque de questions</b> · <span class="statut attente">' + B.relire + ' à relire</span> <span class="statut valide">' + B.actives + ' active(s)</span>' + (B.rejetees ? ' <span class="statut brouillon">' + B.rejetees + ' rejetée(s)</span>' : '') + '</summary>' +
      l.map(t => { const tot = t.relire + t.actives + t.rejetees || 1;
        return '<button class="qb-l" data-act="qbtheme" data-niv="' + esc(t.niv) + '" data-th="' + esc(t.theme) + '"><span class="qb-q"><b>' + esc(t.niv) + '</b> · ' + esc(t.theme) +
          '<small>' + [t.relire ? t.relire + ' à relire' : '', t.actives ? t.actives + ' active(s)' : '', t.rejetees ? t.rejetees + ' rejetée(s)' : ''].filter(String).join(' · ') + '</small>' +
          '<span class="mc-av"><span style="width:' + Math.round(100 * (t.actives + t.rejetees) / tot) + '%"></span></span></span><span class="act-f">›</span></button>'; }).join('') + '</details>';
  }
  async function ouvrirRelecture(niv, theme) {
    if (!navigator.onLine) { toast('Il faut du réseau pour relire les questions.', true); return; }
    qrel = { niv: niv, theme: theme, liste: null }; rendre(); window.scrollTo(0, 0);
    try { const r = await appel('quiz.relecture', { niv: niv, theme: theme }, 'eval'); if (r.ok) qrel.liste = r.questions; else { toast(r.erreur, true); qrel = null; } }
    catch (e) { toast(e.message, true); qrel = null; }
    rendre();
  }
  function vueRelecture() {
    const R = qrel, l = R.liste;
    const tete = '<button class="btn lien" data-act="qbretour">‹ Quiz d\'entraînement</button><h2 class="titre-vue">' + esc(R.niv) + ' · ' + esc(R.theme) + '</h2>';
    if (!l) return tete + '<div class="vide">Chargement des questions…</div>';
    const nr = l.filter(q => q.etat === 'relire').length, faites = l.length - nr;
    const carte = (q, i) => {
      const reps = q.rep.map((t, k) => t.trim() ? '<div class="qb-r' + (k === q.bon ? ' bon' : '') + '"><b>' + 'ABCD'.charAt(k) + '</b> ' + esc(t) + (k === q.bon ? ' ✓' : '') + '</div>' : '').join('');
      const et = { relire: ['attente', 'À relire'], active: ['valide', '✓ Activée'], rejetee: ['brouillon', '✕ Rejetée'], inactive: ['brouillon', 'Inactive'] }[q.etat];
      const b = q.etat === 'relire' ? '<button class="btn vert" data-act="qbact" data-id="' + esc(q.id) + '" data-s="active">✓ Activer</button><button class="btn contour" data-act="qbmodif" data-id="' + esc(q.id) + '">✏️ Modifier</button><button class="btn contour" data-act="qbact" data-id="' + esc(q.id) + '" data-s="rejetee">✕ Rejeter</button>'
        : q.etat === 'active' ? '<button class="btn contour" data-act="qbmodif" data-id="' + esc(q.id) + '">✏️ Modifier</button><button class="btn contour" data-act="qbact" data-id="' + esc(q.id) + '" data-s="rejetee">Retirer</button>'
        : '<button class="btn contour" data-act="qbact" data-id="' + esc(q.id) + '" data-s="relire">Remettre à relire</button>';
      return '<div class="bloc qb-c"><div class="ligne-haut"><span class="petit">Question ' + (i + 1) + ' / ' + l.length + (q.lid ? ' · ligne ' + esc(q.lid) : '') + '</span><span class="statut ' + et[0] + '">' + et[1] + '</span></div>' +
        '<h3 class="qb-t">' + texteBr(q.q) + '</h3>' + reps + (q.expl ? '<div class="qb-e">💡 ' + texteBr(q.expl) + '</div>' : '') + '<div class="lead-b">' + b + '</div></div>';
    };
    const ordre = l.map((q, i) => ({ q: q, i: i })).sort((a, b) => (a.q.etat === 'relire' ? 0 : 1) - (b.q.etat === 'relire' ? 0 : 1) || a.i - b.i);
    return tete + '<div class="bloc"><div class="ligne-haut" style="justify-content:space-between"><div style="flex:1"><b>' + faites + ' / ' + l.length + ' relue' + (faites > 1 ? 's' : '') + '</b><div class="mc-av"><span style="width:' + Math.round(100 * faites / (l.length || 1)) + '%"></span></div></div>' +
      (nr ? '<button class="btn principal" data-act="qbtous">Activer les ' + nr + ' restante' + (nr > 1 ? 's' : '') + '</button>' : '<span class="statut valide">Thème relu ✓</span>') + '</div>' +
      '<p class="petit">« Activer les restantes » ne touche que les questions encore à relire. Une question rejetée reste dans le Sheet, marquée « Rejetée », et ne reviendra pas à la prochaine intégration.</p></div>' +
      ordre.map(x => carte(x.q, x.i)).join('');
  }
  function panneauQB(id) {
    const q = qrel && qrel.liste && qrel.liste.find(x => x.id === id); if (!q) return;
    ouvrirPanneau('<h2>Modifier la question</h2><div class="petit">' + esc(qrel.niv) + ' · ' + esc(qrel.theme) + '</div><div class="champs" id="fQB">' +
      '<div class="champ large"><label>Question</label><textarea id="qbQ" rows="3">' + esc(q.q) + '</textarea></div>' +
      [0, 1, 2, 3].map(k => '<div class="champ large"><label><input type="radio" name="qbB" value="' + k + '"' + (k === q.bon ? ' checked' : '') + '> Réponse ' + 'ABCD'.charAt(k) + (k === q.bon ? ' (bonne)' : '') + '</label><input id="qbR' + k + '" value="' + esc(q.rep[k] || '') + '"></div>').join('') +
      '<div class="champ large"><label>Explication</label><textarea id="qbE" rows="2">' + esc(q.expl) + '</textarea></div></div>' +
      '<p class="petit">Coche la bonne réponse. Les réponses sont mélangées pour les JSP.</p>' +
      '<div class="btns"><button class="btn vert" data-act="qbmodifok" data-id="' + esc(id) + '" data-a="1">Enregistrer et activer</button><button class="btn contour" data-act="qbmodifok" data-id="' + esc(id) + '">Enregistrer</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
  }
  function majBanqueLocale(ids, etat) {
    const B = S.dataE && S.dataE.quizBanque; if (!B || !qrel) return;
    const t = B.themes.find(x => x.niv === qrel.niv && x.theme === qrel.theme); if (!t) return;
    const l = qrel.liste || []; t.relire = l.filter(q => q.etat === 'relire').length; t.actives = l.filter(q => q.etat === 'active').length; t.rejetees = l.filter(q => q.etat === 'rejetee').length;
    B.relire = B.themes.reduce((a, x) => a + x.relire, 0); B.actives = B.themes.reduce((a, x) => a + x.actives, 0); B.rejetees = B.themes.reduce((a, x) => a + x.rejetees, 0);
  }
  function agirV119(act, el) {
    switch (act) {
      case 'qgo': tirerQuiz('theme', el.getAttribute('data-niv'), el.getAttribute('data-th')); return true;
      case 'qlibre': tirerQuiz('libre'); return true;
      case 'qerreurs': tirerQuiz('erreurs'); return true;
    }
    if (!S.dataE) return false;
    switch (act) {
      case 'qbimport': {
        const B = S.dataE.quizBanque; if (!B || !B.import) return true;
        if (!confirm('Intégrer ' + B.import.n + ' questions « À relire » dans les quiz d\'entraînement ?')) return true;
        B.import = null; ajouterOp('quiz.importer', {}, 'Intégration des questions importées', 'eval'); return true;
      }
      case 'qbtheme': ouvrirRelecture(el.getAttribute('data-niv'), el.getAttribute('data-th')); return true;
      case 'qbretour': qrel = null; rendre(); window.scrollTo(0, 0); return true;
      case 'qbact': {
        const id = el.getAttribute('data-id'), s = el.getAttribute('data-s'), q = qrel && qrel.liste.find(x => x.id === id); if (!q) return true;
        q.etat = s; majBanqueLocale(); rendre();
        ajouterOp('quiz.statut', { ids: [id], statut: s }, (s === 'active' ? 'Activation' : s === 'rejetee' ? 'Rejet' : 'Remise à relire') + ' d\'une question (' + qrel.theme + ')', 'eval'); return true;
      }
      case 'qbtous': {
        const l = qrel.liste.filter(q => q.etat === 'relire'); if (!l.length) return true;
        if (!confirm('Activer les ' + l.length + ' questions encore à relire de « ' + qrel.theme + ' » ?')) return true;
        l.forEach(q => { if (q.rep.filter(r => String(r).trim()).length >= 2 && q.bon >= 0 && String(q.rep[q.bon] || '').trim()) q.etat = 'active'; }); majBanqueLocale(); rendre();
        ajouterOp('quiz.statut', { niv: qrel.niv, theme: qrel.theme, tous: true, statut: 'active' }, 'Activation du thème « ' + qrel.theme + ' »', 'eval'); return true;
      }
      case 'qbmodif': panneauQB(el.getAttribute('data-id')); return true;
      case 'qbmodifok': {
        const id = el.getAttribute('data-id'), q = qrel && qrel.liste.find(x => x.id === id); if (!q) return true;
        const v = i => (document.getElementById(i) || {}).value || '', rep = [0, 1, 2, 3].map(k => v('qbR' + k).trim()), b = Number((document.querySelector('input[name=qbB]:checked') || {}).value);
        if (!v('qbQ').trim()) { toast('Le texte de la question est vide.', true); return true; }
        if (rep.filter(String).length < 2) { toast('Il faut au moins 2 réponses.', true); return true; }
        if (!(b >= 0 && rep[b])) { toast('Coche la bonne réponse.', true); return true; }
        const activer = el.getAttribute('data-a') === '1';
        Object.assign(q, { q: v('qbQ').trim(), rep: rep, bon: b, expl: v('qbE').trim() }); if (activer) q.etat = 'active';
        majBanqueLocale(); fermerPanneau(); rendre();
        ajouterOp('quiz.question', { id: id, q: q.q, rep: rep, bon: b, expl: q.expl, activer: activer }, 'Question modifiée (' + qrel.theme + ')', 'eval'); return true;
      }
      case 'qemodif': {
        const niv = el.getAttribute('data-niv'), th = el.getAttribute('data-th');
        if (!(S.dataE.quizEdition || []).some(q => q.niv === niv && q.theme === th)) { toast('Ce quiz n\'est pas modifiable par toi.', true); return true; }
        if (!navigator.onLine) { toast('Il faut du réseau pour ouvrir ce quiz.', true); return true; }
        appel('quiz.theme', { niv: niv, theme: th }, 'eval').then(r => {
          if (!r.ok) { toast(r.erreur, true); return; }
          qeEdit = { niv: niv, theme: th, ancienTheme: th, questions: r.questions.map(q => ({ id: q.id, q: q.q, rep: q.rep.concat(['', '', '', '']).slice(0, 4), bon: q.bon, expl: q.expl, img: q.img, actif: q.actif })) };
          if (!qeEdit.questions.length) qeEdit.questions.push({ q: '', rep: ['', '', '', ''], bon: 0, expl: '', img: '', actif: true });
          panneauQE();
        }, e => toast(e.message, true));
        return true;
      }
    }
    return false;
  }

  function ouvrirPanneau(html) {
    document.documentElement.classList.add('panneau-ouvert');
    couche.innerHTML = '<div class="voile" data-act="fermervoile"><div class="panneau" role="dialog">' +
      '<button class="fermer" data-act="fermer" aria-label="Fermer">✕</button>' + html + '</div></div>';
  }
  function fermerPanneau() { couche.innerHTML = ''; document.documentElement.classList.remove('panneau-ouvert'); }
  /** v1.16 : la vue d'un JSP prend tout l'écran, comme « Voir comme » pour un encadrant (bandeau violet, « Quitter »). */
  function afficherApercu() { couche.innerHTML = ''; document.documentElement.classList.remove('panneau-ouvert'); rendre(); window.scrollTo(0, 0); }
  function trouverCours(n, cle) { return coursAffiches().find(c => (n && c.n === Number(n)) || (cle && c.cle === cle)); }

  function ouvrirDetail(n, cle) {
    const c = trouverCours(n, cle);
    if (!c) { toast('Ce cours n\'existe plus.', true); return; }
    const dr = S.data.droits, h = [];
    const ligne = (k, v) => v ? '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>' : '';
    if (c.cle) h.push('<button class="btn contour" data-act="annulerenvoi" data-cle="' + esc(c.cle) + '">Annuler cet envoi</button>');
    else if (!c.envoi) {
      if (dr.proposer) h.push('<button class="btn contour" data-act="modifier" data-n="' + c.n + '">Modifier</button>');
      if (dr.proposer && (c.statut === ST.BROU || c.statut === ST.REV)) h.push('<button class="btn principal" data-act="soumettre" data-n="' + c.n + '">Envoyer en validation</button>');
      if (dr.valider && c.statut !== ST.VAL) h.push('<button class="btn vert" data-act="valider1" data-n="' + c.n + '">Valider</button>');
      if (dr.valider && c.statut !== ST.REV) h.push('<button class="btn contour" data-act="revoir1" data-n="' + c.n + '">À revoir…</button>');
      if (dr.proposer && c.statut !== ST.VAL) h.push('<button class="btn contour" data-act="supprimer" data-n="' + c.n + '">Supprimer</button>');
    }
    ouvrirPanneau('<div class="detail"><span class="badge">' + esc(c.tranche) + '</span> <span class="statut ' + classeStatut(c.statut) + '">' + esc(libStatut(c.statut)) + '</span>' +
      '<h2 style="margin-top:8px">' + esc(c.theme) + '</h2><div class="petit">' + esc(dateLongue(c.date)) + (c.heure ? ' · ' + esc(c.heure) : '') + ' · ' + duree(c.duree) + (c.n ? ' · n° ' + c.n : '') + '</div>' +
      (c.envoi ? '<div class="alerte" style="margin-top:10px">⏳ ' + esc(c.envoi) + '</div>' : '') +
      (c.duree == null && c.n ? '<div class="alerte rouge" style="margin-top:10px">Durée illisible dans le Sheet (« ' + esc(c.dureeInvalide) + ' »). À corriger avant validation.</div>' : '') +
      '<dl>' + ligne('Lieu', c.lieu) + '' + ligne('JSP du jour', c.jspJour) +
      ligne('UV', c.uv) + ligne('Objectifs', c.objectifs) + ligne('Matériel', c.materiel) + ligne('Justification', c.justification) +
      ligne('Commentaires', c.commentaire) + (c.valideLe ? ligne('Validé le', quand(c.valideLe)) : '') + '</dl>' +
      blocEquipe(c) + blocDisposSoir(c) +
      (h.length ? '<div class="btns">' + h.join('') + '</div>' : '') +
      zoneLeader(c) + zoneAppui(c, true) +
      (c.n && !c.envoi && c.statut === ST.VAL && (monRole(c) || aRole('PEDA')) && c.leader ? '<div class="btns"><button class="btn contour" data-act="mcprep" data-n="' + c.n + '">📋 ' + (monRole(c) === 'leader' ? 'Préparer ce cours' : 'Voir la préparation') + '</button></div>' : '') +
      blocJspJour(c) +
      (c.n && !c.envoi ? '<div class="btns"><button class="btn contour" data-act="pdffiche" data-n="' + c.n + '">📄 Fiche de cours (PDF)</button>' +
        (S.dataE && S.dataE.carnetQuestions && peutQuestionsCours(c) ? '<button class="btn contour" data-act="cqcours" data-n="' + c.n + '">💭 Questions pour le carnet (' +
          S.dataE.carnetQuestions.filter(q => q.portee === 'COURS' && q.date === c.date && q.niveaux.some(x => cyclesDe(c.tranche).indexOf(x) >= 0)).length + ')</button>' : '') + '</div>' : '') + '</div>');
  }
  /** Choix du JSP du jour (responsable pédagogique, planning, responsables du niveau). Ne change pas le statut du cours. */
  function peutJspJour(c) { return c.n && !c.cle && c.date && (aRole('PEDA') || aRole('PLAN') || (aRole('NIV') && (S.data.cours || []).some(x => x.date === c.date && cyclesDe(x.tranche).some(n => (moi().niveaux || []).indexOf(n) >= 0)))); }
  function blocJspJour(c) {
    if (!peutJspJour(c) || !S.dataE || !S.dataE.jsp) return '';
    const l = jspsDuJour(c.jspJour), nb = (S.data.cours || []).filter(x => x.date === c.date).length;
    return '<div class="jj"><label>🎖️ JSP du jour de la soirée du ' + esc(dFr(c.date)) + '</label><div class="jj-l"><select id="jjSel">' + options(l, c.jspJour || '', '— Pas encore choisi —') + '</select>' +
      '<button class="btn contour" data-act="jspjour" data-n="' + c.n + '">Enregistrer</button></div><div class="petit">Un seul pour toute la soirée, quel que soit son niveau' + (nb > 1 ? ' : il s\'affiche sur les ' + nb + ' cours du ' + esc(dFr(c.date)) : '') + '. Visible par tous les encadrants et par les JSP, repris dans la fiche de suivi.</div></div>';
  }

  function ouvrirFormulaire(c) {
    const d = S.data, L = d.listes, dr = d.droits;
    c = c || { date: '', heure: '19:00', tranche: '', theme: '', duree: '', lieu: L.lieux[0] || '', leader: '', appuis: [] };
    const dur = []; for (let x = 0.5; x <= 4; x += 0.5) dur.push({ v: x, t: duree(x) }); [5, 6, 7].forEach(x => dur.push({ v: x, t: duree(x) }));
    if (c.duree && !dur.some(o => o.v === Number(c.duree))) dur.push({ v: Number(c.duree), t: duree(Number(c.duree)) });
    const modifValide = c.n && c.statut === ST.VAL && !dr.valider;
    ouvrirPanneau('<h2>' + (c.n ? 'Modifier le cours n° ' + c.n : 'Nouveau cours') + '</h2>' +
      (modifValide ? '<div class="alerte">Ce cours est validé : après modification, il repartira en validation.</div>' : '') +
      '<form id="fCours" class="champs" novalidate>' +
      '<div class="champ"><label>Date <span class="oblig">*</span></label><input type="date" name="date" value="' + esc(c.date) + '" required></div>' +
      '<div class="champ"><label>Heure de début</label><input type="time" name="heure" value="' + esc(c.heure) + '"></div>' +
      '<div class="champ"><label>Tranche JSP <span class="oblig">*</span></label><select name="tranche">' + options(L.tranches, c.tranche, '— Choisir —') + '</select></div>' +
      '<div class="champ"><label>Durée <span class="oblig">*</span></label><select name="duree">' + options(dur, c.duree, '— Choisir —') + '</select></div>' +
      '<div class="champ large"><label>Thème du cours <span class="oblig">*</span></label><select name="theme"></select></div>' +
      '<div class="champ large"><div class="info" id="infoTheme" style="display:none"></div></div>' +
      '<div class="champ large"><label>Lieu</label><select name="lieu">' + options(L.lieux, c.lieu, '—') + '</select></div>' +
      '<div class="champ large"><label>Leader de cours</label><select name="leader">' + options(L.encadrants, c.leader, '— Choisir —') + '</select></div>' +
      '<div class="champ large"><label>Encadrants en appui <span class="petit">(autant que nécessaire)</span></label><div class="chips-sel" id="fAppuis">' +
        L.encadrants.map(x => '<label class="chip-c"><input type="checkbox" name="appui" value="' + esc(x) + '"' + (appuisDe(c).indexOf(x) >= 0 ? ' checked' : '') + '><span>' + esc(x) + '</span></label>').join('') + '</div></div>' +
      '<div class="champ large"><label>Objectifs / déroulé</label><textarea name="objectifs">' + esc(c.objectifs) + '</textarea></div>' +
      '<div class="champ large"><label>Matériel / logistique</label><textarea name="materiel">' + esc(c.materiel) + '</textarea></div>' +
      '<div class="champ large"><label>Justification (météo, dispo, progression)</label><input name="justification" value="' + esc(c.justification) + '"></div>' +
      '<div class="champ large"><p id="errForm" class="alerte rouge" style="display:none;margin:0"></p><div class="btns">' +
      '<button class="btn orange" type="button" data-suite="brouillon">' + (c.n && dr.valider ? 'Enregistrer' : 'Brouillon') + '</button>' +
      '<button class="btn principal" type="button" data-suite="envoyer">Envoyer en validation</button>' +
      (dr.valider ? '<button class="btn vert" type="button" data-suite="valider">Enregistrer et valider</button>' : '') +
      '<button class="btn contour" type="button" id="annulerCours">Annuler</button></div></div></form>');
    const f = document.getElementById('fCours');
    let touche = false;
    f.addEventListener('input', () => touche = true); f.addEventListener('change', () => touche = true);
    document.getElementById('annulerCours').onclick = () => { if (!touche || confirm('Abandonner la saisie de ce cours ?')) fermerPanneau(); };
    const majThemes = () => {
      const cy = cyclesDe(f.tranche.value), vus = {}, l = [];
      d.referentiel.forEach(r => { if (cy.indexOf(r.cycle) >= 0 && !vus[r.theme]) { vus[r.theme] = 1; l.push(r.theme); } });
      l.push('Autre');
      const choisi = f.theme.value || c.theme;
      f.theme.innerHTML = options(l, choisi, f.tranche.value ? '— Choisir un thème du programme —' : '— Choisis d\'abord la tranche —');
      majInfo();
    };
    const majInfo = () => {
      const th = f.theme.value, cy = cyclesDe(f.tranche.value), i = document.getElementById('infoTheme');
      if (!th) { i.style.display = 'none'; return; }
      if (th === 'Autre') { i.textContent = 'Cours hors programme officiel : précise le contenu dans « Objectifs ».'; i.style.display = 'block'; return; }
      const l = d.referentiel.filter(r => r.theme === th && cy.indexOf(r.cycle) >= 0);
      i.innerHTML = l.map(r => '<b>' + esc(r.cycle) + '</b> · ' + esc(r.uv) + ' · ' + duree(r.vh) + ' au programme, ' + duree(r.valide) + ' déjà validées, reste ' + duree(r.reste)).join('<br>');
      i.style.display = l.length ? 'block' : 'none';
    };
    f.tranche.onchange = majThemes; f.theme.onchange = majInfo; majThemes();
    f.querySelectorAll('[data-suite]').forEach(b => b.onclick = () => {
      const v = k => f[k].value.trim();
      const p = { date: v('date'), heure: v('heure'), tranche: v('tranche'), theme: v('theme'), duree: v('duree'), lieu: v('lieu'),
        leader: v('leader'), appuis: [...f.querySelectorAll('input[name=appui]:checked')].map(x => x.value).filter(x => x !== v('leader')), objectifs: v('objectifs'), materiel: v('materiel'), justification: v('justification') };
      if (c.n) p.n = c.n;
      const err = !p.date ? 'Choisis la date du cours.' : !p.tranche ? 'Choisis la tranche JSP.' : !p.theme ? 'Choisis le thème du cours.' : !p.duree ? 'Indique la durée du cours.' :
        '';
      const e = document.getElementById('errForm');
      if (err) { e.textContent = err; e.style.display = 'block'; return; }
      const suite = b.getAttribute('data-suite');
      const lib = (c.n ? 'Modification du cours n° ' + c.n : 'Nouveau cours') + ' · ' + p.tranche + ' · ' + p.theme + ' · ' + p.date.split('-').reverse().join('/');
      fermerPanneau();
      ajouterOp('cours.enregistrer', { cours: p, suite: suite }, lib);
    });
  }

  function demanderCommentaire(nums) {
    ouvrirPanneau('<h2>Renvoyer « À revoir »</h2><p class="petit">' + nums.length + ' cours : n° ' + nums.join(', ') + '. Le commentaire est envoyé à la responsable planning.</p>' +
      '<div class="champ large"><label>Commentaire</label><textarea id="com" placeholder="Ex. : décaler au mardi suivant, prévoir 2 encadrants…"></textarea></div>' +
      '<div class="btns"><button class="btn principal" data-act="envoyerrevoir" data-nums="' + nums.join(',') + '">Envoyer</button></div>');
    setTimeout(() => { const t = document.getElementById('com'); if (t) t.focus(); }, 50);
  }

  /* ---------- Actions (un seul gestionnaire pour tout) ---------- */
  async function agir(act, el) {
    if (/^ag[mj]/.test(act)) return agirAg(act, el);
    if (/^dcx/.test(act)) return agirDc(act, el);
    if (/^rx/.test(act)) return agirReu(act, el);
    if (S.em && S.em.verrou) return;
    if (/^aso/.test(act)) return agirAsso(act, el);
    if (S.data && agirEval(act, el)) return;
    if (agirV119(act, el)) return;
    if (agirV125(act, el)) return;
    if (agirAlertes(act, el)) return;
    if ((S.data || act === 'theme' || act === 'nouveautes') && agirMC(act, el)) return;
    const n = el.getAttribute('data-n') ? Number(el.getAttribute('data-n')) : null;
    const o = ongletActif();
    switch (act) {
      case 'vue': vue = S.vue = el.getAttribute('data-v'); if (vue === 'plus') S.plusVue = ''; sauver(); selection.clear(); rendre(); window.scrollTo(0, 0); if (vue === 'notifs' || vue === 'accueil') marquerLu(); break;
      case 'filtre': S.filtres[el.getAttribute('data-k')] = el.getAttribute('data-v'); if (el.getAttribute('data-k') === 'periode') S.filtres.cherche = false; sauver(); rendre(); break;
      case 'mes': S.filtres.mes = !S.filtres.mes; sauver(); rendre(); break;
      case 'cherche': S.filtres.cherche = !S.filtres.cherche; sauver(); rendre(); window.scrollTo(0, 0); break;
      case 'actualiser':
        derniereErreur = '';
        if (S.outbox.length) traiterFile();
        else if (!enCours) { enCours = true; majEtat(); try { await synchroniser(); } finally { enCours = false; majEtat(); } }
        break;
      case 'nouveau': ouvrirFormulaire(null); break;
      case 'detail': ouvrirDetail(n, el.getAttribute('data-cle')); break;
      case 'modifier': ouvrirFormulaire(trouverCours(n)); break;
      case 'fermer': case 'fermervoile': fermerPanneau(); if (el.getAttribute('data-puis') === 'visite') setTimeout(() => { if (!alerteAuto()) visite(0); }, 250); break;
      case 'soumettre': fermerPanneau(); ajouterOp('cours.soumettre', { nums: [n] }, 'Envoi en validation du n° ' + n); break;
      case 'valider1': fermerPanneau(); ajouterOp('cours.valider', { nums: [n] }, 'Validation du n° ' + n); break;
      case 'revoir1': demanderCommentaire([n]); break;
      case 'supprimer':
        if (confirm('Supprimer le cours n° ' + n + ' ?')) { fermerPanneau(); ajouterOp('cours.supprimer', { n: n }, 'Suppression du n° ' + n); }
        break;
      case 'annulerenvoi': {
        const cle = el.getAttribute('data-cle');
        if (enVol.has(cle)) { toast('Envoi déjà en cours : impossible de l\'annuler.', true); break; }
        S.outbox = S.outbox.filter(x => x.cle !== cle); sauver(); fermerPanneau(); rendre(); toast('Envoi annulé.'); break;
      }
      case 'sel': if (el.checked) selection.add(n); else selection.delete(n); rendre(); break;
      case 'toutsel': {
        const tous = coursAffiches().filter(c => c.statut === ST.ATT && c.n && !c.envoi).map(c => c.n);
        if (selection.size === tous.length) selection.clear(); else tous.forEach(x => selection.add(x));
        rendre(); break;
      }
      case 'validersel': { const nums = [...selection]; selection.clear(); ajouterOp('cours.valider', { nums: nums }, 'Validation des n° ' + nums.join(', ')); break; }
      case 'revoirsel': demanderCommentaire([...selection]); break;
      case 'envoyerrevoir': {
        const nums = el.getAttribute('data-nums').split(',').map(Number), com = (document.getElementById('com').value || '').trim();
        nums.forEach(x => selection.delete(x)); fermerPanneau();
        ajouterOp('cours.revoir', { nums: nums, commentaire: com }, 'Renvoi « À revoir » des n° ' + nums.join(', '));
        break;
      }
      case 'notifsuppr': {
        const id = el.getAttribute('data-id'), ids = id === 'lues' ? notifsVisibles().filter(n => n.lu).map(n => n.id) : [id];
        if (!ids.length) break;
        S.notifsSuppr = (S.notifsSuppr || []).concat(ids).slice(-300);
        ajouterOp('notifs.suppr', { ids: ids }, ids.length > 1 ? ids.length + ' notifications effacées' : 'Notification supprimée'); break;
      }
      case 'notif':
        if (el.getAttribute('data-type') === 'act') { const nn = { n: el.getAttribute('data-n') }; if (!ouvrirLienAct(actLien(nn))) agirV118('activite', el); break; }
        if (el.getAttribute('data-type') === 'habillement' && (habOk() || S.dataE && S.dataE.echanges)) { habVue = 'demandes'; echArch = false; vue = S.vue = 'jsp'; jspVue = 'habillement'; sauver(); rendre(); window.scrollTo(0, 0); break; }
        if (el.getAttribute('data-type') === 'apc' && niveauxSuivis().length) { vue = S.vue = 'jsp'; jspVue = 'apc'; apcTous = false; sauver(); rendre(); window.scrollTo(0, 0); break; }
        if (/^dispo/.test(el.getAttribute('data-type') || '')) { if (/^dispo-(alerte|retrait)$/.test(el.getAttribute('data-type')) && aRole('PEDA')) agirMC('soirs', el); else if (n && trouverCours(n) && trouverCours(n).leader === moi().nom) ouvrirDetail(n); else agirMC('mesdispos', el); break; }
        if (el.getAttribute('data-type') === 'avis') { agirV125('avisliste', el); break; }
        if (n && trouverCours(n)) ouvrirDetail(n); break;
      case 'agenda': {
        if (!navigator.onLine) { toast('Il faut du réseau pour gérer l\'abonnement.', true); break; }
        el.disabled = true;
        try {
          const rep = await appel(el.getAttribute('data-v') === 'oui' ? 'agenda.abonner' : 'agenda.desabonner');
          if (!rep.ok) toast(rep.erreur, true); else { appliquer(rep); sauver(); toast(rep.message); }
        } catch (e) { toast(e.message, true); }
        rendre(); break;
      }
      case 'reprendre': { const r = S.refus[Number(el.getAttribute('data-i'))]; if (r) { const c = Object.assign({}, r.op.donnees.cours); if (c.n) Object.assign(c, { statut: (trouverCours(c.n) || {}).statut }); ouvrirFormulaire(c); S.refus.splice(Number(el.getAttribute('data-i')), 1); sauver(); } break; }
      case 'oublierrefus': S.refus.splice(Number(el.getAttribute('data-i')), 1); sauver(); rendre(); break;
      case 'deconnexion': if (apercuU) { quitterApercuU(); break; } deconnexion(); break;
      case 'voircomme': {
        if (!navigator.onLine) { toast('Il faut du réseau pour l\'aperçu.', true); break; }
        el.disabled = true; el.textContent = '⏳ Chargement de l\'aperçu…';
        await chargerApercuU(el.getAttribute('data-id'), el.getAttribute('data-nom'));
        break;
      }
      case 'apercufin': quitterApercuU(); break;
      case 'todox': {
        const k = el.getAttribute('data-k'), sig = el.getAttribute('data-sig');
        if (apercuU) { toast('👁 Aperçu : lecture seule.', true); break; }
        S.data.afaireMasque = Object.assign({}, S.data.afaireMasque || {}, { [k]: [sig, auj()] });
        ajouterOp('afaire.masquer', { masquer: { [k]: sig } }, 'Tâche masquée (accueil)'); break;
      }
      case 'todoreaff': if (apercuU) { toast('👁 Aperçu : lecture seule.', true); break; } S.data.afaireMasque = {}; ajouterOp('afaire.masquer', { reafficher: true }, 'Tâches de l\'accueil réaffichées'); break;
      case 'carnetlu': {
        const ids = el.getAttribute('data-ids').split(',').filter(String);
        if (apercuU) { toast('👁 Aperçu : lecture seule.', true); break; }
        ajouterOp('carnet.lu', { ids: ids }, ids.length > 1 ? ids.length + ' notes de carnet lues' : 'Note de carnet lue', 'eval'); break;
      }

      /* Mon e-mail */
      case 'monmail': {
        const u = moi();
        ouvrirPanneau('<h2>Mon adresse e-mail</h2><p class="petit">Elle sert aux e-mails de l\'appli et à l\'abonnement à l\'agenda de la section.</p>' +
          '<div class="champ large"><input type="email" id="monMail" value="' + esc(u.email) + '" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="prenom.nom@exemple.fr"></div>' +
          '<p id="errMail" class="alerte rouge" style="display:none;margin-top:10px"></p>' +
          '<div class="btns"><button class="btn principal" data-act="monmailok">Enregistrer</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
        break;
      }
      case 'moncode': {
        if (apercuU) { toast('👁 Aperçu : lecture seule.', true); break; }
        ouvrirPanneau('<h2>🔑 Mon code d\'accès</h2>' +
          '<p class="petit">Choisis un code facile à retenir pour toi, difficile à deviner pour les autres : <b>6 à 20 caractères</b>, lettres sans accent et chiffres, ' +
          'avec au moins <b>une lettre et un chiffre</b>. Majuscules et minuscules sont équivalentes. Évite ton nom, ta date de naissance et les suites (123456, azerty…).</p>' +
          '<div class="champ large"><label>Nouveau code</label><input type="password" id="codeN1" autocomplete="new-password" autocapitalize="characters" spellcheck="false" maxlength="24"></div>' +
          '<div class="champ large"><label>Retape le nouveau code</label><input type="password" id="codeN2" autocomplete="new-password" autocapitalize="characters" spellcheck="false" maxlength="24"></div>' +
          '<label class="petit"><input type="checkbox" data-act-change="codevoir"> Afficher les codes</label>' +
          '<p id="errCode" class="alerte rouge" style="display:none;margin-top:10px"></p>' +
          '<p class="petit">Ton ancien code ne fonctionnera plus : sur tes autres appareils, reconnecte-toi avec le nouveau. Code oublié : demande au responsable pédagogique de t\'en redonner un.</p>' +
          '<div class="btns"><button class="btn principal" data-act="moncodeok">Enregistrer mon nouveau code</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
        break;
      }
      case 'moncodeok': {
        const e = document.getElementById('errCode'), err = m => { e.textContent = m; e.style.display = 'block'; };
        const norm = v => String(v || '').trim().toUpperCase().replace(/[\s-]/g, '');
        const a = norm(document.getElementById('codeN1').value), b = norm(document.getElementById('codeN2').value);
        if (a !== b) { err('Les deux codes ne sont pas identiques.'); break; }
        const regle = regleCode(a); if (regle) { err(regle); break; }
        if (a === S.code) { err('C\'est déjà ton code actuel.'); break; }
        if (!navigator.onLine) { err('Il faut du réseau pour changer de code.'); break; }
        el.disabled = true; el.textContent = '⏳ Enregistrement…';
        try {
          const r = await appel('code.changer', { nouveau: a, cle: 'code-' + Date.now() });
          if (!r.ok) { err(r.erreur || 'Code refusé.'); el.disabled = false; el.textContent = 'Enregistrer mon nouveau code'; break; }
          S.code = a; sauver(); fermerPanneau(); toast(r.message || 'Code changé.');
        } catch (x) { err(x.message); el.disabled = false; el.textContent = 'Enregistrer mon nouveau code'; }
        break;
      }
      case 'monmailok': {
        const v = (document.getElementById('monMail').value || '').trim().toLowerCase(), e = document.getElementById('errMail');
        if (v && !MAIL_RE.test(v)) { e.textContent = 'Cette adresse ne semble pas valide.'; e.style.display = 'block'; break; }
        if (v === (moi().email || '').toLowerCase()) { fermerPanneau(); break; }
        if (!v && !confirm('Retirer ton adresse ? Tu ne recevras plus d\'e-mails de l\'appli.')) break;
        fermerPanneau(); ajouterOp('moi.email', { email: v }, 'Changement de mon e-mail'); break;
      }

      /* Utilisateurs (responsable pédagogique) */
      case 'userajout': ouvrirPanneau(formUtilisateur(null)); break;
      case 'userouvrir': { const x = (S.data.utilisateurs || []).find(y => y.id === el.getAttribute('data-id')); if (x) ouvrirPanneau(formUtilisateur(x)); break; }
      case 'usercopier': case 'userpartager': {
        const x = (S.data.utilisateurs || []).find(y => y.id === el.getAttribute('data-id')); if (!x || !x.code) break;
        if (act === 'usercopier') { copier(x.code); break; }
        if (navigator.share) { try { await navigator.share({ title: 'Code appli JSP', text: texteCode(x) }); } catch (e) { } } else copier(texteCode(x));
        break;
      }
      case 'usercode': {
        const x = (S.data.utilisateurs || []).find(y => y.id === el.getAttribute('data-id')); if (!x) break;
        const soi = x.id === moi().id;
        if (!confirm(x.code ? 'Générer un nouveau code pour ' + x.nom + ' ?\nL\'ancien code ne fonctionnera plus' + (soi ? ' : cet appareil passera tout seul au nouveau, tes autres appareils devront se reconnecter.' : ', la personne devra se reconnecter avec le nouveau.') : 'Créer un code pour ' + x.nom + ' ?')) break;
        fermerPanneau(); ajouterOp('user.code', { id: x.id }, (x.code ? 'Nouveau code' : 'Création d\'un code') + ' pour ' + x.nom); break;
      }
      case 'userenreg': {
        const f = document.getElementById('fUser'), e = document.getElementById('errUser'), id = el.getAttribute('data-id');
        const val = n => [...f.querySelectorAll('[name=' + n + ']:checked')].map(y => y.value);
        const email = (f.email.value || '').trim().toLowerCase(), roles = val('role'), niveaux = val('niv');
        const err = m => { e.textContent = m; e.style.display = 'block'; };
        if (email && !MAIL_RE.test(email)) { err('Cette adresse e-mail ne semble pas valide.'); break; }
        if (roles.indexOf('NIV') >= 0 && !niveaux.length) { err('Choisis le ou les niveaux dont la personne est responsable.'); break; }
        if (!id) {
          const nom = (f.nom.value || '').trim().replace(/\s+/g, ' ');
          if (nom.length < 3 || nom.indexOf(' ') < 0) { err('Indique le nom puis le prénom, ex. « Dupont Marie ».'); break; }
          if ((S.data.utilisateurs || []).some(y => y.nom.toLowerCase() === nom.toLowerCase())) { err(nom + ' existe déjà dans la liste (actif ou désactivé).'); break; }
          fermerPanneau(); ajouterOp('user.ajouter', { nom: nom, email: email, roles: roles, niveaux: niveaux, avecCode: !!(f.avecCode && f.avecCode.checked) }, 'Ajout de ' + nom);
        } else {
          const x = (S.data.utilisateurs || []).find(y => y.id === id); if (!x) break;
          const actif = f.actif.checked;
          if (x.actif && !actif && !confirm('Désactiver l\'accès de ' + x.nom + ' ? La personne ne pourra plus se connecter.')) break;
          const fonctions = {}; let pbF = '';
          FONCTIONS.forEach(([k, lib]) => { const sl = f.elements['fonc-' + k]; if (!sl || !sl.value) return;
            const niv = [...f.querySelectorAll('[name="foncniv-' + k + '"]:checked')].map(y => y.value);
            if (sl.value !== 'N' && FONC_NIV.indexOf(k) >= 0 && !niv.length) pbF = pbF || 'Fonction « ' + lib + ' » : coche au moins un niveau (ou choisis Non).';
            fonctions[k] = { m: sl.value, niv: FONC_NIV.indexOf(k) >= 0 && sl.value !== 'N' ? niv : [] }; });
          if (pbF) { err(pbF); break; }
          fermerPanneau(); ajouterOp('user.modifier', Object.assign({ id: id, email: email, roles: roles, niveaux: niveaux, actif: actif, mails: f.mails.checked }, f.elements['fonc-memos'] ? { fonctions: fonctions } : {}), 'Modification de ' + x.nom);
        }
        break;
      }

      /* Délégations */
      case 'delegajout': {
        const f = document.getElementById('fDeleg'), niv = [...f.querySelectorAll('[name=niv]:checked')].map(x => x.value), dr = [...f.querySelectorAll('[name=droit]:checked')].map(x => x.value);
        const uid = f.uid.value, date = f.date.value, nom = (S.data.personnes.find(p => p.id === uid) || {}).nom;
        if (!date || !uid || !niv.length || !dr.length) { toast('Choisis la date, la personne, au moins un niveau et un droit.', true); break; }
        ajouterOp('delegation.ajouter', { date: date, uid: uid, niveaux: niv, droits: dr }, 'Délégation ' + dr.join('/') + ' ' + niv.join(', ') + ' à ' + nom + ' le ' + date.split('-').reverse().join('/'));
        break;
      }
      case 'delegsuppr': if (confirm('Retirer cette délégation ?')) ajouterOp('delegation.supprimer', { id: el.getAttribute('data-id') }, 'Retrait d\'une délégation'); break;

      /* Soirée */
      case 'sousvue': sousVue = el.getAttribute('data-v'); rendre(); break;
      case 'ouvrirsoiree': {
        const niv = prep.niveaux.slice(0, prep.n);
        S.soiree = { date: prep.date, onglets: niv.map(x => nouvelOnglet(prep.date, x)) };
        S.soiree.actif = S.soiree.onglets[0].id; prep = null; sauver(); rendre(); window.scrollTo(0, 0); break;
      }
      case 'nouvellesoiree': {
        viderAuto();
        const enCoursSoiree = S.soiree.onglets.filter(x => !x.archive && ongletModifie(x)).length;
        if (enCoursSoiree && !confirm(enCoursSoiree + ' fiche(s) non archivée(s) seront fermées sur cet appareil. Continuer ?')) break;
        if (S.soiree.deleg) S.delegIgnoree = S.soiree.deleg;
        S.soiree = null; prep = null; sauver(); rendre(); break;
      }
      case 'tab': S.soiree.actif = el.getAttribute('data-id'); matFiltre = { veh: '', q: '' }; sauver(); rendre(); window.scrollTo(0, 0); break;
      case 'ajouteronglet': {
        if (S.soiree.onglets.length >= MAX_ONGLETS) break;
        const pris = S.soiree.onglets.map(x => x.niveau), prop = propositions(S.soiree.date).niveaux.find(x => pris.indexOf(x) < 0) || NIVEAUX_FICHE.find(x => pris.indexOf(x) < 0);
        const nv = nouvelOnglet(S.soiree.date, prop); S.soiree.onglets.push(nv); S.soiree.actif = nv.id; sauver(); rendre(); window.scrollTo(0, 0); break;
      }
      case 'fermeronglet': {
        if (!o) break;
        viderAuto();
        if (ongletModifie(o) && !confirm('Une partie de cet onglet n\'est pas encore enregistrée dans le Sheet (fiche de suivi incomplète ?) : la fermer efface ces saisies de cet appareil. Fermer quand même ?')) break;
        S.soiree.onglets = S.soiree.onglets.filter(x => x.id !== o.id);
        if (!S.soiree.onglets.length) S.soiree = null; else S.soiree.actif = S.soiree.onglets[0].id;
        sauver(); rendre(); break;
      }
      case 'dupliquer': {
        if (!o || S.soiree.onglets.length >= MAX_ONGLETS) break;
        const pris = S.soiree.onglets.map(x => x.niveau), prop = propositions(S.soiree.date).niveaux.find(x => pris.indexOf(x) < 0) || NIVEAUX_FICHE.find(x => pris.indexOf(x) < 0);
        const nv = nouvelOnglet(S.soiree.date, prop, infosCommunes(o.f)); nv.section = 'fiche';
        S.soiree.onglets.push(nv); S.soiree.actif = nv.id; sauver(); rendre(); window.scrollTo(0, 0); toast('Nouvelle fiche ' + prop + ' : infos communes reprises. Vérifie le niveau.'); break;
      }
      case 'section': o.section = el.getAttribute('data-v'); sauver(); rendre(); window.scrollTo(0, 0); break;
      case 'pres': {
        const niv = el.getAttribute('data-niv'), jid = el.getAttribute('data-jid'), l = o.p[niv].lignes[jid];
        const avant = l.pres; l.pres = el.getAttribute('data-v');
        if (l.pres === 'Absent') { l.disc = ''; l.motiv = ''; }
        else if (avant === 'Absent') { if (l.disc === '') l.disc = NOTE_DEFAUT; if (l.motiv === '') l.motiv = NOTE_DEFAUT; }
        if (l.pres === 'Présent') l.presObs = '';
        o.p[niv].modifie = true; majLigneJsp(o, niv, jid); sauverBientot(); planifierAuto('pres', o, niv); break;
      }
      case 'note': {
        const niv = el.getAttribute('data-niv'), jid = el.getAttribute('data-jid'), k = el.getAttribute('data-k'), v = Number(el.getAttribute('data-v')), l = o.p[niv].lignes[jid];
        l[k] = Number(l[k]) === v ? '' : v; o.p[niv].modifie = true; majLigneJsp(o, niv, jid); sauverBientot(); planifierAuto('pres', o, niv); break;
      }
      case 'effauto': o.f.effectifManuel = false; o.f.effectif = ''; sauver(); rendre(); planifierAuto('fiche', o); break;
      case 'addmat': {
        const m = S.dataF.materiel.find(x => x.ref === el.getAttribute('data-ref'));
        if (!m || o.f.materiel.length >= MAX_MAT) break;
        if (o.f.materiel.some(x => x.ref === m.ref)) { toast('Déjà dans la liste.'); break; }
        const ld = leaderDuCours(o);
        o.f.materiel.push({ ref: m.ref, veh: m.veh, des: m.des, operationnel: 'Oui', etat: 'Conforme', rearmement: 'OK', respAcquisition: ld, respRearmement: ld, remarques: '' });
        sauver(); rendre(); planifierAuto('fiche', o); break;
      }
      case 'addmatlibre': {
        const i = document.getElementById('matLibre'), des = (i.value || '').trim();
        if (!des || o.f.materiel.length >= MAX_MAT) break;
        const ld = leaderDuCours(o);
        o.f.materiel.push({ ref: '', veh: '', des: des, operationnel: 'Oui', etat: 'Conforme', rearmement: 'OK', respAcquisition: ld, respRearmement: ld, remarques: '' });
        sauver(); rendre(); planifierAuto('fiche', o); break;
      }
      case 'delmat': o.f.materiel.splice(Number(el.getAttribute('data-i')), 1); sauver(); rendre(); planifierAuto('fiche', o); break;

      /* Livret (soirée) */
      case 'lvmode': lvMode = el.getAttribute('data-v'); rendre(); break;
      case 'lvpartie': { const k = el.getAttribute('data-k'); if (lvFermees.has(k)) lvFermees.delete(k); else lvFermees.add(k); const t = document.getElementById('lvTables'); if (t) t.innerHTML = tablesLivret(o); break; }
      case 'lcell': {
        const niv = el.getAttribute('data-niv'), jid = el.getAttribute('data-jid'), iid = el.getAttribute('data-iid');
        if (!o.l || !o.l[niv]) break;
        if (!droitLivret(S.soiree.date, niv)) { toast('Livret ' + niv + ' en lecture seule pour toi.'); break; }
        if (lvMode === 'obs') { panneauObs(o, niv, jid, iid); break; }
        const c = o.l[niv].cells[jid + '|' + iid], cur = c ? c.res : '';
        changerCellule(o, niv, jid, iid, cur === '' ? 'A' : cur === 'A' ? 'EVA' : cur === 'EVA' ? 'NA' : '');
        break;
      }
      case 'lvres': lvChoix = el.getAttribute('data-v'); el.parentNode.querySelectorAll('.seg-b').forEach(b => b.classList.toggle('on', b === el)); break;
      case 'lvobsok': {
        const niv = el.getAttribute('data-niv'), jid = el.getAttribute('data-jid'), iid = el.getAttribute('data-iid'), obs = (document.getElementById('lvObs').value || '').trim();
        if (el.getAttribute('data-vider')) { fermerPanneau(); changerCellule(o, niv, jid, iid, ''); break; }
        if (!lvChoix && obs) { toast('Choisis d\'abord A, EVA ou NA.', true); break; }
        fermerPanneau(); changerCellule(o, niv, jid, iid, lvChoix, obs); break;
      }

      /* Exports PDF */
      case 'pdfmois': {
        const l = moisSaison(), cur = auj().slice(0, 7);
        ouvrirPanneau('<h2>📄 Planning du mois</h2><div class="champ large" style="margin-top:10px"><label>Mois</label><select id="pdfMois">' + options(l.map(x => ({ v: x.v, t: x.t })), l.some(x => x.v === cur) ? cur : l[0].v) + '</select></div>' +
          '<div class="btns"><button class="btn principal" data-act="pdfmoisok">Créer le PDF</button></div>'); break;
      }
      case 'pdfmoisok': { const m = document.getElementById('pdfMois').value; exporter('export.mois', { mois: m }, 'planning', 'Planning ' + (moisSaison().find(x => x.v === m) || {}).t); break; }
      case 'pdffiche': exporter('export.fiche', { n: n }, 'planning', 'Fiche du cours n° ' + n); break;
      case 'pdfsuivi': exporter('export.fiche', { id: el.getAttribute('data-id') }, 'fiche', 'Fiche de suivi ' + el.getAttribute('data-id')); break;
      case 'pdfrapport': exporter('export.rapport', { nom: el.getAttribute('data-nom') }, 'planning', 'Rapport ' + el.getAttribute('data-nom')); break;
      case 'pdfstats': exporter('export.stats', {}, el.getAttribute('data-m'), 'Statistiques ' + (el.getAttribute('data-m') === 'fiche' ? 'des fiches de suivi' : 'du planning')); break;
      case 'pdfbilan': { const j = S.dataE.jsp.find(x => x.id === el.getAttribute('data-jid')); exporter('export.bilan', { jid: el.getAttribute('data-jid') }, 'eval', 'Bilan de ' + (j ? nomJsp(j) : '')); break; }
      case 'partagerpdf': {
        const f = pdfCourants[Number(el.getAttribute('data-i'))]; if (!f) break;
        try { await navigator.share({ files: [new File([f.blob], f.nomSur, { type: 'application/pdf' })] }); }
        catch (e) { if (e && e.name !== 'AbortError') toast('Partage impossible sur cet appareil (' + (e.message || e.name) + '). Utilise « Ouvrir / enregistrer », puis partage depuis le PDF.', true); }
        break;
      }

      /* Statistiques et fin de saison */
      case 'statsaison': statSaison = el.getAttribute('data-v'); rendre(); break;
      case 'passagereset': passage = null; rendre(); break;

      /* v1.8 : Espace JSP */
      case 'evue': espaceVue = el.getAttribute('data-v'); if (espaceVue !== 'reviser') quiz = null; if (apercu) { afficherApercu(); break; } rendre(); window.scrollTo(0, 0); break;
      case 'revvue': revVue = el.getAttribute('data-v'); rafraichirEspace(); break;
      case 'autopos': {
        if (lectureSeule() || !S.espace) break;
        const iid = el.getAttribute('data-iid'), v = el.getAttribute('data-v'), D = S.espace; D.autopos = D.autopos || {};
        const nv = D.autopos[iid] && D.autopos[iid][0] === v ? '' : v;
        if (nv) D.autopos[iid] = [nv, auj()]; else delete D.autopos[iid];
        envoyerAutopos(iid, nv); break;
      }
      case 'jalonsvus': S.jalonsVus = jalons(S.espace).map(x => x.id); sauver(); rendre(); break;
      case 'qgo': demarrerQuiz(ED(), el.getAttribute('data-niv'), el.getAttribute('data-th')); rafraichirEspace(); if (!apercu) window.scrollTo(0, 0); break;
      case 'qrep': if (!quiz || quiz.choix !== null) break; quiz.choix = Number(el.getAttribute('data-k')); if (!quiz.qs[quiz.i].rep[quiz.choix].ok) quiz.rates.push(quiz.qs[quiz.i].id); rafraichirEspace(); break;
      case 'qsuite': if (!quiz) break; if (quiz.i + 1 < quiz.qs.length) { quiz.i++; quiz.choix = null; } else finirQuiz(); rafraichirEspace(); if (!apercu) window.scrollTo(0, 0); break;
      case 'qfin': quiz = null; rafraichirEspace(); break;
      case 'cnouveau': panneauCarnet(''); break;
      /* v1.15 : Espace JSP */
      case 'enotifs': panneauNotifsEspace(); break;
      case 'apercujfin': apercu = null; quiz = null; qsJ = null; rendre(); window.scrollTo(0, 0); break;
      case 'enotif': { marquerNotifsEspace(el.getAttribute('data-k')); fermerPanneau(); const v = el.getAttribute('data-v');
        if (v === 'fiches' || v === 'suivi') { espaceVue = 'reviser'; revVue = v; } else espaceVue = v || 'accueil';
        quiz = null; qsJ = null; rendre(); window.scrollTo(0, 0); break; }
      case 'enotiflu': marquerNotifsEspace(''); fermerPanneau(); rendre(); break;
      case 'qsvoir': espaceVue = 'reviser'; revVue = 'suivi'; quiz = null; qsJ = null; rafraichirEspace(); window.scrollTo(0, 0); break;
      case 'qsgo': if (lectureSeule()) break; { const q = (S.espace.quizSuivi || []).find(x => x.id === el.getAttribute('data-id')); if (!q) break; qsJ = { id: q.id, rep: q.questions.map(() => null) }; rendre(); window.scrollTo(0, 0); } break;
      case 'qsrep': if (!qsJ) break; qsJ.rep[Number(el.getAttribute('data-i'))] = Number(el.getAttribute('data-k')); el.parentNode.querySelectorAll('.quiz-r').forEach(b => b.classList.toggle('choisi', b === el));
        { const t = document.querySelector('.quiz-tete .petit'), q = S.espace.quizSuivi.find(x => x.id === qsJ.id), n = qsJ.rep.filter(x => x != null).length; if (t && q) t.textContent = q.titre + ' · ' + n + ' / ' + q.questions.length;
          const b = document.querySelector('[data-act="qsenvoi"]'); if (b) b.disabled = n < qsJ.rep.length; } break;
      case 'qsquitter': qsJ = null; rendre(); break;
      case 'qsenvoi': {
        if (!qsJ || qsJ.rep.some(x => x == null)) break;
        const q = S.espace.quizSuivi.find(x => x.id === qsJ.id); if (!q) break;
        if (!confirm('Envoyer tes réponses ? Tu ne pourras plus les changer.')) break;
        q.envoi = true; ajouterOp('espace.quizsuivi', { id: q.id, reponses: qsJ.rep.slice() }, 'Quiz de suivi « ' + q.titre + ' »', 'eval'); qsJ = null; sauver(); rendre(); window.scrollTo(0, 0); break;
      }
      case 'ecode': {
        if (lectureSeule()) break;
        ouvrirPanneau('<h2>🔑 Changer mon code</h2>' +
          '<p class="petit">Choisis un code facile à retenir pour toi, difficile à deviner pour les autres : <b>6 à 20 caractères</b>, lettres sans accent et chiffres, avec au moins <b>une lettre et un chiffre</b>. ' +
          'Évite ton prénom, ton nom et les suites (123456, azerty…).</p>' +
          '<div class="champ large"><label>Nouveau code</label><input type="password" id="codeN1" autocomplete="new-password" autocapitalize="characters" spellcheck="false" maxlength="24"></div>' +
          '<div class="champ large"><label>Retape le nouveau code</label><input type="password" id="codeN2" autocomplete="new-password" autocapitalize="characters" spellcheck="false" maxlength="24"></div>' +
          '<label class="petit"><input type="checkbox" data-act-change="codevoir"> Afficher les codes</label>' +
          '<p id="errCode" class="alerte rouge" style="display:none;margin-top:10px"></p>' +
          '<p class="petit">L\'ancien code ne marchera plus : préviens ta famille si elle utilise aussi l\'Espace. Code oublié : demande au responsable pédagogique de t\'en redonner un.</p>' +
          '<div class="btns"><button class="btn principal" data-act="ecodeok">Enregistrer mon nouveau code</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
        break;
      }
      case 'ecodeok': {
        const e = document.getElementById('errCode'), err = m => { e.textContent = m; e.style.display = 'block'; };
        const norm = v => String(v || '').trim().toUpperCase().replace(/[\s-]/g, '');
        const a = norm(document.getElementById('codeN1').value), b = norm(document.getElementById('codeN2').value);
        if (a !== b) { err('Les deux codes ne sont pas identiques.'); break; }
        const regle = regleCode(a); if (regle) { err(regle); break; }
        const D = S.espace, mots = String((D.jsp.prenom || '') + ' ' + (D.jsp.nom || '')).toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z]+/).filter(x => x.length >= 3);
        if (mots.some(m => a.indexOf(m) >= 0)) { err('Ton nom ou ton prénom se devine trop facilement : choisis autre chose.'); break; }
        if (a === S.code) { err('C\'est déjà ton code actuel.'); break; }
        if (!navigator.onLine) { err('Il faut du réseau pour changer de code.'); break; }
        el.disabled = true; el.textContent = '⏳ Enregistrement…';
        try {
          const r = await appel('espace.code', { nouveau: a }, 'eval');
          if (!r.ok) { err(r.erreur || 'Code refusé.'); el.disabled = false; el.textContent = 'Enregistrer mon nouveau code'; break; }
          S.code = a; sauver(); fermerPanneau(); toast(r.message || 'Code changé.');
        } catch (x) { err(x.message); el.disabled = false; el.textContent = 'Enregistrer mon nouveau code'; }
        break;
      }
      /* v1.15 : quiz de suivi (encadrants) */
      case 'qsnouveau': { const nv = mesNiveauxQS(); qsEdit = { id: '', titre: '', niveaux: nv.length === 1 ? nv.slice() : [], ouvert: true, questions: [{ q: '', choix: ['', '', '', ''], bonne: 0, expl: '' }] }; panneauQS(); break; }
      case 'qsmodif': { const q = (S.dataE.quizSuivi || []).find(x => x.id === el.getAttribute('data-id')); if (!q) break;
        qsEdit = { id: q.id, titre: q.titre, niveaux: q.niveaux.slice(), ouvert: q.ouvert, questions: q.questions.map(x => ({ q: x.q, choix: x.choix.concat(['', '', '', '']).slice(0, 4), bonne: x.bonne, expl: x.expl || '' })) }; panneauQS(); break; }
      case 'qsajq': lireQS(); if (qsEdit.questions.length >= 40) { toast('40 questions au maximum.', true); break; } qsEdit.questions.push({ q: '', choix: ['', '', '', ''], bonne: 0, expl: '' }); panneauQS();
        { const t = document.querySelectorAll('#fQS textarea'); if (t.length) t[t.length - 1].focus(); } break;
      case 'qssupq': lireQS(); qsEdit.questions.splice(Number(el.getAttribute('data-i')), 1); panneauQS(); break;
      case 'qsok': {
        lireQS(); const Z = qsEdit, e = document.getElementById('errQS'), err = m => { e.textContent = m; e.style.display = 'block'; e.scrollIntoView({ block: 'center' }); };
        if (!Z.titre.trim()) { err('Donne un titre au quiz.'); break; }
        if (!Z.niveaux.length) { err('Choisis au moins un niveau.'); break; }
        const qs = []; let pb = '';
        Z.questions.forEach((x, i) => {
          if (pb) return;
          const ch = [], idx = {}; x.choix.forEach((c, k) => { if (c.trim()) { idx[k] = ch.length; ch.push(c.trim()); } });
          if (!x.q.trim() && !ch.length) return; // question vide : ignorée
          if (!x.q.trim()) pb = 'Question ' + (i + 1) + ' : écris la question.';
          else if (ch.length < 2) pb = 'Question ' + (i + 1) + ' : il faut au moins 2 réponses.';
          else if (idx[x.bonne] === undefined) pb = 'Question ' + (i + 1) + ' : coche la bonne réponse (devant une réponse remplie).';
          else qs.push({ q: x.q.trim(), choix: ch, bonne: idx[x.bonne], expl: x.expl.trim() });
        });
        if (pb) { err(pb); break; }
        if (!qs.length) { err('Ajoute au moins une question.'); break; }
        fermerPanneau();
        ajouterOp('quizsuivi.enregistrer', { id: Z.id || undefined, titre: Z.titre.trim(), niveaux: Z.niveaux, questions: qs, ouvert: Z.ouvert }, (Z.id ? 'Modification' : 'Création') + ' du quiz « ' + Z.titre.trim() + ' »', 'eval');
        qsEdit = null; break;
      }
      case 'qsres': qsOuvert = qsOuvert === el.getAttribute('data-id') ? null : el.getAttribute('data-id'); rendre(); break;
      case 'qsouvrir': { const q = (S.dataE.quizSuivi || []).find(x => x.id === el.getAttribute('data-id')); if (!q) break; q.ouvert = el.getAttribute('data-v') === '1';
        ajouterOp('quizsuivi.enregistrer', { id: q.id, ouvert: q.ouvert }, (q.ouvert ? 'Ouverture' : 'Fermeture') + ' du quiz « ' + q.titre + ' »', 'eval'); break; }
      case 'qssuppr': { const q = (S.dataE.quizSuivi || []).find(x => x.id === el.getAttribute('data-id')); if (!q) break;
        if (!confirm('Supprimer le quiz « ' + q.titre + ' »' + ((q.resultats || []).length ? ' et les ' + q.resultats.length + ' résultat(s) des JSP' : '') + ' ?')) break;
        S.dataE.quizSuivi = S.dataE.quizSuivi.filter(x => x !== q); ajouterOp('quizsuivi.enregistrer', { id: q.id, supprimer: true }, 'Suppression du quiz « ' + q.titre + ' »', 'eval'); break; }
      /* v1.15 : questions d'aide du carnet */
      case 'cqgerer': panneauQuestions(''); break;
      case 'cqcours': panneauQuestions(el.getAttribute('data-n')); break;
      case 'cqajout': {
        const t = (document.getElementById('cqTxt').value || '').trim(), nn = el.getAttribute('data-n'); if (!t) { toast('Écris d\'abord la question.', true); break; }
        const c = nn ? trouverCours(Number(nn)) : null, Q = S.dataE.carnetQuestions = S.dataE.carnetQuestions || [];
        const d = c ? { portee: 'COURS', date: c.date, niveaux: cyclesDe(c.tranche) } : { portee: 'TOUS', date: '', niveaux: [] };
        Q.push(Object.assign({ id: 'tmp-' + uuid().slice(0, 6), question: t, par: moi().nom }, d));
        ajouterOp('carnet.question', Object.assign({ op: 'ajouter', question: t }, d), 'Question d\'aide du carnet', 'eval'); panneauQuestions(nn); break;
      }
      case 'cqsuppr': {
        const id = el.getAttribute('data-id'), nn = el.getAttribute('data-n');
        S.dataE.carnetQuestions = (S.dataE.carnetQuestions || []).filter(q => q.id !== id);
        if (!/^tmp-/.test(id)) ajouterOp('carnet.question', { op: 'supprimer', id: id }, 'Retrait d\'une question d\'aide', 'eval'); panneauQuestions(nn); break;
      }
      case 'cmodif': panneauCarnet(el.getAttribute('data-id')); break;
      case 'csuppr': {
        const id = el.getAttribute('data-id'); if (!confirm('Supprimer cette note de ton carnet ?')) break;
        S.espace.carnet = (S.espace.carnet || []).filter(x => x.id !== id);
        ajouterOp('espace.carnet', { id: id, supprimer: true }, 'Carnet : note supprimée', 'eval'); break;
      }
      case 'cok': {
        const f = document.getElementById('fCar'), v = n => (f.elements[n] ? f.elements[n].value : '').trim(), id = el.getAttribute('data-id'), ch = v('choix');
        const date = ch === 'autre' ? v('date') : ch.split('|')[0], cours = ch === 'autre' ? v('cours') : ch.slice(11), retenu = v('retenu'), difficile = v('difficile');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast('Choisis la date du cours.', true); break; }
        if (!retenu && !difficile) { toast('Écris au moins ce que tu as retenu.', true); break; }
        const D = S.espace; D.carnet = D.carnet || [];
        const don = { date: date, cours: cours, retenu: retenu, difficile: difficile };
        if (id) { const e = D.carnet.find(x => x.id === id); if (e) Object.assign(e, don); fermerPanneau(); ajouterOp('espace.carnet', Object.assign({ id: id }, don), 'Carnet : note modifiée', 'eval'); }
        else {
          const tmp = 'tmp-' + uuid().slice(0, 8), e = Object.assign({ id: tmp, ecrit: new Date().toISOString() }, don);
          D.carnet.unshift(e); D.carnet.sort((a, b) => b.date.localeCompare(a.date)); fermerPanneau();
          e.cle = ajouterOp('espace.carnet', don, 'Carnet : nouvelle note', 'eval', { tmp: tmp }); sauver(); rendre();
        }
        break;
      }
      case 'techange': panneauEchange(); break;
      case 'tok': {
        const f = document.getElementById('fEch'), v = n => (f.elements[n] ? f.elements[n].value : '').trim(), H = S.espace.habillement;
        const don = { cat: v('cat'), actuelle: v('actuelle'), souhaitee: v('souhaitee'), motif: v('motif'), precisions: v('precisions') };
        if (!don.cat) { toast('Choisis l\'article.', true); break; }
        if (H.demandes.filter(d => !/termin|remis$|r[ée]alis|refus|annul/i.test(d.statut)).length >= 3) { toast('Tu as déjà 3 demandes en cours : attends la réponse du responsable habillement.', true); break; }
        fermerPanneau();
        const d = Object.assign({ n: '', date: auj(), statut: 'En attente d\'envoi', reponse: '' }, don); H.demandes.unshift(d);
        d.cle = ajouterOp('espace.echange', don, 'Demande d\'échange : ' + don.cat, 'eval'); sauver(); rendre(); break;
      }
      case 'ecycle': espaceCycle = el.getAttribute('data-v'); if (apercu) { afficherApercu(); break; } rendre(); break;
      case 'memo': exporter(S.mode === 'jsp' ? 'espace.memo' : 'memo.ouvrir', { id: el.getAttribute('data-id') }, 'eval', 'Fiche mémo'); break;
      case 'memovoir': window.open('https://drive.google.com/file/d/' + el.getAttribute('data-id') + '/view', '_blank', 'noopener'); break;
      case 'memorecharger': memoListe = null; rendre(); break;
      case 'memoassoc': panneauMemo(el.getAttribute('data-id')); break;
      case 'memoassocok': {
        const id = el.getAttribute('data-id'), mode = (document.querySelector('input[name=mmode]:checked') || {}).value || 'themes';
        const th = [...document.querySelectorAll('#memoThemes input[name=mt]:checked')].map(x => x.value);
        if (mode === 'themes' && !th.length) { toast('Coche au moins un thème, ou choisis « Pour tous les JSP » / « Ne pas montrer ».', true); break; }
        memoListe.assoc = memoListe.assoc || {}; memoListe.assoc[id] = { mode: mode, themes: mode === 'themes' ? th : [] };
        fermerPanneau(); rendre();
        ajouterOp('memo.associer', { id: id, mode: mode, themes: mode === 'themes' ? th : [] }, 'Fiche mémo associée', 'eval'); break;
      }
      case 'ics': {
        const c = { d: el.getAttribute('data-d'), h: el.getAttribute('data-h'), du: el.getAttribute('data-du'), t: el.getAttribute('data-t'), l: el.getAttribute('data-l') };
        const blob = new Blob([ics(c)], { type: 'text/calendar' }), nom = 'JSP ' + c.d + '.ics';
        try { if (navigator.canShare && navigator.canShare({ files: [new File([blob], nom, { type: 'text/calendar' })] })) { await navigator.share({ files: [new File([blob], nom, { type: 'text/calendar' })] }); break; } } catch (e) { if (e && e.name === 'AbortError') break; }
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nom; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); break;
      }
      case 'jspcode': {
        const jid = el.getAttribute('data-jid'), op = el.getAttribute('data-op'), j = S.dataE.jsp.find(x => x.id === jid);
        const q = { creer: 'Créer un code Espace JSP pour ' + nomJsp(j) + ' ?', nouveau: 'Remplacer le code de ' + nomJsp(j) + ' ? L\'ancien ne fonctionnera plus.', desactiver: 'Désactiver l\'accès de ' + nomJsp(j) + ' à l\'Espace JSP ?', activer: 'Réactiver l\'accès de ' + nomJsp(j) + ' ?' }[op];
        if (!confirm(q)) break;
        ajouterOp('espacejsp.code', { jid: jid, op: op }, 'Espace JSP de ' + nomJsp(j), 'eval'); break;
      }
      case 'jspcodepartager': {
        const j = S.dataE.jsp.find(x => x.id === el.getAttribute('data-jid')), c = (S.dataE.codesJsp || {})[j.id]; if (!c) break;
        const txt = 'Bonjour, voici le code de ' + j.prenom + ' pour l\'Espace JSP de la section de Truchtersheim : ' + c.code + '\nIl permet de suivre son livret, ses objectifs, ses prochains cours et ses fiches mémo.\nAdresse : ' + location.origin + location.pathname.replace(/index\.html$/, '') +
          '\nSur téléphone : ouvre l\'adresse puis « Ajouter à l\'écran d\'accueil ». Ce code est personnel.';
        if (navigator.share) { try { await navigator.share({ title: 'Espace JSP', text: txt }); } catch (e) { } } else copier(txt);
        break;
      }
      case 'apercu': {
        if (!navigator.onLine) { toast('Il faut du réseau pour l\'aperçu.', true); break; }
        ouvrirPanneau('<h2>👁 Aperçu de l\'Espace JSP</h2><p class="petit">Chargement…</p>');
        try { const r = await appel('espacejsp.apercu', { jid: el.getAttribute('data-jid') }, 'eval', 60000); if (!r.ok) { toast(r.erreur, true); fermerPanneau(); break; } apercu = r; espaceVue = 'accueil'; espaceCycle = null; afficherApercu(); }
        catch (e) { toast(e.message, true); fermerPanneau(); }
        break;
      }

      /* v1.7 */
      case 'todo': {
        const a2 = el.getAttribute('data-a');
        if (a2 === 'vue') { vue = S.vue = el.getAttribute('data-v'); sauver(); rendre(); window.scrollTo(0, 0); }
        else if (a2 === 'jspvue') { vue = S.vue = 'jsp'; jspVue = el.getAttribute('data-v'); if (jspVue === 'carnets') { S.carnetVuAvant = S.carnetVu || ''; S.carnetVu = new Date().toISOString(); } sauver(); rendre(); window.scrollTo(0, 0); }
        else if (a2 === 'jspfiche') { vue = S.vue = 'jsp'; jspVue = 'fiche'; jspSel = el.getAttribute('data-id'); S.jspCycle = null; sauver(); rendre(); window.scrollTo(0, 0); }
        else if (a2 === 'detail') ouvrirDetail(Number(el.getAttribute('data-n')));
        else if (a2 === 'mcprep' || a2 === 'mcutil') agirMC(a2, el);
        else if (a2 === 'soireedate') {
          const dt = el.getAttribute('data-date');
          if (S.soiree && S.soiree.date !== dt && soireeOccupee() && !confirm('La soirée du ' + dateLongue(S.soiree.date) + ' contient des saisies non envoyées : la fermer pour ouvrir celle du ' + dateLongue(dt) + ' ?')) break;
          if (!S.soiree || S.soiree.date !== dt) { const pr = propositions(dt); const ong = (pr.niveaux.length ? pr.niveaux : ['JSP1']).slice(0, MAX_ONGLETS).map(n => nouvelOnglet(dt, n)); S.soiree = { date: dt, onglets: ong, actif: ong[0].id }; }
          vue = S.vue = 'soiree'; sousVue = 'soiree'; sauver(); rendre(); window.scrollTo(0, 0);
        }
        else if (a2 === 'ouvrirdeleg') agir('ouvrirdeleg', el);
        else if (a2 === 'actualiser') agir('actualiser', el);
        else agir(a2, el);
        break;
      }
      case 'sante': chargerSante(); break;
      case 'sauvegarder': {
        const m = el.getAttribute('data-m'); el.disabled = true; el.textContent = 'Sauvegarde…';
        try { const r = await appel('sante.sauvegarder', null, m, 120000); toast(r.ok ? r.message : r.erreur, !r.ok); } catch (e) { toast(e.message, true); }
        chargerSante(); break;
      }
      case 'inclure': { if (!o) break; o.inclus = (o.inclus || []).concat([el.getAttribute('data-jid')]); sauver(); rendre(); break; }
      case 'lvcesoir': lvCeSoir = !lvCeSoir; rendre(); break;
      case 'prognv': progNiv = el.getAttribute('data-v'); rendre(); break;
      case 'jspjour': {
        const n = Number(el.getAttribute('data-n')), v = document.getElementById('jjSel').value, c = (S.data.cours || []).find(x => x.n === n);
        if (c) (S.data.cours || []).filter(x => x.date === c.date).forEach(x => { if (v) x.jspJour = v; else delete x.jspJour; });
        fermerPanneau(); ajouterOp('cours.jspjour', { n: n, jsp: v }, 'JSP du jour · soirée du ' + (c ? dFr(c.date) : 'cours n° ' + n)); break;
      }
      case 'aide': ouvrirAide(el.getAttribute('data-k')); break;
      case 'habvue': habVue = el.getAttribute('data-v'); rendre(); break;
      case 'habniv': habNiv = el.getAttribute('data-v'); rendre(); break;
      case 'habjsp': panneauHab(el.getAttribute('data-j')); break;
      case 'habremettre': panneauHab(el.getAttribute('data-j'), { cat: el.getAttribute('data-cat'), ech: el.getAttribute('data-ech') }); break;
      case 'habtraiter': panneauHabEch(el.getAttribute('data-n')); break;
      case 'hok': {
        const f = document.getElementById('fHab'), v = n => (f.elements[n] ? f.elements[n].value : '').trim(), H = S.dataH, jid = el.getAttribute('data-j'), j = H.jsps.find(x => x.id === jid);
        const retours = [...f.querySelectorAll('input[name=ret]:checked')].map(c => ({ id: c.value, etat: f.elements['etat_' + c.value].value }));
        const a = H.articles.find(x => x.label === v('art')), p = { jsp: j.label, art: v('art'), ex: v('ex'), qte: v('qte') || 1, motif: v('motif'), ech: v('ech'), com: v('com'), retours: retours };
        if (!p.art && !retours.length && !p.ech) { toast('Choisis un article à remettre ou coche un article rendu.', true); break; }
        if (a && a.unite && !p.ex) { toast('Choisis le n° de l\'exemplaire remis (inscrit sur l\'étiquette).', true); break; }
        fermerPanneau();
        // Affichage tout de suite (même sans réseau) ; les données exactes reviennent du Sheet après l'envoi
        H.encours = H.encours.filter(x => !retours.some(r => r.id === x.id));
        if (p.ex) H.exemplaires = H.exemplaires.filter(x => x.code !== p.ex);
        if (a) { H.encours.push({ id: '⏳', jspId: jid, cat: a.cat, detail: sansRef(a.label) + (p.ex ? ' · n° ' + p.ex : ''), qte: Number(p.qte) || 1, date: dFr(auj()) }); if (!a.unite) a.dispo -= Number(p.qte) || 1; }
        const e = p.ech && H.echanges.find(x => x.n === p.ech); if (e) { e.statut = H.clos[0]; e.archive = true; }
        ajouterOp('hab.affecter', p, 'Habillement · ' + j.nom + (a ? ' · ' + a.cat : '') + (retours.length ? ' · ' + retours.length + ' rendu(s)' : ''), 'hab'); break;
      }
      case 'hechok': {
        const f = document.getElementById('fHabE'), n = el.getAttribute('data-n'), H = S.dataH, e = H.echanges.find(x => x.n === n);
        const st = f.elements.statut.value, rp = f.elements.reponse.value.trim();
        fermerPanneau();
        if (e) { e.statut = st; e.reponse = rp; e.archive = H.clos.indexOf(st) >= 0; }
        ajouterOp('hab.echange', { n: n, statut: st, reponse: rp }, 'Demande ' + n + ' : ' + st, 'hab'); break;
      }
      case 'echarch': echArch = el.getAttribute('data-v') === '1'; rendre(); break;
      case 'lienedit': panneauLiens(el.getAttribute('data-iid')); break;
      case 'lienok': case 'lienauto': {
        const iid = el.getAttribute('data-iid'), auto = act === 'lienauto';
        const th = auto ? [] : [...document.querySelectorAll('.liens-l input[name=lt]:checked')].map(x => x.value);
        S.dataE.liens = S.dataE.liens || {};
        if (auto) delete S.dataE.liens[iid]; else S.dataE.liens[iid] = th;
        liensMemo = null; fermerPanneau();
        ajouterOp('livret.lien', auto ? { iid: iid, auto: true } : { iid: iid, themes: th }, 'Liens planning ↔ livret (' + iid + ')', 'eval'); break;
      }
      case 'entretien': panneauEntretien(el.getAttribute('data-jid'), el.getAttribute('data-id')); break;
      case 'entretienok': {
        const f = document.getElementById('fEnt'), v = k => (f.querySelector('[name=' + k + ']').value || '').trim(), jid = el.getAttribute('data-jid'), id = el.getAttribute('data-id');
        if (!v('date')) { toast('Indique la date.', true); break; }
        if (!v('forts') && !v('progres') && !v('objectifs') && !v('notes')) { toast('L\'entretien est vide.', true); break; }
        const e = { jid: jid, date: v('date'), forts: v('forts'), progres: v('progres'), objectifs: v('objectifs'), notes: v('notes') };
        if (id) e.id = id;
        S.dataE.entretiens = S.dataE.entretiens || [];
        const loc = Object.assign({ id: id || 'local-' + uuid().slice(0, 6), par: moi().nom }, e);
        if (id) S.dataE.entretiens = S.dataE.entretiens.map(x => x.id === id ? loc : x); else S.dataE.entretiens.unshift(loc);
        S.dataE.entretiens.sort((a, b) => b.date.localeCompare(a.date));
        fermerPanneau(); ajouterOp('entretien.enregistrer', e, 'Entretien du ' + dFr(e.date), 'eval'); break;
      }
      case 'pause': {
        const jid = el.getAttribute('data-jid'), j = S.dataE.jsp.find(x => x.id === jid);
        ouvrirPanneau('<h2>⏸ Mettre de côté</h2><div class="petit">' + esc(nomJsp(j)) + ' · ' + esc(j.niveau) + '</div><form id="fPause" class="champs" style="margin-top:10px" onsubmit="return false">' +
          '<div class="champ"><label>Depuis</label><input type="date" name="depuis" value="' + auj() + '"></div><div class="champ"><label>Jusqu\'au (facultatif)</label><input type="date" name="jusqua"></div>' +
          '<div class="champ large"><label>Motif</label><input name="motif" placeholder="ex. blessure, inactif…"></div>' +
          '<p class="petit champ large">Pendant ce temps : pas dans les présences ni le livret du soir (on peut l\'ajouter un soir s\'il vient), ni dans les statistiques et alertes. Sans date de fin, jusqu\'à « Reprend ».</p>' +
          '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="pauseok" data-jid="' + esc(jid) + '">Mettre de côté</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>');
        break;
      }
      case 'pauseok': {
        const f = document.getElementById('fPause'), v = k => (f.querySelector('[name=' + k + ']').value || '').trim(), jid = el.getAttribute('data-jid');
        if (v('jusqua') && v('jusqua') < v('depuis')) { toast('La date de fin est avant la date de début.', true); break; }
        if (v('depuis') <= auj() && (!v('jusqua') || v('jusqua') >= auj())) { S.dataE.pauses = S.dataE.pauses || {}; S.dataE.pauses[jid] = { depuis: v('depuis'), jusqua: v('jusqua'), motif: v('motif'), par: moi().nom }; }
        fermerPanneau(); ajouterOp('jsp.pause', { jid: jid, depuis: v('depuis'), jusqua: v('jusqua'), motif: v('motif') }, 'Mise de côté', 'eval'); break;
      }
      case 'reprise': {
        const jid = el.getAttribute('data-jid'); if (S.dataE.pauses) delete S.dataE.pauses[jid];
        ajouterOp('jsp.reprise', { jid: jid }, 'Reprise d\'un JSP', 'eval'); break;
      }
      case 'ouvrirdeleg': {
        const g = prochaineDeleg(); if (!g) break;
        if (S.soiree && S.soiree.date !== g.date && soireeOccupee() && !confirm('La soirée du ' + dateLongue(S.soiree.date) + ' contient des saisies non envoyées.\nElles seront perdues si tu ouvres la délégation. Continuer ?')) break;
        if (S.soiree && S.soiree.date !== g.date) S.soiree = null;
        delete S.delegIgnoree; preparerDelegation();
        vue = S.vue = 'soiree'; sousVue = 'soiree'; sauver(); rendre(); window.scrollTo(0, 0); break;
      }
      case 'passageseul': {
        const jid = el.getAttribute('data-jid'), j = S.dataE.jsp.find(x => x.id === jid), d = passage[jid];
        if (!j || !confirm('Appliquer maintenant pour ' + nomJsp(j) + ' seulement ?\n→ ' + (d === 'passe' ? 'Passe en JSP' + (Number(j.niveau.slice(3)) + 1) : PASSAGE_LIB[d]) + '\nLes autres JSP ne changent pas.')) break;
        ajouterOp('jsp.passage', { decisions: { [jid]: d } }, nomJsp(j) + ' : ' + PASSAGE_LIB[d], 'eval');
        if (['quitte', 'fin', 'spv'].indexOf(d) >= 0) j.statut = 'Archivé'; else if (d === 'passe') j.niveau = 'JSP' + (Number(j.niveau.slice(3)) + 1);
        delete passage[jid]; rendre(); break;
      }
      case 'passageok': {
        const cpt = {}; Object.values(passage).forEach(v => cpt[v] = (cpt[v] || 0) + 1);
        if (!confirm('Valider le passage de niveau ?\n' + Object.keys(PASSAGE_LIB).filter(k => cpt[k]).map(k => '• ' + PASSAGE_LIB[k] + ' : ' + cpt[k]).join('\n') + '\n\nLes niveaux changent dans le Livret. L\'historique est conservé.')) break;
        ajouterOp('jsp.passage', { decisions: Object.assign({}, passage) }, 'Passage de niveau (' + Object.keys(passage).length + ' JSP)', 'eval');
        passage = null; jspVue = 'liste'; rendre(); break;
      }
      case 'jspretirer': {
        const jid = el.getAttribute('data-jid'), j = S.dataE.jsp.find(x => x.id === jid);
        const motif = window.prompt('Retirer ' + nomJsp(j) + ' de la section ?\nMotif (facultatif) :', ''); if (motif === null) break;
        j.statut = 'Archivé'; ajouterOp('jsp.retirer', { jid: jid, motif: motif }, 'Retrait de ' + nomJsp(j), 'eval'); break;
      }
      case 'jspreintegrer': {
        const jid = el.getAttribute('data-jid'), j = S.dataE.jsp.find(x => x.id === jid);
        if (!confirm('Réintégrer ' + nomJsp(j) + ' en ' + j.niveau + ' ?')) break;
        j.statut = 'Actif'; ajouterOp('jsp.reintegrer', { jid: jid, niveau: j.niveau }, 'Réintégration de ' + nomJsp(j), 'eval'); break;
      }
      case 'jspeffacer': {
        const jid = el.getAttribute('data-jid'), j = S.dataE.jsp.find(x => x.id === jid);
        if (!confirm('Effacer définitivement ' + nomJsp(j) + ' ?\nSon nom sera remplacé par « JSP retiré » dans le Livret et les fiches de suivi. Ce n\'est pas réversible.')) break;
        const ok = window.prompt('Pour confirmer, tape EFFACER :', ''); if (!ok || ok.trim().toUpperCase() !== 'EFFACER') { toast('Effacement annulé.'); break; }
        ajouterOp('jsp.effacer', { jid: jid }, 'Effacement d\'un JSP', 'eval');
        jspVue = 'liste'; jspSel = null; rendre(); break;
      }

      /* Suivi des JSP */
      case 'jspvue': jspVue = el.getAttribute('data-v'); if (jspVue === 'carnets') { S.carnetVuAvant = S.carnetVu || ''; S.carnetVu = new Date().toISOString(); sauver(); } rendre(); window.scrollTo(0, 0); break;
      case 'jspniv': jspNiv = el.getAttribute('data-v'); rendre(); break;
      case 'jspfiche': jspSel = el.getAttribute('data-id'); jspVue = 'fiche'; S.jspCycle = null; rendre(); window.scrollTo(0, 0); break;
      case 'jspcycle': S.jspCycle = el.getAttribute('data-v'); rendre(); break;
      case 'rattrape': {
        const sea = el.getAttribute('data-sea'), jid = el.getAttribute('data-jid'), su = S.dataE.suivi && S.dataE.suivi[jid];
        const x = su && su.ratt.find(r => r.sea === sea); if (!x) break;
        const note = window.prompt('Cours du ' + dFr(x.date) + ' rattrapé. Une précision ? (facultatif)', '');
        if (note === null) break;
        x.statut = 'Rattrapé'; x.le = auj(); x.note = note;
        ajouterOp('suivi.rattrapage', { sea: sea, jid: jid, fait: true, note: note }, 'Rattrapage du ' + dFr(x.date), 'eval'); break;
      }
      case 'apctous': apcTous = el.getAttribute('data-v') === '1'; rendre(); break;
      case 'apcouvrir': ouvrirApc(el.getAttribute('data-id')); break;
      case 'qenouveau': { const nv = mesNiveauxQE(); if (!nv.length) break; qeEdit = { niv: nv[0], theme: '', ancienTheme: '', questions: [{ q: '', rep: ['', '', '', ''], bon: 0, expl: '', img: '', actif: true }] }; panneauQE(); break; }
      case 'qemodif': { const niv = el.getAttribute('data-niv'), th = el.getAttribute('data-th'), l = (S.dataE.quizEdition || []).filter(q => q.niv === niv && q.theme === th);
        if (!l.length) { toast('Ce quiz n\'est pas modifiable par toi.', true); break; }
        qeEdit = { niv: niv, theme: th, ancienTheme: th, questions: l.map(q => ({ id: q.id, q: q.q, rep: q.rep.concat(['', '', '', '']).slice(0, 4), bon: q.bon, expl: q.expl, img: q.img, actif: q.actif })) }; panneauQE(); break; }
      case 'qeajq': lireQE(); if (qeEdit.questions.length >= 200) { toast('200 questions au maximum.', true); break; } qeEdit.questions.push({ q: '', rep: ['', '', '', ''], bon: 0, expl: '', img: '', actif: true }); panneauQE();
        { const t = document.querySelectorAll('#fQE textarea'); if (t.length) t[t.length - 1].focus(); } break;
      case 'qesupq': lireQE(); qeEdit.questions.splice(Number(el.getAttribute('data-i')), 1); panneauQE(); break;
      case 'qeimgsuppr': lireQE(); { const x = qeEdit.questions[Number(el.getAttribute('data-i'))]; x.img = ''; delete x.imgData; } panneauQE(); break;
      case 'qesuppr': { if (!qeEdit || !qeEdit.ancienTheme || !confirm('Supprimer le quiz « ' + qeEdit.ancienTheme + ' » et toutes ses questions ?')) break;
        fermerPanneau(); S.dataE.quizEdition = (S.dataE.quizEdition || []).filter(q => !(q.niv === qeEdit.niv && q.theme === qeEdit.ancienTheme));
        ajouterOp('quiz.enregistrer', { niv: qeEdit.niv, theme: qeEdit.ancienTheme, ancienTheme: qeEdit.ancienTheme, supprimer: true }, 'Suppression du quiz « ' + qeEdit.ancienTheme + ' »', 'eval'); qeEdit = null; break; }
      case 'qeok': {
        lireQE(); const Z = qeEdit, e = document.getElementById('errQE'), err = m => { e.textContent = m; e.style.display = 'block'; e.scrollIntoView({ block: 'center' }); };
        if (!Z.theme.trim()) { err('Donne un thème au quiz (de préférence celui du planning).'); break; }
        const qs = []; let pb = '';
        Z.questions.forEach((x, i) => {
          if (pb) return;
          const ch = [], idx = {}; x.rep.forEach((c, k) => { if (c.trim()) { idx[k] = ch.length; ch.push(c.trim()); } });
          if (!x.q.trim() && !ch.length && !x.id) return;
          if (!x.q.trim()) pb = 'Question ' + (i + 1) + ' : écris la question.';
          else if (ch.length < 2) pb = 'Question ' + (i + 1) + ' : il faut au moins 2 réponses.';
          else if (idx[x.bon] === undefined) pb = 'Question ' + (i + 1) + ' : coche la bonne réponse (devant une réponse remplie).';
          else qs.push(Object.assign({ id: x.id || undefined, q: x.q.trim(), rep: ch, bon: idx[x.bon], expl: x.expl.trim(), img: x.img || '', actif: x.actif !== false }, x.imgData ? { imgData: x.imgData } : {}));
        });
        if (pb) { err(pb); break; }
        if (!qs.length) { err('Ajoute au moins une question.'); break; }
        fermerPanneau();
        ajouterOp('quiz.enregistrer', { niv: Z.niv, theme: Z.theme.trim(), ancienTheme: Z.ancienTheme || '', questions: qs }, 'Quiz d\'entraînement « ' + Z.theme.trim() + ' »', 'eval');
        qeEdit = null; break;
      }
      case 'apcnouveau': apcNv = null; panneauNouvelApc(); break;
      case 'apcntype': lireApcN(); apcNv.type = el.getAttribute('data-v'); panneauNouvelApc(); break;
      case 'apcnok': {
        const f = document.getElementById('fApcN'), v = k => (f.elements[k] ? f.elements[k].value : '').trim(), e = document.getElementById('errApcN'), err = m => { e.textContent = m; e.style.display = 'block'; };
        const jids = [...f.querySelectorAll('[name=jid]:checked')].map(x => x.value);
        if (!jids.length) { err('Coche au moins un JSP.'); break; }
        if (apcNv.type === 'livret' && !v('iid')) { err('Choisis la ligne du livret (ou « Sujet libre »).'); break; }
        if (apcNv.type === 'libre' && !v('sujet')) { err('Écris le sujet de l\'APC.'); break; }
        fermerPanneau();
        ajouterOp('apc.creer', { niveau: apcNv.niv, jids: jids, iid: apcNv.type === 'livret' ? v('iid') : '', sujet: apcNv.type === 'libre' ? v('sujet') : '', prevu: v('prevu'), enc: v('enc'), obj: v('obj'), note: v('note') },
          'Nouvel APC ' + apcNv.niv + ' (' + jids.length + ' JSP)', 'eval');
        break;
      }
      case 'apcenreg': {
        const f = document.getElementById('fApc'), id = el.getAttribute('data-id'), l = S.dataE.apc.filter(a => a.id === id), res = {};
        l.forEach(x => { const r = f.querySelector('[name="res-' + x.jid + '"]:checked'); res[x.jid] = { res: r ? r.value : '', obs: (f.querySelector('[name="obs-' + x.jid + '"]').value || '').trim(), annule: f.querySelector('[name="annule-' + x.jid + '"]').checked }; });
        const v = k => (f.querySelector('[name=' + k + ']').value || '').trim();
        if (Object.values(res).some(x => x.res) && !v('enc')) { toast('Indique l\'encadrant de l\'APC avant de noter les résultats.', true); break; }
        fermerPanneau();
        ajouterOp('apc.enregistrer', { apc: { id: id, prevu: v('prevu'), enc: v('enc'), obj: v('obj'), der: v('der'), mat: v('mat'), bilan: v('bilan'), versLivret: f.querySelector('[name=versLivret]').checked, resultats: res } },
          'Enregistrement ' + id, 'eval');
        break;
      }
      case 'reporter': case 'reporttout': {
        const cles = act === 'reporter' ? el.getAttribute('data-cles').split(',') : [].concat(...(S.dataE.report || []).filter(x => x.jsp === el.getAttribute('data-j')).map(x => x.cles));
        if (!cles.length) break;
        const c = new Set(cles); S.dataE.report = (S.dataE.report || []).filter(x => !x.cles.some(k => c.has(k)));
        ajouterOp('livret.reporter', { cles: cles, coche: true }, 'Report GestJSP (' + cles.length + ' éval.)', 'eval'); break;
      }
      case 'viderfiche': {
        if (!o || o.archive || o.archiveEnAttente) break;
        if (!confirm('Vider la fiche de suivi ' + o.niveau + ' ?\nTout ce qui a été saisi dans la fiche est effacé de cet appareil, rien n\'est archivé. Les présences ne sont pas touchées.')) break;
        o.f = preremplir(ficheVide(), S.soiree.date, o.niveau); matFiltre = { veh: '', q: '' };
        sauver(); rendre(); window.scrollTo(0, 0); toast('Fiche ' + o.niveau + ' vidée.'); break;
      }
      case 'lirefiche': lireFiche(el.getAttribute('data-id')); break;
      case 'erratum': {
        const t = (document.getElementById('erratum').value || '').trim(), id = el.getAttribute('data-id');
        if (!t) { toast('Écris d\'abord la correction.', true); break; }
        fermerPanneau(); ajouterOp('fiche.erratum', { id: id, texte: t }, 'Erratum fiche ' + id, 'fiche'); break;
      }
    }
  }

  /** Changements de listes (select avec data-act-change). */
  function agirChange(act, el) {
    if (act === 'bandeau') { try { localStorage.setItem(CLE_BANDEAU, el.checked ? 'oui' : 'non'); } catch (e) { } replie = false; if (S.mode === 'jsp' || apercu) rendreEspace(); else rendre(); return; }
    if (act === 'alreg') return alReglageChange(el);
    if (/^rx/.test(act)) return agirChangeReu(act, el);
    if (/^aso/.test(act)) return agirChangeAsso(act, el);
    if (/^ev/.test(act) && agirChangeEval(act, el)) return;
    if (agirChangeMC(act, el)) return;
    const o = ongletActif();
    switch (act) {
      case 'prepdate': { const p = propositions(el.value || auj()); prep = { date: el.value || auj(), n: Math.max(1, Math.min(MAX_ONGLETS, p.niveaux.length)), niveaux: p.niveaux.slice() }; rendre(); break; }
      case 'prepn': prep.n = Number(el.value); rendre(); break;
      case 'codevoir': ['codeN1', 'codeN2'].forEach(id => { const i = document.getElementById(id); if (i) i.type = el.checked ? 'text' : 'password'; }); break;
      case 'prepniv': prep.niveaux[Number(el.getAttribute('data-i'))] = el.value; break;
      case 'ongletniveau': {
        const vide = !ongletModifie(o);
        o.niveau = el.value; o.p = {}; o.l = {};
        if (vide) o.f = preremplir(ficheVide(), S.soiree.date, o.niveau);
        sauver(); rendre(); break;
      }
      case 'passage': passage[el.getAttribute('data-jid')] = el.value; rendre(); break;
      case 'jspretires': jspRetires = el.checked; rendre(); break;
      case 'qeniv': lireQE(); qeEdit.niv = el.value; panneauQE(); break;
      case 'qeimg': { const i = Number(el.getAttribute('data-i')), f = el.files && el.files[0]; if (!f || !qeEdit) break; lireQE();
        reduireImage(f).then(d => { if (d.length > 2.5e6) { toast('Photo trop lourde, choisis-en une plus petite.', true); return; } qeEdit.questions[i].imgData = d; panneauQE(); }, x => toast(x.message, true)); break; }
      case 'apcnniv': lireApcN(); apcNv.f.jids = []; apcNv.niv = el.value; panneauNouvelApc(); break;
      case 'foncmode': { const b = el.closest('.fonc'), n = b && b.querySelector('.fonc-niv'); if (n) n.hidden = !el.value || el.value === 'N'; break; }
      case 'ccours': { document.querySelectorAll('#fCar .c-autre').forEach(x => x.style.display = el.value === 'autre' ? '' : 'none'); const q = document.getElementById('carQ'); if (q && S.espace) q.innerHTML = questionsCarnet(S.espace, el.value); break; }
      case 'hcat': { const f = document.getElementById('fHab'); document.getElementById('hArt').innerHTML = habOptArt(el.value); habMajEx(); break; }
      case 'hart': habMajEx(); break;
      case 'tcat': { const f = document.getElementById('fEch'); if (f && f.elements.actuelle) f.elements.actuelle.value = tailleHab(el.value); break; }
      case 'matveh': matFiltre.veh = el.value; const r = document.getElementById('matRes'); if (r) r.innerHTML = resultatsMateriel(); break;
    }
  }

  /** Saisie dans la fiche ou les présences : l'état est mis à jour et gardé sur l'appareil, sans redessiner l'écran. */
  function majChamp(ev) {
    if (ev.target.dataset && ev.target.dataset.rxn != null) return reuSaisie(ev.target);
    if (S.em && S.em.verrou || S.mode === 'asso' || S.espaceEnc === 'asso' || S.espaceEnc === 'reu') return;
    if (S.espaceEnc === 'evaluation' && majChampEval(ev)) return;
    const el = ev.target, d = el.dataset || {}, o = ongletActif();
    if (d.pc) { majPrep(el, ev); return; }
    if (d.pcm !== undefined && S.mcOuvert) { if (ev.type !== 'change') return; const x = prepEdit(S.mcOuvert.n), m = x.prep.materiel[Number(d.pcm)]; if (m) { m.ok = el.checked; prepSauver(S.mcOuvert.n); } return; }
    if (d.mcq) { mcPrepQ = el.value; const r = document.getElementById('mcPrepRes'), t = document.createElement('div'); t.innerHTML = mcPreps(); if (r && t.querySelector('#mcPrepRes')) r.innerHTML = t.querySelector('#mcPrepRes').innerHTML; return; }
    if ((d.matq || d.archq || d.lvq || d.jspq || d.memoq) && ev.type !== 'input') return;
    if (d.lvq) { lvQ = el.value; const t = document.getElementById('lvTables'); if (t && o) t.innerHTML = tablesLivret(o); return; }
    if (d.habq) { habQ = el.value; const r = document.getElementById('habRes'), t = document.createElement('div'); t.innerHTML = habListeJsp(); if (r && t.querySelector('#habRes')) r.innerHTML = t.querySelector('#habRes').innerHTML; return; }
    if (d.memoencq) { memoEncQ = el.value; const r = document.getElementById('memoEncRes'); if (r && memosEnc && memosEnc.fichiers) r.innerHTML = listeMemosEnc(); return; }
    if (d.memoq) { memoQ = el.value; const r = document.getElementById('memoRes'), t = document.createElement('div'); t.innerHTML = espaceFiches(ED()); if (r && t.querySelector('#memoRes')) r.innerHTML = t.querySelector('#memoRes').innerHTML; return; }
    if (d.jspq) { jspQ = el.value; const r = document.getElementById('jspRes'); if (r) r.innerHTML = listeJspSeule(); return; } // la liste ne se redessine qu'en tapant (sinon le bouton touché disparaît sous le doigt)
    if (d.matq) { matFiltre.q = el.value; const r = document.getElementById('matRes'); if (r) r.innerHTML = resultatsMateriel(); return; }
    if (d.archq) { archQ = el.value; const r = document.getElementById('archRes'); if (r && S.dataF) { const q = archQ.trim().toLowerCase(); r.innerHTML = listeArchives(S.dataF.index.filter(x => !q || [x.id, x.date.split('-').reverse().join('/'), x.niveau, x.scrib, x.lieu, x.encadrants, x.sequences.join(' ')].join(' ').toLowerCase().indexOf(q) >= 0)); } return; }
    if (!o || vue !== 'soiree') return;
    const f = o.f;
    if (d.f) {
      f[d.f] = el.type === 'checkbox' ? el.checked : el.value;
      if (d.f === 'effectif') f.effectifManuel = true;
      if (d.f === 'sinistre' && ev.type === 'change') { sauver(); rendre(); planifierAuto('fiche', o); return; }
    } else if (d.lieu) {
      const i = f.lieux.indexOf(d.lieu); if (el.checked && i < 0) f.lieux.push(d.lieu); if (!el.checked && i >= 0) f.lieux.splice(i, 1);
    } else if (d.enc) {
      const e = f.encadrants[d.enc] = f.encadrants[d.enc] || { present: false, leader: false };
      e[d.k] = el.checked;
      if (d.k === 'leader' && el.checked && !e.present) { e.present = true; const c = el.parentNode.querySelector('[data-k="present"]'); if (c) c.checked = true; }
      if (d.k === 'present' && !el.checked && e.leader) { e.leader = false; const c = el.parentNode.querySelector('[data-k="leader"]'); if (c) c.checked = false; }
      if (!e.present && !e.leader) delete f.encadrants[d.enc];
    } else if (d.iv !== undefined) {
      f.intervenants[Number(d.iv)] = f.intervenants[Number(d.iv)] || {}; f.intervenants[Number(d.iv)][d.k] = el.value;
    } else if (d.seq !== undefined) {
      f.sequences[Number(d.seq)] = el.value;
    } else if (d.mat !== undefined) {
      const m = f.materiel[Number(d.mat)]; if (m) m[d.k] = el.value;
    } else if (d.icp) {
      const p = o.p[d.niv], l = p && p.lignes[d.jid]; if (l) { l.icp = l.icp || {}; l.icp[d.icp] = el.value.trim(); p.modifie = true; }
    } else if (d.pf) {
      const p = o.p[d.niv]; if (p) { p[d.pf] = el.value; p.modifie = true; if (d.pf === 'type' && ev.type === 'change') { sauver(); rendre(); planifierAuto('pres', o, d.niv); return; } }
    } else if (d.pl) {
      const p = o.p[d.niv]; if (p && p.lignes[d.jid]) { p.lignes[d.jid][d.pl] = el.value; p.modifie = true; }
    } else return;
    majCalculs(); sauverBientot();
    if (d.icp || d.pf || d.pl) planifierAuto('pres', o, d.niv); else planifierAuto('fiche', o);
  }

  function b0(el) { el.closest('.seg').querySelectorAll('.seg-b').forEach(b => b.classList.toggle('présent', b.contains(el))); }
  function marquerLu() {
    const ids = (S.data.notifs || []).filter(x => !x.lu).map(x => x.id);
    if (!ids.length) return;
    setTimeout(() => { S.data.notifs.forEach(x => x.lu = true); sauver(); rendre(); }, 1500);
    ajouterOp('notifs.lu', { ids: ids }, 'Notifications lues');
  }

  // Pas de zoom à deux doigts (ni double-tap) : l'appli garde sa mise en page
  document.addEventListener('gesturestart', e => e.preventDefault());
  document.addEventListener('touchmove', e => { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  document.addEventListener('click', ev => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.getAttribute('data-act');
    if (act === 'sel' || act === 'reporter') return; // géré par « change »
    if (act === 'fermervoile' && ev.target !== el) return;
    ev.preventDefault();
    agir(act, el);
  });
  document.addEventListener('change', ev => {
    const el = ev.target;
    if (el.matches && el.matches('[data-act="sel"]')) return agir('sel', el);
    if (el.matches && el.matches('[data-act="reporter"]')) return agir('reporter', el);
    if (el.type === 'radio' && /^res-/.test(el.name)) { el.closest('.seg').querySelectorAll('.seg-b').forEach(b => b.classList.toggle('on', b.contains(el))); b0(el); return; }
    const a = el.getAttribute && el.getAttribute('data-act-change');
    if (a) return agirChange(a, el);
    majChamp(ev);
  });
  document.addEventListener('input', ev => { if (ev.target.tagName !== 'SELECT' && ev.target.type !== 'checkbox') majChamp(ev); });


  /* =====================================================================
   * v1.20 — ESPACE « ÉVALUATION »
   *  Une séance d'évaluation = un QCM papier (corrigé ici) puis des ateliers en rotation par binômes,
   *  chacun noté par son évaluateur. L'espace est masqué tant que le responsable pédagogique ne l'ouvre pas à tous.
   * ===================================================================== */
  const EV_RANG = { NA: 0, EVA: 1, A: 2 }, EV_SA = 75, EV_SE = 50;
  const evRes = p => p >= EV_SA ? 'A' : p >= EV_SE ? 'EVA' : 'NA';
  const EVD = () => S.evalD || null;
  const evPeda = () => aRole('PEDA');
  const evVisible = () => !!(S.data && !apercuU && (aRole('PEDA') || (S.dataE && S.dataE.evalOuvert)));
  const evClone = x => JSON.parse(JSON.stringify(x));
  const EV_TYPES = [['une', 'Une bonne réponse'], ['plusieurs', 'Plusieurs bonnes réponses'], ['vraifaux', 'Vrai / faux'], ['courte', 'Réponse courte (à écrire)']];
  let evTimer = null, evPollT = 0, evSyncT = 0, evBip = {}, evSel = {}, evQ = '', evNivF = 'Tous', evQform = null, evChargeEnCours = false;

  function evSeance(id) { const D = EVD(); return D ? (D.seances || []).find(s => s.id === id) || null : null; }
  function evJsp(jid) { return ((S.dataE && S.dataE.jsp) || []).find(j => j.id === jid) || null; }
  function evNomJ(jid) { const j = evJsp(jid); return j ? (String(j.prenom || '').trim() + ' ' + String(j.nom || '').trim().charAt(0).toUpperCase() + '.').trim() : 'JSP retiré'; }
  function evNivJ(jid) { const j = evJsp(jid); return j ? j.niveau : ''; }
  function evPersonne(id) { const p = (S.data.personnes || []).find(x => x.id === id); return p ? p.nom : ''; }
  function evCourt(nom) { const p = String(nom || '').trim().split(/\s+/); return p.length > 1 ? p.slice(1).join(' ') + ' ' + p[0].charAt(0) + '.' : nom; }
  function evLigne(iid) {
    const D = EVD(); if (D && D.lignes && D.lignes[iid]) return D.lignes[iid];
    const r = ((S.dataE && S.dataE.ref) || []).find(i => i.id === iid); return r || null;
  }
  function evLibLigne(iid) { const l = evLigne(iid); return l ? l.lib : iid; }
  /** La ligne est-elle évaluée (non hachurée) pour ce niveau ? */
  function evLigneOk(iid, niv) { const l = evLigne(iid); return !!l && String(l.niv || '').indexOf(String(niv).slice(3)) >= 0; }
  function evBanqueQ(id, s) {
    const D = EVD(); if (!D) return null;
    if (!/^QL\d/.test(String(id))) return (D.banque || []).find(q => q.id === id) || null;
    // v1.20.1 : question libre d'une séance (la séance en préparation, celle demandée, ou la séance ouverte)
    const dd = [S.evEdit && S.evEdit.d, s && s.d, S.evOuvre && S.evOuvre.id && (evSeance(S.evOuvre.id) || {}).d].filter(Boolean);
    for (const d of dd) { const x = ((d.qcm || {}).libres || []).find(q => q.id === id); if (x) return x; }
    return null;
  }
  const evBadge = r => r ? '<span class="ev-r res-' + r + '">' + r + '</span>' : '<span class="ev-r ev-vide">·</span>';
  const evMaintenant = () => Date.now() + (S.evOffset || 0);

  /* ----- Synchronisation de l'espace ----- */
  async function evCharger(silencieux) {
    if (!evVisible() || apercuU || evChargeEnCours) return;
    evChargeEnCours = true;
    try {
      const r = await appel('eval.sync', null, 'eval');
      horsLigne = false;
      if (!r.ok) { if (!silencieux && r.auth !== false) toast(r.erreur, true); return; }
      evAppliquerSync(r); evSyncT = Date.now(); sauver();
      if (S.espaceEnc === 'evaluation') rendreFond();
    } catch (e) { horsLigne = true; majEtat(); }
    finally { evChargeEnCours = false; }
  }
  /** Les notes déjà parties sont remplacées par celles du serveur ; celles qui attendent l'envoi restent affichées. */
  function evAppliquerSync(r) {
    const pend = {};
    Object.keys(S.evPend || {}).forEach(g => { const z = g.split('|'); Object.keys(S.evPend[g]).forEach(k => pend[z[0] + '§' + z[1] + '|' + z[2] + '|' + k] = 1); });
    S.outbox.filter(o => o.action === 'eval.notes').forEach(o => o.donnees.notes.forEach(n => pend[o.donnees.id + '§' + o.donnees.type + '|' + o.donnees.at + '|' + n.jid + '|' + n.el] = 1));
    Object.keys(S.evLoc || {}).forEach(sea => Object.keys(S.evLoc[sea]).forEach(k => { if (!pend[sea + '§' + k]) delete S.evLoc[sea][k]; }));
    S.evOffset = (r.serveur || Date.now()) - Date.now();
    S.evalD = r;
    if (S.dataE) S.dataE.evalOuvert = !!r.ouvert;
  }
  async function evPollEtat(id) {
    try {
      const r = await appel('eval.etat', { id: id }, 'eval', 15000);
      if (!r.ok) return;
      S.evOffset = r.serveur - Date.now();
      const s = evSeance(id); if (!s) return;
      const avant = JSON.stringify(s.d && s.d.chrono) + s.statut;
      if (s.d) s.d.chrono = r.chrono; s.statut = r.statut; s.etat = { compte: r.compte, copies: r.copies };
      sauver();
      if (avant !== JSON.stringify(r.chrono) + r.statut || S.evOuvre && S.evOuvre.m === 'pilote') rendreFond();
    } catch (e) { horsLigne = true; majEtat(); }
  }

  /* ----- Notes (enregistrées sur l'appareil, envoyées toutes seules) ----- */
  function evNotesDe(s) {
    const m = {}; (s.notes || []).forEach(n => m[n[0] + '|' + n[1] + '|' + n[2] + '|' + n[3]] = { val: n[4], obs: n[5] || '' });
    const L = (S.evLoc || {})[s.id] || {}; Object.keys(L).forEach(k => m[k] = L[k]);
    return m;
  }
  function evNoter(s, type, at, jid, el, val, obs) {
    S.evLoc = S.evLoc || {}; const L = S.evLoc[s.id] = S.evLoc[s.id] || {};
    L[type + '|' + at + '|' + jid + '|' + el] = { val: val, obs: obs || '' };
    S.evPend = S.evPend || {}; const g = s.id + '|' + type + '|' + at; (S.evPend[g] = S.evPend[g] || {})[jid + '|' + el] = 1;
    sauver();
    const k = 'ev|' + g; clearTimeout(minAuto[k]); minAuto[k] = setTimeout(() => { delete minAuto[k]; evEnvoyer(g); }, 1500);
  }
  function evEnvoyer(g) {
    const pend = S.evPend && S.evPend[g]; if (!pend || apercuU) return;
    const z = g.split('|'), sea = z[0], type = z[1], at = z[2], L = (S.evLoc || {})[sea] || {};
    const notes = Object.keys(pend).map(k => { const i = k.indexOf('|'), jid = k.slice(0, i), el = k.slice(i + 1), v = L[type + '|' + at + '|' + k] || { val: '' }; return { jid: jid, el: el, val: v.val, obs: v.obs || '' }; });
    delete S.evPend[g];
    const op = S.outbox.find(o => o.action === 'eval.notes' && o.meta && o.meta.g === g && !enVol.has(o.cle) && !o.essais);
    if (op) { const m = {}; op.donnees.notes.concat(notes).forEach(n => m[n.jid + '|' + n.el] = n); op.donnees.notes = Object.keys(m).map(k => m[k]); op.cree = new Date().toISOString(); }
    else S.outbox.push({ cle: uuid(), action: 'eval.notes', donnees: { id: sea, type: type, at: at, notes: notes }, libelle: type === 'QCM' ? 'Correction du QCM ' + at : type === 'FINAL' ? 'Résultats corrigés' : 'Notes d\'atelier',
      module: 'eval', meta: { auto: 'eval', g: g }, cree: new Date().toISOString() });
    sauver(); majEtat(); traiterFile();
  }
  const evAttente = () => Object.keys(S.evPend || {}).length + S.outbox.filter(o => o.action === 'eval.notes').length;

  /* ----- Calcul des résultats (même règle que le serveur) ----- */
  function evResAtelier(at, nj) {
    const v = []; let secu = false;
    (at.lignes || []).forEach(l => { const n = nj['L:' + l.iid]; if (n && EV_RANG[n] !== undefined) { v.push(EV_RANG[n]); if (l.secu && n === 'NA') secu = true; } });
    (at.libres || []).forEach(c => { const n = nj['C:' + c.id]; if (n && EV_RANG[n] !== undefined) v.push(EV_RANG[n]); });
    if (!v.length) return ''; if (secu) return 'NA';
    return evRes(v.reduce((a, x) => a + x, 0) / (v.length * 2) * 100);
  }
  function evResultats(s) {
    const d = s.d || {}, N = evNotesDe(s), parJ = {};
    const J = jid => parJ[jid] = parJ[jid] || { at: {}, ateliers: {}, qcmRep: null, qcmV: '', livret: {}, src: {}, final: {}, obs: {} };
    Object.keys(N).forEach(k => {
      const p = k.split('|'), type = p[0], at = p[1], jid = p[2], el = p.slice(3).join('|'), v = N[k].val; if (!v) return;
      const o = J(jid);
      if (type === 'ATELIER') { (o.at[at] = o.at[at] || {})[el] = v; if (el === '_obs') o.obs[at] = v; }
      else if (type === 'QCM') { if (el !== '_rem') { o.qcmRep = o.qcmRep || {}; o.qcmRep[el] = v; o.qcmV = at; } }
      else if (type === 'FINAL') o.final[el] = v;
    });
    const min = (a, b) => !a ? b : EV_RANG[a] <= EV_RANG[b] ? a : b;
    Object.keys(parJ).forEach(jid => {
      const o = parJ[jid];
      (d.ateliers || []).forEach(at => {
        const nj = o.at[at.id]; if (!nj) return;
        const r = evResAtelier(at, nj); if (r) o.ateliers[at.id] = r;
        (at.lignes || []).forEach(l => { const v = nj['L:' + l.iid]; if (EV_RANG[v] !== undefined) { o.livret[l.iid] = min(o.livret[l.iid], v); (o.src[l.iid] = o.src[l.iid] || []).push(at.nom + ' : ' + v); } });
      });
      if (o.qcmRep) {
        let got = 0, max = 0; const parL = {};
        (((d.qcm || {}).versions || {})[o.qcmV] || Object.keys(o.qcmRep)).forEach(qid => {
          const q = evBanqueQ(qid, s), v = o.qcmRep[qid]; if (!q || !v) return;
          const g = v === 'J' ? q.pts : v === 'P' ? q.pts / 2 : 0; got += g; max += q.pts;
          if (q.iid) { const z = parL[q.iid] = parL[q.iid] || [0, 0]; z[0] += g; z[1] += q.pts; }
        });
        o.qcm = max ? { got: Math.round(got * 10) / 10, max: max, pct: Math.round(got / max * 100), res: evRes(got / max * 100) } : null;
        Object.keys(parL).forEach(iid => { const p = Math.round(parL[iid][0] / parL[iid][1] * 100), r = evRes(p); o.livret[iid] = min(o.livret[iid], r); (o.src[iid] = o.src[iid] || []).push('QCM : ' + p + ' %'); });
      }
      Object.keys(o.final).forEach(iid => { o.livret[iid] = o.final[iid]; (o.src[iid] = o.src[iid] || []).push('corrigé : ' + o.final[iid]); });
    });
    return parJ;
  }

  /* ----- Binômes et rotation ----- */
  /** Présents du soir pour les niveaux de la séance (présences de la Soirée), sinon tous les JSP actifs (hors pause). */
  function evPresents(s) {
    const E = S.dataE || {}, out = [], sources = [];
    s.niveaux.forEach(n => {
      const det = (E.seancesAppli || {})[s.date + '|' + n];
      if (det && det.lignes && det.lignes.length) { sources.push(n); det.lignes.filter(l => l.pres !== 'Absent').forEach(l => out.push(l.jid)); }
      else (E.jsp || []).filter(j => j.niveau === n).forEach(j => out.push(j.id));
    });
    // v1.20.1 : un JSP mis de côté (ou qui n'est plus actif) n'est jamais proposé, même s'il figure sur la fiche du soir
    return { jids: out.filter((x, i, a) => a.indexOf(x) === i && evDispo(x)), saisies: sources };
  }
  function evDispo(jid) { const j = evJsp(jid); return !!j && j.statut === 'Actif' && !enPause(jid); }
  function evMelanger(l) { const a = l.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function evTirer(jids, melange) {
    const parN = {}; evMelanger(jids).forEach(j => (parN[evNivJ(j)] = parN[evNivJ(j)] || []).push(j));
    const niv = Object.keys(parN).sort();
    let ordre = [];
    if (melange) { const tous = []; niv.slice().reverse().forEach(n => parN[n].forEach(j => tous.push(j))); while (tous.length > 1) ordre.push([tous.shift(), tous.pop()]); if (tous.length) ordre.push([tous.shift()]); }
    else {
      // v1.20.1 : chaque niveau reste entre lui. Nombre impair : trinôme DANS le niveau ; un niveau d'un seul JSP : il passe seul.
      niv.forEach(n => { const l = parN[n], bn = []; while (l.length > 1) bn.push([l.shift(), l.shift()]); if (l.length) { if (bn.length) bn[bn.length - 1].push(l.shift()); else bn.push([l.shift()]); } bn.forEach(b => ordre.push(b)); });
      return evMelanger(ordre);
    }
    const seul = ordre.findIndex(b => b.length === 1);
    if (seul >= 0 && ordre.length > 1) { const j = ordre.splice(seul, 1)[0][0]; ordre[ordre.length - 1].push(j); } // nombre impair : un trinôme
    return evMelanger(ordre);
  }
  const evNbTours = d => Math.max((d.binomes || []).length, (d.ateliers || []).length, 1);
  function evAtelierDe(d, b, t) { const T = evNbTours(d), i = (b + t - 1) % T; return i < (d.ateliers || []).length ? i : -1; }
  function evBinomeDe(d, a, t) { const T = evNbTours(d), b = ((a - (t - 1)) % T + T) % T; return b < (d.binomes || []).length ? b : -1; }
  function evHeureTour(d, t) { const m = minutes(d.debut || '19:40'); return m == null ? '' : hhmm(m + (t - 1) * ((d.tour || 12) + (d.changement || 0))).replace(':', 'h'); }

  /* ----- Chrono commun ----- */
  function evChronoEtat(c) {
    if (!c || !c.etat || c.etat === 'attente') return { etat: 'attente', reste: null, tour: c ? c.tour : null };
    if (c.etat === 'fini') return { etat: 'fini', reste: 0, tour: c.tour };
    const now = c.pauseA || evMaintenant(), reste = Math.round((c.duree - (now - c.debut)) / 1000);
    return { etat: c.etat, reste: reste, tour: c.tour };
  }
  const evMmss = s => (s < 0 ? '+' : '') + pad(Math.floor(Math.abs(s) / 60)) + ':' + pad(Math.abs(s) % 60);
  function evBipper(fort) {
    try { if (navigator.vibrate) navigator.vibrate(fort ? [400, 150, 400, 150, 400] : [250, 120, 250]); } catch (e) { }
    try {
      const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
      const ctx = evBip.ctx = evBip.ctx || new A(), o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = fort ? 880 : 660; o.connect(g); g.connect(ctx.destination); g.gain.value = .25;
      o.start(); o.stop(ctx.currentTime + (fort ? .9 : .4));
    } catch (e) { }
  }
  function evMajTimers() {
    clearInterval(evTimer); evTimer = null;
    if (S.espaceEnc !== 'evaluation' || !EVD()) return;
    const o = S.evOuvre, vivant = o && ['pilote', 'atelier', 'qcm', 'synthese'].indexOf(o.m) >= 0 ? evSeance(o.id) : null;
    const tic = () => {
      if (S.espaceEnc !== 'evaluation') { clearInterval(evTimer); evTimer = null; return; }
      if (vivant && vivant.statut !== 'Validée') {
        const e = evChronoEtat(vivant.d && vivant.d.chrono), el = document.getElementById('evChrono');
        if (el && e.reste != null) { el.textContent = evMmss(e.reste); el.classList.toggle('fin', e.reste <= 60); el.classList.toggle('depasse', e.reste < 0); }
        if (e.etat === 'marche') {
          const k = vivant.id + '|' + e.tour;
          if (e.reste <= 60 && e.reste > 0 && !evBip[k + '|1']) { evBip[k + '|1'] = 1; evBipper(false); }
          if (e.reste <= 0 && !evBip[k + '|0']) { evBip[k + '|0'] = 1; evBipper(true); toast(e.tour === 0 ? 'Fin du QCM !' : 'Fin du tour ' + e.tour + ' : on change d\'atelier !'); }
        }
        if (Date.now() - evPollT > 15000 && navigator.onLine) { evPollT = Date.now(); evPollEtat(vivant.id); }
      } else if (Date.now() - evSyncT > 120000 && navigator.onLine && !S.outbox.length) { evSyncT = Date.now(); evCharger(true); }
    };
    tic(); evTimer = setInterval(tic, 1000);
  }

  /* ----- Rendu ----- */
  function evVues() { const D = EVD(); return evPeda() ? ['seances', 'quest', 'res', 'jsp'] : ['seances'].concat(D && (D.seances || []).some(s => s.statut === 'Validée') ? ['res'] : []); }
  function rendreEval() {
    if (!evVisible()) { S.espaceEnc = 'section'; sauver(); return rendre(); }
    clearInterval(mcTimer); mcTimer = null;
    const y = window.scrollY, D = EVD(), o = S.evOuvre;
    if (!D || Date.now() - evSyncT > 60000) setTimeout(() => evCharger(true), 0);
    let contenu, large = false;
    if (!D) contenu = '<div class="vide">Chargement de l\'espace Évaluation…<br><span class="petit">Il faut du réseau la première fois.</span></div>';
    else if (o && (o.m === 'fiche' || (o.m === 'prep' && !o.id && S.evEdit) || evSeance(o.id))) { large = ['synthese', 'plan', 'atelier', 'qcm'].indexOf(o.m) >= 0; contenu = evVueOuverte(o); }
    else {
      S.evOuvre = null;
      const v = S.evVue = evVues().indexOf(S.evVue) >= 0 ? S.evVue : 'seances';
      contenu = v === 'quest' ? evVueBanque() : v === 'res' ? evVueResultats() : v === 'jsp' ? evVueJsp() : evVueSeances();
    }
    const ong = (id, ic, lib) => '<button data-act="evvue" data-v="' + id + '" class="' + (S.evVue === id && !S.evOuvre ? 'actif' : '') + '"><span class="ico">' + ic + '</span>' + lib + '</button>';
    const L = { seances: ['🎯', 'Séances'], quest: ['📝', 'Questions'], res: ['📊', 'Résultats'], jsp: ['🎓', 'JSP'] };
    app.innerHTML = '<div class="haut" id="haut">' + entete('Évaluation', moi().nom, basculeEnc(), 'ev') + '<button class="etat" id="etat" data-act="actualiser"></button></div>' +
      '<main' + (large ? ' class="large"' : '') + '>' + contenu + '</main>' +
      (S.evVue === 'quest' && !S.evOuvre && evPeda() ? '<button class="fab" data-act="evqnouv">＋ Question</button>' : '') +
      '<nav class="nav">' + evVues().map(v => ong(v, L[v][0], L[v][1])).join('') + '</nav>';
    window.scrollTo(0, y); majEtat(); majHaut(); evMajTimers();
  }
  function evVueOuverte(o) {
    const s = evSeance(o.id);
    switch (o.m) {
      case 'prep': return evVuePrep(s);
      case 'binomes': return evVueBinomes(s);
      case 'plan': return evVuePlan(s);
      case 'pilote': return evVuePilote(s);
      case 'atelier': return evVueAtelier(s);
      case 'qcm': return evVueQcm(s);
      case 'synthese': return evVueSynthese(s);
      case 'fiche': return evVueFicheJsp(o.jid);
    }
    S.evOuvre = null; return evVueSeances();
  }
  const evRetour = (lib, act, extra) => '<button class="btn lien" data-act="' + (act || 'evfermer') + '"' + (extra || '') + '>‹ ' + lib + '</button>';
  const evNivBadges = l => l.map(n => '<span class="badge">' + n + '</span>').join(' ');
  const EV_STATUT_CL = { 'Préparation': 'attente', 'En cours': 'revoir', 'Terminée': 'brouillon', 'Validée': 'valide' };

  /* Séances */
  function evVueSeances() {
    const D = EVD(), peda = evPeda(), a = auj();
    const l = (D.seances || []).slice().sort((x, y) => x.date.localeCompare(y.date));
    const avenir = l.filter(s => s.statut !== 'Validée'), passees = l.filter(s => s.statut === 'Validée').reverse();
    const visi = peda ? '<div class="bloc ev-visi' + (D.ouvert ? ' ouvert' : '') + '"><div class="ev-visi-l"><div><b>' + (D.ouvert ? '👁 Visible par tous' : '🔒 Masqué : toi seul le vois') + '</b>' +
      '<div class="petit">' + (D.ouvert ? 'Encadrants : bouton « Évaluation » dans le bandeau. JSP : la photographie des séances validées.' : 'Encadrants et JSP ne voient rien de cet espace.') + '</div></div>' +
      '<button class="interr' + (D.ouvert ? ' on' : '') + '" role="switch" aria-checked="' + !!D.ouvert + '" aria-label="Montrer l\'espace Évaluation à tous" data-act="evvisi"><span></span></button></div>' +
      (!D.ouvert && avenir.some(s => s.date >= a && (s.d.ateliers || []).some(x => x.ev && x.ev !== moi().id)) ? '<div class="alerte" style="margin:10px 0 0">Pense à l\'ouvrir à tous avant la séance : sinon les évaluateurs ne verront pas leur atelier.</div>' : '') + '</div>' : '';
    const carte = s => {
      const r = s.role || {}, d = s.d || {}, nA = (d.ateliers || []).length, nB = (d.binomes || []).length;
      const mesAt = (d.ateliers || []).filter(x => (r.ateliers || []).indexOf(x.id) >= 0);
      let b = '';
      if (peda) {
        if (s.statut === 'Validée') b = '<button class="btn contour" data-act="evouvrir" data-m="synthese" data-id="' + s.id + '">Voir la synthèse</button>';
        else b = '<button class="btn contour" data-act="evouvrir" data-m="prep" data-id="' + s.id + '">Préparer</button>' +
          '<button class="btn contour" data-act="evouvrir" data-m="binomes" data-id="' + s.id + '">Binômes' + (nB ? ' (' + nB + ')' : '') + '</button>' +
          (nB && nA ? '<button class="btn contour" data-act="evouvrir" data-m="plan" data-id="' + s.id + '">Plan</button>' : '') +
          '<button class="btn principal" data-act="evouvrir" data-m="pilote" data-id="' + s.id + '">' + (s.statut === 'En cours' ? '⏱ Piloter' : '▶ Lancer') + '</button>' +
          (s.statut !== 'Préparation' ? '<button class="btn vert" data-act="evouvrir" data-m="synthese" data-id="' + s.id + '">Synthèse</button>' : '');
      } else if (s.statut !== 'Validée') {
        b = mesAt.map(x => '<button class="btn principal" data-act="evouvrir" data-m="atelier" data-id="' + s.id + '" data-at="' + x.id + '">🎯 Mon atelier : ' + esc(x.nom) + '</button>').join('') +
          (r.correcteur ? '<button class="btn principal" data-act="evouvrir" data-m="qcm" data-id="' + s.id + '">📝 Corriger le QCM</button>' : '') +
          (r.pilote ? '<button class="btn contour" data-act="evouvrir" data-m="pilote" data-id="' + s.id + '">⏱ Chrono</button>' : '');
      } else b = '<button class="btn contour" data-act="evvue" data-v="res">Voir les résultats</button>';
      const e = evChronoEtat(d.chrono);
      return '<div class="carte-l"><div class="ligne-haut"><span class="statut ' + (EV_STATUT_CL[s.statut] || '') + '">' + esc(s.statut) + '</span>' + evNivBadges(s.niveaux) +
        (s.statut === 'En cours' && e.tour != null ? '<span class="petit">' + (e.tour === 0 ? 'QCM' : 'tour ' + e.tour) + '</span>' : '') + '</div>' +
        '<div class="titre" style="margin-top:4px"><b>' + esc(s.titre) + '</b></div><div class="meta">' + esc(Maj(dateLongue(s.date))) +
        (nA ? ' · ' + nA + ' atelier' + (nA > 1 ? 's' : '') : '') + (d.qcm && d.qcm.actif && Object.keys(d.qcm.versions || {}).length ? ' · QCM ' + d.qcm.duree + ' min' : '') + '</div>' +
        (!peda && (mesAt.length || r.correcteur) && s.statut !== 'Validée' ? '<div class="petit" style="margin-top:4px">Ton rôle : ' + esc(mesAt.map(x => 'évaluateur « ' + x.nom + ' »').concat(r.correcteur ? ['correction du QCM'] : []).join(', ')) + '</div>' : '') +
        '<div class="lead-b">' + b + '</div></div>';
    };
    return visi +
      (peda ? '<div class="btns" style="margin:0 0 12px"><button class="btn principal" data-act="evnouvelle">＋ Nouvelle séance d\'évaluation</button></div>' : '') +
      (avenir.length ? '<h3 class="ev-h">À venir et en cours</h3>' + avenir.map(carte).join('') : '<div class="vide">' + (peda ? 'Aucune séance en préparation.' : 'Aucune séance d\'évaluation pour toi en ce moment.') + '</div>') +
      (passees.length ? '<h3 class="ev-h">Séances validées</h3>' + passees.slice(0, 12).map(carte).join('') : '');
  }

  /* Préparation (responsable pédagogique) */
  function evEdit(s) {
    if (!S.evEdit || S.evEdit.id !== (s ? s.id : null)) S.evEdit = s ? { id: s.id, date: s.date, titre: s.titre, niveaux: s.niveaux.slice(), d: evClone(s.d || {}) } : null;
    return S.evEdit;
  }
  function evNouvelle() {
    const d = { tour: 12, changement: 2, debut: '19:40', photo: true, pilote: moi().id, qcm: { actif: true, duree: 15, correcteur: '', versions: {} }, ateliers: [], binomes: [] };
    S.evEdit = { id: null, tmp: 'n' + Date.now(), date: plusJours(auj(), 7), titre: 'Évaluation formative', niveaux: [], d: d, modif: true };
    S.evOuvre = { m: 'prep', id: null }; sauver(); rendre(); window.scrollTo(0, 0);
  }
  function evVuePrep(s) {
    const E = s ? evEdit(s) : S.evEdit; if (!E) { S.evOuvre = null; return evVueSeances(); }
    const d = E.d, q = d.qcm = d.qcm || { actif: true, duree: 15, correcteur: '', versions: {} };
    const pers = (S.data.personnes || []).filter(p => !p.renfort || p.code).map(p => ({ v: p.id, t: p.nom }));
    const enAttente = S.outbox.some(o => o.action === 'eval.seance' && o.meta && o.meta.tmp && o.meta.tmp === E.tmp);
    const nivQ = E.niveaux.length ? E.niveaux : [];
    const versions = nivQ.map(n => {
      const l = (q.versions[n] || []), pts = l.reduce((a, id) => a + ((evBanqueQ(id) || {}).pts || 0), 0);
      return '<div class="ev-ver"><b>' + n + '</b><span class="petit">' + l.length + ' question' + (l.length > 1 ? 's' : '') + ' · ' + String(pts).replace('.', ',') + ' pt</span>' +
        '<button class="btn contour" data-act="evqchoisir" data-v="' + n + '">Choisir</button></div>';
    }).join('');
    const ateliers = (d.ateliers || []).map((a, i) => {
      const nL = (a.lignes || []).length, nS = (a.lignes || []).filter(l => l.secu).length, mau = E.niveaux.length && (a.lignes || []).some(l => !E.niveaux.some(n => evLigneOk(l.iid, n)));
      return '<div class="ev-at"><div class="ev-at-t"><span class="ev-num">' + (i + 1) + '</span><input data-evf="at.nom" data-i="' + i + '" value="' + esc(a.nom) + '" placeholder="Nom de l\'atelier" aria-label="Nom de l\'atelier">' +
        '<button class="btn lien" data-act="evatsuppr" data-i="' + i + '" aria-label="Retirer l\'atelier">✕</button></div>' +
        '<div class="champs" style="margin-top:6px"><div class="champ"><label>Évaluateur</label><select data-act-change="evfsel" data-k="at.ev" data-i="' + i + '">' + options(pers, a.ev, '— à choisir —') + '</select></div>' +
        '<div class="champ"><label>Lieu, matériel</label><input data-evf="at.lieu" data-i="' + i + '" value="' + esc(a.lieu || '') + '"></div></div>' +
        (a.ev && (d.ateliers || []).filter(x => x.ev === a.ev).length > 1 ? '<div class="petit" style="color:var(--rouge-fonce)">⚠️ ' + esc(evPersonne(a.ev)) + ' a déjà un autre atelier pendant les mêmes tours.</div>' : '') +
        (nL || (a.libres || []).length ? '<ul class="ev-at-liste">' + (a.lignes || []).map(l => '<li>' + (l.secu ? '🛡 ' : '') + esc(evLibLigne(l.iid)) + '</li>').join('') + (a.libres || []).map(c => '<li class="petit">✎ ' + esc(c.lib) + ' (hors livret)</li>').join('') + '</ul>' : '') +
        '<div class="ev-at-l"><span>' + (nL ? nL + ' ligne' + (nL > 1 ? 's' : '') + ' du livret' + (nS ? ' · ' + nS + ' sécurité' : '') : '<b>Aucune ligne choisie</b>') + ((a.libres || []).length ? ' · ' + a.libres.length + ' critère(s) libre(s)' : '') + '</span>' +
        '<button class="btn contour" data-act="evatlignes" data-i="' + i + '">Lignes notées</button></div>' + (mau ? '<div class="petit">Une ligne est hachurée pour tous les niveaux choisis : elle ne sera notée pour personne.</div>' : '') + '</div>';
    }).join('');
    const modeles = (EVD().modeles || []);
    const fin = (() => { const m = minutes(d.debut); return m == null ? '' : hhmm(m + evNbTours(d) * (d.tour || 12) + (evNbTours(d) - 1) * (d.changement || 0)).replace(':', 'h'); })();
    return evRetour('Séances') + '<h2 class="titre-vue">' + (E.id ? 'Préparer la séance' : 'Nouvelle séance') + (E.modif ? ' <span class="statut attente">non enregistrée</span>' : '') + '</h2>' +
      '<div class="bloc"><div class="champs"><div class="champ large"><label>Titre</label><input data-evf="titre" value="' + esc(E.titre) + '"></div>' +
      '<div class="champ"><label>Date</label><input type="date" data-evf="date" value="' + esc(E.date) + '"></div>' +
      '<div class="champ"><label>Pilote du chrono</label><select data-act-change="evfsel" data-k="pilote">' + options(pers, d.pilote || moi().id) + '</select></div>' +
      '<div class="champ large"><label>Niveaux évalués</label><div class="cases">' + NIVX.map(n => '<label><input type="checkbox" data-evniv="' + n + '"' + (E.niveaux.indexOf(n) >= 0 ? ' checked' : '') + '> ' + n + '</label>').join('') + '</div></div>' +
      '<div class="champ large"><div class="cases"><label><input type="checkbox" data-evf="photo"' + (d.photo !== false ? ' checked' : '') + '> Montrer leur photographie aux JSP une fois la séance validée</label></div></div></div></div>' +
      '<div class="bloc"><div class="bloc-tete"><h3>Le QCM papier</h3><div class="cases"><label><input type="checkbox" data-evf="qcm.actif"' + (q.actif !== false ? ' checked' : '') + '> Au programme</label></div></div>' +
      (q.actif !== false ? '<div class="champs" style="margin-top:8px"><div class="champ"><label>Durée (min)</label><input type="number" min="5" max="60" data-evf="qcm.duree" value="' + esc(q.duree || 15) + '"></div>' +
        '<div class="champ"><label>Corrigé par</label><select data-act-change="evfsel" data-k="qcm.correcteur">' + options(pers, q.correcteur, '— moi —') + '</select></div></div>' +
        (nivQ.length ? '<div style="margin-top:8px">' + versions + '</div>' +
          '<h4 class="ev-h4">Questions libres de cette séance</h4>' + ((q.libres || []).map((x, k) => '<div class="ev-lg"><div><div>' + esc(x.q) + '</div><div class="petit">' + esc((x.niv || []).join(', ') || 'aucun niveau') + ' · ' + esc(EV_TYPES.find(z => z[0] === x.type)[1]) + ' · ' + String(x.pts).replace('.', ',') + ' pt</div></div>' +
            '<button class="btn contour" data-act="evqlibre" data-k="' + k + '">Modifier</button></div>').join('') || '<p class="petit">Une question écrite pour ce soir seulement, pour un ou plusieurs niveaux.</p>') +
          '<div class="btns"><button class="btn contour" data-act="evqlibre" data-k="-1">＋ Question libre</button></div>'
          : '<p class="petit">Choisis d\'abord les niveaux : une version du QCM par niveau.</p>') +
        (E.id ? '<div class="btns"><button class="btn contour" data-act="evimprimer" data-v="copies" data-id="' + E.id + '">🖨 Imprimer les copies</button><button class="btn contour" data-act="evimprimer" data-v="corrige" data-id="' + E.id + '">🖨 Imprimer le corrigé</button></div>' : '') : '') + '</div>' +
      '<div class="bloc"><h3>Ateliers et évaluateurs</h3>' + (ateliers || '<p class="petit">Aucun atelier pour l\'instant.</p>') +
      '<div class="btns"><button class="btn contour" data-act="evatajout">＋ Atelier</button>' + (modeles.length ? '<select data-act-change="evatmodele" aria-label="Atelier depuis un modèle"><option value="">＋ Depuis un modèle…</option>' + modeles.map(m => '<option value="' + esc(m.id) + '">' + esc(m.nom) + '</option>').join('') + '</select>' : '') + '</div></div>' +
      '<div class="bloc"><h3>Rotation</h3><div class="champs"><div class="champ"><label>Début des ateliers</label><input type="time" data-evf="debut" value="' + esc(d.debut || '19:40') + '"></div>' +
      '<div class="champ"><label>Durée d\'un tour (min)</label><input type="number" min="3" max="40" data-evf="tour" value="' + esc(d.tour || 12) + '"></div>' +
      '<div class="champ"><label>Changement (min)</label><input type="number" min="0" max="10" data-evf="changement" value="' + esc(d.changement || 0) + '"></div></div>' +
      '<p class="petit">' + evNbTours(d) + ' tour(s) · fin des ateliers vers ' + fin + (d.binomes && d.binomes.length ? ' · ' + d.binomes.length + ' binôme(s)' : ' · binômes à faire') + '</p></div>' +
      '<div class="btns"><button class="btn principal" data-act="evenreg"' + (enAttente ? ' disabled' : '') + '>' + (enAttente ? 'Envoi en attente…' : 'Enregistrer') + '</button>' +
      (E.id ? '<button class="btn contour" data-act="evouvrir" data-m="binomes" data-id="' + E.id + '">Binômes ›</button><button class="btn contour" data-act="evprevenir" data-id="' + E.id + '">📣 Prévenir les évaluateurs</button>' : '') + '</div>' +
      (E.id ? '<div class="btns"><button class="btn lien" data-act="evsuppr" data-id="' + E.id + '">Supprimer la séance</button></div>' : '');
  }
  function evPanneauLignes(i) {
    const E = S.evEdit, a = E && E.d.ateliers[i]; if (!a) return;
    const nivs = E.niveaux.length ? E.niveaux : NIVX, q = (evSel.lq || '').toLowerCase();
    const ref = ((S.dataE && S.dataE.ref) || Object.keys(EVD().lignes || {}).map(k => Object.assign({ id: k }, EVD().lignes[k])));
    const pris = new Set((a.lignes || []).map(l => l.iid)), ailleurs = {};
    E.d.ateliers.forEach((z, j) => { if (j !== i) (z.lignes || []).forEach(l => (ailleurs[l.iid] = ailleurs[l.iid] || []).push(z.nom || 'Atelier ' + (j + 1))); });
    const prop = ref.filter(r => nivs.some(n => String(r.niv).indexOf(n.slice(3)) >= 0) && (!q || (r.lib + ' ' + r.partie).toLowerCase().indexOf(q) >= 0)).slice(0, 60);
    const pan = document.querySelector('.panneau'), haut = pan ? pan.scrollTop : 0;
    const nivTxt = r => NIVX.filter(n => String(r.niv || '').indexOf(n.slice(3)) >= 0).join(' ');
    ouvrirPanneau('<h2>' + esc(a.nom || 'Atelier ' + (i + 1)) + '</h2><p class="petit">Le texte des lignes vient du livret fédéral (identique à GestJSP). Une ligne hachurée pour un niveau n\'est pas notée pour ses JSP.</p>' +
      '<h3 style="margin:10px 0 4px">Lignes notées (' + (a.lignes || []).length + ')</h3>' + ((a.lignes || []).map((l, k) => '<div class="ev-lg"><div><div>' + esc(evLibLigne(l.iid)) + '</div><div class="petit">' + esc((evLigne(l.iid) || {}).partie || '') + ' · ' + esc(nivTxt(evLigne(l.iid) || {})) + '</div></div>' +
        '<button class="ev-secu' + (l.secu ? ' on' : '') + '" data-act="evlsecu" data-i="' + i + '" data-k="' + k + '">Sécurité</button><button class="btn lien" data-act="evlsuppr" data-i="' + i + '" data-k="' + k + '" aria-label="Retirer">✕</button></div>').join('') || '<p class="petit">Aucune ligne.</p>') +
      '<h3 style="margin:12px 0 4px">Critères libres (hors livret, non reportés)</h3>' + ((a.libres || []).map((c, k) => '<div class="ev-lg"><div>' + esc(c.lib) + '</div><button class="btn lien" data-act="evcsuppr" data-i="' + i + '" data-k="' + k + '">✕</button></div>').join('')) +
      '<div class="ev-ajout"><input id="evLibre" placeholder="Ex. communication dans le binôme"><button class="btn contour" data-act="evcajout" data-i="' + i + '">Ajouter</button></div>' +
      '<h3 style="margin:12px 0 4px">Ajouter une ligne du livret</h3><input class="ev-cherche" data-evlq="1" data-i="' + i + '" placeholder="Chercher (mot, partie)…" value="' + esc(evSel.lq || '') + '">' +
      '<div id="evLgProp">' + prop.map(r => { const k = (a.lignes || []).findIndex(l => l.iid === r.id);
        return '<div class="ev-lg' + (k >= 0 ? ' pris' : '') + '"><div><div>' + (k >= 0 ? '✓ ' : '') + esc(r.lib) + '</div><div class="petit">' + esc(r.partie || '') + ' · ' + esc(nivTxt(r)) + (ailleurs[r.id] ? ' · <b>déjà dans « ' + esc(ailleurs[r.id].join(' », « ')) + ' »</b>' : '') + '</div></div>' +
          (k >= 0 ? '<button class="btn lien" data-act="evlsuppr" data-i="' + i + '" data-k="' + k + '">Retirer</button>' : '<button class="btn contour" data-act="evlajout" data-i="' + i + '" data-v="' + esc(r.id) + '">Ajouter</button>') + '</div>'; }).join('') + '</div>' +
      '<div class="btns"><button class="btn contour" data-act="evatmodsave" data-i="' + i + '">Garder comme modèle</button><button class="btn principal" data-act="evfermerlignes">Terminé</button></div>');
    const pan2 = document.querySelector('.panneau'); if (pan2 && haut) pan2.scrollTop = haut;
  }
  function evPanneauVersion(n) {
    const E = S.evEdit, D = EVD(); if (!E) return;
    const v = E.d.qcm.versions[n] = E.d.qcm.versions[n] || [];
    const l = (D.banque || []).filter(q => q.actif && (q.niv.indexOf('TOUS') >= 0 || q.niv.indexOf(n) >= 0));
    const th = {}; l.forEach(q => (th[q.theme || 'Sans thème'] = th[q.theme || 'Sans thème'] || []).push(q));
    const pts = v.reduce((a, id) => a + ((evBanqueQ(id) || {}).pts || 0), 0);
    ouvrirPanneau('<h2>QCM ' + n + '</h2><p class="petit">' + v.length + ' question(s) choisie(s) · ' + String(pts).replace('.', ',') + ' point(s). Les questions viennent de la banque d\'évaluation (onglet Questions).</p>' +
      (l.length ? Object.keys(th).sort().map(t => '<h3 style="margin:10px 0 4px">' + esc(t) + '</h3>' + th[t].map(q => '<label class="ev-qc"><input type="checkbox" data-evqv="' + n + '" value="' + esc(q.id) + '"' + (v.indexOf(q.id) >= 0 ? ' checked' : '') + '><span>' + esc(q.q) +
        '<small>' + esc(EV_TYPES.find(x => x[0] === q.type)[1]) + ' · ' + String(q.pts).replace('.', ',') + ' pt' + (q.iid ? ' · ' + esc(evLibLigne(q.iid)) : '') + '</small></span></label>').join('')).join('') :
        '<div class="vide">Aucune question active pour ' + n + '. Ajoute-en dans l\'onglet Questions.</div>') +
      '<div class="btns"><button class="btn principal" data-act="evfermerversion">Terminé</button></div>');
  }
  function evEditModif() { if (S.evEdit) S.evEdit.modif = true; sauver(); }
  function evEnregistrer() {
    const E = S.evEdit; if (!E) return;
    if (!E.niveaux.length) { toast('Choisis au moins un niveau.', true); return; }
    if ((E.d.ateliers || []).some(a => !String(a.nom || '').trim())) { toast('Chaque atelier doit avoir un nom.', true); return; }
    E.modif = false;
    ajouterOp('eval.seance', { seance: { id: E.id || undefined, date: E.date, titre: E.titre, niveaux: E.niveaux, d: E.d } }, 'Séance d\'évaluation « ' + E.titre + ' »', 'eval', E.id ? null : { tmp: E.tmp });
  }

  /* Binômes */
  function evVueBinomes(s) {
    if (!evPeda()) return evVueSeances();
    const E = evEdit(s), d = E.d, pr = evPresents(s), b = d.binomes || [];
    const dans = new Set(); b.forEach(x => x.forEach(j => dans.add(j)));
    const hors = pr.jids.filter(j => !dans.has(j));
    const sel = evSel.swap;
    const nom = (j, i, k) => '<button class="ev-j' + (sel && sel[0] === i && sel[1] === k ? ' sel' : '') + '" data-act="evswap" data-i="' + i + '" data-k="' + k + '">' + esc(evNomJ(j)) + ' <span class="badge">' + esc(evNivJ(j)) + '</span>' + (evDispo(j) ? '' : ' <span class="statut brouillon">⏸ de côté</span>') + '</button>';
    const seuls = b.filter(x => x.length === 1).length, pause = b.some(x => x.some(j => !evDispo(j)));
    return evRetour('Séances') + '<h2 class="titre-vue">Binômes · ' + esc(s.titre) + (E.modif ? ' <span class="statut attente">non enregistrés</span>' : '') + '</h2>' +
      '<div class="bloc"><div class="petit">' + (pr.saisies.length === s.niveaux.length ? 'Présents d\'après les présences de la soirée.' : pr.saisies.length ? 'Présences saisies pour ' + pr.saisies.join(', ') + ' ; les autres niveaux : tous les JSP actifs.' : 'Présences du soir pas encore saisies : tous les JSP actifs des niveaux de la séance sont proposés. Retire les absents ci-dessous.') + '</div>' +
      '<div class="btns"><button class="btn principal" data-act="evtirer" data-v="1">🎲 Tirer en mélangeant les niveaux</button><button class="btn contour" data-act="evtirer" data-v="0">🎲 Tirer par niveau</button></div></div>' +
      (b.length ? '<div class="bloc"><h3>' + b.length + ' binôme(s)</h3><p class="petit">Touche un JSP puis un autre pour les échanger. ✕ retire un JSP (absent).</p>' +
        (seuls ? '<p class="petit">ℹ️ ' + seuls + ' JSP seul(s) dans son niveau : il passe seul, ou glisse-le dans un autre binôme.</p>' : '') +
        (pause ? '<div class="alerte">⏸ Un JSP mis de côté est encore dans un binôme : retire-le (✕) ou refais le tirage.</div>' : '') + b.map((x, i) => '<div class="ev-bin"><span class="ev-num">B' + (i + 1) + '</span><div class="ev-bin-j">' +
        x.map((j, k) => nom(j, i, k) + '<button class="btn lien" data-act="evbinretire" data-i="' + i + '" data-k="' + k + '" aria-label="Retirer">✕</button>').join('') + '</div></div>').join('') + '</div>' : '') +
      (hors.length ? '<div class="bloc"><h3>Pas dans un binôme</h3><div class="ev-bin-j">' + hors.map(j => '<button class="ev-j" data-act="evbinajout" data-v="' + esc(j) + '">＋ ' + esc(evNomJ(j)) + ' <span class="badge">' + esc(evNivJ(j)) + '</span></button>').join('') + '</div><p class="petit">Toucher un nom l\'ajoute au dernier binôme (trinôme), ou crée un binôme si le dernier en a déjà trois.</p></div>' : '') +
      '<div class="btns"><button class="btn principal" data-act="evenreg">Enregistrer les binômes</button>' + (b.length && (d.ateliers || []).length ? '<button class="btn contour" data-act="evouvrir" data-m="plan" data-id="' + s.id + '">Plan de rotation ›</button>' : '') + '</div>';
  }

  /* Plan de rotation */
  function evTablePlan(s, imprimer) {
    const d = s.d, T = evNbTours(d), A = d.ateliers || [], B = d.binomes || [];
    let h = '<table class="ev-plan"><thead><tr><th>Tour</th>' + A.map((a, i) => '<th>' + (i + 1) + ' · ' + esc(a.nom) + '<small>' + esc(evPersonne(a.ev) ? evCourt(evPersonne(a.ev)) : '—') + '</small></th>').join('') + '</tr></thead><tbody>';
    if (d.qcm && d.qcm.actif && Object.keys(d.qcm.versions || {}).length) h += '<tr class="ev-plan-q"><td colspan="' + (A.length + 1) + '">QCM pour tous · ' + d.qcm.duree + ' min' + (d.qcm.correcteur ? ' · corrigé par ' + esc(evCourt(evPersonne(d.qcm.correcteur))) : '') + '</td></tr>';
    for (let t = 1; t <= T; t++) {
      h += '<tr><th>Tour ' + t + '<small>' + evHeureTour(d, t) + '</small></th>' + A.map((a, i) => { const b = evBinomeDe(d, i, t); return '<td' + (evSel.planB !== undefined && evSel.planB === b && !imprimer ? ' class="on"' : '') + '>' + (b < 0 ? '<span class="petit">—</span>' : '<b>B' + (b + 1) + '</b>' + B[b].map(j => '<div>' + esc(evNomJ(j)) + '</div>').join('')) + '</td>'; }).join('') + '</tr>';
    }
    const pauses = []; for (let t = 1; t <= T; t++) B.forEach((x, b) => { if (evAtelierDe(d, b, t) < 0) pauses.push('tour ' + t + ' : B' + (b + 1)); });
    return h + '</tbody></table>' + (pauses.length ? '<p class="petit">En attente (plus de binômes que d\'ateliers) : ' + esc(pauses.join(' · ')) + '</p>' : '');
  }
  function evVuePlan(s) {
    const d = s.d;
    if (!(d.binomes || []).length || !(d.ateliers || []).length) return evRetour('Séances') + '<div class="vide">Il faut des ateliers et des binômes pour faire le plan.</div>';
    return evRetour('Séances') + '<h2 class="titre-vue">Plan de rotation · ' + esc(s.titre) + '</h2>' +
      '<div class="filtres"><button class="puce' + (evSel.planB === undefined ? ' actif' : '') + '" data-act="evplanb" data-v="">Tous</button>' + d.binomes.map((b, i) => '<button class="puce' + (evSel.planB === i ? ' actif' : '') + '" data-act="evplanb" data-v="' + i + '">B' + (i + 1) + '</button>').join('') + '</div>' +
      '<div class="ev-scroll">' + evTablePlan(s) + '</div>' +
      '<div class="btns"><button class="btn contour" data-act="evimprimer" data-v="plan" data-id="' + s.id + '">🖨 Imprimer le plan</button>' + (evPeda() ? '<button class="btn principal" data-act="evouvrir" data-m="pilote" data-id="' + s.id + '">⏱ Piloter la séance</button>' : '') + '</div>';
  }

  /* Pilotage */
  function evVuePilote(s) {
    const d = s.d, c = d.chrono, e = evChronoEtat(c), T = evNbTours(d), qcm = d.qcm && d.qcm.actif && Object.keys(d.qcm.versions || {}).length;
    const etapes = (qcm ? [0] : []).concat(Array.from({ length: T }, (x, i) => i + 1));
    const et = etapes.map(t => '<span class="' + (e.tour === t && e.etat !== 'fini' ? 'cur' : e.tour != null && (t < e.tour || e.etat === 'fini') ? 'fait' : '') + '">' + (t === 0 ? 'QCM' : 'T' + t) + '</span>').join('');
    const comptes = (s.etat && s.etat.compte) || {};
    const ats = (d.ateliers || []).map((a, i) => {
      const b = e.tour >= 1 ? evBinomeDe(d, i, e.tour) : -1, n = comptes[a.id] || 0;
      return '<div class="ev-live"><div><b>' + (i + 1) + ' · ' + esc(a.nom) + '</b><div class="petit">' + esc(evPersonne(a.ev) ? evCourt(evPersonne(a.ev)) : 'sans évaluateur') + (b >= 0 ? ' · B' + (b + 1) + ' ' + d.binomes[b].map(evNomJ).map(esc).join(', ') : '') + '</div></div><span class="statut ' + (n ? 'valide' : 'brouillon') + '">' + n + ' JSP noté' + (n > 1 ? 's' : '') + '</span></div>';
    }).join('');
    const btn = (cmd, lib, cl) => '<button class="btn ' + (cl || 'contour') + '" data-act="evchrono" data-v="' + cmd + '" data-id="' + s.id + '">' + lib + '</button>';
    let boutons;
    if (s.statut === 'Validée') boutons = '';
    else if (!c || c.etat === 'attente') boutons = btn('demarrer', qcm ? '▶ Démarrer le QCM' : '▶ Démarrer le tour 1', 'principal');
    else if (c.etat === 'fini') boutons = '<button class="btn vert" data-act="evouvrir" data-m="synthese" data-id="' + s.id + '">Voir la synthèse ›</button>';
    else boutons = (c.etat === 'pause' ? btn('reprendre', '▶ Reprendre', 'principal') : btn('pause', '⏸ Pause')) + btn('moins', '−1 min') + btn('plus', '+1 min') +
      btn('suivant', e.tour >= T ? '■ Terminer' : e.tour === 0 ? 'Tour 1 ›' : 'Tour ' + (e.tour + 1) + ' ›', 'principal');
    return evRetour('Séances') + '<h2 class="titre-vue">' + esc(s.titre) + '</h2><div class="ev-etapes">' + et + '</div>' +
      '<div class="bloc ev-chrono"><div class="petit">' + (e.etat === 'attente' ? 'Prêt à démarrer' : e.etat === 'fini' ? 'Séance terminée' : (e.tour === 0 ? 'QCM' : 'Tour ' + e.tour + ' sur ' + T) + (e.etat === 'pause' ? ' · en pause pour tous' : ' · chrono commun')) + '</div>' +
      '<div class="ev-temps" id="evChrono">' + (e.reste != null ? evMmss(e.reste) : '--:--') + '</div><div class="btns">' + boutons + '</div>' +
      '<p class="petit">Les téléphones des évaluateurs sonnent et vibrent à 1 minute de la fin puis au changement (s\'ils ont l\'appli ouverte).</p></div>' +
      (navigator.onLine ? '' : '<div class="alerte">Pas de réseau : le chrono ne peut pas être piloté.</div>') +
      '<div class="bloc"><h3>Les ateliers en direct</h3>' + ats + (qcm ? '<div class="ev-live"><div><b>Correction du QCM</b><div class="petit">' + esc(d.qcm.correcteur ? evCourt(evPersonne(d.qcm.correcteur)) : 'toi') + '</div></div><span class="statut ' + ((s.etat && s.etat.copies) ? 'valide' : 'brouillon') + '">' + ((s.etat && s.etat.copies) || 0) + ' copie(s)</span></div>' : '') +
      '<div class="btns"><button class="btn contour" data-act="evouvrir" data-m="atelier" data-id="' + s.id + '">Noter un atelier</button>' + (qcm ? '<button class="btn contour" data-act="evouvrir" data-m="qcm" data-id="' + s.id + '">Corriger le QCM</button>' : '') + '</div></div>';
  }

  /* Mon atelier (évaluateur) */
  /** v1.20.1 : règle commune de notation de la section, rappelée en haut de « Mon atelier » (repliée). */
  const EV_REGLE = '<details class="ev-regle"><summary>📏 Règle de notation de la section</summary>' +
    '<p><b class="res-A">A</b> le JSP réalise <b>seul</b>, correctement, <b>en sécurité</b>, et sait expliquer pourquoi.</p>' +
    '<p><b class="res-EVA">EVA</b> il y arrive, mais avec une aide, un rappel ou des erreurs sans gravité.</p>' +
    '<p><b class="res-NA">NA</b> il ne sait pas faire, ou il commet une erreur de sécurité.</p>' +
    '<p class="petit">Une erreur de sécurité interdit toujours le A sur la ligne. Une ligne 🛡 Sécurité notée NA fait passer l\'atelier en NA.</p></details>';
  function evVueAtelier(s) {
    const d = s.d, r = s.role || {}, peda = evPeda();
    const mes = (d.ateliers || []).filter(a => peda || (r.ateliers || []).indexOf(a.id) >= 0);
    if (!mes.length) return evRetour('Séances') + '<div class="vide">Tu n\'as pas d\'atelier dans cette séance.</div>';
    const o = S.evOuvre, a = mes.find(x => x.id === o.at) || mes[0]; o.at = a.id;
    const ai = d.ateliers.indexOf(a), e = evChronoEtat(d.chrono), N = evNotesDe(s), valide = s.statut === 'Validée';
    const k = s.id + '|' + a.id, auto = e.tour >= 1 ? evBinomeDe(d, ai, e.tour) : 0;
    if (!evSel.bin || evSel.bin.k !== k || evSel.bin.tour !== e.tour) evSel.bin = { k: k, tour: e.tour, b: auto >= 0 ? auto : 0 };
    const b = evSel.bin.b, bin = (d.binomes || [])[b] || [];
    const suivant = e.tour >= 1 && e.tour < evNbTours(d) ? evBinomeDe(d, ai, e.tour + 1) : -1;
    const avant = (EVD().avant || {});
    const seg = (jid, el, cur) => ['A', 'EVA', 'NA'].map(v => '<button class="ev-n res-' + v + (cur === v ? ' on' : '') + '" data-act="evnote" data-jid="' + esc(jid) + '" data-el="' + esc(el) + '" data-v="' + v + '"' + (valide ? ' disabled' : '') + '>' + v + '</button>').join('');
    const carteJ = jid => {
      const niv = evNivJ(jid), nb = (a.lignes || []).filter(l => evLigneOk(l.iid, niv)).length + (a.libres || []).length;
      const faits = (a.lignes || []).filter(l => evLigneOk(l.iid, niv) && (N['ATELIER|' + a.id + '|' + jid + '|L:' + l.iid] || {}).val).length + (a.libres || []).filter(c => (N['ATELIER|' + a.id + '|' + jid + '|C:' + c.id] || {}).val).length;
      const tags = (() => { try { return JSON.parse((N['ATELIER|' + a.id + '|' + jid + '|_tags'] || {}).val || '[]'); } catch (x) { return []; } })();
      const res = evResAtelier(a, (() => { const m = {}; Object.keys(N).forEach(x => { const p = x.split('|'); if (p[0] === 'ATELIER' && p[1] === a.id && p[2] === jid) m[p.slice(3).join('|')] = N[x].val; }); return m; })());
      return '<div class="bloc ev-jc"><div class="ev-jc-t"><div><b>' + esc(evNomJ(jid)) + '</b> <span class="badge">' + esc(niv) + '</span></div><span class="statut ' + (faits === nb ? 'valide' : 'brouillon') + '">' + faits + ' / ' + nb + '</span>' + (res ? evBadge(res) : '') + '</div>' +
        (a.lignes || []).map(l => {
          const ok = evLigneOk(l.iid, niv), cur = (N['ATELIER|' + a.id + '|' + jid + '|L:' + l.iid] || {}).val || '', av = avant[jid + '|' + l.iid];
          let avTxt = '';
          if (ok) { if (!av) avTxt = 'Première évaluation de cette ligne'; else if (!cur) avTxt = 'Le résultat précédent s\'affiche après ta note'; else { const dlt = EV_RANG[cur] - EV_RANG[av[0]]; avTxt = (dlt > 0 ? '▲ En progrès : ' : dlt < 0 ? '▼ En baisse : ' : 'Comme la dernière fois : ') + av[0] + ' le ' + dFr(av[1]); } }
          return '<div class="ev-l"><div class="ev-l-t">' + esc(evLibLigne(l.iid)) + (l.secu ? ' <span class="ev-secu on">Sécurité</span>' : '') + '</div>' +
            (ok ? '<div class="ev-seg">' + seg(jid, 'L:' + l.iid, cur) + '</div><div class="petit ev-av' + (/▲/.test(avTxt) ? ' up' : /▼/.test(avTxt) ? ' down' : '') + '">' + esc(avTxt) + '</div>' : '<div class="ev-hach">Ligne hachurée en ' + esc(niv) + ' : pas notée</div>') + '</div>';
        }).join('') +
        (a.libres || []).map(c => '<div class="ev-l"><div class="ev-l-t">' + esc(c.lib) + ' <span class="petit">(hors livret)</span></div><div class="ev-seg">' + seg(jid, 'C:' + c.id, (N['ATELIER|' + a.id + '|' + jid + '|C:' + c.id] || {}).val || '') + '</div></div>').join('') +
        '<div class="ev-tags">' + ['Hésitant', 'À l\'aise', 'Bon leader', 'Oubli d\'EPI', 'À revoir en APC'].map(t => '<button class="puce' + (tags.indexOf(t) >= 0 ? ' actif' : '') + '" data-act="evtag" data-jid="' + esc(jid) + '" data-v="' + esc(t) + '"' + (valide ? ' disabled' : '') + '>' + esc(t) + '</button>').join('') + '</div>' +
        '<textarea class="ev-obs" data-evobs="' + esc(jid) + '" rows="2" placeholder="Observation (facultatif)"' + (valide ? ' disabled' : '') + '>' + esc((N['ATELIER|' + a.id + '|' + jid + '|_obs'] || {}).val || '') + '</textarea></div>';
    };
    return evRetour(peda ? 'Pilotage' : 'Séances', peda ? 'evouvrir' : 'evfermer', peda ? ' data-m="pilote" data-id="' + s.id + '"' : '') +
      (mes.length > 1 ? '<div class="filtres">' + mes.map(x => '<button class="puce' + (x.id === a.id ? ' actif' : '') + '" data-act="evatchoix" data-v="' + x.id + '">' + esc(x.nom) + '</button>').join('') + '</div>' : '') +
      '<div class="ev-bandeau"><div><b>' + (ai + 1) + ' · ' + esc(a.nom) + '</b><div class="petit">' + esc(s.titre) + '</div></div><div class="ev-bt"><span class="ev-temps-p" id="evChrono">' + (e.reste != null ? evMmss(e.reste) : '--:--') + '</span>' +
      '<small>' + (e.etat === 'attente' ? 'pas commencé' : e.etat === 'fini' ? 'terminé' : e.tour === 0 ? 'QCM en cours' : 'tour ' + e.tour + ' / ' + evNbTours(d) + (e.etat === 'pause' ? ' · pause' : '')) + '</small></div></div>' +
      (valide ? '<div class="alerte">Séance validée : les notes ne se modifient plus.</div>' : '') + EV_REGLE +
      '<div class="filtres">' + (d.binomes || []).map((x, i) => '<button class="puce' + (i === b ? ' actif' : '') + (e.tour >= 1 && i === auto ? ' ev-maint' : '') + '" data-act="evbin" data-v="' + i + '">B' + (i + 1) + (e.tour >= 1 && i === auto ? ' · maintenant' : '') + '</button>').join('') + '</div>' +
      (bin.length ? bin.map(carteJ).join('') : '<div class="vide">Pas de binôme à cet atelier pour ce tour.</div>') +
      (suivant >= 0 ? '<p class="petit" style="text-align:center">Ensuite : B' + (suivant + 1) + ' · ' + esc(d.binomes[suivant].map(evNomJ).join(', ')) + '</p>' : '') +
      '<div class="btns"><button class="btn contour" data-act="evbin" data-v="' + ((b + 1) % Math.max(1, (d.binomes || []).length)) + '">Binôme suivant ›</button></div>' +
      '<p class="petit" style="text-align:center">' + (evAttente() ? '✎ ' + evAttente() + ' envoi(s) en attente : ils partent tout seuls dès que le réseau revient.' : '✓ Tout est enregistré.') + '</p>';
  }

  /* Correction du QCM */
  function evVueQcm(s) {
    const d = s.d, q = d.qcm || {}, vers = Object.keys(q.versions || {}), peda = evPeda();
    if (!vers.length) return evRetour('Séances') + '<div class="vide">Pas de QCM dans cette séance.</div>';
    const o = S.evOuvre, v = vers.indexOf(o.v) >= 0 ? o.v : vers[0]; o.v = v;
    const qs = q.versions[v].map(id => evBanqueQ(id, s)).filter(Boolean), N = evNotesDe(s), valide = s.statut === 'Validée';
    const jsps = (() => { const l = []; (d.binomes || []).forEach(b => b.forEach(j => { if (evNivJ(j) === v) l.push(j); })); if (!l.length) evPresents(s).jids.forEach(j => { if (evNivJ(j) === v) l.push(j); }); return l; })();
    const val = (jid, qid) => (N['QCM|' + v + '|' + jid + '|' + qid] || {}).val || '';
    const score = jid => { let g = 0, m = 0, n = 0; qs.forEach(x => { const r = val(jid, x.id); if (r) { n++; g += r === 'J' ? x.pts : r === 'P' ? x.pts / 2 : 0; m += x.pts; } }); return { g: g, m: m, n: n }; };
    const seg = (jid, qid) => [['J', '✓', 'Juste'], ['P', '½', 'Partiel'], ['F', '✗', 'Faux']].map(([k, t, l]) => '<button class="ev-n ev-' + k + (val(jid, qid) === k ? ' on' : '') + '" data-act="evqnote" data-jid="' + esc(jid) + '" data-q="' + esc(qid) + '" data-v="' + k + '" aria-label="' + l + '"' + (valide ? ' disabled' : '') + '>' + t + '</button>').join('');
    const mode = evSel.qmode || 'copie';
    let corps;
    if (mode === 'copie') {
      const jid = jsps.indexOf(o.jid) >= 0 ? o.jid : jsps[0]; o.jid = jid;
      if (!jid) corps = '<div class="vide">Aucun JSP de ' + v + ' dans cette séance.</div>';
      else {
        const sc = score(jid), i = jsps.indexOf(jid), parL = {};
        qs.forEach(x => { const r = val(jid, x.id); if (r && x.iid) { const z = parL[x.iid] = parL[x.iid] || [0, 0]; z[0] += r === 'J' ? x.pts : r === 'P' ? x.pts / 2 : 0; z[1] += x.pts; } });
        corps = '<div class="ev-copie"><button class="btn contour" data-act="evqjsp" data-v="' + esc(jsps[(i - 1 + jsps.length) % jsps.length]) + '" aria-label="Copie précédente">‹</button><div><b>' + esc(evNomJ(jid)) + '</b><div class="petit">copie ' + (i + 1) + ' sur ' + jsps.length + '</div></div>' +
          '<button class="btn contour" data-act="evqjsp" data-v="' + esc(jsps[(i + 1) % jsps.length]) + '" aria-label="Copie suivante">›</button></div>' +
          qs.map((x, k) => '<div class="ev-q"><div class="ev-q-t"><b>Q' + (k + 1) + '</b> ' + esc(x.q) + '<div class="petit">' + String(x.pts).replace('.', ',') + ' pt · réponse : ' + esc(evCorrige(x)) + '</div></div><div class="ev-seg ev-seg3">' + seg(jid, x.id) + '</div></div>').join('') +
          '<div class="bloc ev-score"><div class="ev-score-t"><span>Résultat</span><b>' + String(Math.round(sc.g * 10) / 10).replace('.', ',') + ' / ' + String(sc.m).replace('.', ',') + (sc.m ? ' · ' + Math.round(sc.g / sc.m * 100) + ' %' : '') + '</b></div>' +
          Object.keys(parL).map(iid => { const p = Math.round(parL[iid][0] / parL[iid][1] * 100); return '<div class="ev-live"><span>' + esc(evLibLigne(iid)) + '</span><span>' + p + ' % ' + evBadge(evRes(p)) + '</span></div>'; }).join('') +
          '<p class="petit">' + sc.n + ' / ' + qs.length + ' question(s) corrigée(s). 75 % et plus = A · 50 à 74 % = EVA · moins de 50 % = NA.</p>' +
          '<div class="champ large"><label>Remarque pour le JSP</label><textarea data-evrem="' + esc(jid) + '" rows="2"' + (valide ? ' disabled' : '') + '>' + esc((N['QCM|' + v + '|' + jid + '|_rem'] || {}).val || '') + '</textarea></div></div>' +
          '<div class="btns"><button class="btn principal" data-act="evqjsp" data-v="' + esc(jsps[(i + 1) % jsps.length]) + '">Copie suivante ›</button></div>';
      }
    } else {
      const qid = qs.some(x => x.id === o.q) ? o.q : (qs[0] || {}).id; o.q = qid;
      const x = evBanqueQ(qid, s), k = qs.indexOf(x);
      corps = '<div class="filtres">' + qs.map((z, i) => '<button class="puce' + (z.id === qid ? ' actif' : '') + '" data-act="evqq" data-v="' + esc(z.id) + '">Q' + (i + 1) + '</button>').join('') + '</div>' +
        (x ? '<div class="bloc"><b>Q' + (k + 1) + '</b> ' + esc(x.q) + '<div class="petit">Réponse : ' + esc(evCorrige(x)) + '</div></div>' + jsps.map(j => '<div class="ev-q"><div class="ev-q-t"><b>' + esc(evNomJ(j)) + '</b></div><div class="ev-seg ev-seg3">' + seg(j, x.id) + '</div></div>').join('') : '');
      const reussite = x ? jsps.filter(j => val(j, x.id) === 'J').length : 0, notes = x ? jsps.filter(j => val(j, x.id)).length : 0;
      if (x && notes) corps += '<p class="petit">Réussie par ' + reussite + ' JSP sur ' + notes + ' corrigé(s).</p>';
    }
    return evRetour(peda ? 'Pilotage' : 'Séances', peda ? 'evouvrir' : 'evfermer', peda ? ' data-m="pilote" data-id="' + s.id + '"' : '') +
      '<h2 class="titre-vue">Correction du QCM</h2>' + (valide ? '<div class="alerte">Séance validée : la correction ne se modifie plus.</div>' : '') +
      (vers.length > 1 ? '<div class="filtres">' + vers.map(x => '<button class="puce' + (x === v ? ' actif' : '') + '" data-act="evqver" data-v="' + x + '">' + x + '</button>').join('') + '</div>' : '') +
      '<div class="seg" style="margin-bottom:10px"><button class="seg-b' + (mode === 'copie' ? ' on présent' : '') + '" data-act="evqmode" data-v="copie">Par copie</button><button class="seg-b' + (mode === 'question' ? ' on présent' : '') + '" data-act="evqmode" data-v="question">Par question (toute la pile)</button></div>' +
      corps + '<p class="petit" style="text-align:center">' + (evAttente() ? '✎ ' + evAttente() + ' envoi(s) en attente' : '✓ Tout est enregistré.') + '</p>';
  }
  function evCorrige(q) { if (q.type === 'courte') return q.rep[0] || ''; return q.bonnes.map(i => 'ABCD'.charAt(i) + (q.rep[i] ? ' (' + q.rep[i] + ')' : '')).join(', '); }

  /* Synthèse et validation (responsable pédagogique) */
  function evVueSynthese(s) {
    if (!evPeda()) return evVueSeances();
    const d = s.d, R = evResultats(s), A = d.ateliers || [], qcm = d.qcm && d.qcm.actif && Object.keys(d.qcm.versions || {}).length;
    const jsps = []; (d.binomes || []).forEach(b => b.forEach(j => jsps.indexOf(j) < 0 && jsps.push(j))); Object.keys(R).forEach(j => jsps.indexOf(j) < 0 && jsps.push(j));
    jsps.sort((x, y) => evNivJ(x).localeCompare(evNivJ(y)) || evNomJ(x).localeCompare(evNomJ(y), 'fr'));
    let nA = 0, nE = 0, nN = 0, manque = [];
    jsps.forEach(j => { const r = R[j]; if (r) Object.values(r.livret).forEach(v => v === 'A' ? nA++ : v === 'EVA' ? nE++ : nN++); A.forEach(a => { const b = (d.binomes || []).findIndex(x => x.indexOf(j) >= 0); if (b >= 0 && !(r && r.ateliers[a.id])) manque.push(evNomJ(j) + ' · ' + a.nom); }); });
    const valide = s.statut === 'Validée';
    const tab = '<div class="ev-scroll"><table class="ev-syn"><thead><tr><th>JSP</th>' + (qcm ? '<th>QCM</th>' : '') + A.map(a => '<th>' + esc(a.nom) + '</th>').join('') + '<th>Livret</th></tr></thead><tbody>' +
      jsps.map(j => { const r = R[j] || { ateliers: {}, livret: {} }, lv = Object.values(r.livret);
        return '<tr><th><button class="btn lien" data-act="evsyndet" data-jid="' + esc(j) + '">' + esc(evNomJ(j)) + '</button><small>' + esc(evNivJ(j)) + '</small></th>' +
          (qcm ? '<td>' + (r.qcm ? evBadge(r.qcm.res) + '<small>' + r.qcm.pct + ' %</small>' : '<span class="petit">—</span>') + '</td>' : '') +
          A.map(a => '<td>' + (r.ateliers[a.id] ? evBadge(r.ateliers[a.id]) : '<span class="petit">—</span>') + '</td>').join('') +
          '<td class="ev-mini">' + (lv.length ? ['A', 'EVA', 'NA'].map(x => '<b class="res-' + x + '" title="' + x + '">' + lv.filter(y => y === x).length + '</b>').join('') : '<span class="petit">—</span>') + '</td></tr>'; }).join('') + '</tbody></table></div>';
    return evRetour('Séances') + '<h2 class="titre-vue">Synthèse · ' + esc(s.titre) + '</h2><div class="petit" style="margin:-6px 2px 10px">' + esc(Maj(dateLongue(s.date))) + ' · ' + evNivBadges(s.niveaux) + '</div>' +
      '<div class="bloc"><div class="ev-rep"><span class="res-A">A ' + nA + '</span><span class="res-EVA">EVA ' + nE + '</span><span class="res-NA">NA ' + nN + '</span></div><p class="petit">Résultats qui iront au livret (une valeur par JSP et par ligne). Touche un JSP pour le détail et corriger une ligne.</p></div>' +
      tab + (manque.length ? '<div class="alerte">' + manque.length + ' passage(s) non noté(s) : ' + esc(manque.slice(0, 6).join(' ; ')) + (manque.length > 6 ? '…' : '') + '. Ces passages n\'auront pas de résultat : prévois un rattrapage.</div>' : '') +
      (evAttente() ? '<div class="alerte">✎ ' + evAttente() + ' envoi(s) de notes en attente : ils partiront avant la validation.</div>' : '') +
      (valide ? '<div class="bloc"><b>✓ Validée</b>' + (d.valideLe ? ' le ' + dFr(String(d.valideLe).slice(0, 10)) : '') + (d.validePar ? ' par ' + esc(d.validePar) : '') + '<p class="petit">Les résultats sont au livret et dans « À reporter GestJSP ». Les NA ont créé leurs APC.</p><div class="btns"><button class="btn contour" data-act="evrouvrir" data-id="' + s.id + '">Rouvrir pour corriger</button></div></div>' :
        '<div class="bloc"><h3>Valider la séance</h3><p class="petit">Les résultats vont au livret de chaque JSP, les NA proposent des APC (de groupe s\'ils sont plusieurs), et les lignes s\'ajoutent à « À reporter GestJSP ».</p>' +
        '<label class="cases" style="font-weight:400"><input type="checkbox" id="evPhoto"' + (d.photo !== false ? ' checked' : '') + '> Montrer leur photographie aux JSP</label>' +
        '<div class="btns"><button class="btn vert" data-act="evvalider" data-id="' + s.id + '">✓ Valider la séance</button></div></div>');
  }
  function evPanneauDetail(s, jid) {
    const R = evResultats(s)[jid] || { ateliers: {}, livret: {}, src: {}, obs: {} }, N = evNotesDe(s), valide = s.statut === 'Validée';
    const lignes = Object.keys(R.livret);
    const fin = iid => (N['FINAL||' + jid + '|' + iid] || {}).val || '';
    ouvrirPanneau('<h2>' + esc(evNomJ(jid)) + ' · ' + esc(evNivJ(jid)) + '</h2>' +
      (R.qcm ? '<p>QCM : <b>' + String(R.qcm.got).replace('.', ',') + ' / ' + String(R.qcm.max).replace('.', ',') + '</b> (' + R.qcm.pct + ' %) ' + evBadge(R.qcm.res) + '</p>' : '') +
      (s.d.ateliers || []).filter(a => R.ateliers[a.id]).map(a => '<div class="ev-live"><span>' + esc(a.nom) + (R.obs[a.id] ? '<small class="petit"> · ' + esc(R.obs[a.id]) + '</small>' : '') + '</span>' + evBadge(R.ateliers[a.id]) + '</div>').join('') +
      '<h3 style="margin:12px 0 4px">Ce qui ira au livret</h3>' + (lignes.length ? lignes.map(iid => '<div class="ev-l"><div class="ev-l-t">' + esc(evLibLigne(iid)) + '<div class="petit">' + esc((R.src[iid] || []).join(' · ')) + '</div></div>' +
        '<div class="ev-seg">' + ['A', 'EVA', 'NA'].map(v => '<button class="ev-n res-' + v + (R.livret[iid] === v ? ' on' : '') + '" data-act="evfinal" data-jid="' + esc(jid) + '" data-el="' + esc(iid) + '" data-v="' + v + '"' + (valide ? ' disabled' : '') + '>' + v + '</button>').join('') +
        (fin(iid) && !valide ? '<button class="btn lien" data-act="evfinal" data-jid="' + esc(jid) + '" data-el="' + esc(iid) + '" data-v="">auto</button>' : '') + '</div></div>').join('') : '<p class="petit">Rien de noté pour ce JSP.</p>') +
      '<p class="petit">Une ligne notée par un atelier et par le QCM garde le résultat le plus bas ; tu peux le corriger ici avant de valider.</p><div class="btns"><button class="btn principal" data-act="fermer">Fermer</button></div>');
  }

  /* Banque de questions (responsable pédagogique) */
  function evVueBanque() {
    const D = EVD(), q = evQ.trim().toLowerCase();
    const l = (D.banque || []).filter(x => (evNivF === 'Tous' || x.niv.indexOf(evNivF) >= 0 || x.niv.indexOf('TOUS') >= 0) && (!q || (x.q + ' ' + x.theme + ' ' + x.rep.join(' ')).toLowerCase().indexOf(q) >= 0));
    const th = {}; l.forEach(x => (th[x.theme || 'Sans thème'] = th[x.theme || 'Sans thème'] || []).push(x));
    return '<h2 class="titre-vue">Banque des QCM d\'évaluation</h2><p class="petit">Questions exigeantes, à part du quiz d\'entraînement des JSP. Tu peux aussi en coller dans l\'onglet « Banque QCM évaluation » du Sheet du livret.</p>' +
      '<div class="filtres">' + ['Tous'].concat(NIVX).map(n => '<button class="puce' + (evNivF === n ? ' actif' : '') + '" data-act="evnivf" data-v="' + n + '">' + n + '</button>').join('') + '</div>' +
      '<input class="ev-cherche" data-evq="1" placeholder="Chercher une question…" value="' + esc(evQ) + '">' +
      '<div id="evBanqueRes">' + evListeBanque(th) + '</div>';
  }
  function evListeBanque(th) {
    const k = Object.keys(th).sort();
    return k.length ? k.map(t => '<h3 class="ev-h">' + esc(t) + ' <span class="petit">' + th[t].length + '</span></h3>' + th[t].map(x => '<button class="carte ev-bq' + (x.actif ? '' : ' inactive') + '" data-act="evqmodif" data-v="' + esc(x.id) + '"><div class="corps"><div>' + esc(x.q) + '</div>' +
      '<div class="meta">' + esc(x.niv.join(', ')) + ' · ' + esc(EV_TYPES.find(z => z[0] === x.type)[1]) + ' · ' + String(x.pts).replace('.', ',') + ' pt' + (x.iid ? ' · ' + esc(evLibLigne(x.iid)) : '') + (x.actif ? '' : ' · <b>inactive</b>') + '</div></div></button>').join('')).join('') :
      '<div class="vide">Aucune question' + (evQ ? ' trouvée' : ' pour l\'instant : touche « ＋ Question »') + '.</div>';
  }
  function evPanneauQuestion(id, libreK) {
    const E = S.evEdit, libre = libreK !== undefined && E;   // v1.20.1 : question libre d'une séance
    const x = libre ? (libreK >= 0 ? (E.d.qcm.libres || [])[libreK] : null) : id ? evBanqueQ(id) : null;
    evQform = x ? evClone(x) : { id: '', niv: libre ? E.niveaux.slice() : evNivF !== 'Tous' ? [evNivF] : ['TOUS'], theme: '', iid: '', type: 'une', q: '', rep: ['', '', '', ''], bonnes: [], pts: 1, expl: '', actif: true, garder: true };
    if (libre) evQform.libreK = libreK;
    const f = evQform, ref = ((S.dataE && S.dataE.ref) || []).slice().sort((a, b) => a.ordre - b.ordre);
    const themes = [...new Set((EVD().banque || []).map(z => z.theme).filter(String))].sort();
    const nivChoix = libre ? E.niveaux : ['TOUS'].concat(NIVX);
    ouvrirPanneau('<h2>' + (libre ? (x ? 'Modifier la question libre' : 'Question libre') : x ? 'Modifier la question ' + esc(x.id) : 'Nouvelle question') + '</h2>' +
      (libre ? '<p class="petit">Elle s\'ajoute aux copies des niveaux cochés, à la suite des questions de la banque.</p>' : '') + '<form id="evQf" onsubmit="return false">' +
      '<div class="champ large"><label>Niveaux concernés</label><div class="cases">' + nivChoix.map(n => '<label><input type="checkbox" name="niv" value="' + n + '"' + (f.niv.indexOf(n) >= 0 ? ' checked' : '') + '> ' + (n === 'TOUS' ? 'Tous' : n) + '</label>').join('') + '</div></div>' +
      '<div class="champs" style="margin-top:8px">' + (libre ? '' : '<div class="champ"><label>Thème</label><input name="theme" list="evThemes" value="' + esc(f.theme) + '"><datalist id="evThemes">' + themes.map(t => '<option value="' + esc(t) + '">').join('') + '</datalist></div>') +
      '<div class="champ"><label>Type</label><select name="type" data-act-change="evqtype">' + options(EV_TYPES.map(t => ({ v: t[0], t: t[1] })), f.type) + '</select></div>' +
      '<div class="champ large"><label>Question</label><textarea name="q" rows="3">' + esc(f.q) + '</textarea></div>' +
      '<div class="champ large" id="evQrep">' + evRepHtml(f) + '</div>' +
      '<div class="champ"><label>Points</label><input name="pts" type="number" min="0.5" max="20" step="0.5" value="' + esc(f.pts) + '"></div>' +
      '<div class="champ"><label>Ligne du livret évaluée</label><select name="iid">' + '<option value="">— aucune —</option>' + ref.map(r => '<option value="' + esc(r.id) + '"' + (r.id === f.iid ? ' selected' : '') + '>' + esc((r.partie ? r.partie + ' · ' : '') + r.lib) + '</option>').join('') + '</select></div>' +
      '<div class="champ large"><label>Explication (sur le corrigé)</label><textarea name="expl" rows="2">' + esc(f.expl) + '</textarea></div>' +
      (libre ? (x ? '' : '<div class="champ large"><div class="cases"><label><input type="checkbox" name="garder"' + (f.garder !== false ? ' checked' : '') + '> La garder aussi dans la banque pour d\'autres séances</label></div></div>') :
        '<div class="champ large"><div class="cases"><label><input type="checkbox" name="actif"' + (f.actif ? ' checked' : '') + '> Active (proposée pour les QCM)</label></div></div>') + '</div></form>' +
      (libre ? '<div class="btns"><button class="btn principal" data-act="evqlok">Ajouter à la séance</button>' + (x ? '<button class="btn lien" data-act="evqlsuppr" data-k="' + libreK + '">Retirer de la séance</button>' : '') + '</div>' :
      '<div class="btns"><button class="btn principal" data-act="evqok">Enregistrer</button>' + (x ? '<button class="btn lien" data-act="evqsuppr" data-v="' + esc(x.id) + '">Supprimer</button>' : '') + '</div>'));
  }
  function evRepHtml(f) {
    if (f.type === 'vraifaux') return '<label>Bonne réponse</label><div class="cases">' + ['Vrai', 'Faux'].map((t, i) => '<label><input type="radio" name="bon" value="' + i + '"' + (f.bonnes[0] === i ? ' checked' : '') + '> ' + t + '</label>').join('') + '</div>';
    if (f.type === 'courte') return '<label>Réponse attendue (pour le corrigé)</label><input name="r0" value="' + esc(f.rep[0] || '') + '">';
    const multi = f.type === 'plusieurs';
    return '<label>Réponses · coche ' + (multi ? 'les bonnes' : 'la bonne') + '</label>' + [0, 1, 2, 3].map(i => '<div class="ev-rep-l"><input type="' + (multi ? 'checkbox' : 'radio') + '" name="bon" value="' + i + '"' + (f.bonnes.indexOf(i) >= 0 ? ' checked' : '') + ' aria-label="Bonne réponse ' + 'ABCD'.charAt(i) + '"><b>' + 'ABCD'.charAt(i) + '</b><input name="r' + i + '" value="' + esc(f.rep[i] || '') + '"' + (i > 1 ? ' placeholder="(facultatif)"' : '') + '></div>').join('');
  }
  function evLireQform() {
    const f = document.getElementById('evQf'); if (!f || !evQform) return null;
    const x = evQform; x.niv = [...f.querySelectorAll('input[name=niv]:checked')].map(i => i.value); x.theme = f.theme ? f.theme.value.trim() : 'Question libre'; x.type = f.type.value; x.q = f.q.value.trim();
    x.pts = Number(String(f.pts.value).replace(',', '.')) || 1; x.iid = f.iid.value; x.expl = f.expl.value.trim(); x.actif = f.actif ? f.actif.checked : true; if (f.garder) x.garder = f.garder.checked;
    x.rep = [0, 1, 2, 3].map(i => f['r' + i] ? f['r' + i].value.trim() : (x.rep[i] || ''));
    x.bonnes = [...f.querySelectorAll('input[name=bon]:checked')].map(i => Number(i.value));
    return x;
  }

  /* Résultats et suivi des JSP */
  function evValidees() { return ((EVD() || {}).seances || []).filter(s => s.statut === 'Validée').sort((a, b) => a.date.localeCompare(b.date)); }
  function evPctA(lv) { const v = Object.values(lv || {}); return v.length ? Math.round(v.filter(x => x === 'A').length / v.length * 100) : null; }
  /** Pour chaque JSP : résultats de chaque séance validée, et évolution entre les deux dernières où il apparaît. */
  function evParJsp() {
    const out = {};
    evValidees().forEach(s => { const R = evResultats(s); Object.keys(R).forEach(j => (out[j] = out[j] || []).push({ s: s, r: R[j] })); });
    Object.keys(out).forEach(j => {
      const l = out[j], der = l[l.length - 1], av = l[l.length - 2];
      let up = 0, down = 0;
      if (av) Object.keys(der.r.livret).forEach(iid => { if (av.r.livret[iid] !== undefined) { const dl = EV_RANG[der.r.livret[iid]] - EV_RANG[av.r.livret[iid]]; if (dl > 0) up++; if (dl < 0) down++; } });
      l.tendance = !av ? '' : down > up ? 'down' : up > down ? 'up' : 'eq'; l.up = up; l.down = down;
    });
    return out;
  }
  function evVueResultats() {
    const V = evValidees(), peda = evPeda();
    if (!V.length) return '<div class="vide">Aucune séance validée pour l\'instant.</div>';
    const filt = evNivF !== 'Tous' ? evNivF : null, garde = j => (!filt || evNivJ(j) === filt);
    const barres = V.slice(-8).map(s => { const R = evResultats(s), v = []; Object.keys(R).filter(garde).forEach(j => Object.values(R[j].livret).forEach(x => v.push(x)));
      const n = v.length || 1, a = v.filter(x => x === 'A').length, e = v.filter(x => x === 'EVA').length, na = v.filter(x => x === 'NA').length;
      return '<div class="ev-barre"><div class="ev-barre-c"><span class="ev-fN" style="flex:' + na + '"></span><span class="ev-fE" style="flex:' + e + '"></span><span class="ev-fA" style="flex:' + a + '"></span></div><small>' + dFr(s.date).slice(0, 5) + '</small><small><b>' + Math.round(a / n * 100) + ' %</b></small></div>'; }).join('');
    const der = V[V.length - 1], Rd = evResultats(der), parL = {};
    Object.keys(Rd).filter(garde).forEach(j => Object.keys(Rd[j].livret).forEach(iid => { const z = parL[iid] = parL[iid] || [0, 0]; z[1]++; if (Rd[j].livret[iid] === 'A') z[0]++; }));
    const faibles = Object.keys(parL).filter(k => parL[k][1] >= 2).sort((a, b) => parL[a][0] / parL[a][1] - parL[b][0] / parL[b][1]).slice(0, 5);
    const P = evParJsp(), tend = { up: [], down: [], eq: [] };
    Object.keys(P).filter(garde).forEach(j => { if (P[j].tendance) tend[P[j].tendance].push(j); });
    let rates = '';
    if (peda) {
      const st = {}; V.slice(-3).forEach(s => (s.notes || []).forEach(n => { if (n[0] !== 'QCM' || n[3] === '_rem' || /^QL/.test(n[3]) || (filt && evNivJ(n[2]) !== filt)) return; const z = st[n[3]] = st[n[3]] || [0, 0]; z[1]++; if (n[4] === 'J') z[0]++; }));
      const l = Object.keys(st).filter(k => st[k][1] >= 2 && evBanqueQ(k)).sort((a, b) => st[a][0] / st[a][1] - st[b][0] / st[b][1]).slice(0, 5);
      if (l.length) rates = '<div class="bloc"><h3>Questions les plus ratées</h3>' + l.map(k => '<div class="ev-live"><span>' + esc(evBanqueQ(k).q) + '</span><b>' + Math.round(st[k][0] / st[k][1] * 100) + ' %</b></div>').join('') + '<p class="petit">Taux de réussite sur les trois dernières séances.</p></div>';
    }
    return '<h2 class="titre-vue">Résultats</h2><div class="filtres">' + ['Tous'].concat(NIVX).map(n => '<button class="puce' + (evNivF === n ? ' actif' : '') + '" data-act="evnivf" data-v="' + n + '">' + n + '</button>').join('') + '</div>' +
      '<div class="bloc"><h3>Photographie de chaque séance</h3><div class="ev-barres">' + barres + '</div><p class="petit">Part de A dans les résultats versés au livret (rouge NA, orange EVA, vert A).</p></div>' +
      '<div class="bloc"><h3>Progrès et régressions</h3><div class="ev-rep"><span class="res-A">▲ ' + tend.up.length + ' en progrès</span><span>● ' + tend.eq.length + ' stables</span><span class="res-EVA">▼ ' + tend.down.length + ' en baisse</span></div>' +
      (tend.down.length ? '<p class="petit" style="margin-top:8px">En baisse : ' + tend.down.map(j => peda ? '<button class="btn lien" data-act="evfiche" data-jid="' + esc(j) + '">' + esc(evNomJ(j)) + '</button>' : esc(evNomJ(j))).join(', ') + '</p>' : '') + '<p class="petit">Comparaison des mêmes lignes entre les deux dernières séances de chaque JSP.</p></div>' +
      (faibles.length ? '<div class="bloc"><h3>Points faibles du groupe · ' + esc(dFr(der.date)) + '</h3>' + faibles.map(k => { const p = Math.round(parL[k][0] / parL[k][1] * 100); return '<div class="ev-live"><span>' + esc(evLibLigne(k)) + '</span><span>' + p + ' % A</span></div><div class="mc-av"><span style="width:' + p + '%"></span></div>'; }).join('') + '<p class="petit">Sous 50 % : une reprise collective vaut mieux que des APC un par un.</p></div>' : '') + rates;
  }
  function evVueJsp() {
    const P = evParJsp(), q = evQ.trim().toLowerCase();
    const l = ((S.dataE && S.dataE.jsp) || []).filter(j => j.statut === 'Actif' && (evNivF === 'Tous' || j.niveau === evNivF) && (!q || nomJsp(j).toLowerCase().indexOf(q) >= 0))
      .sort((a, b) => a.niveau.localeCompare(b.niveau) || nomJsp(a).localeCompare(nomJsp(b), 'fr'));
    const T = { up: ['▲ progrès', 'valide'], down: ['▼ baisse', 'revoir'], eq: ['● stable', 'brouillon'] };
    return '<h2 class="titre-vue">JSP · séances d\'évaluation</h2><div class="filtres">' + ['Tous'].concat(NIVX).map(n => '<button class="puce' + (evNivF === n ? ' actif' : '') + '" data-act="evnivf" data-v="' + n + '">' + n + '</button>').join('') + '</div>' +
      l.map(j => { const h = P[j.id], der = h ? h[h.length - 1] : null, p = der ? evPctA(der.r.livret) : null;
        return '<button class="carte" data-act="evfiche" data-jid="' + esc(j.id) + '"><div class="corps"><div class="titre">' + esc(evNomJ(j.id)) + ' <span class="badge">' + esc(j.niveau) + '</span></div>' +
          '<div class="meta">' + (der ? h.length + ' séance(s) · dernière : ' + (p == null ? '—' : p + ' % A') : 'pas encore évalué en séance') + '</div></div>' + (h && h.tendance ? '<span class="statut ' + T[h.tendance][1] + '">' + T[h.tendance][0] + '</span>' : '') + '</button>'; }).join('');
  }
  function evVueFicheJsp(jid) {
    const h = evParJsp()[jid] || [];
    return evRetour('JSP', 'evvue', ' data-v="jsp"') + '<h2 class="titre-vue">' + esc(evNomJ(jid)) + ' <span class="badge">' + esc(evNivJ(jid)) + '</span></h2>' +
      (h.tendance ? '<div class="bloc"><div class="ev-rep"><span class="res-A">▲ ' + h.up + ' ligne(s) en progrès</span><span class="res-EVA">▼ ' + h.down + ' en baisse</span></div><p class="petit">Par rapport à la séance précédente, sur les mêmes lignes du livret.</p></div>' : '') +
      (h.length ? h.slice().reverse().map((x, k, arr) => { const prev = arr[k + 1];
        return '<div class="bloc"><div class="bloc-tete"><h3>' + esc(x.s.titre) + '</h3><span class="petit">' + dFr(x.s.date) + '</span></div>' +
          (x.r.qcm ? '<div class="ev-live"><span>QCM</span><span>' + x.r.qcm.pct + ' % ' + evBadge(x.r.qcm.res) + '</span></div>' : '') +
          (x.s.d.ateliers || []).filter(a => x.r.ateliers[a.id]).map(a => '<div class="ev-live"><span>' + esc(a.nom) + '</span>' + evBadge(x.r.ateliers[a.id]) + '</div>').join('') +
          '<details><summary class="petit">Lignes du livret (' + Object.keys(x.r.livret).length + ')</summary>' + Object.keys(x.r.livret).map(iid => { const p = prev && prev.r.livret[iid], dl = p ? EV_RANG[x.r.livret[iid]] - EV_RANG[p] : 0;
            return '<div class="ev-live"><span>' + esc(evLibLigne(iid)) + (dl > 0 ? ' <b class="ev-up">▲</b>' : dl < 0 ? ' <b class="ev-down">▼</b>' : '') + '</span>' + evBadge(x.r.livret[iid]) + '</div>'; }).join('') + '</details></div>'; }).join('') : '<div class="vide">Pas encore de séance validée pour ce JSP.</div>');
  }

  /* Impression (copies du QCM, corrigé, plan) */
  function evImprimer(s, quoi) {
    const d = s.d, q = d.qcm || {}, titre = esc(s.titre) + ' · ' + esc(dateLongue(s.date));
    let h = '';
    if (quoi === 'plan') h = '<div class="imp-page"><h1>Plan de rotation</h1><p>' + titre + '</p>' + evTablePlan(s, true) + '</div>';
    else if (quoi === 'corrige') h = Object.keys(q.versions || {}).map(v => '<div class="imp-page"><h1>Corrigé du QCM ' + v + '</h1><p>' + titre + '</p><ol>' + q.versions[v].map(id => evBanqueQ(id, s)).filter(Boolean).map(x => '<li><b>' + esc(x.q) + '</b> <i>(' + String(x.pts).replace('.', ',') + ' pt)</i><br>Réponse : ' + esc(evCorrige(x)) + (x.expl ? '<br><small>' + esc(x.expl) + '</small>' : '') + '</li>').join('') + '</ol></div>').join('');
    else {
      const parV = {}; (d.binomes || []).forEach(b => b.forEach(j => { const v = evNivJ(j); if (q.versions && q.versions[v]) (parV[v] = parV[v] || []).push(j); }));
      if (!Object.keys(parV).length) evPresents(s).jids.forEach(j => { const v = evNivJ(j); if (q.versions && q.versions[v]) (parV[v] = parV[v] || []).push(j); });
      Object.keys(parV).sort().forEach(v => parV[v].forEach(j => {
        const jsp = evJsp(j);
        h += '<div class="imp-page"><div class="imp-t"><div><h1>QCM ' + v + '</h1><p>' + titre + ' · ' + (q.duree || 15) + ' minutes</p></div><div class="imp-nom">' + esc(jsp ? (jsp.prenom + ' ' + jsp.nom) : j) + '<br><small>' + v + '</small></div></div>' +
          '<ol>' + q.versions[v].map(id => evBanqueQ(id, s)).filter(Boolean).map(x => '<li><b>' + esc(x.q) + '</b> <i>(' + String(x.pts).replace('.', ',') + ' pt' + (x.type === 'plusieurs' ? ' · plusieurs réponses possibles' : '') + ')</i>' +
            (x.type === 'courte' ? '<div class="imp-l"></div><div class="imp-l"></div>' : '<div class="imp-r">' + x.rep.map((r, i) => r ? '<span>☐ ' + 'ABCD'.charAt(i) + '. ' + esc(r) + '</span>' : '').join('') + '</div>') + '</li>').join('') + '</ol></div>';
      }));
      if (!h) { toast('Aucune copie à imprimer : choisis les questions et fais les binômes (ou saisis les présences).', true); return; }
    }
    let z = document.getElementById('impression'); if (!z) { z = document.createElement('div'); z.id = 'impression'; document.body.appendChild(z); }
    z.innerHTML = h; document.documentElement.classList.add('impr');
    const fin = () => { document.documentElement.classList.remove('impr'); z.innerHTML = ''; window.removeEventListener('afterprint', fin); };
    window.addEventListener('afterprint', fin);
    setTimeout(() => { try { window.print(); } catch (e) { toast('Impression impossible sur cet appareil.', true); } setTimeout(fin, 60000); }, 150);
  }

  /* ----- Actions ----- */
  function evChamp(el) {
    const E = S.evEdit; if (!E) return;
    const k = el.dataset.evf, i = Number(el.dataset.i), d = E.d;
    const v = el.type === 'checkbox' ? el.checked : el.value;
    if (k === 'titre' || k === 'date') E[k] = v;
    else if (k === 'photo') d.photo = v;
    else if (k === 'debut') d.debut = v;
    else if (k === 'tour' || k === 'changement') d[k] = Number(v) || 0;
    else if (k === 'qcm.actif') { d.qcm.actif = v; evEditModif(); rendre(); return; }
    else if (k === 'qcm.duree') d.qcm.duree = Number(v) || 15;
    else if (k === 'at.nom' || k === 'at.lieu') { if (d.ateliers[i]) d.ateliers[i][k.slice(3)] = v; }
    evEditModif();
  }
  function agirChangeEval(act, el) {
    const E = S.evEdit;
    switch (act) {
      case 'evfsel': {
        if (!E) return true; const k = el.getAttribute('data-k'), i = Number(el.getAttribute('data-i'));
        if (k === 'pilote') E.d.pilote = el.value; else if (k === 'qcm.correcteur') E.d.qcm.correcteur = el.value; else if (k === 'at.ev' && E.d.ateliers[i]) E.d.ateliers[i].ev = el.value;
        evEditModif(); rendre(); return true;
      }
      case 'evatmodele': {
        const m = (EVD().modeles || []).find(x => x.id === el.value); if (!m || !E) return true;
        E.d.ateliers.push({ nom: m.atelier.nom || m.nom, lieu: m.atelier.lieu || '', ev: '', lignes: evClone(m.atelier.lignes || []), libres: evClone(m.atelier.libres || []) });
        evEditModif(); rendre(); return true;
      }
      case 'evqtype': { const f = evLireQform(); if (f) { if (f.type === 'vraifaux') f.bonnes = f.bonnes.slice(0, 1); const z = document.getElementById('evQrep'); if (z) z.innerHTML = evRepHtml(f); } return true; }
    }
    return false;
  }
  /** Saisies au clavier de l'espace (renvoie true si traitée). */
  function majChampEval(ev) {
    const el = ev.target, d = el.dataset || {};
    if (d.evf !== undefined) { evChamp(el); if (ev.type === 'change' && el.type !== 'checkbox' && (d.evf === 'tour' || d.evf === 'changement' || d.evf === 'debut' || d.evf === 'date')) rendre(); return true; }
    if (d.evniv && ev.type === 'change') { const E = S.evEdit; if (E) { const n = d.evniv; E.niveaux = el.checked ? NIVX.filter(x => x === n || E.niveaux.indexOf(x) >= 0) : E.niveaux.filter(x => x !== n); evEditModif(); rendre(); } return true; }
    if (d.evqv && ev.type === 'change') { const E = S.evEdit; if (E) { const l = E.d.qcm.versions[d.evqv] = E.d.qcm.versions[d.evqv] || []; const i = l.indexOf(el.value); if (el.checked && i < 0) l.push(el.value); if (!el.checked && i >= 0) l.splice(i, 1); evEditModif(); } return true; }
    if (d.evq) { if (ev.type !== 'input') return true; evQ = el.value; const r = document.getElementById('evBanqueRes'); if (r) { const t = document.createElement('div'); t.innerHTML = evVueBanque(); r.innerHTML = t.querySelector('#evBanqueRes').innerHTML; } return true; }
    if (d.evlq) { if (ev.type !== 'input') return true; evSel.lq = el.value; const pos = el.selectionStart; evPanneauLignes(Number(d.i)); const n = document.querySelector('[data-evlq]'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { } } return true; }
    if (d.evobs !== undefined) { const s = evSeance(S.evOuvre && S.evOuvre.id); if (s && S.evOuvre.at) { clearTimeout(evSel.obsT); const v = el.value; evSel.obsT = setTimeout(() => evNoter(s, 'ATELIER', S.evOuvre.at, d.evobs, '_obs', v.trim()), 600); } return true; }
    if (d.evrem !== undefined) { const s = evSeance(S.evOuvre && S.evOuvre.id); if (s && S.evOuvre.v) { clearTimeout(evSel.remT); const v = el.value; evSel.remT = setTimeout(() => evNoter(s, 'QCM', S.evOuvre.v, d.evrem, '_rem', v.trim()), 600); } return true; }
    return false;
  }
  function agirEval(act, el) {
    if (!/^ev/.test(act) && !(act === 'actualiser' && S.espaceEnc === 'evaluation')) return false;
    if (act === 'actualiser') { evSyncT = 0; evCharger(); return false; } // la synchro habituelle continue
    const id = el.getAttribute('data-id'), i = Number(el.getAttribute('data-i')), k = Number(el.getAttribute('data-k')), v = el.getAttribute('data-v');
    const o = S.evOuvre, s = o ? evSeance(o.id) : null, E = S.evEdit;
    const rendreHaut = () => { sauver(); rendre(); window.scrollTo(0, 0); };
    switch (act) {
      case 'evvue': S.evVue = v; S.evOuvre = null; rendreHaut(); return true;
      case 'evfermer': viderAuto(); S.evOuvre = null; rendreHaut(); return true;
      case 'evouvrir': {
        const m = el.getAttribute('data-m'), sx = evSeance(id);
        if (m === 'prep' || m === 'binomes') { if (!E || E.id !== id || !E.modif) { S.evEdit = null; evEdit(sx); } }
        S.evOuvre = { m: m, id: id, at: el.getAttribute('data-at') || (o && o.id === id ? o.at : undefined) };
        if (m === 'pilote' || m === 'atelier') evPollT = 0;
        rendreHaut(); return true;
      }
      case 'evnouvelle': evNouvelle(); return true;
      case 'evvisi': {
        const D = EVD(), nouv = !D.ouvert;
        if (nouv && !confirm('Ouvrir l\'espace Évaluation à tous ? Les encadrants verront le bouton « Évaluation » et les JSP la photographie des séances validées.')) return true;
        D.ouvert = nouv; if (S.dataE) S.dataE.evalOuvert = nouv;
        ajouterOp('eval.visibilite', { ouvert: nouv }, nouv ? 'Ouvrir l\'espace Évaluation' : 'Masquer l\'espace Évaluation', 'eval'); return true;
      }
      case 'evenreg': evEnregistrer(); return true;
      case 'evsuppr': if (confirm('Supprimer cette séance et toutes ses notes ?')) { ajouterOp('eval.seance', { seance: { id: id }, supprimer: true }, 'Suppression d\'une séance d\'évaluation', 'eval'); S.evOuvre = null; S.evEdit = null; rendreHaut(); } return true;
      case 'evprevenir': if (E && E.modif) { toast('Enregistre d\'abord la séance.', true); return true; } ajouterOp('eval.prevenir', { id: id }, 'Prévenir les évaluateurs', 'eval'); return true;
      case 'evatajout': if (E) { E.d.ateliers.push({ nom: '', lieu: '', ev: '', lignes: [], libres: [] }); evEditModif(); rendre(); } return true;
      case 'evatsuppr': if (E && confirm('Retirer cet atelier ?')) { E.d.ateliers.splice(i, 1); evEditModif(); rendre(); } return true;
      case 'evatlignes': evSel.lq = ''; fermerPanneau(); evPanneauLignes(i); return true;
      case 'evlajout': if (E && E.d.ateliers[i]) { E.d.ateliers[i].lignes.push({ iid: v, secu: false }); evEditModif(); evPanneauLignes(i); } return true;
      case 'evlsuppr': if (E && E.d.ateliers[i]) { E.d.ateliers[i].lignes.splice(k, 1); evEditModif(); evPanneauLignes(i); } return true;
      case 'evlsecu': if (E && E.d.ateliers[i]) { const l = E.d.ateliers[i].lignes[k]; l.secu = !l.secu; evEditModif(); evPanneauLignes(i); } return true;
      case 'evcajout': { const t = (document.getElementById('evLibre') || {}).value || ''; if (E && E.d.ateliers[i] && t.trim()) { E.d.ateliers[i].libres = E.d.ateliers[i].libres || []; E.d.ateliers[i].libres.push({ lib: t.trim() }); evEditModif(); evPanneauLignes(i); } return true; }
      case 'evcsuppr': if (E && E.d.ateliers[i]) { E.d.ateliers[i].libres.splice(k, 1); evEditModif(); evPanneauLignes(i); } return true;
      case 'evatmodsave': { const a = E && E.d.ateliers[i]; if (!a || !String(a.nom || '').trim()) { toast('Donne d\'abord un nom à l\'atelier.', true); return true; } ajouterOp('eval.modele', { nom: a.nom, atelier: a }, 'Modèle d\'atelier « ' + a.nom + ' »', 'eval'); return true; }
      case 'evfermerlignes': case 'evfermerversion': fermerPanneau(); rendre(); return true;
      case 'evqchoisir': evPanneauVersion(v); return true;
      case 'evtirer': {
        if (!E || !s) return true; const pr = evPresents(s);
        if (E.d.binomes.length && !confirm('Refaire tous les binômes ?')) return true;
        E.d.binomes = evTirer(pr.jids, v === '1'); evSel.swap = null; evEditModif(); rendre(); return true;
      }
      case 'evswap': {
        if (!E) return true; const sw = evSel.swap;
        if (!sw) { evSel.swap = [i, k]; rendre(); return true; }
        if (sw[0] !== i || sw[1] !== k) { const b = E.d.binomes, t = b[sw[0]][sw[1]]; b[sw[0]][sw[1]] = b[i][k]; b[i][k] = t; evEditModif(); }
        evSel.swap = null; rendre(); return true;
      }
      case 'evbinretire': if (E) { E.d.binomes[i].splice(k, 1); E.d.binomes = E.d.binomes.filter(b => b.length); evSel.swap = null; evEditModif(); rendre(); } return true;
      case 'evbinajout': if (E) { const b = E.d.binomes, der = b[b.length - 1]; if (der && der.length < 3) der.push(v); else b.push([v]); evEditModif(); rendre(); } return true;
      case 'evplanb': evSel.planB = v === '' ? undefined : Number(v); rendre(); return true;
      case 'evimprimer': { const sx = evSeance(id || (o && o.id)); if (!sx) return true; if (E && E.id === sx.id && E.modif) { toast('Enregistre d\'abord la séance.', true); return true; } evImprimer(sx, v); return true; }
      case 'evchrono': {
        if (!navigator.onLine) { toast('Pas de réseau : le chrono commun a besoin du réseau.', true); return true; }
        if (v === 'suivant' && s && evChronoEtat(s.d.chrono).tour >= evNbTours(s.d) && !confirm('Terminer la séance ?')) return true;
        el.disabled = true;
        appel('eval.chrono', { id: id, cmd: v }, 'eval', 20000).then(r => {
          if (!r.ok) { toast(r.erreur, true); return rendre(); }
          S.evOffset = r.serveur - Date.now(); const sx = evSeance(id); if (sx) { sx.d.chrono = r.chrono; sx.statut = r.statut; }
          sauver(); rendre();
        }, e => { toast(e.message, true); rendre(); });
        return true;
      }
      case 'evatchoix': if (o) { o.at = v; evSel.bin = null; rendreHaut(); } return true;
      case 'evbin': if (evSel.bin) { evSel.bin.b = Number(v); rendreHaut(); } return true;
      case 'evnote': {
        if (!s || !o.at) return true;
        const jid = el.getAttribute('data-jid'), elm = el.getAttribute('data-el'), cur = (evNotesDe(s)['ATELIER|' + o.at + '|' + jid + '|' + elm] || {}).val;
        evNoter(s, 'ATELIER', o.at, jid, elm, cur === v ? '' : v); const y = window.scrollY; rendre(); window.scrollTo(0, y); return true;
      }
      case 'evtag': {
        if (!s || !o.at) return true; const jid = el.getAttribute('data-jid'), key = 'ATELIER|' + o.at + '|' + jid + '|_tags';
        let t = []; try { t = JSON.parse((evNotesDe(s)[key] || {}).val || '[]'); } catch (e) { }
        const p = t.indexOf(v); if (p >= 0) t.splice(p, 1); else t.push(v);
        evNoter(s, 'ATELIER', o.at, jid, '_tags', t.length ? JSON.stringify(t) : ''); el.classList.toggle('actif'); return true;
      }
      case 'evqver': if (o) { o.v = v; o.jid = null; rendreHaut(); } return true;
      case 'evqmode': evSel.qmode = v; rendre(); return true;
      case 'evqjsp': if (o) { o.jid = v; rendreHaut(); } return true;
      case 'evqq': if (o) { o.q = v; rendre(); } return true;
      case 'evqnote': {
        if (!s || !o.v) return true; const jid = el.getAttribute('data-jid'), q = el.getAttribute('data-q'), cur = (evNotesDe(s)['QCM|' + o.v + '|' + jid + '|' + q] || {}).val;
        evNoter(s, 'QCM', o.v, jid, q, cur === v ? '' : v); const y = window.scrollY; rendre(); window.scrollTo(0, y); return true;
      }
      case 'evsyndet': if (s) evPanneauDetail(s, el.getAttribute('data-jid')); return true;
      case 'evfinal': { if (!s) return true; const jid = el.getAttribute('data-jid'); evNoter(s, 'FINAL', '', jid, el.getAttribute('data-el'), v); evPanneauDetail(s, jid); rendre(); return true; }
      case 'evvalider': {
        if (!confirm('Valider la séance ? Les résultats vont au livret, les NA créent leurs APC.')) return true;
        viderAuto(); const ph = document.getElementById('evPhoto');
        ajouterOp('eval.valider', { id: id, photo: ph ? ph.checked : true }, 'Validation de la séance d\'évaluation', 'eval'); return true;
      }
      case 'evrouvrir': if (confirm('Rouvrir la séance ? Une nouvelle validation remplacera ses résultats au livret.')) ajouterOp('eval.rouvrir', { id: id }, 'Rouvrir une séance d\'évaluation', 'eval'); return true;
      case 'evnivf': evNivF = v; rendre(); return true;
      case 'evqnouv': evPanneauQuestion(null); return true;
      case 'evqmodif': evPanneauQuestion(v); return true;
      case 'evqok': {
        const f = evLireQform(); if (!f) return true;
        if (!f.q) { toast('Écris la question.', true); return true; }
        if (f.type !== 'courte' && !f.bonnes.length) { toast('Coche la bonne réponse.', true); return true; }
        if (f.type === 'courte' && !f.rep[0]) { toast('Écris la réponse attendue.', true); return true; }
        if (!f.niv.length) f.niv = ['TOUS'];
        fermerPanneau(); ajouterOp('eval.banque', { q: f }, f.id ? 'Question ' + f.id + ' modifiée' : 'Nouvelle question d\'évaluation', 'eval'); return true;
      }
      case 'evqlibre': if (E) { evPanneauQuestion(null, k); } return true;
      case 'evqlok': {
        const f = evLireQform(); if (!f || !E) return true;
        if (!f.q) { toast('Écris la question.', true); return true; }
        if (f.type !== 'courte' && !f.bonnes.length) { toast('Coche la bonne réponse.', true); return true; }
        if (f.type === 'courte' && !f.rep[0]) { toast('Écris la réponse attendue.', true); return true; }
        if (!f.niv.length) { toast('Coche au moins un niveau.', true); return true; }
        const Q = E.d.qcm, L = Q.libres = Q.libres || [], nouv = !(f.libreK >= 0);
        const x = { id: f.id, niv: f.niv, type: f.type, q: f.q, rep: f.rep, bonnes: f.bonnes, pts: f.pts, expl: f.expl, iid: f.iid };
        if (nouv) x.id = 'QL' + (L.reduce((m, z) => Math.max(m, Number(String(z.id).slice(2)) || 0), 0) + 1);
        if (nouv) L.push(x); else L[f.libreK] = x;
        E.niveaux.forEach(n => { const v = Q.versions[n] = Q.versions[n] || [], i = v.indexOf(x.id); if (f.niv.indexOf(n) >= 0) { if (i < 0) v.push(x.id); } else if (i >= 0) v.splice(i, 1); });
        if (nouv && f.garder) ajouterOp('eval.banque', { q: { niv: f.niv, theme: 'Questions libres', iid: f.iid, type: f.type, q: f.q, rep: f.rep, bonnes: f.bonnes, pts: f.pts, expl: f.expl, actif: true } }, 'Question libre gardée dans la banque', 'eval');
        evEditModif(); fermerPanneau(); rendre(); toast(nouv ? 'Question libre ajoutée aux copies ' + f.niv.join(', ') + '.' : 'Question libre modifiée.'); return true;
      }
      case 'evqlsuppr': if (E && confirm('Retirer cette question de la séance ?')) { const Q = E.d.qcm, x = (Q.libres || [])[k]; if (x) { Q.libres.splice(k, 1); Object.keys(Q.versions).forEach(n => Q.versions[n] = Q.versions[n].filter(id => id !== x.id)); } evEditModif(); fermerPanneau(); rendre(); } return true;
      case 'evqsuppr': if (confirm('Supprimer cette question ?')) { fermerPanneau(); ajouterOp('eval.banque', { q: { id: v }, supprimer: true }, 'Suppression de la question ' + v, 'eval'); } return true;
      case 'evfiche': S.evOuvre = { m: 'fiche', jid: el.getAttribute('data-jid') }; rendreHaut(); return true;
    }
    return false;
  }
  /** Réponses du serveur aux opérations de l'espace. */
  /** v1.20.1 : la préparation modifiée pendant l'envoi récupère les numéros d'ateliers et de critères donnés par le serveur. */
  function evReprendreIds(d, srv) {
    if (!d || !srv) return;
    (d.ateliers || []).forEach((a, i) => { const z = (srv.ateliers || [])[i]; if (!z) return; if (!a.id) a.id = z.id; (a.libres || []).forEach((c, k) => { if (!c.id && z.libres && z.libres[k]) c.id = z.libres[k].id; }); });
    const ql = (d.qcm || {}).libres || [], zl = (srv.qcm || {}).libres || []; ql.forEach((x, k) => { if (!x.id && zl[k]) x.id = zl[k].id; });
  }
  function appliquerEval(rep, op) {
    const D = EVD(); if (!D) return;
    const a = op.action, meta = op.meta || {};
    if (a === 'eval.visibilite') { D.ouvert = !!rep.ouvert; if (S.dataE) S.dataE.evalOuvert = D.ouvert; }
    if (a === 'eval.seance') {
      if (rep.supprime) D.seances = (D.seances || []).filter(x => x.id !== rep.supprime);
      else if (rep.seance) {
        const ex = (D.seances || []).find(x => x.id === rep.seance.id);
        if (ex) Object.assign(ex, rep.seance); else (D.seances = D.seances || []).push(Object.assign({ role: { ateliers: [], correcteur: false, pilote: true }, notes: [] }, rep.seance));
        if (S.evEdit && ((meta.tmp && S.evEdit.tmp === meta.tmp) || S.evEdit.id === rep.seance.id)) { if (!S.evEdit.modif) S.evEdit = null; else { S.evEdit.id = rep.seance.id; evReprendreIds(S.evEdit.d, rep.seance.d); } }
        if (S.evOuvre && !S.evOuvre.id && meta.tmp) S.evOuvre.id = rep.seance.id;
      }
    }
    if (rep.banque) D.banque = rep.banque;
    if (rep.modeles) D.modeles = rep.modeles;
    if (a === 'eval.valider' || a === 'eval.rouvrir') { evSyncT = 0; setTimeout(() => evCharger(true), 300); }
  }

  /* =====================================================================
   * v1.21 — ESPACE « ASSO » (bureau de l'association : président, trésorière, secrétaire)
   *  Le serveur (API du Sheet Association) décide de tout : il n'envoie à chacun que ce qu'il a le droit de voir.
   *  S.dataA = données reçues ; S.mode === 'asso' = personne du bureau sans accès au reste de l'appli.
   * ===================================================================== */
  const AD = () => S.dataA || null;
  const assoVisible = () => !!(apiOk('asso') && AD() && !apercuU);
  const aTres = () => AD().moi.fonction === 'Trésorière', aPres = () => AD().moi.fonction === 'Président', aSecr = () => AD().moi.fonction === 'Secrétaire';
  const aCpt = () => aTres() || aPres(); // tient les comptes : la trésorière, ou le président à sa place
  let asoFiltre = 'tous', asoEcrF = 'tout', asoAnnee = null, asoForm = null, asoOccupe = false;
  const cts = x => Math.round((Number(x) || 0) * 100);
  function eur(x) { const c = cts(x), a = Math.abs(c); return (c < 0 ? '−' : '') + String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+$)/g, '\u202f') + (a % 100 ? ',' + pad(a % 100) : '') + '\u00a0€'; }
  const aDateC = iso => { const d = dObj(iso); return d.getDate() + (d.getDate() === 1 ? 'er' : '') + ' ' + MOIS[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''); };
  // Exercice du 1er septembre au 31 août, désigné par l'année où il se termine.
  const aExo = iso => Number(iso.slice(0, 4)) + (iso.slice(5, 7) >= '09' ? 1 : 0), aExoNom = y => (y - 1) + '-' + y, aExoFin = y => y + '-08-31', aDeb1 = () => (AD().annee1 - 1) + '-09-01', aDeb1T = () => '1er septembre ' + (AD().annee1 - 1);
  /** Date proposée dans les formulaires : aujourd'hui, sans remonter avant le premier exercice. */
  const aDateDef = () => { const a = auj(), m = aDeb1(); return a < m ? m : a; };
  const aAttente = () => S.outbox.filter(o => o.module === 'asso');

  /** Une personne hors bureau n'est interrogée qu'une fois par jour : l'espace n'existe pas pour elle. */
  async function assoSync() {
    if (!apiOk('asso') || apercuU || !S.code || S.mode === 'jsp') return;
    const code = S.code;
    if (S.assoNon && S.assoNon.c === empreinte(code) && Date.now() - S.assoNon.t < 864e5) return;
    let r; try { r = await appel('sync', null, 'asso'); } catch (e) { return; }
    if (S.code !== code || apercuU) return;
    if (r.ok) { aPoser(r); if (S.dataA) S.dataA.version = r.version; delete S.assoNon; }
    else if (r.bureau === false || r.auth === false) { delete S.dataA; delete S.dataR; delete S.dataAg; delete S.jspAg; delete S.dataConf; S.assoNon = { c: empreinte(code), t: Date.now() }; if (S.espaceEnc === 'asso' || S.espaceEnc === 'reu') S.espaceEnc = 'section'; }
    else return;
    sauver(); if (!couche.innerHTML) rendreFond();
  }

  /** Total réglé par un JSP pour une saison (paiements + ce qui a été réglé avant l'appli). */
  function aRegle(jid, s) {
    const D = AD();
    return (D.ecritures.filter(e => e.type === 'Recette' && e.jspId === jid && e.saison === s).reduce((t, e) => t + cts(e.montant), 0) + D.reprises.filter(r => r.jspId === jid && r.saison === s).reduce((t, r) => t + cts(r.montant), 0)) / 100;
  }
  /** JSP suivis pour la saison : les actifs, et ceux qui sont partis mais ont payé. */
  function aCotis(s) {
    const D = AD(), du = D.saisons[s] || 0, duE = (D.saisonsEnc || {})[s] || 0;
    const l = D.membres.jsp.concat(duE ? (D.membres.adultes || []).map(a => ({ id: 'M:' + a.id, nom: a.nom, niveau: 'Encadrant', actif: true, enc: true })) : []).map(j => { const r = aRegle(j.id, s), du = j.enc ? duE : D.saisons[s] || 0; return { id: j.id, nom: j.nom, niveau: j.niveau, actif: j.actif, enc: !!j.enc, regle: r, du: du, etat: cts(r) >= cts(du) ? 'ok' : r > 0 ? 'part' : 'rien' }; }).filter(j => j.actif || j.regle > 0);
    l.sort((a, b) => a.enc - b.enc || a.niveau.localeCompare(b.niveau) || a.nom.localeCompare(b.nom, 'fr'));
    return { l: l, du: du, duE: duE, recu: l.reduce((t, j) => t + cts(j.regle), 0) / 100, total: l.filter(j => j.actif || j.etat === 'ok').reduce((t, j) => t + cts(j.du), 0) / 100, suivre: l.filter(j => j.actif && j.etat !== 'ok') };
  }
  const aSaisonVue = () => S.asoSaison && AD().saisons[S.asoSaison] != null ? S.asoSaison : AD().saison;
  const aDeposer = () => AD().ecritures.filter(e => e.banque === 'À déposer');
  const A_ST = { ok: ['valide', 'À jour'], part: ['revoir', 'En cours'], rien: ['alerte-b', 'En attente'] };
  const aLigne = (t, d, droite, act, extra) => '<' + (act ? 'button' : 'div') + ' class="aso-l"' + (act ? ' data-act="' + act + '"' + (extra || '') : '') + '><span class="aso-c"><b>' + t + '</b>' + (d ? '<span class="petit">' + d + '</span>' : '') + '</span>' + (droite || '') + '</' + (act ? 'button' : 'div') + '>';
  const aBadge = (cl, t) => '<span class="statut ' + cl + '">' + t + '</span>';
  const aChamp = (lib, html, large) => '<div class="champ' + (large === false ? '' : ' large') + '"><label>' + lib + '</label>' + html + '</div>';
  const aMont = (n, v) => '<input name="' + n + '" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + esc(v == null ? '' : String(v).replace('.', ',')) + '">';
  const aErr = '<p id="asoErr" class="alerte rouge champ large" role="alert" style="display:none;margin:0"></p>';
  const aBoutons = (act, lib, extra) => '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="' + act + '"' + (extra || '') + '>' + lib + '</button><button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div>';
  const aPuces = (nom, l, v) => '<div class="filtres" role="group">' + l.map(x => '<button type="button" class="puce' + (x[0] === v ? ' actif' : '') + '" aria-pressed="' + (x[0] === v) + '" data-act="asofiltre" data-k="' + nom + '" data-v="' + esc(x[0]) + '">' + esc(x[1]) + '</button>').join('') + '</div>';

  function rendreAsso() {
    clearInterval(mcTimer); mcTimer = null; clearInterval(evTimer); evTimer = null;
    const D = AD(), y = window.scrollY, seul = S.mode === 'asso', compta = !aSecr();
    const vues = ['accueil', 'membres'].concat(compta ? ['comptes'] : [], ['reunions', 'plus']); // v1.26 : Dossier et Profil rejoignent « Plus »
    if (S.asoVue === 'dossier' || S.asoVue === 'moi') S.asoVue = 'plus';
    if (vues.indexOf(S.asoVue) < 0) S.asoVue = 'accueil';
    if (!compta && S.asoOuvre && ['feuille', 'odj', 'pv', 'rep', 'manifs', 'manif', 'decs', 'frais'].concat(ASO_SOUS).indexOf(S.asoOuvre.m) < 0) S.asoOuvre = null;
    const o = S.asoOuvre, L = { accueil: [ICO.accueil, 'Accueil'], membres: [ICO.jsp, 'Membres'], comptes: [ICO.euro, 'Comptes'], reunions: [ICO.planning, 'Réunions'], plus: [ICO.plus, 'Plus'] };
    const att = aAttente();
    const ges = o && G_VUES.indexOf(o.m) >= 0 && (S.asoVue === 'accueil' || S.asoVue === 'plus') ? gestVue(o) : null;
    const contenu = ges ? ges : o && o.m === 'jsp' ? asoVueJsp(o.id) : o && o.m === 'bilan' ? asoVueBilan() : S.asoVue === 'membres' ? asoVueMembres() : S.asoVue === 'reunions' ? asoVueReunions() : S.asoVue === 'comptes' ? asoVueComptes() : S.asoVue === 'plus' ? (o && ASO_SOUS.indexOf(o.m) >= 0 ? asoSousPlus(o.m) : asoVuePlus()) : asoVueAccueil();
    app.innerHTML = '<div class="haut" id="haut">' + entete('Association', D.moi.nom + ' · ' + D.moi.fonction, seul ? '' : basculeEnc(), 'as') + '<button class="etat" id="etat" data-act="actualiser"></button></div>' +
      '<main>' + (D.test ? '<div class="alerte">🧪 <b>Mode test</b> : ces comptes sont des essais, ils seront effacés avant l\'utilisation réelle.</div>' : '') +
      (att.length ? '<div class="alerte">⏳ En attente d\'envoi, à ne pas ressaisir :<br>' + att.map(x => '• ' + esc(x.libelle)).join('<br>') + '</div>' : '') +
      S.refus.map((r, i) => r.op.module === 'asso' ? '<div class="alerte rouge"><b>Refusé : ' + esc(r.libelle) + '</b><br>' + esc(r.erreur) + '<br><button class="btn lien" data-act="oublierrefus" data-i="' + i + '">Effacer ce message</button></div>' : '').join('') + contenu + '</main>' +
      '<nav class="nav">' + vues.map(v => '<button data-act="asovue" data-v="' + v + '" class="' + (S.asoVue === v ? 'actif' : '') + '"><span class="ico">' + L[v][0] + '</span>' + L[v][1] + '</button>').join('') + '</nav>';
    window.scrollTo(0, y); majEtat(); majHaut(); if (seul) verifNouv();
  }

  /* ---------- Accueil ---------- */
  function asoAFaire() {
    const D = AD(), l = [], a = auj(), J30 = plusJours(a, 30), x = (t, d, act, extra) => l.push([t, d, act, extra]);
    if (aCpt()) {
      if (!D.departSaisi) x('Saisir le solde de départ', 'À partir du relevé bancaire au 31 août ' + (D.annee1 - 1), 'asodepart');
      const dep = aDeposer(); if (dep.length) x('Déposer ' + eur(D.soldes.aDeposer) + ' à la banque', dep.length + ' somme' + (dep.length > 1 ? 's' : '') + ' en attente', 'asodeposer');
      const sj = D.ecritures.filter(e => e.type === 'Dépense' && !e.justif && !e.corrige && !e.corrigeePar); if (sj.length) x('Ajouter ' + sj.length + ' justificatif' + (sj.length > 1 ? 's' : ''), sj.slice(0, 2).map(e => esc(e.lib) + ', ' + eur(e.montant)).join(' · '), 'asovue', ' data-v="comptes"');
    }
    if (!aSecr()) {
      const C = aCotis(D.saison); if (C.suivre.length && D.departSaisi) x(C.suivre.length + ' cotisation' + (C.suivre.length > 1 ? 's' : '') + ' à suivre', 'Saison ' + D.saison, 'asovue', ' data-v="membres"');
      D.exercices.filter(e => !e.clos && a > aExoFin(e.annee)).forEach(e => x('Clôturer l\'exercice ' + aExoNom(e.annee), 'Après le relevé de fin août', 'asobilan', ' data-a="' + e.annee + '"'));
    }
    (D.reunions || []).filter(k => k.feuille === 'Attente secrétaire').forEach(k => { if (aSecr()) x('Signer une feuille d\'émargement', esc(k.nom), 'rxvoir', ' data-m="feuille" data-id="' + k.id + '"'); });
    if (!aTres()) (D.reunions || []).forEach(k => {
      if (k.date >= a && !k.conv && k.limite && k.limite <= J30) x('Convoquer : ' + esc(k.nom), k.limite < a ? '⚠️ Délai de ' + k.delai + ' jours dépassé' : 'À envoyer avant le ' + aDateC(k.limite), 'rxvoir', ' data-m="odj" data-id="' + k.id + '"');
      if (k.date < a && !k.pvLe && k.peutPv && (k.points || []).length) x('Écrire le procès-verbal', esc(k.nom), 'rxvoir', ' data-m="pv" data-id="' + k.id + '"');
    });
    if (aPres()) D.acces.filter(z => !z.viaPlanning && !z.code).forEach(z => x('Créer le code de ' + esc(z.nom), 'Sans code, pas d\'accès à l\'espace Asso', 'asoplus', ' data-v="acces"'));
    D.echeances.filter(e => e.date <= J30).forEach(e => x(esc(e.titre), (e.date < a ? '⚠️ En retard depuis le ' : 'Pour le ') + aDateC(e.date), 'asoplus', ' data-v="eche"'));
    gestAFaire(x);
    if (aPres() && !D.documents.some(d => d.type === 'Statuts')) x('Ajouter les statuts', 'Plus ▸ Documents, au format PDF', 'asoplus', ' data-v="docs"');
    agAFaireBureau(x); // v1.26 : réponses à l'assemblée, procès-verbal à publier
    return l;
  }
  function asoVueAccueil() {
    const D = AD(), l = asoAFaire();
    let h = (S.mode === 'asso' ? dcCarte() : '') + '<div class="bloc"><div class="bloc-tete"><h3>À traiter</h3>' + (l.length ? '<span class="compte">' + l.length + '</span>' : '') + '</div>' + (l.length ? l.map(x => aLigne(x[0], x[1], '<span class="aso-f" aria-hidden="true">›</span>', x[2], x[3])).join('') : '<p class="petit">Rien à traiter pour le moment.</p>') + '</div>';
    const ag = (D.reunions || []).filter(k => k.type === 'ag' && k.date >= auj()).sort((a, b) => a.date.localeCompare(b.date))[0];
    if (ag) h += '<h3 class="groupe-t">Prochaine assemblée générale</h3>' + agCarteBureau(ag);
    else if (aPres()) h += '<div class="bloc"><h3>Assemblée générale</h3><p class="petit">Aucune assemblée prévue.</p><div class="btns"><button class="btn contour" data-act="rxcreer" data-t="ag">Préparer une assemblée générale</button></div></div>';
    if (!aSecr()) {
      const e = D.exercices[D.exercices.length - 1], C = aCotis(D.saison), p = C.total ? Math.min(100, Math.round(C.recu / C.total * 100)) : 0, n = k => C.l.filter(j => j.etat === k && (j.actif || k === 'ok')).length;
      h += '<h3 class="groupe-t">Comptes et cotisations</h3><button class="bloc aso-bloc" data-act="asovue" data-v="comptes"><span class="bloc-tete"><b>Compte de l\'association</b><span class="petit">exercice ' + aExoNom(e.annee) + '</span></span><span class="aso-gros">' + eur(D.soldes.banque) + '</span>' +
        '<span class="aso-2"><span class="aso-plus">Recettes ' + eur(e.totRec) + '</span><span class="aso-moins">Dépenses ' + eur(e.totDep) + '</span></span>' + (D.soldes.aDeposer ? '<span class="petit">Plus ' + eur(D.soldes.aDeposer) + ' à déposer</span>' : '') + '</button>' +
        '<button class="bloc aso-bloc" data-act="asovue" data-v="membres"><span class="bloc-tete"><b>Cotisations ' + D.saison + '</b><span class="petit">' + eur(C.recu) + ' sur ' + eur(C.total) + '</span></span><span class="aso-jauge"><span style="width:' + p + '%"></span></span><span class="petit">' + n('ok') + ' membres à jour, ' + n('part') + ' en plusieurs fois, ' + n('rien') + ' en attente</span></button>';
    }
    return h;
  }

  /* ---------- Membres et cotisations ---------- */
  function asoVueMembres() {
    const D = AD(), M = D.membres;
    const fin = '<div class="bloc"><h3>Membres votants (' + (M.adultes || []).length + ')</h3><p class="petit">Encadrants et animateurs. Les JSP ne votent pas (statuts, article 6).</p>' + (M.adultes || []).map(a => aLigne(esc(a.nom))).join('') + '</div>' +
      '<div class="bloc"><h3>Bureau</h3>' + M.comite.map(c => aLigne(esc(c.nom), esc(c.fonction))).join('') + '</div>';
    if (aSecr()) return '<div class="bloc"><h3>JSP (' + M.jsp.filter(j => j.actif).length + ')</h3>' + M.jsp.filter(j => j.actif).sort((a, b) => a.niveau.localeCompare(b.niveau) || a.nom.localeCompare(b.nom, 'fr')).map(j => aLigne(esc(j.nom), esc(j.niveau))).join('') + '</div>' + fin;
    const s = aSaisonVue(), C = aCotis(s), l = asoFiltre === 'suivre' ? C.suivre : C.l, p = C.total ? Math.min(100, Math.round(C.recu / C.total * 100)) : 0, sais = Object.keys(D.saisons).sort().reverse();
    return (sais.length > 1 ? '<div class="champ" style="margin-bottom:10px"><label for="asoS">Saison</label><select id="asoS" data-act-change="asosaison">' + options(sais, s) + '</select></div>' : '') +
      '<div class="bloc"><div class="bloc-tete"><h3>Cotisations ' + s + '</h3><span class="petit">' + eur(C.du) + ' par JSP' + (C.duE ? ', ' + eur(C.duE) + ' par encadrant' : '') + '</span></div><div class="aso-gros">' + eur(C.recu) + '</div><span class="aso-jauge"><span style="width:' + p + '%"></span></span><div class="petit">' + (C.suivre.length ? 'Reste ' + eur(C.suivre.reduce((t, j) => t + cts(j.du) - cts(j.regle), 0) / 100) : 'Tout est réglé') + ' · total attendu ' + eur(C.total) + '</div>' +
      (aCpt() ? '<div class="btns-l"><button class="btn lien" data-act="asomontant" data-s="' + s + '">Modifier les montants</button>' + (Number(s.slice(0, 4)) < D.annee1 ? '<button class="btn lien" data-act="asoreprise" data-s="' + s + '">Déjà réglé avant le ' + aDeb1T() + '</button>' : '') + '</div>' : '') + '</div>' +
      aPuces('asoFiltre', [['tous', 'Tous (' + C.l.length + ')'], ['suivre', 'À suivre (' + C.suivre.length + ')']], asoFiltre) +
      '<div class="bloc">' + (l.length ? l.map(j => aLigne(esc(j.nom), esc(j.niveau) + (j.actif ? '' : ' · a quitté la section') + (j.etat === 'part' ? ' · ' + eur(j.regle) + ' sur ' + eur(j.du) : ''), aBadge(A_ST[j.etat][0], A_ST[j.etat][1]), 'asojsp', ' data-id="' + esc(j.id) + '"')).join('') : '<p class="petit">Toutes les cotisations sont réglées.</p>') +
      (C.suivre.some(j => !j.enc) && aCpt() ? '<div class="btns"><button class="btn contour" data-act="asorelance">Préparer un message de relance</button></div>' : '') + '</div>' + fin;
  }
  function asoVueJsp(id) {
    const D = AD(), s = aSaisonVue(), j = aCotis(s).l.find(x => x.id === id); if (!j) { S.asoOuvre = null; return asoVueMembres(); }
    const reste = (cts(j.du) - cts(j.regle)) / 100, ecr = D.ecritures.filter(e => e.jspId === id && e.saison === s), rep = D.reprises.filter(r => r.jspId === id && r.saison === s && r.montant);
    return '<button class="btn lien" data-act="asoretour">‹ Membres</button><div class="bloc"><div class="bloc-tete"><h3>' + esc(j.nom) + '</h3>' + aBadge(A_ST[j.etat][0], A_ST[j.etat][1]) + '</div><div class="petit">' + esc(j.niveau) + ' · cotisation ' + s + '</div><div class="aso-gros">' + eur(j.regle) + '</div><span class="aso-jauge"><span style="width:' + Math.min(100, j.du ? j.regle / j.du * 100 : 0) + '%"></span></span><div class="petit">' + (reste > 0 ? 'Reste ' + eur(reste) + ' sur ' + eur(j.du) : 'Cotisation soldée') + '</div>' +
      (aCpt() ? '<div class="btns">' + (reste > 0 ? '<button class="btn principal" data-act="asopayer" data-id="' + esc(id) + '">Enregistrer un paiement</button>' : '') + (j.regle > 0 ? '<button class="btn contour" data-act="asorecu" data-id="' + esc(id) + '">Reçu PDF</button>' : '') + '</div>' : '') + '</div>' +
      '<div class="bloc"><h3>Paiements reçus</h3>' + (rep.map(r => aLigne(eur(r.montant), 'Avant le ' + aDeb1T())).join('') + ecr.map(asoLigneEcr).join('') || '<p class="petit">Aucun paiement pour cette saison.</p>') + '</div>';
  }

  /* ---------- Comptes ---------- */
  function asoLigneEcr(e) {
    const moins = e.type === 'Dépense', m = moins ? -e.montant : e.montant;
    const d = [aDateC(e.date), esc(e.mode), e.jsp ? esc(e.jsp) : '', e.banque === 'À déposer' ? 'à déposer' : '', e.type === 'Dépense' && !e.justif && !e.corrige && !e.corrigeePar ? '<span class="aso-manque">justificatif manquant</span>' : '', e.corrigeePar ? 'corrigée par ' + e.corrigeePar : '', e.pointe ? '✓ pointée' : ''].filter(Boolean).join(' · ');
    return aLigne(esc(e.lib || e.cat), d, '<span class="aso-m ' + (m < 0 ? 'aso-moins' : 'aso-plus') + (e.corrigeePar || e.corrige ? ' aso-barre' : '') + '">' + (m > 0 ? '+' : '') + eur(m) + '</span>', 'asoecr', ' data-id="' + e.id + '"');
  }
  function asoAn() { const l = AD().exercices.map(e => e.annee); return l.indexOf(asoAnnee) >= 0 ? asoAnnee : l[l.length - 1]; }
  const asoChoixAn = () => { const l = AD().exercices.map(e => e.annee); return l.length > 1 ? '<div class="champ" style="margin-bottom:10px"><label for="asoA">Exercice</label><select id="asoA" data-act-change="asoannee">' + l.slice().reverse().map(y => '<option value="' + y + '"' + (y === asoAn() ? ' selected' : '') + '>' + aExoNom(y) + '</option>').join('') + '</select></div>' : ''; };
  function asoVueComptes() {
    const D = AD(), an = asoAn(), P = D.pointage, tr = aCpt();
    if (!D.departSaisi) return '<div class="bloc"><h3>Solde de départ</h3><p>Les comptes commencent le ' + aDeb1T() + '. ' + (tr ? 'Prends le relevé bancaire au 31 août ' + (D.annee1 - 1) + '.' : 'Sophie doit d\'abord saisir le solde du relevé bancaire.') + '</p>' + (tr ? '<div class="btns"><button class="btn principal" data-act="asodepart">Saisir le solde de départ</button></div>' : '') + '</div>';
    const l = D.ecritures.filter(e => aExo(e.date) === an && (asoEcrF === 'tout' || e.type === asoEcrF)).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
    return '<div class="bloc"><div class="petit">Solde en banque, selon les comptes</div><div class="aso-gros">' + eur(D.soldes.banque) + '</div><div class="petit">' + (P ? 'Dernier relevé pointé : le ' + aDateC(P.date) + ', ' + (P.ecart ? '<b class="aso-manque">écart de ' + eur(P.ecart) + '</b>' : 'aucun écart') : 'Jamais comparé à un relevé bancaire') + '</div>' +
      '<div class="btns">' + (tr ? '<button class="btn contour" data-act="asopointer">Pointer un relevé</button>' : '') + '<button class="btn contour" data-act="asobilan" data-a="' + an + '">Bilan et budget</button></div>' +
      (tr && !D.ecritures.some(e => e.type !== 'Report') ? '<button class="btn lien" data-act="asodepart">Modifier le solde de départ</button>' : '') + '</div>' +
      (D.soldes.aDeposer ? '<div class="bloc"><h3>À déposer : ' + eur(D.soldes.aDeposer) + '</h3>' + aDeposer().map(e => '<div class="petit">' + eur(e.montant) + ' · ' + esc(e.mode) + (e.jsp ? ' · ' + esc(e.jsp) : ' · ' + esc(e.lib)) + '</div>').join('') + (tr ? '<div class="btns"><button class="btn principal" data-act="asodeposer">Enregistrer un dépôt</button></div>' : '') + '</div>' : '') +
      asoChoixAn() + aPuces('asoEcrF', [['tout', 'Tout'], ['Recette', 'Recettes'], ['Dépense', 'Dépenses']], asoEcrF) +
      '<div class="bloc"><h3>Écritures ' + aExoNom(an) + '</h3>' + (l.map(asoLigneEcr).join('') || '<p class="petit">Aucune écriture.</p>') + '</div>' +
      (tr ? '<button class="fab" data-act="asoecrire">＋ Écriture</button>' : '');
  }
  function asoVueBilan() {
    const D = AD(), an = asoAn(), E = D.exercices.find(e => e.annee === an), tr = aCpt();
    const bud = (y, t, c) => { const b = D.budgets.find(k => k.annee === y && k.type === t && k.cat === c); return b ? b.montant : 0; };
    const tab = (t, o, tot) => { const c = [...new Set(D.categories.filter(k => k.type === t && (k.active || o[k.nom] || bud(an, t, k.nom) || bud(an + 1, t, k.nom))).map(k => k.nom).concat(Object.keys(o)))], som = y => c.reduce((s, k) => s + cts(bud(y, t, k)), 0) / 100, cel = v => v ? eur(v) : '–';
      return '<div class="bloc"><table class="aso-t"><thead><tr><th scope="col">' + t + 's</th><th scope="col">Budget ' + aExoNom(an) + '</th><th scope="col">Réel ' + aExoNom(an) + '</th><th scope="col">Budget ' + aExoNom(an + 1) + '</th></tr></thead><tbody>' + c.map(k => '<tr><th scope="row">' + esc(k) + '</th><td>' + cel(bud(an, t, k)) + '</td><td>' + cel(o[k]) + '</td><td>' + cel(bud(an + 1, t, k)) + '</td></tr>').join('') + '</tbody><tfoot><tr><th scope="row">Total</th><td>' + cel(som(an)) + '</td><td>' + eur(tot) + '</td><td>' + cel(som(an + 1)) + '</td></tr></tfoot></table></div>'; };
    return '<button class="btn lien" data-act="asoretour">‹ Comptes</button>' + asoChoixAn() + (E.clos ? '<div class="alerte">🔒 Exercice clôturé le ' + aDateC(E.le) + ' par ' + esc(E.par) + '.</div>' : '') + tab('Recette', E.rec, E.totRec) + tab('Dépense', E.dep, E.totDep) +
      '<div class="bloc"><h3>Trésorerie</h3>' + aLigne('Au 1er septembre ' + (an - 1), '', '<b>' + eur(E.ouverture) + '</b>') + aLigne('Résultat', 'Recettes moins dépenses', '<b>' + eur(E.resultat) + '</b>') + aLigne(E.clos ? 'Au 31 août ' + an : 'À ce jour', '', '<b>' + eur(E.cloture) + '</b>') + '</div>' +
      '<div class="btns"><button class="btn principal" data-act="asorapport" data-a="' + an + '">Rapport financier PDF</button>' + (tr ? '<button class="btn contour" data-act="asotransmettre" data-a="' + an + '">Transmettre au bureau</button><button class="btn contour" data-act="asobudget" data-a="' + an + '">Budget ' + aExoNom(an) + '</button><button class="btn contour" data-act="asobudget" data-a="' + (an + 1) + '">Budget ' + aExoNom(an + 1) + '</button>' + (!E.clos && auj() > aExoFin(an) ? '<button class="btn danger" data-act="asocloturer" data-a="' + an + '">Clôturer ' + aExoNom(an) + '</button>' : '') : '') + '</div>' +
      (tr ? '<p class="petit">« Transmettre » met le rapport dans le Dossier : Virginie le voit sans accéder aux comptes.</p>' : '');
  }

  /* ---------- v1.26 : « Plus » (dossier, gestion, exercice, accès, mon compte) ---------- */
  const ASO_SOUS = ['docs', 'eche', 'cats', 'acces', 'moi'];
  const aLm = (act, extra, ico, t, sous, n) => '<button class="ligne-m" data-act="' + act + '"' + (extra || '') + '><span class="ligne-ic">' + ICO[ico] + '</span><span class="ligne-t"><b>' + t + '</b>' + (sous ? '<small>' + sous + '</small>' : '') + '</span>' + (n ? '<span class="compte">' + n + '</span>' : '') + '<span class="chev" aria-hidden="true">›</span></button>';
  const aGroupe = (t, l) => { l = l.filter(Boolean); return l.length ? '<h3 class="groupe-t">' + t + '</h3><div class="liste-m">' + l.join('') + '</div>' : ''; };
  function asoVuePlus() {
    const D = AD(), a = auj(), seul = S.mode === 'asso', bientot = D.echeances.filter(e => e.date <= plusJours(a, 30)).length, sous = v => ' data-v="' + v + '"';
    let ges = [];
    if (D.manifs) {
      const pro = D.manifs.filter(m => m.date >= a).sort((x, y) => x.date.localeCompare(y.date))[0], dec = D.decs.filter(d => !d.faite), fr = D.frais.filter(f => f.etat === 'À valider' || f.etat === 'Validée'), sv = (D.subv || []).filter(k => ['À faire', 'Envoyée', 'Acceptée'].indexOf(k.etat) >= 0), av = gAValider().length;
      ges = [aLm('asogvoir', sous('frais'), 'carte', 'Notes de frais', fr.length ? gN(fr.length, 'note') + ' en cours' : 'Aucune en cours', av),
        aLm('asogvoir', sous('manifs'), 'trophee', 'Manifestations', pro ? esc(pro.nom) + ', ' + aDateC(pro.date) : 'Aucune prévue'),
        D.subv ? aLm('asogvoir', sous('subvs'), 'euro', 'Subventions', sv.length ? gN(sv.length, 'demande') + ' en cours' : 'Aucune en cours') : '',
        aLm('asogvoir', sous('decs'), 'cible', 'Décisions du bureau', dec.length ? gN(dec.length, 'décision') + ' en cours' : 'Aucune en cours'),
        D.subv ? aLm('asogvoir', sous('controle'), 'stats', 'Contrôle des comptes', D.reviseurs.length ? 'Réviseurs : ' + esc(D.reviseurs.join(', ')) : 'Rapprochement bancaire et réviseurs') : '',
        aPres() ? aLm('asogpass', '', 'envoi', 'Dossier de passation', 'Tout remettre au prochain bureau') : ''];
    }
    const an = D.exercices.length ? D.exercices[D.exercices.length - 1].annee : 0;
    return aGroupe('Dossier', [aLm('asoplus', sous('docs'), 'doc', 'Documents', 'Statuts, procès-verbaux, assurance · ' + D.documents.length), aLm('asoplus', sous('eche'), 'horloge', 'Échéances', bientot ? bientot + ' dans les 30 jours' : D.echeances.length ? 'Aucune dans les 30 jours' : 'Aucune', bientot)]) +
      aGroupe('Gestion', ges) +
      aGroupe('Réunions', [reuVisible() ? aLm('rxouvrir', '', 'reunion', 'Réunions d\'encadrement', 'Points, décisions, comptes rendus') : '', agVisible() ? aLm('agmouvrir', '', 'asso', 'Ma réponse à l\'assemblée générale', 'Présence, procuration, documents') : '']) +
      (!aSecr() && an ? aGroupe('Exercice', [aLm('asobilan', ' data-a="' + an + '"', 'stats', 'Bilan et budget', 'Exercice ' + aExoNom(an)), aCpt() ? aLm('asoplus', sous('cats'), 'grille', 'Catégories', 'Recettes et dépenses') : '']) : '') +
      (aPres() ? aGroupe('Accès', [aLm('asoplus', sous('acces'), 'cle', 'Accès du bureau', D.acces.map(x => esc(x.fonction)).join(', '))]) : '') +
      (seul ? aGroupe('Mon compte', [aLm('asoplus', sous('moi'), 'apparence', 'Apparence, texte et déconnexion', esc(D.moi.nom))]) : '') +
      '<p class="petit" style="text-align:center">Version ' + APP_V + ' · API association ' + esc(D.version || '') + '</p>';
  }
  function asoSousPlus(m) {
    const D = AD(), ed = !aTres(), a = auj(), ret = '<button class="btn lien" data-act="asoretour">‹ Plus</button>';
    if (m === 'moi') return ret + asoVueMoi();
    if (m === 'eche') return ret + '<div class="bloc"><h3>Échéances</h3>' + (D.echeances.map(e => aLigne(esc(e.titre), aDateC(e.date) + (e.annuel ? ' · tous les ans' : '') + (e.detail ? '<br>' + esc(e.detail) : ''), e.date < a ? aBadge('alerte-b', 'En retard') : e.date <= plusJours(a, 30) ? aBadge('revoir', 'Bientôt') : '', ed ? 'asoeche' : '', ' data-id="' + e.id + '"')).join('') || '<p class="petit">Aucune échéance.</p>') + (ed ? '<div class="btns"><button class="btn contour" data-act="asoeche">Ajouter une échéance</button></div>' : '') + '</div>';
    if (m === 'docs') return ret + '<div class="bloc"><h3>Documents</h3>' + (D.documents.slice().sort((x, y) => x.type.localeCompare(y.type, 'fr') || y.le.localeCompare(x.le)).map(d => aLigne(esc(d.titre), esc(d.type) + ' · ' + aDateC(d.le) + (d.financier ? ' · 🔒 financier, non visible par la secrétaire' : ''), '<span class="aso-f" aria-hidden="true">›</span>', 'asodoc', ' data-id="' + d.id + '"')).join('') || '<p class="petit">Aucun document. Commence par les statuts et l\'inscription au tribunal.</p>') + (ed ? '<div class="btns"><button class="btn contour" data-act="asodocaj">Ajouter un document</button></div>' : '') + '</div>';
    if (m === 'cats' && aCpt()) return ret + '<div class="bloc"><h3>Catégories</h3><p class="petit">Touche une catégorie pour la renommer ou la masquer.</p>' + ['Recette', 'Dépense'].map(t => '<h4 class="ev-h">' + t + 's</h4>' + D.categories.filter(c => c.type === t).map(c => aLigne(esc(c.nom), '', c.active ? '' : aBadge('brouillon', 'masquée'), c.nom === 'Cotisations' ? '' : 'asocat', ' data-t="' + t + '" data-v="' + esc(c.nom) + '"')).join('') + '<button class="btn lien" data-act="asocat" data-t="' + t + '">Ajouter une catégorie</button>').join('') + '</div>';
    if (m === 'acces' && aPres()) return ret + '<div class="bloc"><h3>Accès du bureau</h3>' + D.acces.map(x => aLigne(esc(x.nom), esc(x.fonction) + (x.viaPlanning ? (x.relie ? ' · même code que pour l\'appli JSP' : ' · ⚠️ compte introuvable dans l\'appli') : x.code ? '<br>Code <span class="code-mini">' + esc(x.code) + '</span>' : '<br>Pas encore de code'), '', x.viaPlanning ? '' : 'asoacces', ' data-v="' + esc(x.nom) + '"')).join('') + '</div>';
    S.asoOuvre = null; return asoVuePlus();
  }
  const asoVueMoi = () => blocApparence() + blocTaille() + '<div class="bloc"><h3>' + esc(AD().moi.nom) + '</h3><p class="petit">' + esc(AD().moi.fonction) + ' de l\'association. Ton code t\'est donné par Alexis.</p><div class="btns"><button class="btn contour" data-act="deconnexion">Se déconnecter</button></div></div><p class="petit" style="text-align:center">Version ' + APP_V + ' · API association ' + esc(AD().version || '') + '</p>';

  /* ---------- Fichiers ---------- */
  const A_ACC = 'application/pdf,image/jpeg,image/png';
  async function asoLireFichier(f) {
    if (!f) return null;
    if (/^image\//.test(f.type)) { const im = await new Promise((ok, ko) => { const u = URL.createObjectURL(f), i = new Image(); i.onload = () => { const k = Math.min(1, 1800 / Math.max(i.width, i.height)), c = document.createElement('canvas'); c.width = Math.round(i.width * k); c.height = Math.round(i.height * k); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); URL.revokeObjectURL(u); ok(c.toDataURL('image/jpeg', .8)); }; i.onerror = () => ko(new Error('Image illisible : essaie en JPG ou en PDF.')); i.src = u; }); return { mime: 'image/jpeg', b64: im.split(',')[1] }; }
    if (f.type !== 'application/pdf') throw new Error('Choisis un PDF ou une photo.');
    if (f.size > 8 * 1024 * 1024) throw new Error('Fichier trop lourd (8 Mo au maximum).');
    return new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok({ mime: 'application/pdf', b64: r.result.split(',')[1] }); r.onerror = () => ko(new Error('Fichier illisible.')); r.readAsDataURL(f); });
  }
  let asoFic = null;
  function asoMontrer(r) {
    const o = Uint8Array.from(atob(r.b64), c => c.charCodeAt(0)), blob = new Blob([o], { type: r.mime }), nom = nomFichierSur(r.nom.replace(/\.(pdf|jpg|png|zip)$/i, '')) + (r.mime === 'application/pdf' ? '.pdf' : r.mime === 'image/png' ? '.png' : r.mime === 'application/zip' ? '.zip' : '.jpg');
    if (asoFic) URL.revokeObjectURL(asoFic.url); asoFic = { blob: blob, nom: nom, url: URL.createObjectURL(blob) };
    ouvrirPanneau('<h2>' + esc(r.nom.replace(/\.(pdf|zip)$/, '')) + '</h2>' + (/^image/.test(r.mime) ? '<img src="' + asoFic.url + '" alt="' + esc(r.nom) + '" style="width:100%;border-radius:10px;margin-top:10px">' : '<p class="petit">' + (r.mime === 'application/zip' ? 'Dossier prêt. Enregistre-le, puis ouvre-le sur un PC.' : 'Document PDF prêt.') + '</p>') + '<div class="btns"><a class="btn principal" style="text-align:center;text-decoration:none"' + (r.mime === 'application/zip' ? ' download="' + esc(nom) + '"' : '') + ' href="' + asoFic.url + '" target="_blank" rel="noopener">Ouvrir</a><button class="btn contour" data-act="asopartager">Envoyer ou enregistrer</button></div>');
  }
  async function asoLire(action, x) {
    if (asoOccupe) return; asoOccupe = true; toast('Préparation du document…');
    try { const r = await appel(action, x, 'asso', 90000); if (r.ok) asoMontrer(r); else toast(r.erreur, true); } catch (e) { toast(e.message, true); } finally { asoOccupe = false; }
  }
  /** Envoi direct (avec fichier) : demande du réseau. La clé évite tout doublon si la réponse se perd. */
  async function asoEnvoyer(action, x, cle) {
    const r = await appel(action, Object.assign({ cle: cle }, x), 'asso', 120000);
    if (r.ok) { aPoser(r.data); sauver(); }
    return r;
  }
  function asoErreur(m) { const e = document.getElementById('asoErr'); if (e) { e.textContent = m; e.style.display = 'block'; e.scrollIntoView({ block: 'nearest' }); } else toast(m, true); }
  const asoV = n => { const f = document.getElementById('fAso'), e = f && f.elements[n]; return !e ? '' : e.type === 'checkbox' ? e.checked : String(e.value).trim(); };
  function asoNb(t, zero) { const s = String(t).replace(/[\s€]/g, '').replace(',', '.'); if (zero && s === '') return 0; return /^\d+(\.\d{1,2})?$/.test(s) && (zero || Number(s) > 0) ? Number(s) : null; }
  const asoPan = (titre, champs, intro) => ouvrirPanneau('<h2>' + titre + '</h2>' + (intro ? '<p class="petit">' + intro + '</p>' : '') + '<form id="fAso" class="champs" onsubmit="return false" style="margin-top:12px">' + champs + '</form>');

  function asoPanEcriture() {
    const D = AD(), F = asoForm, dep = F.type === 'Dépense';
    asoPan('Nouvelle écriture', '<div class="champ large">' + aPuces('asoType', [['Dépense', 'Dépense'], ['Recette', 'Recette']], F.type) + '</div>' +
      aChamp('Montant', aMont('montant', F.montant), false) + aChamp('Date', '<input type="date" name="date" value="' + F.date + '" min="' + aDeb1() + '">', false) +
      aChamp('Catégorie', '<select name="cat">' + options(D.categories.filter(c => c.type === F.type && c.active && c.nom !== 'Cotisations').map(c => c.nom), F.cat, '— Choisir —') + '</select>') +
      aChamp('Libellé', '<input name="lib" maxlength="200" value="' + esc(F.lib) + '" placeholder="Fournisseur, objet">') +
      aChamp('Mode de paiement', '<select name="mode">' + options(dep ? D.modesDep : D.modesRec, F.mode, '— Choisir —') + '</select>') +
      (D.manifs && D.manifs.length ? aChamp('Manifestation (facultatif)', gSelManif(F.manif || '')) : '') + aChamp('Justificatif, photo ou PDF', '<input type="file" name="fic" accept="' + A_ACC + '">') +
      '<p class="petit champ large" style="margin:0">' + (dep ? 'Tu peux aussi l\'ajouter plus tard.' : 'Pour une cotisation, passe par Membres ▸ le JSP.') + '</p>' + aErr + aBoutons('asoecrok', 'Enregistrer'));
  }
  const asoGarderForm = () => { if (asoForm) ['montant', 'date', 'lib', 'manif'].forEach(k => { asoForm[k] = asoV(k); }); };

  /* ---------- Actions ---------- */
  async function agirAsso(act, el) {
    const D = AD(); if (!D) return;
    if (/^asog/.test(act)) return agirGest(act, el);
    const id = el.getAttribute('data-id'), v = el.getAttribute('data-v'), an = Number(el.getAttribute('data-a')), haut = () => { sauver(); rendre(); window.scrollTo(0, 0); };
    const op = (a, x, lib) => { fermerPanneau(); ajouterOp(a, x, lib, 'asso'); };
    switch (act) {
      case 'asovue': fermerPanneau(); S.asoVue = v; S.asoOuvre = null; haut(); break;
      case 'asoplus': fermerPanneau(); S.asoVue = 'plus'; S.asoOuvre = { m: v }; haut(); break;
      case 'asoretour': S.asoOuvre = null; haut(); break;
      case 'asojsp': S.asoOuvre = { m: 'jsp', id: id }; haut(); break;
      case 'asobilan': asoAnnee = an; S.asoVue = 'comptes'; S.asoOuvre = { m: 'bilan' }; haut(); break;
      case 'asofiltre': { const k = el.getAttribute('data-k'); if (k === 'asoType') { asoGarderForm(); asoForm.type = v; asoForm.cat = asoForm.mode = ''; asoPanEcriture(); break; } if (k === 'asoFiltre') asoFiltre = v; else asoEcrF = v; rendre(); break; }
      case 'asodepart': asoPan('Solde de départ', aChamp('Solde du relevé bancaire au 31/08/' + (D.annee1 - 1), aMont('releve')) + aChamp('Chèques émis, pas encore débités', aMont('non')) + aChamp('Chèques et espèces reçus, pas encore déposés', aMont('dep')) + aErr + aBoutons('asodepartok', 'Enregistrer'), 'Laisse vide ce qui ne te concerne pas. Modifiable tant qu\'aucune écriture n\'est saisie.'); break;
      case 'asodepartok': { const r = asoV('releve') === '' ? null : asoNb(asoV('releve'), true), n = asoNb(asoV('non'), true), d = asoNb(asoV('dep'), true); if (r == null) return asoErreur('Écris le solde du relevé.'); if (n == null || d == null) return asoErreur('Montant invalide.'); op('asso.depart', { x: { releve: r, nonDebite: n, aDeposer: d } }, 'Solde de départ : ' + eur(r)); break; }
      case 'asopayer': { const s = aSaisonVue(), j = aCotis(s).l.find(x => x.id === id), reste = (cts(j.du) - cts(j.regle)) / 100;
        if (!D.departSaisi) { toast('Saisis d\'abord le solde de départ (Comptes).', true); break; }
        asoPan('Paiement de ' + esc(j.nom), aChamp('Montant', aMont('montant', reste), false) + aChamp('Date', '<input type="date" name="date" value="' + aDateDef() + '" min="' + aDeb1() + '">', false) + aChamp('Mode de paiement', '<select name="mode">' + options(D.modesRec, '', '— Choisir —') + '</select>') + '<p class="petit champ large" style="margin:0">Reste ' + eur(reste) + '. Baisse le montant pour un paiement en plusieurs fois. Un virement s\'enregistre une fois visible sur le relevé.</p>' + aErr + aBoutons('asopayerok', 'Enregistrer', ' data-id="' + esc(id) + '"')); break; }
      case 'asopayerok': { const s = aSaisonVue(), j = aCotis(s).l.find(x => x.id === id), m = asoNb(asoV('montant')), mode = asoV('mode'), date = asoV('date');
        if (m == null) return asoErreur('Montant invalide.'); if (cts(m) > cts(j.du) - cts(j.regle)) return asoErreur('Il ne reste que ' + eur((cts(j.du) - cts(j.regle)) / 100) + ' à régler.'); if (!date) return asoErreur('Choisis la date.'); if (!mode) return asoErreur('Choisis le mode de paiement.');
        if (aAttente().some(o => o.donnees.x && o.donnees.x.jspId === id)) return asoErreur('Un paiement de cette personne attend déjà d\'être envoyé.');
        op('asso.ecriture', { x: { type: 'Recette', jspId: id, saison: s, montant: m, mode: mode, date: date } }, 'Cotisation ' + j.nom + ' : ' + eur(m)); break; }
      case 'asoecrire': asoForm = { type: 'Dépense', montant: '', date: aDateDef(), cat: '', lib: '', mode: '', cle: uuid() }; asoPanEcriture(); break;
      case 'asoecrok': {
        const m = asoNb(asoV('montant')), x = { type: asoForm.type, montant: m, date: asoV('date'), cat: asoV('cat'), lib: asoV('lib'), mode: asoV('mode'), manif: asoV('manif') };
        if (m == null) return asoErreur('Montant invalide.'); if (!x.date) return asoErreur('Choisis la date.'); if (!x.cat) return asoErreur('Choisis une catégorie.'); if (!x.lib) return asoErreur('Écris un libellé.'); if (!x.mode) return asoErreur('Choisis le mode de paiement.');
        const f = document.getElementById('fAso').elements.fic.files[0], lib = x.type + ' ' + x.lib + ' : ' + eur(m), cle = asoForm.cle;
        if (!f) { op('asso.ecriture', { x: x }, lib); break; }
        if (asoOccupe) break; asoOccupe = true; el.disabled = true; el.textContent = 'Envoi…';
        try { const fic = await asoLireFichier(f); let r;
          try { r = await asoEnvoyer('asso.ecriture', { x: x, fichier: fic }, cle); }
          catch (e) { fermerPanneau(); S.outbox.push({ cle: cle, action: 'asso.ecriture', donnees: { x: x }, libelle: lib, module: 'asso', meta: null, cree: new Date().toISOString() }); sauver(); rendre(); toast('Pas de réseau : l\'écriture partira toute seule. Vérifie ensuite son justificatif.', true); break; }
          if (!r.ok) { asoErreur(r.erreur); break; } fermerPanneau(); rendre(); toast(r.message);
        } catch (e) { asoErreur(e.message); } finally { asoOccupe = false; el.disabled = false; el.textContent = 'Enregistrer'; } break; }
      case 'asoecr': { const e = D.ecritures.find(x => x.id === id); if (!e) break; const corr = e.corrige || e.corrigeePar || e.type === 'Report';
        ouvrirPanneau('<h2>' + esc(e.lib || e.cat) + '</h2><div class="detail"><dl><dt>Montant</dt><dd>' + eur(e.type === 'Dépense' ? -e.montant : e.montant) + '</dd><dt>Date</dt><dd>' + aDateC(e.date) + '</dd><dt>Catégorie</dt><dd>' + esc(e.cat) + '</dd><dt>Mode</dt><dd>' + esc(e.mode) + '</dd><dt>Banque</dt><dd>' + esc(e.banque) + (e.dateBanque ? ', le ' + aDateC(e.dateBanque) : '') + '</dd><dt>Saisie</dt><dd>' + esc(e.id) + ', par ' + esc(e.par) + '</dd>' + (e.corrigeePar ? '<dt>Corrigée par</dt><dd>' + e.corrigeePar + '</dd>' : '') + '</dl></div><div class="btns">' +
          (e.justif ? '<button class="btn contour" data-act="asojustvoir" data-id="' + id + '">Voir le justificatif</button>' : aCpt() && !corr ? '<label class="btn contour aso-fic">Ajouter un justificatif<input type="file" accept="' + A_ACC + '" data-act-change="asojust" data-id="' + id + '"></label>' : '') + (aCpt() && !corr && !e.jspId ? '<button class="btn contour" data-act="asogrelier" data-id="' + id + '">' + (e.manif ? 'Changer la manifestation' : 'Relier à une manifestation') + '</button>' : '') + (aCpt() && !corr ? '<button class="btn danger" data-act="asocorriger" data-id="' + id + '">Corriger une erreur</button>' : '') + '</div>'); break; }
      case 'asojustvoir': asoLire('asso.fichier', { ecriture: id }); break;
      case 'asocorriger': asoPan('Corriger ' + id, aChamp('Raison', '<input name="motif" maxlength="150" placeholder="ex. montant saisi en double">') + aErr + aBoutons('asocorrigerok', 'Annuler cette écriture', ' data-id="' + id + '"'), 'Une écriture n\'est jamais effacée. L\'appli ajoute l\'écriture inverse, puis tu ressaisis la bonne si besoin.'); break;
      case 'asocorrigerok': { const m = asoV('motif'); if (!m) return asoErreur('Écris la raison.'); op('asso.corriger', { id: id, motif: m }, 'Correction de ' + id); break; }
      case 'asodeposer': asoPan('Dépôt à la banque', '<div class="champ large"><div class="lignes-p">' + aDeposer().map(e => '<label><input type="checkbox" name="dep" value="' + e.id + '" checked><span>' + eur(e.montant) + ' · ' + esc(e.mode) + ' · ' + esc(e.jsp || e.lib) + '</span></label>').join('') + '</div></div>' + aChamp('Date du dépôt', '<input type="date" name="date" value="' + aDateDef() + '">') + aErr + aBoutons('asodeposerok', 'Enregistrer le dépôt'), 'Décoche ce que tu n\'as pas déposé.'); break;
      case 'asodeposerok': { const ids = [...document.querySelectorAll('#fAso input[name=dep]:checked')].map(x => x.value), d = asoV('date'); if (!ids.length) return asoErreur('Coche au moins une somme.'); if (!d) return asoErreur('Choisis la date.'); op('asso.deposer', { ids: ids, date: d }, 'Dépôt à la banque'); break; }
      case 'asopointer': if (!D.departSaisi) { toast('Saisis d\'abord le solde de départ (Comptes).', true); break; } gPanRappro(); break;
      case 'asopointerok': { const f = document.getElementById('fAso'); if (!asoV('date')) return asoErreur('Choisis la date.'); if (f.dataset.ec === 'x') return asoErreur('Écris le solde du relevé.'); if (f.dataset.ec !== '0') return asoErreur('Il reste un écart. Cherche une ligne oubliée, une écriture pas saisie ou un montant faux.'); op('asso.rappro', { date: asoV('date'), solde: asoV('solde'), ids: [...f.querySelectorAll('input[name=pt]:checked')].map(c => c.value) }, 'Pointage du relevé'); break; }
      case 'asoreprise': { const s = el.getAttribute('data-s'), C = aCotis(s);
        asoPan('Déjà réglé avant le ' + aDeb1T(), '<div class="champ large">' + C.l.filter(j => !j.enc).map(j => { const r = D.reprises.find(x => x.jspId === j.id && x.saison === s); return '<label class="aso-rep"><span>' + esc(j.nom) + '<span class="petit"> ' + esc(j.niveau) + '</span></span><input name="rep" data-id="' + esc(j.id) + '" inputmode="decimal" placeholder="0" value="' + (r && r.montant ? String(r.montant).replace('.', ',') : '') + '"></label>'; }).join('') + '<button class="btn lien" type="button" data-act="asoreptout" data-m="' + C.du + '">Tout mettre à ' + eur(C.du) + '</button></div>' + aErr + aBoutons('asorepriseok', 'Enregistrer', ' data-s="' + s + '"'), 'Cet argent est déjà dans le solde de départ : il compte pour le JSP, pas dans les recettes de l\'exercice.'); break; }
      case 'asorepriseok': { const l = [...document.querySelectorAll('#fAso input[name=rep]')].map(i => ({ jspId: i.dataset.id, montant: asoNb(i.value, true) })); if (l.some(x => x.montant == null)) return asoErreur('Un des montants est invalide.'); op('asso.reprise', { saison: el.getAttribute('data-s'), lignes: l }, 'Cotisations réglées avant le ' + aDeb1T()); break; }
      case 'asoreptout': document.querySelectorAll('#fAso input[name=rep]').forEach(i => { i.value = el.getAttribute('data-m').replace('.', ','); }); break;
      case 'asomontant': { const s = el.getAttribute('data-s'); asoPan('Cotisation ' + s, aChamp('Montant par JSP', aMont('montant', D.saisons[s])) + aChamp('Montant par encadrant', aMont('menc', (D.saisonsEnc || {})[s])) + aErr + aBoutons('asomontantok', 'Enregistrer', ' data-s="' + s + '"'), 'Les montants sont fixés par le bureau (statuts, article 8). Note la décision dans un procès-verbal.'); break; }
      case 'asomontantok': { const m = asoNb(asoV('montant')); const me = asoNb(asoV('menc'), true); if (m == null || me == null) return asoErreur('Montant invalide.'); op('asso.saison', { saison: el.getAttribute('data-s'), montant: m, montantEnc: me }, 'Montant de la cotisation'); break; }
      case 'asorelance': { const s = aSaisonVue(), l = aCotis(s).suivre.filter(j => !j.enc);
        ouvrirPanneau('<h2>Message de relance</h2><p class="petit">À envoyer famille par famille. Le message ne cite aucun autre JSP.</p>' + l.map(j => aLigne(esc(j.nom), 'Reste ' + eur((cts(j.du) - cts(j.regle)) / 100), '<span class="aso-f">Envoyer ›</span>', 'asorelancer', ' data-id="' + esc(j.id) + '"')).join('')); break; }
      case 'asorelancer': { const s = aSaisonVue(), j = aCotis(s).l.find(x => x.id === id), r = (cts(j.du) - cts(j.regle)) / 100;
        const t = 'Bonjour,\n\nSauf erreur de notre part, il reste ' + eur(r) + ' à régler pour la cotisation ' + s + ' de ' + j.nom + ' à l\'association des jeunes sapeurs-pompiers du Kochersberg.\n\nLe règlement est possible par chèque, espèces ou virement, en plusieurs fois si besoin. Si le paiement est déjà parti, ne tenez pas compte de ce message.\n\nMerci,\n' + D.moi.nom + (aTres() ? ', trésorière' : ', président');
        if (navigator.share) { try { await navigator.share({ text: t }); } catch (e) { } } else copier(t); break; }
      case 'asorecu': asoLire('asso.recu', { jspId: id, saison: aSaisonVue() }); break;
      case 'asorapport': asoLire('asso.rapport', { annee: an }); break;
      case 'asotransmettre': if (confirm('Mettre le rapport financier ' + aExoNom(an) + ' dans le Dossier, visible par tout le bureau ?')) op('asso.transmettre', { annee: an }, 'Rapport financier ' + aExoNom(an) + ' transmis'); break;
      case 'asobudget': { const c = D.categories.filter(k => k.active), b = k => { const x = D.budgets.find(z => z.annee === an && z.type === k.type && z.cat === k.nom); return x && x.montant ? String(x.montant).replace('.', ',') : ''; };
        asoPan('Budget ' + aExoNom(an), '<div class="champ large">' + ['Recette', 'Dépense'].map(t => '<h4 class="ev-h">' + t + 's</h4>' + c.filter(k => k.type === t).map(k => '<label class="aso-rep"><span>' + esc(k.nom) + '</span><input name="bud" data-t="' + t + '" data-c="' + esc(k.nom) + '" inputmode="decimal" placeholder="0" value="' + b(k) + '"></label>').join('')).join('') + '</div>' + aErr + aBoutons('asobudgetok', 'Enregistrer', ' data-a="' + an + '"')); break; }
      case 'asobudgetok': { const l = [...document.querySelectorAll('#fAso input[name=bud]')].map(i => ({ type: i.dataset.t, cat: i.dataset.c, montant: asoNb(i.value, true) })); if (l.some(x => x.montant == null)) return asoErreur('Un des montants est invalide.'); op('asso.budget', { annee: an, lignes: l }, 'Budget ' + aExoNom(an)); break; }
      case 'asocloturer': if (confirm('Clôturer l\'exercice ' + aExoNom(an) + ' ?\nPlus aucune écriture ne pourra être datée d\'avant le 1er septembre ' + an + '. Cette action ne s\'annule pas depuis l\'appli.')) op('asso.cloturer', { annee: an }, 'Clôture de ' + aExoNom(an)); break;
      case 'asocat': { const t = el.getAttribute('data-t'), c = v ? D.categories.find(k => k.type === t && k.nom === v) : null;
        asoPan(c ? 'Modifier la catégorie' : 'Nouvelle catégorie', aChamp('Nom', '<input name="nom" maxlength="40" value="' + esc(v || '') + '">') + (c ? '<div class="champ large cases"><label><input type="checkbox" name="active"' + (c.active ? ' checked' : '') + '> Proposée dans les nouvelles écritures</label></div>' : '') + aErr + aBoutons('asocatok', 'Enregistrer', ' data-t="' + t + '" data-v="' + esc(v || '') + '"')); break; }
      case 'asocatok': { const n = asoV('nom'); if (!n) return asoErreur('Écris le nom.'); const x = { type: el.getAttribute('data-t'), nom: n }; if (v) { x.avant = v; x.active = asoV('active'); } op('asso.categorie', x, 'Catégorie ' + n); break; }
      case 'asoeche': { const e = id ? D.echeances.find(x => x.id === id) : null;
        asoPan(e ? 'Échéance' : 'Nouvelle échéance', aChamp('Quoi', '<input name="titre" maxlength="100" value="' + esc(e ? e.titre : '') + '">') + aChamp('Date', '<input type="date" name="date" value="' + (e ? e.date : '') + '">') + aChamp('Détail', '<input name="detail" maxlength="300" value="' + esc(e ? e.detail : '') + '">') + '<div class="champ large cases"><label><input type="checkbox" name="annuel"' + (e && e.annuel ? ' checked' : '') + '> Revient tous les ans</label></div>' + aErr + aBoutons('asoecheok', 'Enregistrer', id ? ' data-id="' + id + '"' : '') +
          (e ? '<div class="champ large"><div class="btns"><button class="btn vert" type="button" data-act="asoechefaite" data-id="' + id + '">C\'est fait</button><button class="btn danger" type="button" data-act="asoechesuppr" data-id="' + id + '">Supprimer</button></div></div>' : '')); break; }
      case 'asoecheok': if (!asoV('titre')) return asoErreur('Écris l\'échéance.'); if (!asoV('date')) return asoErreur('Choisis la date.'); op('asso.echeance', { x: { id: id || '', titre: asoV('titre'), date: asoV('date'), detail: asoV('detail'), annuel: asoV('annuel') } }, 'Échéance ' + asoV('titre')); break;
      case 'asoechefaite': op('asso.echefaite', { id: id }, 'Échéance faite'); break;
      case 'asoechesuppr': if (confirm('Supprimer cette échéance ?')) op('asso.echesuppr', { id: id }, 'Échéance supprimée'); break;
      case 'asodocaj': asoForm = { cle: uuid() }; asoPan('Ajouter un document', aChamp('Type', '<select name="type">' + options(D.typesDoc.filter(t => !aSecr() || t !== 'Comptes d\'une année'), '', '— Choisir —') + '</select>') + aChamp('Titre', '<input name="titre" maxlength="100">') + aChamp('Fichier, photo ou PDF', '<input type="file" name="fic" accept="' + A_ACC + '">') + (aPres() ? '<div class="champ large cases"><label><input type="checkbox" name="financier"> Document financier, masqué à Virginie</label></div>' : '') + aErr + aBoutons('asodocok', 'Ajouter')); break;
      case 'asodocok': { const f = document.getElementById('fAso').elements.fic.files[0], x = { type: asoV('type'), titre: asoV('titre'), financier: !!asoV('financier') }; if (!x.type) return asoErreur('Choisis le type.'); if (!x.titre) return asoErreur('Écris un titre.'); if (!f) return asoErreur('Choisis un fichier.');
        if (asoOccupe) break; asoOccupe = true; el.disabled = true; el.textContent = 'Envoi…';
        try { const r = await asoEnvoyer('asso.document', { x: x, fichier: await asoLireFichier(f) }, asoForm.cle); if (r.ok) { fermerPanneau(); rendre(); toast(r.message); } else asoErreur(r.erreur); } catch (e) { asoErreur(e.message + ' L\'ajout d\'un document demande du réseau.'); } finally { asoOccupe = false; el.disabled = false; el.textContent = 'Ajouter'; } break; }
      case 'asodoc': { const d = D.documents.find(x => x.id === id); ouvrirPanneau('<h2>' + esc(d.titre) + '</h2><p class="petit">' + esc(d.type) + ' · ajouté le ' + aDateC(d.le) + ' par ' + esc(d.par) + '</p><div class="btns"><button class="btn principal" data-act="asodocvoir" data-id="' + id + '">Ouvrir</button>' + (aTres() ? '' : '<button class="btn danger" data-act="asodocret" data-id="' + id + '">Retirer</button>') + '</div>'); break; }
      case 'asodocvoir': asoLire('asso.fichier', { doc: id }); break;
      case 'asodocret': if (confirm('Retirer ce document de l\'appli ? Le fichier reste dans le Drive de l\'association.')) op('asso.docretirer', { id: id }, 'Document retiré'); break;
      case 'asoacces': { const a = D.acces.find(x => x.nom === v), url = location.origin + location.pathname.replace(/index\.html$/, '');
        ouvrirPanneau('<h2>' + esc(v) + '</h2><p class="petit">' + esc(a.fonction) + '. Ce code ouvre seulement l\'espace Asso.</p>' + (a.code ? '<div class="code-bloc"><div class="petit">Code personnel</div><div class="code">' + esc(a.code) + '</div></div>' : '') + '<div class="btns">' + (a.code ? '<button class="btn principal" data-act="asocodeenv" data-v="' + esc(v) + '">Envoyer le code</button>' : '') + '<button class="btn contour" data-act="asocode" data-v="' + esc(v) + '">' + (a.code ? 'Remplacer le code' : 'Créer le code') + '</button></div><p class="petit">Adresse : ' + esc(url) + '</p>'); break; }
      case 'asocode': if (!D.acces.find(x => x.nom === v).code || confirm('L\'ancien code ne marchera plus. Continuer ?')) op('asso.code', { nom: v }, 'Code de ' + v); break;
      case 'asocodeenv': { const a = D.acces.find(x => x.nom === v), t = 'Bonjour ' + v.split(' ').pop() + ', voici ton code personnel pour l\'espace Asso de l\'appli JSP : ' + a.code + '\nAdresse : ' + location.origin + location.pathname.replace(/index\.html$/, ''); if (navigator.share) { try { await navigator.share({ text: t }); } catch (e) { } } else copier(t); break; }
      case 'asopartager': { if (!asoFic) break; const f = new File([asoFic.blob], asoFic.nom, { type: asoFic.blob.type }); if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); } catch (e) { } } else { const a = document.createElement('a'); a.href = asoFic.url; a.download = asoFic.nom; document.body.appendChild(a); a.click(); a.remove(); } break; }
    }
  }
  async function agirChangeAsso(act, el) {
    if (/^asog/.test(act)) return agirChangeGest(act, el);
    if (act === 'asosaison') { S.asoSaison = el.value; rendre(); }
    if (act === 'asoannee') { asoAnnee = Number(el.value); rendre(); }
    if (act === 'asojust') {
      const f = el.files && el.files[0]; if (!f || asoOccupe) return; asoOccupe = true; toast('Envoi du justificatif…');
      try { const r = await asoEnvoyer('asso.justificatif', { id: el.getAttribute('data-id'), fichier: await asoLireFichier(f) }, uuid()); if (r.ok) { fermerPanneau(); rendre(); } toast(r.ok ? r.message : r.erreur, !r.ok); } catch (e) { toast(e.message, true); } finally { asoOccupe = false; }
    }
  }

  /* =====================================================================
   * v1.24 — GESTION : manifestations, subventions, décisions du bureau, notes de frais, rapprochement, réviseurs, passation
   *  Écrans ouverts depuis l'accueil Asso (S.asoOuvre.m). Les montants des comptes ne sont jamais envoyés à la secrétaire.
   * ===================================================================== */
  const gN = (n, un, pl) => n + ' ' + (n > 1 ? pl || un + 's' : un), gF = '<span class="aso-f" aria-hidden="true">›</span>', gTxt = t => esc(t).replace(/\n/g, '<br>');
  const gRet = (v, lib) => '<button class="btn lien" data-act="asogvoir" data-v="' + v + '">‹ ' + lib + '</button>', gAcc = '<button class="btn lien" data-act="asoretour">‹ Plus</button>';
  const gVal = s => String(s == null || s === 0 ? '' : s).replace('.', ',');
  const gGain = m => AD().ecritures ? AD().ecritures.filter(e => e.manif === m.id).reduce((s, e) => { const k = e.type === 'Dépense' ? 'dep' : 'rec'; s[k] += cts(e.montant); return s; }, { rec: 0, dep: 0 }) : null;
  const gRelancer = s => (s.etat === 'Envoyée' || s.etat === 'Acceptée') && s.relance && s.relance <= auj();
  const gAValider = () => (AD().frais || []).filter(f => f.etat === 'À valider' && f.did !== AD().moi.mid && !f.accords.some(a => a.id === AD().moi.mid));
  const G_VUES = ['manifs', 'manif', 'decs', 'frais', 'subvs', 'subv', 'controle'];
  function gestMenu() {
    const D = AD(), a = auj(); if (!D.manifs) return '';
    const pro = D.manifs.filter(m => m.date >= a).sort((x, y) => x.date.localeCompare(y.date))[0], dec = D.decs.filter(d => !d.faite), fr = D.frais.filter(f => f.etat === 'À valider' || f.etat === 'Validée'), sv = (D.subv || []).filter(s => ['À faire', 'Envoyée', 'Acceptée'].indexOf(s.etat) >= 0);
    const l = (v, t, d) => aLigne(t, d, gF, 'asogvoir', ' data-v="' + v + '"');
    return '<div class="bloc"><h3>Gérer</h3>' + l('manifs', 'Manifestations', pro ? esc(pro.nom) + ', ' + aDateC(pro.date) : 'Aucune prévue') + (D.subv ? l('subvs', 'Subventions', sv.length ? gN(sv.length, 'demande') + ' en cours' : 'Aucune en cours') : '') + l('decs', 'Décisions du bureau', dec.length ? gN(dec.length, 'décision') + ' en cours' : 'Aucune en cours') + l('frais', 'Notes de frais', fr.length ? gN(fr.length, 'note') + ' en cours' : 'Aucune en cours') + (D.subv ? l('controle', 'Contrôle des comptes', D.reviseurs.length ? 'Réviseurs : ' + esc(D.reviseurs.join(', ')) : 'Rapprochement bancaire et réviseurs') : '') +
      (aPres() ? aLigne('Dossier de passation', 'Tout remettre au prochain bureau', gF, 'asogpass') : '') + '</div>';
  }
  function gestAFaire(x) {
    const D = AD(), a = auj(); if (!D.manifs) return;
    const v = gAValider(); if (v.length) x(gN(v.length, 'note') + ' de frais à valider', v.slice(0, 2).map(f => esc(f.nom) + ', ' + eur(f.montant)).join(' · '), 'asogvoir', ' data-v="frais"');
    if (D.subv) {
      const p = D.frais.filter(f => f.etat === 'Validée'); if (p.length) x(gN(p.length, 'note') + ' de frais à rembourser', p.slice(0, 2).map(f => esc(f.nom) + ', ' + eur(f.montant)).join(' · '), 'asogvoir', ' data-v="frais"');
      D.subv.forEach(s => { if (s.etat === 'À faire' && s.avant && s.avant <= plusJours(a, 30)) x('Demander la subvention : ' + esc(s.org), (s.avant < a ? '⚠️ Date dépassée : ' : 'Avant le ') + aDateC(s.avant), 'asogvoir', ' data-v="subv" data-id="' + s.id + '"'); else if (gRelancer(s)) x('Relancer : ' + esc(s.org), s.etat === 'Acceptée' ? 'Subvention acceptée, argent pas encore arrivé' : 'Pas de réponse depuis le ' + aDateC(s.envoyee), 'asogvoir', ' data-v="subv" data-id="' + s.id + '"'); });
    }
    D.decs.filter(d => !d.faite && (d.pour < a || (d.mid === D.moi.mid && d.pour <= plusJours(a, 14)))).forEach(d => x(esc(d.quoi), esc(d.qui) + ' · ' + (d.pour < a ? '⚠️ en retard depuis le ' : 'pour le ') + aDateC(d.pour), 'asogvoir', ' data-v="decs"'));
    D.manifs.filter(m => m.date >= a && m.date <= plusJours(a, 21) && m.taches.some(t => !t.fait)).forEach(m => x(esc(m.nom) + ' : ' + gN(m.taches.filter(t => !t.fait).length, 'chose') + ' à prévoir', aDateC(m.date), 'asogvoir', ' data-v="manif" data-id="' + m.id + '"'));
  }
  function gestVue(o) {
    const D = AD(); if (!D.manifs) return null;
    if (o.m === 'manif') { const m = D.manifs.find(k => k.id === o.id); if (m) return gManif(m); o = { m: 'manifs' }; }
    if (o.m === 'subv') { const s = (D.subv || []).find(k => k.id === o.id); if (s) return gSubv(s); o = { m: 'subvs' }; }
    return o.m === 'manifs' ? gManifs() : o.m === 'decs' ? gDecs() : o.m === 'frais' ? gFrais() : D.subv && o.m === 'subvs' ? gSubvs() : D.subv && o.m === 'controle' ? gControle() : null;
  }

  /* ---------- Manifestations ---------- */
  function gManifs() {
    const D = AD(), a = auj(), li = m => { const g = gGain(m); return aLigne(esc(m.nom), aDateC(m.date) + (m.lieu ? ' · ' + esc(m.lieu) : '') + (m.date >= a && m.taches.some(t => !t.fait) ? ' · ' + gN(m.taches.filter(t => !t.fait).length, 'chose') + ' à prévoir' : ''), g && (g.rec || g.dep) ? '<span class="aso-m ' + (g.rec < g.dep ? 'aso-moins' : 'aso-plus') + '">' + (g.rec > g.dep ? '+' : '') + eur((g.rec - g.dep) / 100) + '</span>' : gF, 'asogvoir', ' data-v="manif" data-id="' + m.id + '"'); };
    const av = D.manifs.filter(m => m.date >= a).reverse(), ap = D.manifs.filter(m => m.date < a);
    return gAcc + '<div class="bloc"><h3>À venir</h3>' + (av.map(li).join('') || '<p class="petit">Aucune manifestation prévue.</p>') + '<div class="btns"><button class="btn principal" data-act="asogmnv">Ajouter une manifestation</button></div></div>' + (ap.length ? '<div class="bloc"><h3>Passées</h3>' + ap.map(li).join('') + '</div>' : '');
  }
  function gManif(m) {
    const D = AD(), g = gGain(m), d = ' data-id="' + m.id + '"', cpt = !!g, E = cpt ? D.ecritures.filter(e => e.manif === m.id) : [], nrm = s => s.toLowerCase().replace(/\d{4}/g, '').trim(), av = cpt ? D.manifs.filter(k => k.id !== m.id && k.date < m.date && nrm(k.nom) === nrm(m.nom)) : [];
    return gRet('manifs', 'Manifestations') + '<div class="bloc"><h3>' + esc(m.nom) + '</h3><div>' + reuLong(m.date) + '</div>' + (m.lieu ? '<div class="petit">' + esc(m.lieu) + '</div>' : '') + (m.notes ? '<p>' + gTxt(m.notes) + '</p>' : '') + '<div class="btns-l"><button class="btn lien" data-act="asogmnv"' + d + '>Modifier</button><button class="btn lien" data-act="asogmcop"' + d + '>Refaire cette manifestation</button>' + (aPres() ? '<button class="btn lien" data-act="asogmsup"' + d + '>Retirer</button>' : '') + '</div></div>' +
      (cpt ? '<div class="bloc"><h3>Résultat</h3><div class="aso-gros">' + eur((g.rec - g.dep) / 100) + '</div><span class="aso-2"><span class="aso-plus">Recettes ' + eur(g.rec / 100) + '</span><span class="aso-moins">Dépenses ' + eur(g.dep / 100) + '</span></span>' + av.map(k => { const z = gGain(k); return '<div class="petit">' + aDateC(k.date) + ' : ' + eur((z.rec - z.dep) / 100) + '</div>'; }).join('') + '<div class="btns"><button class="btn contour" data-act="asogmecr" data-t="Dépense"' + d + '>Ajouter une dépense</button><button class="btn contour" data-act="asogmecr" data-t="Recette"' + d + '>Ajouter une recette</button></div>' + E.map(asoLigneEcr).join('') + '<p class="petit">Pour relier une écriture déjà saisie, ouvre-la dans Comptes.</p></div>' : '') +
      '<div class="bloc"><h3>À prévoir</h3>' + (m.taches.map(t => '<div class="aso-l"><label class="g-coche"><input type="checkbox" data-act-change="asogcoche"' + d + ' data-k="' + esc(t.k) + '"' + (t.fait ? ' checked' : '') + '><span class="aso-c"><b' + (t.fait ? ' class="aso-barre"' : '') + '>' + esc(t.t) + '</b>' + (t.q ? '<span class="petit">' + esc(t.q) + '</span>' : '') + '</span></label><button class="btn lien" aria-label="Retirer ' + esc(t.t) + '" data-act="asogmlret" data-q="taches"' + d + ' data-k="' + esc(t.k) + '">✕</button></div>').join('') || '<p class="petit">Achats, réservations, autorisations, matériel…</p>') + '<div class="btns"><button class="btn contour" data-act="asogmlaj" data-q="taches"' + d + '>Ajouter</button></div></div>' +
      '<div class="bloc"><h3>Qui aide' + (m.aidants.length ? ' (' + m.aidants.length + ')' : '') + '</h3>' + (m.aidants.map(t => aLigne(esc(t.t), esc(t.q), '<button class="btn lien" aria-label="Retirer ' + esc(t.t) + '" data-act="asogmlret" data-q="aidants"' + d + ' data-k="' + esc(t.k) + '">✕</button>')).join('') || '<p class="petit">Personne pour le moment.</p>') + '<div class="btns"><button class="btn contour" data-act="asogmlaj" data-q="aidants"' + d + '>Ajouter une personne</button></div></div>' +
      '<div class="bloc"><h3>Bilan</h3>' + (m.bilan ? '<p>' + gTxt(m.bilan) + '</p>' : '<p class="petit">Après la manifestation : ce qui a marché, ce qu\'il faut changer. Il servira au rapport moral.</p>') + '<div class="btns"><button class="btn contour" data-act="asogmbil"' + d + '>' + (m.bilan ? 'Modifier le bilan' : 'Écrire le bilan') + '</button></div></div>';
  }

  /* ---------- Subventions ---------- */
  const G_SV = { 'À faire': 'brouillon', 'Envoyée': 'revoir', 'Acceptée': 'attente', 'Reçue': 'valide', 'Refusée': 'alerte-b' };
  function gSubvs() {
    const D = AD(), li = s => aLigne(esc(s.org), [esc(s.objet), s.accorde || s.demande ? eur(s.accorde || s.demande) : '', gRelancer(s) ? '<span class="aso-manque">à relancer</span>' : ''].filter(Boolean).join(' · '), aBadge(G_SV[s.etat], s.etat), 'asogvoir', ' data-v="subv" data-id="' + s.id + '"'), c = D.subv.filter(s => s.etat !== 'Reçue' && s.etat !== 'Refusée'), f = D.subv.filter(s => s.etat === 'Reçue' || s.etat === 'Refusée').reverse();
    return gAcc + '<div class="bloc"><h3>En cours</h3>' + (c.map(li).join('') || '<p class="petit">Aucune demande en cours. Commence par celle de l\'amicale.</p>') + '<div class="btns"><button class="btn principal" data-act="asogsnv">Ajouter une subvention</button></div></div>' + (f.length ? '<div class="bloc"><h3>Terminées</h3>' + f.map(li).join('') + '</div>' : '');
  }
  function gSubv(s) {
    const d = ' data-id="' + s.id + '"', b = (e, l, p) => '<button class="btn ' + (p ? 'principal' : 'contour') + '" data-act="asogset" data-e="' + e + '"' + d + '>' + l + '</button>', L = [['Demande envoyée', s.envoyee], ['Réponse', s.reponse], ['Prochain rappel', s.relance]].filter(z => z[1]);
    return gRet('subvs', 'Subventions') + '<div class="bloc"><div class="bloc-tete"><h3>' + esc(s.org) + '</h3>' + aBadge(G_SV[s.etat], s.etat) + '</div>' + (s.objet ? '<div>' + esc(s.objet) + '</div>' : '') + '<div class="petit">' + [s.demande ? 'Demandé : ' + eur(s.demande) : '', s.accorde ? 'Accordé : ' + eur(s.accorde) : '', s.avant && s.etat === 'À faire' ? 'À demander avant le ' + aDateC(s.avant) : '', s.ecr ? 'Écriture ' + esc(s.ecr) : ''].filter(Boolean).join(' · ') + '</div>' + (gRelancer(s) ? '<div class="alerte">Pense à relancer ' + esc(s.org) + '.</div>' : '') + (s.notes ? '<p>' + gTxt(s.notes) + '</p>' : '') + L.map(z => aLigne(z[0], '', aDateC(z[1]))).join('') +
      '<div class="btns">' + (s.etat === 'À faire' ? b('Envoyée', 'Demande envoyée', 1) : s.etat === 'Envoyée' ? b('Acceptée', 'Acceptée', 1) + b('Refusée', 'Refusée') : s.etat === 'Acceptée' ? b('Reçue', 'Argent reçu', 1) : '') + (s.etat === 'Envoyée' || s.etat === 'Acceptée' ? b('Relancée', 'J\'ai relancé') : '') + '</div><div class="btns-l"><button class="btn lien" data-act="asogsnv"' + d + '>Modifier</button>' + (s.etat === 'Envoyée' || s.etat === 'Refusée' || s.etat === 'Acceptée' ? '<button class="btn lien" data-act="asogset" data-e="À faire"' + d + '>Remettre à faire</button>' : '') + (s.etat !== 'Reçue' ? '<button class="btn lien" data-act="asogssup"' + d + '>Retirer</button>' : '') + '</div></div>';
  }

  /* ---------- Décisions du bureau ---------- */
  const gLigneDec = d => aLigne(esc(d.quoi), esc(d.qui) + ' · pour le ' + aDateC(d.pour), d.faite ? aBadge('valide', 'Fait') : d.pour < auj() ? aBadge('alerte-b', 'En retard') : aBadge('revoir', 'En cours'), 'asogdec', ' data-id="' + d.id + '"');
  const gDecsEnCours = () => (AD().decs || []).filter(d => !d.faite).sort((a, b) => a.pour.localeCompare(b.pour));
  function gDecs() {
    const f = AD().decs.filter(d => d.faite).sort((a, b) => b.faite.localeCompare(a.faite)).slice(0, 20);
    return gAcc + '<div class="bloc"><h3>En cours</h3>' + (gDecsEnCours().map(gLigneDec).join('') || '<p class="petit">Aucune décision en cours.</p>') + (aTres() ? '' : '<div class="btns"><button class="btn principal" data-act="asogdnv">Noter une décision</button></div>') + '<p class="petit">Elles reviennent toutes seules dans chaque réunion du bureau, tant qu\'elles ne sont pas faites.</p></div>' + (f.length ? '<div class="bloc"><h3>Faites</h3>' + f.map(gLigneDec).join('') + '</div>' : '');
  }

  /* ---------- Notes de frais ---------- */
  const G_FR = { 'À valider': 'revoir', 'Validée': 'attente', 'Remboursée': 'valide', 'Refusée': 'alerte-b' };
  const gLigneFr = f => aLigne(esc(f.objet), (AD() ? esc(f.nom) + ' · ' : '') + aDateC(f.date) + ' · ' + eur(f.montant) + (f.etat === 'À valider' && AD() ? ' · ' + gN(f.accords.length, 'accord') + ' sur ' + AD().accords : '') + (f.motif ? '<br>' + esc(f.motif) : ''), aBadge(G_FR[f.etat], f.etat), 'rxfrvoir', ' data-id="' + f.id + '"');
  const gBtnFr = '<div class="btns"><button class="btn principal" data-act="rxfrnv">Demander un remboursement</button></div>';
  function gFrais() {
    const F = AD().frais.slice().reverse(), c = F.filter(f => f.etat === 'À valider' || f.etat === 'Validée'), t = F.filter(f => c.indexOf(f) < 0).slice(0, 30);
    return gAcc + '<div class="bloc"><h3>En cours</h3>' + (c.map(gLigneFr).join('') || '<p class="petit">Aucune note en attente.</p>') + gBtnFr + '<p class="petit">Il faut l\'accord de ' + AD().accords + ' membres du bureau. Personne ne valide sa propre note (statuts, article 16).</p></div>' + (t.length ? '<div class="bloc"><h3>Terminées</h3>' + t.map(gLigneFr).join('') + '</div>' : '');
  }
  const gTrouverFr = id => ((AD() && AD().frais) || (RD() && RD().frais) || []).find(f => f.id === id);
  function gFraisCarte() { // accueil de Section, pour chaque encadrant
    if (!reuVisible() || !RD().frais) return ''; const n = RD().frais.filter(f => f.etat === 'À valider' || f.etat === 'Validée').length;
    return '<button class="bloc aso-bloc" data-act="rxfrais"><span class="bloc-tete"><b>Notes de frais</b>' + gF + '</span><span class="petit">' + (n ? gN(n, 'demande') + ' en cours' : 'Demander un remboursement à l\'association') + '</span></button>';
  }
  const gFraisEnc = () => '<button class="btn lien" data-act="rxsection">‹ Accueil</button><div class="bloc"><h3>Mes notes de frais</h3>' + (RD().frais.slice().reverse().map(gLigneFr).join('') || '<p class="petit">Tu as payé quelque chose pour l\'association ? Envoie la photo du ticket. Le bureau valide, puis tu es remboursé.</p>') + gBtnFr + '</div>';
  async function agirFrais(act, el) {
    const id = el.getAttribute('data-id'), f = id && gTrouverFr(id), op = (a, d, lib) => { fermerPanneau(); ajouterOp(a, d, lib, 'asso'); }, moi = AD() ? AD().moi.mid : RD().moi.uid;
    switch (act) {
      case 'rxfrais': S.espaceEnc = 'reu'; S.reuO = { m: 'frais' }; sauver(); rendre(); window.scrollTo(0, 0); break;
      case 'rxfrnv': asoForm = { cle: uuid() }; asoPan('Demander un remboursement', aChamp('Montant', aMont('montant'), false) + aChamp('Date de l\'achat', '<input type="date" name="date" value="' + auj() + '" max="' + auj() + '">', false) + aChamp('Ce que tu as acheté', '<input name="objet" maxlength="150" placeholder="ex. piles pour les lampes">') + (AD() && AD().manifs && AD().manifs.length ? aChamp('Manifestation (facultatif)', gSelManif('')) : '') + aChamp('Photo du ticket ou facture PDF', '<input type="file" name="fic" accept="' + A_ACC + '">') + aErr + aBoutons('rxfrok', 'Envoyer au bureau'), 'Un ticket par demande.'); break;
      case 'rxfrok': { const m = asoNb(asoV('montant')), fi = document.getElementById('fAso').elements.fic.files[0]; if (m == null) return asoErreur('Montant invalide.'); if (!asoV('date')) return asoErreur('Choisis la date.'); if (!asoV('objet')) return asoErreur('Écris ce que tu as acheté.'); if (!fi) return asoErreur('Ajoute la photo du ticket.');
        if (asoOccupe) break; asoOccupe = true; el.disabled = true; el.textContent = 'Envoi…';
        try { const r = await asoEnvoyer('frais.demander', { x: { montant: m, date: asoV('date'), objet: asoV('objet'), manif: asoV('manif') }, fichier: await asoLireFichier(fi) }, asoForm.cle); if (r.ok) { fermerPanneau(); rendre(); toast(r.message); } else asoErreur(r.erreur); } catch (e) { asoErreur(e.message + ' L\'envoi du ticket demande du réseau.'); } finally { asoOccupe = false; el.disabled = false; el.textContent = 'Envoyer au bureau'; } break; }
      case 'rxfrvoir': { if (!f) break; const bur = !!(AD() && AD().frais), mien = f.did === moi, d = ' data-id="' + id + '"', vote = bur && !mien && f.etat === 'À valider' && !f.accords.some(a => a.id === moi);
        ouvrirPanneau('<h2>' + esc(f.objet) + '</h2><div class="detail"><dl><dt>Demandé par</dt><dd>' + esc(f.nom) + '</dd><dt>Montant</dt><dd>' + eur(f.montant) + '</dd><dt>Achat du</dt><dd>' + aDateC(f.date) + '</dd><dt>État</dt><dd>' + esc(f.etat) + (f.motif ? ' : ' + esc(f.motif) : '') + '</dd>' + (f.accords.length ? '<dt>Accords</dt><dd>' + f.accords.map(a => esc(a.nom) + ', le ' + aDateC(a.le)).join('<br>') + '</dd>' : '') + '</dl></div><div class="btns"><button class="btn contour" data-act="rxfrtick"' + d + '>Voir le ticket</button>' + (vote ? '<button class="btn principal" data-act="rxfroui"' + d + '>Donner mon accord</button><button class="btn danger" data-act="rxfrnon"' + d + '>Refuser</button>' : '') + (bur && !aSecr() && f.etat === 'Validée' ? '<button class="btn principal" data-act="rxfrpay"' + d + '>Rembourser</button>' : '') + (mien && f.etat === 'À valider' ? '<button class="btn danger" data-act="rxfrann"' + d + '>Annuler ma demande</button>' : '') + '</div>' + (bur && mien && f.etat === 'À valider' ? '<p class="petit">C\'est ta note : les deux autres membres du bureau doivent la valider.</p>' : '')); break; }
      case 'rxfrtick': asoLire('frais.fichier', { id: id }); break;
      case 'rxfroui': op('frais.avis', { id: id, ok: true }, 'Accord : ' + f.objet); break;
      case 'rxfrnon': asoPan('Refuser cette note', aChamp('Raison', '<input name="motif" maxlength="200" placeholder="La personne verra ce message">') + aErr + aBoutons('rxfrnonok', 'Refuser', ' data-id="' + id + '"')); break;
      case 'rxfrnonok': if (!asoV('motif')) return asoErreur('Écris la raison.'); op('frais.avis', { id: id, ok: false, motif: asoV('motif') }, 'Refus : ' + f.objet); break;
      case 'rxfrann': if (confirm('Annuler ta demande ?')) op('frais.annuler', { id: id }, 'Demande annulée'); break;
      case 'rxfrpay': { const D = AD(); if (!D.departSaisi) { toast('Le solde de départ doit d\'abord être saisi (Comptes).', true); break; } asoPan('Rembourser ' + esc(f.nom), aChamp('Date', '<input type="date" name="date" value="' + aDateDef() + '" min="' + aDeb1() + '">', false) + aChamp('Mode', '<select name="mode">' + options(D.modesDep, 'Virement', '— Choisir —') + '</select>', false) + aChamp('Catégorie', '<select name="cat">' + options(D.categories.filter(c => c.type === 'Dépense' && c.active).map(c => c.nom), '', '— Choisir —') + '</select>') + aErr + aBoutons('rxfrpayok', 'Enregistrer ' + eur(f.montant), ' data-id="' + id + '"'), 'Fais d\'abord le virement ou le chèque. L\'appli ajoute la dépense dans les comptes, avec le ticket.'); break; }
      case 'rxfrpayok': if (!asoV('date')) return asoErreur('Choisis la date.'); if (!asoV('mode')) return asoErreur('Choisis le mode.'); if (!asoV('cat')) return asoErreur('Choisis une catégorie.'); op('frais.rembourser', { id: id, date: asoV('date'), mode: asoV('mode'), cat: asoV('cat') }, 'Remboursement ' + f.nom + ' : ' + eur(f.montant)); break;
    }
  }

  /* ---------- Contrôle des comptes ---------- */
  const gSelManif = v => '<select name="manif"><option value="">— Aucune —</option>' + (AD().manifs || []).map(m => '<option value="' + m.id + '"' + (m.id === v ? ' selected' : '') + '>' + esc(m.nom) + ', ' + aDateC(m.date) + '</option>').join('') + '</select>';
  function gControle() {
    const D = AD(), P = D.pointage, R = D.rappro, an = asoAn(), n = R.attente.length + (R.nonDebite ? 1 : 0), d = ' data-a="' + an + '"';
    return gAcc + '<div class="bloc"><div class="bloc-tete"><h3>Rapprochement bancaire</h3>' + (P ? P.ecart ? aBadge('alerte-b', 'Écart') : aBadge('valide', 'Juste') : aBadge('revoir', 'À faire')) + '</div><p>' + (P ? 'Dernier relevé pointé : ' + aDateC(P.date) + ', solde ' + eur(P.releve) + (P.ecart ? ', <b class="aso-manque">écart de ' + eur(P.ecart) + '</b>' : ', aucun écart') + '.' : 'Aucun relevé pointé.') + ' ' + (n ? gN(n, 'écriture') + ' pas encore vue' + (n > 1 ? 's' : '') + ' en banque.' : D.departSaisi ? 'Tout est pointé.' : '') + '</p><div class="btns"><button class="btn principal" data-act="asopointer">Pointer un relevé</button>' + (P ? '<button class="btn contour" data-act="asograp">État de rapprochement PDF</button>' : '') + '</div><p class="petit">À faire à chaque relevé, une fois par mois.</p></div>' + asoChoixAn() +
      '<div class="bloc"><h3>Livre-journal ' + aExoNom(an) + '</h3><p class="petit">Toutes les écritures, numérotées et dans l\'ordre. Il est archivé tout seul à la clôture.</p><div class="btns"><button class="btn contour" data-act="asogctl" data-q="journal"' + d + '>Livre-journal PDF</button></div></div>' +
      '<div class="bloc"><h3>Réviseurs aux comptes</h3>' + (D.reviseurs.map(r => aLigne(esc(r))).join('') || '<p>Aucun réviseur désigné.</p>') + '<p class="petit">Deux membres extérieurs au bureau, désignés par l\'assemblée générale. Vos statuts ne les imposent pas.</p><div class="btns">' + (aPres() ? '<button class="btn contour" data-act="asogrev">' + (D.reviseurs.length ? 'Modifier' : 'Noter les réviseurs') + '</button>' : '') + '<button class="btn contour" data-act="asogctl" data-q="rapport"' + d + '>Rapport à signer PDF</button><button class="btn principal" data-act="asogctl" data-q="zip"' + d + '>Dossier complet pour les réviseurs</button></div><p class="petit">Le dossier contient le rapport à remplir, le livre-journal, le bilan, le rapprochement et les justificatifs. Ajoute les relevés bancaires.</p></div>';
  }
  function gPanRappro() {
    const D = AD(), R = D.rappro, E = R.attente.map(i => D.ecritures.find(e => e.id === i)).filter(Boolean).sort((a, b) => (a.dateBanque || a.date).localeCompare(b.dateBanque || b.date)), val = e => (e.type === 'Dépense' ? -1 : 1) * cts(e.montant);
    asoPan('Pointer un relevé', aChamp('Date du relevé', '<input type="date" name="date" value="' + aDateDef() + '">', false) + aChamp('Solde du relevé', '<input name="solde" inputmode="decimal" autocomplete="off" placeholder="0,00">', false) + '<div class="champ large"><label>Coche ce que tu vois sur le relevé</label><div class="lignes-p" id="gRap">' + (R.nonDebite ? '<label data-d=""><input type="checkbox" name="pt" value="DEPART" data-m="' + -cts(R.nonDebite) + '"><span>Chèques émis avant le départ · <b>' + eur(-R.nonDebite) + '</b></span></label>' : '') + E.map(e => '<label data-d="' + (e.dateBanque || e.date) + '"><input type="checkbox" name="pt" value="' + e.id + '" data-m="' + val(e) + '"><span>' + aDateC(e.dateBanque || e.date) + ' · ' + esc(e.lib || e.cat) + (e.jsp ? ', ' + esc(e.jsp) : '') + ' · <b>' + eur(val(e) / 100) + '</b></span></label>').join('') + '</div></div><div class="champ large" id="gRapE" role="status"></div>' + aErr + aBoutons('asopointerok', 'Valider le pointage'), 'Compare ligne par ligne. L\'écart doit tomber à zéro pour valider.');
    const f = document.getElementById('fAso'), maj = () => { const dt = f.elements.date.value; let s = cts(R.attendu); f.querySelectorAll('#gRap label').forEach(l => { const c = l.querySelector('input'), h = !!dt && l.dataset.d > dt; l.hidden = h; if (h) c.checked = false; if (c.checked) s += Number(c.dataset.m); }); const t = asoV('solde'), ok = /^[-−]?[\d\s]+([.,]\d{1,2})?$/.test(t), ec = ok ? cts(Number(t.replace(/\s/g, '').replace('−', '-').replace(',', '.'))) - s : null; document.getElementById('gRapE').innerHTML = 'Selon les lignes cochées : <b>' + eur(s / 100) + '</b>' + (ec == null ? '' : ec ? '<br><b class="aso-manque">Écart de ' + eur(ec / 100) + '</b>' : '<br><b class="aso-plus">✓ Aucun écart</b>'); f.dataset.ec = ec == null ? 'x' : ec; const er = document.getElementById('asoErr'); if (er) er.style.display = 'none'; };
    f.addEventListener('input', maj); maj();
  }

  /* ---------- Actions ---------- */
  async function agirGest(act, el) {
    const D = AD(), id = el.getAttribute('data-id'), v = el.getAttribute('data-v'), d = id ? ' data-id="' + id + '"' : '', op = (a, x, lib) => { fermerPanneau(); ajouterOp(a, x, lib, 'asso'); }, haut = () => { fermerPanneau(); sauver(); rendre(); window.scrollTo(0, 0); };
    const M = id && D.manifs.find(m => m.id === id), sv = id && (D.subv || []).find(s => s.id === id), dt = (n, x) => '<input type="date" name="' + n + '" value="' + (x || '') + '">';
    switch (act) {
      case 'asogvoir': S.asoVue = 'plus'; S.asoOuvre = { m: v, id: id || '' }; haut(); break;
      case 'asogmnv': asoPan(M ? 'Modifier' : 'Nouvelle manifestation', aChamp('Nom', '<input name="nom" maxlength="80" list="gNoms" value="' + esc(M ? M.nom : '') + '"><datalist id="gNoms">' + ['Soirée tartes flambées', 'Messti', 'Vente de calendriers', 'Tombola', 'Vente de gâteaux', 'Repas de fin d\'année'].map(n => '<option value="' + n + '">').join('') + '</datalist>') + aChamp('Date', dt('date', M && M.date), false) + aChamp('Lieu', '<input name="lieu" maxlength="80" value="' + esc(M ? M.lieu : '') + '">', false) + aChamp('Notes', '<textarea name="notes" maxlength="3000">' + esc(M ? M.notes : '') + '</textarea>') + aErr + aBoutons('asogmok', 'Enregistrer', d)); break;
      case 'asogmcop': asoPan('Refaire : ' + esc(M.nom), aChamp('Nouvelle date', dt('date')) + '<input type="hidden" name="nom" value="' + esc(M.nom) + '"><input type="hidden" name="lieu" value="' + esc(M.lieu) + '"><input type="hidden" name="notes" value="">' + aErr + aBoutons('asogmok', 'Créer', ' data-c="' + id + '"'), 'La liste des choses à prévoir est reprise, décochée.'); break;
      case 'asogmok': { const c = el.getAttribute('data-c'); if (!asoV('nom')) return asoErreur('Écris le nom.'); if (!asoV('date')) return asoErreur('Choisis la date.'); if (c) S.asoOuvre = { m: 'manifs' }; op('asso.manif', { id: id || '', copie: c || '', x: { nom: asoV('nom'), date: asoV('date'), lieu: asoV('lieu'), notes: asoV('notes'), bilan: M ? M.bilan : '' } }, 'Manifestation ' + asoV('nom')); break; }
      case 'asogmbil': asoPan('Bilan : ' + esc(M.nom), aChamp('Ce qui a marché, ce qu\'il faut changer', '<textarea name="bilan" maxlength="3000" style="min-height:200px">' + esc(M.bilan) + '</textarea>') + aErr + aBoutons('asogmbilok', 'Enregistrer', d)); break;
      case 'asogmbilok': op('asso.manif', { id: id, x: { nom: M.nom, date: M.date, lieu: M.lieu, notes: M.notes, bilan: asoV('bilan') } }, 'Bilan ' + M.nom); break;
      case 'asogmsup': if (confirm('Retirer cette manifestation ?')) { S.asoOuvre = { m: 'manifs' }; op('asso.manifsuppr', { id: id }, 'Manifestation retirée'); } break;
      case 'asogmlaj': { const q = el.getAttribute('data-q'), a = q === 'aidants'; asoPan(a ? 'Qui aide ?' : 'À prévoir', (a ? aChamp('Nom', '<input name="t" maxlength="100" list="gGens"><datalist id="gGens">' + (D.membres.adultes || []).concat(D.membres.jsp.filter(j => j.actif)).map(p => '<option value="' + esc(p.nom) + '">').join('') + '</datalist>') + aChamp('Son rôle (facultatif)', '<input name="q" maxlength="60" placeholder="Four, caisse, montage…">') : aChamp('Quoi', '<input name="t" maxlength="100" placeholder="ex. réserver le four">') + aChamp('Qui s\'en occupe (facultatif)', '<input name="q" maxlength="60">')) + aErr + aBoutons('asogmlok', 'Ajouter', d + ' data-q="' + q + '"')); break; }
      case 'asogmlok': if (!asoV('t')) return asoErreur('Remplis la première case.'); op('asso.manifliste', { id: id, quoi: el.getAttribute('data-q'), op: 'ajouter', t: asoV('t'), q: asoV('q') }, 'Ajout : ' + asoV('t')); break;
      case 'asogmlret': if (confirm('Retirer cette ligne ?')) op('asso.manifliste', { id: id, quoi: el.getAttribute('data-q'), op: 'retirer', k: el.getAttribute('data-k') }, 'Ligne retirée'); break;
      case 'asogmecr': if (!D.departSaisi) { toast('Le solde de départ doit d\'abord être saisi (Comptes).', true); break; } asoForm = { type: el.getAttribute('data-t'), montant: '', date: aDateDef(), cat: '', lib: '', mode: '', manif: id, cle: uuid() }; asoPanEcriture(); break;
      case 'asogrelier': { const e = D.ecritures.find(x => x.id === id); asoPan('Relier à une manifestation', aChamp('Manifestation', gSelManif(e.manif)) + aErr + aBoutons('asogrelok', 'Enregistrer', d)); break; }
      case 'asogrelok': op('asso.ecrmanif', { id: id, manif: asoV('manif') }, 'Écriture ' + id); break;
      case 'asogsnv': asoPan(sv ? 'Modifier la subvention' : 'Nouvelle subvention', aChamp('Organisme', '<input name="org" maxlength="80" placeholder="ex. Amicale des sapeurs-pompiers" value="' + esc(sv ? sv.org : '') + '">') + aChamp('Pour quoi', '<input name="objet" maxlength="150" value="' + esc(sv ? sv.objet : '') + '">') + aChamp('Montant demandé', aMont('demande', sv ? gVal(sv.demande) : ''), false) + aChamp('À demander avant le', dt('avant', sv && sv.avant), false) + aChamp('Notes', '<textarea name="notes" maxlength="1500" placeholder="Contact, pièces à joindre…">' + esc(sv ? sv.notes : '') + '</textarea>') + aErr + aBoutons('asogsok', 'Enregistrer', d)); break;
      case 'asogsok': { const m = asoNb(asoV('demande'), true); if (!asoV('org')) return asoErreur('Écris l\'organisme.'); if (m == null) return asoErreur('Montant invalide.'); op('asso.subv', { id: id || '', x: { org: asoV('org'), objet: asoV('objet'), demande: m, avant: asoV('avant'), notes: asoV('notes') } }, 'Subvention ' + asoV('org')); break; }
      case 'asogssup': if (confirm('Retirer cette subvention de la liste ?')) { S.asoOuvre = { m: 'subvs' }; op('asso.subvsuppr', { id: id }, 'Subvention retirée'); } break;
      case 'asogset': { const e = el.getAttribute('data-e'), ok = aBoutons('asogsetok', 'Enregistrer', d + ' data-e="' + e + '"');
        if (e === 'Relancée' || e === 'À faire') { if (e === 'À faire' && !confirm('Effacer les dates et recommencer la demande ?')) break; op('asso.subvetat', { id: id, etat: e }, 'Subvention ' + sv.org); break; }
        if (e === 'Reçue') { if (!D.departSaisi) { toast('Le solde de départ doit d\'abord être saisi (Comptes).', true); break; } const pris = D.subv.map(s => s.ecr), R = D.ecritures.filter(x => x.type === 'Recette' && !x.jspId && !x.corrige && !x.corrigeePar && pris.indexOf(x.id) < 0).slice(-30).reverse(), cs = D.categories.filter(c => c.type === 'Recette' && c.active && c.nom !== 'Cotisations').map(c => c.nom);
          asoPan('Argent reçu de ' + esc(sv.org), (R.length ? aChamp('Déjà dans les comptes ?', '<select name="ecr" data-act-change="asogecr"><option value="">Non, créer la recette</option>' + R.map(x => '<option value="' + x.id + '">' + aDateC(x.date) + ' · ' + esc(x.lib) + ' · ' + eur(x.montant) + '</option>').join('') + '</select>') : '') + '<div class="champs champ large" id="gNeuve">' + aChamp('Montant', aMont('montant', gVal(sv.accorde || sv.demande)), false) + aChamp('Date', '<input type="date" name="date" value="' + aDateDef() + '" min="' + aDeb1() + '">', false) + aChamp('Mode', '<select name="mode">' + options(D.modesRec, 'Virement', '— Choisir —') + '</select>', false) + aChamp('Catégorie', '<select name="cat">' + options(cs, cs.find(c => /subvention/i.test(c)) || '', '— Choisir —') + '</select>', false) + '</div>' + aErr + ok); break; }
        asoPan(e === 'Envoyée' ? 'Demande envoyée' : e, (e === 'Acceptée' ? aChamp('Montant accordé', aMont('montant', gVal(sv.demande)), false) : '') + aChamp('Date', dt('date', auj()), false) + aErr + ok, e === 'Envoyée' ? 'Sans réponse, l\'appli te le rappelle au bout de 45 jours.' : e === 'Acceptée' ? 'Si l\'argent n\'arrive pas, l\'appli te le rappelle au bout de 30 jours.' : ''); break; }
      case 'asogsetok': { const e = el.getAttribute('data-e'), x = { id: id, etat: e, date: asoV('date') }; if (e === 'Reçue' && asoV('ecr')) { op('asso.subvetat', { id: id, etat: e, ecr: asoV('ecr') }, 'Subvention reçue'); break; } if (!x.date) return asoErreur('Choisis la date.'); if (e === 'Acceptée' || e === 'Reçue') { x.montant = asoNb(asoV('montant')); if (x.montant == null) return asoErreur('Montant invalide.'); } if (e === 'Reçue') { x.mode = asoV('mode'); x.cat = asoV('cat'); if (!x.mode || !x.cat) return asoErreur('Choisis le mode et la catégorie.'); } op('asso.subvetat', x, 'Subvention ' + sv.org); break; }
      case 'asogdnv': { const k = id ? D.decs.find(x => x.id === id) : null; asoPan(k ? 'Modifier la décision' : 'Noter une décision', aChamp('Ce qu\'on décide de faire', '<input name="quoi" maxlength="200" value="' + esc(k ? k.quoi : '') + '">') + aChamp('Qui s\'en occupe ?', '<select name="mid"><option value="">— Choisir —</option>' + (D.membres.adultes || []).map(a => '<option value="' + esc(a.id) + '"' + (k && k.mid === a.id ? ' selected' : '') + '>' + esc(a.nom) + '</option>').join('') + '</select>') + aChamp('Pour le', dt('pour', k && k.pour)) + aErr + aBoutons('asogdok', 'Enregistrer', d + ' data-r="' + (el.getAttribute('data-r') || '') + '" data-p="' + (el.getAttribute('data-p') || '') + '"')); break; }
      case 'asogdok': if (!asoV('quoi')) return asoErreur('Écris la décision.'); if (!asoV('mid')) return asoErreur('Choisis qui s\'en occupe.'); if (!asoV('pour')) return asoErreur('Choisis la date.'); op('reu.bdec', { id: id || '', x: { quoi: asoV('quoi'), mid: asoV('mid'), pour: asoV('pour'), rid: el.getAttribute('data-r'), pid: el.getAttribute('data-p') } }, 'Décision : ' + asoV('quoi')); break;
      case 'asogdec': { const dd = dcTrouver('bur', id); if (dd) { dcPanneau(dd); break; } const k = D.decs.find(x => x.id === id); ouvrirPanneau('<h2>' + esc(k.quoi) + '</h2><p class="petit">' + esc(k.qui) + ' · pour le ' + aDateC(k.pour) + (k.faite ? ' · faite le ' + aDateC(k.faite) : '') + '</p><div class="btns"><button class="btn ' + (k.faite ? 'contour' : 'vert') + '" data-act="asogdf" data-v="' + (k.faite ? '0' : '1') + '"' + d + '>' + (k.faite ? 'Pas encore faite' : 'C\'est fait') + '</button>' + (aTres() ? '' : '<button class="btn contour" data-act="asogdnv"' + d + '>Modifier</button><button class="btn danger" data-act="asogdsup"' + d + '>Supprimer</button>') + '</div>'); break; }
      case 'asogdf': op('reu.bdecfaite', { id: id, fait: v === '1' }, 'Décision'); break;
      case 'asogdsup': if (confirm('Supprimer cette décision ?')) op('reu.bdecsuppr', { id: id }, 'Décision supprimée'); break;
      case 'asograp': asoLire('asso.rappropdf', {}); break;
      case 'asogctl': asoLire('asso.controle', { annee: Number(el.getAttribute('data-a')), quoi: el.getAttribute('data-q') }); break;
      case 'asogrev': asoPan('Réviseurs aux comptes', [0, 1].map(i => aChamp('Réviseur ' + (i + 1), '<input name="r' + i + '" maxlength="60" list="gGens" value="' + esc(D.reviseurs[i] || '') + '">')).join('') + '<datalist id="gGens">' + (D.membres.adultes || []).map(p => '<option value="' + esc(p.nom) + '">').join('') + '</datalist>' + aErr + aBoutons('asogrevok', 'Enregistrer'), 'Désignés par l\'assemblée générale, jamais des membres du bureau.'); break;
      case 'asogrevok': op('asso.reviseurs', { noms: [asoV('r0'), asoV('r1')] }, 'Réviseurs aux comptes'); break;
      case 'asogpass': ouvrirPanneau('<h2>Dossier de passation</h2><p>Pour le prochain bureau : la situation, les tâches en cours et la liste de ce qu\'il faut transmettre.</p><div class="btns"><button class="btn contour" data-act="asogpassok" data-q="pdf">Résumé en PDF</button><button class="btn principal" data-act="asogpassok" data-q="zip">Dossier complet (.zip)</button></div><p class="petit">Le dossier complet ajoute les statuts, les PV, les rapports financiers et toutes les écritures. Ouvre-le plutôt sur PC. Aucun code personnel n\'y figure.</p>'); break;
      case 'asogpassok': asoLire('asso.passation', { quoi: el.getAttribute('data-q') }); break;
    }
  }
  function agirChangeGest(act, el) {
    if (act === 'asogcoche') ajouterOp('asso.manifliste', { id: el.getAttribute('data-id'), quoi: 'taches', op: 'cocher', k: el.getAttribute('data-k'), fait: el.checked }, 'Liste à prévoir', 'asso');
    if (act === 'asogecr') document.getElementById('gNeuve').hidden = !!el.value;
  }

  /* =====================================================================
   * v1.21 — RÉUNIONS (encadrement dans Section ; assemblée et bureau dans Asso) ET FEUILLE D'ÉMARGEMENT
   *  S.dataR = réunions d'encadrement (encadrants) ; AD().reunions = réunions de l'association (bureau).
   *  S.em = feuille ouverte sur cet appareil. Verrouillée, l'appareil ne garde ni code ni données : seulement la clé de cette feuille.
   * ===================================================================== */
  const RD = () => S.dataR || null;
  const reuVisible = () => !!(apiOk('asso') && RD() && !apercuU);
  const reuResp = () => !!((RD() && (RD().moi.resp || (RD().moi.remplace || []).length)) || (AD() && aPres()));
  /** v1.25 : mène cette réunion (Alexis, ou son remplaçant pour cette réunion). */
  const respX = x => !!(x && (x.resp || (RD() && RD().moi.resp && x.type === 'enc')));
  const respRid = rid => respX(((RD() || {}).liste || []).find(k => k.id === rid));
  const reuTrouver = id => ((RD() ? RD().liste : []).concat(AD() ? AD().reunions || [] : [])).find(x => x.id === id);
  const reuLong = iso => { const d = dObj(iso); return ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'][d.getDay()] + ' ' + d.getDate() + (d.getDate() === 1 ? 'er' : '') + ' ' + MOIS[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''); };
  const reuMienne = d => RD() && d.uid === RD().moi.uid;
  function aPoser(data) {
    if (data.moi && data.moi.fonction) S.dataA = Object.assign({ version: S.dataA ? S.dataA.version : '' }, data); else delete S.dataA;
    if (data.reu) S.dataR = data.reu; else delete S.dataR;
    if (data.ag) S.dataAg = data.ag; else delete S.dataAg; // v1.26
    if (data.confie) S.dataConf = data.confie; else delete S.dataConf;
    S.reuTest = !!data.test;
  }

  /* =====================================================================
   * v1.26 — SUIVI DES DÉCISIONS (API asso 1.8)
   *  Carte orange « Confié à toi » en tête de l'Accueil, fiche de la décision (où j'en suis, c'est fait),
   *  rubrique « Décisions précédentes » remplie toute seule, relance par le président.
   * ===================================================================== */
  const DCL = () => S.dataConf || [];
  const dcMoi = () => S.mode === 'asso' ? (AD() && AD().moi ? 'A:' + AD().moi.nom : '') : (S.data && S.data.user ? S.data.user.id : '');
  function dcTrouver(src, id) {
    const a = DCL().find(d => d.src === src && d.id === id); if (a) return a;
    if (src === 'enc' && RD()) { const b = (RD().decisions || []).find(d => d.id === id); if (b) return Object.assign({ src: 'enc', av: [] }, b); }
    if (src === 'bur' && AD()) { const c = (AD().decs || []).find(d => d.id === id); if (c) return Object.assign({ src: 'bur', av: [], uid: c.mid }, c); }
    return null;
  }
  const dcJours = d => Math.round((dObj(d.pour) - dObj(auj())) / 864e5);
  function dcDelai(d) {
    if (d.faite) return ['valide', 'Faite le ' + aDateC(d.faite)];
    const j = dcJours(d);
    return j < 0 ? ['alerte-b', 'En retard de ' + (-j) + ' j'] : j === 0 ? ['revoir', 'Aujourd\'hui'] : ['attente', 'Dans ' + j + ' jour' + (j > 1 ? 's' : '')];
  }
  const dcDernier = d => (d.av || []).length ? d.av[d.av.length - 1] : null;
  const dcQuand = le => { const p = String(le || '').split(' '); return p[0] ? aDateC(p[0]) + (p[1] ? ' à ' + p[1].replace(':', 'h') : '') : ''; };
  const SVG_PIN = SV('<path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z"/><path d="M12 14v7"/>'), SVG_REV = SV('<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5"/>');
  function dcCarte() {
    const L = DCL().filter(d => !d.faite); if (!L.length || apercuU) return '';
    return '<section class="dc-carte" aria-label="Décisions confiées à toi"><div class="dc-tete"><span class="dc-ic">' + SVG_PIN + '</span><div><b>Confié à toi</b><small>Reste ici jusqu\'à ce que ce soit fait</small></div><span class="dc-n">' + L.length + '</span></div>' +
      L.map(d => { const a = dcDernier(d), dl = dcDelai(d);
        return '<div class="dc-item"><div class="dc-l1"><b>' + esc(d.quoi) + '</b><span class="statut ' + dl[0] + ' dc-delai">' + SVG_REV + dl[1] + '</span></div><div class="petit">' + esc(d.orig) + ' · pour le ' + aDateC(d.pour) + '</div>' +
          '<div class="dc-av">' + (a ? '<b>' + dcQuand(a.le).replace(/ à .*/, '') + ' :</b> ' + esc(a.t.length > 110 ? a.t.slice(0, 108) + '…' : a.t) : '<span class="dc-rien">Rien d\'écrit pour l\'instant</span>') + '</div>' +
          '<button class="btn lien dc-lien" data-act="dcxouvrir" data-src="' + d.src + '" data-id="' + esc(d.id) + '">Écrire où j\'en suis ›</button></div>'; }).join('') + '</section>';
  }
  const dcNb = () => DCL().filter(d => !d.faite).length;
  function dcHisto(d) {
    const L = d.av || [];
    return L.length ? '<div class="dc-histo">' + L.map(a => '<div class="dc-h' + (a.fin ? ' fin' : '') + '"><span class="dc-pt"></span><div><small>' + esc(dcQuand(a.le)) + ' · ' + esc(prenomInitiale(a.par)) + '</small><p>' + esc(a.t).replace(/\n/g, '<br>') + '</p></div></div>').join('') + '</div>' : '<p class="petit">Rien d\'écrit pour l\'instant.</p>';
  }
  function dcPanneau(d) {
    const mien = d.uid === dcMoi(), pres = AD() ? aPres() : false, peut = !d.faite && (mien || pres), dl = dcDelai(d);
    const gest = d.src === 'enc' ? (RD() && RD().moi.resp) : (AD() && (aPres() || aSecr()));
    ouvrirPanneau('<h2>' + esc(d.quoi) + '</h2><div class="dc-chips"><span class="statut ' + dl[0] + '">' + dl[1] + '</span>' + (d.faite ? '' : '<span class="statut brouillon">Pour le ' + aDateC(d.pour) + '</span>') + '</div>' +
      '<p class="petit">' + esc(d.orig || (d.src === 'enc' ? 'Réunion d\'encadrement' : 'Bureau')) + ' · confiée à ' + esc(d.qui) + '</p><h3 class="groupe-t">Où j\'en suis</h3>' + dcHisto(d) +
      (peut ? '<div class="champ large"><label for="dcT">Ajouter un point d\'avancement</label><textarea id="dcT" rows="3" maxlength="1000" placeholder="Ce que tu as fait, ce qui reste, ce qu\'il faut décider…"></textarea></div>' + aErr +
        '<div class="btns dc-2"><button class="btn principal" data-act="dcxenr" data-src="' + d.src + '" data-id="' + esc(d.id) + '">Enregistrer</button><button class="btn vert" data-act="dcxfait" data-src="' + d.src + '" data-id="' + esc(d.id) + '">' + SVG_OK + ' C\'est fait</button></div>' +
        '<p class="petit">Ce que tu écris est présenté à la prochaine ' + (d.src === 'enc' ? 'réunion d\'encadrement, dans « Décisions précédentes »' : 'réunion du bureau, dans « Suivi des décisions »') + '.</p>' : '') +
      (d.src === 'enc' && gest ? '<div class="btns-l">' + (d.faite ? '<button class="btn lien" data-act="rxdecf" data-v="0" data-id="' + esc(d.id) + '">Pas encore faite</button>' : '') + '<button class="btn lien danger" data-act="rxdecs" data-id="' + esc(d.id) + '">Supprimer</button></div>' : '') +
      (d.src === 'bur' && gest ? '<div class="btns-l">' + (d.faite ? '<button class="btn lien" data-act="asogdf" data-v="0" data-id="' + esc(d.id) + '">Pas encore faite</button>' : '') + '<button class="btn lien" data-act="asogdnv" data-id="' + esc(d.id) + '">Modifier</button><button class="btn lien danger" data-act="asogdsup" data-id="' + esc(d.id) + '">Supprimer</button></div>' : ''));
  }
  function dcPanneauFait(d) {
    ouvrirPanneau('<h2>C\'est fait ?</h2><p><b>' + esc(d.quoi) + '</b></p><div class="champ large"><label for="dcF">Ce qui a été fait <span class="petit">(conseillé)</span></label><textarea id="dcF" rows="4" maxlength="1000" placeholder="Par exemple : ce qui a été acheté, décidé, organisé…"></textarea></div>' +
      '<div class="dc-info">' + SVG_OK + '<span>Elle sort de ton « Confié à toi ». Elle sera présentée à la prochaine réunion avec ta réponse, puis rangée dans les décisions terminées.</span></div>' +
      '<div class="btns"><button class="btn vert" data-act="dcxfaitok" data-src="' + d.src + '" data-id="' + esc(d.id) + '">' + SVG_OK + ' Valider : c\'est fait</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
  }
  /** Suivi d'une réunion : décisions des réunions précédentes, faites et pas encore présentées, ou en cours. */
  function dcSuivi(L, x) {
    return (L || []).filter(d => d.rid !== x.id && (!d.note || d.note <= x.date) && (!d.pres || d.pres === x.id)).sort((a, b) => (!!b.faite - !!a.faite) || String(a.pour).localeCompare(String(b.pour)));
  }
  function dcBlocSuivi(D, src, relance, rid) {
    if (!D.length) return '<p class="petit">Aucune décision à suivre.</p>';
    const F = D.filter(d => d.faite), E = D.filter(d => !d.faite);
    const it = d => { const a = dcDernier(d), dl = dcDelai(d), vide = !(d.av || []).length;
      return '<div class="dc-s"><div class="dc-l1"><b>' + esc(d.quoi) + '</b><span class="statut ' + dl[0] + '">' + (d.faite ? dl[1] : dcJours(d) < 0 ? 'En retard' : 'En cours') + '</span></div><div class="petit">' + esc(d.qui) + (d.note ? ' · décidé le ' + aDateC(d.note) : '') + (d.faite ? '' : ' · pour le ' + aDateC(d.pour)) + '</div>' +
        '<div class="dc-rep ' + dl[0] + '">' + (a && a.t ? esc(a.t).replace(/\n/g, '<br>') + '<small>' + (d.faite ? 'Réponse du ' : 'Dernier point le ') + esc(dcQuand(a.le).replace(/ à .*/, '')) + '</small>' : '<i>' + (d.faite ? 'Pas de réponse écrite.' : 'Pas encore de point d\'avancement.') + '</i>') + '</div>' +
        (relance && !d.faite && vide && String(d.uid || d.mid || '').slice(0, 2) !== 'A:' ? '<div class="dc-relance"><span>Rien d\'écrit' + (d.note ? ' depuis le ' + aDateC(d.note) : '') + '</span><button class="btn contour" data-act="dcxrel" data-src="' + src + '" data-id="' + esc(d.id) + '" data-rid="' + esc(rid || '') + '">' + ICO.cloche + ' Relancer ' + esc(prenomInitiale(d.qui)) + '</button></div>' : '') +
        '<button class="btn lien" data-act="dcxouvrir" data-src="' + src + '" data-id="' + esc(d.id) + '">Voir le détail ›</button></div>'; };
    return (F.length ? '<h4 class="dc-sec">Faites depuis la dernière réunion · ' + F.length + '</h4>' + F.map(it).join('') : '') + (E.length ? '<h4 class="dc-sec">En cours · ' + E.length + '</h4>' + E.map(it).join('') : '') +
      '<p class="petit">Présentées à cette réunion, les décisions faites sortent du suivi. Celles en cours reviennent jusqu\'à ce qu\'elles soient faites.</p>';
  }
  function dcMaj(src, id, f) {
    DCL().forEach(d => { if (d.src === src && d.id === id) f(d); });
    if (src === 'enc' && RD()) (RD().decisions || []).forEach(d => { if (d.id === id) { d.av = d.av || []; f(d); } });
    if (src === 'bur' && AD()) (AD().decs || []).forEach(d => { if (d.id === id) { d.av = d.av || []; f(d); } });
  }
  function agirDc(act, el) {
    const src = el.getAttribute('data-src'), id = el.getAttribute('data-id'), d = dcTrouver(src, id), op = (a, o, lib) => { fermerPanneau(); ajouterOp(a, o, lib, 'asso'); };
    const maintenant = () => { const n = new Date(); return auj() + ' ' + String(n.getHours()).padStart(2, '0') + ':' + String(n.getMinutes()).padStart(2, '0'); }, moiNom = () => S.mode === 'asso' ? AD().moi.nom : (S.data && S.data.user ? S.data.user.nom : '');
    if (!d) { toast('Décision introuvable : actualise l\'appli.', true); return; }
    switch (act) {
      case 'dcxouvrir': dcPanneau(d); return;
      case 'dcxenr': { const t = (document.getElementById('dcT') || {}).value || ''; if (!t.trim()) return asoErreur('Écris où tu en es.');
        dcMaj(src, id, x => x.av.push({ le: maintenant(), par: moiNom(), t: t.trim() })); op('dec.avancer', { src: src, id: id, t: t.trim() }, 'Où j\'en suis : ' + d.quoi); sauver(); rendre(); toast('Point d\'avancement enregistré.'); return; }
      case 'dcxfait': { const t = (document.getElementById('dcT') || {}).value || ''; dcPanneauFait(d); const f = document.getElementById('dcF'); if (f && t.trim()) f.value = t.trim(); return; }
      case 'dcxfaitok': { const t = ((document.getElementById('dcF') || {}).value || '').trim();
        dcMaj(src, id, x => { if (t) x.av.push({ le: maintenant(), par: moiNom(), t: t, fin: true }); x.faite = auj(); }); S.dataConf = DCL().filter(x => !(x.src === src && x.id === id));
        op('dec.avancer', { src: src, id: id, t: t, fait: true }, 'C\'est fait : ' + d.quoi); sauver(); rendre(); toast('Bravo, c\'est noté !'); return; }
      case 'dcxrel': if (confirm('Envoyer une relance (alerte sur son téléphone) à ' + d.qui + ' ?')) op('dec.relancer', { src: src, id: id, rid: el.getAttribute('data-rid') || '' }, 'Relance : ' + d.quoi); return;
    }
  }

  /* =====================================================================
   * v1.26 — ASSEMBLÉE GÉNÉRALE CÔTÉ MEMBRES (API asso 1.8)
   *  Encadrants : réponse, procuration en 3 temps (demande, acceptation du porteur, signature), convocation et PV publiés.
   *  Bureau : réponses nominatives (membres votants et JSP), relance, publication du PV.
   *  JSP : carte sur l'accueil, réponse « je viens », ordre du jour, convocation et PV publiés.
   * ===================================================================== */
  const AGD = () => S.dataAg || null;
  const SVG_OK = SV('<path d="m5 12.5 4.5 4.5L19 7.5"/>'), SVG_X = SV('<path d="M6 6l12 12M18 6 6 18"/>');
  const agVisible = () => !!(apiOk('asso') && AGD() && AGD().votant && !apercuU && S.mode !== 'jsp');
  const AG_ETATS = { 'Demandée': ['attente', 'Demandée'], 'Acceptée': ['revoir', 'À signer'], 'Signée': ['valide', 'Signée'], 'Papier': ['valide', 'Papier'] };
  const agNbR = (l, r) => l.filter(m => m.rep === r).length;
  /** Compteurs de l'assemblée pour le bureau. */
  function agCompte(x) {
    const M = (x.ag || {}).membres || [], J = (x.ag || {}).jsp || [];
    const procus = M.filter(m => m.procu && (m.procu.etat === 'Signée' || m.procu.etat === 'Papier')).length, cours = M.filter(m => m.procu && (m.procu.etat === 'Demandée' || m.procu.etat === 'Acceptée')).length;
    const pres = M.filter(m => m.rep === 'Présent' && !m.procu).length, sans = M.filter(m => !m.rep && !m.procu);
    return { M: M, J: J, pres: pres, procus: procus, cours: cours, sans: sans, voix: pres + procus, jv: agNbR(J, 'Présent'), jn: agNbR(J, 'Absent'), js: J.filter(j => !j.rep).length };
  }
  /** Étapes d'une assemblée : 0 ordre du jour, 1 convocation, 2 réponses, 3 séance, 4 PV. */
  function agEtape(x) {
    const fait = [!!(x.points || []).length, !!x.conv, x.date < auj() || x.feuille === 'Close' || x.feuille === 'Ouverte' || x.feuille === 'Attente secrétaire', x.feuille === 'Close' || x.date < auj(), !!x.pvLe];
    return { fait: fait, cur: fait.indexOf(false) < 0 ? 4 : fait.indexOf(false) };
  }
  const AG_NOMS = ['Ordre du jour', 'Convocation', 'Réponses', 'Séance', 'PV'], AG_M = ['odj', 'odj', 'rep', 'feuille', 'pv'];
  function agEtapes(x, ici) {
    if (x.type !== 'ag') return '';
    const E = agEtape(x), c = ici === 'rep' ? 2 : ici === 'feuille' ? 3 : ici === 'pv' ? 4 : ici === 'odj' ? (E.fait[0] && !E.fait[1] ? 1 : 0) : E.cur;
    return '<div class="etapes ag-et" role="list">' + AG_NOMS.map((n, i) => '<button class="etape' + (E.fait[i] && i !== c ? ' fait' : '') + (i === c ? ' on' : '') + '" role="listitem"' + (i === c ? ' aria-current="step"' : '') + ' data-act="rxvoir" data-m="' + AG_M[i] + '" data-id="' + x.id + '"><span class="etape-n">' + (E.fait[i] ? '✓' : i + 1) + '</span>' + n + '</button>').join('') + '</div>';
  }
  function agCarteBureau(x) {
    const C = agCompte(x), E = agEtape(x), conv = !!x.conv;
    return '<div class="bloc ag-carte"><div class="ag-tete"><span class="ag-date"><b>' + dObj(x.date).getDate() + '</b>' + MOIS[dObj(x.date).getMonth()].slice(0, 4).toUpperCase() + '</span><div><b>' + esc(x.titre || 'Assemblée générale ordinaire') + '</b><div class="petit">' + reuLong(x.date) + ' à ' + esc(x.heure) + (x.lieu ? ' · ' + esc(x.lieu) : '') + '</div><div class="petit">' + reuNbPts(x) + '</div></div></div>' +
      agEtapes(x, '') +
      (conv ? '<div class="ag-3"><span class="ag-n vert"><b>' + C.pres + '</b>présent' + (C.pres > 1 ? 's' : '') + '</span><span class="ag-n bleu"><b>' + C.procus + '</b>procuration' + (C.procus > 1 ? 's' : '') + '</span><span class="ag-n"><b>' + C.sans.length + '</b>sans réponse</span></div>' +
        '<div class="petit">' + C.voix + ' voix prévues sur ' + C.M.length + ' membres votants' + (C.cours ? ' (' + C.cours + ' procuration' + (C.cours > 1 ? 's' : '') + ' en cours)' : '') + ' · ' + C.jv + ' JSP annoncé' + (C.jv > 1 ? 's' : '') + '</div>' : '<p class="petit">' + (E.fait[0] ? 'Ordre du jour prêt : envoie la convocation au plus tard le ' + aDateC(x.limite) + '.' : 'Écris l\'ordre du jour, puis envoie la convocation.') + '</p>') +
      '<div class="btns"><button class="btn principal" data-act="rxvoir" data-m="' + (conv ? 'rep' : 'odj') + '" data-id="' + x.id + '">Ouvrir l\'assemblée</button></div></div>';
  }
  function agAFaireBureau(x) {
    const D = AD(), a = auj();
    (D.reunions || []).filter(k => k.type === 'ag').forEach(k => {
      if (k.conv && k.date >= a && k.ag && agEtape(k).cur <= 2) { const C = agCompte(k), n = C.sans.filter(m => !m.hors).length + C.cours; if (n) x('AG du ' + aDateC(k.date) + ' : ' + n + ' réponse' + (n > 1 ? 's' : '') + ' à suivre', C.sans.filter(m => !m.hors).slice(0, 3).map(m => esc(prenomInitiale(m.nom))).join(', ') + (C.cours ? (C.sans.length ? ' · ' : '') + C.cours + ' procuration' + (C.cours > 1 ? 's' : '') + ' pas encore signée' + (C.cours > 1 ? 's' : '') : '') + (C.sans.length && !C.cours ? ' sans réponse' : ''), 'rxvoir', ' data-m="rep" data-id="' + k.id + '"'); }
      if (aPres() && k.pvLe && k.ag && !k.ag.publie) x('Publier le procès-verbal', esc(k.nom) + ' · les membres le verront dans l\'appli', 'rxvoir', ' data-m="pv" data-id="' + k.id + '"');
    });
  }
  let agFiltreJ = 'Présent';
  function reuVueRep(x) {
    const C = agCompte(x), ouvert = agEtape(x).cur <= 2 && x.date >= auj(), puce = (r, lib, n) => '<button type="button" class="puce' + (agFiltreJ === r ? ' actif' : '') + '" aria-pressed="' + (agFiltreJ === r) + '" data-act="agmfj" data-v="' + r + '">' + lib + ' · ' + n + '</button>';
    const chip = m => m.procu ? aBadge(AG_ETATS[m.procu.etat] ? AG_ETATS[m.procu.etat][0] : 'attente', m.procu.etat === 'Signée' ? 'Procuration signée' : m.procu.etat === 'Papier' ? 'Procuration papier' : m.procu.etat === 'Acceptée' ? 'À signer' : 'Procuration demandée') : m.rep === 'Présent' ? aBadge('valide', 'Présent') : m.rep === 'Absent' ? aBadge('alerte-b', 'Absent') : aBadge('brouillon', 'Sans réponse');
    const sous = m => [m.procu ? (m.procu.etat === 'Signée' || m.procu.etat === 'Papier' ? 'Absent · vote par ' : m.procu.etat === 'Acceptée' ? 'Absent · ' + '' : 'Absent · demandée à ') + esc(m.procu.nomA) + (m.procu.etat === 'Acceptée' ? ' a accepté, signature attendue' : '') : '', m.porte ? 'Porte ' + m.porte + ' procuration' + (m.porte > 1 ? 's' : '') : '', m.hors ? 'N\'utilise pas l\'appli : à prévenir directement' : '', m.rep && m.le ? 'Répondu le ' + aDateC(m.le) : ''].filter(Boolean).join(' · ');
    const J = C.J.filter(j => agFiltreJ === '' ? !j.rep : j.rep === agFiltreJ);
    return '<button class="btn lien" data-act="asoretour">‹ Réunions</button>' + agEtapes(x, 'rep') +
      '<div class="bloc"><div class="bloc-tete"><h3>Voix prévues</h3><span class="petit">' + C.M.length + ' membres votants</span></div><div class="aso-gros">' + C.voix + ' <span class="petit">= ' + C.pres + ' présent' + (C.pres > 1 ? 's' : '') + ' + ' + C.procus + ' procuration' + (C.procus > 1 ? 's' : '') + '</span></div>' +
      '<span class="aso-jauge ag-jauge"><span style="width:' + (C.M.length ? C.pres / C.M.length * 100 : 0) + '%"></span><span class="bleu" style="width:' + (C.M.length ? C.procus / C.M.length * 100 : 0) + '%"></span></span>' +
      '<p class="petit">' + (x.conv ? 'Convocation envoyée le ' + aDateC(x.conv) + '. ' : 'Convocation pas encore envoyée : les membres ne voient pas encore l\'assemblée. ') + 'Les réponses arrivent depuis l\'appli ; seules les procurations signées comptent. Le jour J, la feuille d\'émargement fait foi.</p></div>' +
      '<h3 class="groupe-t">Membres votants</h3><div class="bloc">' + C.M.map(m => aLigne(esc(m.nom), sous(m), chip(m))).join('') +
      (ouvert && x.conv && C.sans.some(m => !m.hors) && !aTres() ? '<div class="btns"><button class="btn principal" data-act="agmrelance" data-id="' + x.id + '">' + ICO.cloche + ' Relancer les ' + C.sans.filter(m => !m.hors).length + ' sans réponse</button></div>' : '') + '</div>' +
      '<h3 class="groupe-t">JSP · sans droit de vote</h3><div class="bloc"><div class="filtres" role="group">' + puce('Présent', 'Viennent', C.jv) + puce('Absent', 'Non', C.jn) + puce('', 'Sans réponse', C.js) + '</div>' +
      (J.length ? J.map(j => '<div class="ag-j"><span class="niv-bande ' + nivClasse(j.niveau) + '"></span><b>' + esc(j.nom) + '</b><span class="petit">' + esc(j.niveau) + '</span></div>').join('') : '<p class="petit">Personne dans cette liste.</p>') + '</div>';
  }
  /** Bloc « publier aux membres » sous le procès-verbal (président). */
  function agBlocPublier(x) {
    if (x.type !== 'ag' || !x.pvLe || !x.ag) return '';
    const pub = x.ag.publie;
    if (pub) return '<div class="bloc"><div class="bloc-tete"><h3>Publication aux membres</h3>' + aBadge('valide', 'Publié le ' + aDateC(pub)) + '</div><p class="petit">Les encadrants et les JSP le voient dans l\'appli' + (x.ag.publiePar ? ' (publié par ' + esc(x.ag.publiePar) + ')' : '') + '.</p>' + (aPres() ? '<div class="btns"><button class="btn contour" data-act="agmpublier" data-q="retirer" data-id="' + x.id + '">Retirer la publication</button></div>' : '') + '</div>';
    if (!aPres()) return '<div class="bloc"><h3>Publication aux membres</h3><p class="petit">Le président publie le PV une fois relu et signé.</p></div>';
    return '<div class="bloc"><div class="bloc-tete"><h3>Publier aux membres</h3>' + aBadge('revoir', 'Pas encore publié') + '</div>' +
      '<div class="champ large cases"><label><input type="checkbox" id="agRelu"> Je l\'ai relu</label><label><input type="checkbox" id="agSigne"> Il est signé par le président et la secrétaire</label></div>' +
      '<p class="petit">' + ((x.ag.membres || []).length) + ' encadrants le verront dans l\'appli, avec une alerte sur leur téléphone ; les JSP dans leur Espace JSP.</p>' +
      '<div class="btns"><button class="btn principal" data-act="agmpublier" data-id="' + x.id + '">' + ICO.envoi + ' Publier aux membres</button></div></div>';
  }

  /* ----- Encadrant ----- */
  function agQuoi() { const G = AGD(); return G && G.prochaine ? G.prochaine : null; }
  function agAFaireSection(add) {
    if (!agVisible()) return; const P = agQuoi(); if (!P || P.ouverte) return;
    (P.recues || []).filter(r => r.etat === 'Demandée').forEach(r => add('orange', '🗳️', esc(r.nomDe) + ' te demande de voter à sa place à l\'assemblée du ' + aDateC(P.date) + '.', 'agmouvrir'));
    if (P.maProcu && P.maProcu.etat === 'Acceptée') add('orange', '✍️', esc(P.maProcu.nomA) + ' a accepté ta procuration : signe-la pour qu\'elle compte.', 'agmouvrir');
    if (!P.rep && !P.maProcu && !P.papier) add('orange', '🏛️', 'Assemblée générale du ' + aDateC(P.date) + ' : dis si tu viens.', 'agmouvrir');
  }
  function agCarteSection() {
    if (!agVisible()) return ''; const P = agQuoi(); if (!P) return '';
    const etat = P.papier ? 'Procuration papier à ' + esc(P.papier) : P.maProcu ? (P.maProcu.etat === 'Signée' ? 'Procuration signée : ' + esc(P.maProcu.nomA) + ' vote pour toi' : P.maProcu.etat === 'Acceptée' ? 'Procuration à signer' : 'Procuration demandée à ' + esc(P.maProcu.nomA)) : P.rep === 'Présent' ? 'Tu viens' : P.rep === 'Absent' ? 'Tu seras absent(e)' : 'Pas encore répondu';
    return '<button class="bloc aso-bloc" data-act="agmouvrir"><span class="bloc-tete"><b>Assemblée générale</b><span class="aso-f" aria-hidden="true">›</span></span><span class="petit">' + reuLong(P.date) + ' à ' + esc(P.heure) + '<br>' + etat + '</span></button>';
  }
  function rendreAg() {
    clearInterval(mcTimer); mcTimer = null; clearInterval(evTimer); evTimer = null;
    const y = window.scrollY;
    app.innerHTML = '<div class="haut" id="haut">' + entete('Assemblée générale', moi().nom + ' · membre votant', basculeEnc(), 'as') + '<button class="etat" id="etat" data-act="actualiser"></button></div><main>' + agVueMembre() + '</main>' +
      '<nav class="nav"><button data-act="agmsection"><span class="ico">' + ICO.accueil + '</span>Accueil</button>' + (reuVisible() ? '<button data-act="rxouvrir"><span class="ico">' + ICO.reunion + '</span>Réunions</button>' : '') + '<button class="actif" data-act="agmouvrir"><span class="ico">' + ICO.asso + '</span>Assemblée</button></nav>';
    window.scrollTo(0, y); majEtat(); majHaut();
  }
  const agEnvoi = a => S.outbox.some(o => o.module === 'asso' && o.action === a);
  function agVueMembre() {
    const G = AGD(), P = agQuoi(), pdf = (act, id, q, t, s) => '<div class="ag-doc"><span class="ligne-ic">' + ICO.doc + '</span><span class="ligne-t"><b>' + t + '</b><small>' + s + '</small></span><button class="btn contour" data-act="' + act + '" data-id="' + id + '" data-q="' + q + '" aria-label="Télécharger ' + esc(t) + '">PDF</button></div>';
    let h = '';
    if (!P) h += '<div class="bloc"><h3>Prochaine assemblée</h3><p class="petit">Aucune assemblée convoquée pour le moment. Tu recevras une alerte avec la convocation.</p></div>';
    else {
      const ferme = P.ouverte, choix = (r, ico, lib) => '<button class="ag-choix' + (P.rep === r && !(r === 'Absent' && (P.maProcu || P.papier)) ? ' on' : '') + '" data-act="agmrep" data-v="' + r + '" data-id="' + P.id + '"' + (ferme ? ' disabled' : '') + '>' + ico + lib + '</button>';
      h += '<div class="bloc ag-carte"><div class="ag-tete"><span class="ag-date"><b>' + dObj(P.date).getDate() + '</b>' + MOIS[dObj(P.date).getMonth()].slice(0, 4).toUpperCase() + '</span><div><b>' + esc(P.nom) + '</b><div class="petit">' + esc(P.heure) + (P.lieu ? ' · ' + esc(P.lieu) : '') + '</div><div class="petit">Convocation reçue le ' + aDateC(P.conv) + '</div></div></div></div>';
      h += '<div class="bloc"><h3>Ta réponse</h3>' + (ferme ? '<p class="petit">La séance a commencé : les réponses sont closes.</p>' : '') +
        '<div class="ag-choix3">' + choix('Présent', SVG_OK, 'Je viens') + choix('Absent', SVG_X, 'Absent(e)') + '<button class="ag-choix' + (P.maProcu || P.papier ? ' on' : '') + '" data-act="agmprocu" data-id="' + P.id + '"' + (ferme || P.maProcu || P.papier ? ' disabled' : '') + '>' + ICO.main + 'Procuration</button></div>' +
        (agEnvoi('ag.repondre') ? '<p class="petit">⏳ Réponse en cours d\'envoi…</p>' : '') + agBlocMaProcu(P, ferme) + '<p class="petit">Tu peux changer jusqu\'au début de la séance. Absent(e), tu peux confier ton vote à un membre votant qui vient : il accepte, puis tu signes.</p></div>';
      (P.recues || []).forEach(r => { h += '<div class="bloc ag-recue"><div class="bloc-tete"><h3>Procuration de ' + esc(r.nomDe) + '</h3>' + aBadge(AG_ETATS[r.etat][0], r.etat === 'Acceptée' ? 'Acceptée' : AG_ETATS[r.etat][1]) + '</div>' +
        (r.etat === 'Demandée' ? '<p>' + esc(r.nomDe) + ' ne peut pas venir et te demande de voter à sa place.</p>' + (ferme ? '' : '<div class="btns"><button class="btn contour" data-act="agmprep" data-q="non" data-id="' + r.id + '">Refuser</button><button class="btn principal" data-act="agmprep" data-q="oui" data-id="' + r.id + '">Accepter</button></div>') :
          r.etat === 'Acceptée' ? '<p class="petit">Tu as accepté. ' + esc(r.nomDe) + ' doit encore signer sa procuration.</p>' : '<p>Tu voteras pour ' + esc(r.nomDe) + '. <b>Signe la feuille d\'émargement le jour J</b> pour que sa voix compte.</p>') +
        (!ferme && r.etat !== 'Demandée' ? '<div class="btns-l"><button class="btn lien" data-act="agmretirer" data-q="porteur" data-id="' + r.id + '">Je ne peux plus la porter</button></div>' : '') + '</div>'; });
      h += '<div class="bloc"><div class="bloc-tete"><h3>Ordre du jour</h3><span class="petit">' + P.points.length + ' point' + (P.points.length > 1 ? 's' : '') + '</span></div><ol class="ag-odj">' + P.points.map(p => '<li><span>' + esc(p.titre) + '</span>' + (p.vote ? aBadge('attente', 'Vote') : '') + '</li>').join('') + '</ol>' +
        pdf('agmdoc', P.id, 'conv', 'Convocation et ordre du jour', 'PDF · avec le modèle de procuration papier') + '</div>';
    }
    const pvs = (G && G.pvs) || [];
    h += '<h3 class="groupe-t">Procès-verbaux des assemblées</h3><div class="bloc">' + (pvs.length ? pvs.map(v => pdf('agmdoc', v.id, 'pv', esc(v.nom.replace(/^Assemblée générale du /, 'AG du ')), 'Publié le ' + aDateC(v.publie))).join('') : '<p class="petit">Les procès-verbaux apparaissent ici quand le président les publie.</p>') + '</div>';
    return h + '<p class="petit" style="text-align:center">Les JSP sont invités à l\'assemblée, sans droit de vote.</p>';
  }
  function agBlocMaProcu(P, ferme) {
    if (P.papier) return '<div class="ag-procu"><b>Procuration papier</b><span class="petit">Le bureau a noté ta procuration à ' + esc(P.papier) + '.</span></div>';
    const p = P.maProcu; if (!p) return '';
    const et = p.etat === 'Demandée' ? 0 : p.etat === 'Acceptée' ? 1 : 2;
    return '<div class="ag-procu"><div class="ag-p3">' + ['Demande', 'Acceptée', 'Signée'].map((t, i) => '<span class="' + (i < et || et === 2 ? 'fait' : i === et ? 'cur' : '') + '"><b>' + (i < et || et === 2 ? '✓' : i + 1) + '</b>' + t + '</span>').join('') + '</div>' +
      (p.etat === 'Demandée' ? '<p>En attente de la réponse de <b>' + esc(p.nomA) + '</b>.</p>' : p.etat === 'Acceptée' ? '<p><b>' + esc(p.nomA) + '</b> a accepté' + (p.repLe ? ' le ' + esc(p.repLe) : '') + '. Signe ta procuration pour qu\'elle compte.</p>' + (ferme ? '' : '<div class="btns"><button class="btn principal" data-act="agmsigner" data-id="' + p.id + '">' + ICO.crayon + ' Signer ma procuration</button></div>') : '<p>Signée le ' + esc(p.sigLe) + ' : <b>' + esc(p.nomA) + '</b> votera pour toi.</p>') +
      (ferme ? '' : '<div class="btns-l"><button class="btn lien" data-act="agmretirer" data-id="' + p.id + '">Retirer ma procuration</button></div>') + '</div>';
  }
  function agPanProcu(P) {
    const L = (P.porteurs || []).slice().sort((a, b) => (a.hors || a.absent || a.n >= 2) - (b.hors || b.absent || b.n >= 2) || a.nom.localeCompare(b.nom, 'fr'));
    ouvrirPanneau('<h2>Donner procuration</h2><p>Tu ne peux pas venir le ' + aDateC(P.date) + ' : choisis le membre votant qui votera pour toi. Chacun peut en porter <b>2 au plus</b> (statuts). Il devra accepter, puis tu signeras.</p>' +
      '<form id="fAso" class="ag-porteurs" onsubmit="return false">' + L.map(a => { const non = a.hors ? 'N\'utilise pas l\'appli : procuration papier' : a.absent ? 'Sera absent(e)' : a.n >= 2 ? 'Porte déjà 2 procurations' : '';
        return '<label class="ag-porteur' + (non ? ' off' : '') + '"><input type="radio" name="a" value="' + esc(a.id) + '"' + (non ? ' disabled' : '') + '><span class="av">' + esc(initiales(a.nom)) + '</span><span class="ligne-t"><b>' + esc(a.nom) + '</b>' + (non ? '<small>' + non + '</small>' : '') + '</span><span class="statut ' + (a.n ? 'attente' : 'brouillon') + '">' + a.n + ' / 2</span></label>'; }).join('') + '</form>' +
      aErr + '<div class="btns"><button class="btn principal" data-act="agmprocuok" data-id="' + P.id + '">' + ICO.main + ' Envoyer la demande</button><button class="btn contour" data-act="fermer">Annuler</button></div>' +
      '<p class="petit">Le membre choisi reçoit une alerte. Dès qu\'il accepte, tu signes ta procuration dans l\'appli : elle compte alors comme la procuration papier.</p>');
  }
  function agPanSigner(p, P) {
    ouvrirPanneau('<h2>Signer ma procuration</h2><div class="ag-p3">' + ['Demande', 'Acceptée', 'Signée'].map((t, i) => '<span class="' + (i < 2 ? 'fait' : 'cur') + '"><b>' + (i < 2 ? '✓' : 3) + '</b>' + t + '</span>').join('') + '</div>' +
      '<div class="ag-texte">Je soussigné(e) <b>' + esc(moi().nom) + '</b>, membre votant, donne pouvoir à <b>' + esc(p.nomA) + '</b> pour me représenter et voter en mon nom à l\'assemblée générale de l\'association du <b>' + reuLong(P.date) + '</b>.</div>' +
      '<div class="bloc-tete"><b>Ta signature</b><button class="btn lien" data-act="agmeffacer">Effacer</button></div>' + emCadre('agSig', 'Cadre de signature de la procuration') + '<p class="petit">Signe avec le doigt dans le cadre.</p>' + aErr +
      '<div class="btns"><button class="btn principal" data-act="agmsignerok" data-id="' + p.id + '">' + ICO.crayon + ' Signer et valider</button><button class="btn contour" data-act="fermer">Annuler</button></div>' +
      '<p class="petit">Signée, elle compte comme la procuration papier : elle est jointe au procès-verbal avec la feuille de présence.</p>');
    emBrancher('agSig');
  }
  async function agirAg(act, el) {
    const id = el.getAttribute('data-id'), v = el.getAttribute('data-v'), q = el.getAttribute('data-q'), op = (a, d, lib) => { fermerPanneau(); ajouterOp(a, d, lib, 'asso'); }, haut = () => { sauver(); rendre(); window.scrollTo(0, 0); };
    const P = agQuoi();
    switch (act) {
      case 'agmouvrir': fermerPanneau(); if (S.mode === 'asso' || !agVisible()) { toast('Réservé aux membres votants.', true); return; } S.espaceEnc = 'ag'; haut(); return;
      case 'agmsection': S.espaceEnc = 'section'; vue = S.vue = 'accueil'; haut(); return;
      case 'agmrep': if (!P) return; if (v === 'Absent' && (P.recues || []).length && !confirm('Tu portes ' + (P.recues.length > 1 ? P.recues.length + ' procurations' : 'la procuration de ' + P.recues[0].nomDe) + ' : absent(e), tu les rends et leurs auteurs sont prévenus. Continuer ?')) return; if (v === 'Absent') P.recues = []; P.rep = v; op('ag.repondre', { id: id, rep: v }, v === 'Présent' ? 'Réponse à l\'AG : je viens' : 'Réponse à l\'AG : absent(e)'); if (v === 'Présent' && P.maProcu) P.maProcu = null; rendre(); return;
      case 'agmprocu': if (P) agPanProcu(P); return;
      case 'agmprocuok': { const f = document.getElementById('fAso'), c = f && f.querySelector('input[name="a"]:checked'); if (!c) return asoErreur('Choisis le membre qui votera pour toi.');
        const b = P.porteurs.find(k => k.id === c.value); P.rep = 'Absent'; P.maProcu = { id: '', a: b.id, nomA: b.nom, etat: 'Demandée' }; op('ag.procu', { id: id, a: b.id }, 'Procuration demandée à ' + b.nom); rendre(); return; }
      case 'agmprep': { const r = (P.recues || []).find(k => k.id === id); if (!r) return; if (q === 'non' && !confirm('Refuser de porter la procuration de ' + r.nomDe + ' ?')) return; r.etat = q === 'oui' ? 'Acceptée' : 'Refusée'; if (q === 'oui') P.rep = 'Présent'; if (q !== 'oui') P.recues = P.recues.filter(k => k.id !== id);
        op('ag.procurep', { pid: id, oui: q === 'oui' }, (q === 'oui' ? 'Procuration acceptée : ' : 'Procuration refusée : ') + r.nomDe); rendre(); return; }
      case 'agmsigner': if (P && P.maProcu && P.maProcu.id === id) agPanSigner(P.maProcu, P); return;
      case 'agmeffacer': emEffacer('agSig'); return;
      case 'agmsignerok': { const png = emImage('agSig'); if (!png) return asoErreur('Signe dans le cadre avant de valider.'); P.maProcu.etat = 'Signée'; P.maProcu.sigLe = 'à l\'instant'; op('ag.procusigner', { pid: id, png: png }, 'Procuration signée'); toast('Merci, ta procuration est signée.'); rendre(); return; }
      case 'agmretirer': if (!confirm(q === 'porteur' ? 'Tu ne pourras plus voter pour ce membre. Continuer ?' : 'Retirer ta procuration ?')) return;
        if (q === 'porteur') P.recues = (P.recues || []).filter(k => k.id !== id); else P.maProcu = null; op('ag.procuretirer', { pid: id }, q === 'porteur' ? 'Procuration rendue' : 'Procuration retirée'); rendre(); return;
      case 'agmdoc': if (!navigator.onLine) { toast('Il faut du réseau pour télécharger le PDF.', true); return; } asoLire('ag.doc', { id: id, quoi: q }); return;
      case 'agmfj': agFiltreJ = v || ''; rendre(); return;
      case 'agmrelance': if (confirm('Envoyer un rappel (alerte sur le téléphone) aux membres votants qui n\'ont pas répondu ?')) op('ag.relancer', { id: id }, 'Relance des réponses à l\'AG'); return;
      case 'agmpublier': { if (q === 'retirer') { if (confirm('Retirer le procès-verbal : les membres ne le verront plus ?')) op('ag.publier', { id: id, retirer: true }, 'PV retiré'); return; }
        const r1 = document.getElementById('agRelu'), r2 = document.getElementById('agSigne'); if (!(r1 && r1.checked && r2 && r2.checked)) { toast('Coche d\'abord les deux cases : relu et signé.', true); return; }
        if (confirm('Publier le procès-verbal aux encadrants et aux JSP ?')) op('ag.publier', { id: id }, 'Publication du PV'); return; }
      /* ----- JSP ----- */
      case 'agjouvrir': espaceVue = 'ag'; sauver(); rendreEspace(); window.scrollTo(0, 0); return;
      case 'agjrep': {
        if (!navigator.onLine) { toast('Il faut du réseau pour répondre.', true); return; }
        el.disabled = true; try { const r = await appel('jsp.repondre', { id: id, rep: v }, 'asso'); if (r.ok) { S.jspAg = r.ag; sauver(); toast(r.message); } else toast(r.erreur, true); } catch (e) { toast(e.message, true); }
        rendreEspace(); return; }
      case 'agjdoc': if (!navigator.onLine) { toast('Il faut du réseau pour télécharger le PDF.', true); return; } asoLire('jsp.doc', { id: id, quoi: q }); return;
    }
  }

  /* ----- Espace JSP ----- */
  function agjCarte() {
    const G = S.jspAg, P = G && G.prochaine; if (!P) return '';
    return '<div class="bloc ag-carte ag-jsp"><div class="ag-tete"><span class="ag-date"><b>' + dObj(P.date).getDate() + '</b>' + MOIS[dObj(P.date).getMonth()].slice(0, 4).toUpperCase() + '</span><div><b>Tu es invité(e) à l\'assemblée générale</b><div class="petit">' + reuLong(P.date) + ' à ' + esc(P.heure) + (P.lieu ? ' · ' + esc(P.lieu) : '') + '</div></div></div>' +
      '<p>L\'association des JSP fait le bilan de l\'année. Tu y assistes sans voter. Montre la convocation à tes parents.</p>' + agjBoutons(P) +
      '<button class="btn lien" data-act="agjouvrir">Ordre du jour et convocation ›</button></div>';
  }
  const agjBoutons = P => P.ouverte ? '<p class="petit">' + (P.rep === 'Présent' ? '✓ Tu as répondu : je viens.' : P.rep === 'Absent' ? 'Tu as répondu : je ne viens pas.' : 'Les réponses sont closes.') + '</p>' : '<div class="ag-choix2"><button class="btn ' + (P.rep === 'Présent' ? 'vert' : 'contour') + '" data-act="agjrep" data-v="Présent" data-id="' + P.id + '">' + SVG_OK + ' Je viens</button><button class="btn ' + (P.rep === 'Absent' ? 'principal' : 'contour') + '" data-act="agjrep" data-v="Absent" data-id="' + P.id + '">Je ne viens pas</button></div>';
  function agjVue() {
    const G = S.jspAg || {}, P = G.prochaine, pvs = G.pvs || [], pdf = (id, q, t, s) => '<div class="ag-doc"><span class="ligne-ic">' + ICO.doc + '</span><span class="ligne-t"><b>' + t + '</b><small>' + s + '</small></span><button class="btn contour" data-act="agjdoc" data-id="' + id + '" data-q="' + q + '" aria-label="Télécharger ' + esc(t) + '">PDF</button></div>';
    return '<button class="btn lien" data-act="evue" data-v="accueil">‹ Accueil</button>' + (P ? '<div class="bloc ag-carte"><div class="ag-tete"><span class="ag-date"><b>' + dObj(P.date).getDate() + '</b>' + MOIS[dObj(P.date).getMonth()].slice(0, 4).toUpperCase() + '</span><div><b>Assemblée générale de l\'association</b><div class="petit">' + reuLong(P.date) + ' à ' + esc(P.heure) + '</div>' + (P.lieu ? '<div class="petit">' + esc(P.lieu) + '</div>' : '') + '</div></div>' + agjBoutons(P) + '</div>' +
      '<div class="bloc"><h3>Ordre du jour</h3><ol class="ag-odj">' + P.points.map(p => '<li><span>' + esc(p.titre) + '</span></li>').join('') + '</ol></div>' : '<div class="bloc"><h3>Assemblée générale</h3><p class="petit">Pas d\'assemblée prévue pour le moment.</p></div>') +
      '<div class="bloc"><h3>Documents</h3>' + (P ? pdf(P.id, 'conv', 'Convocation', 'À montrer à tes parents') : '') + pvs.map(v => pdf(v.id, 'pv', 'Procès-verbal ' + esc(v.nom.replace(/^Assemblée générale du /, 'de l\'AG du ')), 'Ce qui a été décidé')).join('') + (P || pvs.length ? '' : '<p class="petit">Aucun document pour le moment.</p>') + '</div>' +
      '<div class="bloc ag-aide"><b>Une assemblée générale ?</b> Une fois par an, les membres de l\'association écoutent le bilan, votent les comptes et élisent le bureau. Les JSP y sont les bienvenus.</div>';
  }
  async function agjSync() {
    if (!apiOk('asso') || S.mode !== 'jsp' || apercu) return;
    try { const r = await appel('jsp.ag', null, 'asso'); if (r.ok) { S.jspAg = r.ag; sauver(); } } catch (e) { }
  }

  /* ---------- Entrée dans l'accueil de Section ---------- */
  function reuCarte() {
    if (!reuVisible()) return '';
    const R = RD(), x = R.liste.find(k => k.id === R.prochaine), m = R.decisions.filter(d => !d.faite && reuMienne(d)), prop = respX(x) ? R.points.filter(p => p.rid === x.id && p.etat === 'Proposé').length : 0;
    return gFraisCarte() + '<button class="bloc aso-bloc" data-act="rxouvrir"><span class="bloc-tete"><b>Réunions d\'encadrement</b><span class="aso-f" aria-hidden="true">›</span></span><span class="petit">' + (x ? reuLong(x.date) + ' à ' + esc(x.heure) : 'Aucune réunion prévue') + (prop ? ' · ' + prop + ' point' + (prop > 1 ? 's' : '') + ' à trier' : '') + '</span>' + (m.length ? '<span class="dc-puce">' + SVG_PIN + m.length + ' décision' + (m.length > 1 ? 's' : '') + ' confiée' + (m.length > 1 ? 's' : '') + ' à toi</span>' : '') + '</button>';
  }
  function rendreReu() {
    clearInterval(mcTimer); mcTimer = null; clearInterval(evTimer); evTimer = null;
    const y = window.scrollY, o = S.reuO, x = o && RD().liste.find(k => k.id === o.id);
    const fr = !!(o && o.m === 'frais' && RD().frais); if (o && !x && !fr) S.reuO = null;
    const c = fr ? gFraisEnc() : !x ? reuVueListe() : o.m === 'seance' ? reuVueSeance(x) : o.m === 'feuille' ? reuVueFeuille(x) : reuVuePrep(x);
    app.innerHTML = '<div class="haut" id="haut">' + entete(fr ? 'Notes de frais' : 'Réunions d\'encadrement', moi().nom, basculeEnc(), 'rx') + '<button class="etat" id="etat" data-act="actualiser"></button></div><main' + (x && o.m === 'seance' ? ' class="large"' : '') + '>' + reuBandeaux() + c + '</main>' + reuNav(fr);
    window.scrollTo(0, y); majEtat(); majHaut();
  }
  const reuNav = fr => '<nav class="nav"><button data-act="rxsection"><span class="ico">' + ICO.accueil + '</span>Accueil</button><button data-act="rxretour" class="' + (fr ? '' : 'actif') + '"><span class="ico">' + ICO.reunion + '</span>Réunions</button></nav>';
  const reuBandeaux = () => (S.reuTest ? '<div class="alerte">🧪 <b>Mode test</b> : ces réunions sont des essais, elles seront effacées avant l\'utilisation réelle.</div>' : '') + reuAttente();
  function reuAttente() {
    const att = aAttente().filter(o => o.action !== 'reu.notes');
    return (att.length ? '<div class="alerte">⏳ En attente d\'envoi, à ne pas ressaisir :<br>' + att.map(x => '• ' + esc(x.libelle)).join('<br>') + '</div>' : '') +
      S.refus.map((r, i) => r.op.module === 'asso' ? '<div class="alerte rouge"><b>Refusé : ' + esc(r.libelle) + '</b><br>' + esc(r.erreur) + '<br><button class="btn lien" data-act="oublierrefus" data-i="' + i + '">Effacer ce message</button></div>' : '').join('') + emBandeau();
  }
  const emBandeau = () => S.em && !S.em.verrou ? '<div class="alerte">✍️ Feuille d\'émargement en pause : ' + esc(S.em.titre) + '.' + (S.em.file.length ? ' ' + S.em.file.length + ' signature(s) à envoyer.' : '') + '<br><button class="btn lien" data-act="rxreprendre">Reprendre et verrouiller</button></div>' : '';

  /* ---------- Liste ---------- */
  const R_ST = d => d.faite ? aBadge('valide', 'Fait') : d.pour < auj() ? aBadge('alerte-b', 'En retard') : aBadge('revoir', 'En cours');
  const reuLigneDec = d => aLigne(esc(d.quoi), esc(d.qui) + ' · pour le ' + aDateC(d.pour), R_ST(d), reuMienne(d) || reuResp() ? 'rxdec' : '', ' data-id="' + d.id + '"');
  function reuVueListe() {
    const R = RD(), x = R.liste.find(k => k.id === R.prochaine), p = R.liste.filter(k => k.id !== R.prochaine), dec = R.decisions.filter(d => !d.faite).sort((a, b) => a.pour.localeCompare(b.pour));
    const np = x ? R.points.filter(k => k.rid === x.id && k.etat !== 'Reporté').length : 0;
    return (x ? '<div class="bloc"><div class="petit">Prochaine réunion</div><div class="aso-gros" style="font-size:22px">' + reuLong(x.date) + '</div><div class="petit">' + esc(x.heure) + (x.lieu ? ' · ' + esc(x.lieu) : '') + ' · ' + np + ' point' + (np > 1 ? 's' : '') + '</div><div class="btns"><button class="btn principal" data-act="rxvoir" data-m="prep" data-id="' + x.id + '">' + (R.moi.resp ? 'Préparer la réunion' : 'Voir l\'ordre du jour') + '</button><button class="btn contour" data-act="rxpoint" data-id="' + x.id + '">Proposer un point</button></div></div>' : '') +
      '<div class="bloc"><h3>Décisions à suivre</h3>' + (dec.map(reuLigneDec).join('') || '<p class="petit">Aucune décision en cours.</p>') + '</div>' +
      '<div class="bloc"><h3>Autres réunions</h3>' + (p.map(k => aLigne(reuLong(k.date), k.statut === 'Terminée' ? 'Terminée' : 'Prévue à ' + esc(k.heure), k.aPdfC ? aBadge('valide', 'Compte rendu') : k.statut === 'Prévue' && k.date < auj() ? aBadge('revoir', 'À terminer') : '', 'rxvoir', ' data-m="' + (k.statut === 'Terminée' ? 'seance' : 'prep') + '" data-id="' + k.id + '"')).join('') || '<p class="petit">Les comptes rendus apparaîtront ici.</p>') + (R.moi.resp ? '<div class="btns"><button class="btn contour" data-act="rxcreer" data-t="enc">Ajouter une réunion exceptionnelle</button></div>' : '') + '</div>';
  }
  const reuRetour = '<button class="btn lien" data-act="rxretour">‹ Réunions</button>';

  /* ---------- Ordre du jour ---------- */
  function reuPoints(x, rub) { return RD().points.filter(p => p.rid === x.id && p.rub === rub && (p.etat === 'Retenu' || (!respX(x) && p.etat === 'Proposé'))); }
  const hm = iso => { const d = new Date(iso); return isNaN(d) ? '' : pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const reuPt = p => aLigne(esc(p.titre), esc(p.par) + (p.prive ? ' · 🔒 visible par toi et Alexis' : '') + (p.etat === 'Proposé' ? ' · proposé' : '') + (p.detail ? '<br>' + esc(p.detail) : ''), '', respRid(p.rid) || p.uid === RD().moi.uid ? 'rxpt' : '', ' data-id="' + p.id + '"');
  function reuCours() {
    const C = RD().cours; if (!C) return '';
    const L = C.cours.map(c => [c.date, aLigne(aDateC(c.date) + ' · ' + esc(c.niveau), esc(c.theme) + '<br>' + (c.leader ? 'Leader : ' + esc(c.leader) : 'Aucun leader'), c.leader ? (c.statut === 'Validé' ? aBadge('valide', 'Prêt') : aBadge('revoir', esc(c.statut || 'À valider'))) : aBadge('alerte-b', 'À pourvoir'))]).concat(C.vides.map(d => [d, aLigne(aDateC(d), 'Aucun cours au planning', aBadge('brouillon', 'Libre'))]));
    return L.sort((a, b) => a[0].localeCompare(b[0])).map(z => z[1]).join('');
  }
  const reuTitreRub = i => (i + 1) + '. ' + (i === 3 && RD().cours ? 'Cours de ' + RD().cours.nom : RD().rubriques[i]);
  function reuVuePrep(x) {
    const R = RD(), resp = respX(x), prop = R.points.filter(p => p.rid === x.id && p.etat === 'Proposé'), rep = R.points.filter(p => p.rid === x.id && p.etat === 'Reporté');
    const dec = dcSuivi(R.decisions, x); // v1.26 : faites depuis (avec la réponse) et en cours
    return reuRetour + '<div class="bloc"><div class="aso-gros" style="font-size:22px">' + reuLong(x.date) + '</div><div class="petit">' + esc(x.heure) + (x.lieu ? ' · ' + esc(x.lieu) : '') + (x.odj ? ' · ordre du jour envoyé le ' + aDateC(x.odj) : '') + '</div>' + (resp ? '<div class="btns-l"><button class="btn lien" data-act="rxmodif" data-id="' + x.id + '">Changer la date</button><button class="btn lien" data-act="rxannul" data-id="' + x.id + '">Annuler la réunion</button></div>' : '') + '</div>' + reuEtapes(x) + (resp ? reuBlocPrep(x) : reuBlocDemande(x)) +
      (resp && prop.length ? '<div class="bloc"><h3>Points proposés (' + prop.length + ')</h3>' + prop.map(p => '<div class="rx-prop"><b>' + esc(p.titre) + '</b><span class="petit">' + esc(p.par) + ' · ' + esc(R.rubriques[p.rub]) + (p.prive ? ' · 🔒 privé' : '') + (p.detail ? '<br>' + esc(p.detail) : '') + '</span><div class="btns"><button class="btn principal" data-act="rxetat" data-e="Retenu" data-id="' + p.id + '">Ajouter</button><button class="btn contour" data-act="rxetat" data-e="Reporté" data-id="' + p.id + '">Reporter</button></div></div>').join('') + '</div>' : '') +
      R.rubriques.map((t, i) => { const pts = reuPoints(x, i), c = (i === 0 ? dcBlocSuivi(dec, 'enc', resp, x.id) : '') + (i === 3 && x.id === R.prochaine ? reuCours() : '') + pts.map(reuPt).join(''); return '<div class="bloc"><h3>' + reuTitreRub(i) + '</h3>' + (c || '<p class="petit">' + (i === 4 ? 'Tour de table en fin de réunion.' : 'Aucun point pour le moment.') + '</p>') + '</div>'; }).join('') +
      (rep.length ? '<div class="bloc"><h3>Reportés à la réunion suivante</h3>' + rep.map(reuPt).join('') + '</div>' : '') +
      '<div class="btns"><button class="btn contour" data-act="rxpoint" data-id="' + x.id + '">' + (resp ? 'Ajouter un point' : 'Proposer un point') + '</button>' + (resp ? '<button class="btn contour" data-act="rxodj" data-id="' + x.id + '">Envoyer l\'ordre du jour</button><button class="btn contour" data-act="rxvoir" data-m="feuille" data-id="' + x.id + '">Feuille d\'émargement</button><button class="btn principal" data-act="rxvoir" data-m="seance" data-id="' + x.id + '">Démarrer la réunion</button>' : '') + '</div>';
  }

  /* ---------- v1.25 : étapes de la réunion, préparation, demande de points, horaires ---------- */
  function reuEtapes(x) {
    if (x.type !== 'enc') return '';
    const R = RD(), h = x.horaires || {}, fin = x.statut === 'Terminée', pts = R.points.filter(p => p.rid === x.id);
    const parti = !!h.debut || fin;
    const E = [['Préparer', parti || !!x.odj || pts.some(p => p.etat === 'Retenu')], ['Points des encadrants', parti || (!!x.demande && (x.jusqua < auj() || !!x.odj))], ['Émargement', x.feuille === 'Close' || x.feuille === 'Attente secrétaire' || (x.nb || (x.signes || []).length) > 0],
      ['Réunion', fin || !!h.fin], ['Compte rendu', !!x.aPdfC]];
    const cur = E.findIndex(e => !e[1]);
    return '<ol class="etapes rx-et" aria-label="Étapes de la réunion">' + E.map((e, i) => '<li><span class="etape' + (e[1] ? ' fait' : i === cur ? ' on' : '') + '"><span class="etape-n">' + (e[1] ? '✓' : i + 1) + '</span><span>' + e[0] + '</span></span></li>').join('') + '</ol>';
  }
  function reuBlocPrep(x) {
    const R = RD(), enc = R.encadrants || [], auteurs = new Set(R.points.filter(p => p.rid === x.id && p.uid !== R.moi.uid).map(p => p.uid));
    const remp = x.remp ? esc(x.remp) + (x.rempIci ? ' (pour cette réunion)' : ' (remplaçant permanent)') : 'Personne';
    return '<div class="bloc rx-prep"><h3>Préparation</h3>' +
      '<div class="env-l"><span>Points des encadrants<small class="petit" style="display:block;font-weight:400">' + (x.demande ? 'Demandés le ' + aDateC(x.demande) + ', réponses avant le ' + aDateC(x.jusqua) + ' · ' + auteurs.size + ' / ' + Math.max(enc.length - 1, 0) + ' ont proposé' : 'Pas encore demandés') + '</small></span>' +
        '<button class="btn ' + (x.demande ? 'contour' : 'principal') + '" data-act="rxdemander" data-id="' + x.id + '">' + (x.demande ? 'Relancer' : 'Demander') + '</button></div>' +
      (R.moi.resp ? '<div class="env-l"><span>Remplaçant si tu es absent<small class="petit" style="display:block;font-weight:400">' + remp + '</small></span><button class="btn contour" data-act="rxremp" data-id="' + x.id + '">Choisir</button></div>' : '<div class="info">🤝 Tu mènes cette réunion à la place d\'Alexis.</div>') +
      '<div class="env-l"><span>Ordre du jour aux encadrants<small class="petit" style="display:block;font-weight:400">' + (x.odj ? 'Envoyé le ' + aDateC(x.odj) : 'Pas encore envoyé') + '</small></span><button class="btn contour" data-act="rxodj" data-id="' + x.id + '">' + (x.odj ? 'Renvoyer' : 'Envoyer') + '</button></div></div>';
  }
  function reuBlocDemande(x) {
    if (!x.demande || x.statut === 'Terminée') return '';
    const mine = RD().points.filter(p => p.rid === x.id && p.uid === RD().moi.uid).length;
    return '<div class="bloc ' + (mine ? 'env-ok' : 'env-att') + '"><h3>' + (mine ? 'Merci, ' + mine + ' point(s) proposé(s)' : 'Alexis demande tes points') + '</h3><p class="petit">' + (x.message ? '« ' + esc(x.message) + ' » · ' : '') + 'Réponses avant le ' + aDateC(x.jusqua) + '.</p>' +
      '<div class="btns"><button class="btn principal" data-act="rxpoint" data-id="' + x.id + '">Proposer un point</button></div></div>';
  }
  function reuChrono(x) {
    const h = x.horaires || {};
    if (!h.debut) return '<div class="bloc rx-chrono"><div class="bloc-tete"><h3>Séance</h3><button class="btn principal" data-act="rxhoraire" data-q="debut" data-id="' + x.id + '">Commencer la réunion</button></div><p class="petit">L\'heure de début, celle de chaque partie et de fin sont notées toutes seules et reprises dans le compte rendu.</p></div>';
    const m = (() => { const p = h.debut.split(':').map(Number), d = new Date(); return Math.max(0, d.getHours() * 60 + d.getMinutes() - p[0] * 60 - p[1]); })();
    return '<div class="bloc rx-chrono on"><div class="bloc-tete"><h3>Séance commencée à ' + esc(h.debut) + '</h3><span class="statut attente">' + Math.floor(m / 60) + ' h ' + pad(m % 60) + '</span></div><p class="petit">Touche « Commencer cette partie » au début de chaque partie. Les points et décisions ajoutés maintenant sont marqués « en séance ».</p></div>';
  }

  /* ---------- Pendant la réunion, puis compte rendu ---------- */
  const reuNotes = x => Object.assign({}, x.notes, S.reuNotes && S.reuNotes[x.id]); // l'appareil ne garde que les rubriques modifiées ici, pas encore arrivées dans le Sheet
  function reuVueSeance(x) {
    const R = RD(), resp = respX(x), fin = x.statut === 'Terminée', n = reuNotes(x), pres = (x.signes || []).filter(s => s.cat === 'enc').length || x.nb || 0;
    return reuRetour + reuEtapes(x) + (resp && !fin ? reuChrono(x) : '') + '<div class="bloc"><div class="aso-gros" style="font-size:22px">' + reuLong(x.date) + '</div><div class="petit">' + (pres ? pres + ' présent' + (pres > 1 ? 's' : '') + ', d\'après la feuille d\'émargement' : 'Personne n\'a encore signé la feuille') + '</div><div class="btns">' + (x.aPdfC ? '<button class="btn principal" data-act="rxpdf" data-q="cr" data-id="' + x.id + '">Compte rendu PDF</button>' : '') + (resp ? '<button class="btn contour" data-act="rxvoir" data-m="feuille" data-id="' + x.id + '">Feuille d\'émargement</button>' : '') + '</div></div>' +
      R.rubriques.map((t, i) => { const pts = reuPoints(x, i), dec = R.decisions.filter(d => d.rid === x.id && d.rub === i), av = i === 0 ? dcSuivi(R.decisions, x) : [];
        const hr = ((x.horaires || {}).rubs || {})[i];
        return '<div class="bloc rx-rub' + ((x.horaires || {}).cours === i && !(x.horaires || {}).fin ? ' en-cours' : '') + '"><div class="bloc-tete"><h3>' + (fin && i === 3 ? '4. Cours à venir' : reuTitreRub(i)) + '</h3>' + (hr ? '<span class="statut valide">' + esc(hr) + '</span>' : resp && !fin && (x.horaires || {}).debut ? '<button class="btn lien" data-act="rxhoraire" data-q="rub" data-r="' + i + '" data-id="' + x.id + '">Commencer cette partie</button>' : '') + '</div><div>' + (i === 0 ? dcBlocSuivi(av, 'enc', resp && !fin, x.id) : '') + (i === 3 && !fin && x.id === R.prochaine ? reuCours() : '') + pts.map(reuPt).join('') + (dec.length ? '<h4 class="ev-h">Décisions</h4>' + dec.map(reuLigneDec).join('') : '') + (resp ? '<button class="btn lien" data-act="rxdecnv" data-r="' + i + '" data-id="' + x.id + '">＋ Noter une décision</button>' : '') + '</div><div>' +
          (resp ? '<div class="champ" style="margin-top:10px"><label for="rxn' + i + '">Ce qu\'on a dit</label><textarea id="rxn' + i + '" data-rxn="' + i + '" data-id="' + x.id + '" maxlength="4000" placeholder="Quelques lignes suffisent">' + esc(n[i] || '') + '</textarea></div>' : '<p>' + (n[i] ? esc(n[i]).replace(/\n/g, '<br>') : '<span class="petit">Rien à signaler.</span>') + '</p>') +
          '</div></div>'; }).join('') +
      (resp ? '<div class="btns"><button class="btn principal" data-act="rxfin" data-id="' + x.id + '">' + (fin ? 'Mettre à jour le compte rendu' : 'Terminer et faire le compte rendu') + '</button></div><p class="petit">Tes notes s\'enregistrent toutes seules et suivent sur tes autres appareils. Ne cite pas un JSP pour un sujet personnel : tous les encadrants lisent le compte rendu.</p>' : '');
  }
  let rxMin = null;
  function reuSaisie(el) { // frappe dans une note : gardée tout de suite sur l'appareil, envoyée après une pause
    const id = el.dataset.id; S.reuNotes = S.reuNotes || {}; S.reuNotes[id] = S.reuNotes[id] || {}; S.reuNotes[id][el.dataset.rxn] = el.value; S.reuSale = id; sauverBientot();
    clearTimeout(rxMin); rxMin = setTimeout(() => reuEnvoyerNotes(id), 2000);
  }
  function reuEnvoyerNotes(id) {
    clearTimeout(rxMin); if (!S.reuNotes || !S.reuNotes[id] || !S.code) return; if (S.reuSale === id) delete S.reuSale;
    S.outbox = S.outbox.filter(o => !(o.action === 'reu.notes' && o.donnees.id === id && !enVol.has(o.cle)));
    S.outbox.push({ cle: uuid(), action: 'reu.notes', donnees: { id: id, notes: Object.assign({}, S.reuNotes[id]) }, libelle: 'Notes de réunion', module: 'asso', meta: null, cree: new Date().toISOString() });
    sauver(); majEtat(); traiterFile();
  }

  /** Notes bien arrivées dans le Sheet et rien de plus récent : la copie de l'appareil n'est plus utile. */
  function reuNotesRecues(op) {
    if (op.action === 'reu.creer' && op.donnees.x.type !== 'enc' && AD() && S.asoVue === 'reunions' && !S.asoOuvre) { // réunion créée : on ouvre tout de suite son ordre du jour
      const y = op.donnees.x, k = (AD().reunions || []).filter(z => z.type === y.type && z.date === y.date).sort((a, b) => b.id.localeCompare(a.id))[0]; if (k) { S.asoOuvre = { m: 'odj', id: k.id }; window.scrollTo(0, 0); }
    }
    if (/^reu\.(notes|terminer)$/.test(op.action) && S.reuNotes && S.reuSale !== op.donnees.id && !S.outbox.some(o => o !== op && o.action === 'reu.notes' && o.donnees.id === op.donnees.id)) delete S.reuNotes[op.donnees.id]; }
  /** Écran d'une réunion ouvert : on relit les réunions toutes les 12 s, pour suivre ce qui est écrit sur le PC, la tablette ou le téléphone. */
  let reuLit = false;
  async function reuSuivre() {
    const vu = (S.espaceEnc === 'reu' && S.dataR) || (S.espaceEnc === 'ag' && S.dataAg) || ((S.espaceEnc === 'asso' || S.mode === 'asso') && S.dataA && S.asoVue === 'reunions');
    if (reuLit || !vu || !S.code || S.em && S.em.verrou || apercuU || enCours || S.outbox.length || S.reuSale || document.visibilityState !== 'visible' || !navigator.onLine) return;
    reuLit = true; const code = S.code;
    try {
      const r = await appel('reu.sync', null, 'asso');
      if (!r.ok || S.code !== code || S.outbox.length || S.reuSale || S.em && S.em.verrou) return;
      const av = JSON.stringify([S.dataR || null, S.dataA ? S.dataA.reunions || null : null, S.dataAg || null, S.dataConf || null]);
      if (r.reu) S.dataR = r.reu; if (S.dataA && r.reunions) S.dataA.reunions = r.reunions; if (r.ag) S.dataAg = r.ag; if (r.confie) S.dataConf = r.confie;
      if (JSON.stringify([S.dataR || null, S.dataA ? S.dataA.reunions || null : null, S.dataAg || null, S.dataConf || null]) !== av) { sauver(); rendreFond(); }
    } catch (e) { } finally { reuLit = false; }
  }
  setInterval(reuSuivre, 12000);
  setTimeout(() => { if (S.reuSale) reuEnvoyerNotes(S.reuSale); }, 6000);

  /* ---------- Réunions de l'association (onglet de l'espace Asso) ---------- */
  function asoVueReunions() {
    const o = S.asoOuvre, L = AD().reunions || []; if (o && (o.m === 'feuille' || o.m === 'odj' || o.m === 'pv' || o.m === 'rep')) { const x = L.find(k => k.id === o.id); if (x) return o.m === 'odj' ? reuVueOdj(x) : o.m === 'pv' ? reuVuePv(x) : o.m === 'rep' && x.type === 'ag' ? reuVueRep(x) : reuVueFeuille(x); S.asoOuvre = null; }
    return emBandeau() + '<div class="bloc"><h3>Assemblées et bureau</h3>' + (L.map(x => aLigne(esc(x.titre || (x.type === 'ag' ? 'Assemblée générale' : 'Réunion du bureau')), reuLong(x.date) + ' à ' + esc(x.heure) + ' · ' + reuNbPts(x), reuBadgeF(x), 'rxvoir', ' data-m="odj" data-id="' + x.id + '"')).join('') || '<p class="petit">Aucune réunion pour le moment.' + (aPres() ? ' Choisis la date, puis écris l\'ordre du jour et le détail de chaque point.' : '') + '</p>') + (aPres() ? '<div class="btns"><button class="btn principal" data-act="rxcreer" data-t="ag">Préparer une assemblée générale</button><button class="btn contour" data-act="rxcreer" data-t="com">Préparer une réunion du bureau</button></div>' : '') + '</div><p class="petit">Statuts : une assemblée par an, convoquée au moins 15 jours avant ; une réunion du bureau par an au moins, convoquée 7 jours avant.</p>';
  }
  const reuNbPts = x => { const n = (x.points || []).length; return n ? n + ' point' + (n > 1 ? 's' : '') + ' à l\'ordre du jour' : 'ordre du jour à préparer'; };
  const reuOdjFige = x => x.feuille === 'Close' || x.feuille === 'Attente secrétaire';
  function reuVueOdj(x) {
    const P = x.points || [], ed = !aTres() && !reuOdjFige(x), pres = aPres();
    return '<button class="btn lien" data-act="asoretour">‹ Réunions</button>' + agEtapes(x, 'odj') + '<div class="bloc"><div class="bloc-tete"><h3>' + esc(x.titre || (x.type === 'ag' ? 'Assemblée générale' : 'Réunion du bureau')) + '</h3>' + reuBadgeF(x) + '</div><div>' + reuLong(x.date) + '</div><div class="petit">' + esc(x.heure) + (x.lieu ? ' · ' + esc(x.lieu) : '') + '</div>' +
      '<div class="btns"><button class="btn contour" data-act="rxvoir" data-m="feuille" data-id="' + x.id + '">Feuille d\'émargement</button><button class="btn contour" data-act="rxvoir" data-m="pv" data-id="' + x.id + '">Votes et procès-verbal</button></div>' + (pres && !reuOdjFige(x) ? '<div class="btns-l"><button class="btn lien" data-act="rxmodif" data-id="' + x.id + '">Modifier la réunion</button>' + ((x.signes || []).length ? '' : '<button class="btn lien" data-act="rxannul" data-id="' + x.id + '">Annuler la réunion</button>') + '</div>' : '') + '</div>' +
      reuBlocConv(x, ed) + (x.type === 'com' ? '<div class="bloc"><div class="bloc-tete"><h3>Suivi des décisions</h3><span class="petit">rempli tout seul</span></div><p class="petit">Décisions du bureau et de l\'assemblée générale. Repris dans le procès-verbal.</p>' + dcBlocSuivi(dcSuivi(AD().decs || [], x), 'bur', aPres() && x.statut !== 'Terminée', x.id) + '</div>' : '') + '<div class="bloc"><h3>Ordre du jour</h3>' + (P.map((p, i) => '<div class="rx-pt"><div class="rx-pt-h"><b>' + (i + 1) + '. ' + esc(p.titre) + '</b>' + (p.vote ? aBadge('attente', 'Vote') : '') + '</div>' + (p.qui ? '<div class="petit">Présenté par : ' + esc(p.qui) + '</div>' : '') + (p.detail ? '<p>' + esc(p.detail).replace(/\n/g, '<br>') + '</p>' : '') +
        (ed ? '<div class="btns-l"><button class="btn lien" data-act="rxagpt" data-id="' + x.id + '" data-p="' + p.id + '">Modifier</button><button class="btn lien" aria-label="Monter le point ' + (i + 1) + '" data-act="rxagmv" data-s="-1" data-id="' + x.id + '" data-p="' + p.id + '"' + (i ? '' : ' disabled') + '>↑ Monter</button><button class="btn lien" aria-label="Descendre le point ' + (i + 1) + '" data-act="rxagmv" data-s="1" data-id="' + x.id + '" data-p="' + p.id + '"' + (i < P.length - 1 ? '' : ' disabled') + '>↓ Descendre</button></div>' : '') + '</div>').join('') || '<p class="petit">Aucun point pour le moment.</p>') +
      (ed ? '<div class="btns">' + (P.length ? '' : '<button class="btn principal" data-act="rxagmod" data-id="' + x.id + '">Partir d\'un ordre du jour type</button>') + '<button class="btn ' + (P.length ? 'principal' : 'contour') + '" data-act="rxagpt" data-id="' + x.id + '">Ajouter un point</button></div>' : '') + '</div>' + (x.type === 'ag' ? reuBlocProcu(x, ed) : gDecsEnCours().length ? '<div class="bloc"><h3>Décisions à suivre</h3>' + gDecsEnCours().map(gLigneDec).join('') + '</div>' : '') +
      (P.length ? '<div class="bloc"><h3>Documents</h3><div class="btns"><button class="btn contour" data-act="rxagpdf" data-id="' + x.id + '">PDF pour les membres</button><button class="btn contour" data-act="rxagpdf" data-d="1" data-id="' + x.id + '">PDF avec les détails</button></div><p class="petit">Le PDF pour les membres montre les titres, qui présente et les votes, sans les détails.</p></div>' : '') +
      (x.type === 'ag' && ed ? '<p class="petit">Un sujet absent de l\'ordre du jour envoyé avec la convocation ne peut pas être voté valablement. Écris-les tous avant l\'envoi.</p>' : '');
  }
  /* ---------- Convocation, procurations, votes, procès-verbal ---------- */
  function reuBlocConv(x, ed) {
    const a = auj(), tard = x.conv ? x.conv > x.limite : a > x.limite && x.date >= a;
    if (!x.limite) return '';
    return '<div class="bloc"><div class="bloc-tete"><h3>Convocation</h3>' + (x.conv ? aBadge(tard ? 'alerte-b' : 'valide', 'Le ' + aDateC(x.conv)) : x.date >= a ? aBadge(tard ? 'alerte-b' : 'revoir', tard ? 'En retard' : 'À envoyer') : '') + '</div>' +
      '<p>' + (x.conv ? 'Envoyée le ' + aDateC(x.conv) + '. ' + (tard ? 'Le délai de ' + x.delai + ' jours n\'est pas respecté.' : '') : 'À envoyer au plus tard le <b>' + aDateC(x.limite) + '</b>, soit ' + x.delai + ' jours avant.') + (tard ? (x.type === 'ag' ? ' <b class="aso-manque">Décale l\'assemblée, sinon ses votes peuvent être contestés.</b>' : ' Possible seulement si tout le bureau est d\'accord.') : '') + '</p>' +
      (x.conv && ed ? '<p class="petit">Un sujet ajouté après l\'envoi ne peut pas être voté.</p>' : '') +
      ((x.points || []).length ? '<div class="btns"><button class="btn contour" data-act="rxconvpdf" data-id="' + x.id + '">Convocation PDF</button>' + (ed && x.date >= a ? '<button class="btn ' + (x.conv ? 'contour' : 'principal') + '" data-act="rxconv" data-id="' + x.id + '">' + (x.conv ? 'Renvoyer ou corriger la date' : 'Envoyer la convocation') + '</button>' : '') + '</div>' : '<p class="petit">Écris d\'abord l\'ordre du jour.</p>') + '</div>';
  }
  function reuBlocProcu(x, ed) {
    return '<div class="bloc"><h3>Procurations</h3>' + ((x.procus || []).map(p => aLigne(esc(p.nomDe), 'représenté par ' + esc(p.nomA) + ((x.votants || {}).presents ? p.valable ? ' · compte pour le vote' : ' · ne compte pas : ' + esc(p.nomA) + ' n\'a pas signé, ou ' + esc(p.nomDe) + ' est présent' : ''), '', ed ? 'rxprocusup' : '', ' data-id="' + x.id + '" data-p="' + esc(p.de) + '" data-v="' + esc(p.nomDe) + '"')).join('') || '<p class="petit">Aucune procuration. Un membre votant peut en porter 2 au maximum.</p>') + (ed ? '<div class="btns"><button class="btn contour" data-act="rxprocu" data-id="' + x.id + '">Ajouter une procuration</button></div>' : '') + '</div>';
  }
  const reuVoix = p => p.voix ? p.voix.p + ' pour, ' + p.voix.c + ' contre, ' + p.voix.a + ' abstention' + (p.voix.a > 1 ? 's' : '') + (p.voix.secret ? ' · bulletin secret' : '') + (p.voix.pres ? ' · président : ' + p.voix.pres.toLowerCase() : '') : '';
  function reuVuePv(x) {
    const P = x.points || [], pv = x.peutPv, vote = !aTres() && (x.date <= auj() || AD().test), V = x.votants || {}, manque = P.filter(p => p.vote && !p.res).length;
    return '<button class="btn lien" data-act="rxvoir" data-m="odj" data-id="' + x.id + '">‹ La réunion</button>' + agEtapes(x, 'pv') + '<div class="bloc"><div class="bloc-tete"><h3>Votes et procès-verbal</h3>' + (x.pvLe ? aBadge('valide', 'PV du ' + aDateC(x.pvLe)) : '') + '</div><div>' + esc(x.nom) + '</div><div class="petit">' + (V.presents ? V.presents + ' votant' + (V.presents > 1 ? 's' : '') + ' présent' + (V.presents > 1 ? 's' : '') + (V.representes ? ' et ' + V.representes + ' par procuration' : '') + ', soit ' + V.voix + ' voix' : 'Personne n\'a encore signé la feuille') + '</div>' +
      '<p class="petit">' + (x.type === 'ag' ? 'Majorité des voix exprimées. À main levée, sauf si un quart des présents demande le bulletin secret.' : 'Il faut au moins 2 présents. Majorité des présents, la voix du président décide en cas d\'égalité. Bulletin secret si un membre le demande.') + '</p>' + (x.date > auj() && !AD().test ? '<p><b>Les votes s\'ouvrent le jour de la réunion.</b></p>' : '') +
      (x.type === 'com' && V.presents === 1 ? '<div class="alerte rouge">Un seul présent : le bureau ne peut pas délibérer.</div>' : '') + '</div>' +
      '<div class="bloc"><div class="bloc-tete"><h3>Séance</h3>' + (pv ? '<button class="btn lien" data-act="rxheures" data-id="' + x.id + '">' + (x.ouv ? 'Modifier' : 'Écrire les heures') + '</button>' : '') + '</div><p>' + (x.ouv ? 'Ouverte à ' + esc(x.ouv) + ', levée à ' + esc(x.lev) : '<span class="petit">Heures pas encore notées.</span>') + '</p></div>' +
      (P.length ? P.map((p, i) => '<div class="bloc"><div class="rx-pt-h"><b>' + (i + 1) + '. ' + esc(p.titre) + '</b>' + (p.res ? aBadge(p.res === 'Adopté' ? 'valide' : 'alerte-b', p.res) : p.vote ? aBadge('attente', 'Vote') : '') + '</div>' + (p.voix ? '<div class="petit">' + reuVoix(p) + '</div>' : '') + (p.delib ? '<p>' + esc(p.delib).replace(/\n/g, '<br>') + '</p>' : '') +
        (AD().decs || []).filter(k => k.pid === p.id).map(gLigneDec).join('') + (vote && (p.vote || p.res) || pv ? '<div class="btns-l">' + (vote && (p.vote || p.res) ? '<button class="btn lien" data-act="rxvote" data-id="' + x.id + '" data-p="' + p.id + '">' + (p.res ? 'Corriger le vote' : 'Saisir le vote') + '</button>' : '') + (pv ? '<button class="btn lien" data-act="rxdelib" data-id="' + x.id + '" data-p="' + p.id + '">' + (p.delib ? 'Modifier le texte' : 'Écrire ce qui a été dit') + '</button><button class="btn lien" data-act="asogdnv" data-r="' + x.id + '" data-p="' + p.id + '">Noter une décision</button>' : '') + '</div>' : '') + '</div>').join('') : '<div class="bloc"><p class="petit">Écris d\'abord l\'ordre du jour.</p></div>') +
      '<div class="bloc"><h3>Procès-verbal</h3>' + (pv ? '<p class="petit">' + (manque ? 'Il manque ' + manque + ' résultat' + (manque > 1 ? 's' : '') + ' de vote.' : !x.ouv ? 'Il manque les heures de la séance.' : 'Imprime-le, faites-le signer par le président et le secrétaire, puis mets-le dans le registre.') + '</p>' : '<p class="petit">Il est écrit par la secrétaire ou le président.</p>') +
      '<div class="btns">' + (x.pvLe ? '<button class="btn ' + (pv ? 'contour' : 'principal') + '" data-act="rxpdf" data-q="pv" data-id="' + x.id + '">Ouvrir le PV</button>' : '') + (pv && P.length ? '<button class="btn principal" data-act="rxpv" data-id="' + x.id + '"' + (manque || !x.ouv ? ' disabled' : '') + '>' + (x.pvLe ? 'Refaire le PV' : 'Créer le PV en PDF') + '</button>' : '') + '</div></div>' + agBlocPublier(x);
  }
  function rxPanPoint(x, p) {
    p = p || { titre: '', detail: '', qui: '', vote: false };
    asoPan(p.id ? 'Modifier le point' : 'Ajouter un point', aChamp('Titre', '<input name="titre" maxlength="150" value="' + esc(p.titre) + '" placeholder="Ce que les membres liront">') + aChamp('Détail', '<textarea name="detail" maxlength="4000" style="min-height:200px" placeholder="Ce que tu veux dire, chiffres, proposition à voter…">' + esc(p.detail) + '</textarea>') + aChamp('Présenté par (facultatif)', '<input name="qui" maxlength="60" value="' + esc(p.qui) + '">') +
      '<div class="champ large cases"><label><input type="checkbox" name="vote"' + (p.vote ? ' checked' : '') + '> Soumis au vote</label></div>' + aErr + aBoutons('rxagptok', 'Enregistrer', ' data-id="' + x.id + '" data-p="' + (p.id || '') + '"') + (p.id ? '<div class="champ large"><button type="button" class="btn lien" data-act="rxagsup" data-id="' + x.id + '" data-p="' + p.id + '">Supprimer ce point</button></div>' : ''));
  }
  const reuBadgeF = x => x.feuille === 'Close' ? aBadge('valide', 'Signée') : x.feuille === 'Attente secrétaire' ? aBadge('revoir', 'À signer') : x.feuille === 'Ouverte' ? aBadge('attente', 'Ouverte') : '';

  /* ---------- Feuille d'une réunion ---------- */
  function reuVueFeuille(x) {
    const s = x.signes || [], resp = reuResp(), n = c => s.filter(k => k.cat === c).length, att = x.feuille === 'Attente secrétaire', clos = x.feuille === 'Close', enc = x.type === 'enc';
    const L = { enc: enc ? 'Encadrants' : x.type === 'ag' ? 'Membres votants' : 'Bureau', jsp: 'JSP', inv: 'Invités' };
    return (enc ? '<button class="btn lien" data-act="rxvoir" data-m="' + (x.statut === 'Terminée' ? 'seance' : 'prep') + '" data-id="' + x.id + '">‹ La réunion</button>' : '<button class="btn lien" data-act="rxvoir" data-m="odj" data-id="' + x.id + '">‹ La réunion</button>' + agEtapes(x, 'feuille')) +
      '<div class="bloc"><div class="bloc-tete"><h3>Feuille d\'émargement</h3>' + reuBadgeF(x) + '</div><div>' + esc(x.nom) + '</div><div class="petit">' + (enc ? 'Encadrants uniquement' : x.type === 'ag' ? 'Encadrants, bureau, JSP et invités' : 'Bureau et invités') + '</div>' +
      (clos ? '<p>Signée par ' + (enc ? 'le responsable de la section (ou son remplaçant)' : 'le président') + ' et ' + esc(x.second) + '. Elle ne se modifie plus.</p><div class="btns"><button class="btn principal" data-act="rxpdf" data-q="feuille" data-id="' + x.id + '">Ouvrir le PDF</button></div>' :
        att ? '<p>' + (AD() && aSecr() ? 'Il manque ta signature.' : 'Il manque la signature de ' + esc(x.second) + '.') + '</p>' + (AD() && aSecr() ? '<div class="btns"><button class="btn principal" data-act="rxsigner2" data-id="' + x.id + '">Signer la feuille</button></div>' : '') :
          resp ? '<p class="petit">La tablette se verrouille sur la feuille et ton compte y est fermé. Pour en sortir : le cadenas, puis ton code' + (enc && x.remp ? ' ou celui de ' + esc(prenomInitiale(x.remp)) + ' (remplaçant)' : enc && RD() && !RD().moi.resp ? ' ou celui d\'Alexis' : '') + '.</p><div class="btns"><button class="btn principal" data-act="rxverrou" data-id="' + x.id + '">Verrouiller et présenter</button>' + (s.length ? '<button class="btn contour" data-act="rxclore" data-id="' + x.id + '">Clore et signer</button>' : '') + '</div>' + '' : '<p class="petit">La feuille n\'est pas encore close.</p>') + '</div>' +
      (resp && s.length ? ['enc', 'jsp', 'inv'].filter(n).map(c => '<div class="bloc"><h3>' + L[c] + ' (' + n(c) + ')</h3>' + s.filter(k => k.cat === c).map(k => aLigne(esc(k.nom), esc(k.qual) + ' · signé à ' + k.h, '', x.feuille === 'Ouverte' ? 'rxsig' : '', ' data-id="' + k.id + '" data-v="' + esc(k.nom) + '"')).join('') + '</div>').join('') : '');
  }

  /* ---------- Cadre de signature ---------- */
  const emCadre = (id, lib) => '<div class="em-cadre"><canvas id="' + id + '" width="900" height="330" role="img" aria-label="' + lib + '"></canvas></div>';
  function emBrancher(id) {
    const c = document.getElementById(id); if (!c) return null; const g = c.getContext('2d'); let t = null; c.longueur = 0;
    g.lineWidth = 5; g.lineCap = g.lineJoin = 'round'; g.strokeStyle = '#111827';
    const pt = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * c.width, (e.clientY - r.top) / r.height * c.height]; };
    c.addEventListener('pointerdown', e => { e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch (x) { } t = pt(e); g.beginPath(); g.arc(t[0], t[1], 2.5, 0, 7); g.fillStyle = '#111827'; g.fill(); });
    c.addEventListener('pointermove', e => { if (!t) return; e.preventDefault(); const p = pt(e); g.beginPath(); g.moveTo(t[0], t[1]); g.lineTo(p[0], p[1]); g.stroke(); c.longueur += Math.hypot(p[0] - t[0], p[1] - t[1]); t = p; });
    ['pointerup', 'pointercancel'].forEach(k => c.addEventListener(k, () => { t = null; }));
    return c;
  }
  const emEffacer = id => { const c = document.getElementById(id); if (c) { c.getContext('2d').clearRect(0, 0, c.width, c.height); c.longueur = 0; } };
  /** Image légère de la signature, ou '' si le cadre est (presque) vide. */
  function emImage(id) {
    const c = document.getElementById(id); if (!c || c.longueur < 60) return '';
    const o = document.createElement('canvas'); o.width = 360; o.height = 132; const g = o.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 360, 132); g.drawImage(c, 0, 0, 360, 132); return o.toDataURL('image/png');
  }

  /* ---------- Tablette verrouillée ---------- */
  let emU = { e: 'liste', g: 0 }, emCode = '', emBloque = 0, emRates = 0, emEnvoi = false;
  function emPreparer(F) {
    const anc = S.em && S.em.rid === F.rid ? S.em : null, signes = {}, inv = [];
    F.signes.forEach(s => { if (s.cat === 'inv') inv.push({ nom: s.nom, qual: s.qual, h: s.h }); else signes[s.cat + ':' + s.pid] = s.h; });
    const file = anc ? anc.file : []; file.forEach(s => { if (s.cat === 'inv') inv.push({ nom: s.nom, qual: s.qual, h: s.h }); else signes[s.cat + ':' + s.pid] = s.h; });
    return { jeton: F.jeton, rid: F.rid, type: F.inv ? 'asso' : 'enc', titre: F.titre, sous: F.sous, inv: F.inv, groupes: F.groupes, signes: signes, invites: inv, file: file, refus: anc ? anc.refus || [] : [], verrou: true };
  }
  async function emVerrouiller(id) {
    const soiree = S.soiree && S.soiree.onglets && S.soiree.onglets.some(o => !o.archive);
    if (S.reuSale) reuEnvoyerNotes(S.reuSale);
    for (let i = 0; i < 40 && (S.outbox.length || enCours) && navigator.onLine; i++) await new Promise(ok => setTimeout(ok, 300));
    if (S.outbox.length) return toast('Des envois sont encore en attente. Attends qu\'ils soient partis avant de verrouiller.', true);
    if (soiree) return toast('Une soirée est en cours de saisie sur cet appareil : archive-la d\'abord, sinon elle serait perdue.', true);
    if (S.em && S.em.file.length && S.em.rid !== id) return toast('Des signatures d\'une autre feuille ne sont pas encore parties.', true);
    if (asoOccupe) return; asoOccupe = true; toast('Ouverture de la feuille…');
    try {
      const r = await appel('emarge.ouvrir', { cle: uuid(), id: id }, 'asso'); if (!r.ok) return toast(r.erreur, true);
      const em = emPreparer(r.feuille);
      S = { outbox: [], refus: [], filtres: S.filtres, em: em }; // plus aucun code ni aucune donnée sur l'appareil
      clearTimeout(rxMin); emU = { e: 'liste', g: 0 }; emCode = ''; fermerPanneau(); sauver(); rendre(); window.scrollTo(0, 0);
      try { document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(() => { }); } catch (e) { }
    } catch (e) { toast(e.message + ' Il faut du réseau pour ouvrir la feuille.', true); } finally { asoOccupe = false; }
  }
  async function emEnvoyer() {
    if (emEnvoi || !S.em || !S.em.file.length || !navigator.onLine) return; emEnvoi = true;
    try {
      while (S.em && S.em.file.length) {
        const s = S.em.file[0], r = await appel('emarge.signer', { jeton: S.em.jeton, sid: s.sid, cat: s.cat, pid: s.pid, nom: s.nom, qual: s.qual, png: s.png, t: s.t }, 'asso');
        if (!r.ok && /occupé/i.test(r.erreur || '')) break;
        S.em.file.shift(); if (!r.ok) S.em.refus.push(s.nom + ' : ' + r.erreur); sauver();
      }
    } catch (e) { } finally { emEnvoi = false; const p = document.getElementById('emPied'); if (p) p.innerHTML = emPied(); }
  }
  setInterval(() => { if (S.em && S.em.file.length) emEnvoyer(); }, 15000);
  window.addEventListener('online', () => emEnvoyer());
  function emPied() {
    const E = S.em, t = E.groupes.map(g => g.l.filter(p => E.signes[g.cat + ':' + p.id]).length + ' sur ' + g.l.length + ' (' + g.lib.toLowerCase().replace('jsp', 'JSP') + ')'); if (E.inv) t.push(E.invites.length + ' invité' + (E.invites.length > 1 ? 's' : ''));
    return 'Ont signé : ' + t.join(', ') + '.' + (E.file.length ? ' ⏳ ' + E.file.length + ' signature(s) gardée(s) ici, envoi au retour du réseau.' : '') + (E.refus.length ? '<br>⚠️ À voir avec le responsable : ' + E.refus.map(esc).join(' ; ') : '');
  }
  function rendreEm() {
    const E = S.em, U = emU; let c = '';
    if (U.e === 'liste') {
      const G = E.groupes.concat(E.inv ? [{ cat: 'inv', lib: 'Invités', l: [] }] : []), g = G[U.g] || G[0];
      const b = (nom, det, h, act, extra) => '<button class="em-nom' + (h ? ' ok' : '') + '" data-act="' + act + '"' + (extra || '') + (h ? ' disabled' : '') + '><span><b>' + esc(nom) + '</b>' + (det ? '<small>' + esc(det) + '</small>' : '') + '</span><i>' + (h ? 'Signé à ' + h : act === 'rxemajout' ? '＋' : 'Signer') + '</i></button>';
      c = '<div class="em-tete"><h2>Touche ton nom pour signer</h2>' + (G.length > 1 ? '<div class="filtres" role="group">' + G.map((k, i) => '<button class="puce' + (k === g ? ' actif' : '') + '" aria-pressed="' + (k === g) + '" data-act="rxemg" data-i="' + i + '">' + esc(k.lib) + '</button>').join('') + '</div>' : '') + '</div><div class="em-grille">' +
        (g.cat === 'inv' ? E.invites.map(p => b(p.nom, p.qual, p.h, 'rx')).join('') + b('Ajouter mon nom', 'Parent, élu, pompier…', '', 'rxemajout') : g.l.map(p => b(p.nom, p.qual === 'Encadrant' || p.qual === 'JSP' ? '' : p.qual, E.signes[g.cat + ':' + p.id], 'rxemnom', ' data-c="' + g.cat + '" data-id="' + esc(p.id) + '"')).join('')) + '</div><p class="petit" id="emPied">' + emPied() + '</p>';
    } else if (U.e === 'invite') {
      c = '<form id="fAso" class="bloc em-carte champs" onsubmit="return false"><h2 class="champ large" style="margin:0">Je suis invité</h2>' + aChamp('Prénom', '<input name="prenom" maxlength="40" autocomplete="off">', false) + aChamp('Nom', '<input name="nom" maxlength="40" autocomplete="off">', false) + aChamp('Qualité', '<select name="qual" data-act-change="rxqual">' + options(['Parent', 'Élu', 'Sapeur-pompier', 'Autre'], '', '— Choisir —') + '</select>') + '<div class="champ large" id="rxAutre" hidden><label>Précise ta qualité</label><input name="autre" maxlength="60" autocomplete="off"></div>' + aErr + '<div class="champ large"><div class="btns"><button type="button" class="btn contour" data-act="rxemliste">Annuler</button><button type="button" class="btn principal" data-act="rxeminvok">Continuer et signer</button></div></div></form>';
    } else if (U.e === 'signer') {
      c = '<div class="em-signer"><h2>' + esc(U.p.nom) + (U.p.cat === 'inv' ? ', ' + esc(U.p.qual.toLowerCase()) : '') + '</h2><p>Signe avec le doigt dans le cadre. Tu confirmes ta présence à cette réunion.</p>' + emCadre('emC', 'Cadre de signature') + '<div class="btns"><button class="btn contour" data-act="rxemliste">Ce n\'est pas moi</button><button class="btn contour" data-act="rxemvider">Recommencer</button><button class="btn principal" data-act="rxemok">Valider ma signature</button></div></div>';
    } else if (U.e === 'code') {
      c = '<form id="fAso" class="bloc em-carte" onsubmit="return false"><h2 style="margin:0 0 10px">Réservé au responsable</h2>' + aChamp('Code personnel', '<input name="code" type="password" autocomplete="off" autocapitalize="characters">') + '<p class="petit">Il faut du réseau pour vérifier le code.</p>' + aErr + '<div class="btns"><button type="button" class="btn contour" data-act="rxemliste">Revenir à la feuille</button><button type="button" class="btn principal" data-act="rxemcode">Déverrouiller</button></div></form>';
    } else {
      c = '<div class="bloc em-carte"><h2 style="margin:0 0 6px">Tablette déverrouillée</h2><p class="petit">' + emPied() + '</p><div class="btns" style="display:grid"><button class="btn principal" data-act="rxemsortir" data-m="clore">Terminer et signer à deux</button><button class="btn contour" data-act="rxemsortir" data-m="pause">Utiliser l\'appli, la feuille reste en pause</button><button class="btn contour" data-act="rxemliste">Reverrouiller sur la feuille</button></div></div>';
    }
    app.innerHTML = '<div class="em"><header class="em-haut"><div><h1>' + esc(E.titre) + ' : feuille d\'émargement</h1><div>' + esc(Maj(E.sous)) + '</div></div>' + (U.e === 'liste' ? '<button data-act="rxemcad" aria-label="Déverrouiller, réservé au responsable">🔒</button>' : '') + '</header><main class="em-corps">' + c + '</main></div>';
    if (U.e === 'signer') emBrancher('emC'); if (U.e === 'code') { const i = document.querySelector('#fAso input'); if (i) i.focus(); }
  }

  /* ---------- Clôture : deux signatures ---------- */
  function reuPanClore(x) {
    const l = (x.signes || []).filter(s => s.cat === 'enc' && !(RD() && s.pid === RD().moi.uid)), asso = x.type !== 'enc', sec = asso && AD() ? AD().membres.comite.find(c => c.fonction === 'Secrétaire') : null;
    ouvrirPanneau('<h2>Clore la feuille</h2><p class="petit">Après la clôture, plus aucune signature ne peut être ajoutée ou retirée.</p><form id="fAso" class="champs" onsubmit="return false" style="margin-top:12px"><div class="champ large"><div class="bloc-tete"><b>' + esc((RD() ? moi().nom : AD().moi.nom)) + ', ' + (asso ? 'président' : 'responsable de la section') + '</b><button type="button" class="btn lien" data-act="rxvider" data-v="emP">Recommencer</button></div>' + emCadre('emP', 'Ta signature') + '</div>' +
      aChamp('Qui signe avec toi ?', '<select name="second" data-act-change="rxsecond">' + (sec ? '<option value="SEC">' + esc(sec.nom) + ', secrétaire</option>' : '<option value="">— Choisir une personne présente —</option>') + l.filter(s => !(sec && s.nom === sec.nom)).map(s => '<option value="' + esc(s.id) + '">' + esc(s.nom) + (asso ? ', secrétaire de séance' : '') + '</option>').join('') + '</select>') +
      (sec ? '<div class="champ large cases" id="rxTard"><label><input type="checkbox" name="tard" data-act-change="rxtard"> ' + esc(sec.nom) + ' signera plus tard avec son code</label></div>' : '') +
      '<div class="champ large" id="rxS2"><div class="bloc-tete"><b>Seconde signature</b><button type="button" class="btn lien" data-act="rxvider" data-v="emS">Recommencer</button></div>' + emCadre('emS', 'Seconde signature') + '</div>' + aErr + aBoutons('rxcloreok', 'Clore et archiver', ' data-id="' + x.id + '"') + '</form>');
    emBrancher('emP'); emBrancher('emS');
  }
  async function reuDirect(el, action, x, lib) { // envoi direct, avec réseau
    if (asoOccupe) return null; asoOccupe = true; const t = el.textContent; el.disabled = true; el.textContent = lib || 'Envoi…';
    x.cle = el.dataset.cle = el.dataset.cle || uuid();
    try { const r = await asoEnvoyer(action, x, x.cle); if (!r.ok) { delete el.dataset.cle; asoErreur(r.erreur); return null; } return r; }
    catch (e) { asoErreur(e.message + ' Rien n\'est perdu : réessaie avec du réseau.'); return null; } finally { asoOccupe = false; el.disabled = false; el.textContent = t; }
  }
  const rxFin = n => { const d = new Date(), y = d.getFullYear(), m = d.getMonth(); if (n === 'mardi') { do d.setDate(d.getDate() + 1); while (d.getDay() !== 2); } else return y + '-' + pad(m + 1) + '-' + pad(new Date(y, m + 1, 0).getDate()); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const rxPanReunion = (x, t) => asoPan(x ? 'Modifier la réunion' : t === 'ag' ? 'Préparer une assemblée générale' : t === 'com' ? 'Préparer une réunion du bureau' : 'Nouvelle réunion', (t !== 'enc' ? aChamp('Titre (facultatif)', '<input name="titre" maxlength="80" value="' + esc(x ? x.titre : '') + '">') : '') + aChamp('Date', '<input type="date" name="date" value="' + (x ? x.date : '') + '">', false) + aChamp('Heure', '<input type="time" name="heure" value="' + (x ? esc(x.heure) : '19:00') + '">', false) + aChamp('Lieu', '<input name="lieu" maxlength="80" value="' + esc(x ? x.lieu : 'Caserne Truchtersheim') + '">') + aErr + aBoutons('rxreuok', 'Enregistrer', ' data-t="' + t + '"' + (x ? ' data-id="' + x.id + '"' : '')));

  async function agirReu(act, el) {
    if (/^rxfr/.test(act) && !(S.em && S.em.verrou)) return agirFrais(act, el);
    const id = el.getAttribute('data-id'), v = el.getAttribute('data-v'), haut = () => { sauver(); rendre(); window.scrollTo(0, 0); }, op = (a, d, lib) => { fermerPanneau(); ajouterOp(a, d, lib, 'asso'); };
    if (S.em && S.em.verrou) {
      const E = S.em, aller = u => { emU = Object.assign({ g: emU.g }, u); rendreEm(); window.scrollTo(0, 0); };
      switch (act) {
        case 'rxemg': emU.g = Number(el.getAttribute('data-i')); rendreEm(); break;
        case 'rxemliste': emCode = ''; aller({ e: 'liste' }); break;
        case 'rxemnom': { const cat = el.getAttribute('data-c'), p = E.groupes.find(g => g.cat === cat).l.find(k => k.id === id); if (p && !E.signes[cat + ':' + id]) aller({ e: 'signer', p: { cat: cat, pid: id, nom: p.nom, qual: p.qual } }); break; }
        case 'rxemajout': aller({ e: 'invite' }); break;
        case 'rxeminvok': { const n = [asoV('prenom'), asoV('nom')], q = asoV('qual') === 'Autre' ? asoV('autre') : asoV('qual'); if (!n[0] || !n[1] || !q) return asoErreur('Remplis le prénom, le nom et la qualité.'); aller({ e: 'signer', p: { cat: 'inv', pid: '', nom: n.join(' '), qual: q } }); break; }
        case 'rxemvider': emEffacer('emC'); break;
        case 'rxemok': { const png = emImage('emC'), p = emU.p; if (!png) return toast('Signe dans le cadre avant de valider.', true); const d = new Date(), h = pad(d.getHours()) + ':' + pad(d.getMinutes());
          E.file.push(Object.assign({ sid: uuid(), png: png, t: Date.now(), h: h }, p)); if (p.cat === 'inv') E.invites.push({ nom: p.nom, qual: p.qual, h: h }); else E.signes[p.cat + ':' + p.pid] = h;
          sauver(); aller({ e: 'liste' }); toast('Merci, ta signature est enregistrée.'); emEnvoyer(); break; }
        case 'rxemcad': aller({ e: 'code' }); break;
        case 'rxemcode': {
          const c = asoV('code').toUpperCase().replace(/[\s-]/g, ''); if (Date.now() < emBloque) return asoErreur('Trop d\'essais. Attends ' + Math.ceil((emBloque - Date.now()) / 1000) + ' secondes.'); if (c.length < 6) return asoErreur('Code trop court.');
          if (asoOccupe) return; asoOccupe = true; el.disabled = true;
          try { const r = await appel('emarge.deverrouiller', { jeton: E.jeton, code: c }, 'asso'); if (r.ok) { emRates = 0; emCode = c; aller({ e: 'menu' }); } else { if (++emRates >= 5) { emBloque = Date.now() + 60000; emRates = 0; } asoErreur(r.erreur); } } catch (e) { asoErreur(e.message + ' Les signatures restent gardées sur la tablette.'); } finally { asoOccupe = false; el.disabled = false; } break; }
        case 'rxemsortir': {
          if (!emCode) return aller({ e: 'code' }); const m = el.getAttribute('data-m'); await emEnvoyer();
          if (m === 'clore' && E.file.length) return toast('Des signatures ne sont pas encore parties. Attends le réseau avant de clore.', true);
          el.disabled = true; const err = await connexion(emCode); if (err) { el.disabled = false; return toast(err, true); }
          emCode = ''; S.em.verrou = false; emU = { e: 'liste', g: 0 }; sauver(); try { document.fullscreenElement && document.exitFullscreen(); } catch (e) { }
          toast('Ouverture…'); await assoSync(); const x = reuTrouver(E.rid); if (x) { if (x.type === 'enc') { S.espaceEnc = 'reu'; S.reuO = { m: m === 'clore' ? 'feuille' : 'seance', id: x.id }; } else { S.espaceEnc = 'asso'; S.asoVue = 'reunions'; S.asoOuvre = { m: 'feuille', id: x.id }; } }
          haut(); if (m === 'clore' && x) reuPanClore(x); break; }
      }
      return;
    }
    switch (act) {
      case 'rxouvrir': S.espaceEnc = 'reu'; S.reuO = null; haut(); break;
      case 'rxsection': S.espaceEnc = 'section'; vue = S.vue = 'accueil'; haut(); break;
      case 'rxretour': S.reuO = null; haut(); break;
      case 'rxvoir': { const x = reuTrouver(id); if (!x) break; const m = el.getAttribute('data-m'); fermerPanneau(); if (x.type === 'enc') { S.espaceEnc = 'reu'; S.reuO = { m: m, id: id }; } else { S.asoVue = 'reunions'; S.asoOuvre = { m: m === 'odj' || m === 'pv' || m === 'rep' ? m : 'feuille', id: id }; } haut(); break; }
      case 'rxagpt': { const x = reuTrouver(id); rxPanPoint(x, (x.points || []).find(p => p.id === el.getAttribute('data-p'))); break; }
      case 'rxagptok': { if (!asoV('titre')) return asoErreur('Écris le titre du point.'); op('reu.agpoint', { id: id, pid: el.getAttribute('data-p'), x: { titre: asoV('titre'), detail: asoV('detail'), qui: asoV('qui'), vote: !!asoV('vote') } }, 'Ordre du jour : ' + asoV('titre')); break; }
      case 'rxagsup': if (confirm('Supprimer ce point de l\'ordre du jour ?')) op('reu.agsuppr', { id: id, pid: el.getAttribute('data-p') }, 'Point supprimé'); break;
      case 'rxagmod': op('reu.agmodele', { id: id }, 'Ordre du jour type'); break;
      case 'rxagmv': { const x = reuTrouver(id), P = x.points, i = P.findIndex(p => p.id === el.getAttribute('data-p')), j = i + Number(el.getAttribute('data-s')); if (i < 0 || j < 0 || j >= P.length) break;
        const k = P[i]; P[i] = P[j]; P[j] = k; op('reu.agordre', { id: id, ids: P.map(p => p.id) }, 'Ordre des points'); rendre(); break; }
      case 'rxconvpdf': asoLire('reu.convpdf', { id: id }); break;
      case 'rxconv': { const x = reuTrouver(id), ag = x.type === 'ag';
        asoPan('Envoyer la convocation', '<div class="champ large"><button type="button" class="btn principal" style="width:100%" data-act="rxconvmail" data-id="' + id + '">Envoyer par e-mail ' + (ag ? 'aux encadrants' : 'au bureau') + '</button></div>' + (ag ? '<p class="petit champ large" style="margin:0">Les JSP sont membres aussi : donne-leur la convocation en PDF, l\'appli n\'a pas leurs adresses.</p>' : '') + aChamp('Ou : déjà remise ou envoyée le', '<input type="date" name="date" value="' + (x.conv || auj()) + '" max="' + auj() + '">') + aErr + aBoutons('rxconvok', 'Noter cette date', ' data-id="' + id + '"'), 'L\'ordre du jour est joint. Relis-le avant : les sujets à voter doivent tous y être.'); break; }
      case 'rxconvmail': if (confirm('Envoyer maintenant la convocation par e-mail ' + (reuTrouver(id).type === 'ag' ? 'à tous les encadrants' : 'au bureau') + ' ?')) op('reu.convoquer', { id: id, mail: true }, 'Envoi de la convocation'); break;
      case 'rxconvok': if (!asoV('date')) return asoErreur('Choisis la date.'); op('reu.convoquer', { id: id, date: asoV('date') }, 'Date de convocation'); break;
      case 'rxprocu': { const l = AD().membres.adultes || [], s = n => '<select name="' + n + '"><option value="">— Choisir —</option>' + l.map(a => '<option value="' + esc(a.id) + '">' + esc(a.nom) + '</option>').join('') + '</select>';
        asoPan('Ajouter une procuration', aChamp('Membre absent', s('de')) + aChamp('Représenté par', s('a')) + aErr + aBoutons('rxprocuok', 'Enregistrer', ' data-id="' + id + '"'), 'Garde la procuration signée avec la feuille d\'émargement.'); break; }
      case 'rxprocuok': if (!asoV('de') || !asoV('a')) return asoErreur('Choisis les deux personnes.'); if (asoV('de') === asoV('a')) return asoErreur('Choisis deux personnes différentes.'); op('reu.procu', { id: id, de: asoV('de'), a: asoV('a') }, 'Procuration'); break;
      case 'rxprocusup': if (confirm('Retirer la procuration de ' + v + ' ?')) op('reu.procu', { id: id, de: el.getAttribute('data-p'), a: '' }, 'Procuration retirée'); break;
      case 'rxvote': { const x = reuTrouver(id), p = x.points.find(k => k.id === el.getAttribute('data-p')), k = p.voix || { p: '', c: '', a: '' }, n = (nom, lib) => aChamp(lib, '<input name="' + nom + '" inputmode="numeric" autocomplete="off" maxlength="3" placeholder="0" value="' + k[nom] + '">', false), d = ' data-id="' + id + '" data-p="' + p.id + '"';
        asoPan('Vote : ' + esc(p.titre), n('p', 'Pour') + n('c', 'Contre') + n('a', 'Abstentions') + (x.type === 'com' ? aChamp('Vote du président, si égalité', '<select name="pres">' + options(['Pour', 'Contre'], k.pres || '', '—') + '</select>', false) : '') + '<div class="champ large cases"><label><input type="checkbox" name="secret"' + (k.secret ? ' checked' : '') + '> À bulletin secret</label></div>' + aErr + aBoutons('rxvoteok', 'Enregistrer', d) + (p.res ? '<div class="champ large"><button type="button" class="btn lien" data-act="rxvotesup"' + d + '>Effacer ce vote</button></div>' : ''), (x.votants || {}).voix ? x.votants.voix + ' voix possibles.' : ''); break; }
      case 'rxvoteok': { const y = { p: asoV('p'), c: asoV('c'), a: asoV('a'), pres: asoV('pres'), secret: !!asoV('secret') }, V = reuTrouver(id).votants || {}, tot = Number(y.p || 0) + Number(y.c || 0) + Number(y.a || 0); if (![y.p, y.c, y.a].every(k => /^\d{0,3}$/.test(k)) || !tot) return asoErreur('Écris le nombre de voix.'); if (V.presents && tot > V.voix) return asoErreur(tot + ' voix pour ' + V.voix + ' votants : vérifie.'); if (reuTrouver(id).type === 'com' && Number(y.p || 0) === Number(y.c || 0) && Number(y.p || 0) && !y.pres) return asoErreur('Égalité : indique le vote du président.');
        op('reu.agvote', { id: id, pid: el.getAttribute('data-p'), x: y }, 'Vote'); break; }
      case 'rxvotesup': if (confirm('Effacer ce vote ?')) op('reu.agvote', { id: id, pid: el.getAttribute('data-p'), effacer: true }, 'Vote effacé'); break;
      case 'rxdelib': { const p = reuTrouver(id).points.find(k => k.id === el.getAttribute('data-p')); asoPan(esc(p.titre), aChamp('Ce qui a été dit et décidé', '<textarea name="texte" maxlength="6000" style="min-height:240px">' + esc(p.delib) + '</textarea>') + (p.detail && !p.delib ? '<div class="champ large"><button type="button" class="btn lien" data-act="rxreprep" data-id="' + id + '" data-p="' + p.id + '">Partir du texte préparé</button></div>' : '') + aErr + aBoutons('rxdelibok', 'Enregistrer', ' data-id="' + id + '" data-p="' + p.id + '"'), 'Le résultat du vote s\'ajoute tout seul dans le procès-verbal.'); break; }
      case 'rxreprep': document.getElementById('fAso').elements.texte.value = reuTrouver(id).points.find(k => k.id === el.getAttribute('data-p')).detail; break;
      case 'rxdelibok': op('reu.agdelib', { id: id, pid: el.getAttribute('data-p'), texte: asoV('texte') }, 'Texte du procès-verbal'); break;
      case 'rxheures': { const x = reuTrouver(id); asoPan('Heures de la séance', aChamp('Ouverte à', '<input type="time" name="ouv" value="' + esc(x.ouv || x.heure) + '">', false) + aChamp('Levée à', '<input type="time" name="lev" value="' + esc(x.lev || '') + '">', false) + aErr + aBoutons('rxheuresok', 'Enregistrer', ' data-id="' + id + '"')); break; }
      case 'rxheuresok': if (!asoV('ouv') || !asoV('lev')) return asoErreur('Écris les deux heures.'); op('reu.pvheures', { id: id, ouv: asoV('ouv'), lev: asoV('lev') }, 'Heures de la séance'); break;
      case 'rxpv': op('reu.pvfaire', { id: id }, 'Procès-verbal'); break;
      case 'rxagpdf': asoLire('reu.agpdf', { id: id, detail: el.getAttribute('data-d') === '1' }); break;
      case 'rxpoint': asoPan(respRid(id) ? 'Ajouter un point' : 'Proposer un point', aChamp('Rubrique', '<select name="rub"><option value="">— Choisir —</option>' + [1, 2, 3, 4].map(i => '<option value="' + i + '">' + esc(RD().rubriques[i]) + '</option>').join('') + '</select>') + aChamp('Mon point', '<input name="titre" maxlength="120" placeholder="En quelques mots">') + aChamp('Détail (facultatif)', '<textarea name="detail" maxlength="1500"></textarea>') + (RD().moi.resp ? '' : '<div class="champ large cases"><label><input type="checkbox" name="prive"> Visible seulement par Alexis avant la réunion</label></div>') + '<p class="petit champ large" style="margin:0">Ne cite pas un JSP pour un sujet personnel : parles-en directement à Alexis.</p>' + aErr + aBoutons('rxpointok', RD().moi.resp ? 'Ajouter' : 'Envoyer', ' data-id="' + id + '"')); break;
      case 'rxpointok': if (!asoV('rub')) return asoErreur('Choisis une rubrique.'); if (!asoV('titre')) return asoErreur('Écris ton point.'); op('reu.point', { id: id, x: { rub: asoV('rub'), titre: asoV('titre'), detail: asoV('detail'), prive: !!asoV('prive') } }, 'Point : ' + asoV('titre')); break;
      case 'rxpt': { const p = RD().points.find(k => k.id === id); ouvrirPanneau('<h2>' + esc(p.titre) + '</h2><p class="petit">' + esc(p.par) + '</p>' + (p.detail ? '<p>' + esc(p.detail).replace(/\n/g, '<br>') + '</p>' : '') + '<div class="btns">' + (respRid(p.rid) && p.etat !== 'Reporté' ? '<button class="btn contour" data-act="rxetat" data-e="Reporté" data-id="' + id + '">Reporter à la suivante</button>' : '') + (RD().moi.resp && p.etat === 'Reporté' ? '<button class="btn contour" data-act="rxetat" data-e="Retenu" data-id="' + id + '">Remettre à l\'ordre du jour</button>' : '') + '<button class="btn danger" data-act="rxptsup" data-id="' + id + '">Retirer</button></div>'); break; }
      case 'rxptsup': if (confirm('Retirer ce point ?')) op('reu.pointsuppr', { id: id }, 'Point retiré'); break;
      case 'rxetat': op('reu.pointetat', { id: id, etat: el.getAttribute('data-e') }, 'Ordre du jour'); break;
      case 'rxodj': if (confirm('Envoyer l\'ordre du jour aux encadrants ?')) op('reu.odj', { id: id }, 'Envoi de l\'ordre du jour'); break;
      case 'rxhoraire': { const q = el.getAttribute('data-q'), x = reuTrouver(id), h = x.horaires = x.horaires || {}, t = pad(new Date().getHours()) + ':' + pad(new Date().getMinutes());
        if (q === 'debut') { h.debut = h.debut || t; S.reuO = { m: 'seance', id: id }; } else { const r = Number(el.getAttribute('data-r')); h.rubs = h.rubs || {}; h.debut = h.debut || t; h.rubs[r] = h.rubs[r] || t; h.cours = r; }
        op('reu.horaire', { id: id, quoi: q, rub: Number(el.getAttribute('data-r') || 0) }, q === 'debut' ? 'Début de la réunion' : 'Partie commencée'); break; }
      case 'rxdemander': { const x = reuTrouver(id);
        asoPan('Demander leurs points aux encadrants', aChamp('Réponses avant le', '<input type="date" name="jusqua" value="' + esc(x.jusqua || [plusJours(x.date, -2), auj()].sort().pop()) + '" min="' + auj() + '" max="' + esc(x.date) + '">', false) +
          aChamp('Message (facultatif)', '<textarea name="message" maxlength="600" placeholder="Ex. : pensez au bilan du mois et au matériel manquant">' + esc(x.message || '') + '</textarea>') + aErr + aBoutons('rxdemok', 'Envoyer la demande', ' data-id="' + id + '"'),
          'Chaque encadrant reçoit un e-mail et voit la demande dans son « À traiter ». Les points proposés arrivent ici, tu choisis ceux que tu gardes.'); break; }
      case 'rxdemok': if (!asoV('jusqua')) return asoErreur('Choisis la date limite.'); op('reu.demander', { id: id, jusqua: asoV('jusqua'), message: asoV('message') }, 'Demande de points aux encadrants'); break;
      case 'rxremp': { const x = reuTrouver(id), R = RD(), cur = x && x.rempIci ? x.rempUid : '', perm = (R.remplacant || {}).uid || '';
        asoPan('Remplaçant si tu es absent', aChamp('Pour la réunion du ' + aDateC(x.date), '<select name="ici"><option value="">' + (perm ? '— Le remplaçant permanent (' + esc((R.remplacant || {}).nom) + ') —' : '— Personne —') + '</option>' + R.encadrants.filter(e => e.id !== R.moi.uid).map(e => '<option value="' + esc(e.id) + '"' + (cur === e.id ? ' selected' : '') + '>' + esc(e.nom) + '</option>').join('') + '</select>') +
          aChamp('Remplaçant permanent (jusqu\'à nouvel ordre)', '<select name="perm"><option value="">— Aucun —</option>' + R.encadrants.filter(e => e.id !== R.moi.uid).map(e => '<option value="' + esc(e.id) + '"' + (perm === e.id ? ' selected' : '') + '>' + esc(e.nom) + '</option>').join('') + '</select>') + aErr + aBoutons('rxrempok', 'Enregistrer', ' data-id="' + id + '"'),
          'Le remplaçant prépare et mène la réunion : feuille d\'émargement (son code déverrouille la tablette), points, décisions, compte rendu. Il reçoit un e-mail.'); break; }
      case 'rxrempok': { const x = reuTrouver(id), R = RD(), perm = (R.remplacant || {}).uid || '', ici = asoV('ici'), np = asoV('perm');
        if (np !== perm) op('reu.remplacant', { id: '', uid: np }, np ? 'Remplaçant permanent' : 'Remplaçant permanent retiré');
        if (ici !== (x.rempIci ? x.rempUid : '')) op('reu.remplacant', { id: id, uid: ici }, ici ? 'Remplaçant de la réunion' : 'Remplaçant de la réunion retiré');
        fermerPanneau(); break; }
      case 'rxcreer': rxPanReunion(null, el.getAttribute('data-t')); break;
      case 'rxmodif': { const x = reuTrouver(id); rxPanReunion(x, x.type); break; }
      case 'rxreuok': { const t = el.getAttribute('data-t'), x = { type: asoV('type') || t, date: asoV('date'), heure: asoV('heure'), lieu: asoV('lieu'), titre: asoV('titre') }; if (!x.date) return asoErreur('Choisis la date.'); if (!x.heure) return asoErreur('Choisis l\'heure.'); op(id ? 'reu.modifier' : 'reu.creer', id ? { id: id, x: x } : { x: x }, 'Réunion du ' + aDateC(x.date)); if (!id && t !== 'enc') { S.asoVue = 'reunions'; S.asoOuvre = null; rendre(); } break; }
      case 'rxannul': if (confirm('Annuler cette réunion ?' + (reuTrouver(id).type === 'enc' ? ' Les points passeront à la suivante.' : ''))) { S.reuO = null; S.asoOuvre = null; op('reu.annuler', { id: id }, 'Réunion annulée'); } break;
      case 'rxdecnv': asoPan('Noter une décision', aChamp('Ce qu\'on décide de faire', '<input name="quoi" maxlength="200">') + aChamp('Qui s\'en occupe ?', '<select name="uid"><option value="">— Choisir —</option>' + RD().encadrants.map(e => '<option value="' + esc(e.id) + '">' + esc(e.nom) + '</option>').join('') + '</select>') + aChamp('Pour le', '<input type="date" name="pour">') + '<div class="champ large btns-l"><button type="button" class="btn lien" data-act="rxdate" data-v="' + rxFin('mardi') + '">Mardi prochain</button><button type="button" class="btn lien" data-act="rxdate" data-v="' + rxFin('mois') + '">Fin du mois</button></div>' + aErr + aBoutons('rxdecok', 'Noter', ' data-id="' + id + '" data-r="' + el.getAttribute('data-r') + '"')); break;
      case 'rxdate': document.getElementById('fAso').elements.pour.value = v; break;
      case 'rxdecok': if (!asoV('quoi')) return asoErreur('Écris la décision.'); if (!asoV('uid')) return asoErreur('Choisis qui s\'en occupe.'); if (!asoV('pour')) return asoErreur('Choisis la date.'); op('reu.decision', { id: id, x: { rub: Number(el.getAttribute('data-r')), quoi: asoV('quoi'), uid: asoV('uid'), pour: asoV('pour') } }, 'Décision : ' + asoV('quoi')); break;
      case 'rxdec': { const dd = dcTrouver('enc', id); if (dd) { dcPanneau(dd); break; } const d = RD().decisions.find(k => k.id === id); ouvrirPanneau('<h2>' + esc(d.quoi) + '</h2><p class="petit">' + esc(d.qui) + ' · pour le ' + aDateC(d.pour) + (d.faite ? ' · faite le ' + aDateC(d.faite) : '') + '</p><div class="btns"><button class="btn ' + (d.faite ? 'contour' : 'vert') + '" data-act="rxdecf" data-v="' + (d.faite ? '0' : '1') + '" data-id="' + id + '">' + (d.faite ? 'Pas encore faite' : 'C\'est fait') + '</button>' + (RD().moi.resp ? '<button class="btn danger" data-act="rxdecs" data-id="' + id + '">Supprimer</button>' : '') + '</div>'); break; }
      case 'rxdecf': op('reu.decfaite', { id: id, fait: v === '1' }, 'Décision'); break;
      case 'rxdecs': if (confirm('Supprimer cette décision ?')) op('reu.decsuppr', { id: id }, 'Décision supprimée'); break;
      case 'rxfin': { const x = reuTrouver(id); if (!confirm(x.statut === 'Terminée' ? 'Refaire le compte rendu avec tes notes ?' : 'Terminer la réunion ?\nLe compte rendu sera visible par tous les encadrants. Tu pourras encore le corriger.')) break; clearTimeout(rxMin); delete S.reuSale;
        S.outbox = S.outbox.filter(o => !(o.action === 'reu.notes' && o.donnees.id === id && !enVol.has(o.cle))); op('reu.terminer', { id: id, notes: Object.assign({}, S.reuNotes && S.reuNotes[id]) }, 'Compte rendu de réunion'); break; }
      case 'rxpdf': asoLire('reu.fichier', { id: id, quoi: el.getAttribute('data-q') }); break;
      case 'rxverrou': emVerrouiller(id); break;
      case 'rxreprendre': emVerrouiller(S.em.rid); break;
      case 'rxsig': if (confirm('Retirer la signature de ' + v + ' ? Cette personne pourra signer à nouveau.')) op('emarge.retirer', { sid: id }, 'Signature retirée'); break;
      case 'rxclore': if (S.em && S.em.file.length) { await emEnvoyer(); if (S.em.file.length) { toast('Des signatures ne sont pas encore parties.', true); break; } } reuPanClore(reuTrouver(id)); break;
      case 'rxvider': emEffacer(v); break;
      case 'rxcloreok': { const p = emImage('emP'), sec = asoV('second'), tard = !!asoV('tard'), s2 = emImage('emS'); if (!p) return asoErreur('Il manque ta signature.'); if (!sec) return asoErreur('Choisis qui signe avec toi.'); if (!tard && !s2) return asoErreur('Il manque la seconde signature.');
        const r = await reuDirect(el, 'emarge.clore', { id: id, sigP: p, second: sec, sigS: tard ? '' : s2, plusTard: tard }, 'Archivage…'); if (r) { if (S.em && S.em.rid === id) delete S.em; fermerPanneau(); sauver(); rendre(); toast(r.message); } break; }
      case 'rxsigner2': ouvrirPanneau('<h2>Signer la feuille</h2><p class="petit">' + esc(reuTrouver(id).nom) + '</p><form id="fAso" onsubmit="return false">' + emCadre('emS', 'Ta signature') + aErr + '<div class="btns"><button type="button" class="btn contour" data-act="rxvider" data-v="emS">Recommencer</button><button type="button" class="btn principal" data-act="rxsigner2ok" data-id="' + id + '">Signer</button></div></form>'); emBrancher('emS'); break;
      case 'rxsigner2ok': { const s2 = emImage('emS'); if (!s2) return asoErreur('Signe dans le cadre.'); const r = await reuDirect(el, 'emarge.signer2', { id: id, sigS: s2 }, 'Archivage…'); if (r) { fermerPanneau(); rendre(); toast(r.message); } break; }
    }
  }
  function agirChangeReu(act, el) {
    if (act === 'rxqual') { const a = document.getElementById('rxAutre'); if (a) a.hidden = el.value !== 'Autre'; }
    if (act === 'rxsecond' || act === 'rxtard') { const f = document.getElementById('fAso').elements, T = document.getElementById('rxTard'), sec = f.second.value === 'SEC'; if (T) { T.hidden = !sec; if (!sec) f.tard.checked = false; } document.getElementById('rxS2').hidden = !!(f.tard && f.tard.checked); if (act === 'rxsecond') emEffacer('emS'); }
  }

  /* ---------- Démarrage et synchro automatique ---------- */
  window.addEventListener('online', () => { horsLigne = false; traiterFile(); if (!S.outbox.length) synchroniser(); });
  window.addEventListener('offline', () => { horsLigne = true; majEtat(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { alReprise(); verifierVersion(); if (S.code) { if (S.outbox.length) traiterFile(); else synchroniser(); } } else { viderAuto(); sauver(); } });
  window.addEventListener('pagehide', () => { viderAuto(); sauver(); });
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !S.code || enCours) return;
    if (S.outbox.length) traiterFile();
    else if (syncApresAuto && Date.now() - syncApresAuto > 90e3 && !saisieEnCours() && !Object.keys(minAuto).length) { syncApresAuto = 0; synchroniser(); }
    else if (!S.derniereSync || Date.now() - new Date(S.derniereSync).getTime() > 5 * 60e3) synchroniser();
  }, 30e3);

  /* v1.15 : mise à jour automatique. À l'ouverture et à chaque retour sur l'appli, on lit la version publiée (config.js sur GitHub) :
   * si elle a changé, l'appli se recharge toute seule (ce qui attend d'être envoyé est d'abord rangé sur l'appareil, rien n'est perdu). */
  let swReg = null;
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').then(r => { swReg = r; }).catch(() => { });
    navigator.serviceWorker.addEventListener('controllerchange', () => { setTimeout(verifierVersion, 500); });
  }
  async function verifierVersion() {
    if (location.protocol === 'file:' || !navigator.onLine || !CFG.VERSION) return;
    try {
      const t = await (await fetch('config.js?v=' + Date.now(), { cache: 'no-store' })).text(), m = t.match(/VERSION\s*:\s*['"]([^'"]+)['"]/);
      if (!m || !versionInf(APP_V, m[1])) return;
      const essais = Number(sessionStorage.getItem('appliMajN' + m[1]) || 0); if (essais >= 3) return; // pas de boucle
      if (saisieEnCours() || Object.keys(minAuto).length) { setTimeout(verifierVersion, 60e3); return; } // on attend la fin de la saisie
      viderAuto(); sauver();
      sessionStorage.setItem('appliMajN' + m[1], essais + 1);
      toast('Nouvelle version ' + m[1] + ' : mise à jour de l\'appli…');
      try { if (swReg) await swReg.update(); } catch (e) { }
      // on attend que les nouveaux fichiers soient rangés sur l'appareil, sinon l'ancien contenu reviendrait
      for (let i = 0; i < 30 && window.caches && !(await caches.has('appli-jsp-v' + m[1])); i++) await new Promise(ok => setTimeout(ok, 500));
      await new Promise(ok => setTimeout(ok, 1500));
      if (saisieEnCours()) { setTimeout(verifierVersion, 60e3); return; }
      viderAuto(); sauver(); location.reload();
    } catch (e) { }
  }
  rendre();
  { const o = new URLSearchParams(location.search).get('ouvrir'); if (o) { try { history.replaceState(null, '', location.pathname); } catch (e) { } if (S.code) alOuvrir(o); } } // v1.25 : alerte touchée
  (async () => { try { await bgRecuperer(); } catch (e) { } if (S.code) { if (S.outbox.length) traiterFile(); else synchroniser(); } })();
  setTimeout(verifierVersion, 1500);
  window.__appli = { etat: () => S, traiterFile: traiterFile, viderAuto: viderAuto }; // utile pour le dépannage
})();
