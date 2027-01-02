// Service worker : l'appli s'ouvre tout de suite, même sans réseau.
// v1.18 : les fichiers de l'appli sont servis depuis le téléphone (affichage immédiat) et remis à jour en arrière-plan.
// config.js passe toujours par le réseau d'abord : c'est lui qui annonce une nouvelle version (l'appli se recharge alors toute seule).
const CACHE = 'appli-jsp-v1.27.0';
const FICHIERS = ['./', 'index.html', 'styles.css', 'app.js', 'aide.js', 'bandeau.js', 'config.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/logo-connexion.png'];

self.addEventListener('install', e => {
  // cache: 'reload' : on prend les fichiers sur le serveur, jamais dans le cache du navigateur
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FICHIERS.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});

async function reseau(req, cache, delai) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), delai);
  try {
    const rep = await fetch(req, { signal: ctl.signal, cache: 'no-cache' });
    if (rep.ok) await cache.put(req.url.split('?')[0], rep.clone()); // une seule copie par fichier (sans ?v=…)
    return rep;
  } finally { clearTimeout(t); }
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // l'API (Google) n'est jamais mise en cache
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // config.js : réseau d'abord (3 s), copie locale sinon
    if (/\/config\.js$/.test(url.pathname)) {
      try { return await reseau(req, cache, 3000); }
      catch (err) { return (await cache.match(req, { ignoreSearch: true })) || Response.error(); }
    }
    // Le reste : la copie du téléphone tout de suite, et une mise à jour discrète pour la prochaine ouverture
    const copie = await cache.match(req, { ignoreSearch: true });
    const maj = reseau(req, cache, 15000).catch(() => null);
    if (copie) { e.waitUntil(maj); return copie; }
    return (await maj) || (await cache.match('index.html')) || Response.error();
  })());
});


/* ---------- v1.25 : envois en arrière-plan ----------
 * L'appli range une copie de sa file d'envoi dans IndexedDB (base « appli-jsp-envois », magasin « file »).
 * Quand le réseau revient (Background Sync, Android) ou quand l'appli le demande en passant en arrière-plan, on envoie cette file
 * par lots, module par module. Les résultats sont notés dans « faits » : à sa réouverture, l'appli retire ces envois de sa file.
 * Chaque opération garde sa clé : si l'appli la renvoie aussi, le serveur ne l'exécute qu'une fois. */
const BG_BASE = 'appli-jsp-envois';
function bgOuvrir() { return new Promise((ok, ko) => { const r = indexedDB.open(BG_BASE, 1); r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains('file')) db.createObjectStore('file'); if (!db.objectStoreNames.contains('faits')) db.createObjectStore('faits'); }; r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); }); }
function bgTx(db, store, mode, fn) { return new Promise((ok, ko) => { const tx = db.transaction(store, mode), st = tx.objectStore(store); let res; const r = fn(st); if (r) r.onsuccess = () => { res = r.result; }; tx.oncomplete = () => ok(res); tx.onerror = () => ko(tx.error); }); }
const LEGER = ['id', 'n', 'ok', 'erreur', 'message', 'deja', 'maj', 'auth', 'score', 'total', 'statut', 'avertissements'];
let bgEnCours = null;
async function bgEnvoyer() {
  if (bgEnCours) return bgEnCours;
  bgEnCours = (async () => {
    const db = await bgOuvrir();
    try {
      const cles = await bgTx(db, 'file', 'readonly', st => st.getAllKeys());
      for (const k of cles || []) {
        const F = await bgTx(db, 'file', 'readonly', st => st.get(k));
        if (!F || !F.code || !F.file || !F.file.length) continue;
        const faits = [], mods = [...new Set(F.file.map(o => o.module))];
        await Promise.all(mods.map(async m => {
          const url = F.apis && F.apis[m]; if (!url || /COLLER_ICI/.test(url)) return;
          const lot = F.file.filter(o => o.module === m).slice(0, 20);
          const corps = F.jsp || lot.length === 1 ? Object.assign({}, lot[0].donnees, { action: lot[0].action, code: F.code, cle: lot[0].cle })
            : { action: 'lot', code: F.code, ops: lot.map(o => Object.assign({}, o.donnees, { cle: o.cle, action: o.action })) };
          let r; try { r = await (await fetch(url, { method: 'POST', body: JSON.stringify(corps), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' })).json(); }
          catch (e) { throw e; } // pas de réseau : le navigateur réessaiera
          const reps = F.jsp || lot.length === 1 ? [r] : (r.ok ? r.res || [] : []);
          lot.forEach((o, i) => { const x = reps[i]; if (!x || x.auth === false || (!x.ok && /occupé/i.test(x.erreur || ''))) return; const l = {}; LEGER.forEach(c => { if (x[c] !== undefined) l[c] = x[c]; }); faits.push({ cle: o.cle, rep: l }); });
        }));
        if (!faits.length) continue;
        const parti = new Set(faits.map(f => f.cle));
        await bgTx(db, 'file', 'readwrite', st => st.put(Object.assign({}, F, { file: F.file.filter(o => !parti.has(o.cle)) }), k));
        const avant = await bgTx(db, 'faits', 'readonly', st => st.get(k));
        await bgTx(db, 'faits', 'readwrite', st => st.put({ liste: ((avant && avant.liste) || []).concat(faits).slice(-500) }, k));
      }
    } finally { db.close(); }
    const cl = await self.clients.matchAll({ type: 'window' }); cl.forEach(c => c.postMessage({ t: 'envoyes' }));
  })();
  try { await bgEnCours; } finally { bgEnCours = null; }
}
self.addEventListener('sync', e => { if (e.tag === 'envois') e.waitUntil(bgEnvoyer()); });
self.addEventListener('message', e => { if (e.data && e.data.t === 'envoyer') e.waitUntil(bgEnvoyer().catch(() => { })); });

/* ---------- v1.25 : alertes (notifications envoyées par le planning via Firebase Cloud Messaging) ----------
 * Le message ne contient que des données (titre, texte, écran à ouvrir) : c'est ce service worker qui affiche la notification,
 * toujours (Safari retire l'autorisation si une notification reçue n'est pas affichée). */
self.addEventListener('push', e => {
  let j = {}; try { j = e.data ? e.data.json() : {}; } catch (er) { try { j = { data: { texte: e.data.text() } }; } catch (er2) { } }
  const d = Object.assign({}, j.notification || {}, j.data || {}), titre = d.titre || d.title || 'Appli JSP', texte = d.texte || d.body || 'Du nouveau dans l\'appli JSP.';
  e.waitUntil((async () => {
    await self.registration.showNotification(titre, { body: texte, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: d.tag || undefined, renotify: !!d.tag, data: { ouvrir: d.ouvrir || '' } });
    const cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); cl.forEach(c => c.postMessage({ t: 'alerte' }));
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const o = (e.notification.data && e.notification.data.ouvrir) || '';
  e.waitUntil((async () => {
    const cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const c = cl.find(x => new URL(x.url).pathname.indexOf(new URL(self.registration.scope).pathname) === 0) || cl[0];
    if (c) { try { await c.focus(); } catch (er) { } c.postMessage({ t: 'ouvrir', o: o }); return; }
    await self.clients.openWindow(self.registration.scope + (o ? '?ouvrir=' + encodeURIComponent(o) : ''));
  })());
});
