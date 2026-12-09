import base64
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import (
    ALLOWED_ORIGIN_REGEX,
    ALLOWED_ORIGINS,
    COOKIES_FILE,
    EXPOSE_HEADERS,
    YT_COOKIES_B64,
)
from .routers import health, music

logger = logging.getLogger(__name__)


def _write_cookies() -> None:
    if not YT_COOKIES_B64:
        return
    try:
        decoded = base64.b64decode(YT_COOKIES_B64)
        COOKIES_FILE.parent.mkdir(parents=True, exist_ok=True)
        COOKIES_FILE.write_bytes(decoded)
    except Exception:
        logger.exception("No se pudieron decodificar las cookies de YouTube")


@asynccontextmanager
async def lifespan(_: FastAPI):
    _write_cookies()
    yield


app = FastAPI(
    title="YouTube Music PWA Backend",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=EXPOSE_HEADERS,
)

app.include_router(health.router)
app.include_router(music.router)
