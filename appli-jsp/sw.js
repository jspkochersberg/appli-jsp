// Service worker : l'appli s'ouvre tout de suite, même sans réseau.
// v1.18 : les fichiers de l'appli sont servis depuis le téléphone (affichage immédiat) et remis à jour en arrière-plan.
// config.js passe toujours par le réseau d'abord : c'est lui qui annonce une nouvelle version (l'appli se recharge alors toute seule).
const CACHE = 'appli-jsp-v1.20.0';
const FICHIERS = ['./', 'index.html', 'styles.css', 'app.js', 'aide.js', 'config.js', 'manifest.webmanifest',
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
