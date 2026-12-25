// CourtHub service worker: opens the app fast and keeps the menu readable without a connection.
//
// What it keeps is only what anyone may see: the app's own files, and each business's public name and menu. Orders,
// sales, staff screens' data and who is signed in always come from the server and are never stored here. Sending an
// order or taking a payment always needs a connection.
const BUILD = self.__BUILD__; // { version, shell: [files the first page needs] }, filled in by plugin.js
const FILES = `ch-files-${BUILD.version}`;
const PUBLIC = 'ch-public-v1';
const PICTURES = 'ch-pictures-v1';
const PAGE = '/index.html';
const WEEK = 7 * 24 * 3600e3;

const isFile = u => u.pathname.startsWith('/assets/');
const isPublic = u => u.pathname === '/api/site' || /^\/api\/public\/courts\/[^/]+$/.test(u.pathname);
const isPicture = u => u.searchParams.has('v') && (/^\/api\/public\/(items|categories)\/[^/]+\/image$/.test(u.pathname)
  || /^\/api\/public\/courts\/[^/]+\/cover$/.test(u.pathname));
// Addresses that are not pages of the app.
const notPage = u => /^\/(api|pwa|assets|internal)(\/|$)/.test(u.pathname);

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const files = await caches.open(FILES);
    await Promise.all([files.add(new Request(PAGE, { cache: 'reload' })), files.addAll(BUILD.shell)]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    // The version before this one stays until the next update: tabs still open may be running it.
    const old = (await caches.keys()).filter(k => k.startsWith('ch-files-') && k !== FILES);
    await Promise.all(old.slice(0, -1).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function put(cacheName, request, response, max) {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(request, response);
    if (max) { const keys = await cache.keys(); await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map(k => cache.delete(k))); }
  } catch { /* storage is full or not allowed: the app works without it */ }
}

/** Built files and versioned pictures never change under the same address. */
async function keptFirst(e, cacheName, max) {
  const hit = await caches.match(e.request);
  if (hit) return hit;
  const r = await fetch(e.request);
  if (r.status === 200) e.waitUntil(put(cacheName, e.request, r.clone(), max));
  return r;
}

/** Always the newest from the server; the saved copy only when the server cannot be reached. */
async function newestFirst(e) {
  let r, failure;
  try { r = await fetch(e.request); } catch (x) { failure = x; }
  if (r?.status === 200) { e.waitUntil(put(PUBLIC, e.request, r.clone(), 20)); return r; }
  if (r && r.status < 500) {
    // The business is gone or closed its page: its saved menu must not come back later.
    if (r.status === 403 || r.status === 404) e.waitUntil(caches.open(PUBLIC).then(c => c.delete(e.request)));
    return r;
  }
  const saved = await (await caches.open(PUBLIC)).match(e.request);
  const at = Date.parse(saved?.headers.get('date') || '');
  if (saved && Date.now() - at < WEEK) return saved;
  if (r) return r;
  throw failure;
}

/** A page of the app: from the server, or the saved one when that fails or takes too long. */
async function page(e) {
  const fromServer = fetch(e.request).then(r => { if (r.status >= 500) throw new Error('unavailable'); return r; });
  const slow = new Promise((_, no) => { setTimeout(() => no(new Error('slow')), 5000); });
  try { return await Promise.race([fromServer, slow]); } catch {
    return (await (await caches.open(FILES)).match(PAGE)) || fetch(e.request);
  }
}

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  if (e.request.mode === 'navigate') { if (!notPage(u)) e.respondWith(page(e)); return; }
  if (isFile(u)) e.respondWith(keptFirst(e, FILES));
  else if (isPicture(u)) e.respondWith(keptFirst(e, PICTURES, 150));
  else if (isPublic(u)) e.respondWith(newestFirst(e));
  // Everything else goes straight to the server, as if there were no service worker.
});

// The first page was loaded before this worker existed: keep what it already showed.
self.addEventListener('message', e => {
  if (e.data?.type !== 'keep' || !Array.isArray(e.data.urls)) return;
  e.waitUntil(Promise.all(e.data.urls.slice(0, 80).map(async url => {
    try {
      const u = new URL(url);
      if (u.origin !== self.location.origin) return;
      const [name, max] = isFile(u) ? [FILES] : isPicture(u) ? [PICTURES, 150] : isPublic(u) ? [PUBLIC, 20] : [];
      if (!name || (name !== PUBLIC && await caches.match(url))) return;
      const r = await fetch(url);
      if (r.status === 200) await put(name, url, r, max);
    } catch { /* it will be kept the next time it is used */ }
  })));
});
