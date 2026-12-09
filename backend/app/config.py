import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent.parent


def _get_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _get_origins() -> list[str]:
    raw = os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:5500,http://127.0.0.1:5500",
    )
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


ALLOWED_ORIGINS = _get_origins()
ALLOWED_ORIGIN_REGEX = os.getenv("ALLOWED_ORIGIN_REGEX", r"https://.*\.vercel\.app")

YT_COOKIES_B64 = os.getenv("YT_COOKIES_B64", "").strip()
COOKIES_FILE = Path(os.getenv("COOKIES_FILE", "/tmp/cookies.txt"))

CACHE_MAXSIZE = _get_int("CACHE_MAXSIZE", 500)
CACHE_TTL = _get_int("CACHE_TTL", 10800)

EXPOSE_HEADERS = [
    "Content-Range",
    "Accept-Ranges",
    "Content-Length",
    "Content-Type",
]
