// Wrapper ligero basado en Promesas sobre IndexedDB nativa (sin librerías).
// Guarda la estructura relacional de playlists y los metadatos de cada pista.
// Los binarios de audio NO viven aquí: se almacenan en la Cache API (offline.js).

const DB_NAME = 'ytm-pwa-db';
const DB_VERSION = 1;

export const PLAYLISTS_STORE = 'playlists';
export const TRACKS_STORE = 'tracks';

let dbPromise = null;

/**
 * Abre (o crea) la base de datos. Reutiliza una única conexión durante la sesión.
 * @returns {Promise<IDBDatabase>}
 */
export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no está disponible en este navegador.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains(PLAYLISTS_STORE)) {
        const playlists = database.createObjectStore(PLAYLISTS_STORE, { keyPath: 'id' });
        playlists.createIndex('createdAt', 'createdAt', { unique: false });
      }

      if (!database.objectStoreNames.contains(TRACKS_STORE)) {
        database.createObjectStore(TRACKS_STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('No se pudo abrir IndexedDB.'));
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB está bloqueada por otra pestaña.'));
    };
  });

  return dbPromise;
}

// --- Utilidades internas -----------------------------------------------------

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Petición IndexedDB fallida.'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Transacción IndexedDB fallida.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new DOMException('Transacción abortada', 'AbortError'));
  });
}

function normalizePlaylist(playlist) {
  return {
    id: String(playlist.id),
    title: playlist.title || 'Playlist sin título',
    url: playlist.url || playlist.sourceUrl || '',
    createdAt: Number(playlist.createdAt) || Date.now(),
    trackIds: Array.from(
      new Set((playlist.trackIds || []).map((id) => String(id)).filter(Boolean)),
    ),
  };
}

function normalizeTrack(track) {
  return {
    id: String(track.id),
    title: track.title || 'Título desconocido',
    artist: track.artist || 'Artista desconocido',
    duration: Number.isFinite(track.duration) ? track.duration : null,
    thumbnail: track.thumbnail || '',
    downloaded: Boolean(track.downloaded),
    sizeBytes: Number(track.sizeBytes) || 0,
  };
}

function dedupeTracks(tracks) {
  const map = new Map();
  (tracks || []).forEach((track) => {
    if (!track || !track.id) return;
    map.set(String(track.id), track);
  });
  return Array.from(map.values());
}

async function hydratePlaylist(playlist) {
  const tracks = await getTracksByIds(playlist.trackIds);
  const byId = new Map(tracks.map((track) => [track.id, track]));
  return {
    ...playlist,
    tracks: playlist.trackIds.map((id) => byId.get(id)).filter(Boolean),
  };
}

// --- Playlists ---------------------------------------------------------------

/** @returns {Promise<object[]>} Playlists ordenadas de la más reciente a la más antigua. */
export async function getAllPlaylists() {
  const database = await openDB();
  const transaction = database.transaction(PLAYLISTS_STORE, 'readonly');
  const list = await requestToPromise(transaction.objectStore(PLAYLISTS_STORE).getAll());
  return (list || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function getPlaylist(id) {
  const database = await openDB();
  const transaction = database.transaction(PLAYLISTS_STORE, 'readonly');
  return requestToPromise(transaction.objectStore(PLAYLISTS_STORE).get(String(id)));
}

export async function getPlaylistWithTracks(id) {
  const playlist = await getPlaylist(id);
  return playlist ? hydratePlaylist(playlist) : null;
}

export async function getAllPlaylistsWithTracks() {
  const playlists = await getAllPlaylists();
  return Promise.all(playlists.map(hydratePlaylist));
}

/**
 * Guarda/actualiza una playlist y sus metadatos de pistas en una sola transacción.
 * Conserva el estado `downloaded` y `sizeBytes` ya existente de cada pista.
 */
export async function savePlaylist(playlist, tracks = []) {
  const record = normalizePlaylist(playlist);
  const metadata = dedupeTracks(tracks);
  const database = await openDB();
  const transaction = database.transaction(
    [PLAYLISTS_STORE, TRACKS_STORE],
    'readwrite',
  );
  const playlistStore = transaction.objectStore(PLAYLISTS_STORE);
  const trackStore = transaction.objectStore(TRACKS_STORE);

  metadata.forEach((track) => {
    const normalized = normalizeTrack(track);
    const existingRequest = trackStore.get(normalized.id);
    existingRequest.onsuccess = () => {
      const existing = existingRequest.result;
      trackStore.put({
        ...normalized,
        downloaded: existing ? existing.downloaded : normalized.downloaded,
        sizeBytes: existing ? existing.sizeBytes : normalized.sizeBytes,
      });
    };
  });

  playlistStore.put(record);
  await transactionDone(transaction);
  return record;
}

export async function deletePlaylist(id) {
  const database = await openDB();
  const transaction = database.transaction(PLAYLISTS_STORE, 'readwrite');
  transaction.objectStore(PLAYLISTS_STORE).delete(String(id));
  await transactionDone(transaction);
}

/**
 * Migra el formato antiguo de localStorage (`{ id, title, tracks, sourceUrl, savedAt }`)
 * al modelo playlists + tracks. No sobrescribe playlists existentes.
 * @returns {Promise<number>} número de playlists migradas.
 */
export async function migrateLegacyPlaylists(legacyPlaylists) {
  if (!Array.isArray(legacyPlaylists) || legacyPlaylists.length === 0) return 0;

  const existing = await getAllPlaylists();
  const existingIds = new Set(existing.map((playlist) => playlist.id));
  let migrated = 0;

  for (const legacy of legacyPlaylists) {
    if (!legacy || !legacy.id || existingIds.has(String(legacy.id))) continue;
    const legacyTracks = Array.isArray(legacy.tracks) ? legacy.tracks : [];
    const record = {
      id: String(legacy.id),
      title: legacy.title,
      url: legacy.sourceUrl || legacy.url || '',
      createdAt: legacy.savedAt || legacy.createdAt || Date.now(),
      trackIds: legacyTracks.map((track) => track?.id).filter(Boolean),
    };
    await savePlaylist(record, legacyTracks);
    existingIds.add(record.id);
    migrated += 1;
  }

  return migrated;
}

// --- Tracks ------------------------------------------------------------------

export async function getAllTracks() {
  const database = await openDB();
  const transaction = database.transaction(TRACKS_STORE, 'readonly');
  return requestToPromise(transaction.objectStore(TRACKS_STORE).getAll());
}

export async function getTrack(id) {
  const database = await openDB();
  const transaction = database.transaction(TRACKS_STORE, 'readonly');
  return requestToPromise(transaction.objectStore(TRACKS_STORE).get(String(id)));
}

export async function getTracksByIds(ids) {
  const unique = Array.from(new Set((ids || []).map((id) => String(id)).filter(Boolean)));
  if (unique.length === 0) return [];

  const database = await openDB();
  const transaction = database.transaction(TRACKS_STORE, 'readonly');
  const store = transaction.objectStore(TRACKS_STORE);
  const results = await Promise.all(unique.map((id) => requestToPromise(store.get(id))));
  return results.filter(Boolean);
}

export async function putTrack(track) {
  const database = await openDB();
  const transaction = database.transaction(TRACKS_STORE, 'readwrite');
  transaction.objectStore(TRACKS_STORE).put(normalizeTrack(track));
  await transactionDone(transaction);
}

export async function updateTrack(id, patch = {}) {
  const database = await openDB();
  const transaction = database.transaction(TRACKS_STORE, 'readwrite');
  const store = transaction.objectStore(TRACKS_STORE);
  const existingRequest = store.get(String(id));

  existingRequest.onsuccess = () => {
    const existing = existingRequest.result;
    if (!existing) return;
    store.put({ ...existing, ...patch, id: String(id) });
  };

  await transactionDone(transaction);
  return getTrack(id);
}

/** Marca todas las pistas en IndexedDB como no descargadas (tras limpiar la caché). */
export async function clearAllTrackDownloads() {
  const database = await openDB();
  const transaction = database.transaction(TRACKS_STORE, 'readwrite');
  const store = transaction.objectStore(TRACKS_STORE);
  const allRequest = store.getAll();

  allRequest.onsuccess = () => {
    const tracks = allRequest.result || [];
    tracks.forEach((track) => {
      if (track.downloaded || track.sizeBytes) {
        store.put({ ...track, downloaded: false, sizeBytes: 0 });
      }
    });
  };

  await transactionDone(transaction);
}

// --- Almacenamiento ----------------------------------------------------------

/** Solicita almacenamiento persistente para evitar que el navegador borre las descargas. */
export async function requestPersistentStorage() {
  if (!navigator.storage || typeof navigator.storage.persist !== 'function') return false;
  try {
    if (typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/** @returns {Promise<{ usage: number, quota: number, persisted: boolean } | null>} */
export async function estimateStorage() {
  if (!navigator.storage || typeof navigator.storage.estimate !== 'function') return null;
  try {
    const estimate = await navigator.storage.estimate();
    let persisted = false;
    if (typeof navigator.storage.persisted === 'function') {
      try {
        persisted = await navigator.storage.persisted();
      } catch {
        persisted = false;
      }
    }
    return {
      usage: estimate.usage || 0,
      quota: estimate.quota || 0,
      persisted,
    };
  } catch {
    return null;
  }
}
