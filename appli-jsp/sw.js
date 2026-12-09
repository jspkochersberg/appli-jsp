// Service worker : l'appli s'ouvre même sans réseau.
// Réseau d'abord (pour recevoir tout de suite les nouvelles versions), copie locale si pas de réseau.
const CACHE = 'appli-jsp-v1.17.0';
const FICHIERS = ['./', 'index.html', 'styles.css', 'app.js', 'aide.js', 'config.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/logo-connexion.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FICHIERS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return; // l'API (Google) n'est jamais mise en cache
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 5000);
      const rep = await fetch(req, { signal: ctl.signal, cache: 'no-cache' });
      clearTimeout(t);
      if (rep.ok) cache.put(req, rep.clone());
      return rep;
    } catch (err) {
      return (await cache.match(req, { ignoreSearch: true })) || (await cache.match('index.html')) || Response.error();
    }
  })());
});
