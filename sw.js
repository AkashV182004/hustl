/* Hustl service worker — cache-first app shell, versioned cache.
   Bump VERSION on every deploy so clients pick up the new files (and the ?v= tags in index.html: tests/version.mjs checks they match). */
const VERSION = 'hustl-v2.29.0';
const ASSETS = [
  './', './index.html', './privacy.html', './terms.html', './delete.html', './lang/ta.json', './lang/hi.json', './lang/te.json', './styles.css', './i18n.js', './app.js', './sync.js', './vnote.js', './e2e.js', './qr.js', './invite.js', './talk.js', './pics.js', './chat.js', './groups.js', './ai.js', './money.js', './goals.js', './split.js', './account.js', './summary.js', './evening.js', './report.js', './tour.js', './notify.js', './calendar.js', './planner.js', './voice.js', './when.js', './photos.js', './receipts.js', './live.js', './voicemode.js', './apps.js', './templates.js', './habits.js', './countdowns.js', './share.js', './calfeed.js', './lists.js', './streaks.js', './speak.js', './study.js', './deckshare.js', './give.js', './challenges.js', './focus.js', './search.js', './lock.js', './config.js',
  './manifest.webmanifest', './vendor/supabase.js',
  './fonts/playfair.woff2', './fonts/playfair-italic.woff2', './fonts/special-elite.woff2', './fonts/caveat.woff2', './fonts/inter.woff2',
  './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/apple-touch-icon.png', './icons/favicon.png',
  './icons/sc-task.png', './icons/sc-reminder.png', './icons/sc-spend.png', './icons/sc-ai.png', './icons/sc-chats.png', './icons/sc-voice.png',
];

self.addEventListener('install', event => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never picks up an old file.
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('hustl-') && k !== VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

// Shared from another app (the share_target in manifest.webmanifest): keep it for the page, then open Hustl to add it.
const INBOX = 'share-inbox';   // not "hustl-…": a new version mustn't delete something shared just before it
async function takeShare(req) {
  try {
    const f = await req.formData(), cache = await caches.open(INBOX);
    const text = ['title', 'text', 'url'].map(k => String(f.get(k) || '').trim().slice(0, 2000));
    await cache.put('./share/text', new Response(JSON.stringify({ title: text[0], text: text[1], url: text[2], at: Date.now() }), { headers: { 'Content-Type': 'application/json' } }));
    const photo = f.getAll('photo').find(x => x && typeof x === 'object' && /^image\//.test(x.type || '') && x.size < 30 * 1024 * 1024);
    if (photo) await cache.put('./share/photo', new Response(photo, { headers: { 'Content-Type': photo.type } }));
    else await cache.delete('./share/photo');
  } catch {}
  return Response.redirect(new URL('./?share=1#tasks', req.url).href, 303);
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/share-target')) { event.respondWith(takeShare(req)); return; }
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase API, storage, realtime: straight to network

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const page = ['privacy', 'terms', 'delete'].map(p => `./${p}.html`).find(p => url.pathname.endsWith(p.slice(1))) || './index.html';
      return (await cache.match(page)) || fetch(req);
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch (err) {
      return new Response('', { status: 504, statusText: 'Offline' });
    }
  })());
});

// A push from the server (supabase/functions/push): a reminder is due, or one was added on another device.
// If Hustl is open and in front, it rings there instead; otherwise show a notification, even with Hustl closed.
self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: 'Hustl', body: event.data ? event.data.text() : '' }; }
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const front = wins.find(w => w.focused && w.visibilityState === 'visible');
    if (front) { front.postMessage({ type: 'push', data: d }); return; }
    const due = d.kind === 'due';
    // App lock on (lock.js leaves a flag): what a chat message says stays inside Hustl.
    const quiet = (d.kind === 'chat' || d.kind === 'group') && !!(await caches.open('app-flags').then(c => c.match('./flags/lock')).catch(() => null));
    await self.registration.showNotification(d.title || 'Hustl', {
      body: quiet ? 'New message. Open Hustl to read it.' : d.body || '', tag: d.tag || 'hustl', renotify: true, requireInteraction: due,
      icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', vibrate: due ? [300, 150, 300, 150, 600] : [120],
      data: { alarm: d.alarm || null, kind: d.kind || null, chat: d.chat || null, group: d.group || null, go: d.go || null },
      actions: due ? [{ action: 'snooze', title: 'Snooze 10 min' }, { action: 'done', title: 'Done' }] : [],
    });
  })());
});

// Tapping a reminder notification: open (or focus) Hustl and pass on Snooze / Done.
self.addEventListener('notificationclick', event => {
  const data = event.notification.data || {}, id = data.alarm;
  const friendGo = ['challenges', 'study'].includes(data.go) ? data.go : 'given';
  const to = data.kind === 'friend' ? { type: friendGo, url: `./?go=${friendGo}#tasks` } : data.kind === 'group' && data.group ? { type: 'groups', id: data.group, url: `./?group=${encodeURIComponent(data.group)}#tasks` } : data.kind === 'evening' ? { type: 'evening', url: './?go=evening#tasks' } : data.kind === 'chat' && data.chat ? { type: 'chat', id: data.chat, url: `./?chat=${encodeURIComponent(data.chat)}#chats` } : ['bill', 'split', 'list'].includes(data.kind) ? { type: data.kind + 's', url: `./?go=${data.kind}s#tasks` } : data.kind === 'report' ? { type: 'reports', url: './?go=reports#settings' } : null;
  const action = event.action === 'done' || event.action === 'snooze' ? event.action : null;
  event.notification.close();
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.length) {
      const win = wins[0];
      if (win.focus) await win.focus().catch(() => {});
      if (id && action) win.postMessage({ type: 'alarm', id, action });
      if (to) win.postMessage({ type: to.type, id: to.id });
      return;
    }
    // Hustl was closed: open it and let it carry out the action once it has loaded
    await self.clients.openWindow(to ? to.url : id && action ? `./?alarm=${encodeURIComponent(id)}&do=${action}#tasks` : './#tasks');
  })());
});
