// Motor de audio persistente: un único objeto <audio> reutilizado para todas
// las pistas. Gestiona cola, aleatorio, repetir y Media Session.

import { REPEAT_MODES } from './config.js';
import { streamUrl } from './api.js';

function shuffleArray(items) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

class Player extends EventTarget {
  constructor() {
    super();
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.audio.hidden = true;
    this.audio.setAttribute('aria-hidden', 'true');
    document.body.append(this.audio);

    this._baseQueue = [];
    this._order = [];
    this._pos = -1;

    this.shuffle = false;
    this.repeat = 'off';
    this._loading = false;

    this._bindAudioEvents();
    this._bindMediaSession();
  }

  // --- Estado público -------------------------------------------------------

  get currentTrack() {
    if (this._pos < 0 || this._pos >= this._order.length) return null;
    return this._baseQueue[this._order[this._pos]] ?? null;
  }

  get queue() {
    return this._order
      .map((baseIndex) => this._baseQueue[baseIndex])
      .filter(Boolean);
  }

  get isPlaying() {
    return !this.audio.paused && !this.audio.ended;
  }

  get isLoading() {
    return this._loading;
  }

  get duration() {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
  }

  get currentTime() {
    return Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
  }

  // --- Cola ----------------------------------------------------------------

  setQueue(tracks) {
    const valid = Array.isArray(tracks) ? tracks.filter((track) => track && track.id) : [];
    this._baseQueue = valid;
    this._order = valid.map((_, index) => index);
    this._pos = -1;
    if (this.shuffle) this._order = shuffleArray(this._order);
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this._emit('queue');
  }

  playTrack(trackId) {
    const baseIndex = this._baseQueue.findIndex((track) => track.id === trackId);
    if (baseIndex === -1) return false;
    const pos = this._order.indexOf(baseIndex);
    if (pos === -1) return false;
    this._pos = pos;
    this._loadCurrent({ autoplay: true });
    return true;
  }

  playIndex(baseIndex) {
    const pos = this._order.indexOf(baseIndex);
    if (pos === -1) return false;
    this._pos = pos;
    this._loadCurrent({ autoplay: true });
    return true;
  }

  /**
   * Actualiza campos de una pista de la cola (p. ej. `downloaded`, `sizeBytes`)
   * para mantener el motor sincronizado con la persistencia offline.
   */
  updateTrack(trackId, patch = {}) {
    let changed = false;
    this._baseQueue = this._baseQueue.map((track) => {
      if (track.id !== trackId) return track;
      changed = true;
      return { ...track, ...patch };
    });

    if (changed && this.currentTrack?.id === trackId) {
      this._emit('track', { track: this.currentTrack });
    }
    return changed;
  }

  // --- Controles -----------------------------------------------------------

  play() {
    if (!this.currentTrack) return;
    const promise = this.audio.play();
    if (promise && typeof promise.catch === 'function') {
      promise.catch((error) => {
        // Autoplay bloqueado o error de red al cargar el stream.
        this._emit('error', { error });
      });
    }
  }

  pause() {
    this.audio.pause();
  }

  toggle() {
    if (this.isPlaying) this.pause();
    else this.play();
  }

  next({ auto = false } = {}) {
    if (this._order.length === 0) return;

    if (auto && this.repeat === 'one') {
      this.audio.currentTime = 0;
      this.play();
      return;
    }

    if (this._pos < this._order.length - 1) {
      this._pos += 1;
      this._loadCurrent({ autoplay: true });
      return;
    }

    if (this.repeat === 'all') {
      this._pos = 0;
      this._loadCurrent({ autoplay: true });
      return;
    }

    if (auto) {
      // Fin de la cola sin repetición: detener en la última pista.
      this.audio.pause();
      this._emit('state');
      this._emit('finished');
    } else if (this._order.length > 0) {
      this._pos = 0;
      this._loadCurrent({ autoplay: true });
    }
  }

  previous() {
    if (this._order.length === 0) return;

    if (this.audio.currentTime > 3) {
      this.seek(0);
      return;
    }

    if (this._pos > 0) {
      this._pos -= 1;
      this._loadCurrent({ autoplay: true });
      return;
    }

    if (this.repeat === 'all') {
      this._pos = this._order.length - 1;
      this._loadCurrent({ autoplay: true });
      return;
    }

    this.seek(0);
  }

  seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    const target = Math.max(0, Math.min(seconds, this.duration || seconds));
    this.audio.currentTime = target;
    this._emit('time');
  }

  seekToFraction(fraction) {
    if (this.duration > 0) this.seek(this.duration * fraction);
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    const currentBase = this.currentTrack
      ? this._baseQueue.findIndex((track) => track.id === this.currentTrack.id)
      : -1;

    if (this.shuffle) {
      const rest = this._order.filter((baseIndex) => baseIndex !== currentBase);
      this._order = currentBase >= 0 ? [currentBase, ...shuffleArray(rest)] : shuffleArray(rest);
      this._pos = currentBase >= 0 ? 0 : -1;
    } else {
      this._order = this._baseQueue.map((_, index) => index);
      this._pos = currentBase;
    }

    this._emit('mode');
  }

  cycleRepeat() {
    const nextIndex = (REPEAT_MODES.indexOf(this.repeat) + 1) % REPEAT_MODES.length;
    this.repeat = REPEAT_MODES[nextIndex];
    this._emit('mode');
  }

  // --- Internos ------------------------------------------------------------

  _loadCurrent({ autoplay = false } = {}) {
    const track = this.currentTrack;
    if (!track) return;

    this._loading = true;
    this.audio.src = streamUrl(track.id);
    this._updateMediaMetadata(track);
    this._emit('track', { track });
    this._emit('state');

    if (autoplay) this.play();
  }

  _bindAudioEvents() {
    this.audio.addEventListener('loadstart', () => {
      if (this.audio.src) {
        this._loading = true;
        this._emit('state');
      }
    });
    this.audio.addEventListener('waiting', () => {
      this._loading = true;
      this._emit('state');
    });
    this.audio.addEventListener('canplay', () => {
      this._loading = false;
      this._emit('state');
    });
    this.audio.addEventListener('playing', () => {
      this._loading = false;
      this._syncPlaybackState('playing');
      this._emit('state');
    });
    this.audio.addEventListener('play', () => {
      this._syncPlaybackState('playing');
      this._emit('state');
    });
    this.audio.addEventListener('pause', () => {
      this._loading = false;
      this._syncPlaybackState('paused');
      this._emit('state');
    });
    this.audio.addEventListener('timeupdate', () => {
      this._updatePositionState();
      this._emit('time');
    });
    this.audio.addEventListener('durationchange', () => this._emit('time'));
    this.audio.addEventListener('loadedmetadata', () => this._emit('time'));
    this.audio.addEventListener('ended', () => this.next({ auto: true }));
    this.audio.addEventListener('error', () => {
      this._loading = false;
      this._emit('state');
      // Ignora el error producido al limpiar la cola (sin src).
      if (this.audio.error && this.currentTrack && this.audio.src) {
        this._emit('error', { error: this.audio.error });
      }
    });
  }

  _bindMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;

    const handlers = {
      play: () => this.play(),
      pause: () => this.pause(),
      previoustrack: () => this.previous(),
      nexttrack: () => this.next(),
      seekto: (details) => {
        if (typeof details.seekTime === 'number') this.seek(details.seekTime);
      },
      seekbackward: (details) => {
        this.seek(this.currentTime - (details.seekOffset ?? 10));
      },
      seekforward: (details) => {
        this.seek(this.currentTime + (details.seekOffset ?? 10));
      },
    };

    Object.entries(handlers).forEach(([action, handler]) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        /* acción no soportada por el navegador */
      }
    });
  }

  _updateMediaMetadata(track) {
    if (!('mediaSession' in navigator) || !('MediaMetadata' in window)) return;

    const artwork = track.thumbnail
      ? [{ src: track.thumbnail, sizes: '480x360', type: 'image/jpeg' }]
      : [];

    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album ?? 'Sonora',
      artwork,
    });
  }

  _syncPlaybackState(state) {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = state;
  }

  _updatePositionState() {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') {
      return;
    }
    if (this.duration <= 0) return;

    try {
      navigator.mediaSession.setPositionState({
        duration: this.duration,
        playbackRate: this.audio.playbackRate || 1,
        position: Math.min(this.currentTime, this.duration),
      });
    } catch {
      /* posición inválida entre transiciones */
    }
  }

  _emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

export const player = new Player();
