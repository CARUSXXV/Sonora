// Controlador de la interfaz: renderiza playlists, lista de canciones,
// mini-player, bottom sheet, ajustes y conecta los eventos con el motor de audio.
// La persistencia vive en IndexedDB (db.js) y las descargas en offline.js.

import { checkHealth, loadPlaylist } from './api.js';
import { player } from './player.js';
import {
  getApiBase,
  getDefaultApiBase,
  REPEAT_MODES,
  setApiBase,
  STORAGE_KEYS,
} from './config.js';
import * as db from './db.js';
import { offline } from './offline.js';

const dom = {};

const state = {
  playlists: [],
  activeId: null,
  queuePlaylistId: null,
  scrubbing: false,
  filterQuery: '',
};

let toastTimer = null;
let hideToastTimer = null;
let storageTimer = null;
let progressHideTimer = null;
let confirmResolver = null;

// --- Utilidades DOM --------------------------------------------------------

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    if (key === 'className') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value);
  });
  const list = Array.isArray(children) ? children : [children];
  list.filter(Boolean).forEach((child) => node.append(child));
  return node;
}

function icon(symbolId) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.append(use);
  return svg;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  const decimals = exponent === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[exponent]}`;
}

function hashString(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return `pl${Math.abs(hash).toString(36)}`;
}

function coverNode(tag, className, thumbnail, extraChildren = []) {
  const wrap = el(tag, { className });
  if (thumbnail) {
    const img = el('img', {
      className: className === 'track-cover-wrap' ? 'track-cover' : undefined,
      src: thumbnail,
      alt: '',
      loading: 'lazy',
    });
    img.addEventListener('error', () => img.remove());
    wrap.append(img);
  }
  extraChildren.forEach((child) => wrap.append(child));
  return wrap;
}

function eqNode() {
  return el('span', { className: 'track-eq', 'aria-hidden': 'true' }, [
    el('span'),
    el('span'),
    el('span'),
  ]);
}

// --- Persistencia local (solo ajustes; playlists viven en IndexedDB) --------

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* almacenamiento lleno o no disponible */
  }
}

async function migrateLegacyPlaylists() {
  const legacy = readJson(STORAGE_KEYS.playlists, null);
  if (!Array.isArray(legacy) || legacy.length === 0) return;

  try {
    const migrated = await db.migrateLegacyPlaylists(legacy);
    if (migrated >= 0) {
      try {
        localStorage.removeItem(STORAGE_KEYS.playlists);
      } catch {
        /* almacenamiento no disponible */
      }
    }
  } catch (error) {
    console.warn('[YT Music PWA] No se pudo migrar la caché antigua:', error);
  }
}

async function loadState() {
  const settings = readJson(STORAGE_KEYS.settings, {});
  player.shuffle = Boolean(settings.shuffle);
  player.repeat = REPEAT_MODES.includes(settings.repeat) ? settings.repeat : 'off';

  await migrateLegacyPlaylists();

  try {
    state.playlists = await db.getAllPlaylistsWithTracks();
  } catch (error) {
    console.error('[YT Music PWA] No se pudo leer IndexedDB:', error);
    state.playlists = [];
    showToast('No se pudo acceder al almacenamiento local.', 'error');
  }

  let active = null;
  try {
    active = localStorage.getItem(STORAGE_KEYS.activePlaylist);
  } catch {
    active = null;
  }
  state.activeId = state.playlists.some((playlist) => playlist.id === active) ? active : null;
}

function saveSettings() {
  writeJson(STORAGE_KEYS.settings, {
    shuffle: player.shuffle,
    repeat: player.repeat,
  });
}

// --- Estado del servidor ---------------------------------------------------

function setServerStatus(mode, label, version = null) {
  dom.serverStatus.dataset.state = mode;
  dom.serverStatusLabel.textContent = label;

  if (dom.settingsServerInfo) {
    if (mode === 'online') {
      dom.settingsServerInfo.textContent = version
        ? `Conectado · yt-dlp ${version}`
        : 'Conectado al servidor';
    } else if (mode === 'checking') {
      dom.settingsServerInfo.textContent = 'Comprobando conexión…';
    } else {
      dom.settingsServerInfo.textContent = navigator.onLine
        ? 'No se pudo conectar con el servidor (puede estar dormido o la URL es incorrecta).'
        : 'Sin conexión a internet (Modo Offline).';
    }
  }
}

async function initHealth() {
  if (!navigator.onLine) {
    setServerStatus('offline', 'Modo Offline');
    return false;
  }

  setServerStatus('checking', 'Conectando...');
  const { online, ytDlpVersion } = await checkHealth();
  if (online) {
    setServerStatus('online', 'En línea', ytDlpVersion);
    return true;
  }
  setServerStatus('offline', navigator.onLine ? 'Sin conexión' : 'Modo Offline');
  return false;
}

// --- Toasts y avisos -------------------------------------------------------

function hideToast() {
  dom.toast.classList.remove('is-visible');
  clearTimeout(hideToastTimer);
  hideToastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 260);
}

function showToast(message, tone = 'info') {
  clearTimeout(toastTimer);
  clearTimeout(hideToastTimer);
  dom.toast.textContent = message;
  dom.toast.dataset.tone = tone;
  dom.toast.hidden = false;
  requestAnimationFrame(() => dom.toast.classList.add('is-visible'));
  toastTimer = setTimeout(hideToast, 3400);
}

function showHint(message, tone = 'info') {
  dom.loadHint.textContent = message;
  dom.loadHint.dataset.tone = tone;
  dom.loadHint.hidden = false;
}

function clearHint() {
  dom.loadHint.hidden = true;
  dom.loadHint.textContent = '';
  delete dom.loadHint.dataset.tone;
}

function setLoading(loading) {
  dom.loadBtn.dataset.loading = String(loading);
  dom.loadBtn.disabled = loading;
  dom.playlistUrl.disabled = loading;
}

function syncUrlActionButton() {
  const hasValue = dom.playlistUrl.value.trim().length > 0;
  dom.urlActionBtn.dataset.mode = hasValue ? 'clear' : 'paste';
  dom.urlActionBtn.setAttribute(
    'aria-label',
    hasValue ? 'Limpiar enlace' : 'Pegar enlace del portapapeles',
  );
  dom.urlActionBtn.title = hasValue ? 'Limpiar' : 'Pegar';
}

// --- Modal de Confirmación -------------------------------------------------

function askConfirm({ title = 'Confirmar', message, okLabel = 'Confirmar' }) {
  return new Promise((resolve) => {
    confirmResolver = resolve;
    dom.confirmTitle.textContent = title;
    dom.confirmMessage.textContent = message;
    dom.confirmOk.textContent = okLabel;
    dom.confirmModal.hidden = false;
    document.body.style.overflow = 'hidden';
    dom.confirmModal.querySelector('.modal-card')?.focus({ preventScroll: true });
  });
}

function resolveConfirm(result) {
  if (dom.confirmModal.hidden) return;
  dom.confirmModal.hidden = true;
  if (dom.playerSheet.hidden && dom.settingsModal.hidden) {
    document.body.style.overflow = '';
  }
  const resolver = confirmResolver;
  confirmResolver = null;
  resolver?.(result);
}

// --- Espacio de almacenamiento ---------------------------------------------

async function updateStorageInfo() {
  const info = await db.estimateStorage();
  if (!info) {
    if (dom.storageInfo) dom.storageInfo.hidden = true;
    if (dom.settingsStorageInfo) dom.settingsStorageInfo.textContent = 'No disponible en este navegador.';
    return;
  }

  const parts = [`${formatBytes(info.usage)} usados`];
  if (info.quota) parts.push(`de ${formatBytes(info.quota)}`);
  if (info.persisted) parts.push('· persistente');
  const summary = parts.join(' ');

  if (dom.storageInfo) {
    dom.storageInfo.textContent = summary;
    dom.storageInfo.hidden = false;
  }
  if (dom.settingsStorageInfo) {
    dom.settingsStorageInfo.textContent = summary;
  }
}

function scheduleStorageInfo() {
  clearTimeout(storageTimer);
  storageTimer = setTimeout(updateStorageInfo, 400);
}

// --- Render de playlists guardadas ----------------------------------------

function renderPlaylists() {
  dom.playlistList.replaceChildren();

  if (state.playlists.length === 0) {
    dom.savedEmpty.hidden = false;
    return;
  }
  dom.savedEmpty.hidden = true;

  const fragment = document.createDocumentFragment();
  state.playlists.forEach((playlist) => {
    const thumbnail = playlist.tracks?.[0]?.thumbnail;
    const total = playlist.tracks?.length ?? 0;
    const downloaded = playlist.tracks?.filter((track) => track.downloaded).length ?? 0;

    const metaNodes = [
      el('span', { text: `${total} ${total === 1 ? 'canción' : 'canciones'}` }),
    ];
    if (downloaded > 0) {
      metaNodes.push(el('span', { className: 'offline-pill', text: `${downloaded} offline` }));
    }

    const card = el(
      'button',
      {
        className: `playlist-card${playlist.id === state.activeId ? ' is-active' : ''}`,
        type: 'button',
        dataset: { playlistId: playlist.id },
        'aria-label': `Abrir playlist ${playlist.title}`,
      },
      [
        coverNode('span', 'playlist-card-cover', thumbnail),
        el('span', { className: 'playlist-card-text' }, [
          el('span', { className: 'playlist-card-title', text: playlist.title }),
          el('span', { className: 'playlist-card-meta' }, metaNodes),
        ]),
      ],
    );
    fragment.append(card);
  });
  dom.playlistList.append(fragment);
}

// --- Botones de descarga ---------------------------------------------------

function getTrackDownloadState(track) {
  if (offline.job?.activeIds?.has(String(track.id))) return 'downloading';
  return track.downloaded ? 'downloaded' : 'cloud';
}

function createDownloadButton(track) {
  const dlState = getTrackDownloadState(track);
  const symbol = dlState === 'downloaded' ? 'icon-check' : 'icon-cloud';

  return el(
    'button',
    {
      className: 'track-download icon-btn',
      type: 'button',
      dataset: {
        action: 'download',
        trackId: track.id,
        state: dlState,
      },
      'aria-label':
        dlState === 'downloaded'
          ? `Eliminar descarga de ${track.title}`
          : `Descargar ${track.title}`,
      title:
        dlState === 'downloaded'
          ? 'Descargada (toca para eliminar)'
          : 'Descargar para escuchar sin conexión',
    },
    [
      icon(symbol),
      el('span', { className: 'spinner btn-spinner', 'aria-hidden': 'true' }),
    ],
  );
}

function updateTrackRow(track) {
  if (!track?.id) return;
  const row = dom.trackList.querySelector(
    `.track-item[data-track-id="${CSS.escape(track.id)}"]`,
  );
  if (!row) return;

  const button = row.querySelector('[data-action="download"]');
  if (!button) return;

  const dlState = getTrackDownloadState(track);
  const symbol = dlState === 'downloaded' ? 'icon-check' : 'icon-cloud';
  button.dataset.state = dlState;

  const svg = button.querySelector('svg');
  const use = svg?.querySelector('use');
  if (use) {
    use.setAttribute('href', `#${symbol}`);
  } else {
    button.replaceChildren(
      icon(symbol),
      el('span', { className: 'spinner btn-spinner', 'aria-hidden': 'true' }),
    );
  }

  button.setAttribute(
    'aria-label',
    dlState === 'downloaded'
      ? `Eliminar descarga de ${track.title}`
      : `Descargar ${track.title}`,
  );
  button.title =
    dlState === 'downloaded'
      ? 'Descargada (toca para eliminar)'
      : 'Descargar para escuchar sin conexión';
}

// --- Render de la playlist activa -----------------------------------------

function renderPlaylist(playlist) {
  dom.playlistTitle.textContent = playlist.title;
  const tracks = playlist.tracks || [];
  const count = tracks.length;
  const offlineCount = tracks.filter((t) => t.downloaded).length;
  dom.playlistMeta.textContent = offlineCount
    ? `${count} ${count === 1 ? 'canción' : 'canciones'} · ${offlineCount} offline`
    : `${count} ${count === 1 ? 'canción' : 'canciones'}`;

  dom.trackList.replaceChildren();
  dom.trackEmpty.hidden = count > 0;
  dom.playlistView.hidden = false;

  // Mostrar filtro cuando hay más de 6 canciones
  dom.trackFilterWrap.hidden = count <= 6;
  dom.trackFilter.value = state.filterQuery;

  const query = state.filterQuery.trim().toLowerCase();
  const visibleTracks = query
    ? tracks.filter(
        (t) =>
          (t.title || '').toLowerCase().includes(query) ||
          (t.artist || '').toLowerCase().includes(query),
      )
    : tracks;

  dom.trackFilterEmpty.hidden = !(count > 0 && visibleTracks.length === 0);

  const fragment = document.createDocumentFragment();
  visibleTracks.forEach((track) => {
    const item = el('li', {
      className: 'track-item',
      dataset: { trackId: track.id },
    });

    const main = el(
      'button',
      {
        className: 'track-main',
        type: 'button',
        dataset: { action: 'play', trackId: track.id },
        'aria-label': `Reproducir ${track.title}`,
      },
      [
        coverNode('span', 'track-cover-wrap', track.thumbnail, [eqNode()]),
        el('span', { className: 'track-text' }, [
          el('span', { className: 'track-title', text: track.title }),
          el('span', { className: 'track-artist', text: track.artist }),
        ]),
      ],
    );

    const duration = el('span', {
      className: 'track-duration',
      text: formatDuration(track.duration),
    });

    item.append(main, duration, createDownloadButton(track));
    fragment.append(item);
  });

  dom.trackList.append(fragment);
  updateActiveTrack(player.currentTrack);
  updatePlaylistDownloadButton();
}

function updateActiveTrack(track) {
  dom.trackList.querySelectorAll('.track-item.is-active').forEach((node) => {
    node.classList.remove('is-active', 'is-paused');
  });
  if (!track) return;
  const current = dom.trackList.querySelector(
    `.track-item[data-track-id="${CSS.escape(track.id)}"]`,
  );
  if (current) {
    current.classList.add('is-active');
    if (!player.isPlaying) current.classList.add('is-paused');
  }
}

// --- Búsqueda y actualización de pistas ------------------------------------

function findTrack(trackId) {
  for (const playlist of state.playlists) {
    const track = playlist.tracks?.find((item) => item.id === trackId);
    if (track) return track;
  }
  return player.currentTrack?.id === trackId ? player.currentTrack : null;
}

function applyTrackUpdate(track) {
  if (!track?.id) return;

  state.playlists.forEach((playlist) => {
    const index = playlist.tracks.findIndex((item) => item.id === track.id);
    if (index >= 0) {
      playlist.tracks[index] = { ...playlist.tracks[index], ...track };
    }
  });

  player.updateTrack(track.id, {
    downloaded: Boolean(track.downloaded),
    sizeBytes: Number(track.sizeBytes) || 0,
  });

  updateTrackRow(track);
  updateSheetDownload();
  updatePlaylistDownloadButton();
  renderPlaylists();

  const active = currentPlaylist();
  if (active) {
    const count = active.tracks?.length ?? 0;
    const offlineCount = active.tracks?.filter((t) => t.downloaded).length ?? 0;
    dom.playlistMeta.textContent = offlineCount
      ? `${count} ${count === 1 ? 'canción' : 'canciones'} · ${offlineCount} offline`
      : `${count} ${count === 1 ? 'canción' : 'canciones'}`;
  }

  scheduleStorageInfo();
}

// --- Reproducción ----------------------------------------------------------

function currentPlaylist() {
  return state.playlists.find((playlist) => playlist.id === state.activeId) ?? null;
}

function startTrack(trackId) {
  const playlist = currentPlaylist();
  if (!playlist) return;

  if (state.queuePlaylistId !== playlist.id) {
    player.setQueue(playlist.tracks);
    state.queuePlaylistId = playlist.id;
  }

  if (player.currentTrack?.id === trackId) {
    player.toggle();
    return;
  }

  if (!player.playTrack(trackId)) {
    showToast('No se pudo iniciar la canción.', 'error');
  }
}

function playAllPlaylist() {
  const playlist = currentPlaylist();
  if (!playlist || !playlist.tracks?.length) return;

  if (state.queuePlaylistId !== playlist.id) {
    player.setQueue(playlist.tracks);
    state.queuePlaylistId = playlist.id;
  }
  if (!player.playIndex(0)) {
    showToast('No se pudo iniciar la reproducción.', 'error');
  }
}

// --- Descargas -------------------------------------------------------------

async function toggleTrackDownload(trackId) {
  const track = findTrack(trackId);
  if (!track) return;

  if (offline.busy) {
    showToast('Espera a que termine la descarga actual o cancélala.', 'info');
    return;
  }

  try {
    if (track.downloaded) {
      await offline.deleteTrack(track);
      showToast('Descarga eliminada.', 'info');
    } else {
      await offline.downloadTracks([track], {
        label: track.title || 'canción',
        playlistId: state.activeId,
      });
    }
  } catch (error) {
    showToast(error?.message || 'No se pudo actualizar la descarga.', 'error');
  }
}

function setPlaylistButton(mode, label) {
  dom.downloadPlaylist.dataset.state = mode;
  const span = dom.downloadPlaylist.querySelector('span');
  if (span) span.textContent = label;
}

function updatePlaylistDownloadButton() {
  const playlist = currentPlaylist();
  if (!playlist) {
    setPlaylistButton('download', 'Descargar');
    return;
  }

  const tracks = (playlist.tracks || []).filter((track) => track.id);
  const total = tracks.length;
  const downloaded = tracks.filter((track) => track.downloaded).length;
  const job = offline.job;

  if (job && job.playlistId === playlist.id) {
    setPlaylistButton('cancel', 'Cancelar');
    return;
  }
  if (total > 0 && downloaded === total) {
    setPlaylistButton('clear', 'Offline lista');
    return;
  }
  setPlaylistButton(
    'download',
    downloaded > 0 ? `Descargar (${downloaded}/${total})` : 'Descargar',
  );
}

async function handlePlaylistDownload() {
  const playlist = currentPlaylist();
  if (!playlist) return;

  const tracks = (playlist.tracks || []).filter((track) => track.id);

  if (offline.busy) {
    if (offline.job?.playlistId === playlist.id) {
      offline.cancel();
      showToast('Cancelando descarga...', 'info');
    } else {
      showToast('Hay otra descarga en curso. Cancélala primero.', 'info');
    }
    return;
  }

  const downloaded = tracks.filter((track) => track.downloaded);

  if (tracks.length > 0 && downloaded.length === tracks.length) {
    const confirmed = await askConfirm({
      title: 'Eliminar descargas',
      message: `¿Eliminar las ${tracks.length} descargas offline de “${playlist.title}”?`,
      okLabel: 'Eliminar',
    });
    if (!confirmed) return;

    try {
      await offline.deleteTracks(tracks);
      scheduleStorageInfo();
      showToast('Descargas de la playlist eliminadas.', 'info');
    } catch {
      showToast('No se pudieron eliminar las descargas.', 'error');
    }
    return;
  }

  const pending = tracks.filter((track) => !track.downloaded);
  if (pending.length === 0) return;

  try {
    await offline.downloadTracks(tracks, {
      label: playlist.title,
      playlistId: playlist.id,
    });
  } catch (error) {
    showToast(error?.message || 'No se pudo iniciar la descarga.', 'error');
  }
}

async function handleDeletePlaylist() {
  const playlist = currentPlaylist();
  if (!playlist) return;

  const confirmed = await askConfirm({
    title: 'Eliminar playlist',
    message: `¿Quitar “${playlist.title}” de tu biblioteca?`,
    okLabel: 'Eliminar',
  });
  if (!confirmed) return;

  try {
    await db.deletePlaylist(playlist.id);
    state.playlists = state.playlists.filter((p) => p.id !== playlist.id);
    if (state.activeId === playlist.id) {
      closePlaylist();
    } else {
      renderPlaylists();
    }
    showToast('Playlist eliminada de tu biblioteca.', 'info');
  } catch {
    showToast('No se pudo eliminar la playlist.', 'error');
  }
}

async function handleRefreshPlaylist() {
  const playlist = currentPlaylist();
  if (!playlist?.url) {
    showToast('Esta playlist no tiene enlace de origen.', 'error');
    return;
  }
  if (!navigator.onLine) {
    showToast('Necesitas conexión a internet para actualizar la playlist.', 'error');
    return;
  }

  dom.refreshPlaylistBtn.disabled = true;
  showToast('Actualizando playlist...', 'info');
  try {
    const data = await loadPlaylist(playlist.url, {
      onSlow: () => setServerStatus('checking', 'Despertando...'),
      onResolved: () => setServerStatus('online', 'En línea'),
    });
    const { playlist: updated, tracks } = normalizePlaylist(data, playlist.url);
    updated.id = playlist.id;
    await upsertPlaylist(updated, tracks);
    renderPlaylists();
    showPlaylist(playlist.id);
    showToast(`Playlist actualizada (${tracks.length} canciones).`, 'success');
  } catch (error) {
    showToast(error?.message || 'No se pudo actualizar la playlist.', 'error');
  } finally {
    dom.refreshPlaylistBtn.disabled = false;
  }
}

// --- Progreso de descargas -------------------------------------------------

function renderProgress(detail) {
  if (!detail || !detail.total) {
    dom.downloadBanner.hidden = true;
    return;
  }

  clearTimeout(progressHideTimer);
  const { total = 0, completed = 0, failed = 0, label, cancelled } = detail;
  const processed = Math.min(completed + failed, total);

  dom.downloadBanner.hidden = false;
  dom.downloadBannerLabel.textContent = cancelled
    ? 'Cancelando descarga…'
    : label
      ? `Descargando: ${label}`
      : 'Descargando…';
  dom.downloadBannerCount.textContent = `${completed} / ${total}${failed ? ` · ${failed} error(es)` : ''}`;
  dom.downloadBannerFill.style.width = `${total > 0 ? Math.round((processed / total) * 100) : 0}%`;
  dom.downloadCancel.disabled = Boolean(cancelled);
}

function renderProgressDone(detail) {
  if (!detail || !detail.total) {
    dom.downloadBanner.hidden = true;
    return;
  }

  clearTimeout(progressHideTimer);
  dom.downloadBanner.hidden = false;
  dom.downloadBannerLabel.textContent = detail.cancelled
    ? 'Descarga cancelada'
    : detail.failed
      ? 'Descarga con errores'
      : 'Descarga completa';
  dom.downloadBannerCount.textContent = `${detail.completed} / ${detail.total}`;
  dom.downloadBannerFill.style.width = '100%';
  dom.downloadCancel.disabled = true;
  progressHideTimer = setTimeout(() => {
    if (!offline.busy) dom.downloadBanner.hidden = true;
  }, 1500);
}

// --- Mini-player y reproductor expandido ----------------------------------

function setCover(imgNode, thumbnail) {
  if (thumbnail) {
    imgNode.src = thumbnail;
    imgNode.alt = '';
  } else {
    imgNode.removeAttribute('src');
  }
}

function updateNowPlaying(track) {
  const hasTrack = Boolean(track);

  dom.miniPlayer.hidden = !hasTrack;
  if (!hasTrack) {
    closeSheet();
    return;
  }

  setCover(dom.miniCover, track.thumbnail);
  dom.miniTitle.textContent = track.title;
  dom.miniArtist.textContent = track.artist;

  setCover(dom.sheetCover, track.thumbnail);
  dom.sheetTitle.textContent = track.title;
  dom.sheetArtist.textContent = track.artist;
  if (track.thumbnail) {
    const safeUrl = String(track.thumbnail).replace(/"/g, '%22');
    dom.sheetArtBg.style.backgroundImage = `url("${safeUrl}")`;
  } else {
    dom.sheetArtBg.style.backgroundImage = 'none';
  }

  updatePlayButtons();
  updateSheetDownload();
  updateActiveTrack(track);
}

function updatePlayButtons() {
  const playing = String(player.isPlaying);
  const loading = String(player.isLoading);
  dom.playBtn.dataset.playing = playing;
  dom.playBtn.dataset.loading = loading;
  dom.miniToggle.dataset.playing = playing;
  dom.miniToggle.dataset.loading = loading;
  dom.playBtn.setAttribute('aria-label', player.isPlaying ? 'Pausar' : 'Reproducir');
  updateActiveTrack(player.currentTrack);
}

function updateSheetDownload() {
  const track = player.currentTrack;
  if (!track) {
    dom.downloadTrack.disabled = true;
    dom.downloadTrack.dataset.state = 'cloud';
    dom.sheetStatusBadge.dataset.offline = 'false';
    dom.sheetStatusBadge.textContent = 'Streaming';
    const span = dom.downloadTrack.querySelector('span');
    if (span) span.textContent = 'Descargar canción';
    return;
  }

  const current = findTrack(track.id) || track;
  const downloaded = Boolean(current.downloaded);

  dom.downloadTrack.disabled = false;
  dom.downloadTrack.dataset.state = downloaded ? 'downloaded' : 'cloud';
  dom.sheetStatusBadge.dataset.offline = String(downloaded);
  dom.sheetStatusBadge.textContent = downloaded ? 'Offline' : 'Streaming';
  const span = dom.downloadTrack.querySelector('span');
  if (span) span.textContent = downloaded ? 'Quitar descarga' : 'Descargar canción';
}

function renderTime() {
  const duration = player.duration;
  const current = player.currentTime;
  const fraction = duration > 0 ? Math.min(current / duration, 1) : 0;

  dom.miniProgressFill.style.width = `${(fraction * 100).toFixed(2)}%`;

  if (!state.scrubbing) {
    dom.seekBar.value = String(Math.round(fraction * 1000));
    updateSeekVisual(fraction, current, duration);
  }
}

function updateSeekVisual(fraction, current, duration) {
  dom.seekBar.style.setProperty('--seek-progress', `${(fraction * 100).toFixed(2)}%`);
  dom.currentTime.textContent = formatDuration(current ?? 0);
  dom.totalTime.textContent = duration > 0 ? formatDuration(duration) : '0:00';
}

function updateModes() {
  dom.shuffleBtn.setAttribute('aria-pressed', String(player.shuffle));
  dom.repeatBtn.dataset.repeat = player.repeat;
  dom.repeatBtn.setAttribute('aria-pressed', String(player.repeat !== 'off'));
  const repeatLabel =
    player.repeat === 'one'
      ? 'Repetir canción'
      : player.repeat === 'all'
        ? 'Repetir lista'
        : 'Repetir desactivado';
  dom.repeatBtn.setAttribute('aria-label', repeatLabel);
}

// --- Bottom sheet & gesto swipe-down --------------------------------------

function openSheet() {
  if (!player.currentTrack) return;
  dom.playerSheet.hidden = false;
  document.body.style.overflow = 'hidden';
  document.body.classList.add('sheet-open');
  requestAnimationFrame(() => dom.playerSheet.classList.add('is-open'));
  dom.sheetPanel.focus({ preventScroll: true });
  renderTime();
  updateModes();
  updateSheetDownload();
}

function closeSheet() {
  if (dom.playerSheet.hidden) return;
  dom.sheetPanel.style.transform = '';
  dom.sheetPanel.classList.remove('is-dragging');
  dom.playerSheet.classList.remove('is-open');
  if (dom.settingsModal.hidden && dom.confirmModal.hidden) {
    document.body.style.overflow = '';
  }
  document.body.classList.remove('sheet-open');
  setTimeout(() => {
    if (!dom.playerSheet.classList.contains('is-open')) dom.playerSheet.hidden = true;
  }, 240);
}

function bindSheetSwipe() {
  let startY = 0;
  let currentY = 0;
  let dragging = false;

  dom.sheetPanel.addEventListener(
    'touchstart',
    (event) => {
      if (dom.sheetPanel.scrollTop > 0) return;
      if (event.target.closest('input[type="range"], button')) return;
      startY = event.touches[0].clientY;
      currentY = startY;
      dragging = true;
      dom.sheetPanel.classList.add('is-dragging');
    },
    { passive: true },
  );

  dom.sheetPanel.addEventListener(
    'touchmove',
    (event) => {
      if (!dragging) return;
      currentY = event.touches[0].clientY;
      const delta = currentY - startY;
      if (delta > 0) {
        dom.sheetPanel.style.transform = `translateY(${delta}px)`;
      }
    },
    { passive: true },
  );

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    dom.sheetPanel.classList.remove('is-dragging');
    const delta = currentY - startY;
    if (delta > 90) {
      closeSheet();
    } else {
      dom.sheetPanel.style.transform = '';
    }
  };

  dom.sheetPanel.addEventListener('touchend', endDrag, { passive: true });
  dom.sheetPanel.addEventListener('touchcancel', endDrag, { passive: true });
}

// --- Modal de Ajustes ------------------------------------------------------

function openSettings() {
  dom.apiBaseInput.value = getApiBase();
  dom.settingsModal.hidden = false;
  document.body.style.overflow = 'hidden';
  updateStorageInfo();
  dom.settingsModal.querySelector('.modal-card')?.focus({ preventScroll: true });
}

function closeSettings() {
  if (dom.settingsModal.hidden) return;
  dom.settingsModal.hidden = true;
  if (dom.playerSheet.hidden && dom.confirmModal.hidden) {
    document.body.style.overflow = '';
  }
}

async function handleSaveSettings(event) {
  event.preventDefault();
  const raw = dom.apiBaseInput.value.trim();
  if (raw && !/^https?:\/\//i.test(raw)) {
    showToast('La URL del backend debe comenzar con http:// o https://', 'error');
    return;
  }
  setApiBase(raw);
  dom.apiBaseInput.value = getApiBase();
  const ok = await initHealth();
  showToast(
    ok ? 'Servidor conectado correctamente.' : 'URL guardada, pero el servidor no responde aún.',
    ok ? 'success' : 'info',
  );
}

async function handleResetApi() {
  setApiBase('');
  dom.apiBaseInput.value = getDefaultApiBase();
  await initHealth();
  showToast('URL restablecida al valor predeterminado.', 'info');
}

async function handleClearAllDownloads() {
  const confirmed = await askConfirm({
    title: 'Vaciar descargas',
    message: '¿Eliminar todas las canciones descargadas para liberar espacio en tu dispositivo?',
    okLabel: 'Vaciar',
  });
  if (!confirmed) return;

  try {
    await offline.clearAll();
    state.playlists = await db.getAllPlaylistsWithTracks();
    renderPlaylists();
    const active = currentPlaylist();
    if (active) renderPlaylist(active);
    updateSheetDownload();
    await updateStorageInfo();
    showToast('Todas las descargas han sido eliminadas.', 'success');
  } catch {
    showToast('No se pudieron eliminar las descargas.', 'error');
  }
}

// --- Carga de playlists ----------------------------------------------------

function normalizePlaylist(data, url) {
  const seen = new Set();
  const tracks = (Array.isArray(data?.tracks) ? data.tracks : [])
    .map((track) => {
      const durationValue = Number(track?.duration);
      return {
        id: String(track?.id ?? ''),
        title: track?.title || 'Título desconocido',
        artist: track?.artist || 'Artista desconocido',
        duration: Number.isFinite(durationValue) ? durationValue : null,
        thumbnail: track?.thumbnail || '',
        downloaded: false,
        sizeBytes: 0,
      };
    })
    .filter((track) => {
      if (!track.id || seen.has(track.id)) return false;
      seen.add(track.id);
      return true;
    });

  const playlist = {
    id: String(data?.id || hashString(url)),
    title: data?.title?.trim() || 'Playlist sin título',
    url,
    createdAt: Date.now(),
    trackIds: tracks.map((track) => track.id),
  };

  return { playlist, tracks };
}

async function upsertPlaylist(playlist, tracks) {
  await db.savePlaylist(playlist, tracks);
  const hydrated = await db.getPlaylistWithTracks(playlist.id);

  const existingIndex = state.playlists.findIndex((item) => item.id === playlist.id);
  if (existingIndex >= 0) state.playlists.splice(existingIndex, 1);
  if (hydrated) state.playlists.unshift(hydrated);
}

function showPlaylist(playlistId) {
  const playlist = state.playlists.find((item) => item.id === playlistId);
  if (!playlist) return;

  if (state.activeId !== playlist.id) {
    state.filterQuery = '';
  }
  state.activeId = playlist.id;
  try {
    localStorage.setItem(STORAGE_KEYS.activePlaylist, playlist.id);
  } catch {
    /* almacenamiento no disponible */
  }

  dom.savedSection.hidden = true;
  renderPlaylist(playlist);
  renderPlaylists();
  updateModes();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function closePlaylist() {
  state.activeId = null;
  state.filterQuery = '';
  try {
    localStorage.removeItem(STORAGE_KEYS.activePlaylist);
  } catch {
    /* almacenamiento no disponible */
  }

  dom.playlistView.hidden = true;
  dom.savedSection.hidden = false;
  renderPlaylists();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function handleLoad(event) {
  event.preventDefault();
  const url = dom.playlistUrl.value.trim();

  if (!url) {
    showHint('Pega un enlace de playlist de YouTube Music.', 'error');
    return;
  }
  if (!/^https?:\/\//i.test(url)) {
    showHint('El enlace debe comenzar con http:// o https://', 'error');
    return;
  }

  if (!navigator.onLine) {
    showHint('Sin conexión: abre una playlist guardada para escuchar tus descargas.', 'error');
    return;
  }

  setLoading(true);
  clearHint();
  setServerStatus('checking', 'Conectando...');

  try {
    const data = await loadPlaylist(url, {
      onSlow: () => {
        setServerStatus('checking', 'Despertando...');
        showHint('Despertando servidor en la nube...', 'wake');
      },
      onResolved: () => setServerStatus('online', 'En línea'),
    });

    const { playlist, tracks } = normalizePlaylist(data, url);
    await upsertPlaylist(playlist, tracks);
    renderPlaylists();
    showPlaylist(playlist.id);
    setServerStatus('online', 'En línea');
    dom.playlistUrl.value = '';
    syncUrlActionButton();

    const count = tracks.length;
    if (count === 0) {
      showToast('La playlist no tiene canciones disponibles.', 'error');
    } else {
      showToast(`Playlist cargada: ${count} ${count === 1 ? 'canción' : 'canciones'}.`, 'success');
    }
  } catch (error) {
    if (error?.status) {
      setServerStatus('online', 'En línea');
      showHint(error.message || 'No se pudo cargar la playlist.', 'error');
    } else {
      setServerStatus('offline', navigator.onLine ? 'Sin conexión' : 'Modo Offline');
      showHint('No se pudo conectar con el servidor. Inténtalo de nuevo.', 'error');
    }
  } finally {
    setLoading(false);
  }
}

// --- Eventos globales ------------------------------------------------------

function cacheDom() {
  const ids = [
    'brandHomeBtn',
    'serverStatus',
    'serverStatusLabel',
    'loadForm',
    'playlistUrl',
    'urlActionBtn',
    'loadBtn',
    'loadHint',
    'savedSection',
    'storageInfo',
    'playlistList',
    'savedEmpty',
    'playlistView',
    'backToLibraryBtn',
    'playlistTitle',
    'playlistMeta',
    'playPlaylistBtn',
    'refreshPlaylistBtn',
    'deletePlaylistBtn',
    'trackFilterWrap',
    'trackFilter',
    'trackFilterEmpty',
    'trackList',
    'trackEmpty',
    'downloadPlaylist',
    'miniPlayer',
    'miniProgressFill',
    'miniOpen',
    'miniCover',
    'miniTitle',
    'miniArtist',
    'miniToggle',
    'miniNext',
    'playerSheet',
    'sheetBackdrop',
    'sheetPanel',
    'sheetClose',
    'sheetStatusBadge',
    'sheetCover',
    'sheetArtBg',
    'sheetTitle',
    'sheetArtist',
    'seekBar',
    'currentTime',
    'totalTime',
    'shuffleBtn',
    'prevBtn',
    'playBtn',
    'nextBtn',
    'repeatBtn',
    'downloadTrack',
    'downloadBanner',
    'downloadBannerLabel',
    'downloadBannerCount',
    'downloadBannerFill',
    'downloadCancel',
    'settingsModal',
    'settingsBackdrop',
    'settingsClose',
    'settingsForm',
    'apiBaseInput',
    'settingsServerInfo',
    'apiResetBtn',
    'settingsStorageInfo',
    'clearAllDownloadsBtn',
    'confirmModal',
    'confirmBackdrop',
    'confirmTitle',
    'confirmMessage',
    'confirmCancel',
    'confirmOk',
    'toast',
  ];
  ids.forEach((id) => {
    dom[id] = document.getElementById(id);
  });
}

function bindEvents() {
  dom.loadForm.addEventListener('submit', handleLoad);
  dom.playlistUrl.addEventListener('input', syncUrlActionButton);
  dom.urlActionBtn.addEventListener('click', async () => {
    if (dom.urlActionBtn.dataset.mode === 'clear') {
      dom.playlistUrl.value = '';
      syncUrlActionButton();
      clearHint();
      dom.playlistUrl.focus();
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        dom.playlistUrl.value = text.trim();
        syncUrlActionButton();
        clearHint();
      } else {
        showToast('El portapapeles está vacío.', 'info');
      }
    } catch {
      dom.playlistUrl.focus();
      showToast('Pega el enlace manualmente en el campo.', 'info');
    }
  });

  dom.brandHomeBtn.addEventListener('click', closePlaylist);
  dom.backToLibraryBtn.addEventListener('click', closePlaylist);

  dom.playlistList.addEventListener('click', (event) => {
    const card = event.target.closest('.playlist-card');
    if (card?.dataset.playlistId) showPlaylist(card.dataset.playlistId);
  });

  dom.playPlaylistBtn.addEventListener('click', playAllPlaylist);
  dom.refreshPlaylistBtn.addEventListener('click', () => {
    handleRefreshPlaylist().catch(() => {});
  });
  dom.deletePlaylistBtn.addEventListener('click', () => {
    handleDeletePlaylist().catch(() => {});
  });

  dom.trackFilter.addEventListener('input', () => {
    state.filterQuery = dom.trackFilter.value;
    const playlist = currentPlaylist();
    if (playlist) renderPlaylist(playlist);
  });

  dom.trackList.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const { action, trackId } = actionEl.dataset;

    if (action === 'play') startTrack(trackId);
    else if (action === 'download') {
      toggleTrackDownload(trackId).catch(() => {});
    }
  });

  dom.downloadPlaylist.addEventListener('click', () => {
    handlePlaylistDownload().catch(() => {});
  });

  dom.downloadTrack.addEventListener('click', () => {
    const track = player.currentTrack;
    if (track) toggleTrackDownload(track.id).catch(() => {});
  });

  dom.downloadCancel.addEventListener('click', () => {
    if (offline.cancel()) showToast('Cancelando descarga...', 'info');
  });

  dom.miniOpen.addEventListener('click', openSheet);
  dom.miniToggle.addEventListener('click', () => player.toggle());
  dom.miniNext.addEventListener('click', () => player.next());

  dom.sheetClose.addEventListener('click', closeSheet);
  dom.sheetBackdrop.addEventListener('click', closeSheet);
  bindSheetSwipe();

  dom.serverStatus.addEventListener('click', openSettings);
  dom.settingsClose.addEventListener('click', closeSettings);
  dom.settingsBackdrop.addEventListener('click', closeSettings);
  dom.settingsForm.addEventListener('submit', (e) => {
    handleSaveSettings(e).catch(() => {});
  });
  dom.apiResetBtn.addEventListener('click', () => {
    handleResetApi().catch(() => {});
  });
  dom.clearAllDownloadsBtn.addEventListener('click', () => {
    handleClearAllDownloads().catch(() => {});
  });

  dom.confirmCancel.addEventListener('click', () => resolveConfirm(false));
  dom.confirmBackdrop.addEventListener('click', () => resolveConfirm(false));
  dom.confirmOk.addEventListener('click', () => resolveConfirm(true));

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!dom.confirmModal.hidden) resolveConfirm(false);
    else if (!dom.settingsModal.hidden) closeSettings();
    else closeSheet();
  });

  dom.playBtn.addEventListener('click', () => player.toggle());
  dom.prevBtn.addEventListener('click', () => player.previous());
  dom.nextBtn.addEventListener('click', () => player.next());

  dom.shuffleBtn.addEventListener('click', () => {
    player.toggleShuffle();
    saveSettings();
  });
  dom.repeatBtn.addEventListener('click', () => {
    player.cycleRepeat();
    saveSettings();
  });

  dom.seekBar.addEventListener('input', () => {
    state.scrubbing = true;
    const fraction = Number(dom.seekBar.value) / 1000;
    updateSeekVisual(fraction, player.duration * fraction, player.duration);
  });
  dom.seekBar.addEventListener('change', () => {
    const fraction = Number(dom.seekBar.value) / 1000;
    player.seekToFraction(fraction);
    state.scrubbing = false;
  });

  player.addEventListener('track', (event) => updateNowPlaying(event.detail.track));
  player.addEventListener('state', updatePlayButtons);
  player.addEventListener('time', renderTime);
  player.addEventListener('queue', () => updateActiveTrack(player.currentTrack));
  player.addEventListener('mode', updateModes);
  player.addEventListener('error', () => {
    showToast('No se pudo reproducir la canción. Revisa la conexión.', 'error');
  });
  player.addEventListener('finished', () => {
    showToast('Fin de la lista de reproducción.');
  });

  offline.addEventListener('progress', (event) => renderProgress(event.detail));
  offline.addEventListener('track-start', (event) => {
    if (event.detail?.track) updateTrackRow(event.detail.track);
  });
  offline.addEventListener('track', (event) => {
    if (event.detail?.track) applyTrackUpdate(event.detail.track);
  });
  offline.addEventListener('done', (event) => {
    renderProgressDone(event.detail);
    updatePlaylistDownloadButton();
    updateSheetDownload();
    scheduleStorageInfo();
    renderPlaylists();

    const detail = event.detail || {};
    if (detail.cancelled) {
      showToast('Descarga cancelada.', 'info');
    } else if (detail.failed) {
      showToast(`Descarga finalizada con ${detail.failed} error(es).`, 'error');
    } else if (detail.total) {
      showToast(`Descarga completa: ${detail.completed} canción(es).`, 'success');
    }
  });
  offline.addEventListener('error', (event) => {
    const title = event.detail?.track?.title;
    if (event.detail?.track) updateTrackRow(event.detail.track);
    showToast(
      title ? `No se pudo descargar “${title}”.` : 'No se pudo descargar una canción.',
      'error',
    );
  });

  window.addEventListener('online', initHealth);
  window.addEventListener('offline', () => setServerStatus('offline', 'Modo Offline'));
}

// --- Arranque --------------------------------------------------------------

export async function initUI() {
  cacheDom();
  await loadState();
  bindEvents();
  syncUrlActionButton();
  updateModes();
  renderPlaylists();

  if (state.activeId) {
    showPlaylist(state.activeId);
  }

  updateSheetDownload();
  initHealth();
  updateStorageInfo();
}
