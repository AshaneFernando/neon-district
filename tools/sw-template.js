// Keeps downloaded game files for next time and for playing solo offline.
// Each file is stored under a fingerprint of its contents, so files from two releases are never mixed.
const FILES = __FILES__;
const CACHE = 'calder-files';
const root = new URL('./', self.location).href;
const keyFor = (path) => `${root}${path}?v=${FILES[path]}`;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    // Asked for as the folder, because servers redirect index.html and browsers refuse a saved redirect.
    const page = await fetch(root, { cache: 'no-cache' });
    if (!page.ok) throw new Error('The page could not be saved');
    await cache.put(keyFor('index.html'), page);
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const wanted = new Set(Object.keys(FILES).map(keyFor));
    for (const request of await cache.keys()) if (!wanted.has(request.url)) await cache.delete(request);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(root) || request.headers.has('range')) return;
  if (request.mode === 'navigate') {
    // The page itself always comes from the network when there is one, so updates arrive at once.
    event.respondWith(fetch(request).catch(async () => (await caches.match(keyFor('index.html'))) ?? Response.error()));
    return;
  }
  const path = url.href.slice(root.length).split(/[?#]/)[0];
  if (!FILES[path]) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(keyFor(path));
    if (saved) return saved;
    const answer = await fetch(request, { cache: 'no-cache' });
    if (answer.status === 200) event.waitUntil(cache.put(keyFor(path), answer.clone()).catch(() => undefined));
    return answer;
  })());
});
