import logging
import re
from typing import Any, AsyncIterator, Optional

import httpx
from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from . import ytdlp_service

logger = logging.getLogger(__name__)

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
_TIMEOUT = httpx.Timeout(30.0, connect=15.0, read=30.0, write=30.0, pool=30.0)
_CHUNK_SIZE = 1024 * 1024  # 1 MiB (evita throttling de googlevideo en GET sin Range)
_CONTENT_RANGE_TOTAL_RE = re.compile(r"/(\d+)$")
_PROPAGATED_HEADERS = (
    "content-range",
    "accept-ranges",
    "content-length",
    "content-encoding",
)


async def _open_upstream(
    url: str,
    range_header: Optional[str],
    client: Optional[httpx.AsyncClient] = None,
) -> tuple[httpx.AsyncClient, httpx.Response]:
    headers = {"User-Agent": _USER_AGENT, "Accept": "*/*"}
    if range_header:
        headers["Range"] = range_header

    owns_client = client is None
    if client is None:
        client = httpx.AsyncClient(
            timeout=_TIMEOUT,
            follow_redirects=True,
            headers={"User-Agent": _USER_AGENT},
        )
    try:
        request = client.build_request("GET", url, headers=headers)
        response = await client.send(request, stream=True)
    except Exception:
        if owns_client:
            await client.aclose()
        raise
    return client, response


async def _close(client: httpx.AsyncClient, response: httpx.Response) -> None:
    try:
        await response.aclose()
    finally:
        await client.aclose()


def _build_headers(
    response: httpx.Response,
    audio_info: dict[str, Any],
) -> dict[str, str]:
    headers: dict[str, str] = {}
    for name in _PROPAGATED_HEADERS:
        value = response.headers.get(name)
        if value:
            headers[name] = value
    headers.setdefault("accept-ranges", "bytes")
    if "content-length" not in headers and audio_info.get("content_length"):
        headers["content-length"] = str(audio_info["content_length"])
    return headers


def _parse_total_from_range(response: httpx.Response) -> Optional[int]:
    cr = response.headers.get("content-range", "")
    match = _CONTENT_RANGE_TOTAL_RE.search(cr)
    if match:
        return int(match.group(1))
    return None


async def _resolve_and_open(
    video_id: str,
    range_header: Optional[str],
) -> tuple[dict[str, Any], httpx.AsyncClient, httpx.Response]:
    audio_info = await ytdlp_service.resolve_audio(video_id)
    client, upstream = await _open_upstream(audio_info["url"], range_header)

    if upstream.status_code == 403:
        logger.info("URL caducada para %s, re-extrayendo", video_id)
        await _close(client, upstream)
        ytdlp_service.invalidate_audio(video_id)
        audio_info = await ytdlp_service.resolve_audio(
            video_id,
            force_refresh=True,
        )
        client, upstream = await _open_upstream(
            audio_info["url"],
            range_header,
        )

    return audio_info, client, upstream


async def _stream_chunked_full(
    url: str,
    client: httpx.AsyncClient,
    first_response: httpx.Response,
    total_size: Optional[int],
) -> AsyncIterator[bytes]:
    """Emite el primer chunk ya abierto y continúa pidiendo rangos de 1 MiB."""
    offset = 0
    try:
        async for data in first_response.aiter_raw():
            offset += len(data)
            yield data
    finally:
        await first_response.aclose()

    try:
        while total_size is None or offset < total_size:
            end = (
                min(offset + _CHUNK_SIZE - 1, total_size - 1)
                if total_size is not None
                else offset + _CHUNK_SIZE - 1
            )
            _, resp = await _open_upstream(url, f"bytes={offset}-{end}", client=client)
            if resp.status_code == 416:
                await resp.aclose()
                break
            if resp.status_code not in (200, 206):
                await resp.aclose()
                break
            if total_size is None:
                total_size = _parse_total_from_range(resp)
            chunk_bytes = 0
            try:
                async for data in resp.aiter_raw():
                    chunk_bytes += len(data)
                    offset += len(data)
                    yield data
            finally:
                await resp.aclose()
            if chunk_bytes == 0:
                break
    finally:
        await client.aclose()


async def proxy_audio(
    video_id: str,
    range_header: Optional[str] = None,
) -> StreamingResponse:
    # Si el cliente no envió Range (descarga completa), pedimos el primer MiB
    # con Range y continuamos por chunks para evitar el throttling de googlevideo.
    if not range_header:
        first_range = f"bytes=0-{_CHUNK_SIZE - 1}"
        audio_info, client, upstream = await _resolve_and_open(video_id, first_range)

        if upstream.status_code not in (200, 206):
            status = upstream.status_code
            await _close(client, upstream)
            raise HTTPException(
                status_code=502,
                detail=f"googlevideo respondió con estado {status}",
            )

        total_size = _parse_total_from_range(upstream) or audio_info.get("content_length")
        media_type = (
            upstream.headers.get("content-type")
            or audio_info.get("content_type")
            or "audio/mp4"
        )
        headers: dict[str, str] = {"accept-ranges": "bytes"}
        if total_size:
            headers["content-length"] = str(total_size)

        if upstream.status_code == 200:
            return StreamingResponse(
                upstream.aiter_raw(),
                status_code=200,
                headers=headers,
                media_type=media_type,
                background=BackgroundTask(_close, client, upstream),
            )

        return StreamingResponse(
            _stream_chunked_full(audio_info["url"], client, upstream, total_size),
            status_code=200,
            headers=headers,
            media_type=media_type,
        )

    audio_info, client, upstream = await _resolve_and_open(video_id, range_header)

    if upstream.status_code not in (200, 206):
        status = upstream.status_code
        await _close(client, upstream)
        raise HTTPException(
            status_code=502,
            detail=f"googlevideo respondió con estado {status}",
        )

    headers = _build_headers(upstream, audio_info)
    media_type = (
        upstream.headers.get("content-type")
        or audio_info.get("content_type")
        or "audio/mp4"
    )

    return StreamingResponse(
        upstream.aiter_raw(),
        status_code=upstream.status_code,
        headers=headers,
        media_type=media_type,
        background=BackgroundTask(_close, client, upstream),
    )
