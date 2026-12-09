from fastapi import APIRouter, HTTPException, Query, Request
from yt_dlp.utils import DownloadError

from ..services import stream_proxy, ytdlp_service

router = APIRouter(prefix="/api", tags=["music"])


@router.get("/playlist")
async def get_playlist(
    url: str = Query(..., description="URL de playlist de YouTube o YouTube Music"),
) -> dict:
    try:
        return await ytdlp_service.extract_playlist(url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except DownloadError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"No se pudo extraer la playlist: {exc}",
        ) from exc


@router.get("/stream/{video_id}")
async def stream_audio(video_id: str, request: Request):
    try:
        return await stream_proxy.proxy_audio(
            video_id,
            request.headers.get("range"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except DownloadError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"No se pudo resolver el audio: {exc}",
        ) from exc
