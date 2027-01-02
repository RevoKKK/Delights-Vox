import base64
import json
import logging
import os
import re
import secrets
import shutil
import threading
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .audio_dsp import clamp_chunk_speed, stitch_and_master_chunks
from .emotion_tags_and_chunker import (
    normalize_style_intensity,
    normalize_voice_emotion,
)
from .paths import (
    CHECKPOINTS_DIR,
    PROJECTS_DIR,
    atomic_write_bytes,
    atomic_write_text,
    ensure_data_dirs,
)
from .voice_profile_routes import get_voice_profile_with_audio

logger = logging.getLogger("delights_vox.project_store")

JOB_ID_RE = re.compile(r"^job_[a-zA-Z0-9_-]+$")
SAFE_CHUNK_WAV_RE = re.compile(r"^chunk-\d{4}(?:-take-\d+)?\.wav$")
INLINE_CHUNK_PAUSE_RE = re.compile(r"\[pause(?:\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?\]", re.IGNORECASE)
MAX_TAKES_PER_CHUNK = 5
CHECKPOINT_MAX_AGE_SEC = 7 * 24 * 60 * 60

_CANCEL_EVENTS: Dict[str, threading.Event] = {}
_SYNTH_CALLBACK: Optional[Callable[..., Any]] = None
_PROJECT_DIR_CACHE: Dict[str, str] = {}


def register_synth_callback(fn: Callable[..., Any]) -> None:
    global _SYNTH_CALLBACK
    _SYNTH_CALLBACK = fn


# --- Time, Naming, Language & Markdown Helpers ---


def _local_iso_string() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _local_date_prefix(created_at: Optional[str] = None) -> str:
    if created_at and re.match(r"^\d{4}-\d{2}-\d{2}", created_at):
        return created_at[:10]
    return datetime.now().strftime("%Y-%m-%d")


def _id_stamp() -> str:
    return f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}"


def _sanitize_project_segment(text: str, fallback: str = "Untitled") -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', " ", (text or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if len(cleaned) > 80:
        cleaned = cleaned[:80].rstrip(" .")
    if not cleaned:
        return fallback
    if re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$", cleaned, re.IGNORECASE):
        return f"{cleaned}_vox"
    return cleaned


def _atomic_write_text(path: Path, content: str) -> None:
    atomic_write_text(path, content)



def _atomic_write_bytes(path: Path, data: bytes) -> None:
    atomic_write_bytes(path, data)



def _serialize_markdown(frontmatter: Dict[str, Any], body: str) -> str:
    lines = ["---"]
    for k, v in frontmatter.items():
        if v is None:
            continue
        if isinstance(v, bool):
            lines.append(f"{k}: {'true' if v else 'false'}")
        elif isinstance(v, (int, float)):
            lines.append(f"{k}: {v}")
        else:
            lines.append(f"{k}: {json.dumps(str(v), ensure_ascii=False)}")
    lines.append("---")
    lines.append("")
    lines.append((body or "").strip())
    return "\n".join(lines) + "\n"


def _parse_markdown(raw: str) -> Tuple[Dict[str, str], str]:
    m = re.match(r"^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$", raw or "")
    if not m:
        return {}, (raw or "")
    meta: Dict[str, str] = {}
    for line in m.group(1).splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        val = v.strip()
        if val.startswith('"') and val.endswith('"'):
            try:
                val = json.loads(val)
            except Exception:
                val = val[1:-1]
        elif val.startswith("'") and val.endswith("'"):
            val = val[1:-1]
        meta[k.strip()] = str(val)
    return meta, m.group(2)


def _to_float(val: Any, default: float) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _to_int(val: Any, default: int) -> int:
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return default


def _to_bool(val: Any, default: bool) -> bool:
    if isinstance(val, bool):
        return val
    if val is None or val == "":
        return default
    s = str(val).strip().lower()
    if s in ("true", "1", "yes"):
        return True
    if s in ("false", "0", "no"):
        return False
    return default


def _detect_script_language_code(script: str) -> str:
    """Exact port of v1.0.2 language-utils.ts detectScriptLanguage()."""
    text = (script or "").strip()
    if not text:
        return "unknown"
    signals = [
        ("my", len(re.findall(r"[\u1000-\u109F]", text))),
        ("ja", len(re.findall(r"[\u3040-\u30FF]", text))),
        ("ko", len(re.findall(r"[\uAC00-\uD7AF]", text))),
        ("zh", len(re.findall(r"[\u3400-\u9FFF]", text))),
        ("en", len(re.findall(r"[A-Za-z]", text))),
    ]
    signals.sort(key=lambda item: item[1], reverse=True)
    top_code, top_count = signals[0]
    if top_count == 0:
        return "unknown"
    sec_code, sec_count = signals[1]
    if top_code != "my" and sec_count > 0 and top_code in ("en", "zh", "ja", "ko") and sec_code in ("en", "zh", "ja", "ko"):
        return "mixed_supported"
    return top_code


def _count_spoken_units(text: str) -> int:
    trimmed = (text or "").strip()
    if not trimmed:
        return 0
    return sum(1 for ch in trimmed if not unicodedata.category(ch).startswith("M"))


# --- Project Directory & File Layout (_studio/...) ---


def _studio_dir(project_dir: Path) -> Path:
    return project_dir / "_studio"


def _job_file(project_dir: Path) -> Path:
    p = _studio_dir(project_dir) / "job.md"
    if p.exists():
        return p
    legacy = project_dir / "job.md"
    return legacy if legacy.exists() else p


def _chunks_dir(project_dir: Path) -> Path:
    return _studio_dir(project_dir) / "chunks"


def _review_file(project_dir: Path) -> Path:
    return _studio_dir(project_dir) / "review.json"


def _safe_inside(parent: Path, child_name: str) -> Path:
    resolved_parent = parent.resolve()
    target = (resolved_parent / child_name).resolve()
    if target != resolved_parent and resolved_parent not in target.parents:
        raise HTTPException(status_code=400, detail="Invalid file path.")
    return target


def _find_project_dir(job_id: str) -> Optional[Path]:
    if not JOB_ID_RE.match(job_id or ""):
        return None
    cached = _PROJECT_DIR_CACHE.get(job_id)
    if cached:
        cp = PROJECTS_DIR / cached
        # Match v1.0.2 project-store.ts: check _studio dir existence so freshly allocated folders never duplicate
        if cp.is_dir() and (_studio_dir(cp).is_dir() or (cp / "job.md").exists()):
            return cp
        _PROJECT_DIR_CACHE.pop(job_id, None)

    if not PROJECTS_DIR.exists():
        return None

    matched: Optional[Path] = None
    for entry in PROJECTS_DIR.iterdir():
        if not entry.is_dir():
            continue
        jf = _studio_dir(entry) / "job.md"
        if not jf.exists():
            jf = entry / "job.md"
        if not jf.exists():
            continue
        try:
            raw = jf.read_text(encoding="utf-8")
            m = re.search(r'^id:\s*"?([^"\r\n]+)"?\s*$', raw, re.MULTILINE)
            if m:
                found_id = m.group(1).strip()
                _PROJECT_DIR_CACHE[found_id] = entry.name
                if found_id == job_id:
                    matched = entry
        except OSError:
            pass
    return matched


def _resolve_unique_folder_name(base_name: str, exclude_folder: Optional[str] = None) -> str:
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    existing = {p.name.lower() for p in PROJECTS_DIR.iterdir() if p.is_dir()}
    if exclude_folder:
        existing.discard(exclude_folder.lower())
    if base_name.lower() not in existing:
        return base_name
    for suffix in range(2, 1000):
        cand = f"{base_name} ({suffix})"
        if cand.lower() not in existing:
            return cand
    return f"{base_name} ({int(datetime.now().timestamp())})"


def _allocate_project_dir(job_id: str, title: str, created_at: Optional[str] = None) -> Tuple[str, Path]:
    ensure_data_dirs()
    existing = _find_project_dir(job_id)
    if existing:
        _studio_dir(existing).mkdir(parents=True, exist_ok=True)
        return existing.name, existing
    base = f"{_local_date_prefix(created_at)}_{_sanitize_project_segment(title, 'Untitled')}"
    folder_name = _resolve_unique_folder_name(base)
    pdir = _safe_inside(PROJECTS_DIR, folder_name)
    _studio_dir(pdir).mkdir(parents=True, exist_ok=True)
    _PROJECT_DIR_CACHE[job_id] = folder_name
    return folder_name, pdir


def _save_project_script_file(project_dir: Path, title: str, original_script: str, normalized_script: Optional[str], created_at: str) -> None:
    clean_title = (title or "").strip() or "Untitled"
    orig = original_script.strip()
    norm = (normalized_script or "").strip()
    if norm and norm != orig:
        body = f"{orig}\n\n---\n\n## Normalized Pronunciation Script\n\n{norm}"
    else:
        body = orig
    md = _serialize_markdown(
        {
            "title": clean_title,
            "createdAt": created_at,
            "characterCount": len(original_script),
            "wordCount": len(orig.split()),
        },
        body,
    )
    _atomic_write_text(project_dir / "script.md", md)


def _read_project_original_script(project_dir: Path) -> str:
    sp = project_dir / "script.md"
    if not sp.exists():
        return ""
    try:
        _, body = _parse_markdown(sp.read_text(encoding="utf-8"))
        marker = "\n\n---\n\n## Normalized Pronunciation Script"
        idx = body.find(marker)
        return (body[:idx] if idx >= 0 else body).strip()
    except OSError:
        return ""


def _read_review(job_id: str) -> Optional[Dict[str, Any]]:
    pdir = _find_project_dir(job_id)
    if not pdir:
        return None
    rf = _review_file(pdir)
    if not rf.exists():
        legacy = pdir / "listening-review.json"
        rf = legacy if legacy.exists() else rf
    if not rf.exists():
        return None
    try:
        d = json.loads(rf.read_text(encoding="utf-8"))
        return {
            "jobId": job_id,
            "speakerSimilarity": _to_int(d.get("speakerSimilarity"), 0),
            "burmesePronunciation": _to_int(d.get("burmesePronunciation"), 0),
            "naturalness": _to_int(d.get("naturalness"), 0),
            "noise": _to_int(d.get("noise"), 0),
            "overallScore": _to_int(d.get("overallScore"), 0),
            "approval": "approved" if d.get("approval") == "approved" else "review_needed",
            "notes": str(d.get("notes") or ""),
            "updatedAt": str(d.get("updatedAt") or ""),
        }
    except Exception:
        return None


def _save_job_record(record: Dict[str, Any]) -> Dict[str, Any]:
    ensure_data_dirs()
    created_at = record.get("createdAt") or _local_iso_string()
    folder_name, project_dir = _allocate_project_dir(record["id"], record.get("title") or "Untitled", created_at)
    job = dict(record)
    job["createdAt"] = created_at
    job["projectFolder"] = folder_name

    fm = {
        "id": job["id"],
        "scriptId": job.get("scriptId", ""),
        "title": job.get("title", "Untitled"),
        "projectFolder": folder_name,
        "provider": job.get("provider", "voxcpm2"),
        "format": job.get("format", "wav"),
        "speed": job.get("speed", 1.0),
        "emotion": job.get("emotion", "neutral"),
        "styleIntensity": job.get("styleIntensity", "subtle"),
        "cloneMode": job.get("cloneMode", "high_fidelity"),
        "cloneStrength": job.get("cloneStrength", 2.0),
        "inferenceTimesteps": job.get("inferenceTimesteps", 20),
        "denoiseReference": bool(job.get("denoiseReference", False)),
        "normalizeText": bool(job.get("normalizeText", True)),
        "voiceDescription": job.get("voiceDescription") or None,
        "loudnessTarget": job.get("loudnessTarget", "youtube"),
        "status": job.get("status", "generating"),
        "audioFile": job.get("audioFile") or None,
        "rawAudioFile": job.get("rawAudioFile") or None,
        "error": job.get("error") or None,
        "completedChunks": job.get("completedChunks", 0),
        "totalChunks": job.get("totalChunks", 0),
        "progressMessage": job.get("progressMessage") or None,
        "voiceProfileId": job.get("voiceProfileId") or None,
        "lexiconRevision": job.get("lexiconRevision") or None,
        "normalizationChanges": job.get("normalizationChanges", 0),
        "referenceQualityScore": job.get("referenceQualityScore"),
        "referenceTranscriptUsed": bool(job.get("referenceTranscriptUsed", False)),
        "createdAt": created_at,
    }
    md = _serialize_markdown(fm, job.get("content") or "")
    _atomic_write_text(_studio_dir(project_dir) / "job.md", md)
    return job


def _job_from_markdown(raw: str, fallback_id: str = "", project_folder: Optional[str] = None) -> Dict[str, Any]:
    meta, body = _parse_markdown(raw)
    status_raw = meta.get("status", "completed")
    status = status_raw if status_raw in ("completed", "generating", "failed") else "completed"
    loudness = meta.get("loudnessTarget")
    if loudness not in ("youtube", "podcast", "raw"):
        loudness = None
    return {
        "id": meta.get("id") or fallback_id,
        "scriptId": meta.get("scriptId", ""),
        "title": meta.get("title") or "Untitled",
        "projectFolder": project_folder or meta.get("projectFolder"),
        "provider": meta.get("provider") or "voxcpm2",
        "format": meta.get("format") or "wav",
        "speed": _to_float(meta.get("speed"), 1.0),
        "emotion": normalize_voice_emotion(meta.get("emotion")),
        "styleIntensity": normalize_style_intensity(meta.get("styleIntensity")) if meta.get("styleIntensity") else None,
        "cloneMode": "balanced" if meta.get("cloneMode") == "balanced" else ("high_fidelity" if meta.get("cloneMode") else None),
        "cloneStrength": _to_float(meta.get("cloneStrength"), 2.0) if meta.get("cloneStrength") else None,
        "inferenceTimesteps": _to_int(meta.get("inferenceTimesteps"), 20) if meta.get("inferenceTimesteps") else None,
        "denoiseReference": _to_bool(meta.get("denoiseReference"), False) if "denoiseReference" in meta else None,
        "normalizeText": _to_bool(meta.get("normalizeText"), True) if "normalizeText" in meta else None,
        "voiceDescription": meta.get("voiceDescription"),
        "loudnessTarget": loudness,
        "status": status,
        "audioFile": meta.get("audioFile"),
        "rawAudioFile": meta.get("rawAudioFile"),
        "error": meta.get("error"),
        "completedChunks": _to_int(meta.get("completedChunks"), 0),
        "totalChunks": _to_int(meta.get("totalChunks"), 0),
        "progressMessage": meta.get("progressMessage"),
        "voiceProfileId": meta.get("voiceProfileId"),
        "lexiconRevision": meta.get("lexiconRevision"),
        "normalizationChanges": _to_int(meta.get("normalizationChanges"), 0),
        "referenceQualityScore": _to_int(meta.get("referenceQualityScore"), 0) if meta.get("referenceQualityScore") else 0,
        "referenceTranscriptUsed": _to_bool(meta.get("referenceTranscriptUsed"), False),
        "createdAt": meta.get("createdAt", ""),
        "content": body.strip(),
    }


def _get_job(job_id: str) -> Optional[Dict[str, Any]]:
    pdir = _find_project_dir(job_id)
    if not pdir:
        return None
    jf = _job_file(pdir)
    if not jf.exists():
        return None
    job = _job_from_markdown(jf.read_text(encoding="utf-8"), job_id, pdir.name)
    review = _read_review(job_id)
    if review:
        job["review"] = review
    manifest = _read_chunk_manifest(job_id)
    chunk_count = len(manifest.get("chunks", [])) if isinstance(manifest, dict) else 0
    job["hasChunks"] = chunk_count > 0
    job["chunkCount"] = chunk_count
    return job


def recover_stuck_generating_jobs() -> int:
    """Mark orphaned 'generating' jobs left behind after an unexpected app exit as resumable 'failed'."""
    recovered = 0
    for job in _list_jobs(100):
        jid = job.get("id")
        if job.get("status") == "generating" and jid and jid not in _CANCEL_EVENTS:
            _save_job_record(
                {
                    **job,
                    "status": "failed",
                    "progressMessage": "Interrupted when app closed. Click Resume to continue from saved segments.",
                    "content": "Interrupted when app closed. Click Resume to continue from saved segments.",
                }
            )
            recovered += 1
    if recovered > 0:
        print(f"[delights-local] Recovered {recovered} interrupted generating job(s) on startup.", flush=True)
    return recovered


def _list_jobs(limit: int = 20) -> List[Dict[str, Any]]:
    ensure_data_dirs()
    jobs: List[Dict[str, Any]] = []
    if not PROJECTS_DIR.exists():
        return jobs
    for entry in PROJECTS_DIR.iterdir():
        if not entry.is_dir():
            continue
        jf = _studio_dir(entry) / "job.md"
        if not jf.exists():
            jf = entry / "job.md"
        if not jf.exists():
            continue
        try:
            job = _job_from_markdown(jf.read_text(encoding="utf-8"), "", entry.name)
            if job.get("id"):
                _PROJECT_DIR_CACHE[job["id"]] = entry.name
                jobs.append(job)
        except Exception:
            pass
    jobs.sort(key=lambda j: j.get("createdAt", ""), reverse=True)
    jobs = jobs[:limit]
    for job in jobs:
        rev = _read_review(job["id"])
        if rev:
            job["review"] = rev
        manifest = _read_chunk_manifest(job["id"])
        chunk_count = len(manifest.get("chunks", [])) if isinstance(manifest, dict) else 0
        job["hasChunks"] = chunk_count > 0
        job["chunkCount"] = chunk_count
    return jobs


# --- Chunk Manifest Helpers (_studio/chunks/manifest.json) ---


def _build_chunk_take_filename(chunk_index: int, take_id: int) -> str:
    return f"chunk-{chunk_index:04d}-take-{take_id}.wav"


def _allocate_chunk_take_filename(job_id: str, chunk_index: int, take_id: int, manifest: Dict[str, Any]) -> str:
    used: set[str] = set()
    for ch in manifest.get("chunks") or []:
        if ch.get("file"):
            used.add(str(ch["file"]))
        for t in ch.get("takeHistory") or []:
            if t.get("file"):
                used.add(str(t["file"]))
    cand_id = max(1, int(take_id))
    while True:
        fname = _build_chunk_take_filename(chunk_index, cand_id)
        try:
            exists_disk = _resolve_chunk_wav_path(job_id, fname).exists()
        except Exception:
            exists_disk = False
        if fname not in used and not exists_disk:
            return fname
        cand_id += 1


def _read_chunk_manifest(job_id: str) -> Optional[Dict[str, Any]]:
    pdir = _find_project_dir(job_id)
    if not pdir:
        return None
    mp = _chunks_dir(pdir) / "manifest.json"
    if not mp.exists():
        legacy = pdir / "chunks-manifest.json"
        mp = legacy if legacy.exists() else mp
    if not mp.exists():
        return None
    try:
        return json.loads(mp.read_text(encoding="utf-8"))
    except Exception:
        return None


def _write_chunk_manifest(job_id: str, manifest: Dict[str, Any]) -> None:
    pdir = _find_project_dir(job_id)
    if not pdir:
        raise HTTPException(status_code=404, detail="Project folder not found for job.")
    cdir = _chunks_dir(pdir)
    cdir.mkdir(parents=True, exist_ok=True)
    manifest["updatedAt"] = _local_iso_string()
    _atomic_write_text(cdir / "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))


def _resolve_chunk_wav_path(job_id: str, filename: str) -> Path:
    pdir = _find_project_dir(job_id)
    if not pdir:
        raise HTTPException(status_code=404, detail="Project folder not found.")
    safe_name = Path(filename).name
    if not SAFE_CHUNK_WAV_RE.match(safe_name):
        raise HTTPException(status_code=400, detail="Invalid chunk filename.")
    return _chunks_dir(pdir) / safe_name


def _decode_data_url_b64(data_url: str) -> Tuple[str, str, bytes]:
    m = re.match(r"^data:(audio/[a-zA-Z0-9.+-]+);base64,(.+)$", (data_url or "").strip())
    if not m:
        raise HTTPException(status_code=400, detail="Reference audio must be a valid base64 audio data URL.")
    mime, b64 = m.group(1), m.group(2)
    return mime, b64, base64.b64decode(b64)


def _read_manifest_reference_b64(job_id: str, manifest: Dict[str, Any]) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    pdir = _find_project_dir(job_id)
    ref_file = manifest.get("referenceFile")
    if pdir and ref_file:
        rp = _chunks_dir(pdir) / Path(ref_file).name
        if rp.exists():
            raw = rp.read_bytes()
            mime = manifest.get("referenceMimeType") or "audio/wav"
            return base64.b64encode(raw).decode("ascii"), mime, manifest.get("referenceFilename") or ref_file
    job = _get_job(job_id)
    if job and job.get("voiceProfileId"):
        prof = get_voice_profile_with_audio(job["voiceProfileId"])
        if prof and isinstance(prof.get("referenceAudio"), dict):
            data_url = str(prof["referenceAudio"].get("dataUrl", ""))
            if data_url.startswith("data:audio/"):
                mime, b64, _ = _decode_data_url_b64(data_url)
                return b64, mime, str(prof["referenceAudio"].get("filename") or "reference.wav")
    return None, None, None



def _resolve_speaker_voice_for_manifest(
    job_id: str,
    manifest: Dict[str, Any],
    speaker_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Resolve synthesis voice config for either a specific cast speaker or the default single-speaker voice."""
    speakers = manifest.get("speakers") or []
    spk_cfg = None
    if speaker_id and isinstance(speakers, list):
        spk_cfg = next((s for s in speakers if isinstance(s, dict) and s.get("id") == speaker_id), None)
    if spk_cfg is None and manifest.get("speakerMode") == "multi" and isinstance(speakers, list) and speakers:
        spk_cfg = speakers[0]

    if spk_cfg is not None:
        ref_b64: Optional[str] = None
        ref_mime: Optional[str] = spk_cfg.get("referenceMimeType") or "audio/wav"
        ref_fname: Optional[str] = spk_cfg.get("referenceFilename") or spk_cfg.get("referenceFile") or "reference.wav"
        pdir = _find_project_dir(job_id)
        ref_file = spk_cfg.get("referenceFile")
        if pdir and ref_file:
            rp = _chunks_dir(pdir) / Path(str(ref_file)).name
            if rp.exists():
                ref_b64 = base64.b64encode(rp.read_bytes()).decode("ascii")
        if not ref_b64 and spk_cfg.get("voiceProfileId"):
            prof = get_voice_profile_with_audio(str(spk_cfg["voiceProfileId"]))
            if prof and isinstance(prof.get("referenceAudio"), dict):
                data_url = str(prof["referenceAudio"].get("dataUrl", ""))
                if data_url.startswith("data:audio/"):
                    ref_mime, ref_b64, _ = _decode_data_url_b64(data_url)
                    ref_fname = str(prof["referenceAudio"].get("filename") or ref_fname)
        ref_ext = Path(str(ref_fname or "reference.wav")).suffix.lower() or ".wav"
        return {
            "speakerId": spk_cfg.get("id"),
            "speakerName": spk_cfg.get("name") or "Speaker",
            "refAudioB64": ref_b64,
            "refMime": ref_mime,
            "refExt": ref_ext,
            "refText": str(spk_cfg.get("referenceText") or "").strip(),
            "voiceDescription": str(spk_cfg.get("voiceDescription") or "").strip(),
            "speed": clamp_chunk_speed(spk_cfg.get("speed") if spk_cfg.get("speed") is not None else manifest.get("speed")),
            "cloneStrength": max(1.0, min(3.0, float(spk_cfg.get("cloneStrength") or manifest.get("cloneStrength") or 2.0))),
            "consistencySeed": int(spk_cfg.get("consistencySeed") or manifest.get("consistencySeed") or 42),
            "pan": float(spk_cfg.get("pan") or 0.0),
        }

    ref_b64, ref_mime, ref_fname = _read_manifest_reference_b64(job_id, manifest)
    ref_ext = Path(str(ref_fname or "reference.wav")).suffix.lower() or ".wav"
    return {
        "speakerId": speaker_id,
        "speakerName": None,
        "refAudioB64": ref_b64,
        "refMime": ref_mime,
        "refExt": ref_ext,
        "refText": str(manifest.get("referenceText") or "").strip(),
        "voiceDescription": str(manifest.get("voiceDescription") or "").strip(),
        "speed": clamp_chunk_speed(manifest.get("speed")),
        "cloneStrength": max(1.0, min(3.0, float(manifest.get("cloneStrength") or 2.0))),
        "consistencySeed": int(manifest.get("consistencySeed") or 42),
        "pan": 0.0,
    }


def _invoke_synth(
    text: str,
    control: str = "",
    ref_audio_b64: Optional[str] = None,
    ref_ext: str = ".wav",
    ref_text: str = "",
    speed: float = 1.0,
    seed: int = 42,
    cfg: float = 2.0,
    steps: int = 20,
    denoise: bool = False,
    normalize: bool = True,
    cancel_event: Optional[threading.Event] = None,
) -> Tuple[bytes, Dict[str, Any]]:
    if _SYNTH_CALLBACK is None:
        raise RuntimeError("Local VoxCPM2 synthesis callback is not registered.")
    res = _SYNTH_CALLBACK(
        text=text,
        control=control,
        ref_audio_b64=ref_audio_b64,
        ref_ext=ref_ext,
        ref_text=ref_text,
        speed=speed,
        seed=seed,
        cfg=cfg,
        steps=steps,
        denoise=denoise,
        normalize=normalize,
        cancel_event=cancel_event,
    )
    if isinstance(res, tuple):
        return res[0], (res[1] if isinstance(res[1], dict) else {})
    return res, {}


def _restitch_project_from_manifest(job_id: str, manifest: Dict[str, Any]) -> None:
    pdir = _find_project_dir(job_id)
    if not pdir:
        raise HTTPException(status_code=404, detail="Project folder not found.")

    # Sync any updated active chunk WAV back into checkpoint cache if a stopped job is being edited before resume
    ckpt_key = manifest.get("checkpointKey")
    if ckpt_key:
        ckpt_dir = CHECKPOINTS_DIR / str(ckpt_key)
        if ckpt_dir.is_dir():
            for ch in manifest.get("chunks", []):
                try:
                    src = _resolve_chunk_wav_path(job_id, ch["file"])
                    if src.is_file():
                        _atomic_write_bytes(ckpt_dir / f"chunk-{int(ch['index']):04d}.wav", src.read_bytes())
                except Exception:
                    pass

    job = _get_job(job_id)
    audio_file = manifest.get("audioFile") or f"{_sanitize_project_segment(pdir.name)}.wav"
    master_exists = _safe_inside(pdir, audio_file).is_file()
    if job and job.get("status") != "completed" and not master_exists:
        # Partial / stopped job: persist manifest changes without writing an incomplete master file
        _write_chunk_manifest(job_id, manifest)
        return

    pan_by_spk = {
        str(s.get("id")): float(s.get("pan") or 0.0)
        for s in (manifest.get("speakers") or [])
        if isinstance(s, dict) and s.get("id")
    }
    chunk_list = manifest.get("chunks", [])
    for i in range(len(chunk_list)):
        if i + 1 < len(chunk_list):
            cur_sid = chunk_list[i].get("speakerId")
            nxt_sid = chunk_list[i + 1].get("speakerId")
            chunk_list[i]["isSpeakerSwitchAfter"] = bool(cur_sid and nxt_sid and cur_sid != nxt_sid)
        else:
            chunk_list[i]["isSpeakerSwitchAfter"] = False

    items: List[Dict[str, Any]] = []
    for ch in chunk_list:
        wav_path = _resolve_chunk_wav_path(job_id, ch["file"])
        if not wav_path.exists():
            raise HTTPException(status_code=404, detail=f"Missing chunk audio: {ch['file']}")
        sid = ch.get("speakerId")
        items.append(
            {
                "wav_bytes": wav_path.read_bytes(),
                "text": ch.get("text", ""),
                "speed": ch.get("speed", 1.0),
                "pauseAfterMs": ch.get("pauseAfterMs"),
                "speakerId": sid,
                "speakerName": ch.get("speakerName"),
                "pan": pan_by_spk.get(str(sid), 0.0) if sid else 0.0,
                "isSpeakerSwitchAfter": bool(ch.get("isSpeakerSwitchAfter")),
            }
        )
    mastered_wav, raw_wav, timings = stitch_and_master_chunks(
        items,
        loudness_target=manifest.get("loudnessTarget") or "youtube",
        stereo_pan=bool(manifest.get("stereoPan", False)),
        speaker_switch_pause_ms=manifest.get("speakerSwitchPauseMs"),
    )
    _atomic_write_bytes(_safe_inside(pdir, audio_file), mastered_wav)
    _atomic_write_bytes(_studio_dir(pdir) / "raw.wav", raw_wav)
    for ch, t in zip(chunk_list, timings):
        ch["masteredSeconds"] = t["masteredSeconds"]
        ch["masteredStartMs"] = t.get("masteredStartMs")
        ch["masteredEndMs"] = t.get("masteredEndMs")
        ch["actualPauseAfterMs"] = t["actualPauseAfterMs"]
    _write_chunk_manifest(job_id, manifest)


def _prune_chunk_takes(job_id: str, entry: Dict[str, Any]) -> None:
    history = entry.get("takeHistory") or []
    while len(history) > MAX_TAKES_PER_CHUNK:
        prune_idx = next((i for i, t in enumerate(history) if t.get("id") != entry.get("activeTakeId")), None)
        if prune_idx is None:
            break
        removed = history.pop(prune_idx)
        if removed and removed.get("file") and removed["file"] != entry.get("file"):
            try:
                _resolve_chunk_wav_path(job_id, removed["file"]).unlink(missing_ok=True)
            except Exception:
                pass

