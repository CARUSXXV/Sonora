# Sonora — App Móvil Android (Flutter)

Aplicación móvil nativa de **Sonora** para escuchar playlists de YouTube / YouTube Music sin anuncios, con descargas offline reales y reproducción en segundo plano directamente desde el dispositivo (sin backend externo ni cookies).

## Requisitos

- Flutter SDK (`>= 3.50.0`) y Android SDK configurados.
- Dispositivo Android con `API >= 21` (Android 5.0 o superior).

## Verificación rápida

```bash
cd mobile
flutter analyze
flutter test
```

## Compilar el APK

Para generar el APK de instalación (`release`):

```bash
cd mobile
flutter build apk --release
```

El archivo compilado se generará en:

```text
mobile/build/app/outputs/flutter-apk/app-release.apk
```

Para compilación de depuración (`debug`):

```bash
flutter build apk --debug
```

## Instalar el APK en Android

### Opción 1: Por cable USB con `adb`

1. Activa la **Depuración por USB** en tu teléfono (*Ajustes → Opciones de desarrollador*).
2. Conecta el dispositivo por USB y ejecuta:

```bash
adb install -r mobile/build/app/outputs/flutter-apk/app-release.apk
```

### Opción 2: Transferencia directa al teléfono

1. Copia `mobile/build/app/outputs/flutter-apk/app-release.apk` al almacenamiento del teléfono (por USB, Drive, Telegram, etc.).
2. Abre el archivo `.apk` desde el gestor de archivos de Android.
3. Si Android lo solicita, habilita **"Instalar aplicaciones desconocidas"** para tu gestor de archivos y confirma la instalación.
