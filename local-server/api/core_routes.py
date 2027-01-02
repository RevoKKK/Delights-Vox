import json
import logging
import os

logger = logging.getLogger("delights_vox.core")
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .paths import (
    CHECKPOINTS_DIR,
    DATA_DIR,
    DRAFTS_DIR,
    LEXICON_DIR,
    LOGS_DIR,
    PROFILES_DIR,
    PROJECTS_DIR,
    SCRIPTS_DIR,
    SHARED_DIR,
    atomic_write_text,
    ensure_data_dirs,
)

router = APIRouter()

VOICE_OVER_DRAFT_FILE = DRAFTS_DIR / "voice-over-draft.json"
ALLOWED_FOLDERS: Dict[str, Path] = {
    "data": DATA_DIR,
    "projects": PROJECTS_DIR,
    "shared": SHARED_DIR,
    "scripts": SCRIPTS_DIR,
    "profiles": PROFILES_DIR,
    "lexicon": LEXICON_DIR,
    "drafts": DRAFTS_DIR,
    "logs": LOGS_DIR,
    "checkpoints": CHECKPOINTS_DIR,
}

# Shared active jobs set (updated by generation_routes in Phase 4)
ACTIVE_GENERATION_JOBS: set[str] = set()
_ENGINE_STATE_FN = None
_ENGINE_LOAD_FN = None
_ENGINE_UNLOAD_FN = None


def register_engine_state_callback(fn) -> None:
    global _ENGINE_STATE_FN
    _ENGINE_STATE_FN = fn


def register_engine_control_callbacks(load_fn, unload_fn) -> None:
    global _ENGINE_LOAD_FN, _ENGINE_UNLOAD_FN
    _ENGINE_LOAD_FN = load_fn
    _ENGINE_UNLOAD_FN = unload_fn


def _current_engine_state() -> Dict[str, Any]:
    if _ENGINE_STATE_FN is not None:
        try:
            return _ENGINE_STATE_FN()
        except Exception as exc:
            logger.warning("Failed to read engine state callback: %s", exc)
    return {"stage": "ready", "ready": True, "message": "Local GPU FastAPI engine is ready.", "error": ""}


def _format_bytes(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    if num_bytes < 1024 * 1024:
        return f"{num_bytes / 1024:.1f} KB"
    if num_bytes < 1024 * 1024 * 1024:
        return f"{num_bytes / 1024 / 1024:.1f} MB"
    return f"{num_bytes / 1024 / 1024 / 1024:.2f} GB"


def _compute_dir_stats(dir_path: Path) -> Dict[str, Any]:
    total_bytes = 0
    file_count = 0
    latest_ms = 0.0
    if not dir_path.exists():
        return {"bytes": 0, "files": 0, "latestMs": 0}
    for root, _, files in os.walk(dir_path):
        for name in files:
            if name.startswith("."):
                continue
            fp = Path(root) / name
            try:
                st = fp.stat()
                total_bytes += st.st_size
                file_count += 1
                mtime_ms = st.st_mtime * 1000.0
                if mtime_ms > latest_ms:
                    latest_ms = mtime_ms
            except OSError:
                pass
    return {"bytes": total_bytes, "files": file_count, "latestMs": latest_ms}


def _parse_frontmatter(raw: str) -> tuple[Dict[str, str], str]:
    match = re.match(r"^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$", raw)
    if not match:
        return {}, raw
    meta_block, body = match.group(1), match.group(2)
    meta: Dict[str, str] = {}
    for line in meta_block.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        val = v.strip()
        if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
            val = val[1:-1]
        meta[k.strip()] = val
    return meta, body


def _find_project_dir_by_job_id(job_id: str) -> Optional[Path]:
    if not PROJECTS_DIR.exists():
        return None
    for entry in PROJECTS_DIR.iterdir():
        if not entry.is_dir():
            continue
        job_md = entry / "_studio" / "job.md"
        if not job_md.exists():
            job_md = entry / "_studio" / "job.md"
            if not job_md.exists():
                job_md = entry / "job.md"
        if job_md.exists():
            try:
                meta, _ = _parse_frontmatter(job_md.read_text(encoding="utf-8"))
                if meta.get("id") == job_id:
                    return entry
            except OSError:
                pass
    return None


@router.get("/api/health")
def api_health():
    active = sorted(ACTIVE_GENERATION_JOBS)
    return {
        "ok": True,
        "service": "delights-vox",
        "storage": "markdown-local",
        "runtime": "python-fastapi",
        "generating": len(active) > 0,
        "activeJobs": active,
    }


@router.get("/api/providers/capabilities")
def api_provider_capabilities():
    return {
        "providers": [
            {
                "provider": "voxcpm2",
                "name": "VoxCPM2 Multilingual",
                "inference": "local",
                "cloneQuality": "production",
                "privacy": "local",
                "statusLabel": "local engine",
                "supportedLanguages": [
                    "my", "zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it", "mixed_supported"
                ],
                "supportedLanguageLabels": [
                    "Burmese / Myanmar", "Chinese", "English", "Japanese", "Korean",
                    "German", "French", "Russian", "Portuguese", "Spanish", "Italian",
                    "and other VoxCPM2-supported languages"
                ],
                "requiresReferenceAudio": True,
                "canCloneVoice": True,
                "limitations": [
                    "Direct VoxCPM2 engine access for supported multilingual scripts.",
                    "Runs the OpenBMB VoxCPM2 model through Delights Vox's managed local server.",
                    "Highest-fidelity cloning needs clean reference audio and stable Burmese text."
                ],
                "recommendation": "This is the strongest current candidate for Burmese cloning. Send Burmese text and clean reference audio."
            }
        ]
    }


@router.get("/api/providers/voxcpm2/health")
def api_voxcpm2_health():
    port = os.environ.get("VOXCPM_PORT", "7860")
    base_url = f"http://127.0.0.1:{port}"
    st = _current_engine_state()
    is_ready = bool(st.get("ready"))
    payload = {
        "provider": "voxcpm2",
        "backend": "local",
        "ok": is_ready,
        "status": "connected" if is_ready else "unavailable",
        "stage": st.get("stage", "loading"),
        "baseUrl": base_url,
        "endpoint": f"{base_url}/api/generate",
        "latencyMs": 1,
        "timeoutMs": 15000,
        "message": st.get("message") or ("Local GPU FastAPI engine is ready." if is_ready else "Loading local GPU model..."),
        "error": None if is_ready else (st.get("error") or st.get("message") or "Local GPU engine is still loading."),
        "checkedAt": datetime.now(timezone.utc).isoformat(),
    }
    return JSONResponse(content=payload, status_code=200 if is_ready else 503)


@router.get("/api/voxcpm-local")
def api_voxcpm_local_get():
    port = int(os.environ.get("VOXCPM_PORT", "7860"))
    st = _current_engine_state()
    stage = str(st.get("stage", "loading"))
    is_ready = bool(st.get("ready"))
    is_running = stage not in {"unloaded", "stopped", "error"}
    return {
        "ok": True,
        "configured": True,
        "running": is_running,
        "reachable": is_ready,
        "stage": stage,
        "port": port,
        "baseUrl": f"http://127.0.0.1:{port}",
        "pid": os.getpid(),
        "message": st.get("message") or ("Local GPU FastAPI engine is ready." if is_ready else "Loading local GPU model..."),
    }


@router.post("/api/voxcpm-local")
def api_voxcpm_local_start():
    if _ENGINE_LOAD_FN is not None:
        _ENGINE_LOAD_FN()
    return api_voxcpm_local_get()


@router.delete("/api/voxcpm-local")
def api_voxcpm_local_stop():
    unloaded = False
    if _ENGINE_UNLOAD_FN is not None:
        unloaded = bool(_ENGINE_UNLOAD_FN())
    return {
        "ok": True,
        "stopped": True,
        "unloaded": unloaded,
        "running": False,
        "reachable": False,
    }


class DraftPayload(BaseModel):
    title: Optional[str] = ""
    script: str


@router.get("/api/drafts/voice-over")
def get_voice_over_draft():
    if not VOICE_OVER_DRAFT_FILE.exists():
        return {"draft": None}
    try:
        return {"draft": json.loads(VOICE_OVER_DRAFT_FILE.read_text(encoding="utf-8"))}
    except Exception:
        return {"draft": None}


@router.post("/api/drafts/voice-over")
def save_voice_over_draft(payload: DraftPayload):
    ensure_data_dirs()
    script = payload.script.strip()
    if len(script) < 10:
        raise HTTPException(status_code=400, detail="Script must be at least 10 characters")
    draft = {
        "title": (payload.title or "").strip() or "Narration Rewrite",
        "script": script,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    atomic_write_text(VOICE_OVER_DRAFT_FILE, json.dumps(draft, ensure_ascii=False, indent=2) + "\n")
    return {"ok": True, "draft": draft}


@router.delete("/api/drafts/voice-over")
def delete_voice_over_draft():
    deleted = False
    if VOICE_OVER_DRAFT_FILE.exists():
        VOICE_OVER_DRAFT_FILE.unlink(missing_ok=True)
        deleted = True
    return {"ok": True, "deleted": deleted}


@router.get("/api/scripts")
def list_scripts():
    ensure_data_dirs()
    scripts: List[Dict[str, Any]] = []
    for fp in sorted(SCRIPTS_DIR.glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)[:20]:
        try:
            meta, body = _parse_frontmatter(fp.read_text(encoding="utf-8"))
            scripts.append(
                {
                    "id": meta.get("id", fp.stem),
                    "title": meta.get("title", "Untitled Script"),
                    "createdAt": meta.get("createdAt", ""),
                    "characterCount": int(meta.get("characterCount", len(body))),
                    "wordCount": int(meta.get("wordCount", len(body.split()))),
                    "content": body,
                }
            )
        except Exception as exc:
            logger.warning("Failed to read saved script %s: %s", fp.name, exc)
    return {"scripts": scripts}


@router.get("/api/storage/local")
def get_local_storage():
    ensure_data_dirs()
    projects: List[Dict[str, Any]] = []
    if PROJECTS_DIR.exists():
        for entry in sorted(PROJECTS_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            if not entry.is_dir():
                continue
            job_md = entry / "job.md"
            meta: Dict[str, str] = {}
            if job_md.exists():
                try:
                    meta, _ = _parse_frontmatter(job_md.read_text(encoding="utf-8"))
                except Exception as exc:
                    logger.warning("Failed to parse project metadata %s: %s", job_md, exc)
            stats = _compute_dir_stats(entry)
            projects.append(
                {
                    "jobId": meta.get("id", entry.name),
                    "title": meta.get("title", entry.name),
                    "folder": entry.name,
                    "status": meta.get("status", "completed"),
                    "audioFile": meta.get("audioFile"),
                    "createdAt": meta.get("createdAt", ""),
                    "totalBytes": stats["bytes"],
                    "totalSizeLabel": _format_bytes(stats["bytes"]),
                    "fileCount": stats["files"],
                }
            )

    shared_defs = [
        ("profiles", "Voice Profiles", "Saved reference voices & metadata", PROFILES_DIR),
        ("lexicon", "Burmese Lexicon", "Shared pronunciation dictionary", LEXICON_DIR),
        ("scripts", "Script Library", "Saved drafts from the Script tab", SCRIPTS_DIR),
        ("checkpoints", "Resume Cache", "Temporary segments for resuming stopped runs", CHECKPOINTS_DIR),
        ("drafts", "Draft State", "Active rewrite-to-voiceover handoff", DRAFTS_DIR),
        ("logs", "System Logs", "App-level server & diagnostics log", LOGS_DIR),
    ]
    shared = []
    for sid, label, desc, folder in shared_defs:
        stats = _compute_dir_stats(folder)
        shared.append(
            {
                "id": sid,
                "label": label,
                "description": desc,
                "path": str(folder),
                "fileCount": stats["files"],
                "totalBytes": stats["bytes"],
                "totalSizeLabel": _format_bytes(stats["bytes"]),
            }
        )

    projects_bytes = sum(p["totalBytes"] for p in projects)
    shared_bytes = sum(s["totalBytes"] for s in shared)
    ckpt = next((s for s in shared if s["id"] == "checkpoints"), None)

    return {
        "root": str(DATA_DIR),
        "projectsRoot": str(PROJECTS_DIR),
        "sharedRoot": str(SHARED_DIR),
        "projectCount": len(projects),
        "projectsBytes": projects_bytes,
        "projectsSizeLabel": _format_bytes(projects_bytes),
        "sharedBytes": shared_bytes,
        "sharedSizeLabel": _format_bytes(shared_bytes),
        "totalBytes": projects_bytes + shared_bytes,
        "totalSizeLabel": _format_bytes(projects_bytes + shared_bytes),
        "checkpointsBytes": ckpt["totalBytes"] if ckpt else 0,
        "checkpointsSizeLabel": ckpt["totalSizeLabel"] if ckpt else "0 B",
        "projects": projects[:20],
        "shared": shared,
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }


@router.delete("/api/storage/local")
def clear_checkpoints():
    ensure_data_dirs()
    removed = 0
    for entry in CHECKPOINTS_DIR.iterdir():
        try:
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
            removed += 1
        except Exception as exc:
            logger.warning("Failed to remove checkpoint entry %s: %s", entry, exc)
    return {"ok": True, "removed": removed}


class OpenFolderPayload(BaseModel):
    folderId: Optional[str] = None
    jobId: Optional[str] = None
    projectFolder: Optional[str] = None


@router.post("/api/storage/open")
def open_local_folder(payload: OpenFolderPayload):
    ensure_data_dirs()
    target: Optional[Path] = None
    if payload.jobId:
        target = _find_project_dir_by_job_id(payload.jobId)
        if not target:
            raise HTTPException(status_code=404, detail="Project folder not found.")
    elif payload.projectFolder:
        candidate = (PROJECTS_DIR / payload.projectFolder).resolve()
        if PROJECTS_DIR.resolve() not in candidate.parents:
            raise HTTPException(status_code=400, detail="Invalid project folder.")
        if not candidate.is_dir():
            raise HTTPException(status_code=404, detail="Project folder not found.")
        target = candidate
    elif payload.folderId:
        target = ALLOWED_FOLDERS.get(payload.folderId)
        if target:
            target.mkdir(parents=True, exist_ok=True)

    if not target or not target.is_dir():
        raise HTTPException(status_code=400, detail="Unknown local folder.")
    cmd = "explorer.exe" if sys.platform == "win32" else ("open" if sys.platform == "darwin" else "xdg-open")
    subprocess.Popen([cmd, str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {"ok": True, "path": str(target)}
