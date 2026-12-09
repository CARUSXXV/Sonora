# Sonora (YT Music PWA)

Reproductor móvil de playlists de YouTube Music, instalable como PWA, con streaming sin anuncios y **modo offline real** (IndexedDB + Cache API + Service Worker con soporte `Range`).

- **Frontend:** HTML/CSS/JavaScript vanilla (ES Modules), sin bundlers. Desplegable en Vercel.
- **Backend:** FastAPI + yt-dlp. Proxy de audio con HTTP `206 Partial Content`. Desplegable en Render o Koyeb.
- **Offline:** metadatos en IndexedDB, binarios de audio y carátulas en Cache API, servidos sin conexión por el Service Worker.

```
.
├── backend/                # API FastAPI (Root Directory en Render/Koyeb)
│   ├── app/
│   ├── requirements.txt
│   ├── Procfile
│   └── .env.example
├── frontend/               # PWA estática (Root Directory en Vercel)
│   ├── index.html
│   ├── manifest.json
│   ├── sw.js               # App Shell + audio Range 206
│   ├── vercel.json
│   ├── css/
│   └── js/
└── README.md
```

> `promptcompleto.md` y `partes/` son notas locales de trabajo y están en `.gitignore`.

---

## 1. Ejecución local

Requisitos: Python 3.10+ y un navegador moderno. El Service Worker **solo funciona sobre `http://localhost` o HTTPS** (no abras `index.html` con `file://`).

### Backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env               # opcional: ALLOWED_ORIGINS, YT_COOKIES_B64
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

Comprobaciones rápidas:

```bash
curl http://localhost:8000/health
# {"status":"ok","yt_dlp_version":"..."}

curl "http://localhost:8000/api/playlist?url=https://music.youtube.com/playlist?list=TU_LIST_ID"

curl -I -H "Range: bytes=0-1023" http://localhost:8000/api/stream/TU_VIDEO_ID
# HTTP/1.1 206 Partial Content
# Accept-Ranges: bytes
# Content-Range: bytes 0-1023/TOTAL
```

### Frontend

En otra terminal, sirve la carpeta `frontend` por HTTP:

```bash
python -m http.server 5500 -d frontend
```

Abre <http://localhost:5500>. `frontend/js/config.js` usa `http://localhost:8000` automáticamente en local; si necesitas otro backend:

```js
localStorage.setItem('ytm-api-base', 'https://tu-backend.onrender.com');
```

### Prueba rápida en teléfono sin GitHub (`cloudflared`)

Para usar HTTPS, instalar la PWA y probar el modo offline en el móvil directamente desde tu PC (sin cookies ni despliegue previo):

```bash
# Terminal 1: backend permitiendo el túnel HTTPS
cd backend && ALLOWED_ORIGIN_REGEX='https://.*' .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000

# Terminal 2: frontend (opcional si ya usas Vercel)
python3 -m http.server 5500 --bind 0.0.0.0 -d frontend

# Terminales 3 y 4: túneles gratuitos sin cuenta
cloudflared tunnel --no-autoupdate --url http://localhost:8000
cloudflared tunnel --no-autoupdate --url http://localhost:5500
```

> **Modo híbrido recomendado:** si ya desplegaste el frontend en Vercel (`https://sonora-frontend-blue.vercel.app`), solo necesitas levantar el backend (`:8000`) y **un único túnel** (`cloudflared` → `:8000`) cuando quieras descargar canciones nuevas sin usar cookies de YouTube. Consulta [PLAN_DESPLIEGUE_MOVIL.md](PLAN_DESPLIEGUE_MOVIL.md) para más detalles.

---

## 2. Cookies de YouTube (`YT_COOKIES_B64`)

YouTube puede pedir verificación anti-bot a IPs de la nube. La solución es exportar cookies de una cuenta **dedicada** y pasarlas al backend en Base64.

1. Instala una extensión de exportación de cookies (por ejemplo “Get cookies.txt LOCALLY”) en un navegador con sesión iniciada en YouTube.
2. Exporta las cookies de `youtube.com` en formato **Netscape** y guarda el archivo como `cookies.txt`.
3. Codifícalo en una sola línea Base64:

   ```bash
   # Linux
   base64 -w0 cookies.txt > cookies.b64

   # macOS
   base64 -i cookies.txt | tr -d '\n' > cookies.b64
   ```

4. Copia el contenido de `cookies.b64` como valor de la variable de entorno `YT_COOKIES_B64`.

   ```bash
   export YT_COOKIES_B64="$(cat cookies.b64)"
   ```

El backend decodifica esa variable a `/tmp/cookies.txt` al arrancar y lo pasa a `yt-dlp` solo si el archivo existe. **No subas `cookies.txt` al repositorio** (ya está en `.gitignore`).

---

## 3. Despliegue del backend (Render)

1. Sube el repositorio a GitHub/GitLab.
2. En Render: **New → Web Service** y conecta el repositorio.
3. Configura:
   - **Root Directory:** `backend`
   - **Runtime:** Python 3
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
4. **Environment Variables:**
   - `ALLOWED_ORIGINS` = `https://tu-frontend.vercel.app` (puedes separar varios con comas).
   - `YT_COOKIES_B64` = el Base64 del paso anterior.
   - Opcionales: `CACHE_MAXSIZE` (por defecto `500`), `CACHE_TTL` (por defecto `10800` segundos).
5. Verifica `https://tu-backend.onrender.com/health`.

> Plan gratuito: el servicio “duerme” tras inactividad. La PWA muestra “Despertando servidor en la nube…” y reintenta automáticamente (~70 s).

### Alternativa Koyeb

1. **Create Service → GitHub** y elige el repositorio.
2. **Work directory:** `backend`
3. **Build command:** `pip install -r requirements.txt`
4. **Run command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT` (o usa `Procfile`).
5. Añade las mismas variables de entorno (`ALLOWED_ORIGINS`, `YT_COOKIES_B64`).
6. Expón el puerto HTTP público y verifica `/health`.

> `yt-dlp` va **sin versión fija** en `requirements.txt` a propósito: si YouTube cambia sus firmas, basta con un redeploy manual para actualizarlo.

---

## 4. Despliegue del frontend (Vercel)

1. En Vercel: **Add New → Project** y conecta el repositorio.
2. Configura:
   - **Root Directory:** `frontend`
   - **Framework Preset:** Other
   - **Build Command:** *(vacío)*
   - **Output Directory:** *(vacío / raíz)*
3. Ajusta la URL del backend en `frontend/js/config.js`:

   ```js
   const PRODUCTION_API_BASE = 'https://tu-backend.onrender.com';
   ```

   (También puedes sobrescribirla en el dispositivo con `localStorage.setItem('ytm-api-base', '...')`.)
4. Despliega y abre `https://tu-frontend.vercel.app`.

`frontend/vercel.json` fuerza `Cache-Control: no-cache, no-store, must-revalidate` para `/sw.js`, habilita `Service-Worker-Allowed: /` y define un fallback SPA limpio. Los archivos estáticos existentes siempre tienen prioridad.

> Si cambias `ALLOWED_ORIGINS` en el backend, haz un redeploy para que el CORS incluya tu dominio final de Vercel.

---

## 5. Modo offline: cómo funciona

- **IndexedDB (`ytm-pwa-db`)**
  - `playlists`: `{ id, title, url, createdAt, trackIds: [] }`
  - `tracks`: `{ id, title, artist, duration, thumbnail, downloaded, sizeBytes }`
- **Cache API**
  - `ytm-audio-v1`: respuesta completa `200 OK` de cada audio descargado, con clave = URL del stream.
  - `ytm-covers-v1`: carátulas (mejor esfuerzo; soporta respuestas opacas `no-cors`).
- **Service Worker (`sw.js`)**
  - App Shell **Cache-First** (HTML, CSS, JS, íconos, manifest).
  - Intercepta `/api/stream/{video_id}`: si el audio está en caché y llega `Range`, responde `206 Partial Content` calculando `Content-Range`/`Content-Length` con fin **inclusivo** (sin off-by-one). Sin `Range`, responde el `200` completo (también con `Accept-Ranges: bytes`). Si no está en caché, deja pasar a la red.
  - En `activate` elimina cachés de versiones anteriores y toma control de los clientes.

---

## 6. Verificar el Modo Avión en local (Chrome DevTools)

1. Arranca backend (`:8000`) y frontend (`:5500`) y abre `http://localhost:5500` con conexión.
2. En DevTools → **Application → Service Workers**, confirma que `sw.js` está *activated and is running*.
3. Carga una playlist y pulsa **Descargar** (canción o playlist). Espera el aviso “Descarga completa”. En **Application → Storage** verifica IndexedDB `ytm-pwa-db` y Cache Storage `ytm-audio-v1` / `ytm-covers-v1`.
4. En DevTools → **Network**, activa **Offline** (o pon el móvil en Modo Avión real).
5. Recarga la PWA. Debe abrir desde el App Shell, mostrar la playlist y las pistas con estado descargado.
6. Reproduce una canción descargada y mueve la barra de progreso (seek). En la pestaña **Network** las respuestas de `/api/stream/...` deben ser `206` servidas por el Service Worker.
7. Detén el backend por completo y repite: las canciones descargadas deben seguir sonando; las no descargadas fallarán con aviso.

### Verificación de `Content-Range`

Con un audio descargado, en DevTools → Network inspecciona una petición `206`:

- Para `Range: bytes=0-1023` → `Content-Range: bytes 0-1023/TOTAL` y `Content-Length: 1024`.
- Para `Range: bytes=1000-` → `Content-Range: bytes 1000-<TOTAL-1>/TOTAL` y `Content-Length: TOTAL-1000`.
- Para `Range: bytes=-500` → `Content-Range: bytes <TOTAL-500>-<TOTAL-1>/TOTAL` y `Content-Length: 500`.

Si el `end` fuese `TOTAL` o el largo fuese uno de más, habría un error off-by-one.

---

## 7. Actualizaciones y caché

- Al cambiar CSS/JS del App Shell, incrementa los nombres de caché en `frontend/js/config.js` (`CACHE_NAMES`) y en `frontend/sw.js` (`SHELL_CACHE`), o cambia la versión para forzar la limpieza en `activate`.
- `sw.js` se sirve con `no-cache`, por lo que el navegador siempre busca la última versión.
- Para liberar espacio, usa el botón **Limpiar** de la playlist o el botón de descarga de cada pista.

---

## 8. Solución de problemas

| Síntoma | Causa probable | Solución |
| --- | --- | --- |
| “Sin conexión” al cargar playlist | Backend dormido o CORS | Abre `/health`, revisa `ALLOWED_ORIGINS` y espera el cold start |
| Error 403/“Sign in to confirm” | YouTube bloquea la IP | Configura `YT_COOKIES_B64` |
| El audio no suena offline | No se descargó o el SW no está activo | Descarga de nuevo y revisa Application → Service Workers |
| Seek falla offline | Respuesta `206` incorrecta | Revisa `Content-Range` como en la sección 6 |
| Cambios no se ven | App Shell en caché | Sube versión de caché y recarga dos veces |
| `Range` no soportado en iOS | Petición sin `Accept-Ranges` | El SW añade `Accept-Ranges: bytes` en las respuestas de audio |

---

## 9. Comandos útiles

```bash
# Backend local
uvicorn app.main:app --reload --port 8000

# Frontend local
python -m http.server 5500 -d frontend

# Comprobar rango en el proxy
curl -sD - -o /dev/null -H "Range: bytes=0-1023" \
  http://localhost:8000/api/stream/TU_VIDEO_ID
```
