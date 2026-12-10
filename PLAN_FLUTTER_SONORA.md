# Plan de Implementación — Sonora Flutter (`mobile/`)

Plan técnico para construir la app nativa Android de **Sonora** en Flutter dentro de `mobile/`, eliminando por completo la necesidad de backend en Render y de cookies de YouTube.

---

## 1. Estado actual de `mobile/`

El proyecto ya está inicializado (`Flutter 3.50.1`, `Dart 3.14.0`) con las dependencias instaladas en [mobile/pubspec.yaml](mobile/pubspec.yaml):

- `youtube_explode_dart: ^3.1.0` — extracción directa de playlists y streams de audio en el teléfono (IP residencial del usuario).
- `just_audio: ^0.10.6` + `just_audio_background: ^0.0.1-beta.17` + `audio_session: ^0.2.4` — reproducción en segundo plano y controles en pantalla de bloqueo / notificación.
- `sqflite: ^2.4.6` — persistencia relacional de playlists y pistas.
- `path_provider: ^2.1.6` + `path: ^1.9.1` — almacenamiento de archivos de audio descargados (`.m4a`/`.webm`) en disco.
- `cached_network_image: ^4.1.1` — caché offline de carátulas.
- `shared_preferences: ^2.5.6` — preferencias de usuario (`shuffle`, `repeat`, último estado).

---

## 2. Arquitectura propuesta (`mobile/lib/`)

```text
mobile/lib/
├── main.dart                     # Inicializa JustAudioBackground, AudioSession y arranca SonoraApp
├── theme/
│   └── sonora_theme.dart         # Paleta oscura OLED (#030303, #121212, acento #D4002A) + tipografía
├── models/
│   ├── playlist.dart             # Modelo Playlist (id, title, url, createdAt, trackIds, tracks)
│   └── track.dart                # Modelo Track (id, title, artist, durationSec, thumbnail, localPath, sizeBytes)
├── services/
│   ├── db_service.dart           # SQLite (tablas playlists, playlist_tracks, tracks)
│   ├── youtube_service.dart      # Wrapper de YoutubeExplode (parseo de URL, getPlaylist, getAudioStreamInfo)
│   ├── download_service.dart     # Cola de descargas concurrente (2 workers), progreso en Stream/ChangeNotifier, cancelación y borrado
│   └── player_service.dart       # Wrapper de AudioPlayer + ConcatenatingAudioSource/playlist dinámica, shuffle, repeat, MediaItem
└── ui/
    ├── screens/
    │   ├── home_screen.dart      # Cabecera Sonora, barra de URL (Pegar/Limpiar/Cargar), vista Biblioteca <-> Playlist
    │   └── settings_sheet.dart   # Modal/sheet de almacenamiento local y vaciar descargas
    └── widgets/
        ├── playlist_view.dart    # Botón "← Mis playlists", header con Reproducir/Descargar/Actualizar/Eliminar y buscador
        ├── track_tile.dart       # Carátula + ecualizador animado si está activa + duración + botón nube/spinner/check verde
        ├── mini_player.dart      # Mini-player flotante con barra de progreso, play/pause/loading y siguiente
        ├── player_sheet.dart     # Bottom sheet deslizable con carátula difuminada, seek bar, controles y descarga individual
        └── download_banner.dart  # Banner de progreso global con botón cancelar
```

---

## 3. Configuración nativa Android (Paso obligatorio)

1. **`mobile/android/app/src/main/AndroidManifest.xml`**:
   - Cambiar `android:label="Sonora"`.
   - Agregar permisos:
     - `android.permission.INTERNET`
     - `android.permission.WAKE_LOCK`
     - `android.permission.FOREGROUND_SERVICE`
     - `android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK`
   - Registrar `com.ryanheise.audioservice.AudioService` (`foregroundServiceType="mediaPlayback"`) y `com.ryanheise.audioservice.MediaButtonReceiver`.
2. **`mobile/android/app/src/main/kotlin/com/sonora/sonora/MainActivity.kt`**:
   - Hacer que `MainActivity` herede de `AudioServiceActivity` (de `com.ryanheise.audioservice.AudioServiceActivity`) para que `just_audio_background` funcione sin errores en Android.
3. **`mobile/android/app/build.gradle.kts`**:
   - Confirmar `minSdk >= 21` (si `flutter.minSdkVersion` es menor, fijar `minSdk = 21` o `23`).
   - Copiar o configurar los íconos de `frontend/assets/icons/` para el launcher de Android (opcional o con `flutter_launcher_icons`).

---

## 4. Detalles clave de implementación (paridad + mejoras respecto a la web)

### A. Extracción directa sin backend (`youtube_service.dart`)
- Aceptar URLs de `youtube.com`, `music.youtube.com` y `youtu.be` con parámetro `list=...` (`PlaylistId`).
- `extractPlaylist(url)`:
  - Usar `yt.playlists.get(playlistId)` y `yt.playlists.getVideos(playlistId)`.
  - Mapear a `Track` (`id`, `title`, `artist`, `duration`, `thumbnail`).
- `resolveAudioStream(videoId)`:
  - Usar `yt.videos.streamsClient.getManifest(videoId)`.
  - Priorizar `audioOnly.withHighestBitrate()` prefiriendo contenedor `mp4`/`m4a` (máxima compatibilidad en Android con ExoPlayer/`just_audio`) y fallback a `audioOnly.withHighestBitrate()`.
  - Cachear en memoria con TTL (ej. 2 horas) para no re-consultar si el usuario repite la canción.

### B. Reproducción híbrida Offline + Streaming (`player_service.dart`)
- Al reproducir una pista `track`:
  - **Si `track.localPath != null && File(track.localPath!).existsSync()`**: reproducir directo desde archivo local (`AudioSource.file(track.localPath!, tag: MediaItem(...))`). Cero consumo de red, seek instantáneo.
  - **Si no está descargada**: resolver la URL de audio con `youtube_service.dart` y reproducir con `AudioSource.uri(streamUri, tag: MediaItem(...))`.
  - Si la URL de YouTube caduca o falla (`403`), invalidar la caché de esa pista, re-resolver una vez y reintentar.
- Gestionar cola (`setQueue`, `playTrack`, `next`, `previous` con regla de >3s vuelve a `0:00`, `shuffle` preservando pista actual, `repeat`: `off` → `all` → `one`).
- Persistir `shuffle` y `repeat` en `SharedPreferences`.

### C. Descargas offline reales (`download_service.dart`)
- Guardar archivos en `<appDocumentsDir>/sonora_audio/<videoId>.<ext>`.
- Descarga con `HttpClient` / `http` en streaming directo a archivo temporal `.part` y renombrar al terminar (evita archivos corruptos si se cancela).
- Cola con concurrencia `2`, `CancelToken`/flag por job, notificación reactiva inmediata:
  - Antes de emitir evento de pista completada, quitar el `trackId` del `Set<String> activeDownloadIds` para que la UI pase de spinner amarillo a check verde al instante.
- Reflejar `localPath` y `sizeBytes` en SQLite (`db_service.dart`).

### D. UI / UX fiel a Sonora (`frontend/` → Flutter)
- Estética oscura OLED (`#030303` fondo, `#121212` superficies, `#D4002A` acento, `#2ECC71` offline).
- **Navegación Biblioteca ↔ Playlist:** al iniciar muestra **Mis playlists**; al abrir una playlist se muestra el botón superior **← Mis playlists** (sin detener el mini-player).
- **Barra URL:** campo con botón contextual **Pegar** (cuando está vacío, usa `Clipboard.getData`) / **Limpiar** (cuando tiene texto).
- **Vista de playlist:** botones **Reproducir**, **Descargar / Offline lista / Cancelar**, **Actualizar** y **Eliminar** (con diálogo de confirmación), más buscador en tiempo real cuando haya >6 canciones.
- **Mini-player flotante** sobre el borde inferior con progreso, play/pause/loading y siguiente.
- **Player Sheet expandido:** `DraggableScrollableSheet` o `showModalBottomSheet` a pantalla casi completa con fondo difuminado de carátula, badge `Offline` / `Streaming`, slider de progreso táctil, controles completos y descarga individual.

---

## 5. Verificación y compilación APK

1. `cd mobile && flutter analyze` (0 errores).
2. `flutter test` (tests unitarios para modelos, DB y lógica de cola).
3. `flutter build apk --release` para generar el `.apk` instalable en el Samsung (`mobile/build/app/outputs/flutter-apk/app-release.apk`).

