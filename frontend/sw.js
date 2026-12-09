// Service Worker de YT Music PWA.
// 1) App Shell Cache-First (HTML, CSS, JS, íconos).
// 2) Audio offline: sirve desde ytm-audio-v1 y sintetiza 206 Partial Content
//    respetando la cabecera Range (indispensable en Android/iOS en modo avión).
// 3) Carátulas: Cache-First con fallback a red.

const SHELL_CACHE = 'ytm-shell-v7';
const AUDIO_CACHE = 'ytm-audio-v1';
const COVERS_CACHE = 'ytm-covers-v1';

const CURRENT_CACHES = new Set([SHELL_CACHE, AUDIO_CACHE, COVERS_CACHE]);
// Base = URL del propio sw.js; las rutas relativas resuelven en su carpeta.
const BASE = self.location.href;

const APP_SHELL = [
  './',
  'index.html',
  'manifest.json',
  'css/variables.css',
  'css/layout.css',
  'css/components.css',
  'js/config.js',
  'js/api.js',
  'js/db.js',
  'js/offline.js',
  'js/player.js',
  'js/ui.js',
  'js/app.js',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-maskable-512.png',
  'assets/icons/apple-touch-icon.png',
];

const COVER_HOSTS = [
  'ytimg.com',
  'ggpht.com',
  'googleusercontent.com',
  'googleusercontent.cn',
];

// --- Ciclo de vida -----------------------------------------------------------

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);

      // Precarga tolerante a fallos: un recurso ausente no rompe la instalación.
      await Promise.all(
        APP_SHELL.map(async (path) => {
          const url = new URL(path, BASE).href;
          try {
            const request = new Request(url, { cache: 'reload' });
            const response = await fetch(request);
            if (response && response.ok) {
              await cache.put(request, response);
            }
          } catch (error) {
            console.warn('[SW] No se pudo precachear:', url, error);
          }
        }),
      );

      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Limpieza de cachés de versiones anteriores.
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((name) => !CURRENT_CACHES.has(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

// --- Enrutamiento de peticiones ---------------------------------------------

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (isStreamRequest(url) && !url.searchParams.has('dl')) {
    event.respondWith(handleAudio(request));
    return;
  }

  if (isCoverRequest(url)) {
    event.respondWith(handleCover(request));
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(handleShell(request));
  }
});

function isStreamRequest(url) {
  return /\/api\/stream\/[^/]+\/?$/.test(url.pathname);
}

function isCoverRequest(url) {
  return COVER_HOSTS.some(
    (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
  );
}

// --- App Shell ---------------------------------------------------------------

async function handleShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    // Fallback de navegación offline: devolver el index precacheado.
    if (request.mode === 'navigate') {
      const fallback = await cache.match(new URL('index.html', BASE).href, {
        ignoreVary: true,
      });
      if (fallback) return fallback;
    }
    throw error;
  }
}

// --- Carátulas ---------------------------------------------------------------

async function handleCover(request) {
  const cache = await caches.open(COVERS_CACHE);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && (response.ok || response.type === 'opaque')) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    return new Response('', {
      status: 504,
      statusText: 'Carátula no disponible sin conexión',
    });
  }
}

// --- Audio con soporte de Range ---------------------------------------------

async function handleAudio(request) {
  const cache = await caches.open(AUDIO_CACHE);
  const url = new URL(request.url);
  const cached = await findCachedAudio(cache, request, url);

  // Sin copia local: dejar que la petición vaya a la red (proxy del backend).
  if (!cached) {
    try {
      return await fetch(request);
    } catch {
      return Response.error();
    }
  }

  const rangeHeader = request.headers.get('Range');

  // Sin Range: respuesta completa, anunciando que se soportan rangos.
  if (!rangeHeader) {
    const headers = new Headers(cached.headers);
    headers.set('Accept-Ranges', 'bytes');
    return new Response(cached.body, {
      status: cached.status,
      statusText: cached.statusText,
      headers,
    });
  }

  const blob = await cached.blob();
  const total = blob.size;
  if (!total) return cached;

  const range = parseRange(rangeHeader, total);

  // Cabecera no reconocida (p. ej. multipart): entregar el archivo completo.
  if (range === null) {
    return cached;
  }

  if (range.unsatisfiable) {
    return new Response(null, {
      status: 416,
      statusText: 'Range Not Satisfiable',
      headers: {
        'Content-Range': `bytes */${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Type': cached.headers.get('Content-Type') || 'audio/mp4',
      },
    });
  }

  const { start, end } = range;
  const chunk = blob.slice(start, end + 1); // Blob.slice usa fin exclusivo.
  const headers = new Headers();
  headers.set('Content-Type', cached.headers.get('Content-Type') || 'audio/mp4');
  headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
  headers.set('Content-Length', String(end - start + 1));
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'no-store');

  return new Response(chunk, {
    status: 206,
    statusText: 'Partial Content',
    headers,
  });
}

/**
 * Busca el audio en caché. Primero por URL exacta y, si el backend cambió de
 * dominio, por `video_id` (misma canción descargada con otra API_BASE).
 */
async function findCachedAudio(cache, request, url) {
  const exact = await cache.match(request, { ignoreVary: true });
  if (exact) return exact;

  const wantedId = extractVideoId(url.pathname);
  if (!wantedId) return undefined;

  const keys = await cache.keys();
  for (const key of keys) {
    let candidateId = null;
    try {
      candidateId = extractVideoId(new URL(key.url).pathname);
    } catch {
      candidateId = null;
    }
    if (candidateId && candidateId === wantedId) {
      const hit = await cache.match(key, { ignoreVary: true });
      if (hit) return hit;
    }
  }
  return undefined;
}

function extractVideoId(pathname) {
  const match = /\/api\/stream\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Analiza una cabecera Range de un único rango.
 * @returns {{start:number,end:number}|{unsatisfiable:true}|null}
 *   `end` es inclusivo (RFC 7233). `null` = cabecera no soportada.
 */
function parseRange(header, total) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(header).trim());
  if (!match) return null;

  const startRaw = match[1];
  const endRaw = match[2];
  if (!startRaw && !endRaw) return null;

  let start;
  let end;

  if (!startRaw) {
    // Rango sufijo: bytes=-N (últimos N bytes).
    const suffix = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { unsatisfiable: true };
    if (suffix >= total) {
      start = 0;
      end = total - 1;
    } else {
      start = total - suffix;
      end = total - 1;
    }
  } else {
    start = Number.parseInt(startRaw, 10);
    if (!Number.isFinite(start) || start < 0) return null;
    if (start >= total) return { unsatisfiable: true };

    if (!endRaw) {
      // Rango abierto: bytes=START-  (hasta el final del archivo).
      end = total - 1;
    } else {
      end = Number.parseInt(endRaw, 10);
      if (!Number.isFinite(end) || end < start) return { unsatisfiable: true };
      if (end >= total) end = total - 1; // Recortar al último byte válido.
    }
  }

  return { start, end };
}
