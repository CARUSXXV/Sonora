# Plan de Despliegue para Usar Sonora en tu Teléfono

Esta guía explica paso a paso cómo subir la aplicación a internet (gratis) y cómo instalarla en tu teléfono Android o iPhone como una app nativa (**PWA**) con soporte para **modo offline**.

---

## Flujo recomendado sin cookies: Vercel permanente + túnel solo para descargar

Si no quieres configurar `YT_COOKIES_B64` en Render, la forma más cómoda es usar **Vercel de forma permanente** y encender el backend local en tu PC **únicamente cuando quieras descargar playlists nuevas**:

1. **En tu teléfono (siempre):** abre e instala la PWA desde **https://sonora-frontend-blue.vercel.app**. Toda la música que descargues se reproduce offline en cualquier momento, incluso con tu PC apagado.
2. **Cuando quieras descargar música nueva en tu PC:**
   ```bash
   # Terminal 1: backend permitiendo el túnel HTTPS
   cd backend && ALLOWED_ORIGIN_REGEX='https://.*' .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000

   # Terminal 2: un único túnel para el backend
   cloudflared tunnel --no-autoupdate --url http://localhost:8000
   ```
   *(Si no tienes `cloudflared` instalado globalmente, descárgalo en `/tmp/cloudflared`:)*
   ```bash
   curl -sL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /tmp/cloudflared
   chmod +x /tmp/cloudflared
   ```
3. **En la app del teléfono:** toca la píldora superior derecha (**Servidor y Almacenamiento**), pega la URL `https://...trycloudflare.com` que imprimió el túnel y pulsa **Guardar y probar**.
4. **Descarga tus canciones** y, al terminar, ya puedes cerrar los procesos de tu PC.

---

## Opción rápida sin GitHub ni nube: Túnel temporal completo (`cloudflared`)

Si todavía no quieres subir el código a GitHub ni configurar Render/Vercel, puedes exponer tu servidor local por **HTTPS** en segundos usando **Cloudflare Quick Tunnel** (gratis, sin cuenta):

1. **Descarga `cloudflared`** (Linux x86_64):
   ```bash
   curl -sL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /tmp/cloudflared
   chmod +x /tmp/cloudflared
   ```
2. **Arranca el backend** permitiendo orígenes HTTPS del túnel (`ALLOWED_ORIGIN_REGEX='https://.*'`):
   ```bash
   cd backend
   ALLOWED_ORIGIN_REGEX='https://.*' .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```
3. **Arranca el frontend** en otra terminal:
   ```bash
   python3 -m http.server 5500 --bind 0.0.0.0 -d frontend
   ```
4. **Abre los dos túneles HTTPS** (uno para cada puerto):
   ```bash
   /tmp/cloudflared tunnel --no-autoupdate --url http://localhost:8000
   /tmp/cloudflared tunnel --no-autoupdate --url http://localhost:5500
   ```
5. En tu teléfono:
   - Abre la URL `https://...trycloudflare.com` del **frontend (puerto 5500)** en Chrome (Android) o Safari (iOS).
   - Toca la píldora de estado del servidor (arriba a la derecha), pega la URL `https://...trycloudflare.com` del **backend (puerto 8000)** y pulsa **Guardar y probar**.
   - Instala la PWA o crea el acceso directo y descarga tus playlists.

> **Importante:** Las canciones que descargues quedarán guardadas en tu teléfono y seguirán funcionando en modo offline incluso después de cerrar los túneles o apagar tu PC. Solo necesitarás volver a encender los túneles (o desplegar en Vercel/Render) cuando quieras cargar playlists nuevas o descargar más canciones.

---

## Arquitectura del despliegue permanente

Necesitas publicar dos partes:

1. **Backend (`backend/`)** en **Render** o **Koyeb** (Python + FastAPI + `yt-dlp`).
2. **Frontend (`frontend/`)** en **Vercel** (HTML/CSS/JS estático + Service Worker).

> **Importante:** Los Service Workers y el modo offline de las PWA **solo funcionan sobre HTTPS** (Vercel te da HTTPS automáticamente).

---

## Paso 1: Subir el proyecto a GitHub

Si aún no lo has subido a GitHub:

```bash
git init
git add .
git commit -m "Mejoras UI/UX y preparación para despliegue"
git branch -M main
git remote add origin https://github.com/TU_USUARIO/TU_REPO.git
git push -u origin main
```

*(El archivo `.gitignore` ya excluye `.env`, `cookies.txt`, `partes/` y `promptcompleto.md`.)*

---

## Paso 2: Desplegar el Backend (Render)

1. Crea una cuenta en [Render](https://render.com) y pulsa **New → Web Service**.
2. Conecta tu repositorio de GitHub.
3. Configura los campos exactamente así:
   - **Root Directory:** `backend`
   - **Runtime:** `Python 3`
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Instance Type:** `Free`
4. En **Environment Variables**, añade:
   - `ALLOWED_ORIGINS` = `https://tu-proyecto.vercel.app` *(puedes poner temporalmente `*` o actualizarlo después de desplegar Vercel; el backend también acepta cualquier subdominio `*.vercel.app` por defecto).*
   - *(Opcional, solo si YouTube bloquea la IP de Render)* `YT_COOKIES_B64` = tu archivo de cookies en Base64 (ver Paso 5).
5. Pulsa **Create Web Service** y espera a que termine el build.
6. Copia la URL que te da Render (ejemplo: `https://yt-music-api.onrender.com`).
7. Verifica en tu navegador que `https://tu-backend.onrender.com/health` responde:
   ```json
   {"status":"ok","yt_dlp_version":"..."}
   ```

> **Nota sobre el plan gratuito de Render:** El servidor se "duerme" tras ~15 minutos sin uso. Al abrir una playlist después de un tiempo, tardará ~50–70 segundos en despertar; la app mostrará *"Despertando servidor en la nube..."* y reintentará automáticamente.

---

## Paso 3: Desplegar el Frontend (Vercel)

### Opción A: Apuntar la URL por defecto en el código (recomendado)
Antes de desplegar en Vercel, abre `frontend/js/config.js` y cambia la línea 6:

```js
const PRODUCTION_API_BASE = 'https://tu-backend.onrender.com';
```

Haz `git add`, `git commit` y `git push`.

### Opción B: Cambiar la URL directo desde el teléfono
Gracias a los ajustes añadidos en la interfaz, también puedes desplegar tal cual y luego configurar la URL del backend desde el botón de estado del servidor en la esquina superior derecha de la app en tu teléfono.

### Configurar Vercel:
1. Entra a [Vercel](https://vercel.com) y pulsa **Add New → Project**.
2. Importa tu repositorio de GitHub.
3. Configura:
   - **Root Directory:** `frontend`
   - **Framework Preset:** `Other`
   - **Build Command:** *(déjalo vacío)*
   - **Output Directory:** *(déjalo vacío)*
4. Pulsa **Deploy**.
5. Abre la URL HTTPS que te entrega Vercel (ejemplo: `https://yt-music-pwa.vercel.app`).

---

## Paso 4: Instalar la PWA en tu teléfono

### En Android (Chrome / Edge / Brave)
1. Abre tu URL de Vercel (`https://tu-proyecto.vercel.app`) en **Google Chrome**.
2. Espera unos segundos a que aparezca el banner **"Añadir a la pantalla de inicio"** o toca el menú `⋮` → **Instalar aplicación** (o *Añadir a pantalla de inicio*).
3. Confirma **Instalar**.
4. Ya tendrás el ícono de **YT Music** en tu cajón de apps y se abrirá a pantalla completa sin barra de navegador.

### En iPhone / iPad (Safari — obligatorio usar Safari)
1. Abre tu URL de Vercel en **Safari** (en iOS, Chrome no permite instalar PWAs con Service Worker completo).
2. Toca el botón **Compartir** (cuadrado con flecha hacia arriba en la barra inferior).
3. Desliza hacia abajo y selecciona **Añadir a la pantalla de inicio** (*Add to Home Screen*).
4. Toca **Añadir**.
5. Abre la app desde el ícono nuevo en tu pantalla de inicio.

---

## Paso 5: Verificar y configurar desde el teléfono

1. Al abrir la app en tu teléfono, mira la píldora superior derecha (`En línea` / `Sin conexión`).
2. Si necesitas cambiar o verificar la URL del backend, **toca esa píldora** para abrir **Servidor y Almacenamiento**:
   - Pega la URL de tu backend (sin `/` al final, ej. `https://yt-music-api.onrender.com`).
   - Pulsa **Guardar y probar**.
   - Debe cambiar a verde (`En línea`).
3. Pega el enlace de una playlist pública o no listada de YouTube Music (ej. `https://music.youtube.com/playlist?list=...`) y pulsa **Cargar**.
4. Pulsa **Descargar** para guardar las canciones en el almacenamiento local del teléfono.
5. Activa el **Modo Avión** en tu teléfono, cierra y vuelve a abrir la app: podrás reproducir todas las canciones descargadas y adelantar/retroceder la barra de progreso sin conexión.

---

## Paso 6 (Solo si YouTube bloquea descargas en la nube): Cookies (`YT_COOKIES_B64`)

A veces YouTube pide *"Sign in to confirm you're not a bot"* a servidores como Render. Si te ocurre:

1. En tu computadora, usa una cuenta secundaria/dedicada de Google con sesión iniciada en YouTube.
2. Instala una extensión como **Get cookies.txt LOCALLY** y exporta las cookies de `youtube.com` en formato **Netscape** (`cookies.txt`).
3. Convierte el archivo a una sola línea Base64:
   ```bash
   # Linux
   base64 -w0 cookies.txt > cookies.b64

   # macOS
   base64 -i cookies.txt | tr -d '\n' > cookies.b64
   ```
4. Copia el contenido de `cookies.b64` y pégalo en Render → **Environment Variables → `YT_COOKIES_B64`**.
5. Haz un redeploy del servicio en Render.

---

## Checklist rápido de uso diario

- **Actualizar `yt-dlp` si YouTube cambia algo:** En Render pulsa **Manual Deploy → Deploy latest commit** (como `yt-dlp` no tiene versión fija en `requirements.txt`, instalará la última versión automáticamente).
- **Liberar espacio en el teléfono:** Dentro de una playlist pulsa **Offline lista** para borrar sus descargas, o abre el panel de **Servidor y Almacenamiento** (píldora superior derecha) → **Vaciar descargas**.
- **Uso en red local sin internet externo (opcional):** Si corres el backend en tu PC (`uvicorn app.main:app --host 0.0.0.0 --port 8000`) y tu teléfono está en el mismo Wi-Fi, puedes apuntar la app a `http://IP_DE_TU_PC:8000` (solo en navegadores que permitan HTTP local; para PWA completa offline se recomienda HTTPS con Vercel + Render).

