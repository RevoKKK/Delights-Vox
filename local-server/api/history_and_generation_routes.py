"""Public router aggregator for generation, chunk editor, and history/export routes.

The implementation is split by domain into:
  - generation_consistency.py : consistency scoring, seed & checkpoint helpers
  - project_store.py          : project/job markdown store, chunk manifest & synth registry
  - generation_routes.py      : POST /api/generate & background generation worker
  - chunk_editor_routes.py    : /api/history/{job_id}/chunks* endpoints
  - history_export_routes.py  : history CRUD, listening review, SRT, stems & audio streaming
"""

from fastapi import APIRouter

from .chunk_editor_routes import router as chunk_editor_router
from .generation_routes import router as generation_router
from .history_export_routes import router as history_export_router
from .project_store import recover_stuck_generating_jobs, register_synth_callback

router = APIRouter()
router.include_router(generation_router)
router.include_router(history_export_router)
router.include_router(chunk_editor_router)

__all__ = [
    "router",
    "register_synth_callback",
    "recover_stuck_generating_jobs",
]
