const CACHE_NAME = 'clipforge-static-v1';
const APP_BASE = new URL(self.registration.scope);
const MANIFEST_URL = new URL('asset-manifest.json', APP_BASE);
const INDEX_URL = new URL('./', APP_BASE);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const manifestResponse = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!manifestResponse.ok) throw new Error('Could not load asset manifest');
    const manifest = await manifestResponse.json();
    const files = new Set([INDEX_URL.href]);
    for (const entry of Object.values(manifest)) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.file) files.add(new URL(entry.file, APP_BASE).href);
      for (const file of [...(entry.css || []), ...(entry.assets || [])]) {
        files.add(new URL(file, APP_BASE).href);
      }
    }
    for (const url of files) {
      try {
        const response = await fetch(url, { cache: 'no-store' });
        if (response.ok) await cache.put(url, response);
      } catch (error) {
        console.warn('ClipForge cache skipped:', url, error);
      }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('clipforge-static-') && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(INDEX_URL.href, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(INDEX_URL.href)) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok && url.pathname.includes('/assets/')) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      return Response.error();
    }
  })());
});
