from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .burmese_and_ai_routes import router as burmese_ai_router
from .core_routes import router as core_router
from .history_and_generation_routes import router as history_gen_router
from .paths import STATIC_OUT_DIR
from .settings_routes import router as settings_router
from .voice_profile_routes import router as voice_profile_router


def mount_delights_vox_api(app: FastAPI) -> None:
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

    if STATIC_OUT_DIR.exists():
        app.mount("/", StaticFiles(directory=str(STATIC_OUT_DIR), html=True), name="static_ui")
