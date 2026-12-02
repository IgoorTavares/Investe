// Troque a versão a cada publicação para os aparelhos baixarem os arquivos novos
const CACHE_NAME = 'investe-v35-noticias-carteira';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './firebase-config.js', './manifest.json', './favicon.ico', './icons/favicon-16x16.png', './icons/favicon-32x32.png', './icons/apple-touch-icon.png', './icons/icon-192x192.png', './icons/icon-512x512.png'];

// Bibliotecas externas que o app precisa para abrir (Firebase SDK, Chart.js, fonte Inter).
// Antes não eram guardadas: sem internet o app não abria porque o import do Firebase falhava.
const CACHEABLE_CDN_HOSTS = ['www.gstatic.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (err) {
    return;
  }

  const isSameOrigin = url.origin === self.location.origin;
  const isCdn = CACHEABLE_CDN_HOSTS.includes(url.hostname);

  // APIs (cotações, notícias, Firestore etc.): direto para a rede, sem cache
  if (!isSameOrigin && !isCdn) return;

  // Bibliotecas versionadas do CDN: cache primeiro (não mudam) e rede como reserva
  if (isCdn) {
    e.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && (res.ok || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Arquivos do app: rede primeiro (sempre a versão mais nova) e cache quando offline.
  // cache 'no-cache' faz o navegador confirmar com o servidor em vez de reaproveitar uma cópia
  // antiga do cache HTTP (a hospedagem pode mandar guardar por alguns minutos).
  // (a página em si segue como antes: refazer a navegação poderia quebrar redirecionamentos)
  const fresh = req.mode === 'navigate' ? fetch(req) : fetch(new Request(req, { cache: 'no-cache' }));
  e.respondWith(
    fresh
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => {
          if (cached) return cached;
          // Navegação offline (ex.: index.html#insights) cai na página principal
          if (req.mode === 'navigate') return caches.match('./index.html');
          return Response.error();
        })
      )
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Investe · Insights',
    body: 'Atualização da sua carteira e do mercado disponível.',
    tag: 'investe-push',
    url: './index.html#insights'
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch (e) {
    if (event.data) {
      payload.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: './icons/icon-192x192.png',
      badge: './icons/favicon-32x32.png',
      tag: payload.tag || 'investe-push',
      renotify: true,
      vibrate: [180, 90, 180],
      data: { url: payload.url || './index.html#insights' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || './index.html#insights';
  // Notícia: abre a matéria no navegador (link de outro site)
  let external = false;
  try {
    external = new URL(targetUrl, self.location.href).origin !== self.location.origin;
  } catch (err) {}
  if (external) {
    event.waitUntil(clients.openWindow ? clients.openWindow(targetUrl) : Promise.resolve());
    return;
  }
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.postMessage({ type: 'OPEN_INSIGHTS_FROM_PUSH', url: targetUrl });
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
