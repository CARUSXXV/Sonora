import asyncio
import re
from typing import Any, Optional
from urllib.parse import parse_qs, urlparse

import yt_dlp
from cachetools import TTLCache
from yt_dlp.utils import DownloadError

from ..config import CACHE_MAXSIZE, CACHE_TTL, COOKIES_FILE

_stream_cache: TTLCache = TTLCache(maxsize=CACHE_MAXSIZE, ttl=CACHE_TTL)

_ALLOWED_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
}
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_DEAD_TITLES = {"[deleted video]", "[private video]"}
_CONTENT_TYPES = {
    "m4a": "audio/mp4",
    "mp4": "audio/mp4",
    "webm": "audio/webm",
    "opus": "audio/ogg",
    "ogg": "audio/ogg",
    "mp3": "audio/mpeg",
}


def _base_options() -> dict[str, Any]:
    options: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "socket_timeout": 30,
        "retries": 3,
    }
    if COOKIES_FILE.exists():
        options["cookiefile"] = str(COOKIES_FILE)
    return options


def validate_playlist_url(url: str) -> str:
    clean = (url or "").strip()
    parsed = urlparse(clean)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("La URL debe comenzar con http:// o https://")
    if parsed.netloc.lower() not in _ALLOWED_HOSTS:
        raise ValueError("Solo se admiten URLs de YouTube o YouTube Music")
    list_ids = parse_qs(parsed.query).get("list")
    if not list_ids or not list_ids[0].strip():
        raise ValueError("La URL debe incluir el parámetro 'list' de una playlist")
    return clean


def _name_of(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        return str(value.get("name") or "").strip()
    return ""


def _artist(entry: dict[str, Any]) -> str:
    artists = entry.get("artists")
    if isinstance(artists, list):
        names = [name for name in (_name_of(item) for item in artists) if name]
        if names:
            return ", ".join(names)
    for key in ("artist", "creator", "uploader", "channel"):
        name = _name_of(entry.get(key))
        if name:
            return name
    return "Artista desconocido"


def _duration(entry: dict[str, Any]) -> Optional[int]:
    value = entry.get("duration")
    if value is None:
        return None
    try:
        return int(round(float(value)))
    except (TypeError, ValueError):
        return None


def _thumbnail(entry: dict[str, Any]) -> str:
    thumb = entry.get("thumbnail")
    if isinstance(thumb, str) and thumb.strip():
        return thumb.strip()
    thumbnails = entry.get("thumbnails")
    if isinstance(thumbnails, list):
        for item in reversed(thumbnails):
            if isinstance(item, dict) and item.get("url"):
                return str(item["url"])
    return f"https://i.ytimg.com/vi/{entry.get('id')}/hqdefault.jpg"


def _extract_playlist_sync(url: str) -> Optional[dict[str, Any]]:
    options = _base_options()
    options.update(
        {
            "extract_flat": True,
            "skip_download": True,
            "noplaylist": False,
        }
    )
    with yt_dlp.YoutubeDL(options) as ydl:
        return ydl.extract_info(url, download=False)


async def extract_playlist(url: str) -> dict[str, Any]:
    clean_url = validate_playlist_url(url)
    info = await asyncio.to_thread(_extract_playlist_sync, clean_url)
    if not info:
        raise DownloadError("yt-dlp no devolvió información para la playlist")

    entries = info.get("entries") or []
    tracks: list[dict[str, Any]] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        video_id = entry.get("id")
        title = (entry.get("title") or "").strip()
        if not video_id:
            continue
        if title.lower() in _DEAD_TITLES:
            continue
        if entry.get("availability") in {"private", "premium_only"}:
            continue
        tracks.append(
            {
                "id": video_id,
                "title": title or "Título desconocido",
                "artist": _artist(entry),
                "duration": _duration(entry),
                "thumbnail": _thumbnail(entry),
            }
        )

    return {
        "id": info.get("id"),
        "title": (info.get("title") or "").strip() or "Playlist",
        "track_count": len(tracks),
        "tracks": tracks,
    }


def _resolve_audio_sync(video_id: str) -> dict[str, Any]:
    options = _base_options()
    options.update(
        {
            "format": "bestaudio[ext=m4a]/bestaudio",
            "skip_download": True,
            "noplaylist": True,
        }
    )
    watch_url = f"https://www.youtube.com/watch?v={video_id}"
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(watch_url, download=False)

    if info and info.get("_type") == "playlist":
        entries = info.get("entries") or []
        info = entries[0] if entries else None

    if not info or not info.get("url"):
        raise DownloadError(f"No se pudo resolver el audio de {video_id}")

    ext = (info.get("ext") or "").lower()
    content_type = (
        _CONTENT_TYPES.get(ext)
        or info.get("mime_type")
        or "audio/mp4"
    )
    content_length = info.get("filesize") or info.get("filesize_approx")

    return {
        "url": info["url"],
        "content_type": content_type,
        "content_length": int(content_length) if content_length else None,
    }


async def resolve_audio(video_id: str, force_refresh: bool = False) -> dict[str, Any]:
    clean_id = (video_id or "").strip()
    if not _VIDEO_ID_RE.match(clean_id):
        raise ValueError("El video_id no es válido")

    if not force_refresh:
        cached = _stream_cache.get(clean_id)
        if cached is not None:
            return cached

    data = await asyncio.to_thread(_resolve_audio_sync, clean_id)
    _stream_cache[clean_id] = data
    return data


def invalidate_audio(video_id: str) -> None:
    _stream_cache.pop((video_id or "").strip(), None)
