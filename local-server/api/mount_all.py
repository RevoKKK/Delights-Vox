import logging
from urllib.parse import urlparse

logger = logging.getLogger("delights_vox.api")

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .burmese_and_ai_routes import router as burmese_ai_router
from .core_routes import router as core_router
from .history_and_generation_routes import recover_stuck_generating_jobs, router as history_gen_router
from .paths import STATIC_OUT_DIR
from .settings_routes import router as settings_router
from .voice_profile_routes import router as voice_profile_router

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}
_MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _is_local_host(raw_host: str) -> bool:
    host = (raw_host or "").strip().lower()
    if not host:
        return False
    if host.startswith("["):
        end = host.find("]")
        hostname = host[1:end] if end != -1 else host
    else:
        hostname = host.split(":", 1)[0]
    return hostname in _LOCAL_HOSTS


def _is_local_url(raw_url: str) -> bool:
    try:
        parsed = urlparse((raw_url or "").strip())
        return parsed.scheme in ("http", "https") and (parsed.hostname or "").lower() in _LOCAL_HOSTS
    except Exception:
        return False


def mount_delights_vox_api(app: FastAPI) -> None:
    @app.middleware("http")
    async def _localhost_security_guard(request: Request, call_next):
        host_hdr = request.headers.get("host", "")
        if host_hdr and not _is_local_host(host_hdr):
            return JSONResponse({"ok": False, "error": "Forbidden host"}, status_code=403)

        if request.method.upper() in _MUTATING_METHODS:
            sec_fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
            if sec_fetch_site == "cross-site":
                return JSONResponse({"ok": False, "error": "Cross-site requests are blocked"}, status_code=403)

            origin = request.headers.get("origin")
            referer = request.headers.get("referer")
            if origin is not None:
                if origin.strip().lower() == "null" or not _is_local_url(origin):
                    return JSONResponse({"ok": False, "error": "Forbidden origin"}, status_code=403)
            elif referer:
                if not _is_local_url(referer):
                    return JSONResponse({"ok": False, "error": "Forbidden referer"}, status_code=403)

        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        path = request.url.path or "/"
        is_hashed_asset = path.startswith("/_next/static/chunks/") or path.startswith("/_next/static/media/")
        if not is_hashed_asset and not path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
            response.headers["Pragma"] = "no-cache"
        return response

    @app.exception_handler(HTTPException)
    async def _http_exception_handler(_request: Request, exc: HTTPException):
        msg = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
        return JSONResponse(
            status_code=exc.status_code,
            content={"ok": False, "error": msg, "message": msg, "detail": exc.detail},
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_exception_handler(_request: Request, exc: RequestValidationError):
        parts = []
        for err in exc.errors():
            loc = ".".join(str(x) for x in err.get("loc", []) if x != "body")
            m = err.get("msg", "Invalid value")
            parts.append(f"{loc}: {m}" if loc else m)
        msg = ". ".join(parts) or "Invalid request payload"
        return JSONResponse(
            status_code=400,
            content={"ok": False, "error": msg, "message": msg, "detail": msg},
        )

    app.include_router(core_router)
    app.include_router(settings_router)
    app.include_router(voice_profile_router)
    app.include_router(burmese_ai_router)
    app.include_router(history_gen_router)
    try:
        recover_stuck_generating_jobs()
    except Exception as exc:
        logger.warning("Failed to recover stuck generating jobs on startup: %s", exc)

    if STATIC_OUT_DIR.exists():
        app.mount("/", StaticFiles(directory=str(STATIC_OUT_DIR), html=True), name="static_ui")
