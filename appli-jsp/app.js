/* Gestion section JSP — v1.3 (étapes 1 et 2 : planning, soirée, présences, fiche de suivi, délégations, utilisateurs)
 * Les données viennent des Google Sheets via trois API (planning, fiche de suivi, évaluation).
 * L'appareil garde une copie pour travailler hors réseau. Toute modification passe par une « file d'envoi » :
 * chaque opération porte une clé unique et le serveur l'exécute une seule fois, même renvoyée après une coupure. */
(function () {
  'use strict';
  const CFG = window.APPLI_CONFIG || {};
  const APIS = { planning: CFG.API_PLANNING, fiche: CFG.API_FICHE, eval: CFG.API_EVAL };
  const STOCK = 'appliJSP.v1';
  const ST = { VAL: 'Validé', ATT: 'En attente de validation', REV: 'À revoir', BROU: 'Brouillon' };
  const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const NIVEAUX_FICHE = ['JSP1', 'JSP2', 'JSP3', 'JSP4', 'JSP1+JSP2', 'JSP1+JSP3', 'JSP2+JSP3', 'JSP1+JSP2+JSP3'];
  const MAX_ONGLETS = 5, MAX_MAT = 12, NOTE_DEFAUT = 4;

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
  let vue = S.vue || 'planning', sousVue = 'soiree', enCours = false, horsLigne = !navigator.onLine, derniereErreur = '';
  let renduEnAttente = false, minuterie = null;
  const selection = new Set();
  let prep = null;                         // préparation d'une nouvelle soirée (non conservée)
  let matFiltre = { veh: '', q: '' }, archQ = '';

  function sauver() {
    try { localStorage.setItem(STOCK, JSON.stringify(S)); }
    catch (e) { toast('Mémoire de l\'appareil pleine : les données n\'ont pas pu être gardées.', true); }
  }
  function sauverBientot() { clearTimeout(minuterie); minuterie = setTimeout(sauver, 300); }
  window.addEventListener('pagehide', sauver);

  /* ---------- Réseau ---------- */
  async function appel(action, extra, module) {
    const url = APIS[module || 'planning'];
    if (!apiOk(module || 'planning')) throw new ErreurReseau('Adresse de l\'API « ' + (module || 'planning') + ' » non réglée (config.js).');
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 45000);
    try {
      const r = await fetch(url, { method: 'POST', redirect: 'follow', signal: ctl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: action, code: S.code }, extra || {})) });
      const txt = await r.text();
      try { return JSON.parse(txt); } catch (e) { throw new ErreurReseau('Réponse inattendue du serveur.'); }
    } catch (e) {
      if (e instanceof ErreurReseau) throw e;
      throw new ErreurReseau(e && e.name === 'AbortError' ? 'Le serveur ne répond pas.' : 'Pas de réseau.');
    } finally { clearTimeout(t); }
  }

  function ongletParId(id) { return S.soiree && S.soiree.onglets ? S.soiree.onglets.find(o => o.id === id) : null; }

  function appliquer(rep, op) {
    const m = op ? op.module || 'planning' : 'planning', meta = (op && op.meta) || {};
    if (m === 'fiche') {
      if (op.action === 'fiche.archiver' && rep.id) { const o = ongletParId(meta.onglet); if (o) { o.archive = { id: rep.id, quand: new Date().toISOString() }; o.archiveEnAttente = null; } }
      return;
    }
    if (m === 'eval') {
      if (op.action === 'seance.presences') { const o = ongletParId(meta.onglet), p = o && o.p[meta.niveau]; if (p && p.enAttente === op.cle) { p.enAttente = null; p.envoye = new Date().toISOString(); } }
      return;
    }
    if (!S.data) return;
    if (rep.cours) S.data.cours = rep.cours;
    if (rep.notifs) S.data.notifs = rep.notifs;
    if (rep.delegations) S.data.delegations = rep.delegations;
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
  }

  async function synchroniser() {
    if (!S.code) return;
    if (S.outbox.length) return traiterFile();
    try {
      const rep = await appel('sync');
      horsLigne = false;
      if (rep.auth === false) return deconnexionForcee();
      if (!rep.ok) { derniereErreur = rep.erreur || 'Erreur du serveur.'; majEtat(); return; }
      S.data = rep; derniereErreur = '';
      const autres = await Promise.all([['fiche', 'dataF'], ['eval', 'dataE']].filter(x => apiOk(x[0]))
        .map(x => appel('sync', null, x[0]).then(r => [x, r], () => [x, null])));
      autres.forEach(([x, r]) => {
        if (r && r.ok) S[x[1]] = r;
        else if (r && r.auth === false) { } // code tout juste créé ou changé : ces modules le reconnaissent sous une minute
        else if (r) derniereErreur = 'Module ' + (x[0] === 'fiche' ? 'fiche de suivi' : 'évaluation') + ' : ' + r.erreur;
      });
      S.derniereSync = new Date().toISOString();
      sauver(); rendreFond();
    } catch (e) { horsLigne = true; derniereErreur = e.message; majEtat(); }
  }

  /** Envoie les opérations en attente, dans l'ordre, une par une. */
  async function traiterFile() {
    if (enCours || !S.code) return;
    enCours = true; majEtat();
    try {
      while (S.outbox.length) {
        const op = S.outbox[0];
        let rep;
        try { rep = await appel(op.action, Object.assign({ cle: op.cle }, op.donnees), op.module); }
        catch (e) { horsLigne = true; derniereErreur = e.message; op.essais = (op.essais || 0) + 1; sauver(); break; }
        horsLigne = false;
        if (rep.auth === false && (op.module || 'planning') !== 'planning') { derniereErreur = 'Code pas encore reconnu par le module ' + (op.module === 'fiche' ? 'fiche' : 'présences') + ', nouvel essai dans un instant'; break; }
        if (rep.auth === false) { enCours = false; deconnexionForcee(); return; }
        if (!rep.ok && /occupé/i.test(rep.erreur || '')) { derniereErreur = rep.erreur; break; }
        S.outbox.shift();
        if (rep.ok) {
          appliquer(rep, op);
          const av = rep.avertissements && rep.avertissements.length ? '\n⚠️ ' + rep.avertissements.join('\n⚠️ ') : '';
          if (rep.message && !rep.deja) toast(rep.message + av);
        } else {
          refusSurOnglet(op);
          S.refus.unshift({ quand: new Date().toISOString(), libelle: op.libelle, erreur: rep.erreur, op: op });
          toast('Refusé : ' + rep.erreur, true);
        }
        sauver(); rendreFond();
      }
    } finally { enCours = false; }
    if (!S.outbox.length && !horsLigne) await synchroniser(); else majEtat();
  }

  function ajouterOp(action, donnees, libelle, module, meta) {
    const op = { cle: uuid(), action: action, donnees: donnees, libelle: libelle, module: module || 'planning', meta: meta || null, cree: new Date().toISOString() };
    S.outbox.push(op);
    sauver(); rendre(); traiterFile();
    return op.cle;
  }

  /* ---------- Connexion ---------- */
  async function connexion(code) {
    const propre = String(code || '').trim().toUpperCase().replace(/[\s-]/g, '');
    if (propre.length < 6) return 'Le code fait 8 caractères.';
    const ancien = S.code; S.code = propre;
    try {
      const rep = await appel('sync');
      if (!rep.ok) { S.code = ancien; return rep.erreur || 'Code refusé.'; }
      S.data = rep; S.derniereSync = new Date().toISOString(); horsLigne = false; derniereErreur = '';
      vue = 'planning'; sauver(); rendre();
      if (S.outbox.length) traiterFile(); else synchroniser();
      return null;
    } catch (e) { S.code = ancien; return e.message + ' La première connexion doit se faire avec du réseau.'; }
  }

  function deconnexion() {
    const nonArch = S.soiree && S.soiree.onglets ? S.soiree.onglets.filter(o => !o.archive).length : 0;
    const msg = (S.outbox.length ? S.outbox.length + ' envoi(s) en attente seront perdus.\n' : '') + (nonArch ? nonArch + ' fiche(s) de soirée non archivée(s) seront effacées de cet appareil.\n' : '');
    if (msg && !confirm(msg + 'Se déconnecter quand même ?')) return;
    S = { outbox: [], refus: [], filtres: S.filtres };
    sauver(); fermerPanneau(); rendre();
  }

  function deconnexionForcee() {
    S.code = null; S.data = null; sauver(); fermerPanneau(); rendre();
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
  function nomJsp(j) { const n = String(j.nom || '').trim().toLowerCase().replace(/(^|[\s'-])\S/g, x => x.toUpperCase()), p = String(j.prenom || '').trim(); return (n + ' ' + p).trim(); }

  /* ---------- Droits (mêmes règles que le serveur) ---------- */
  const moi = () => S.data.user;
  const aRole = r => moi().roles.indexOf(r) >= 0;
  const mesDeleg = () => (S.data.delegations || []).filter(d => d.uid === moi().id);
  function droitFiche(date, niveau) {
    if (aRole('PEDA')) return true;
    const niv = niveauxDe(niveau);
    return mesDeleg().some(g => g.date === date && g.droits.indexOf('Fiche') >= 0 && niv.every(n => g.niveaux.indexOf(n) >= 0));
  }
  function droitPres(date, niv) {
    if (aRole('PEDA')) return true;
    if (aRole('NIV') && moi().niveaux.indexOf(niv) >= 0) return true;
    return mesDeleg().some(g => g.date === date && g.droits.indexOf('Présences') >= 0 && g.niveaux.indexOf(niv) >= 0);
  }
  const droitSoiree = () => (apiOk('fiche') || apiOk('eval')) && (aRole('PEDA') || aRole('NIV') || mesDeleg().length > 0);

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
  function rendreFond() { if (S.code && S.data && saisieEnCours()) { renduEnAttente = true; majEtat(); return; } rendre(); }
  document.addEventListener('focusout', () => setTimeout(() => { if (renduEnAttente && !saisieEnCours()) { renduEnAttente = false; rendre(); } }, 80));

  function rendre() {
    renduEnAttente = false;
    if (!S.code || !S.data) return rendreConnexion();
    const d = S.data, dr = d.droits;
    if (!d.delegations) d.delegations = [];
    const nbVal = dr.valider ? coursAffiches().filter(c => c.statut === ST.ATT).length : 0;
    const nbNotif = (d.notifs || []).filter(n => !n.lu).length;
    if (vue === 'soiree' && !droitSoiree()) vue = 'planning';
    let contenu = '';
    if (vue === 'valider' && dr.valider) contenu = vueValider();
    else if (vue === 'notifs') contenu = vueNotifs();
    else if (vue === 'profil') contenu = vueProfil();
    else if (vue === 'soiree') contenu = vueSoiree();
    else { vue = 'planning'; contenu = vuePlanning(); }
    const onglet = (id, ico, lib, n) => '<button data-act="vue" data-v="' + id + '" class="' + (vue === id ? 'actif' : '') + '"><span class="ico">' + ico +
      '</span>' + lib + (n ? '<span class="pastille">' + n + '</span>' : '') + '</button>';
    const y = window.scrollY;
    app.innerHTML =
      '<div class="haut" id="haut"><header class="entete"><h1>' + esc(d.section || 'Gestion section JSP') + '</h1><div class="sous">' + esc(d.user.nom) + '</div></header>' +
      '<button class="etat" id="etat" data-act="actualiser"></button></div>' +
      '<main class="' + (vue === 'soiree' ? 'large' : '') + '">' + contenu + '</main>' +
      (vue === 'planning' && dr.proposer ? '<button class="fab" data-act="nouveau">＋ Cours</button>' : '') +
      '<nav class="nav">' + onglet('planning', '📅', 'Planning') + (droitSoiree() ? onglet('soiree', '📝', 'Soirée') : '') +
      (dr.valider ? onglet('valider', '✅', 'À valider', nbVal) : '') +
      onglet('notifs', '🔔', 'Notifs', nbNotif) + onglet('profil', '👤', 'Profil') + '</nav>';
    window.scrollTo(0, y);
    majEtat(); majHaut();
    if (vue === 'soiree') majCalculs();
  }
  /** Hauteur du bloc fixe (titre + bandeau) : sert à coller le mois juste en dessous. */
  function majHaut() { const h = document.getElementById('haut'); if (h) document.documentElement.style.setProperty('--hautH', h.offsetHeight + 'px'); }
  window.addEventListener('resize', majHaut);

  function majEtat() {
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
    const equipe = [c.leader, c.enc2, c.enc3].filter(Boolean);
    const id = c.n ? 'data-n="' + c.n + '"' : 'data-cle="' + esc(c.cle) + '"';
    const st = c.envoi && c.n ? '<span class="statut envoi">⏳ envoi</span>' : '<span class="statut ' + classeStatut(c.statut) + '">' + esc(libStatut(c.statut)) + '</span>';
    const corps = '<div class="jour"><div class="j">' + d.getDate() + '</div><div class="s">' + JOURS[d.getDay()] + '</div></div><div class="corps">' +
      '<div class="ligne-haut"><span class="badge">' + esc(c.tranche) + '</span>' + st + (c.duree == null ? '<span class="statut revoir">durée à corriger</span>' : '') + '</div>' +
      '<div class="titre">' + esc(c.theme) + '</div>' +
      '<div class="meta">' + esc(c.heure || '—') + ' · ' + duree(c.duree) + ' · ' + esc(c.lieu || '—') + '</div>' +
      '<div class="meta">' + (equipe.length ? equipe.map(p => p === nom ? '<b>' + esc(p) + '</b>' : esc(p)).join(', ') : 'Aucun encadrant désigné') + '</div></div>';
    if (avecCase) return '<div class="carte selection"><input type="checkbox" data-act="sel" data-n="' + c.n + '"' + (selection.has(c.n) ? ' checked' : '') +
      ' aria-label="Sélectionner le cours n° ' + c.n + '"><button class="ouvrir" data-act="detail" data-n="' + c.n + '">' + corps + '</button></div>';
    return '<button class="carte" data-act="detail" ' + id + '>' + corps + '</button>';
  }

  function listeParMois(cours, avecCase, inverse) {
    if (!cours.length) return '';
    cours.sort((a, b) => (a.date + (a.heure || '')).localeCompare(b.date + (b.heure || '')) * (inverse ? -1 : 1));
    let h = '', m = '';
    cours.forEach(c => {
      const d = dObj(c.date), k = MOIS[d.getMonth()] + ' ' + d.getFullYear();
      if (k !== m) { m = k; h += '<div class="mois">' + esc(k) + '</div>'; }
      h += carteCours(c, avecCase);
    });
    return h;
  }

  function vuePlanning() {
    const d = S.data, f = S.filtres, nom = moi().nom, today = auj();
    let cours = coursAffiches();
    if (!d.droits.proposer) cours = cours.filter(c => c.statut === ST.VAL);
    if (f.niveau !== 'Tous') cours = cours.filter(c => cyclesDe(c.tranche).indexOf(f.niveau) >= 0);
    if (f.mes) cours = cours.filter(c => [c.leader, c.enc2, c.enc3].indexOf(nom) >= 0);
    if (f.periode === 'avenir') cours = cours.filter(c => c.date >= today);
    if (f.periode === 'passes') cours = cours.filter(c => c.date < today);
    const puce = (k, v, lib) => '<button class="puce' + (f[k] === v ? ' actif' : '') + '" data-act="filtre" data-k="' + k + '" data-v="' + v + '">' + lib + '</button>';
    const durees = d.cours.filter(c => c.duree == null);
    return (durees.length && d.droits.proposer ? '<div class="alerte rouge">⚠️ Durée illisible à corriger dans le Sheet : cours n° ' + durees.map(c => c.n + ' (' + esc(c.dureeInvalide) + ')').join(', ') + '.</div>' : '') +
      '<div class="filtres">' + puce('periode', 'avenir', 'À venir') + puce('periode', 'passes', 'Passés') + puce('periode', 'tout', 'Tout') +
      '<button class="puce' + (f.mes ? ' actif' : '') + '" data-act="mes">Mes cours</button></div>' +
      '<div class="filtres">' + ['Tous', 'JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => puce('niveau', n, n === 'Tous' ? 'Tous niveaux' : n)).join('') + '</div>' +
      (listeParMois(cours, false, f.periode === 'passes') || '<div class="vide">Aucun cours pour ces filtres.</div>');
  }

  function vueValider() {
    const cours = coursAffiches().filter(c => c.statut === ST.ATT && c.n && !c.envoi);
    [...selection].forEach(n => { if (!cours.some(c => c.n === n)) selection.delete(n); });
    if (!cours.length) return '<div class="vide">✅ Rien à valider.</div>';
    return '<div class="btns" style="margin-top:0"><button class="btn contour" data-act="toutsel">' + (selection.size === cours.length ? 'Tout désélectionner' : 'Tout sélectionner') + '</button></div>' +
      listeParMois(cours, true) +
      '<div class="btns"><button class="btn vert" data-act="validersel"' + (selection.size ? '' : ' disabled') + '>Valider (' + selection.size + ')</button>' +
      '<button class="btn contour" data-act="revoirsel"' + (selection.size ? '' : ' disabled') + '>À revoir…</button></div>' +
      '<p class="petit">Coche les cours puis valide-les en une fois. Touche un cours pour voir son détail.</p>';
  }

  function vueNotifs() {
    const l = S.data.notifs || [];
    if (!l.length) return '<div class="vide">Aucune notification ces 60 derniers jours.</div>';
    return l.map(n => '<button class="notif' + (n.lu ? '' : ' nonlu') + '" data-act="notif" data-n="' + (n.n || '') + '"><div class="quand">' + esc(quand(n.date)) + '</div>' + esc(n.texte) + '</button>').join('');
  }

  const ROLES_LIB = { PEDA: 'Responsable pédagogique', PLAN: 'Responsable planning', NIV: 'Responsable de niveau', ENC: 'Encadrant', RENF: 'Renfort' };
  function vueProfil() {
    const d = S.data, u = d.user, roles = ROLES_LIB;
    const file = S.outbox.length ? '<ul class="file">' + S.outbox.map(o => '<li>' + esc(o.libelle) + ' <span class="petit">(' + esc(quand(o.cree)) + ')</span></li>').join('') + '</ul>' : '<p class="petit">Rien en attente : tout est envoyé.</p>';
    const refus = S.refus.length ? '<div class="bloc"><h3>Envois refusés par le serveur</h3>' + S.refus.map((r, i) =>
      '<div class="alerte rouge"><b>' + esc(r.libelle) + '</b><br>' + esc(r.erreur) + '<br>' +
      (r.op.action === 'cours.enregistrer' ? '<button class="btn lien" data-act="reprendre" data-i="' + i + '">Reprendre la saisie</button> · ' : '') +
      '<button class="btn lien" data-act="oublierrefus" data-i="' + i + '">Effacer</button></div>').join('') + '</div>' : '';
    return '<div class="bloc"><h3>' + esc(u.nom) + '</h3><div class="petit">' + u.roles.map(r => roles[r]).filter(Boolean).reverse().join(' · ') +
      (u.niveaux.length ? ' (' + u.niveaux.join(', ') + ')' : '') + '</div><div class="petit">' + esc(u.email || 'Pas d\'e-mail enregistré') + '</div>' +
      '<button class="btn lien" data-act="monmail">' + (u.email ? 'Modifier mon e-mail' : 'Ajouter mon e-mail') + '</button></div>' +
      blocUtilisateurs() + blocDelegations() +
      '<div class="bloc"><h3>Agenda de la section</h3><p class="petit">Les cours validés de « ' + esc(d.agenda && d.agenda.nom || 'Planning JSP') + ' » dans ton propre agenda, mis à jour automatiquement.</p>' +
      (u.agenda ? '<div class="btns"><a class="btn principal" style="text-align:center;text-decoration:none" href="' + esc(d.agenda.lien) + '" target="_blank" rel="noopener">Ouvrir dans Google Agenda</a>' +
        '<button class="btn contour" data-act="agenda" data-v="non">Me désabonner</button></div>'
        : '<div class="btns"><button class="btn principal" data-act="agenda" data-v="oui"' + (u.email ? '' : ' disabled') + '>M\'abonner</button></div>') + '</div>' +
      refus +
      '<div class="bloc"><h3>Synchronisation</h3><p class="petit">Dernière mise à jour : ' + (S.derniereSync ? esc(quand(S.derniereSync)) : 'jamais') + '</p>' + file +
      '<div class="btns"><button class="btn contour" data-act="actualiser">Actualiser</button><button class="btn contour" data-act="deconnexion">Se déconnecter</button></div></div>' +
      '<p class="petit" style="text-align:center">Gestion section JSP · version ' + esc(CFG.VERSION || '') + ' · API planning ' + esc(d.version || '') +
      (S.dataF ? ' · fiche ' + esc(S.dataF.version) : '') + (S.dataE ? ' · évaluation ' + esc(S.dataE.version) : '') + '</p>';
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
  function rolesTexte(r) { const l = ['PEDA', 'PLAN', 'NIV', 'RENF'].filter(k => r.indexOf(k) >= 0).map(k => ROLES_LIB[k]); return l.length ? l.join(' · ') : ROLES_LIB.ENC; }

  function formUtilisateur(x) {
    const soi = !!x && x.id === moi().id, r = x ? x.roles : [], nv = x ? x.niveaux : [];
    const code = !x ? '' : '<div class="code-bloc"><div class="petit">Code personnel</div>' + (x.code ?
      '<div class="code">' + esc(x.code) + '</div><div class="btns"><button class="btn contour" type="button" data-act="usercopier" data-id="' + esc(x.id) + '">Copier</button>' +
      '<button class="btn contour" type="button" data-act="userpartager" data-id="' + esc(x.id) + '">Envoyer</button>' +
      '<button class="btn contour" type="button" data-act="usercode" data-id="' + esc(x.id) + '">Nouveau code</button></div>' :
      '<p class="petit">Pas de code : cette personne ne peut pas se connecter à l\'appli.</p><div class="btns"><button class="btn contour" type="button" data-act="usercode" data-id="' + esc(x.id) + '">Créer un code</button></div>') + '</div>';
    return '<h2>' + (x ? esc(x.nom) : 'Nouvel utilisateur') + '</h2>' +
      (x ? '<div class="petit">' + (x.actif ? 'Accès actif' : 'Accès désactivé') + ' · ' + (x.connexion ? 'dernière connexion le ' + esc(x.connexion) : 'jamais connecté(e)') + (x.agenda ? ' · abonné(e) à l\'agenda' : '') + '</div>' : '') +
      code +
      '<form id="fUser" class="champs" style="margin-top:12px" onsubmit="return false">' +
      (x ? '' : '<div class="champ large"><label>Nom Prénom <span class="oblig">*</span></label><input name="nom" placeholder="ex. Dupont Marie" autocomplete="off" autocapitalize="words">' +
        '<div class="petit">Comme dans le planning : nom puis prénom. Il ne pourra plus être changé depuis l\'appli.</div></div>') +
      '<div class="champ large"><label>E-mail</label><input type="email" name="email" value="' + esc(x ? x.email : '') + '" autocomplete="off" autocapitalize="none" spellcheck="false"></div>' +
      '<div class="champ large"><label>Rôles</label><div class="cases">' + ['PEDA', 'PLAN', 'NIV', 'RENF'].map(k => '<label><input type="checkbox" name="role" value="' + k + '"' +
        (r.indexOf(k) >= 0 ? ' checked' : '') + (soi && k === 'PEDA' ? ' disabled' : '') + '> ' + ROLES_LIB[k] + (k === 'RENF' ? ' (SPV)' : '') + '</label>').join('') +
      '</div><div class="petit">Sans rôle coché : encadrant. Les rôles se cumulent.</div></div>' +
      '<div class="champ large"><label>Responsable des niveaux</label><div class="cases">' + ['JSP1', 'JSP2', 'JSP3', 'JSP4'].map(n => '<label><input type="checkbox" name="niv" value="' + n + '"' +
        (nv.indexOf(n) >= 0 ? ' checked' : '') + '> ' + n + '</label>').join('') + '</div><div class="petit">Pour un responsable de niveau : il saisit les présences de ces niveaux.</div></div>' +
      (x ? '<div class="champ large"><div class="cases"><label><input type="checkbox" name="mails"' + (x.mails ? ' checked' : '') + '> Reçoit les e-mails de l\'appli</label>' +
        '<label><input type="checkbox" name="actif"' + (x.actif ? ' checked' : '') + (soi ? ' disabled' : '') + '> Accès actif</label></div>' +
        (soi ? '<div class="petit">Tu ne peux ni désactiver ton propre accès ni retirer ton rôle de responsable pédagogique.</div>' : '<div class="petit">Désactiver bloque la connexion sans rien effacer ; la personne peut être réactivée plus tard.</div>') + '</div>'
        : '<div class="champ large"><div class="cases"><label><input type="checkbox" name="avecCode"> Créer un code aussi pour un renfort</label></div><div class="petit">Un code est créé d\'office pour tous, sauf pour un renfort.</div></div>') +
      '<p id="errUser" class="alerte rouge champ large" style="display:none;margin:0"></p>' +
      '<div class="champ large"><div class="btns"><button class="btn principal" type="button" data-act="userenreg" data-id="' + (x ? esc(x.id) : '') + '">' + (x ? 'Enregistrer' : 'Ajouter') + '</button>' +
      '<button class="btn contour" type="button" data-act="fermer">Annuler</button></div></div></form>';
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

  function vueSoiree() {
    const bascule = '<div class="filtres"><button class="puce' + (sousVue === 'soiree' ? ' actif' : '') + '" data-act="sousvue" data-v="soiree">Soirée</button>' +
      (S.dataF ? '<button class="puce' + (sousVue === 'archives' ? ' actif' : '') + '" data-act="sousvue" data-v="archives">Fiches archivées</button>' : '') + '</div>';
    if (sousVue === 'archives' && S.dataF) return bascule + vueArchives();
    const so = S.soiree;
    if (!so || !so.onglets || !so.onglets.length) return bascule + vuePreparation();
    let o = ongletParId(so.actif) || so.onglets[0]; so.actif = o.id;
    const tabs = so.onglets.map(x => '<button class="tab' + (x.id === o.id ? ' actif' : '') + (x.archive ? ' archivee-tab' : '') + '" data-act="tab" data-id="' + x.id + '">' + esc(x.niveau || '?') +
      (x.archive ? ' ✓' : x.archiveEnAttente ? ' ⏳' : '') + '</button>').join('') +
      (so.onglets.length < MAX_ONGLETS ? '<button class="tab plus" data-act="ajouteronglet" aria-label="Ajouter un onglet">＋</button>' : '');
    const lv = niveauxDe(o.niveau), peutF = droitFiche(so.date, o.niveau), presOk = lv.some(n => droitPres(so.date, n));
    if (o.section === 'fiche' && !peutF && presOk) o.section = 'presences';
    if (o.section === 'presences' && !presOk && peutF) o.section = 'fiche';
    const verrou = !!(o.archive || o.archiveEnAttente);
    return bascule +
      '<div class="soiree-tete"><div><b>Soirée du ' + esc(dateLongue(so.date)) + '</b><div class="petit">' + so.onglets.length + ' fiche(s) · enregistré sur cet appareil à chaque modification</div></div>' +
      '<button class="btn lien" data-act="nouvellesoiree">Changer de soirée</button></div>' +
      '<div class="tabs">' + tabs + '</div>' +
      '<div class="onglet-tete"><div class="champ"><label>Niveau de cette fiche</label><select data-act-change="ongletniveau"' + (verrou ? ' disabled' : '') + '>' +
      options(NIVEAUX_FICHE, o.niveau) + '</select></div>' +
      '<button class="btn lien" data-act="fermeronglet">Fermer cet onglet</button></div>' +
      (o.archive ? '<div class="bandeau-ok">✓ Fiche de suivi ' + esc(o.niveau) + ' archivée · ' + esc(o.archive.id) + ' · ' + esc(quand(o.archive.quand)) + '</div>'
        : o.archiveEnAttente ? '<div class="bandeau-att">⏳ Fiche ' + esc(o.niveau) + ' prête : archivage dès que le réseau revient</div>' : '') +
      '<div class="filtres">' + (presOk ? '<button class="puce' + (o.section === 'presences' ? ' actif' : '') + '" data-act="section" data-v="presences">Présences et suivi des JSP</button>' : '') +
      (peutF ? '<button class="puce' + (o.section === 'fiche' ? ' actif' : '') + '" data-act="section" data-v="fiche">Fiche de suivi</button>' : '') + '</div>' +
      (!presOk && !peutF ? '<div class="alerte">Tu n\'as pas de droit sur ' + esc(o.niveau) + ' ce jour-là.</div>' :
        o.section === 'fiche' ? vueFiche(o) : vuePresences(o));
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
    return { scrib: moi().nom, lieux: [], debut: '', fin: '', effectif: '', effectifManuel: false, jspDuJour: '', conditions: '',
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
    if (deb.length) { const d0 = Math.min(...deb); f.debut = hhmm(d0); f.fin = hhmm(d0 + Math.round(cours.reduce((a, c) => a + (c.duree || 0), 0) * 60)); }
    cours.forEach(c => { if (c.lieu && lieux.indexOf(c.lieu) >= 0 && f.lieux.indexOf(c.lieu) < 0) f.lieux.push(c.lieu); });
    // Encadrement : rien n'est coché d'office, c'est à cocher selon qui est vraiment là.
    if (S.dataF) {
      const seqs = [];
      cours.forEach(c => S.dataF.programme.filter(p => p.intitule === c.theme && lv.indexOf(p.cycle) >= 0).forEach(p => { if (seqs.indexOf(p.lib) < 0) seqs.push(p.lib); }));
      seqs.slice(0, 4).forEach((s, i) => f.sequences[i] = s);
    }
    return f;
  }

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
    return { id: uuid(), niveau: niveau, section: lv.some(n => droitPres(date, n)) ? 'presences' : 'fiche', f: f, p: {}, archive: null, archiveEnAttente: null };
  }

  function ongletActif() { return S.soiree && ongletParId(S.soiree.actif); }

  function ongletModifie(o) {
    const pres = Object.values(o.p || {}).some(p => p.modifie || p.enAttente);
    return !o.archive && (pres || JSON.stringify(o.f) !== JSON.stringify(preremplir(ficheVide(), S.soiree.date, o.niveau)));
  }

  /* ----- Présences ----- */
  function initPres(o, niv) {
    if (o.p[niv]) return o.p[niv];
    const date = S.soiree.date, k = date + '|' + niv, srv = S.dataE && S.dataE.seancesAppli ? S.dataE.seancesAppli[k] : null;
    const cours = (S.data.cours || []).filter(c => c.date === date && c.statut !== ST.REV && cyclesDe(c.tranche).indexOf(niv) >= 0);
    const lignes = {};
    jspDuNiveau(niv).forEach(j => lignes[j.id] = ligneDefaut());
    if (srv) srv.lignes.forEach(l => { lignes[l.jid] = Object.assign(ligneDefaut(), { disc: '', motiv: '' }, l); });
    o.p[niv] = { type: 'Cours / manœuvre', intitule: cours.map(c => c.theme).filter((x, i, a) => a.indexOf(x) === i).join(' + '), lignes: lignes,
      envoye: srv ? 'serveur' : null, modifie: false, enAttente: null };
    return o.p[niv];
  }
  function ligneDefaut() { return { pres: 'Présent', presObs: '', disc: NOTE_DEFAUT, discObs: '', motiv: NOTE_DEFAUT, motivObs: '', rem: '' }; }
  function jspDuNiveau(niv) { return (S.dataE ? S.dataE.jsp : []).filter(j => j.niveau === niv && j.statut === 'Actif').sort((a, b) => a.label.localeCompare(b.label, 'fr')); }

  function ligneJsp(o, niv, j, l) {
    const seg = ['Présent', 'Retard', 'Absent'].map(v => '<button class="seg-b' + (l.pres === v ? ' on ' + v.toLowerCase() : '') + '" data-act="pres" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" data-v="' + v + '">' + v + '</button>').join('');
    const notes = k => [1, 2, 3, 4].map(n => '<button class="note' + (Number(l[k]) === n ? ' on' : '') + '" data-act="note" data-k="' + k + '" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" data-v="' + n + '">' + n + '</button>').join('');
    return '<div class="jsp" id="jsp-' + niv + '-' + esc(j.id) + '"><div class="jsp-haut"><span class="nom">' + esc(j.label) + '</span><div class="seg">' + seg + '</div></div>' +
      (l.pres !== 'Présent' ? '<input class="petit-champ" data-pl="presObs" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" value="' + esc(l.presObs) + '" placeholder="Motif (facultatif)">' : '') +
      (l.pres !== 'Absent' ? '<div class="notes"><span class="grp"><span>Discipline</span>' + notes('disc') + '</span><span class="grp"><span>Motivation</span>' + notes('motiv') + '</span></div>' : '') +
      '<input class="petit-champ" data-pl="rem" data-niv="' + niv + '" data-jid="' + esc(j.id) + '" value="' + esc(l.rem) + '" placeholder="Remarque (facultatif)"></div>';
  }

  function vuePresences(o) {
    if (!S.dataE) return '<div class="alerte">Liste des JSP indisponible : connecte-toi une fois avec du réseau pour la charger.</div>';
    const date = S.soiree.date;
    return niveauxDe(o.niveau).map(niv => {
      if (!droitPres(date, niv)) return '<div class="alerte">Présences ' + niv + ' : pas de droit pour toi ce jour-là.</div>';
      const p = initPres(o, niv), jsps = jspDuNiveau(niv);
      const c = { Présent: 0, Retard: 0, Absent: 0 }; jsps.forEach(j => c[(p.lignes[j.id] || {}).pres || 'Présent']++);
      const etat = p.enAttente ? '<span class="statut envoi">⏳ envoi en attente</span>' : p.envoye ? (p.modifie ? '<span class="statut revoir">modifiées depuis l\'envoi</span>' : '<span class="statut valide">✓ enregistrées</span>') : '<span class="statut brouillon">pas encore envoyées</span>';
      return '<div class="bloc"><div class="bloc-tete"><h3>Présences ' + niv + '</h3>' + etat + '</div>' +
        '<div class="petit" id="cpt-' + niv + '">' + c.Présent + ' présent(s) · ' + c.Retard + ' retard(s) · ' + c.Absent + ' absent(s)</div>' +
        '<div class="champs" style="margin:10px 0"><div class="champ"><label>Type de séance</label><select data-pf="type" data-niv="' + niv + '">' + options(S.dataE.types, p.type) + '</select></div>' +
        '<div class="champ"><label>Intitulé (contenu)</label><input data-pf="intitule" data-niv="' + niv + '" value="' + esc(p.intitule) + '"></div></div>' +
        (jsps.length ? jsps.map(j => ligneJsp(o, niv, j, p.lignes[j.id] || (p.lignes[j.id] = ligneDefaut()))).join('')
          : '<div class="vide">Aucun JSP actif en ' + niv + '.</div>') +
        '<div class="btns"><button class="btn principal" data-act="envoyerpres" data-niv="' + niv + '"' + (p.enAttente || !jsps.length ? ' disabled' : '') + '>' +
        (p.envoye ? 'Renvoyer les présences ' + niv : 'Enregistrer les présences ' + niv) + '</button></div>' +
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
    if (o.archive) return '<div class="bloc archivee"><h3>✓ Fiche ' + esc(o.archive.id) + ' archivée</h3><p class="petit">Archivée ' + esc(quand(o.archive.quand)) +
      '. Elle n\'est plus modifiable ; une correction s\'ajoute comme erratum depuis « Fiches archivées ».</p><div class="btns">' +
      (S.soiree.onglets.length < MAX_ONGLETS ? '<button class="btn principal" data-act="dupliquer">Nouvelle fiche, autre niveau (garder les infos communes)</button>' : '') +
      '<button class="btn contour" data-act="fermeronglet">Fermer cet onglet</button></div></div>';
    if (o.archiveEnAttente) return '<div class="bloc"><h3>⏳ Archivage en attente d\'envoi</h3><p class="petit">La fiche partira dès que le réseau revient. Elle est verrouillée en attendant.</p>' +
      '<div class="btns"><button class="btn contour" data-act="annulerarchivage">Annuler l\'archivage et modifier</button></div></div>';
    const f = o.f, F = S.dataF, Op = F.options, lv = niveauxDe(o.niveau);
    const txt = (k, lab, large, ph) => '<div class="champ' + (large ? ' large' : '') + '"><label>' + lab + '</label><input data-f="' + k + '" value="' + esc(f[k]) + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '></div>';
    const zone = (k, lab) => '<div class="champ large"><label>' + lab + '</label><textarea data-f="' + k + '">' + esc(f[k]) + '</textarea></div>';
    const sel = (k, lab, l, large) => '<div class="champ' + (large ? ' large' : '') + '"><label>' + lab + '</label><select data-f="' + k + '">' + options(l, f[k], '—') + '</select></div>';
    const cas = (k, lab) => '<label><input type="checkbox" data-f="' + k + '"' + (f[k] ? ' checked' : '') + '> ' + lab + '</label>';
    const pers = (S.data.personnes || []).slice().sort((a, b) => (a.renfort - b.renfort) || a.nom.localeCompare(b.nom, 'fr'));
    Object.keys(f.encadrants).forEach(n => { if (!pers.some(p => p.nom === n)) pers.push({ nom: n, renfort: false }); });
    const noms = pers.map(p => p.nom);
    const jsps = []; lv.forEach(n => jspDuNiveau(n).forEach(j => jsps.push(nomJsp(j))));
    if (f.jspDuJour && jsps.indexOf(f.jspDuJour) < 0) jsps.push(f.jspDuJour);
    const auto = effectifAuto(o), eff = f.effectifManuel ? f.effectif : (auto != null ? auto : f.effectif);
    const progr = F.programme.filter(p => lv.indexOf(p.cycle) >= 0).map(p => p.lib);
    return '<div class="fiche">' +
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
      pers.map(p => { const e = f.encadrants[p.nom] || {}; return '<div class="enc"><span>' + esc(p.nom) + (p.renfort ? ' <span class="badge">renfort</span>' : '') + '</span>' +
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

      '<div class="bloc"><h3>Sécurité</h3><div class="champs">' + zone('risques', 'Risques identifiés') + zone('ecarts', 'Écarts de comportement') +
      sel('comprehension', 'Compréhension des consignes', Op.ouiNon) + sel('respectConsignes', 'Respect des consignes', Op.ouiNon) + '</div></div>' +

      blocMateriel(o) +

      '<div class="bloc"><h3>Bilan qualitatif</h3><div class="champs">' + zone('pointsPositifs', 'Points positifs') + zone('amelioration', 'Amélioration') +
      zone('incidents', 'Incidents / faits marquants') + '<div class="champ large"><div class="cases">' + cas('sinistre', 'Déclaration de sinistre créée') + '</div>' +
      (f.sinistre ? '<div class="alerte rouge" style="margin:6px 0 0">🚨 Sinistre déclaré : à signaler au responsable de section.</div>' : '') + '</div></div></div>' +

      '<div class="bloc"><h3>Charge pédagogique et ambiance</h3><div class="champs">' + sel('charge', 'Charge pédagogique', Op.charge) + sel('cohesion', 'Cohésion', Op.etoiles) +
      sel('discipline', 'Discipline', Op.etoiles) + sel('fatigue', 'Fatigue', Op.etoiles) + '</div></div>' +

      '<div class="bloc"><h3>Note libre</h3><div class="champs">' + zone('noteLibre', 'Note libre') + '</div></div>' +

      '<div class="bloc"><h3>Archivage</h3><div class="cases">' + cas('confirme', 'Je confirme que la fiche est complète et relue') + '</div>' +
      '<p id="errFiche" class="alerte rouge" style="display:none;margin-top:10px"></p>' +
      '<div class="btns"><button class="btn principal" data-act="archiver">Archiver la fiche ' + esc(o.niveau) + '</button>' +
      '<button class="btn contour" data-act="viderfiche">Vider la fiche sans archiver</button></div>' +
      '<p class="petit">Une fois archivée, la fiche est figée dans le Sheet. Une correction s\'ajoute ensuite comme erratum. « Vider » remet la fiche comme à l\'ouverture (infos du planning) sans rien envoyer ; les présences ne sont pas touchées.</p></div></div>';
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

  function archiver(o) {
    const f = o.f, e = document.getElementById('errFiche');
    const auto = effectifAuto(o), eff = f.effectifManuel ? f.effectif : (auto != null ? auto : f.effectif);
    const enc = Object.keys(f.encadrants).filter(n => f.encadrants[n].present || f.encadrants[n].leader);
    const manque = [];
    if (!f.scrib) manque.push('le scrib'); if (!f.lieux.length) manque.push('le lieu');
    if (eff === '' || eff == null || isNaN(Number(eff))) manque.push('l\'effectif'); if (!enc.length) manque.push('au moins un encadrant présent');
    if (!f.confirme) manque.push('la case « fiche complète et relue »');
    if (manque.length) { e.textContent = 'Il manque ' + manque.join(', ') + '.'; e.style.display = 'block'; e.scrollIntoView({ block: 'center' }); return; }
    const p = Object.assign({}, f, { date: S.soiree.date, niveau: o.niveau, effectif: Number(eff),
      encadrants: Object.keys(f.encadrants).map(n => ({ nom: n, present: !!f.encadrants[n].present, leader: !!f.encadrants[n].leader })),
      sequences: f.sequences.filter(Boolean) });
    delete p.confirme; delete p.effectifManuel;
    o.archiveEnAttente = ajouterOp('fiche.archiver', { fiche: p }, 'Archivage fiche ' + o.niveau + ' du ' + S.soiree.date.split('-').reverse().join('/'), 'fiche', { onglet: o.id });
    sauver(); rendre(); window.scrollTo(0, 0);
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
        '<div class="btns"><button class="btn principal" data-act="erratum" data-id="' + esc(id) + '">Ajouter l\'erratum</button></div>' : '') + '</div>');
  }

  /* ---------- Panneaux (détail, formulaire, commentaire) ---------- */
  function ouvrirPanneau(html) {
    document.documentElement.classList.add('panneau-ouvert');
    couche.innerHTML = '<div class="voile" data-act="fermervoile"><div class="panneau" role="dialog">' +
      '<button class="fermer" data-act="fermer" aria-label="Fermer">✕</button>' + html + '</div></div>';
  }
  function fermerPanneau() { couche.innerHTML = ''; document.documentElement.classList.remove('panneau-ouvert'); }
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
      '<dl>' + ligne('Lieu', c.lieu) + ligne('Leader', c.leader || 'Aucun') + ligne('Encadrants', [c.enc2, c.enc3].filter(Boolean).join(', ')) +
      ligne('UV', c.uv) + ligne('Objectifs', c.objectifs) + ligne('Matériel', c.materiel) + ligne('Justification', c.justification) +
      ligne('Commentaires', c.commentaire) + (c.valideLe ? ligne('Validé le', quand(c.valideLe)) : '') + '</dl>' +
      (h.length ? '<div class="btns">' + h.join('') + '</div>' : '') + '</div>');
  }

  function ouvrirFormulaire(c) {
    const d = S.data, L = d.listes, dr = d.droits;
    c = c || { date: '', heure: '19:00', tranche: '', theme: '', duree: '', lieu: L.lieux[0] || '', leader: '', enc2: '', enc3: '' };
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
      '<div class="champ"><label>Encadrant 2</label><select name="enc2">' + options(L.encadrants, c.enc2, '— Aucun —') + '</select></div>' +
      '<div class="champ"><label>Encadrant 3</label><select name="enc3">' + options(L.encadrants, c.enc3, '— Aucun —') + '</select></div>' +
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
        leader: v('leader'), enc2: v('enc2'), enc3: v('enc3'), objectifs: v('objectifs'), materiel: v('materiel'), justification: v('justification') };
      if (c.n) p.n = c.n;
      const err = !p.date ? 'Choisis la date du cours.' : !p.tranche ? 'Choisis la tranche JSP.' : !p.theme ? 'Choisis le thème du cours.' : !p.duree ? 'Indique la durée du cours.' :
        ([p.leader, p.enc2, p.enc3].filter(Boolean).length !== new Set([p.leader, p.enc2, p.enc3].filter(Boolean)).size ? 'Un même encadrant apparaît deux fois.' : '');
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
    const n = el.getAttribute('data-n') ? Number(el.getAttribute('data-n')) : null;
    const o = ongletActif();
    switch (act) {
      case 'vue': vue = S.vue = el.getAttribute('data-v'); sauver(); selection.clear(); rendre(); window.scrollTo(0, 0); if (vue === 'notifs') marquerLu(); break;
      case 'filtre': S.filtres[el.getAttribute('data-k')] = el.getAttribute('data-v'); sauver(); rendre(); break;
      case 'mes': S.filtres.mes = !S.filtres.mes; sauver(); rendre(); break;
      case 'actualiser':
        derniereErreur = '';
        if (S.outbox.length) traiterFile();
        else if (!enCours) { enCours = true; majEtat(); try { await synchroniser(); } finally { enCours = false; majEtat(); } }
        break;
      case 'nouveau': ouvrirFormulaire(null); break;
      case 'detail': ouvrirDetail(n, el.getAttribute('data-cle')); break;
      case 'modifier': ouvrirFormulaire(trouverCours(n)); break;
      case 'fermer': case 'fermervoile': fermerPanneau(); break;
      case 'soumettre': fermerPanneau(); ajouterOp('cours.soumettre', { nums: [n] }, 'Envoi en validation du n° ' + n); break;
      case 'valider1': fermerPanneau(); ajouterOp('cours.valider', { nums: [n] }, 'Validation du n° ' + n); break;
      case 'revoir1': demanderCommentaire([n]); break;
      case 'supprimer':
        if (confirm('Supprimer le cours n° ' + n + ' ?')) { fermerPanneau(); ajouterOp('cours.supprimer', { n: n }, 'Suppression du n° ' + n); }
        break;
      case 'annulerenvoi': {
        const cle = el.getAttribute('data-cle');
        if (enCours && S.outbox[0] && S.outbox[0].cle === cle) { toast('Envoi déjà en cours : impossible de l\'annuler.', true); break; }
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
      case 'notif': if (n && trouverCours(n)) ouvrirDetail(n); break;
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
      case 'deconnexion': deconnexion(); break;

      /* Mon e-mail */
      case 'monmail': {
        const u = moi();
        ouvrirPanneau('<h2>Mon adresse e-mail</h2><p class="petit">Elle sert aux e-mails de l\'appli et à l\'abonnement à l\'agenda de la section.</p>' +
          '<div class="champ large"><input type="email" id="monMail" value="' + esc(u.email) + '" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="prenom.nom@exemple.fr"></div>' +
          '<p id="errMail" class="alerte rouge" style="display:none;margin-top:10px"></p>' +
          '<div class="btns"><button class="btn principal" data-act="monmailok">Enregistrer</button><button class="btn contour" data-act="fermer">Annuler</button></div>');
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
          fermerPanneau(); ajouterOp('user.modifier', { id: id, email: email, roles: roles, niveaux: niveaux, actif: actif, mails: f.mails.checked }, 'Modification de ' + x.nom);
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
        const enCoursSoiree = S.soiree.onglets.filter(x => !x.archive && ongletModifie(x)).length;
        if (enCoursSoiree && !confirm(enCoursSoiree + ' fiche(s) non archivée(s) seront fermées sur cet appareil. Continuer ?')) break;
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
        if (ongletModifie(o) && !confirm('Cette fiche n\'est pas archivée : la fermer efface ce qui a été saisi sur cet appareil. Fermer quand même ?')) break;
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
        o.p[niv].modifie = true; majLigneJsp(o, niv, jid); sauverBientot(); break;
      }
      case 'note': {
        const niv = el.getAttribute('data-niv'), jid = el.getAttribute('data-jid'), k = el.getAttribute('data-k'), v = Number(el.getAttribute('data-v')), l = o.p[niv].lignes[jid];
        l[k] = Number(l[k]) === v ? '' : v; o.p[niv].modifie = true; majLigneJsp(o, niv, jid); sauverBientot(); break;
      }
      case 'envoyerpres': {
        const niv = el.getAttribute('data-niv'), p = o.p[niv];
        const lignes = jspDuNiveau(niv).map(j => Object.assign({ jid: j.id }, p.lignes[j.id]));
        p.enAttente = ajouterOp('seance.presences', { seance: { date: S.soiree.date, niveau: niv, type: p.type, intitule: p.intitule, encadrants: moi().nom, lignes: lignes } },
          'Présences ' + niv + ' du ' + S.soiree.date.split('-').reverse().join('/'), 'eval', { onglet: o.id, niveau: niv });
        p.modifie = false; sauver(); rendre(); break;
      }
      case 'effauto': o.f.effectifManuel = false; o.f.effectif = ''; sauver(); rendre(); break;
      case 'addmat': {
        const m = S.dataF.materiel.find(x => x.ref === el.getAttribute('data-ref'));
        if (!m || o.f.materiel.length >= MAX_MAT) break;
        if (o.f.materiel.some(x => x.ref === m.ref)) { toast('Déjà dans la liste.'); break; }
        const ld = leaderDuCours(o);
        o.f.materiel.push({ ref: m.ref, veh: m.veh, des: m.des, operationnel: 'Oui', etat: 'Conforme', rearmement: 'OK', respAcquisition: ld, respRearmement: ld, remarques: '' });
        sauver(); rendre(); break;
      }
      case 'addmatlibre': {
        const i = document.getElementById('matLibre'), des = (i.value || '').trim();
        if (!des || o.f.materiel.length >= MAX_MAT) break;
        const ld = leaderDuCours(o);
        o.f.materiel.push({ ref: '', veh: '', des: des, operationnel: 'Oui', etat: 'Conforme', rearmement: 'OK', respAcquisition: ld, respRearmement: ld, remarques: '' });
        sauver(); rendre(); break;
      }
      case 'delmat': o.f.materiel.splice(Number(el.getAttribute('data-i')), 1); sauver(); rendre(); break;
      case 'archiver': archiver(o); break;
      case 'viderfiche': {
        if (!o || o.archive || o.archiveEnAttente) break;
        if (!confirm('Vider la fiche de suivi ' + o.niveau + ' ?\nTout ce qui a été saisi dans la fiche est effacé de cet appareil, rien n\'est archivé. Les présences ne sont pas touchées.')) break;
        o.f = preremplir(ficheVide(), S.soiree.date, o.niveau); matFiltre = { veh: '', q: '' };
        sauver(); rendre(); window.scrollTo(0, 0); toast('Fiche ' + o.niveau + ' vidée.'); break;
      }
      case 'annulerarchivage': {
        const cle = o.archiveEnAttente;
        if (enCours && S.outbox[0] && S.outbox[0].cle === cle) { toast('Envoi déjà en cours : impossible de l\'annuler.', true); break; }
        S.outbox = S.outbox.filter(x => x.cle !== cle); o.archiveEnAttente = null; o.f.confirme = false; sauver(); rendre(); break;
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
    const o = ongletActif();
    switch (act) {
      case 'prepdate': { const p = propositions(el.value || auj()); prep = { date: el.value || auj(), n: Math.max(1, Math.min(MAX_ONGLETS, p.niveaux.length)), niveaux: p.niveaux.slice() }; rendre(); break; }
      case 'prepn': prep.n = Number(el.value); rendre(); break;
      case 'prepniv': prep.niveaux[Number(el.getAttribute('data-i'))] = el.value; break;
      case 'ongletniveau': {
        const vide = !ongletModifie(o);
        o.niveau = el.value; o.p = {};
        if (vide) o.f = preremplir(ficheVide(), S.soiree.date, o.niveau);
        sauver(); rendre(); break;
      }
      case 'matveh': matFiltre.veh = el.value; const r = document.getElementById('matRes'); if (r) r.innerHTML = resultatsMateriel(); break;
    }
  }

  /** Saisie dans la fiche ou les présences : l'état est mis à jour et gardé sur l'appareil, sans redessiner l'écran. */
  function majChamp(ev) {
    const el = ev.target, d = el.dataset || {}, o = ongletActif();
    if ((d.matq || d.archq) && ev.type !== 'input') return; // la liste ne se redessine qu'en tapant (sinon le bouton touché disparaît sous le doigt)
    if (d.matq) { matFiltre.q = el.value; const r = document.getElementById('matRes'); if (r) r.innerHTML = resultatsMateriel(); return; }
    if (d.archq) { archQ = el.value; const r = document.getElementById('archRes'); if (r && S.dataF) { const q = archQ.trim().toLowerCase(); r.innerHTML = listeArchives(S.dataF.index.filter(x => !q || [x.id, x.date.split('-').reverse().join('/'), x.niveau, x.scrib, x.lieu, x.encadrants, x.sequences.join(' ')].join(' ').toLowerCase().indexOf(q) >= 0)); } return; }
    if (!o || vue !== 'soiree') return;
    const f = o.f;
    if (d.f) {
      f[d.f] = el.type === 'checkbox' ? el.checked : el.value;
      if (d.f === 'effectif') f.effectifManuel = true;
      if (d.f === 'sinistre' && ev.type === 'change') { sauver(); rendre(); return; }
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
    } else if (d.pf) {
      const p = o.p[d.niv]; if (p) { p[d.pf] = el.value; p.modifie = true; }
    } else if (d.pl) {
      const p = o.p[d.niv]; if (p && p.lignes[d.jid]) { p.lignes[d.jid][d.pl] = el.value; p.modifie = true; }
    } else return;
    majCalculs(); sauverBientot();
  }

  function marquerLu() {
    const ids = (S.data.notifs || []).filter(x => !x.lu).map(x => x.id);
    if (!ids.length) return;
    setTimeout(() => { S.data.notifs.forEach(x => x.lu = true); sauver(); if (vue !== 'notifs') rendre(); }, 1500);
    ajouterOp('notifs.lu', { ids: ids }, 'Notifications lues');
  }

  document.addEventListener('click', ev => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.getAttribute('data-act');
    if (act === 'sel') return; // géré par « change »
    if (act === 'fermervoile' && ev.target !== el) return;
    ev.preventDefault();
    agir(act, el);
  });
  document.addEventListener('change', ev => {
    const el = ev.target;
    if (el.matches && el.matches('[data-act="sel"]')) return agir('sel', el);
    const a = el.getAttribute && el.getAttribute('data-act-change');
    if (a) return agirChange(a, el);
    majChamp(ev);
  });
  document.addEventListener('input', ev => { if (ev.target.tagName !== 'SELECT' && ev.target.type !== 'checkbox') majChamp(ev); });

  /* ---------- Démarrage et synchro automatique ---------- */
  window.addEventListener('online', () => { horsLigne = false; traiterFile(); if (!S.outbox.length) synchroniser(); });
  window.addEventListener('offline', () => { horsLigne = true; majEtat(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.code) { if (S.outbox.length) traiterFile(); else synchroniser(); } else sauver(); });
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !S.code || enCours) return;
    if (S.outbox.length) traiterFile();
    else if (!S.derniereSync || Date.now() - new Date(S.derniereSync).getTime() > 5 * 60e3) synchroniser();
  }, 30e3);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });
  rendre();
  if (S.code) { if (S.outbox.length) traiterFile(); else synchroniser(); }
  window.__appli = { etat: () => S, traiterFile: traiterFile }; // utile pour le dépannage
})();
