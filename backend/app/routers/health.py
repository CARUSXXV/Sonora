from fastapi import APIRouter

try:
    from yt_dlp.version import __version__ as yt_dlp_version
except Exception:
    yt_dlp_version = "unknown"

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "yt_dlp_version": yt_dlp_version}
