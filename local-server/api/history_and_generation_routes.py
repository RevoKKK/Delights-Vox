import base64
import hashlib
import json
import math
import os
import re
import secrets
import shutil
import threading
import time
import unicodedata
import urllib.parse
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .audio_dsp import (
    MAX_CHUNK_SPEED,
    MIN_CHUNK_SPEED,
    clamp_chunk_speed,
    compute_timbre_fingerprint,
    timbre_cosine_distance,
    decode_wav_mono,
    encode_pcm24_wav,
    measure_wav_metrics,
    build_speaker_stems,
    stitch_and_master_chunks,
    time_stretch_wav_bytes,
)
from .burmese_and_ai_routes import MAX_SCRIPT_CHARACTERS, normalize_burmese_text
from .core_routes import ACTIVE_GENERATION_JOBS
from .emotion_tags_and_chunker import (
    build_emotion_control_prompt,
    format_text_with_voxcpm2_vocalizations,
    normalize_style_intensity,
    normalize_voice_emotion,
    parse_voice_vocalization,
    split_dialogue_script_into_chunks,
    split_tagged_script_into_chunks,
    strip_inline_emotion_tags,
)
from .paths import CHECKPOINTS_DIR, PROJECTS_DIR, atomic_write_bytes, atomic_write_text, ensure_data_dirs
from .srt_utils import build_srt_from_manifest
from .settings_routes import read_burmese_lexicon
from .voice_profile_routes import get_voice_profile_with_audio

router = APIRouter()

JOB_ID_RE = re.compile(r"^job_[a-zA-Z0-9_-]+$")
SAFE_CHUNK_WAV_RE = re.compile(r"^chunk-\d{4}(?:-take-\d+)?\.wav$")
INLINE_CHUNK_PAUSE_RE = re.compile(r"\[pause(?:\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?\]", re.IGNORECASE)
MAX_TAKES_PER_CHUNK = 5
CHECKPOINT_MAX_AGE_SEC = 7 * 24 * 60 * 60

# Exact v1.0.2 Smart Emotion-Aware Consistency Guard constants
BADCASE_MAX_RETRIES = 2
SOFT_CONSISTENCY_MAX_RETRIES = 1
BADCASE_MIN_SECONDS = 5.0
BADCASE_MIN_CHARS_PER_SECOND = 4.5
BADCASE_SILENCE_RMS_DBFS = -46.0
BADCASE_MAX_CLIPPED_RATIO = 0.005
BADCASE_TRUNCATION_MIN_CHARS = 20
BADCASE_TRUNCATION_MAX_CPS = 34.0
FIRST_CHUNK_MIN_CPS = 5.5
FIRST_CHUNK_MAX_CPS = 26.0
CONSISTENCY_MAX_PACE_RATIO = 1.22
EXPRESSIVE_MAX_PACE_RATIO = 1.28
CONSISTENCY_MAX_LEVEL_DELTA_DB = 4.5
CONSISTENCY_MAX_PITCH_SEMITONES = 2.2
EXPRESSIVE_MAX_PITCH_SEMITONES = 2.8
REFERENCE_ANCHOR_MAX_PITCH_SEMITONES = 3.0
SEVERE_PITCH_DRIFT_SEMITONES = 3.2
EXPRESSIVE_MAX_LEVEL_DELTA_DB = 6.5
PITCH_EXEMPT_EMOTIONS = {"whisper", "shouting"}
PACE_EXEMPT_EMOTIONS = {"rushed", "slow", "whisper", "shouting"}
TIMBRE_EXEMPT_EMOTIONS = {"whisper", "shouting"}
SOFT_CFG_EMOTIONS = {"whisper", "soft", "sad", "tender", "fearful", "angry", "shouting", "excited", "dramatic"}
CONSISTENCY_MAX_TIMBRE_DIST = 0.24
EXPRESSIVE_MAX_TIMBRE_DIST = 0.30
SEVERE_TIMBRE_DRIFT_DIST = 0.36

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


# --- Voice Consistency Helpers (Exact port of v1.0.2 voxcpm2-provider.ts) ---


def _resolve_chunk_limits() -> Tuple[int, int]:
    try:
        soft = max(100, round(float(os.environ.get("VOXCPM_CHUNK_CHARS", "260"))))
    except ValueError:
        soft = 260
    try:
        hard_env = os.environ.get("VOXCPM_SENTENCE_MAX_CHARS")
        hard = max(soft, round(float(hard_env))) if hard_env else round(soft * 1.65)
    except ValueError:
        hard = round(soft * 1.65)
    return soft, max(soft, hard)


def _stable_voice_seed(
    ref_data_url: Optional[str],
    voice_description: str,
    clone_mode: str,
    clone_strength: float,
    emotion: str,
    intensity: str,
    speed: float,
) -> int:
    identity = ref_data_url or (voice_description or "").strip() or "delights-vox"
    controls = f"{clone_mode or 'high_fidelity'}|{clone_strength}|{normalize_voice_emotion(emotion)}|{intensity}|{speed}"
    digest = hashlib.sha256((identity + controls).encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big") & 0x7FFFFFFF


def _alternate_take_seed(seed: int, take_index: int) -> int:
    return (int(seed) + int(take_index) * 104_729) & 0x7FFFFFFF


def _median(values: List[float]) -> float:
    s = sorted(values)
    n = len(s)
    mid = n // 2
    return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2.0


def _pitch_delta_semitones(f0_hz: float, baseline_hz: float) -> float:
    if f0_hz <= 0 or baseline_hz <= 0:
        return 0.0
    return abs(12.0 * math.log2(f0_hz / baseline_hz))


def _take_stats(chunk_text: str, wav_bytes: bytes, median_f0_hz: float = 0.0) -> Dict[str, Any]:
    m = measure_wav_metrics(wav_bytes, chunk_text, median_f0_hz=median_f0_hz)
    text_len = _count_spoken_units(strip_inline_emotion_tags(chunk_text))
    secs = float(m["seconds"])
    cps = (text_len / secs) if secs > 0 else float("inf")
    timbre_vec: List[float] = []
    try:
        smp, sr = decode_wav_mono(wav_bytes)
        timbre_vec = compute_timbre_fingerprint(smp, sr)
    except Exception:
        timbre_vec = []
    return {
        "charsPerSecond": cps,
        "activeRmsDbfs": float(m["activeRmsDbfs"]),
        "medianF0Hz": round(float(m["medianF0Hz"]), 1),
        "seconds": secs,
        "clippedRatio": float(m["clippedRatio"]),
        "textLength": text_len,
        "timbreVec": timbre_vec,
    }


def _effective_emotion_cfg(base_cfg: float, emotion: str) -> float:
    emo = normalize_voice_emotion(emotion)
    if emo in SOFT_CFG_EMOTIONS:
        return round(max(1.65, float(base_cfg) - 0.15), 2)
    return round(float(base_cfg), 2)


def _resolve_anchor_timbre(baseline: List[Dict[str, Any]], reference_timbre: Optional[List[float]]) -> List[float]:
    valid = [b["timbreVec"] for b in baseline if isinstance(b.get("timbreVec"), list) and len(b["timbreVec"]) > 0]
    ref_ok = isinstance(reference_timbre, list) and len(reference_timbre) > 0
    if valid:
        dim = len(valid[0])
        same_dim = [v for v in valid if len(v) == dim]
        mean_vec = [sum(v[i] for v in same_dim) / len(same_dim) for i in range(dim)]
        if ref_ok and len(reference_timbre) == dim:
            return [0.65 * mean_vec[i] + 0.35 * reference_timbre[i] for i in range(dim)]
        return mean_vec
    return list(reference_timbre) if ref_ok else []


def _is_severe_badcase(stats: Dict[str, Any]) -> bool:
    cps = stats["charsPerSecond"]
    rms = stats["activeRmsDbfs"]
    if not math.isfinite(cps) or not math.isfinite(rms):
        return True
    if rms < BADCASE_SILENCE_RMS_DBFS or stats["seconds"] < 0.25:
        return True
    if (stats.get("clippedRatio") or 0.0) > BADCASE_MAX_CLIPPED_RATIO:
        return True
    if stats["seconds"] > BADCASE_MIN_SECONDS and cps < BADCASE_MIN_CHARS_PER_SECOND:
        return True
    if (stats.get("textLength") or 0) >= BADCASE_TRUNCATION_MIN_CHARS and cps > BADCASE_TRUNCATION_MAX_CPS:
        return True
    return False


def _resolve_anchor_f0(baseline: List[Dict[str, Any]], reference_f0_hz: float) -> float:
    valid_f0s = [b["medianF0Hz"] for b in baseline if b.get("medianF0Hz", 0) > 0]
    if valid_f0s and reference_f0_hz > 0:
        # Blend baseline median with reference F0 so anchor never drifts away from the cloned speaker
        return 0.65 * _median(valid_f0s) + 0.35 * reference_f0_hz
    if valid_f0s:
        return _median(valid_f0s)
    return reference_f0_hz if reference_f0_hz > 0 else 0.0


def _timbre_drift_distance(
    stats: Dict[str, Any],
    baseline: List[Dict[str, Any]],
    reference_timbre: Optional[List[float]] = None,
) -> float:
    vec = stats.get("timbreVec")
    if not isinstance(vec, list) or not vec:
        return 0.0
    anchor = _resolve_anchor_timbre(baseline, reference_timbre)
    if not anchor or len(anchor) != len(vec):
        return 0.0
    try:
        return float(timbre_cosine_distance(vec, anchor))
    except Exception:
        return 0.0


def _consistency_score(
    stats: Dict[str, Any],
    baseline: List[Dict[str, Any]],
    is_expressive: bool,
    reference_f0_hz: float = 0.0,
    emotion: str = "neutral",
    reference_timbre: Optional[List[float]] = None,
) -> float:
    cps = stats["charsPerSecond"]
    rms = stats["activeRmsDbfs"]
    if not math.isfinite(cps) or not math.isfinite(rms):
        return float("inf")
    badcase_penalty = 100.0 if _is_severe_badcase(stats) else 0.0
    emo = normalize_voice_emotion(emotion)

    anchor_f0 = _resolve_anchor_f0(baseline, reference_f0_hz)
    pitch_weight = 0.0 if emo in PITCH_EXEMPT_EMOTIONS else (2.2 if is_expressive else 2.8)
    pitch_penalty = (
        _pitch_delta_semitones(stats["medianF0Hz"], anchor_f0) * pitch_weight
        if anchor_f0 > 0 and stats["medianF0Hz"] > 0 and pitch_weight > 0
        else 0.0
    )
    timbre_dist = _timbre_drift_distance(stats, baseline, reference_timbre)
    timbre_penalty = timbre_dist * (10.0 if is_expressive else 16.0)

    if not baseline:
        pace_pen = 0.0
        opening_bad = 0.0
        if emo not in PACE_EXEMPT_EMOTIONS:
            pace_pen = abs(math.log(max(cps, 0.1) / 11.5)) * (3.5 if is_expressive else 5.0) if stats["seconds"] > 2.5 else 0.0
            opening_bad = 100.0 if cps < FIRST_CHUNK_MIN_CPS else 0.0
        return badcase_penalty + opening_bad + pace_pen + pitch_penalty + timbre_penalty

    level = _median([b["activeRmsDbfs"] for b in baseline])
    level_pen = abs(rms - level) / (4.0 if is_expressive else 3.0)
    pace_pen = 0.0
    if emo not in PACE_EXEMPT_EMOTIONS:
        pace = _median([b["charsPerSecond"] for b in baseline])
        pace_pen = abs(math.log(max(cps, 0.1) / max(pace, 0.1))) * (9.0 if is_expressive else 12.0)

    return badcase_penalty + pace_pen + level_pen + pitch_penalty + timbre_penalty


def _is_consistency_outlier(
    stats: Dict[str, Any],
    baseline: List[Dict[str, Any]],
    is_expressive: bool,
    reference_f0_hz: float = 0.0,
    emotion: str = "neutral",
    reference_timbre: Optional[List[float]] = None,
) -> bool:
    if _is_severe_badcase(stats):
        return True
    emo = normalize_voice_emotion(emotion)

    anchor_f0 = _resolve_anchor_f0(baseline, reference_f0_hz)
    if emo not in PITCH_EXEMPT_EMOTIONS and anchor_f0 > 0 and stats["medianF0Hz"] > 0:
        max_st = (
            REFERENCE_ANCHOR_MAX_PITCH_SEMITONES
            if not baseline
            else (EXPRESSIVE_MAX_PITCH_SEMITONES if is_expressive else CONSISTENCY_MAX_PITCH_SEMITONES)
        )
        if _pitch_delta_semitones(stats["medianF0Hz"], anchor_f0) > max_st:
            return True

    timbre_dist = _timbre_drift_distance(stats, baseline, reference_timbre)
    max_timbre = 0.30 if is_expressive else 0.24
    if timbre_dist > max_timbre:
        return True

    if not baseline:
        if emo not in PACE_EXEMPT_EMOTIONS and stats["seconds"] > 2.5:
            if stats["charsPerSecond"] < FIRST_CHUNK_MIN_CPS or stats["charsPerSecond"] > FIRST_CHUNK_MAX_CPS:
                return True
        return False

    level = _median([b["activeRmsDbfs"] for b in baseline])
    max_level_db = EXPRESSIVE_MAX_LEVEL_DELTA_DB if is_expressive else CONSISTENCY_MAX_LEVEL_DELTA_DB
    if abs(stats["activeRmsDbfs"] - level) > max_level_db:
        return True

    if emo not in PACE_EXEMPT_EMOTIONS:
        pace = _median([b["charsPerSecond"] for b in baseline])
        pace_ratio = max(stats["charsPerSecond"] / max(pace, 0.1), pace / max(stats["charsPerSecond"], 0.1))
        max_pace = EXPRESSIVE_MAX_PACE_RATIO if is_expressive else CONSISTENCY_MAX_PACE_RATIO
        if pace_ratio > max_pace:
            return True

    return False


def _outlier_max_retries(
    stats: Dict[str, Any],
    baseline: List[Dict[str, Any]],
    is_expressive: bool,
    reference_f0_hz: float = 0.0,
    emotion: str = "neutral",
    reference_timbre: Optional[List[float]] = None,
) -> int:
    if _is_severe_badcase(stats):
        return BADCASE_MAX_RETRIES
    emo = normalize_voice_emotion(emotion)
    anchor_f0 = _resolve_anchor_f0(baseline, reference_f0_hz)
    if emo not in PITCH_EXEMPT_EMOTIONS and anchor_f0 > 0 and stats["medianF0Hz"] > 0:
        if _pitch_delta_semitones(stats["medianF0Hz"], anchor_f0) > SEVERE_PITCH_DRIFT_SEMITONES:
            return BADCASE_MAX_RETRIES
    if _timbre_drift_distance(stats, baseline, reference_timbre) > 0.36:
        return BADCASE_MAX_RETRIES
    if _is_consistency_outlier(
        stats, baseline, is_expressive, reference_f0_hz, emotion=emotion, reference_timbre=reference_timbre
    ):
        return SOFT_CONSISTENCY_MAX_RETRIES
    return 0


def _build_checkpoint_key(
    ref_data_url: Optional[str],
    voice_description: str,
    chunks: List[Dict[str, Any]],
    seed: int,
    intensity: str,
    steps: int,
    denoise: bool,
    normalize_txt: bool,
    speakers_sig: str = "",
) -> str:
    identity = speakers_sig or ref_data_url or (voice_description or "").strip() or "delights-vox"
    serialized = "\n<<<CHUNK>>>\n".join(
        (
            f"{c.get('speakerId', '')}|{c.get('emotion', 'neutral')}|{c.get('pauseAfterMs') or ''}|{c.get('text', '')}"
            if speakers_sig
            else f"{c.get('emotion', 'neutral')}|{c.get('pauseAfterMs') or ''}|{c.get('text', '')}"
        )
        for c in chunks
    )
    h = hashlib.sha256()
    prefix = "v4-multi:" if speakers_sig else "v3:"
    for part in (prefix, identity, "|", str(seed), "|", intensity, "|", str(steps), "|", str(denoise), "|", str(normalize_txt), "|", serialized):
        h.update(part.encode("utf-8"))
    return h.hexdigest()[:24]


def _prune_old_checkpoints() -> None:
    if not CHECKPOINTS_DIR.exists():
        return
    now = time.time()
    for entry in CHECKPOINTS_DIR.iterdir():
        if not entry.is_dir():
            continue
        try:
            if now - entry.stat().st_mtime > CHECKPOINT_MAX_AGE_SEC:
                shutil.rmtree(entry, ignore_errors=True)
        except OSError:
            pass


def _is_valid_checkpoint_wav(path: Path) -> bool:
    try:
        if not path.is_file() or path.stat().st_size <= 44:
            return False
        raw = path.read_bytes()
        return raw[:4] == b"RIFF" and raw[8:12] == b"WAVE"
    except OSError:
        return False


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


# --- Background Generation Worker (v1.0.2 Parity: Consistency Guard + Checkpoint Resume + Instant Cancel) ---


class SpeakerConfigPayload(BaseModel):
    id: str
    name: str
    color: Optional[str] = None
    voiceMode: Optional[str] = "clone"
    voiceProfileId: Optional[str] = None
    voiceDescription: Optional[str] = ""
    referenceAudio: Optional[Dict[str, Any]] = None
    referenceText: Optional[str] = ""
    speed: Optional[float] = 1.0
    emotion: Optional[str] = "neutral"
    cloneStrength: Optional[float] = 2.0
    pan: Optional[float] = 0.0


class GenerateRequestPayload(BaseModel):
    title: Optional[str] = ""
    script: str
    provider: Optional[str] = "voxcpm2"
    format: Optional[str] = "wav"
    speed: Optional[float] = 1.0
    emotion: Optional[str] = "neutral"
    styleIntensity: Optional[str] = "subtle"
    cloneMode: Optional[str] = "high_fidelity"
    cloneStrength: Optional[float] = 2.0
    inferenceTimesteps: Optional[int] = 20
    denoiseReference: Optional[bool] = False
    normalizeText: Optional[bool] = True
    loudnessTarget: Optional[str] = "youtube"
    referenceAudio: Optional[Dict[str, Any]] = None
    referenceText: Optional[str] = ""
    voiceDescription: Optional[str] = ""
    voiceProfileId: Optional[str] = None
    referenceQualityReport: Optional[Dict[str, Any]] = None
    approvedNormalizedScript: Optional[str] = None
    lexiconRevision: Optional[str] = None
    normalizationApproved: Optional[bool] = None
    speakerMode: Optional[str] = "single"
    speakers: Optional[List[SpeakerConfigPayload]] = None
    unlabeledMode: Optional[str] = "continue"
    stereoPan: Optional[bool] = False
    speakerSwitchPauseMs: Optional[int] = 260


def _run_generation_worker(
    base_job: Dict[str, Any],
    script_to_speak: str,
    ref_data_url: Optional[str],
    ref_audio_b64: Optional[str],
    ref_mime: Optional[str],
    ref_filename: Optional[str],
    ref_bytes: Optional[bytes],
    ref_text: str,
    cancel_evt: threading.Event,
    resolved_speakers: Optional[List[Dict[str, Any]]] = None,
) -> None:
    job_id = base_job["id"]
    completed_count = 0
    total_chunks = 0
    last_msg = "Preparing audio generation."
    try:
        _prune_old_checkpoints()
        pdir = _find_project_dir(job_id)
        if not pdir:
            raise RuntimeError("Project directory disappeared before generation started.")
        cdir = _chunks_dir(pdir)
        cdir.mkdir(parents=True, exist_ok=True)

        default_emotion = normalize_voice_emotion(base_job.get("emotion"))
        style_intensity = normalize_style_intensity(base_job.get("styleIntensity"))
        base_speed = clamp_chunk_speed(base_job.get("speed"))
        clone_mode = "balanced" if base_job.get("cloneMode") == "balanced" else "high_fidelity"
        cfg_val = float(base_job.get("cloneStrength") or (2.0 if clone_mode == "high_fidelity" else 1.7))
        steps = int(base_job.get("inferenceTimesteps") or 20)
        denoise = bool(base_job.get("denoiseReference", False))
        normalize_txt = bool(base_job.get("normalizeText", True))
        voice_desc = (base_job.get("voiceDescription") or "").strip()
        loudness_target = base_job.get("loudnessTarget") or "youtube"
        speaker_mode = "multi" if (base_job.get("speakerMode") == "multi" and resolved_speakers) else "single"
        stereo_pan = bool(base_job.get("stereoPan", False)) if speaker_mode == "multi" else False
        speaker_switch_pause_ms = (
            max(80, min(2000, int(base_job.get("speakerSwitchPauseMs") or 260)))
            if speaker_mode == "multi"
            else None
        )
        unlabeled_mode = "main" if base_job.get("unlabeledMode") == "main" else "continue"

        saved_ref_file: Optional[str] = None
        ref_ext = ".wav"
        if ref_bytes:
            ext = Path(_sanitize_project_segment(ref_filename or "reference.wav")).suffix.lower() or ".wav"
            if ext in (".wav", ".mp3", ".m4a", ".ogg", ".flac", ".webm"):
                ref_ext = ext
            saved_ref_file = f"reference{ref_ext}"
            _atomic_write_bytes(cdir / saved_ref_file, ref_bytes)

        consistency_seed = _stable_voice_seed(
            ref_data_url, voice_desc, clone_mode, cfg_val, default_emotion, style_intensity, base_speed
        )

        # Prepare per-speaker runtime contexts & manifest entries
        spk_runtime: Dict[str, Dict[str, Any]] = {}
        manifest_speakers: List[Dict[str, Any]] = []
        speakers_sig_parts: List[str] = []

        if speaker_mode == "multi" and resolved_speakers:
            for spk_idx, spk in enumerate(resolved_speakers):
                sid = str(spk["id"])
                sname = str(spk["name"])
                s_bytes = spk.get("refBytes")
                s_fname = spk.get("refFilename") or "reference.wav"
                s_mime = spk.get("refMime") or "audio/wav"
                s_b64 = spk.get("refAudioB64")
                s_data_url = spk.get("refDataUrl")
                s_desc = str(spk.get("voiceDescription") or "").strip()
                s_ref_text = str(spk.get("referenceText") or "").strip()
                s_speed = clamp_chunk_speed(spk.get("speed"))
                s_emo = normalize_voice_emotion(spk.get("emotion") or default_emotion)
                s_cfg = max(1.0, min(3.0, float(spk.get("cloneStrength") or cfg_val)))
                s_pan = max(-0.5, min(0.5, float(spk.get("pan") or 0.0)))
                s_ext = ".wav"
                s_saved_file: Optional[str] = None
                if s_bytes:
                    ext = Path(_sanitize_project_segment(s_fname)).suffix.lower() or ".wav"
                    if ext in (".wav", ".mp3", ".m4a", ".ogg", ".flac", ".webm"):
                        s_ext = ext
                    safe_sid = re.sub(r"[^a-zA-Z0-9_-]+", "_", sid)[:32] or f"spk_{spk_idx + 1}"
                    s_saved_file = f"ref_{safe_sid}{s_ext}"
                    _atomic_write_bytes(cdir / s_saved_file, s_bytes)

                s_seed = _stable_voice_seed(s_data_url, s_desc, clone_mode, s_cfg, s_emo, style_intensity, s_speed)
                s_timbre: List[float] = []
                if s_bytes:
                    try:
                        _smp, _sr = decode_wav_mono(s_bytes)
                        s_timbre = compute_timbre_fingerprint(_smp, _sr)
                    except Exception:
                        s_timbre = []

                spk_runtime[sid] = {
                    "id": sid,
                    "name": sname,
                    "refAudioB64": s_b64,
                    "refExt": s_ext,
                    "refText": s_ref_text,
                    "voiceDescription": s_desc,
                    "speed": s_speed,
                    "emotion": s_emo,
                    "cloneStrength": s_cfg,
                    "consistencySeed": s_seed,
                    "pan": s_pan,
                    "referenceTimbre": s_timbre,
                }
                manifest_speakers.append(
                    {
                        "id": sid,
                        "name": sname,
                        "color": spk.get("color"),
                        "voiceMode": spk.get("voiceMode") or ("clone" if s_b64 else "design"),
                        "voiceProfileId": spk.get("voiceProfileId") or None,
                        "voiceDescription": s_desc or None,
                        "referenceFile": s_saved_file,
                        "referenceFilename": s_fname if s_saved_file else None,
                        "referenceMimeType": s_mime if s_saved_file else None,
                        "referenceText": s_ref_text or None,
                        "speed": s_speed,
                        "emotion": s_emo,
                        "cloneStrength": s_cfg,
                        "pan": s_pan,
                        "consistencySeed": s_seed,
                    }
                )
                id_hash = hashlib.sha256((s_data_url or s_desc or sname).encode("utf-8")).hexdigest()[:12]
                speakers_sig_parts.append(f"{sid}:{id_hash}:{s_speed}:{s_cfg}:{s_seed}")

            first_spk_id = manifest_speakers[0]["id"]
            consistency_seed = spk_runtime[first_spk_id]["consistencySeed"]
        else:
            single_timbre: List[float] = []
            if ref_bytes:
                try:
                    _ref_smp, _ref_sr = decode_wav_mono(ref_bytes)
                    single_timbre = compute_timbre_fingerprint(_ref_smp, _ref_sr)
                except Exception:
                    single_timbre = []
            spk_runtime["__single__"] = {
                "id": "__single__",
                "name": None,
                "refAudioB64": ref_audio_b64,
                "refExt": ref_ext,
                "refText": (ref_text or "").strip(),
                "voiceDescription": voice_desc,
                "speed": base_speed,
                "emotion": default_emotion,
                "cloneStrength": cfg_val,
                "consistencySeed": consistency_seed,
                "pan": 0.0,
                "referenceTimbre": single_timbre,
            }

        soft_max, hard_max = _resolve_chunk_limits()
        if speaker_mode == "multi":
            tagged_chunks = split_dialogue_script_into_chunks(
                script_to_speak,
                speakers=manifest_speakers,
                max_characters=soft_max,
                default_emotion=default_emotion,
                hard_max_characters=hard_max,
                unlabeled_mode=unlabeled_mode,
            )
            # Map any unmapped script speaker back to primary cast speaker safely
            default_sid = manifest_speakers[0]["id"]
            default_sname = manifest_speakers[0]["name"]
            for ch in tagged_chunks:
                if ch.get("speakerId") not in spk_runtime:
                    ch["speakerId"] = default_sid
                    ch["speakerName"] = default_sname
            for idx_c in range(len(tagged_chunks) - 1):
                tagged_chunks[idx_c]["isSpeakerSwitchAfter"] = (
                    tagged_chunks[idx_c].get("speakerId") != tagged_chunks[idx_c + 1].get("speakerId")
                )
        else:
            tagged_chunks = split_tagged_script_into_chunks(
                script_to_speak,
                max_characters=soft_max,
                default_emotion=default_emotion,
                hard_max_characters=hard_max,
            )

        if not tagged_chunks:
            raise RuntimeError("No speakable text chunks found in script.")
        total_chunks = len(tagged_chunks)

        speakers_sig = "|".join(speakers_sig_parts) if speaker_mode == "multi" else ""
        ckpt_key = _build_checkpoint_key(
            ref_data_url,
            voice_desc,
            tagged_chunks,
            consistency_seed,
            style_intensity,
            steps,
            denoise,
            normalize_txt,
            speakers_sig=speakers_sig,
        )
        ckpt_dir = CHECKPOINTS_DIR / ckpt_key
        ckpt_dir.mkdir(parents=True, exist_ok=True)
        ckpt_meta_path = ckpt_dir / "meta.json"
        ckpt_meta: Dict[str, Any] = {"chunkCount": total_chunks, "updatedAt": _local_iso_string(), "stats": {}}
        if ckpt_meta_path.exists():
            try:
                loaded_meta = json.loads(ckpt_meta_path.read_text(encoding="utf-8"))
                if loaded_meta.get("chunkCount") == total_chunks and isinstance(loaded_meta.get("stats"), dict):
                    ckpt_meta = loaded_meta
            except Exception:
                pass

        audio_filename = f"{_sanitize_project_segment(base_job.get('title') or 'Untitled', 'Untitled')}.wav"
        saved_chunks: List[Dict[str, Any]] = []
        stitch_inputs: List[Dict[str, Any]] = []
        neutral_baselines_by_spk: Dict[str, List[Dict[str, Any]]] = {}
        ref_f0_by_spk: Dict[str, float] = {}

        manifest: Dict[str, Any] = {
            "jobId": job_id,
            "audioFile": audio_filename,
            "checkpointKey": ckpt_key,
            "speakerMode": speaker_mode,
            "speakers": manifest_speakers if speaker_mode == "multi" else None,
            "unlabeledMode": unlabeled_mode if speaker_mode == "multi" else None,
            "stereoPan": stereo_pan,
            "speakerSwitchPauseMs": speaker_switch_pause_ms,
            "consistencySeed": consistency_seed,
            "cloneMode": clone_mode,
            "cloneStrength": cfg_val,
            "inferenceTimesteps": steps,
            "emotion": default_emotion,
            "styleIntensity": style_intensity,
            "speed": base_speed,
            "denoiseReference": denoise,
            "normalizeText": normalize_txt,
            "loudnessTarget": loudness_target,
            "voiceDescription": voice_desc or None,
            "referenceFile": saved_ref_file,
            "referenceFilename": ref_filename,
            "referenceMimeType": ref_mime,
            "referenceText": (ref_text or "").strip() or None,
            "chunks": saved_chunks,
            "updatedAt": _local_iso_string(),
        }

        last_msg = f"Preparing {total_chunks} audio segment{'' if total_chunks == 1 else 's'}."
        _save_job_record(
            {
                **base_job,
                "status": "generating",
                "completedChunks": 0,
                "totalChunks": total_chunks,
                "progressMessage": last_msg,
                "content": last_msg,
            }
        )

        for idx, ch in enumerate(tagged_chunks):
            if cancel_evt.is_set():
                raise InterruptedError("Generation stopped by user.")

            spk_key = str(ch.get("speakerId")) if speaker_mode == "multi" else "__single__"
            spk_ctx = spk_runtime.get(spk_key) or next(iter(spk_runtime.values()))
            spk_id_out = spk_ctx["id"] if speaker_mode == "multi" else None
            spk_name_out = spk_ctx["name"] if speaker_mode == "multi" else None
            spk_baselines = neutral_baselines_by_spk.setdefault(spk_key, [])
            spk_ref_timbre = spk_ctx["referenceTimbre"]
            spk_seed = int(spk_ctx["consistencySeed"])

            ckpt_wav_path = ckpt_dir / f"chunk-{idx:04d}.wav"
            take_file = _build_chunk_take_filename(idx, 1)
            chunk_emotion = normalize_voice_emotion(ch.get("emotion") or spk_ctx["emotion"])
            is_expressive = bool(ch.get("hasExplicitEmotion"))

            # 1. Resume from checkpoint cache if valid
            if _is_valid_checkpoint_wav(ckpt_wav_path):
                wav_bytes = ckpt_wav_path.read_bytes()
                _atomic_write_bytes(cdir / take_file, wav_bytes)
                cached_stat = ckpt_meta["stats"].get(str(idx))
                stats = cached_stat if isinstance(cached_stat, dict) else _take_stats(ch["text"], wav_bytes, 0.0)
                if chunk_emotion not in PACE_EXEMPT_EMOTIONS:
                    spk_baselines.append(stats)

                take_seed = int(stats.get("seed") or spk_seed)
                take_entry = {
                    "id": 1,
                    "file": take_file,
                    "text": ch["text"],
                    "emotion": chunk_emotion,
                    "speakerId": spk_id_out,
                    "speakerName": spk_name_out,
                    "seed": take_seed,
                    "seconds": round(float(stats["seconds"]), 3),
                    "charsPerSecond": round(float(stats["charsPerSecond"]), 2),
                    "medianF0Hz": round(float(stats.get("medianF0Hz") or 0.0), 1),
                    "activeRmsDbfs": round(float(stats["activeRmsDbfs"]), 2),
                    "clippedRatio": float(stats.get("clippedRatio") or 0.0),
                    "createdAt": _local_iso_string(),
                }
                chunk_entry = {
                    "index": idx,
                    "text": ch["text"],
                    "file": take_file,
                    "emotion": chunk_emotion,
                    "speakerId": spk_id_out,
                    "speakerName": spk_name_out,
                    "isSpeakerSwitchAfter": bool(ch.get("isSpeakerSwitchAfter")),
                    "pauseAfterMs": ch.get("pauseAfterMs"),
                    "speed": 1.0,
                    "seed": take_seed,
                    "takes": 1,
                    "activeTakeId": 1,
                    "takeHistory": [take_entry],
                    "seconds": take_entry["seconds"],
                    "charsPerSecond": take_entry["charsPerSecond"],
                    "medianF0Hz": take_entry["medianF0Hz"],
                    "activeRmsDbfs": take_entry["activeRmsDbfs"],
                    "clippedRatio": take_entry["clippedRatio"],
                }
                saved_chunks.append(chunk_entry)
                stitch_inputs.append(
                    {
                        "wav_bytes": wav_bytes,
                        "text": ch["text"],
                        "speed": 1.0,
                        "pauseAfterMs": ch.get("pauseAfterMs"),
                        "speakerId": spk_id_out,
                        "speakerName": spk_name_out,
                        "pan": spk_ctx["pan"],
                        "isSpeakerSwitchAfter": bool(ch.get("isSpeakerSwitchAfter")),
                    }
                )
                completed_count = idx + 1
                manifest["chunks"] = saved_chunks
                _write_chunk_manifest(job_id, manifest)
                last_msg = f"Resumed saved segment {completed_count} of {total_chunks}."
                _save_job_record(
                    {
                        **base_job,
                        "status": "generating",
                        "completedChunks": completed_count,
                        "totalChunks": total_chunks,
                        "progressMessage": last_msg,
                        "content": last_msg,
                    }
                )
                continue

            # 2. Synthesize segment with per-speaker consistency guard
            spk_suffix = f" ({spk_name_out})" if spk_name_out else ""
            emo_suffix = f" [{chunk_emotion}]" if chunk_emotion != "neutral" else ""
            last_msg = f"Generating segment {idx + 1} of {total_chunks}{spk_suffix}{emo_suffix}."
            _save_job_record(
                {
                    **base_job,
                    "status": "generating",
                    "completedChunks": completed_count,
                    "totalChunks": total_chunks,
                    "progressMessage": last_msg,
                    "content": last_msg,
                }
            )

            formatted_text, has_native_tag = format_text_with_voxcpm2_vocalizations(ch["text"])
            emotion_ctrl = build_emotion_control_prompt(chunk_emotion, spk_ctx["speed"], style_intensity)
            s_desc = spk_ctx["voiceDescription"]
            s_ref_b64 = spk_ctx["refAudioB64"]
            control_str = ", ".join(p for p in (s_desc, emotion_ctrl) if p) if (not s_ref_b64 and s_desc) else emotion_ctrl
            eff_normalize = False if has_native_tag else normalize_txt

            def _produce_take(attempt_idx: int) -> Tuple[bytes, Dict[str, Any], int]:
                if cancel_evt.is_set():
                    raise InterruptedError("Generation stopped by user.")
                t_seed = _alternate_take_seed(spk_seed, attempt_idx)
                eff_ref_text = (
                    spk_ctx["refText"]
                    if (s_ref_b64 and chunk_emotion == "neutral" and not has_native_tag)
                    else ""
                )
                eff_cfg = _effective_emotion_cfg(spk_ctx["cloneStrength"], chunk_emotion)
                w_bytes, meta = _invoke_synth(
                    text=formatted_text,
                    control=control_str,
                    ref_audio_b64=s_ref_b64,
                    ref_ext=spk_ctx["refExt"],
                    ref_text=eff_ref_text,
                    speed=1.0,
                    seed=t_seed,
                    cfg=eff_cfg,
                    steps=steps,
                    denoise=denoise,
                    normalize=eff_normalize,
                    cancel_event=cancel_evt,
                )
                rf0 = float(meta.get("reference_median_f0_hz") or 0.0)
                if rf0 > 0 and ref_f0_by_spk.get(spk_key, 0.0) <= 0:
                    ref_f0_by_spk[spk_key] = rf0
                f0 = float(meta.get("median_f0_hz") or meta.get("medianF0Hz") or 0.0)
                t_stats = _take_stats(ch["text"], w_bytes, f0)
                return w_bytes, t_stats, t_seed

            best_wav, best_stats, best_seed = _produce_take(0)
            cur_ref_f0 = ref_f0_by_spk.get(spk_key, 0.0)
            best_score = _consistency_score(
                best_stats, spk_baselines, is_expressive, cur_ref_f0, emotion=chunk_emotion, reference_timbre=spk_ref_timbre
            )
            max_retries = _outlier_max_retries(
                best_stats, spk_baselines, is_expressive, cur_ref_f0, emotion=chunk_emotion, reference_timbre=spk_ref_timbre
            )

            for attempt in range(1, max_retries + 1):
                if cancel_evt.is_set():
                    raise InterruptedError("Generation stopped by user.")
                cur_ref_f0 = ref_f0_by_spk.get(spk_key, 0.0)
                anchor_f0_log = _resolve_anchor_f0(spk_baselines, cur_ref_f0)
                print(
                    f"[delights-local] chunk #{idx + 1}{spk_suffix} consistency retry {attempt}/{max_retries} "
                    f"(emo={chunk_emotion} f0={best_stats['medianF0Hz']:.1f}Hz anchor={anchor_f0_log:.1f}Hz "
                    f"cps={best_stats['charsPerSecond']:.2f} rms={best_stats['activeRmsDbfs']:.1f}dB)",
                    flush=True,
                )
                cand_wav, cand_stats, cand_seed = _produce_take(attempt)
                cand_score = _consistency_score(
                    cand_stats, spk_baselines, is_expressive, ref_f0_by_spk.get(spk_key, 0.0), emotion=chunk_emotion, reference_timbre=spk_ref_timbre
                )
                if cand_score < best_score:
                    best_wav, best_stats, best_seed = cand_wav, cand_stats, cand_seed
                    best_score = cand_score
                    if not _is_consistency_outlier(
                        best_stats, spk_baselines, is_expressive, ref_f0_by_spk.get(spk_key, 0.0), emotion=chunk_emotion, reference_timbre=spk_ref_timbre
                    ):
                        break

            if chunk_emotion not in PACE_EXEMPT_EMOTIONS and not _is_severe_badcase(best_stats):
                spk_baselines.append(best_stats)

            _atomic_write_bytes(ckpt_wav_path, best_wav)
            ckpt_meta["stats"][str(idx)] = {**best_stats, "seed": best_seed}
            ckpt_meta["updatedAt"] = _local_iso_string()
            _atomic_write_text(ckpt_meta_path, json.dumps(ckpt_meta, ensure_ascii=False, indent=2))
            _atomic_write_bytes(cdir / take_file, best_wav)

            take_entry = {
                "id": 1,
                "file": take_file,
                "text": ch["text"],
                "emotion": chunk_emotion,
                "speakerId": spk_id_out,
                "speakerName": spk_name_out,
                "seed": best_seed,
                "seconds": round(float(best_stats["seconds"]), 3),
                "charsPerSecond": round(float(best_stats["charsPerSecond"]), 2),
                "medianF0Hz": round(float(best_stats["medianF0Hz"]), 1),
                "activeRmsDbfs": round(float(best_stats["activeRmsDbfs"]), 2),
                "clippedRatio": float(best_stats.get("clippedRatio") or 0.0),
                "createdAt": _local_iso_string(),
            }
            chunk_entry = {
                "index": idx,
                "text": ch["text"],
                "file": take_file,
                "emotion": chunk_emotion,
                "speakerId": spk_id_out,
                "speakerName": spk_name_out,
                "isSpeakerSwitchAfter": bool(ch.get("isSpeakerSwitchAfter")),
                "pauseAfterMs": ch.get("pauseAfterMs"),
                "speed": 1.0,
                "seed": best_seed,
                "takes": 1,
                "activeTakeId": 1,
                "takeHistory": [take_entry],
                "seconds": take_entry["seconds"],
                "charsPerSecond": take_entry["charsPerSecond"],
                "medianF0Hz": take_entry["medianF0Hz"],
                "activeRmsDbfs": take_entry["activeRmsDbfs"],
                "clippedRatio": take_entry["clippedRatio"],
            }
            saved_chunks.append(chunk_entry)
            stitch_inputs.append(
                {
                    "wav_bytes": best_wav,
                    "text": ch["text"],
                    "speed": 1.0,
                    "pauseAfterMs": ch.get("pauseAfterMs"),
                    "speakerId": spk_id_out,
                    "speakerName": spk_name_out,
                    "pan": spk_ctx["pan"],
                    "isSpeakerSwitchAfter": bool(ch.get("isSpeakerSwitchAfter")),
                }
            )
            completed_count = idx + 1
            manifest["chunks"] = saved_chunks
            _write_chunk_manifest(job_id, manifest)

            last_msg = f"Generated segment {completed_count} of {total_chunks}{spk_suffix}."
            _save_job_record(
                {
                    **base_job,
                    "status": "generating",
                    "completedChunks": completed_count,
                    "totalChunks": total_chunks,
                    "progressMessage": last_msg,
                    "content": last_msg,
                }
            )

        if cancel_evt.is_set():
            raise InterruptedError("Generation stopped by user.")

        last_msg = "Mastering and stitching final audio..."
        _save_job_record(
            {
                **base_job,
                "status": "generating",
                "completedChunks": completed_count,
                "totalChunks": total_chunks,
                "progressMessage": last_msg,
                "content": last_msg,
            }
        )

        mastered_wav, raw_wav, timings = stitch_and_master_chunks(
            stitch_inputs,
            loudness_target=loudness_target,
            stereo_pan=stereo_pan,
            speaker_switch_pause_ms=speaker_switch_pause_ms,
        )
        _atomic_write_bytes(_safe_inside(pdir, audio_filename), mastered_wav)
        _atomic_write_bytes(_studio_dir(pdir) / "raw.wav", raw_wav)

        for entry, t in zip(saved_chunks, timings):
            entry["masteredSeconds"] = t["masteredSeconds"]
            entry["masteredStartMs"] = t.get("masteredStartMs")
            entry["masteredEndMs"] = t.get("masteredEndMs")
            entry["actualPauseAfterMs"] = t["actualPauseAfterMs"]

        manifest["chunks"] = saved_chunks
        _write_chunk_manifest(job_id, manifest)

        shutil.rmtree(ckpt_dir, ignore_errors=True)

        _save_job_record(
            {
                **base_job,
                "status": "completed",
                "completedChunks": total_chunks,
                "totalChunks": total_chunks,
                "progressMessage": "Audio generation completed.",
                "audioFile": audio_filename,
                "rawAudioFile": "raw.wav",
                "error": None,
                "content": f"Generated voice metadata.\n\nProvider: voxcpm2\nFormat: wav\nAudio file: {audio_filename}",
            }
        )
    except InterruptedError:
        _save_job_record(
            {
                **base_job,
                "status": "failed",
                "completedChunks": completed_count,
                "totalChunks": total_chunks,
                "progressMessage": "Stopped cleanly. Completed segments are cached for resume.",
                "error": "Stopped by user. Completed segments are saved — click Generate again with the same script to resume.",
                "content": "Generation stopped by user. Completed segments remain cached for checkpoint resume.",
            }
        )
    except Exception as exc:
        _save_job_record(
            {
                **base_job,
                "status": "failed",
                "completedChunks": completed_count,
                "totalChunks": total_chunks,
                "progressMessage": last_msg,
                "error": str(exc),
                "content": f"Generation failed: {exc}",
            }
        )
    finally:
        ACTIVE_GENERATION_JOBS.discard(job_id)
        _CANCEL_EVENTS.pop(job_id, None)


# --- API Endpoints ---


@router.post("/api/generate")
def api_generate(payload: GenerateRequestPayload):
    if ACTIVE_GENERATION_JOBS:
        raise HTTPException(
            status_code=409,
            detail="Another voice generation is already running. Please wait for it to finish first.",
        )

    raw_script = (payload.script or "").strip()
    if len(raw_script) < 10 or len(raw_script) > MAX_SCRIPT_CHARACTERS:
        raise HTTPException(status_code=400, detail="Script must be between 10 and 100,000 characters.")

    spoken_script = strip_inline_emotion_tags(raw_script)
    if len(spoken_script) < 10:
        raise HTTPException(
            status_code=400,
            detail="Spoken script (excluding emotion and pause tags) must be at least 10 characters.",
        )

    is_multi = (payload.speakerMode or "single").strip().lower() == "multi"
    is_burmese = _detect_script_language_code(spoken_script) == "my"

    ref_audio_obj = payload.referenceAudio
    ref_text = (payload.referenceText or "").strip()
    quality_report = payload.referenceQualityReport
    voice_desc = (payload.voiceDescription or "").strip()

    resolved_speakers: Optional[List[Dict[str, Any]]] = None
    job_speakers_summary: Optional[List[Dict[str, Any]]] = None

    if is_multi:
        raw_speakers = payload.speakers or []
        if not raw_speakers:
            raise HTTPException(status_code=400, detail="Add at least one speaker in Multi-Speaker Cast before generating.")
        resolved_speakers = []
        job_speakers_summary = []
        seen_ids = set()
        for spk_idx, sp in enumerate(raw_speakers):
            sname = (sp.name or "").strip()
            if not sname:
                raise HTTPException(status_code=400, detail=f"Speaker #{spk_idx + 1} must have a name.")
            sid = (sp.id or "").strip() or f"spk_{spk_idx + 1}"
            if sid in seen_ids:
                sid = f"{sid}_{spk_idx + 1}"
            seen_ids.add(sid)

            s_ref_obj = sp.referenceAudio
            s_ref_text = (sp.referenceText or "").strip()
            s_desc = (sp.voiceDescription or "").strip()
            s_prof_id = (sp.voiceProfileId or "").strip() or None
            s_quality = None

            if s_prof_id:
                prof = get_voice_profile_with_audio(s_prof_id)
                if not prof:
                    raise HTTPException(status_code=404, detail=f"Voice profile for speaker '{sname}' was not found.")
                if not s_ref_obj and prof.get("referenceAudio"):
                    s_ref_obj = prof["referenceAudio"]
                if not s_ref_text and prof.get("referenceText"):
                    s_ref_text = str(prof["referenceText"]).strip()
                if prof.get("qualityReport"):
                    s_quality = prof["qualityReport"]

            if not s_ref_obj and not s_desc:
                raise HTTPException(
                    status_code=400,
                    detail=f"Speaker '{sname}' needs a Voice Profile, reference audio clip, or Voice Design description.",
                )
            if is_burmese and isinstance(s_quality, dict) and s_quality.get("status") == "block":
                raise HTTPException(
                    status_code=400,
                    detail=f"Reference audio quality for speaker '{sname}' is blocked. Choose a cleaner sample.",
                )

            s_data_url = None
            s_b64 = None
            s_mime = None
            s_fname = None
            s_bytes = None
            if isinstance(s_ref_obj, dict) and s_ref_obj.get("dataUrl"):
                s_data_url = str(s_ref_obj["dataUrl"])
                s_mime, s_b64, s_bytes = _decode_data_url_b64(s_data_url)
                s_fname = str(s_ref_obj.get("filename") or "reference.wav")

            s_speed = clamp_chunk_speed(sp.speed if sp.speed is not None else payload.speed)
            s_emo = normalize_voice_emotion(sp.emotion or payload.emotion)
            s_cfg = max(1.0, min(3.0, float(sp.cloneStrength if sp.cloneStrength is not None else (payload.cloneStrength or 2.0))))
            s_pan = max(-0.5, min(0.5, float(sp.pan or 0.0)))
            s_vmode = "design" if (sp.voiceMode == "design" and not s_b64) else "clone"

            resolved_speakers.append(
                {
                    "id": sid,
                    "name": sname,
                    "color": sp.color,
                    "voiceMode": s_vmode,
                    "voiceProfileId": s_prof_id,
                    "voiceDescription": s_desc,
                    "referenceText": s_ref_text,
                    "refDataUrl": s_data_url,
                    "refAudioB64": s_b64,
                    "refMime": s_mime,
                    "refFilename": s_fname,
                    "refBytes": s_bytes,
                    "speed": s_speed,
                    "emotion": s_emo,
                    "cloneStrength": s_cfg,
                    "pan": s_pan,
                }
            )
            job_speakers_summary.append(
                {
                    "id": sid,
                    "name": sname,
                    "color": sp.color,
                    "voiceMode": s_vmode,
                    "voiceProfileId": s_prof_id,
                    "voiceDescription": s_desc or None,
                    "speed": s_speed,
                    "emotion": s_emo,
                    "cloneStrength": s_cfg,
                    "pan": s_pan,
                }
            )
    else:
        if payload.voiceProfileId:
            prof = get_voice_profile_with_audio(payload.voiceProfileId)
            if not prof:
                raise HTTPException(status_code=404, detail="Selected voice profile was not found.")
            if not ref_audio_obj and prof.get("referenceAudio"):
                ref_audio_obj = prof["referenceAudio"]
            if not ref_text and prof.get("referenceText"):
                ref_text = str(prof["referenceText"]).strip()
            if not quality_report and prof.get("qualityReport"):
                quality_report = prof["qualityReport"]

        if not ref_audio_obj and not voice_desc:
            raise HTTPException(
                status_code=400,
                detail="Add a reference clip to clone, or a voice description to design a new voice.",
            )

        if is_burmese and isinstance(quality_report, dict) and quality_report.get("status") == "block":
            raise HTTPException(
                status_code=400,
                detail="Reference audio quality is blocked. Upload a cleaner voice sample.",
            )

    script_to_speak = raw_script
    normalized_script_for_project: Optional[str] = None
    normalization_changes = 0
    lexicon_rev = payload.lexiconRevision

    if is_burmese:
        lex = read_burmese_lexicon()
        norm = normalize_burmese_text(raw_script, lex.get("entries", []), lex.get("revision", "builtin"))
        if (
            not payload.normalizationApproved
            or not payload.approvedNormalizedScript
            or payload.lexiconRevision != lex.get("revision")
        ):
            raise HTTPException(
                status_code=400,
                detail="Burmese pronunciation preview changed. Review and approve it before generation.",
            )
        script_to_speak = payload.approvedNormalizedScript.strip()
        normalized_script_for_project = script_to_speak
        normalization_changes = len(norm.get("changes", []))
        lexicon_rev = lex.get("revision")

    ref_data_url: Optional[str] = None
    ref_audio_b64: Optional[str] = None
    ref_mime: Optional[str] = None
    ref_filename: Optional[str] = None
    ref_bytes: Optional[bytes] = None
    if not is_multi and isinstance(ref_audio_obj, dict) and ref_audio_obj.get("dataUrl"):
        ref_data_url = str(ref_audio_obj["dataUrl"])
        ref_mime, ref_audio_b64, ref_bytes = _decode_data_url_b64(ref_data_url)
        ref_filename = str(ref_audio_obj.get("filename") or "reference.wav")

    title = (payload.title or "").strip()[:100] or "Untitled"

    recent_jobs = _list_jobs(10)
    resumable = next(
        (
            item
            for item in recent_jobs
            if item.get("status") == "failed"
            and (item.get("title") or "Untitled").strip() == title
            and item.get("projectFolder")
            and _find_project_dir(item["id"])
        ),
        None,
    )

    if resumable:
        job_id = resumable["id"]
        script_id = resumable.get("scriptId") or f"script_{_id_stamp()}"
        created_at = resumable.get("createdAt") or _local_iso_string()
        pdir = _find_project_dir(job_id)
        folder_name = pdir.name
    else:
        job_id = f"job_{_id_stamp()}"
        script_id = f"script_{_id_stamp()}"
        created_at = _local_iso_string()
        folder_name, pdir = _allocate_project_dir(job_id, title, created_at)

    base_job: Dict[str, Any] = {
        "id": job_id,
        "scriptId": script_id,
        "title": title,
        "projectFolder": folder_name,
        "provider": "voxcpm2",
        "format": "wav",
        "speakerMode": "multi" if is_multi else "single",
        "speakers": job_speakers_summary,
        "unlabeledMode": ("main" if payload.unlabeledMode == "main" else "continue") if is_multi else None,
        "stereoPan": bool(payload.stereoPan) if is_multi else False,
        "speakerSwitchPauseMs": max(80, min(2000, int(payload.speakerSwitchPauseMs or 260))) if is_multi else None,
        "speed": clamp_chunk_speed(payload.speed),
        "emotion": normalize_voice_emotion(payload.emotion),
        "styleIntensity": normalize_style_intensity(payload.styleIntensity),
        "cloneMode": "balanced" if payload.cloneMode == "balanced" else "high_fidelity",
        "cloneStrength": max(1.0, min(3.0, float(payload.cloneStrength or 2.0))),
        "inferenceTimesteps": max(4, min(50, int(payload.inferenceTimesteps or 20))),
        "denoiseReference": bool(payload.denoiseReference),
        "normalizeText": True if payload.normalizeText is None else bool(payload.normalizeText),
        "voiceDescription": voice_desc or None,
        "loudnessTarget": payload.loudnessTarget if payload.loudnessTarget in ("raw", "youtube", "podcast") else "youtube",
        "voiceProfileId": (None if is_multi else (payload.voiceProfileId or None)),
        "lexiconRevision": lexicon_rev,
        "normalizationChanges": normalization_changes,
        "referenceQualityScore": (quality_report or {}).get("score") if isinstance(quality_report, dict) else None,
        "referenceTranscriptUsed": False,
        "createdAt": created_at,
    }

    ACTIVE_GENERATION_JOBS.add(job_id)
    cancel_evt = threading.Event()
    _CANCEL_EVENTS[job_id] = cancel_evt

    try:
        _save_job_record(
            {
                **base_job,
                "status": "generating",
                "completedChunks": 0,
                "totalChunks": 0,
                "progressMessage": "Preparing audio generation.",
                "content": "Generation is in progress.",
            }
        )
        _save_project_script_file(pdir, title, raw_script, normalized_script_for_project, created_at)
    except Exception:
        ACTIVE_GENERATION_JOBS.discard(job_id)
        _CANCEL_EVENTS.pop(job_id, None)
        raise

    threading.Thread(
        target=_run_generation_worker,
        args=(
            base_job,
            script_to_speak,
            ref_data_url,
            ref_audio_b64,
            ref_mime,
            ref_filename,
            ref_bytes,
            ref_text,
            cancel_evt,
            resolved_speakers,
        ),
        name=f"gen-{job_id}",
        daemon=True,
    ).start()

    return JSONResponse(
        status_code=202,
        content={
            "jobId": job_id,
            "scriptId": script_id,
            "status": "generating",
            "provider": "voxcpm2",
            "format": "wav",
            "createdAt": created_at,
        },
    )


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


# --- Chunks, Take Switch, Speed, Pause, Regenerate ---


@router.get("/api/history/{job_id}/chunks")
def api_history_chunks(job_id: str):
    manifest = _read_chunk_manifest(job_id)
    if not manifest:
        return {"available": False, "chunks": []}
    return {
        "available": True,
        "jobId": manifest.get("jobId", job_id),
        "audioFile": manifest.get("audioFile"),
        "updatedAt": manifest.get("updatedAt"),
        "speakerMode": manifest.get("speakerMode") or "single",
        "speakers": manifest.get("speakers") or [],
        "stereoPan": bool(manifest.get("stereoPan", False)),
        "speakerSwitchPauseMs": manifest.get("speakerSwitchPauseMs") or 260,
        "chunks": manifest.get("chunks", []),
    }


@router.get("/api/history/{job_id}/chunks/{chunk_index}")
def api_chunk_audio(
    job_id: str,
    chunk_index: int,
    takeId: Optional[int] = Query(default=None),
    speed: Optional[float] = Query(default=None),
):
    if chunk_index < 0:
        raise HTTPException(status_code=400, detail="Invalid chunk index.")
    manifest = _read_chunk_manifest(job_id)
    chunks = (manifest or {}).get("chunks") or []
    if not manifest or chunk_index >= len(chunks):
        raise HTTPException(status_code=404, detail="Chunk audio not found.")

    entry = chunks[chunk_index]
    target_file = entry["file"]
    eff_speed = clamp_chunk_speed(entry.get("speed"))

    if takeId is not None:
        if takeId <= 0:
            raise HTTPException(status_code=400, detail="Invalid takeId.")
        matched = next((t for t in entry.get("takeHistory", []) if t.get("id") == takeId), None)
        if not matched:
            raise HTTPException(status_code=404, detail=f"Take #{takeId} not found.")
        target_file = matched["file"]
        eff_speed = 1.0

    if speed is not None:
        eff_speed = clamp_chunk_speed(speed)

    wav_path = _resolve_chunk_wav_path(job_id, target_file)
    if not wav_path.exists():
        raise HTTPException(status_code=404, detail="Chunk WAV file missing.")

    data = wav_path.read_bytes()
    if abs(eff_speed - 1.0) >= 0.005:
        data = time_stretch_wav_bytes(data, eff_speed)

    return Response(
        content=data,
        media_type="audio/wav",
        headers={
            "Content-Length": str(len(data)),
            "Cache-Control": "no-store",
        },
    )


class PatchChunkPayload(BaseModel):
    takeId: Optional[int] = None
    speed: Optional[float] = None
    pauseAfterMs: Optional[Any] = None


@router.patch("/api/history/{job_id}/chunks/{chunk_index}")
def api_patch_chunk(job_id: str, chunk_index: int, payload: PatchChunkPayload):
    if chunk_index < 0:
        raise HTTPException(status_code=400, detail="Invalid chunk index.")
    manifest = _read_chunk_manifest(job_id)
    chunks = (manifest or {}).get("chunks") or []
    if not manifest or chunk_index >= len(chunks):
        raise HTTPException(status_code=404, detail="Chunk not found.")

    entry = chunks[chunk_index]

    if "pauseAfterMs" in payload.model_fields_set:
        raw_p = payload.pauseAfterMs
        if raw_p is None or raw_p == "":
            entry["pauseAfterMs"] = None
        else:
            val = _to_float(raw_p, -9999.0)
            if val < -400 or val > 5000:
                raise HTTPException(status_code=400, detail="Pause must be between -400ms (overlap) and 5000ms (or Auto).")
            entry["pauseAfterMs"] = round(val) if round(val) != 0 else None
    elif payload.speed is not None:
        if payload.speed < MIN_CHUNK_SPEED or payload.speed > MAX_CHUNK_SPEED:
            raise HTTPException(
                status_code=400,
                detail=f"Speed must be between {MIN_CHUNK_SPEED:.2f}x and {MAX_CHUNK_SPEED:.2f}x.",
            )
        next_speed = clamp_chunk_speed(payload.speed)
        active_take = next((t for t in entry.get("takeHistory", []) if t.get("id") == entry.get("activeTakeId")), None)
        base_sec = float(active_take["seconds"]) if active_take else float(entry.get("seconds", 0)) * clamp_chunk_speed(entry.get("speed"))
        base_cps = float(active_take["charsPerSecond"]) if active_take else float(entry.get("charsPerSecond", 0)) / clamp_chunk_speed(entry.get("speed"))
        entry["speed"] = next_speed
        entry["seconds"] = base_sec if abs(next_speed - 1.0) < 0.005 else round(base_sec / next_speed, 3)
        entry["charsPerSecond"] = base_cps if abs(next_speed - 1.0) < 0.005 else round(base_cps * next_speed, 2)
    elif payload.takeId is not None:
        if payload.takeId <= 0:
            raise HTTPException(status_code=400, detail="A valid takeId or speed is required.")
        selected = next((t for t in entry.get("takeHistory", []) if t.get("id") == payload.takeId), None)
        if not selected:
            raise HTTPException(status_code=404, detail=f"Take #{payload.takeId} not found.")
        entry["activeTakeId"] = selected["id"]
        entry["file"] = selected["file"]
        entry["text"] = selected["text"]
        entry["emotion"] = selected["emotion"]
        if selected.get("speakerId"):
            entry["speakerId"] = selected["speakerId"]
        if selected.get("speakerName"):
            entry["speakerName"] = selected["speakerName"]
        entry["vocalizations"] = selected.get("vocalizations")
        entry["trailingVocalizations"] = selected.get("trailingVocalizations")
        entry["speed"] = 1.0
        entry["seed"] = selected["seed"]
        entry["seconds"] = selected["seconds"]
        entry["charsPerSecond"] = selected["charsPerSecond"]
        entry["medianF0Hz"] = selected["medianF0Hz"]
        entry["activeRmsDbfs"] = selected["activeRmsDbfs"]
    else:
        raise HTTPException(status_code=400, detail="A valid takeId, speed, or pauseAfterMs is required.")

    _restitch_project_from_manifest(job_id, manifest)
    return {
        "ok": True,
        "jobId": job_id,
        "audioFile": manifest.get("audioFile"),
        "updatedAt": manifest.get("updatedAt"),
        "chunk": entry,
        "chunks": manifest["chunks"],
    }


def _parse_inline_pause_segments(input_text: str) -> Tuple[bool, int, List[Dict[str, Any]], str]:
    has_inline = False
    leading_ms = 0
    segments: List[Dict[str, Any]] = []
    last_idx = 0

    for m in INLINE_CHUNK_PAUSE_RE.finditer(input_text):
        has_inline = True
        before = input_text[last_idx : m.start()].strip()
        if before:
            segments.append({"text": before, "pauseAfterMs": 0})
        raw_amt = _to_float(m.group(1), 0.6) if m.group(1) else 0.6
        unit = (m.group(2) or "s").lower()
        ms = round(min(5000.0, max(100.0, raw_amt if unit == "ms" else raw_amt * 1000.0)))
        if not segments:
            leading_ms = min(5000, leading_ms + ms)
        else:
            segments[-1]["pauseAfterMs"] = min(5000, segments[-1]["pauseAfterMs"] + ms)
        last_idx = m.end()

    tail = input_text[last_idx:].strip()
    if tail:
        segments.append({"text": tail, "pauseAfterMs": 0})

    spoken_only = " ".join(s["text"] for s in segments).strip()
    return has_inline, leading_ms, segments, spoken_only


class RegenerateChunkPayload(BaseModel):
    text: Optional[str] = None
    emotion: Optional[str] = None
    vocalizations: Optional[List[str]] = None
    speakerId: Optional[str] = None
    seedOffset: Optional[int] = 1
    skipRestitch: Optional[bool] = False


@router.post("/api/history/{job_id}/chunks/{chunk_index}/regenerate")
def api_regenerate_chunk(job_id: str, chunk_index: int, payload: Optional[RegenerateChunkPayload] = None):
    if chunk_index < 0:
        raise HTTPException(status_code=400, detail="Invalid chunk index.")
    manifest = _read_chunk_manifest(job_id)
    chunks = (manifest or {}).get("chunks") or []
    if not manifest or chunk_index >= len(chunks):
        raise HTTPException(status_code=404, detail="Chunk manifest not found.")

    body = payload or RegenerateChunkPayload()
    entry = chunks[chunk_index]
    next_text = (body.text.strip() if isinstance(body.text, str) and body.text.strip() else entry.get("text", "")).strip()
    if not next_text or len(next_text) > 1000:
        raise HTTPException(status_code=400, detail="Segment text must be between 1 and 1,000 characters.")

    next_emotion = normalize_voice_emotion(body.emotion or entry.get("emotion") or manifest.get("emotion"))
    valid_vocs = [v for item in (body.vocalizations or []) if (v := parse_voice_vocalization(item))][:3]
    seed_offset = max(1, min(100, int(body.seedOffset or 1)))
    next_take_id = max([int(entry.get("takes", 1))] + [int(t.get("id", 1)) for t in entry.get("takeHistory", [])]) + 1
    target_speaker_id = (body.speakerId or entry.get("speakerId") or None)
    spk_voice = _resolve_speaker_voice_for_manifest(job_id, manifest, target_speaker_id)
    next_seed = _alternate_take_seed(int(spk_voice["consistencySeed"]), next_take_id + seed_offset - 1)

    ref_audio_b64 = spk_voice["refAudioB64"]
    ref_ext = spk_voice["refExt"]
    base_speed = spk_voice["speed"]
    emotion_ctrl = build_emotion_control_prompt(next_emotion, base_speed, manifest.get("styleIntensity") or "subtle")
    voice_desc = spk_voice["voiceDescription"]
    control_str = ", ".join(p for p in (voice_desc, emotion_ctrl) if p) if (not ref_audio_b64 and voice_desc) else emotion_ctrl

    has_inline_pause, leading_ms, sub_segments, spoken_only_text = _parse_inline_pause_segments(next_text)
    if has_inline_pause and not sub_segments:
        raise HTTPException(status_code=400, detail="Segment must include spoken text in addition to [pause ...] tags.")
    if not has_inline_pause:
        sub_segments = [{"text": next_text, "pauseAfterMs": 0}]

    import numpy as np

    sub_wavs: List[bytes] = []
    sub_f0s: List[float] = []
    for sub_idx, seg in enumerate(sub_segments):
        lead_v = valid_vocs if sub_idx == 0 else []
        formatted_text, has_native_tag = format_text_with_voxcpm2_vocalizations(seg["text"], leading_vocalizations=lead_v)
        eff_norm = False if has_native_tag else bool(manifest.get("normalizeText", True))
        sub_seed = next_seed + sub_idx if next_seed > 0 else 0
        eff_ref_text = (
            spk_voice["refText"]
            if (ref_audio_b64 and next_emotion == "neutral" and not has_native_tag)
            else ""
        )
        eff_cfg = _effective_emotion_cfg(float(spk_voice["cloneStrength"]), next_emotion)
        w_bytes, meta = _invoke_synth(
            text=formatted_text,
            control=control_str,
            ref_audio_b64=ref_audio_b64,
            ref_ext=ref_ext,
            ref_text=eff_ref_text,
            speed=1.0,
            seed=sub_seed,
            cfg=eff_cfg,
            steps=int(manifest.get("inferenceTimesteps") or 20),
            denoise=bool(manifest.get("denoiseReference", False)),
            normalize=eff_norm,
        )
        sub_wavs.append(w_bytes)
        f0 = float(meta.get("median_f0_hz") or meta.get("medianF0Hz") or 0.0)
        if f0 > 0:
            sub_f0s.append(f0)

    if len(sub_wavs) == 1 and leading_ms == 0 and sub_segments[0]["pauseAfterMs"] == 0:
        wav_bytes = sub_wavs[0]
        median_f0 = sub_f0s[0] if sub_f0s else 0.0
    else:
        pieces = []
        sr_out = 48000
        for s_idx, wb in enumerate(sub_wavs):
            samples, sr_out = decode_wav_mono(wb)
            if s_idx == 0 and leading_ms > 0:
                pieces.append(np.zeros(int(round(sr_out * leading_ms / 1000.0)), dtype=np.float32))
            pieces.append(samples)
            p_ms = int(sub_segments[s_idx]["pauseAfterMs"] or 0)
            if p_ms > 0:
                pieces.append(np.zeros(int(round(sr_out * p_ms / 1000.0)), dtype=np.float32))
        wav_bytes = encode_pcm24_wav(np.concatenate(pieces), sr_out)
        median_f0 = (sum(sub_f0s) / len(sub_f0s)) if sub_f0s else 0.0

    take_file = _allocate_chunk_take_filename(job_id, chunk_index, next_take_id, manifest)
    _atomic_write_bytes(_resolve_chunk_wav_path(job_id, take_file), wav_bytes)

    stats = _take_stats(spoken_only_text if has_inline_pause else next_text, wav_bytes, median_f0)
    take_entry: Dict[str, Any] = {
        "id": next_take_id,
        "file": take_file,
        "text": next_text,
        "emotion": next_emotion,
        "speakerId": spk_voice.get("speakerId"),
        "speakerName": spk_voice.get("speakerName"),
        "vocalizations": valid_vocs or None,
        "seed": next_seed,
        "seconds": round(float(stats["seconds"]), 3),
        "charsPerSecond": round(float(stats["charsPerSecond"]), 2),
        "medianF0Hz": round(float(stats["medianF0Hz"]), 1),
        "activeRmsDbfs": round(float(stats["activeRmsDbfs"]), 2),
        "clippedRatio": float(stats.get("clippedRatio") or 0.0),
        "createdAt": _local_iso_string(),
    }

    entry.setdefault("takeHistory", []).append(take_entry)
    entry["takes"] = next_take_id
    entry["activeTakeId"] = next_take_id
    entry["file"] = take_file
    entry["text"] = next_text
    entry["emotion"] = next_emotion
    if spk_voice.get("speakerId"):
        entry["speakerId"] = spk_voice["speakerId"]
    if spk_voice.get("speakerName"):
        entry["speakerName"] = spk_voice["speakerName"]
    entry["vocalizations"] = valid_vocs or None
    entry["speed"] = 1.0
    entry["seed"] = next_seed
    entry["seconds"] = take_entry["seconds"]
    entry["charsPerSecond"] = take_entry["charsPerSecond"]
    entry["medianF0Hz"] = take_entry["medianF0Hz"]
    entry["activeRmsDbfs"] = take_entry["activeRmsDbfs"]
    entry["clippedRatio"] = take_entry["clippedRatio"]

    _prune_chunk_takes(job_id, entry)
    if body.skipRestitch:
        _write_chunk_manifest(job_id, manifest)
    else:
        _restitch_project_from_manifest(job_id, manifest)

    return {
        "ok": True,
        "jobId": job_id,
        "audioFile": manifest.get("audioFile"),
        "updatedAt": manifest.get("updatedAt"),
        "chunk": entry,
        "chunks": manifest["chunks"],
    }


def _synthesize_manifest_segment(
    job_id: str,
    manifest: Dict[str, Any],
    chunk_index: int,
    text: str,
    emotion: str,
    vocalizations: List[str],
    seed: int,
    pause_after_ms: Optional[int] = None,
    speaker_id: Optional[str] = None,
) -> Dict[str, Any]:
    spk_voice = _resolve_speaker_voice_for_manifest(job_id, manifest, speaker_id)
    ref_audio_b64 = spk_voice["refAudioB64"]
    ref_ext = spk_voice["refExt"]
    base_speed = spk_voice["speed"]
    norm_emotion = normalize_voice_emotion(emotion)
    emotion_ctrl = build_emotion_control_prompt(norm_emotion, base_speed, manifest.get("styleIntensity") or "subtle")
    voice_desc = spk_voice["voiceDescription"]
    control_str = ", ".join(p for p in (voice_desc, emotion_ctrl) if p) if (not ref_audio_b64 and voice_desc) else emotion_ctrl

    has_inline_pause, leading_ms, sub_segments, spoken_only_text = _parse_inline_pause_segments(text)
    if has_inline_pause and not sub_segments:
        raise HTTPException(status_code=400, detail="Segment must include spoken text in addition to [pause ...] tags.")
    if not has_inline_pause:
        sub_segments = [{"text": text, "pauseAfterMs": 0}]

    import numpy as np

    sub_wavs: List[bytes] = []
    sub_f0s: List[float] = []
    for sub_idx, seg in enumerate(sub_segments):
        lead_v = vocalizations if sub_idx == 0 else []
        formatted_text, has_native_tag = format_text_with_voxcpm2_vocalizations(seg["text"], leading_vocalizations=lead_v)
        eff_norm = False if has_native_tag else bool(manifest.get("normalizeText", True))
        eff_ref_text = (
            spk_voice["refText"]
            if (ref_audio_b64 and norm_emotion == "neutral" and not has_native_tag)
            else ""
        )
        eff_cfg = _effective_emotion_cfg(float(spk_voice["cloneStrength"]), norm_emotion)
        sub_seed = seed + sub_idx if seed > 0 else 0
        w_bytes, meta = _invoke_synth(
            text=formatted_text,
            control=control_str,
            ref_audio_b64=ref_audio_b64,
            ref_ext=ref_ext,
            ref_text=eff_ref_text,
            speed=1.0,
            seed=sub_seed,
            cfg=eff_cfg,
            steps=int(manifest.get("inferenceTimesteps") or 20),
            denoise=bool(manifest.get("denoiseReference", False)),
            normalize=eff_norm,
        )
        sub_wavs.append(w_bytes)
        f0 = float(meta.get("median_f0_hz") or meta.get("medianF0Hz") or 0.0)
        if f0 > 0:
            sub_f0s.append(f0)

    if len(sub_wavs) == 1 and leading_ms == 0 and sub_segments[0]["pauseAfterMs"] == 0:
        wav_bytes = sub_wavs[0]
        median_f0 = sub_f0s[0] if sub_f0s else 0.0
    else:
        pieces = []
        sr_out = 48000
        for s_idx, wb in enumerate(sub_wavs):
            samples, sr_out = decode_wav_mono(wb)
            if s_idx == 0 and leading_ms > 0:
                pieces.append(np.zeros(int(round(sr_out * leading_ms / 1000.0)), dtype=np.float32))
            pieces.append(samples)
            p_ms = int(sub_segments[s_idx]["pauseAfterMs"] or 0)
            if p_ms > 0:
                pieces.append(np.zeros(int(round(sr_out * p_ms / 1000.0)), dtype=np.float32))
        wav_bytes = encode_pcm24_wav(np.concatenate(pieces), sr_out)
        median_f0 = (sum(sub_f0s) / len(sub_f0s)) if sub_f0s else 0.0

    take_file = _allocate_chunk_take_filename(job_id, chunk_index, 1, manifest)
    _atomic_write_bytes(_resolve_chunk_wav_path(job_id, take_file), wav_bytes)
    stats = _take_stats(spoken_only_text if has_inline_pause else text, wav_bytes, median_f0)

    take_entry: Dict[str, Any] = {
        "id": 1,
        "file": take_file,
        "text": text,
        "emotion": norm_emotion,
        "speakerId": spk_voice.get("speakerId"),
        "speakerName": spk_voice.get("speakerName"),
        "vocalizations": vocalizations or None,
        "seed": seed,
        "seconds": round(float(stats["seconds"]), 3),
        "charsPerSecond": round(float(stats["charsPerSecond"]), 2),
        "medianF0Hz": round(float(stats["medianF0Hz"]), 1),
        "activeRmsDbfs": round(float(stats["activeRmsDbfs"]), 2),
        "clippedRatio": float(stats.get("clippedRatio") or 0.0),
        "createdAt": _local_iso_string(),
    }
    return {
        "index": chunk_index,
        "text": text,
        "file": take_file,
        "emotion": norm_emotion,
        "speakerId": spk_voice.get("speakerId"),
        "speakerName": spk_voice.get("speakerName"),
        "vocalizations": vocalizations or None,
        "pauseAfterMs": pause_after_ms,
        "speed": 1.0,
        "seed": seed,
        "takes": 1,
        "activeTakeId": 1,
        "takeHistory": [take_entry],
        "seconds": take_entry["seconds"],
        "charsPerSecond": take_entry["charsPerSecond"],
        "medianF0Hz": take_entry["medianF0Hz"],
        "activeRmsDbfs": take_entry["activeRmsDbfs"],
        "clippedRatio": take_entry["clippedRatio"],
    }


def _sync_job_chunk_counts(job_id: str, count: int) -> None:
    job = _get_job(job_id)
    if job:
        _save_job_record({**job, "totalChunks": count, "completedChunks": count if job.get("status") == "completed" else min(int(job.get("completedChunks") or 0), count)})


class SplitChunkPayload(BaseModel):
    leftText: str
    rightText: str
    emotion: Optional[str] = None
    vocalizations: Optional[List[str]] = None


@router.post("/api/history/{job_id}/chunks/{chunk_index}/split")
def api_split_chunk(job_id: str, chunk_index: int, payload: SplitChunkPayload):
    if chunk_index < 0:
        raise HTTPException(status_code=400, detail="Invalid chunk index.")
    manifest = _read_chunk_manifest(job_id)
    chunks = (manifest or {}).get("chunks") or []
    if not manifest or chunk_index >= len(chunks):
        raise HTTPException(status_code=404, detail="Chunk manifest not found.")

    left_text = (payload.leftText or "").strip()
    right_text = (payload.rightText or "").strip()
    if not left_text or not right_text:
        raise HTTPException(status_code=400, detail="Both left and right split segments must be non-empty.")
    if len(left_text) > 1000 or len(right_text) > 1000:
        raise HTTPException(status_code=400, detail="Each split segment must be 1,000 characters or fewer.")

    entry = chunks[chunk_index]
    emo = normalize_voice_emotion(payload.emotion or entry.get("emotion") or manifest.get("emotion"))
    valid_vocs = [v for item in (payload.vocalizations or entry.get("vocalizations") or []) if (v := parse_voice_vocalization(item))][:3]
    base_seed = int(manifest.get("consistencySeed") or 42)

    entry_spk = entry.get("speakerId")
    left_entry = _synthesize_manifest_segment(
        job_id, manifest, chunk_index, left_text, emo, valid_vocs, _alternate_take_seed(base_seed, chunk_index + 3), pause_after_ms=None, speaker_id=entry_spk
    )
    chunks[chunk_index] = left_entry
    right_entry = _synthesize_manifest_segment(
        job_id, manifest, chunk_index + 1, right_text, emo, [], _alternate_take_seed(base_seed, chunk_index + 7), pause_after_ms=entry.get("pauseAfterMs"), speaker_id=entry_spk
    )
    chunks.insert(chunk_index + 1, right_entry)

    for idx, ch in enumerate(chunks):
        ch["index"] = idx
    manifest["chunks"] = chunks
    manifest["checkpointKey"] = None

    _restitch_project_from_manifest(job_id, manifest)
    _sync_job_chunk_counts(job_id, len(chunks))
    return {
        "ok": True,
        "jobId": job_id,
        "splitIndex": chunk_index,
        "audioFile": manifest.get("audioFile"),
        "updatedAt": manifest.get("updatedAt"),
        "chunks": manifest["chunks"],
    }


class MergeChunkPayload(BaseModel):
    text: Optional[str] = None
    emotion: Optional[str] = None
    vocalizations: Optional[List[str]] = None


@router.post("/api/history/{job_id}/chunks/{chunk_index}/merge-next")
def api_merge_chunk_next(job_id: str, chunk_index: int, payload: Optional[MergeChunkPayload] = None):
    if chunk_index < 0:
        raise HTTPException(status_code=400, detail="Invalid chunk index.")
    manifest = _read_chunk_manifest(job_id)
    chunks = (manifest or {}).get("chunks") or []
    if not manifest or chunk_index + 1 >= len(chunks):
        raise HTTPException(status_code=400, detail="No next segment available to merge.")

    body = payload or MergeChunkPayload()
    left_entry = chunks[chunk_index]
    right_entry = chunks[chunk_index + 1]
    merged_text = (
        body.text.strip()
        if isinstance(body.text, str) and body.text.strip()
        else f"{str(left_entry.get('text', '')).strip()} {str(right_entry.get('text', '')).strip()}".strip()
    )
    if not merged_text or len(merged_text) > 1000:
        raise HTTPException(status_code=400, detail="Merged segment text must be between 1 and 1,000 characters.")

    emo = normalize_voice_emotion(body.emotion or left_entry.get("emotion") or manifest.get("emotion"))
    valid_vocs = [v for item in (body.vocalizations or left_entry.get("vocalizations") or []) if (v := parse_voice_vocalization(item))][:3]
    base_seed = int(manifest.get("consistencySeed") or 42)

    merged_entry = _synthesize_manifest_segment(
        job_id,
        manifest,
        chunk_index,
        merged_text,
        emo,
        valid_vocs,
        _alternate_take_seed(base_seed, chunk_index + 11),
        pause_after_ms=right_entry.get("pauseAfterMs"),
        speaker_id=left_entry.get("speakerId"),
    )

    chunks[chunk_index : chunk_index + 2] = [merged_entry]
    for idx, ch in enumerate(chunks):
        ch["index"] = idx
    manifest["chunks"] = chunks
    manifest["checkpointKey"] = None

    _restitch_project_from_manifest(job_id, manifest)
    _sync_job_chunk_counts(job_id, len(chunks))
    return {
        "ok": True,
        "jobId": job_id,
        "mergedIndex": chunk_index,
        "audioFile": manifest.get("audioFile"),
        "updatedAt": manifest.get("updatedAt"),
        "chunks": manifest["chunks"],
    }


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
