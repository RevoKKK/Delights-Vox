import base64
import hashlib
import json
import re
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .audio_dsp import (
    clamp_chunk_speed,
    compute_timbre_fingerprint,
    decode_wav_mono,
    measure_wav_metrics,
    stitch_and_master_chunks,
)
from .burmese_and_ai_routes import MAX_SCRIPT_CHARACTERS, normalize_burmese_text
from .core_routes import ACTIVE_GENERATION_JOBS
from .emotion_tags_and_chunker import (
    build_emotion_control_prompt,
    format_text_with_voxcpm2_vocalizations,
    normalize_style_intensity,
    normalize_voice_emotion,
    split_dialogue_script_into_chunks,
    split_tagged_script_into_chunks,
    strip_inline_emotion_tags,
)
from .generation_consistency import (
    BADCASE_MAX_RETRIES,
    FIRST_CHUNK_MAX_CPS,
    FIRST_CHUNK_MIN_CPS,
    PACE_EXEMPT_EMOTIONS,
    _alternate_take_seed,
    _build_checkpoint_key,
    _consistency_score,
    _effective_emotion_cfg,
    _is_consistency_outlier,
    _is_severe_badcase,
    _is_valid_checkpoint_wav,
    _median,
    _outlier_max_retries,
    _prune_old_checkpoints,
    _resolve_anchor_f0,
    _resolve_anchor_timbre,
    _resolve_chunk_limits,
    _stable_voice_seed,
    _take_stats,
)
from .paths import CHECKPOINTS_DIR, ensure_data_dirs
from .project_store import (
    _CANCEL_EVENTS,
    _allocate_project_dir,
    _atomic_write_bytes,
    _atomic_write_text,
    _build_chunk_take_filename,
    _chunks_dir,
    _count_spoken_units,
    _decode_data_url_b64,
    _detect_script_language_code,
    _find_project_dir,
    _id_stamp,
    _invoke_synth,
    _list_jobs,
    _local_iso_string,
    _safe_inside,
    _sanitize_project_segment,
    _save_job_record,
    _save_project_script_file,
    _studio_dir,
    _write_chunk_manifest,
)
from .settings_routes import read_burmese_lexicon
from .voice_profile_routes import get_voice_profile_with_audio

router = APIRouter()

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

