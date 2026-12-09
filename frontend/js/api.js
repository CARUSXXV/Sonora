// Cliente HTTP del backend FastAPI (Render / Koyeb).
// Maneja cold starts, timeouts extendidos y reintentos transitorios.

import {
  getApiBase,
  HEALTH_TIMEOUT,
  PLAYLIST_RETRIES,
  PLAYLIST_TIMEOUT,
  SLOW_REQUEST_THRESHOLD,
} from './config.js';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryable(error) {
  // TypeError: fallo transitorio de red (DNS, conexión caída).
  // 5xx: el backend aún arrancando o error temporal de yt-dlp.
  if (error instanceof TypeError) return true;
  if (error && typeof error.status === 'number') return error.status >= 500;
  return false;
}

async function requestJson(path, { timeout = HEALTH_TIMEOUT, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  try {
    const response = await fetch(`${getApiBase()}${path}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      let detail = `Error ${response.status}`;
      try {
        const body = await response.json();
        if (body && typeof body.detail === 'string') detail = body.detail;
      } catch {
        /* respuesta sin JSON */
      }
      const error = new Error(detail);
      error.status = response.status;
      throw error;
    }

    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function checkHealth() {
  try {
    const data = await requestJson('/health', { timeout: HEALTH_TIMEOUT });
    return { online: true, ytDlpVersion: data?.yt_dlp_version ?? 'unknown' };
  } catch {
    return { online: false, ytDlpVersion: null };
  }
}

/**
 * Carga una playlist. Avisa con `onSlow` si tarda más de 3 s (cold start)
 * y reintenta una vez ante fallos transitorios de red.
 *
 * @param {string} url
 * @param {{
 *   onSlow?: () => void,
 *   onResolved?: () => void,
 *   signal?: AbortSignal,
 * }} [options]
 */
export async function loadPlaylist(url, { onSlow, onResolved, signal } = {}) {
  let slowTimer = setTimeout(() => onSlow?.(), SLOW_REQUEST_THRESHOLD);
  const clearSlow = () => {
    clearTimeout(slowTimer);
    slowTimer = null;
    onResolved?.();
  };

  let lastError = null;
  const attempts = PLAYLIST_RETRIES + 1;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const data = await requestJson(
        `/api/playlist?url=${encodeURIComponent(url)}`,
        { timeout: PLAYLIST_TIMEOUT, signal },
      );
      clearSlow();
      return data;
    } catch (error) {
      lastError = error;
      const canRetry = isRetryable(error) && attempt < attempts;
      if (!canRetry) break;
      await delay(1200);
    }
  }

  clearSlow();
  throw lastError ?? new Error('No se pudo cargar la playlist');
}

export function streamUrl(videoId) {
  return `${getApiBase()}/api/stream/${encodeURIComponent(videoId)}`;
}
