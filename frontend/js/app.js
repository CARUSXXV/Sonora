// Punto de entrada de la PWA. Registra el Service Worker, solicita
// almacenamiento persistente y arranca la interfaz con persistencia offline.

import { initUI } from './ui.js';
import { APP_VERSION } from './config.js';
import { requestPersistentStorage } from './db.js';

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    console.info('[YT Music PWA] Service Worker no soportado por el navegador.');
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register(
      new URL('../sw.js', import.meta.url),
      { scope: './' },
    );

    registration.addEventListener('updatefound', () => {
      console.info('[YT Music PWA] Actualización del Service Worker disponible.');
    });

    console.info('[YT Music PWA] Service Worker registrado en:', registration.scope);
    return registration;
  } catch (error) {
    console.error('[YT Music PWA] Error al registrar el Service Worker:', error);
    return null;
  }
}

async function boot() {
  try {
    // El registro no bloquea el primer render.
    registerServiceWorker();

    // Persistencia de almacenamiento (evita purgas de descargas). No se espera:
    // algunos navegadores (p. ej. Firefox) dejan la promesa pendiente hasta que
    // el usuario responde, y eso no debe retrasar la UI ni el Service Worker.
    requestPersistentStorage();

    await initUI();
    console.info(`[YT Music PWA] v${APP_VERSION} lista`);
  } catch (error) {
    console.error('[YT Music PWA] Error al inicializar:', error);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
