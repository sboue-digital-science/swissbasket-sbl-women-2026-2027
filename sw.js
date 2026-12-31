// Service worker of the SB League Women 2026-27 app.
// - The page, the data files (dash*.json) and the team calendars (cal/*.ics) are fetched from the network first, so the app always shows
//   the latest game day when online; the last copy seen is used offline.
// - Everything else of the app (basemap, flags, logos, icons, D3, fonts) is served from the cache first.
// When you change any of those cached-first files, raise SHELL_VERSION so every phone fetches them again.
const SHELL_VERSION = 'v4';
const SHELL = `sbl-shell-${SHELL_VERSION}`;
const DATA = 'sbl-data';

const SHELL_FILES = [
  'europe.json', 'flags.json', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-64.png',
  'logos/AKA.png', 'logos/BAD.png', 'logos/ELF.png', 'logos/ESP.png', 'logos/GC.png', 'logos/GEN.png', 'logos/HEL.png', 'logos/NBF.png', 'logos/RIV.png', 'logos/TTT.png',
  'https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js'
];
const DATA_FILES = ['./', 'dash.json'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    // one file failing (e.g. a logo renamed) must not stop the whole install
    await Promise.all(SHELL_FILES.map(u => shell.add(u).catch(() => {})));
    const data = await caches.open(DATA);
    await Promise.all(DATA_FILES.map(u => data.add(new Request(u, { cache: 'no-cache' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('sbl-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

const networkFirst = async req => {
  const cache = await caches.open(DATA);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req.mode === 'navigate' ? './' : req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
};

const cacheFirst = async req => {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') (await caches.open(SHELL)).put(req, res.clone());
  return res;
};

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const scope = new URL(self.registration.scope);
  if (url.origin === scope.origin && url.pathname.startsWith(scope.pathname)) {
    if (req.mode === 'navigate' || /\/(index\.html)?$/.test(url.pathname) || /\/dash(-\w+)?\.json$/.test(url.pathname) || /\/cal\/\w+\.ics$/.test(url.pathname)) e.respondWith(networkFirst(req));
    else e.respondWith(cacheFirst(req));
  } else if (url.hostname === 'cdnjs.cloudflare.com' || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(cacheFirst(req));
  }
  // anything else (LiveStats, YouTube, share links) goes straight to the network
});
