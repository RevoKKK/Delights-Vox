import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel

from .audio_dsp import (
    MAX_CHUNK_SPEED,
    MIN_CHUNK_SPEED,
    clamp_chunk_speed,
    decode_wav_mono,
    encode_pcm24_wav,
    measure_wav_metrics,
    time_stretch_wav_bytes,
)
from .burmese_and_ai_routes import normalize_burmese_text
from .emotion_tags_and_chunker import (
    build_emotion_control_prompt,
    format_text_with_voxcpm2_vocalizations,
    normalize_style_intensity,
    normalize_voice_emotion,
    parse_voice_vocalization,
    strip_inline_emotion_tags,
)
from .generation_consistency import (
    _alternate_take_seed,
    _effective_emotion_cfg,
    _stable_voice_seed,
    _take_stats,
)
from .project_store import (
    INLINE_CHUNK_PAUSE_RE,
    _allocate_chunk_take_filename,
    _atomic_write_bytes,
    _chunks_dir,
    _count_spoken_units,
    _find_project_dir,
    _get_job,
    _invoke_synth,
    _local_iso_string,
    _prune_chunk_takes,
    _read_chunk_manifest,
    _resolve_chunk_wav_path,
    _resolve_speaker_voice_for_manifest,
    _restitch_project_from_manifest,
    _save_job_record,
    _to_float,
    _write_chunk_manifest,
)
from .settings_routes import read_burmese_lexicon

router = APIRouter()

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


