// Gestor de descargas offline bajo demanda.
// Descarga audio (Response completa) y carátulas a la Cache API, y refleja
// el estado (downloaded / sizeBytes) en IndexedDB. Cola con concurrencia 2.

import { streamUrl } from './api.js';
import { CACHE_NAMES } from './config.js';
import * as db from './db.js';

const AUDIO_CACHE = CACHE_NAMES.audio;
const COVERS_CACHE = CACHE_NAMES.covers;
const MAX_CONCURRENCY = 2;

function abortError() {
  return new DOMException('Descarga cancelada', 'AbortError');
}

function dedupeTracks(tracks) {
  const map = new Map();
  (tracks || []).forEach((track) => {
    if (track && track.id) map.set(String(track.id), track);
  });
  return Array.from(map.values());
}

function cacheApiAvailable() {
  return typeof caches !== 'undefined';
}

async function cacheCover(thumbnail) {
  if (!thumbnail || !cacheApiAvailable()) return;
  try {
    const cache = await caches.open(COVERS_CACHE);
    const existing = await cache.match(thumbnail, { ignoreVary: true });
    if (existing) return;

    let response = null;
    try {
      response = await fetch(thumbnail, { mode: 'cors', credentials: 'omit' });
      if (!response.ok) throw new Error('CORS no permitido');
    } catch {
      // Fallback: respuesta opaca (no legible, pero cacheable y servible a <img>).
      response = await fetch(thumbnail, { mode: 'no-cors', credentials: 'omit' });
    }

    if (response && (response.ok || response.type === 'opaque')) {
      await cache.put(thumbnail, response);
    }
  } catch {
    /* La carátula es opcional: nunca debe romper la descarga de audio. */
  }
}

async function isAudioCached(trackId) {
  if (!cacheApiAvailable()) return false;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    if (await cache.match(streamUrl(trackId), { ignoreVary: true })) return true;

    // Tolerancia a cambios de API_BASE: buscar por video_id en las claves.
    const wanted = String(trackId);
    const keys = await cache.keys();
    return keys.some((key) => {
      try {
        return extractVideoId(new URL(key.url).pathname) === wanted;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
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

async function removeAudioFromCache(trackId) {
  if (!cacheApiAvailable()) return;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    await cache.delete(streamUrl(trackId), { ignoreVary: true });

    const wanted = String(trackId);
    const keys = await cache.keys();
    for (const key of keys) {
      try {
        if (extractVideoId(new URL(key.url).pathname) === wanted) {
          await cache.delete(key, { ignoreVary: true });
        }
      } catch {
        /* clave no válida */
      }
    }
  } catch {
    /* la entrada pudo no existir */
  }
}

/**
 * Descarga el audio completo (sin cabecera Range), lo guarda como Response 200
 * en la Cache API y devuelve el tamaño en bytes.
 */
async function fetchAndCacheAudio(track, signal) {
  if (!cacheApiAvailable()) {
    throw new Error('La Cache API no está disponible en este navegador.');
  }

  const url = streamUrl(track.id);
  // ?dl=1 evita que el Service Worker intercepte la descarga directa a caché.
  const downloadUrl = `${url}${url.includes('?') ? '&' : '?'}dl=1`;
  const response = await fetch(downloadUrl, { signal });
  if (!response.ok) {
    throw new Error(`El servidor respondió ${response.status} al descargar la canción.`);
  }

  const contentType = response.headers.get('Content-Type') || 'audio/mp4';
  const blob = await response.blob();
  if (signal?.aborted) throw abortError();
  if (!blob.size) throw new Error('La respuesta de audio llegó vacía.');

  // Se reconstruye como 200 completo; la Cache API rechaza almacenar 206.
  const cacheResponse = new Response(blob, {
    status: 200,
    statusText: 'OK',
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(blob.size),
      'Accept-Ranges': 'bytes',
    },
  });

  const cache = await caches.open(AUDIO_CACHE);
  await cache.put(url, cacheResponse);
  return blob.size;
}

export class OfflineManager extends EventTarget {
  constructor() {
    super();
    this._job = null;
  }

  get busy() {
    return this._job !== null;
  }

  get job() {
    return this._job;
  }

  cancel() {
    const job = this._job;
    if (!job) return false;
    job.cancelled = true;
    job.controller.abort();
    this._emitProgress(job);
    return true;
  }

  async isDownloaded(trackId) {
    const track = await db.getTrack(trackId);
    return Boolean(track?.downloaded);
  }

  /**
   * Descarga una lista de pistas con concurrencia limitada (2).
   * @param {object[]} tracks
   * @param {{ label?: string, playlistId?: string|null }} [options]
   */
  async downloadTracks(tracks, { label = 'playlist', playlistId = null } = {}) {
    const list = dedupeTracks((tracks || []).filter((track) => track && track.id));
    if (list.length === 0) {
      return { total: 0, completed: 0, failed: 0, cancelled: false };
    }
    if (this._job) {
      throw new Error('Ya hay una descarga en curso. Cancélala antes de iniciar otra.');
    }

    const controller = new AbortController();
    const job = {
      label,
      playlistId,
      controller,
      cancelled: false,
      total: list.length,
      completed: 0,
      failed: 0,
      activeIds: new Set(),
    };
    this._job = job;
    this._emitProgress(job);

    try {
      await this._runQueue(list, job);
    } finally {
      const summary = {
        label: job.label,
        playlistId: job.playlistId,
        total: job.total,
        completed: job.completed,
        failed: job.failed,
        cancelled: job.cancelled,
      };
      this._job = null;
      this.dispatchEvent(new CustomEvent('done', { detail: summary }));
    }

    return {
      total: job.total,
      completed: job.completed,
      failed: job.failed,
      cancelled: job.cancelled,
    };
  }

  async _runQueue(list, job) {
    let cursor = 0;

    const worker = async () => {
      while (!job.cancelled) {
        const index = cursor;
        cursor += 1;
        if (index >= list.length) return;

        const track = list[index];
        job.activeIds.add(String(track.id));
        this.dispatchEvent(
          new CustomEvent('track-start', { detail: { track } }),
        );
        try {
          const updated = await this._downloadOne(track, job.controller.signal);
          job.activeIds.delete(String(track.id));
          if (updated) {
            job.completed += 1;
            this.dispatchEvent(
              new CustomEvent('track', {
                detail: { track: updated, status: 'downloaded' },
              }),
            );
          }
        } catch (error) {
          job.activeIds.delete(String(track.id));
          if (error?.name === 'AbortError' || job.cancelled) return;
          job.failed += 1;
          this.dispatchEvent(
            new CustomEvent('error', {
              detail: { track, error },
            }),
          );
        } finally {
          job.activeIds.delete(String(track.id));
        }

        this._emitProgress(job);
      }
    };

    const workerCount = Math.min(MAX_CONCURRENCY, list.length);
    await Promise.all(Array.from({ length: workerCount }, worker));
  }

  async _downloadOne(track, signal) {
    if (signal?.aborted) throw abortError();

    const existing = (await db.getTrack(track.id)) || null;
    if (existing?.downloaded && (await isAudioCached(track.id))) {
      return { ...track, ...existing };
    }

    const sizeBytes = await fetchAndCacheAudio(track, signal);
    if (signal?.aborted) throw abortError();

    await cacheCover(track.thumbnail);

    const updated = {
      ...(existing || {}),
      ...track,
      id: String(track.id),
      downloaded: true,
      sizeBytes,
    };
    await db.putTrack(updated);
    return updated;
  }

  /** Elimina una descarga individual de audio y actualiza IndexedDB. */
  async deleteTrack(trackOrId) {
    const id = typeof trackOrId === 'string' ? trackOrId : trackOrId?.id;
    if (!id) return null;

    await removeAudioFromCache(id);

    const existing = (await db.getTrack(id)) || { id: String(id) };
    const updated = { ...existing, id: String(id), downloaded: false, sizeBytes: 0 };
    await db.putTrack(updated);

    this.dispatchEvent(
      new CustomEvent('track', { detail: { track: updated, status: 'removed' } }),
    );
    return updated;
  }

  /** Elimina las descargas de una lista de pistas (p. ej. toda una playlist). */
  async deleteTracks(tracks) {
    const list = dedupeTracks(tracks || []);
    const updatedList = [];

    for (const track of list) {
      if (!track?.id) continue;
      const updated = await this.deleteTrack(track);
      if (updated) updatedList.push(updated);
    }

    return updatedList;
  }

  /** Elimina todas las descargas de audio y carátulas de Cache API e IndexedDB. */
  async clearAll() {
    if (this._job) {
      this.cancel();
    }
    if (cacheApiAvailable()) {
      await Promise.all([
        caches.delete(AUDIO_CACHE).catch(() => {}),
        caches.delete(COVERS_CACHE).catch(() => {}),
      ]);
    }
    await db.clearAllTrackDownloads();
  }

  _emitProgress(job) {
    this.dispatchEvent(
      new CustomEvent('progress', {
        detail: {
          label: job.label,
          playlistId: job.playlistId,
          total: job.total,
          completed: job.completed,
          failed: job.failed,
          cancelled: job.cancelled,
          busy: !job.cancelled,
        },
      }),
    );
  }
}

export const offline = new OfflineManager();
