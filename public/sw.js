const CACHE_NAME = 'futari-icons-v1';
const ICONS = ['/icons/futari-192.png', '/icons/futari-512.png', '/icons/futari-512-maskable.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ICONS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('futari-icons-') && name !== CACHE_NAME).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => new Response(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>オフライン</title><main style="font:16px system-ui;max-width:32rem;margin:15vh auto;padding:1.5rem;color:#123E3B"><h1>オフラインです</h1><p>接続後にもう一度お試しください。</p></main>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
    )));
    return;
  }
  if (url.pathname.startsWith('/icons/')) {
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    }));
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const target = safeTarget(data.url);
  const tag = typeof data.tag === 'string' ? data.tag.slice(0, 160) : 'futari-notice';
  event.waitUntil(self.registration.showNotification(
    typeof data.title === 'string' ? data.title.slice(0, 80) : 'futari',
    {
      body: typeof data.body === 'string' ? data.body.slice(0, 160) : 'アプリを開いて確認してください。',
      icon: '/icons/futari-192.png',
      badge: '/icons/futari-192.png',
      tag,
      renotify: false,
      data: { url: target },
    },
  ));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = safeTarget(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});

function safeTarget(value) {
  if (typeof value !== 'string') return '/today';
  try {
    const parsed = new URL(value, self.location.origin);
    return parsed.origin === self.location.origin ? `${parsed.pathname}${parsed.search}${parsed.hash}` : '/today';
  } catch {
    return '/today';
  }
}
