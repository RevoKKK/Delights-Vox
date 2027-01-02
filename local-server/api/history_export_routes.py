import json
import os
import re
import shutil
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .audio_dsp import build_speaker_stems
from .paths import PROJECTS_DIR
from .project_store import (
    JOB_ID_RE,
    _CANCEL_EVENTS,
    _PROJECT_DIR_CACHE,
    _atomic_write_bytes,
    _atomic_write_text,
    _find_project_dir,
    _get_job,
    _list_jobs,
    _local_date_prefix,
    _local_iso_string,
    _read_chunk_manifest,
    _read_manifest_reference_b64,
    _read_project_original_script,
    _read_review,
    _resolve_chunk_wav_path,
    _resolve_unique_folder_name,
    _review_file,
    _safe_inside,
    _sanitize_project_segment,
    _save_job_record,
    _studio_dir,
    _write_chunk_manifest,
)
from .srt_utils import build_srt_from_manifest

router = APIRouter()


@router.get("/api/history")
def api_history_list():
    return {"jobs": _list_jobs(20)}


@router.get("/api/history/{job_id}")
def api_history_detail(job_id: str):
    job = _get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="History item not found")
    pdir = _find_project_dir(job_id)
    original_script = _read_project_original_script(pdir) if pdir else ""
    manifest = _read_chunk_manifest(job_id)

    reference_audio = None
    if not job.get("voiceProfileId") and manifest and manifest.get("referenceFile"):
        b64, mime, fname = _read_manifest_reference_b64(job_id, manifest)
        if b64:
            reference_audio = {
                "dataUrl": f"data:{mime or 'audio/wav'};base64,{b64}",
                "filename": fname or manifest["referenceFile"],
                "mimeType": mime or "audio/wav",
                "size": (len(b64) * 3) // 4,
            }

    audio_file = job.get("audioFile")
    audio_url = (
        f"/api/audio/{urllib.parse.quote(audio_file, safe='')}?jobId={urllib.parse.quote(job['id'], safe='')}"
        if audio_file
        else None
    )

    return {
        "jobId": job["id"],
        "title": job["title"],
        "projectFolder": job.get("projectFolder"),
        "originalScript": original_script,
        "status": job["status"],
        "completedChunks": job.get("completedChunks", 0),
        "totalChunks": job.get("totalChunks", 0),
        "progressMessage": job.get("progressMessage") or "",
        "audioFile": audio_file,
        "audioUrl": audio_url,
        "speed": job.get("speed") or (manifest or {}).get("speed") or 1.0,
        "emotion": job.get("emotion") or (manifest or {}).get("emotion") or "neutral",
        "styleIntensity": job.get("styleIntensity") or (manifest or {}).get("styleIntensity") or "subtle",
        "cloneMode": job.get("cloneMode") or (manifest or {}).get("cloneMode") or "high_fidelity",
        "cloneStrength": job.get("cloneStrength") or (manifest or {}).get("cloneStrength") or 2.0,
        "inferenceTimesteps": job.get("inferenceTimesteps") or (manifest or {}).get("inferenceTimesteps") or 20,
        "denoiseReference": (
            job["denoiseReference"]
            if job.get("denoiseReference") is not None
            else bool((manifest or {}).get("denoiseReference", False))
        ),
        "normalizeText": (
            job["normalizeText"]
            if job.get("normalizeText") is not None
            else bool((manifest or {}).get("normalizeText", True))
        ),
        "voiceProfileId": job.get("voiceProfileId") or "",
        "voiceDescription": job.get("voiceDescription") or (manifest or {}).get("voiceDescription") or "",
        "referenceAudio": reference_audio,
        "loudnessTarget": job.get("loudnessTarget") or (manifest or {}).get("loudnessTarget") or "youtube",
        "speakerMode": job.get("speakerMode") or (manifest or {}).get("speakerMode") or "single",
        "speakers": job.get("speakers") or (manifest or {}).get("speakers") or [],
        "unlabeledMode": job.get("unlabeledMode") or (manifest or {}).get("unlabeledMode") or "continue",
        "stereoPan": bool(job.get("stereoPan") if job.get("stereoPan") is not None else (manifest or {}).get("stereoPan", False)),
        "speakerSwitchPauseMs": job.get("speakerSwitchPauseMs") or (manifest or {}).get("speakerSwitchPauseMs") or 260,
        "error": job.get("error"),
        "provider": job.get("provider", "voxcpm2"),
        "createdAt": job.get("createdAt", ""),
    }


class RenameJobPayload(BaseModel):
    title: str


@router.patch("/api/history/{job_id}")
def api_history_rename(job_id: str, payload: RenameJobPayload):
    clean_title = (payload.title or "").strip()
    if not clean_title or len(clean_title) > 100:
        raise HTTPException(status_code=400, detail="Title must be between 1 and 100 characters")
    existing = _get_job(job_id)
    pdir = _find_project_dir(job_id)
    if not existing or not pdir:
        raise HTTPException(status_code=404, detail="History item not found")

    old_folder = pdir.name
    m_date = re.match(r"^(\d{4}-\d{2}-\d{2})_", old_folder)
    date_prefix = m_date.group(1) if m_date else _local_date_prefix(existing.get("createdAt"))

    current_audio = existing.get("audioFile")
    next_audio = current_audio
    if current_audio:
        ext = Path(current_audio).suffix or ".wav"
        desired_audio = f"{_sanitize_project_segment(clean_title, 'Untitled')}{ext}"
        if desired_audio != current_audio:
            old_audio_path = _safe_inside(pdir, current_audio)
            new_audio_path = _safe_inside(pdir, desired_audio)
            if old_audio_path.exists():
                try:
                    os.replace(old_audio_path, new_audio_path)
                    next_audio = desired_audio
                except OSError:
                    next_audio = current_audio

    if next_audio and next_audio != current_audio:
        manifest = _read_chunk_manifest(job_id)
        if manifest:
            manifest["audioFile"] = next_audio
            _write_chunk_manifest(job_id, manifest)

    script_path = pdir / "script.md"
    if script_path.exists():
        try:
            raw_s = script_path.read_text(encoding="utf-8")
            updated_s = re.sub(r"^title:.*$", f"title: {json.dumps(clean_title, ensure_ascii=False)}", raw_s, count=1, flags=re.MULTILINE)
            if updated_s != raw_s:
                _atomic_write_text(script_path, updated_s)
        except OSError:
            pass

    desired_base = f"{date_prefix}_{_sanitize_project_segment(clean_title, 'Untitled')}"
    target_folder = old_folder if desired_base.lower() == old_folder.lower() else _resolve_unique_folder_name(desired_base, old_folder)
    final_folder = old_folder
    if target_folder != old_folder:
        try:
            os.replace(pdir, _safe_inside(PROJECTS_DIR, target_folder))
            final_folder = target_folder
        except OSError:
            final_folder = old_folder

    _PROJECT_DIR_CACHE[job_id] = final_folder
    updated = _save_job_record(
        {
            **existing,
            "title": clean_title,
            "projectFolder": final_folder,
            "audioFile": next_audio,
        }
    )
    return {"ok": True, "job": updated}


@router.delete("/api/history/{job_id}")
def api_history_delete(job_id: str):
    if not JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job id")
    pdir = _find_project_dir(job_id)
    if not pdir:
        raise HTTPException(status_code=404, detail="History item not found")
    job = _get_job(job_id)
    audio_file = job.get("audioFile") if job else None
    folder_name = pdir.name
    shutil.rmtree(pdir, ignore_errors=True)
    _PROJECT_DIR_CACHE.pop(job_id, None)
    return {
        "ok": True,
        "deleted": {
            "jobId": job_id,
            "audioFile": audio_file,
            "audioDeleted": bool(audio_file),
            "projectFolder": folder_name,
        },
    }


@router.post("/api/history/{job_id}/cancel")
def api_history_cancel(job_id: str):
    if not JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job id")
    evt = _CANCEL_EVENTS.get(job_id)
    if not evt:
        return JSONResponse(
            status_code=404,
            content={"ok": False, "cancelled": False, "message": "No active generation job found for this id."},
        )
    evt.set()
    return {"ok": True, "cancelled": True, "message": "Stop signal sent. Halting current segment..."}



# --- Listening Review (GET / PUT / POST) ---


class ListeningReviewPayload(BaseModel):
    speakerSimilarity: int
    burmesePronunciation: int
    naturalness: int
    noise: int
    approval: str
    notes: Optional[str] = ""


@router.get("/api/history/{job_id}/review")
def api_get_review(job_id: str):
    if not _get_job(job_id):
        raise HTTPException(status_code=404, detail="History item not found")
    return {"review": _read_review(job_id)}


@router.put("/api/history/{job_id}/review")
@router.post("/api/history/{job_id}/review")
def api_put_review(job_id: str, payload: ListeningReviewPayload):
    scores = (payload.speakerSimilarity, payload.burmesePronunciation, payload.naturalness, payload.noise)
    if any(s < 1 or s > 5 for s in scores) or payload.approval not in ("approved", "review_needed"):
        raise HTTPException(status_code=400, detail="Listening QA scores must be between 1 and 5")
    pdir = _find_project_dir(job_id)
    if not pdir:
        raise HTTPException(status_code=404, detail="History item not found")

    overall = round((sum(scores) / 4.0) * 20.0)
    review = {
        "jobId": job_id,
        "speakerSimilarity": payload.speakerSimilarity,
        "burmesePronunciation": payload.burmesePronunciation,
        "naturalness": payload.naturalness,
        "noise": payload.noise,
        "overallScore": overall,
        "approval": payload.approval,
        "notes": (payload.notes or "").strip()[:1000],
        "updatedAt": _local_iso_string(),
    }
    _atomic_write_text(_review_file(pdir), json.dumps(review, ensure_ascii=False, indent=2) + "\n")
    return {"review": review}


# --- SRT Export (with YouTube & TikTok presets matching v1.0.2) ---


def _fmt_srt_time(sec: float) -> str:
    ms_total = max(0, int(round(sec * 1000.0)))
    h, rem = divmod(ms_total, 3600000)
    m, rem = divmod(rem, 60000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


@router.get("/api/history/{job_id}/srt")
def api_export_srt(
    job_id: str,
    preset: str = "youtube",
    includeSpeaker: bool = Query(default=False),
    speaker: Optional[str] = Query(default=None),
):
    manifest = _read_chunk_manifest(job_id)
    if not manifest or not manifest.get("chunks"):
        raise HTTPException(status_code=404, detail="Chunk timings not available for SRT export.")
    chosen_preset = "tiktok" if (preset or "").strip().lower() == "tiktok" else "youtube"
    pdir = _find_project_dir(job_id)
    original_script = ""
    if pdir:
        sp = pdir / "script.md"
        if sp.exists():
            try:
                raw_md = sp.read_text(encoding="utf-8")
                if "## Normalized Pronunciation Script" in raw_md:
                    original_script = _read_project_original_script(pdir)
            except OSError:
                original_script = ""
    srt_text = build_srt_from_manifest(
        manifest,
        preset=chosen_preset,
        include_speaker=bool(includeSpeaker),
        speaker_filter=speaker,
        original_script=original_script or None,
    )
    job = _get_job(job_id)
    base_name = _sanitize_project_segment((job or {}).get("title") or job_id)
    spk_suffix = f"_{_sanitize_project_segment(speaker)}" if speaker else ("_speakers" if includeSpeaker else "")
    headers = {"Content-Disposition": f'attachment; filename="{base_name}_{chosen_preset}{spk_suffix}.srt"'}
    return Response(content=srt_text.encode("utf-8"), media_type="application/x-subrip; charset=utf-8", headers=headers)


@router.post("/api/history/{job_id}/stems")
def api_export_speaker_stems(job_id: str):
    manifest = _read_chunk_manifest(job_id)
    chunks = (manifest or {}).get("chunks") or []
    if not manifest or not chunks:
        raise HTTPException(status_code=404, detail="Chunk manifest not available for stem export.")
    pdir = _find_project_dir(job_id)
    if not pdir:
        raise HTTPException(status_code=404, detail="Project folder not found.")

    items: List[Dict[str, Any]] = []
    for ch in chunks:
        wav_path = _resolve_chunk_wav_path(job_id, ch["file"])
        if not wav_path.exists():
            raise HTTPException(status_code=404, detail=f"Missing chunk audio: {ch['file']}")
        items.append(
            {
                "wav_bytes": wav_path.read_bytes(),
                "text": ch.get("text", ""),
                "speed": ch.get("speed", 1.0),
                "pauseAfterMs": ch.get("pauseAfterMs"),
                "speakerId": ch.get("speakerId"),
                "speakerName": ch.get("speakerName"),
                "isSpeakerSwitchAfter": bool(ch.get("isSpeakerSwitchAfter")),
            }
        )

    stems = build_speaker_stems(
        items,
        loudness_target=manifest.get("loudnessTarget") or "youtube",
        speaker_switch_pause_ms=manifest.get("speakerSwitchPauseMs"),
    )
    stems_dir = pdir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)
    exported: List[Dict[str, Any]] = []
    used_names = set()
    for sid, meta in stems.items():
        base_label = _sanitize_project_segment(meta["speakerName"] or sid, sid)
        fname = f"{base_label}.wav"
        suffix = 2
        while fname.lower() in used_names:
            fname = f"{base_label}_{suffix}.wav"
            suffix += 1
        used_names.add(fname.lower())
        target = _safe_inside(stems_dir, fname)
        _atomic_write_bytes(target, meta["wav_bytes"])
        exported.append(
            {
                "speakerId": sid,
                "speakerName": meta["speakerName"],
                "chunkCount": meta["chunkCount"],
                "filename": fname,
                "sizeBytes": len(meta["wav_bytes"]),
                "url": f"/api/history/{urllib.parse.quote(job_id, safe='')}/stems/{urllib.parse.quote(fname, safe='')}",
            }
        )
    return {
        "ok": True,
        "jobId": job_id,
        "stemsFolder": str(stems_dir),
        "stems": exported,
    }


@router.get("/api/history/{job_id}/stems/{filename}")
def api_download_speaker_stem(job_id: str, filename: str):
    pdir = _find_project_dir(job_id)
    if not pdir:
        raise HTTPException(status_code=404, detail="Project folder not found.")
    stems_dir = pdir / "stems"
    target = _safe_inside(stems_dir, Path(filename).name)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Stem audio file not found.")
    headers = {"Content-Disposition": f'attachment; filename="{target.name}"'}
    return Response(content=target.read_bytes(), media_type="audio/wav", headers=headers)

def _parse_range_header(range_header: Optional[str], file_size: int) -> Optional[Tuple[int, int]]:
    if not range_header or file_size <= 0:
        return None
    m = re.match(r"^bytes=(\d*)-(\d*)$", range_header.strip(), flags=re.IGNORECASE)
    if not m:
        return None
    start_s, end_s = m.group(1), m.group(2)
    if not start_s and not end_s:
        return None
    if not start_s:
        suffix = int(end_s)
        if suffix <= 0:
            return None
        start = max(0, file_size - suffix)
        end = file_size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else file_size - 1
    if start < 0 or start >= file_size:
        return None
    end = min(end, file_size - 1)
    if end < start:
        return None
    return start, end


@router.get("/api/audio/{filename:path}")
def api_serve_audio(filename: str, request: Request, jobId: Optional[str] = Query(default=None)):
    decoded = urllib.parse.unquote(filename)
    ext = Path(decoded).suffix.lower()
    if ext not in (".wav", ".mp3"):
        raise HTTPException(status_code=400, detail="Unsupported audio format")

    target: Optional[Path] = None
    if jobId:
        pdir = _find_project_dir(jobId.strip())
        if pdir:
            for cand in (_safe_inside(pdir, decoded), _safe_inside(_studio_dir(pdir), decoded)):
                if cand.is_file():
                    target = cand
                    break

    if target is None and PROJECTS_DIR.exists():
        for entry in PROJECTS_DIR.iterdir():
            if not entry.is_dir():
                continue
            for cand in (entry / decoded, _studio_dir(entry) / decoded):
                try:
                    resolved = cand.resolve()
                    if entry.resolve() in resolved.parents and resolved.is_file():
                        target = resolved
                        break
                except OSError:
                    pass
            if target is not None:
                break

    if target is None or not target.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found")

    size = target.stat().st_size
    media_type = "audio/mpeg" if ext == ".mp3" else "audio/wav"
    byte_range = _parse_range_header(request.headers.get("range"), size)
    disp = f'inline; filename="audio{ext}"; filename*=UTF-8\'\'{urllib.parse.quote(Path(decoded).name)}'

    if byte_range is not None:
        start, end = byte_range
        length = end - start + 1
        with open(target, "rb") as fh:
            fh.seek(start)
            chunk = fh.read(length)
        return Response(
            content=chunk,
            status_code=206,
            media_type=media_type,
            headers={
                "Accept-Ranges": "bytes",
                "Content-Range": f"bytes {start}-{end}/{size}",
                "Content-Length": str(length),
                "Content-Disposition": disp,
                "Cache-Control": "no-store",
            },
        )

    data = target.read_bytes()
    return Response(
        content=data,
        status_code=200,
        media_type=media_type,
        headers={
            "Accept-Ranges": "bytes",
            "Content-Length": str(size),
            "Content-Disposition": disp,
            "Cache-Control": "no-store",
        },
    )
