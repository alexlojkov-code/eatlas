/* Eatlas — service worker: приложение открывается и работает без интернета.
   - страница: сначала сеть (свежая версия), без сети или при долгом ответе — сохранённая копия;
   - файлы приложения с версией в адресе (?v=N): из кэша, копия не устаревает;
   - файлы без версии (manifest, иконки): из кэша, с обновлением в фоне;
   - шрифты Google: из кэша после первой загрузки;
   - /api/* никогда не кэшируется: дневник хранится в браузере, а синхронизация сама дождётся сети.
   Список файлов берётся из index.html, поэтому при новой версии здесь ничего менять не нужно. */

const CACHE = 'eatlas-app';
const FONTS = 'eatlas-fonts';
const NET_TIMEOUT = 3500;

// файлы, на которые ссылается страница (src/href своего сайта)
function assetsOf(html) {
  const out = new Set();
  for (const m of html.matchAll(/(?:src|href)="([^"#:]+)"/g)) {
    const u = new URL(m[1], self.location.origin);
    if (u.origin === self.location.origin && u.pathname !== '/' && !u.pathname.startsWith('/api/')) out.add(u.pathname + u.search);
  }
  return [...out];
}

// докачать файлы новой версии и убрать старые версии тех же файлов
async function syncAssets(html) {
  const cache = await caches.open(CACHE);
  const list = assetsOf(html);
  await Promise.all(list.map(async url => {
    if (await cache.match(url)) return;
    try { const r = await fetch(url, { cache: 'no-cache' }); if (r.ok) await cache.put(url, r); } catch (e) {}
  }));
  const want = new Map(list.map(u => { const x = new URL(u, self.location.origin); return [x.pathname, x.search]; }));
  for (const req of await cache.keys()) {
    const u = new URL(req.url);
    if (want.has(u.pathname) && want.get(u.pathname) !== u.search) await cache.delete(req);
  }
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const r = await fetch('/', { cache: 'no-cache' });
    if (!r.ok) throw new Error('index ' + r.status);
    const html = await r.clone().text();
    await (await caches.open(CACHE)).put('/', r);
    await syncAssets(html);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE && k !== FONTS) await caches.delete(k);
    await self.clients.claim();
  })());
});

const timeout = ms => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));

async function page(e) {
  const cache = await caches.open(CACHE);
  const url = new URL(e.request.url);
  const key = url.pathname === '/' || url.pathname === '/index.html' ? '/' : url.pathname;
  const net = fetch(e.request).then(async r => {
    if (r.ok && r.type === 'basic') {
      await cache.put(key, r.clone());
      if (key === '/') e.waitUntil(r.clone().text().then(syncAssets));
    }
    return r;
  });
  try { return await Promise.race([net, timeout(NET_TIMEOUT)]); }
  catch (err) {
    const hit = await cache.match(key) || (key.endsWith('.html') ? null : await cache.match('/'));
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net; // копии нет — ждём сеть как обычно
  }
}

async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok || r.type === 'opaque') cache.put(req, r.clone()).catch(() => {});
  return r;
}

// файлы без версии в адресе (manifest, иконки): отдаём копию сразу и обновляем её в фоне
async function fresh(e) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(e.request);
  const net = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()).catch(() => {}); return r; });
  if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
  return net;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/tests/') || url.pathname === '/sw.js') return;
    if (req.mode === 'navigate') return e.respondWith(page(e));
    if (/\.(js|css|png|svg|webmanifest|json|woff2?)$/.test(url.pathname))
      return e.respondWith(/[?&]v=/.test(url.search) ? cacheFirst(req, CACHE) : fresh(e));
    return;
  }
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') e.respondWith(cacheFirst(req, FONTS));
});
