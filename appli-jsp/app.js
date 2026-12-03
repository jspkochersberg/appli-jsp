/* Appli JSP Truchtersheim — v1.0 (étape 1 : socle + planning)
 * Les données viennent des Google Sheets via l'API ; l'appareil garde une copie pour travailler hors réseau.
 * Toute modification passe par une « file d'envoi » : chaque opération porte une clé unique,
 * le serveur l'exécute une seule fois même si elle est renvoyée après une coupure. */
(function () {
  'use strict';
  const CFG = window.APPLI_CONFIG || {};
  const API = CFG.API_PLANNING;
  const STOCK = 'appliJSP.v1';
  const ST = { VAL: 'Validé', ATT: 'En attente de validation', REV: 'À revoir', BROU: 'Brouillon' };
  const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

  class ErreurReseau extends Error { }
  const app = document.getElementById('app');
  const couche = document.createElement('div'); couche.id = 'couche'; document.body.appendChild(couche);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12));

  /* ---------- État conservé sur l'appareil ---------- */
  let S = {};
  try { S = JSON.parse(localStorage.getItem(STOCK)) || {}; } catch (e) { S = {}; }
  S.outbox = S.outbox || []; S.refus = S.refus || [];
  S.filtres = Object.assign({ niveau: 'Tous', periode: 'avenir', mes: false }, S.filtres || {});
  let vue = 'planning', enCours = false, horsLigne = !navigator.onLine, derniereErreur = '';
  const selection = new Set();

  function sauver() {
    try { localStorage.setItem(STOCK, JSON.stringify(S)); }
    catch (e) { toast('Mémoire de l\'appareil pleine : les données n\'ont pas pu être gardées.', true); }
  }

  /* ---------- Réseau ---------- */
  async function appel(action, extra) {
    if (!API || /COLLER_ICI/.test(API)) throw new ErreurReseau('Adresse de l\'API non réglée (config.js).');
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 45000);
    try {
      const r = await fetch(API, { method: 'POST', redirect: 'follow', signal: ctl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: action, code: S.code }, extra || {})) });
      const txt = await r.text();
      try { return JSON.parse(txt); } catch (e) { throw new ErreurReseau('Réponse inattendue du serveur.'); }
    } catch (e) {
      if (e instanceof ErreurReseau) throw e;
      throw new ErreurReseau(e && e.name === 'AbortError' ? 'Le serveur ne répond pas.' : 'Pas de réseau.');
    } finally { clearTimeout(t); }
  }

  function appliquer(rep) {
    if (!S.data) return;
    if (rep.cours) S.data.cours = rep.cours;
    if (rep.notifs) S.data.notifs = rep.notifs;
    if (typeof rep.agenda === 'boolean') S.data.user.agenda = rep.agenda;
  }

  async function synchroniser() {
    if (!S.code) return;
    if (S.outbox.length) return traiterFile();
    try {
      const rep = await appel('sync');
      horsLigne = false;
      if (rep.auth === false) return deconnexionForcee();
      if (!rep.ok) { derniereErreur = rep.erreur || 'Erreur du serveur.'; majEtat(); return; }
      S.data = rep; S.derniereSync = new Date().toISOString(); derniereErreur = '';
      sauver(); rendre();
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
        try { rep = await appel(op.action, Object.assign({ cle: op.cle }, op.donnees)); }
        catch (e) { horsLigne = true; derniereErreur = e.message; op.essais = (op.essais || 0) + 1; sauver(); break; }
        horsLigne = false;
        if (rep.auth === false) { enCours = false; deconnexionForcee(); return; }
        if (!rep.ok && /occupé/i.test(rep.erreur || '')) { derniereErreur = rep.erreur; break; }
        S.outbox.shift();
        if (rep.ok) {
          appliquer(rep);
          const av = rep.avertissements && rep.avertissements.length ? '\n⚠️ ' + rep.avertissements.join('\n⚠️ ') : '';
          if (rep.message && !rep.deja) toast(rep.message + av);
        } else {
          S.refus.unshift({ quand: new Date().toISOString(), libelle: op.libelle, erreur: rep.erreur, op: op });
          toast('Refusé : ' + rep.erreur, true);
        }
        sauver(); rendre();
      }
    } finally { enCours = false; }
    if (!S.outbox.length && !horsLigne) await synchroniser(); else majEtat();
  }

  function ajouterOp(action, donnees, libelle) {
    S.outbox.push({ cle: uuid(), action: action, donnees: donnees, libelle: libelle, cree: new Date().toISOString() });
    sauver(); rendre(); traiterFile();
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
      vue = 'planning'; sauver(); rendre(); traiterFile(); return null;
    } catch (e) { S.code = ancien; return e.message + ' La première connexion doit se faire avec du réseau.'; }
  }

  function deconnexion() {
    if (S.outbox.length && !confirm(S.outbox.length + ' modification(s) pas encore envoyée(s) seront perdues. Se déconnecter quand même ?')) return;
    S = { outbox: [], refus: [], filtres: S.filtres };
    sauver(); fermerPanneau(); rendre();
  }

  function deconnexionForcee() {
    S.code = null; S.data = null; sauver(); fermerPanneau(); rendre();
    toast('Ton code n\'est plus valide. Demande un nouveau code au responsable pédagogique.' +
      (S.outbox.length ? '\nTes ' + S.outbox.length + ' modification(s) en attente seront envoyées après reconnexion.' : ''), true);
  }

  /* ---------- Outils d'affichage ---------- */
  function dObj(iso) { const p = String(iso).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2], 12); }
  function auj() { const t = new Date(); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); }
  function dateLongue(iso) { const d = dObj(iso); return JOURS[d.getDay()] + ' ' + d.getDate() + ' ' + MOIS[d.getMonth()] + ' ' + d.getFullYear(); }
  function duree(h) { if (h == null) return '?'; const m = Math.round(h * 60); return Math.floor(m / 60) + 'h' + (m % 60 ? pad(m % 60) : ''); }
  function heureCourte(iso) { const d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function quand(iso) {
    const d = new Date(iso), j = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
    return (j === 0 ? 'aujourd\'hui' : j === 1 ? 'hier' : d.getDate() + '/' + pad(d.getMonth() + 1)) + ' à ' + heureCourte(iso);
  }
  function cyclesDe(t) { if (!t || t === 'Toutes tranches') return ['JSP1', 'JSP2', 'JSP3', 'JSP4']; return t.match(/JSP[1-4]/g) || ['JSP1', 'JSP2', 'JSP3', 'JSP4']; }
  function classeStatut(s) { return s === ST.VAL ? 'valide' : s === ST.ATT ? 'attente' : s === ST.REV ? 'revoir' : s === ST.BROU ? 'brouillon' : 'envoi'; }
  function libStatut(s) { return s === ST.ATT ? 'À valider' : s; }
  function toast(msg, err) {
    const el = document.createElement('div'); el.className = 'toast' + (err ? ' err' : ''); el.textContent = msg;
    document.getElementById('toasts').appendChild(el);
    setTimeout(() => el.remove(), err ? 7000 : 4500);
  }

  /** Cours du serveur + modifications pas encore envoyées (affichées comme « envoi en attente »). */
  function coursAffiches() {
    const d = S.data, liste = d.cours.map(c => Object.assign({}, c)), parN = {};
    liste.forEach(c => parN[c.n] = c);
    S.outbox.forEach(op => {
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
  function rendre() {
    if (!S.code || !S.data) return rendreConnexion();
    const d = S.data, dr = d.droits;
    const nbVal = dr.valider ? coursAffiches().filter(c => c.statut === ST.ATT).length : 0;
    const nbNotif = (d.notifs || []).filter(n => !n.lu).length;
    let contenu = '';
    if (vue === 'valider' && dr.valider) contenu = vueValider();
    else if (vue === 'notifs') contenu = vueNotifs();
    else if (vue === 'profil') contenu = vueProfil();
    else { vue = 'planning'; contenu = vuePlanning(); }
    const onglet = (id, ico, lib, n) => '<button data-act="vue" data-v="' + id + '" class="' + (vue === id ? 'actif' : '') + '"><span class="ico">' + ico +
      '</span>' + lib + (n ? '<span class="pastille">' + n + '</span>' : '') + '</button>';
    app.innerHTML =
      '<header class="entete"><h1>' + esc(d.section || 'Gestion section JSP') + '</h1><div class="sous">' + esc(d.user.nom) + '</div></header>' +
      '<button class="etat" id="etat" data-act="actualiser"></button>' +
      '<main>' + contenu + '</main>' +
      (vue === 'planning' && dr.proposer ? '<button class="fab" data-act="nouveau">＋ Cours</button>' : '') +
      '<nav class="nav">' + onglet('planning', '📅', 'Planning') + (dr.valider ? onglet('valider', '✅', 'À valider', nbVal) : '') +
      onglet('notifs', '🔔', 'Notifications', nbNotif) + onglet('profil', '👤', 'Profil') + '</nav>';
    majEtat();
  }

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
  }

  function carteCours(c, avecCase) {
    const d = dObj(c.date), moi = S.data.user.nom;
    const equipe = [c.leader, c.enc2, c.enc3].filter(Boolean);
    const id = c.n ? 'data-n="' + c.n + '"' : 'data-cle="' + esc(c.cle) + '"';
    const st = c.envoi && c.n ? '<span class="statut envoi">⏳ envoi</span>' : '<span class="statut ' + classeStatut(c.statut) + '">' + esc(libStatut(c.statut)) + '</span>';
    const corps = '<div class="jour"><div class="j">' + d.getDate() + '</div><div class="s">' + JOURS[d.getDay()] + '</div></div><div class="corps">' +
      '<div class="ligne-haut"><span class="badge">' + esc(c.tranche) + '</span>' + st + (c.duree == null ? '<span class="statut revoir">durée à corriger</span>' : '') + '</div>' +
      '<div class="titre">' + esc(c.theme) + '</div>' +
      '<div class="meta">' + esc(c.heure || '—') + ' · ' + duree(c.duree) + ' · ' + esc(c.lieu || '—') + '</div>' +
      '<div class="meta">' + (equipe.length ? equipe.map(p => p === moi ? '<b>' + esc(p) + '</b>' : esc(p)).join(', ') : 'Aucun encadrant désigné') + '</div></div>';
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
    const d = S.data, f = S.filtres, moi = d.user.nom, today = auj();
    let cours = coursAffiches();
    if (!d.droits.proposer) cours = cours.filter(c => c.statut === ST.VAL);
    if (f.niveau !== 'Tous') cours = cours.filter(c => cyclesDe(c.tranche).indexOf(f.niveau) >= 0);
    if (f.mes) cours = cours.filter(c => [c.leader, c.enc2, c.enc3].indexOf(moi) >= 0);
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

  function vueProfil() {
    const d = S.data, u = d.user;
    const roles = { PEDA: 'Responsable pédagogique', PLAN: 'Responsable planning', NIV: 'Responsable de niveau', ENC: 'Encadrant' };
    const file = S.outbox.length ? '<ul class="file">' + S.outbox.map(o => '<li>' + esc(o.libelle) + ' <span class="petit">(' + esc(quand(o.cree)) + ')</span></li>').join('') + '</ul>' : '<p class="petit">Rien en attente : tout est envoyé.</p>';
    const refus = S.refus.length ? '<div class="bloc"><h3>Envois refusés par le serveur</h3>' + S.refus.map((r, i) =>
      '<div class="alerte rouge"><b>' + esc(r.libelle) + '</b><br>' + esc(r.erreur) + '<br>' +
      (r.op.action === 'cours.enregistrer' ? '<button class="btn lien" data-act="reprendre" data-i="' + i + '">Reprendre la saisie</button> · ' : '') +
      '<button class="btn lien" data-act="oublierrefus" data-i="' + i + '">Effacer</button></div>').join('') + '</div>' : '';
    return '<div class="bloc"><h3>' + esc(u.nom) + '</h3><div class="petit">' + u.roles.map(r => roles[r]).filter(Boolean).reverse().join(' · ') +
      (u.niveaux.length ? ' (' + u.niveaux.join(', ') + ')' : '') + '</div><div class="petit">' + esc(u.email || 'Pas d\'e-mail enregistré') + '</div></div>' +
      '<div class="bloc"><h3>Agenda de la section</h3><p class="petit">Les cours validés de « ' + esc(d.agenda && d.agenda.nom || 'Planning JSP') + ' » dans ton propre agenda, mis à jour automatiquement.</p>' +
      (u.agenda ? '<div class="btns"><a class="btn principal" style="text-align:center;text-decoration:none" href="' + esc(d.agenda.lien) + '" target="_blank" rel="noopener">Ouvrir dans Google Agenda</a>' +
        '<button class="btn contour" data-act="agenda" data-v="non">Me désabonner</button></div>'
        : '<div class="btns"><button class="btn principal" data-act="agenda" data-v="oui"' + (u.email ? '' : ' disabled') + '>M\'abonner</button></div>') + '</div>' +
      refus +
      '<div class="bloc"><h3>Synchronisation</h3><p class="petit">Dernière mise à jour : ' + (S.derniereSync ? esc(quand(S.derniereSync)) : 'jamais') + '</p>' + file +
      '<div class="btns"><button class="btn contour" data-act="actualiser">Actualiser</button><button class="btn contour" data-act="deconnexion">Se déconnecter</button></div></div>' +
      '<p class="petit" style="text-align:center">Gestion section JSP · version ' + esc(CFG.VERSION || '') + ' · API ' + esc(d.version || '') + '</p>';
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

  /* ---------- Panneaux (détail, formulaire, commentaire) ---------- */
  function ouvrirPanneau(html) {
    couche.innerHTML = '<div class="voile" data-act="fermervoile"><div class="panneau" role="dialog">' +
      '<button class="fermer" data-act="fermer" aria-label="Fermer">✕</button>' + html + '</div></div>';
  }
  function fermerPanneau() { couche.innerHTML = ''; }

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

  function options(liste, choisi, vide) {
    return (vide !== undefined ? '<option value="">' + esc(vide) + '</option>' : '') +
      liste.map(x => { const v = typeof x === 'object' ? x.v : x, t = typeof x === 'object' ? x.t : x; return '<option value="' + esc(v) + '"' + (String(v) === String(choisi) ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('');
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
      '<button class="btn contour" type="button" data-suite="brouillon">' + (c.n && dr.valider ? 'Enregistrer' : 'Brouillon') + '</button>' +
      '<button class="btn principal" type="button" data-suite="envoyer">Envoyer en validation</button>' +
      (dr.valider ? '<button class="btn vert" type="button" data-suite="valider">Enregistrer et valider</button>' : '') + '</div></div></form>');
    const f = document.getElementById('fCours');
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
    switch (act) {
      case 'vue': vue = el.getAttribute('data-v'); selection.clear(); rendre(); window.scrollTo(0, 0); if (vue === 'notifs') marquerLu(); break;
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
      case 'fermer': fermerPanneau(); break;
      case 'fermervoile': fermerPanneau(); break;
      case 'soumettre': fermerPanneau(); ajouterOp('cours.soumettre', { nums: [n] }, 'Envoi en validation du n° ' + n); break;
      case 'valider1': fermerPanneau(); ajouterOp('cours.valider', { nums: [n] }, 'Validation du n° ' + n); break;
      case 'revoir1': demanderCommentaire([n]); break;
      case 'supprimer':
        if (confirm('Supprimer le cours n° ' + n + ' ?')) { fermerPanneau(); ajouterOp('cours.supprimer', { n: n }, 'Suppression du n° ' + n); }
        break;
      case 'annulerenvoi': {
        const cle = el.getAttribute('data-cle');
        if (enCours && S.outbox[0] && S.outbox[0].cle === cle) { toast('Envoi déjà en cours : impossible de l\'annuler.', true); break; }
        S.outbox = S.outbox.filter(o => o.cle !== cle); sauver(); fermerPanneau(); rendre(); toast('Envoi annulé.'); break;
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
    }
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
  document.addEventListener('change', ev => { const el = ev.target; if (el.matches && el.matches('[data-act="sel"]')) agir('sel', el); });

  /* ---------- Démarrage et synchro automatique ---------- */
  window.addEventListener('online', () => { horsLigne = false; traiterFile(); if (!S.outbox.length) synchroniser(); });
  window.addEventListener('offline', () => { horsLigne = true; majEtat(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.code) { if (S.outbox.length) traiterFile(); else synchroniser(); } });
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
