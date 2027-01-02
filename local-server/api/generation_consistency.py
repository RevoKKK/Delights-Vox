import hashlib
import math
import os
import shutil
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .audio_dsp import (
    compute_timbre_fingerprint,
    decode_wav_mono,
    measure_wav_metrics,
    timbre_cosine_distance,
)
from .emotion_tags_and_chunker import (
    normalize_voice_emotion,
    strip_inline_emotion_tags,
)
from .paths import CHECKPOINTS_DIR
from .project_store import _count_spoken_units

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

