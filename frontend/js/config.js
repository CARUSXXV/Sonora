// Configuración global del frontend.
// Ajusta PRODUCTION_API_BASE con la URL HTTPS del backend desplegado
// (Render / Koyeb) y LOCAL_API_BASE para el desarrollo en tu equipo.

const LOCAL_API_BASE = 'http://localhost:8000';
const PRODUCTION_API_BASE = 'https://your-backend.onrender.com';
const API_BASE_KEY = 'ytm-api-base';

export function getDefaultApiBase() {
  const { hostname, protocol } = window.location;
  const isLocal =
    protocol === 'file:' ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0';

  return isLocal ? LOCAL_API_BASE : PRODUCTION_API_BASE;
}

export function getApiBase() {
  try {
    const override = localStorage.getItem(API_BASE_KEY);
    if (override && override.trim()) {
      return override.trim().replace(/\/+$/, '');
    }
  } catch {
    /* localStorage no disponible */
  }
  return getDefaultApiBase();
}

export function setApiBase(url) {
  try {
    const clean = (url || '').trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(API_BASE_KEY, clean);
    } else {
      localStorage.removeItem(API_BASE_KEY);
    }
  } catch {
    /* localStorage no disponible */
  }
}

export const API_BASE = getApiBase();

export const APP_VERSION = '0.4.0';

// Nombres de caché compartidos con sw.js (mantener sincronizados).
export const CACHE_NAMES = {
  shell: 'ytm-shell-v6',
  audio: 'ytm-audio-v1',
  covers: 'ytm-covers-v1',
};
export const CACHE_VERSION = CACHE_NAMES.shell;

// Tiempos (ms) relacionados con cold starts del plan gratuito.
export const HEALTH_TIMEOUT = 8000;
export const PLAYLIST_TIMEOUT = 70000;
export const SLOW_REQUEST_THRESHOLD = 3000;
export const PLAYLIST_RETRIES = 1;

export const STORAGE_KEYS = {
  playlists: 'ytm-playlists',
  activePlaylist: 'ytm-active-playlist',
  settings: 'ytm-settings',
};

export const REPEAT_MODES = ['off', 'all', 'one'];
