"""
Delights Vox — local VoxCPM2 inference server.

Runs as a separate process from the Next.js app on http://localhost:7860.
Exposes BOTH:
  1. Direct FastAPI endpoints (recommended for local stability, zero SSE drop):
       GET  /api/health
       POST /api/reference   (caches reference WAV by SHA-256 hash)
       POST /api/generate    (returns raw 24-bit PCM WAV + F0/duration headers)
  2. Full Gradio /generate contract (backwards-compatible with existing clients):
       [text, control, audio, use_prompt_text, prompt_text, cfg_value, normalize, denoise,
        inference_timesteps, retry_badcase, consistency_seed]

Requirements: Python 3.10-3.12 (3.13+ is not supported by the voxcpm/torch stack).
"""

import base64
import gc
import hashlib
import io
import os
import random
import sys
import tempfile
import threading
import time
from typing import Optional

import gradio as gr
import numpy as np
import soundfile as sf
import torch
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from voxcpm import VoxCPM

APP_TAG = "[delights-local]"
MODEL = os.environ.get("VOXCPM_MODEL_DIR", "openbmb/VoxCPM2")
DEVICE = os.environ.get("VOXCPM_DEVICE", "cuda").strip().lower()
if DEVICE not in {"auto", "cpu", "mps", "cuda"}:
    raise ValueError("VOXCPM_DEVICE must be auto, cpu, mps, or cuda.")

# Denoiser is ON by default so noisy reference clips are cleaned automatically.
# Set VOXCPM_LOAD_DENOISER=0 in environment to disable if startup time/VRAM is tight.
LOAD_DENOISER = os.environ.get("VOXCPM_LOAD_DENOISER", "1") not in ("0", "false", "no")

TEMP_ROOT = os.path.join(tempfile.gettempdir(), "delights-vox")
REF_CACHE_DIR = os.path.join(TEMP_ROOT, "references")
GRADIO_OUT_DIR = os.path.join(TEMP_ROOT, "outputs")
os.makedirs(REF_CACHE_DIR, exist_ok=True)
os.makedirs(GRADIO_OUT_DIR, exist_ok=True)

print(
    f"{APP_TAG} loading VoxCPM2 from '{MODEL}' "
    f"(device={DEVICE}, denoiser={LOAD_DENOISER}) ...",
    flush=True,
)
try:
    model = VoxCPM.from_pretrained(
        MODEL,
        load_denoiser=LOAD_DENOISER,
        device=None if DEVICE == "auto" else DEVICE,
    )
    print(f"{APP_TAG} model loaded on {model.tts_model.device}.", flush=True)
    _cached_device = str(model.tts_model.device)
    _cached_sample_rate = int(model.tts_model.sample_rate)
except Exception as exc:  # noqa: BLE001
    print(f"{APP_TAG} FATAL: could not load VoxCPM2: {exc}", file=sys.stderr, flush=True)
    raise


def _cleanup_memory():
    """Release temporary tensors and fragmented GPU VRAM between chunks."""
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    elif hasattr(torch, "mps") and torch.backends.mps.is_available():
        torch.mps.empty_cache()


def _cleanup_old_outputs(max_age_seconds: int = 900):
    """Prevent Gradio output temp WAV files from piling up on disk."""
    now = time.time()
    try:
        for entry in os.scandir(GRADIO_OUT_DIR):
            if not entry.is_file():
                continue
            if now - entry.stat().st_mtime > max_age_seconds:
                try:
                    os.remove(entry.path)
                except OSError:
                    pass
    except OSError:
        pass


# Warm the generate path BEFORE serving so chunk 1 is never a cold take.
try:
    print(f"{APP_TAG} warmup ...", flush=True)
    with torch.inference_mode():
        _warm = model.generate(
            text="မင်္ဂလာပါ။ ဒါက မော်ဒယ်ကို သွေးပူလေ့ကျင့်ခန်းအနေနဲ့ အသုံးပြုသော စာကြောင်း ဖြစ်ပါတယ်။",
            cfg_value=2.0,
            inference_timesteps=10,
        )
    del _warm
    _cleanup_memory()
    print(f"{APP_TAG} warmup done.", flush=True)
except Exception as exc:  # noqa: BLE001
    print(f"{APP_TAG} warmup skipped: {exc}", file=sys.stderr, flush=True)


INFERENCE_LOCK = threading.Lock()
IDLE_UNLOAD_SECONDS = max(0, int(os.environ.get("VOXCPM_IDLE_UNLOAD_SECONDS", "900")))
_last_used_at = time.monotonic()


def ensure_model_loaded():
    """Return the loaded VoxCPM model, transparently reloading if auto-unloaded while idle."""
    global model, _cached_device, _cached_sample_rate, _last_used_at
    if model is None:
        print(f"{APP_TAG} reloading VoxCPM2 model after idle VRAM unload ...", flush=True)
        model = VoxCPM.from_pretrained(
            MODEL,
            load_denoiser=LOAD_DENOISER,
            device=None if DEVICE == "auto" else DEVICE,
        )
        _cached_device = str(model.tts_model.device)
        _cached_sample_rate = int(model.tts_model.sample_rate)
        print(f"{APP_TAG} model reloaded on {_cached_device}.", flush=True)
    _last_used_at = time.monotonic()
    return model


def _unload_model_locked(reason: str = "idle") -> bool:
    global model
    if model is None:
        return False
    model = None
    _cleanup_memory()
    if torch.cuda.is_available() and hasattr(torch.cuda, "ipc_collect"):
        try:
            torch.cuda.ipc_collect()
        except Exception:
            pass
    print(f"{APP_TAG} model unloaded ({reason}) — GPU VRAM released.", flush=True)
    return True


def _idle_vram_watchdog():
    while True:
        time.sleep(30)
        if IDLE_UNLOAD_SECONDS <= 0 or model is None:
            continue
        if time.monotonic() - _last_used_at < IDLE_UNLOAD_SECONDS:
            continue
        if INFERENCE_LOCK.acquire(blocking=False):
            try:
                if model is not None and (time.monotonic() - _last_used_at) >= IDLE_UNLOAD_SECONDS:
                    _unload_model_locked(reason=f"idle>{IDLE_UNLOAD_SECONDS}s")
            finally:
                INFERENCE_LOCK.release()


if IDLE_UNLOAD_SECONDS > 0:
    threading.Thread(target=_idle_vram_watchdog, name="vram-idle-watchdog", daemon=True).start()
    print(f"{APP_TAG} auto-idle VRAM unload enabled ({IDLE_UNLOAD_SECONDS}s).", flush=True)


def seed_inference(seed) -> int:
    """Reset every RNG used by VoxCPM before a take for reproducible chunk identity."""
    stable_seed = max(0, int(seed or 0)) % (2**31)
    random.seed(stable_seed)
    np.random.seed(stable_seed)
    torch.manual_seed(stable_seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(stable_seed)
    return stable_seed


def estimate_median_f0_hz(wav: np.ndarray, sample_rate: int) -> float:
    """Fast pure-NumPy autocorrelation pitch estimator (70–400 Hz) for consistency tracking."""
    try:
        mono = wav.mean(axis=1) if wav.ndim > 1 else wav
        if mono.size < sample_rate // 10:
            return 0.0
        # Boxcar downsample to ~12 kHz (acts as cheap low-pass, highlights fundamental pitch)
        step = max(1, sample_rate // 12000)
        usable = (mono.size // step) * step
        y = mono[:usable].reshape(-1, step).mean(axis=1).astype(np.float32)
        eff_sr = sample_rate / step

        win = int(eff_sr * 0.040)  # 40ms frame
        hop = int(eff_sr * 0.020)  # 20ms hop
        if y.size < win:
            return 0.0

        num_frames = 1 + (y.size - win) // hop
        idx = np.arange(win)[None, :] + (np.arange(num_frames) * hop)[:, None]
        frames = y[idx]

        rms = np.sqrt(np.mean(frames * frames, axis=1))
        peak_rms = float(np.max(rms)) if rms.size else 0.0
        if peak_rms < 1e-4:
            return 0.0

        voiced = frames[rms >= max(0.015, peak_rms * 0.15)]
        if voiced.shape[0] < 3:
            return 0.0

        voiced = (voiced - voiced.mean(axis=1, keepdims=True)) * np.hanning(win)[None, :]
        nfft = 1 << (2 * win - 1).bit_length()
        spec = np.fft.rfft(voiced, n=nfft, axis=1)
        acf = np.fft.irfft(spec * np.conj(spec), n=nfft, axis=1)[:, :win]
        norm = acf[:, 0:1] + 1e-12
        acf = acf / norm

        min_lag = max(2, int(eff_sr / 400.0))
        max_lag = min(win - 1, int(eff_sr / 70.0))
        if max_lag <= min_lag:
            return 0.0

        region = acf[:, min_lag:max_lag]
        rel_idx = np.argmax(region, axis=1)
        peaks = region[np.arange(region.shape[0]), rel_idx]
        lags = min_lag + rel_idx

        confident = lags[peaks >= 0.45]
        if confident.size < 3:
            return 0.0
        return round(float(np.median(eff_sr / confident)), 2)
    except Exception:
        return 0.0


def _decode_base64_audio(audio_base64: str) -> bytes:
    payload = audio_base64.strip()
    if "," in payload and payload.startswith("data:"):
        payload = payload.split(",", 1)[1]
    return base64.b64decode(payload)


_REF_F0_CACHE: dict[str, float] = {}


def _preprocess_reference_audio(raw_bytes: bytes) -> Optional[tuple[np.ndarray, int, float]]:
    """Clean uploaded reference audio for higher clone clarity & stability:
    Mono -> DC offset removal -> 80Hz gentle HPF -> 10ms RMS edge trim -> -18 dBFS active RMS normalize.
    """
    try:
        wav, sr = sf.read(io.BytesIO(raw_bytes), dtype="float32", always_2d=False)
    except Exception:
        return None

    if wav is None or wav.size == 0 or sr <= 0:
        return None

    if wav.ndim > 1:
        wav = np.mean(wav, axis=1, dtype=np.float32)
    else:
        wav = np.asarray(wav, dtype=np.float32)

    wav = np.nan_to_num(wav, nan=0.0, posinf=0.0, neginf=0.0)
    if wav.shape[0] < int(sr * 0.25):
        return None

    # 1. Remove DC offset
    wav = wav - float(np.mean(wav))

    # 2. Gentle zero-phase high-pass filter (60-95Hz raised-cosine roll-off) to remove rumble/AC hum
    n = wav.shape[0]
    spec = np.fft.rfft(wav)
    freqs = np.fft.rfftfreq(n, d=1.0 / float(sr))
    gain = np.ones_like(freqs, dtype=np.float32)
    gain[freqs <= 60.0] = 0.0
    trans = (freqs > 60.0) & (freqs < 95.0)
    gain[trans] = 0.5 * (1.0 - np.cos(np.pi * (freqs[trans] - 60.0) / 35.0))
    wav = np.fft.irfft(spec * gain, n=n).astype(np.float32)

    # 3. Trim excessive leading/trailing silence using 10ms RMS windows (keep 80ms natural guard)
    win = max(1, int(sr * 0.01))
    pad = (-wav.shape[0]) % win
    frames = np.pad(wav, (0, pad)).reshape(-1, win)
    frame_rms = np.sqrt(np.mean(frames * frames, axis=1))
    peak_rms = float(np.max(frame_rms)) if frame_rms.size else 0.0
    if peak_rms > 0.0:
        rms_thresh = max(peak_rms * 0.035, 10.0 ** (-48.0 / 20.0))
        active = np.flatnonzero(frame_rms >= rms_thresh)
        if active.size > 0:
            guard = int(sr * 0.08)
            start = max(0, int(active[0]) * win - guard)
            end = min(wav.shape[0], int(active[-1] + 1) * win + guard)
            if (end - start) >= int(sr * 1.5):
                wav = wav[start:end]

    # 4. Gentle 10ms edge fade-in/out
    fade = min(int(sr * 0.01), wav.shape[0] // 8)
    if fade > 1:
        ramp = 0.5 * (1.0 - np.cos(np.pi * np.arange(fade, dtype=np.float32) / float(fade)))
        wav[:fade] *= ramp
        wav[-fade:] *= ramp[::-1]

    # 5. Normalize active speech RMS to -18 dBFS, clamped to [-12dB, +12dB] and -1.5 dBFS peak ceiling
    abs_wav = np.abs(wav)
    peak = float(np.max(abs_wav))
    if peak > 1e-6:
        active_mask = abs_wav >= max(peak * 0.03, 10.0 ** (-50.0 / 20.0))
        active_samples = wav[active_mask] if np.any(active_mask) else wav
        active_rms = float(np.sqrt(np.mean(active_samples * active_samples)))
        if active_rms > 1e-6:
            target_rms = 10.0 ** (-18.0 / 20.0)
            req_gain = target_rms / active_rms
            max_gain = 10.0 ** (12.0 / 20.0)
            min_gain = 10.0 ** (-12.0 / 20.0)
            peak_cap_gain = (10.0 ** (-1.5 / 20.0)) / peak
            final_gain = min(max(req_gain, min_gain), max_gain, peak_cap_gain)
            wav = np.clip(wav * final_gain, -1.0, 1.0).astype(np.float32)

    ref_f0 = estimate_median_f0_hz(wav, sr)
    return wav, sr, ref_f0


def _get_cached_reference_f0(ref_id: str, ref_path: str) -> float:
    cached = _REF_F0_CACHE.get(ref_id)
    if cached is not None:
        return cached
    try:
        wav, sr = sf.read(ref_path, dtype="float32", always_2d=False)
        if wav.ndim > 1:
            wav = np.mean(wav, axis=1, dtype=np.float32)
        f0 = estimate_median_f0_hz(wav, int(sr))
    except Exception:
        f0 = 0.0
    _REF_F0_CACHE[ref_id] = f0
    return f0


def _store_reference_bytes(raw_bytes: bytes, ext: str = ".wav") -> tuple[str, str]:
    safe_ext = ext if ext.startswith(".") and len(ext) <= 6 else ".wav"
    ref_id = hashlib.sha256(b"studio-clean-v1:" + raw_bytes).hexdigest()[:24]

    cleaned_path = os.path.join(REF_CACHE_DIR, f"ref_{ref_id}.wav")
    if os.path.exists(cleaned_path):
        return ref_id, cleaned_path

    fallback_path = os.path.join(REF_CACHE_DIR, f"ref_{ref_id}{safe_ext}")
    if os.path.exists(fallback_path):
        return ref_id, fallback_path

    preprocessed = _preprocess_reference_audio(raw_bytes)
    if preprocessed is not None:
        cleaned_wav, sr, ref_f0 = preprocessed
        tmp_path = f"{cleaned_path}.tmp.{os.getpid()}"
        sf.write(tmp_path, cleaned_wav, sr, subtype="PCM_24", format="WAV")
        os.replace(tmp_path, cleaned_path)
        _REF_F0_CACHE[ref_id] = ref_f0
        print(
            f"{APP_TAG} reference cleaned id={ref_id[:8]} dur={cleaned_wav.shape[0] / sr:.2f}s "
            f"sr={sr} f0={ref_f0:.1f}Hz",
            flush=True,
        )
        return ref_id, cleaned_path

    tmp_path = f"{fallback_path}.tmp.{os.getpid()}"
    with open(tmp_path, "wb") as handle:
        handle.write(raw_bytes)
    os.replace(tmp_path, fallback_path)
    return ref_id, fallback_path


def _find_cached_reference(reference_id: str) -> Optional[str]:
    clean_id = "".join(ch for ch in reference_id if ch.isalnum())
    if not clean_id:
        return None
    for entry in os.scandir(REF_CACHE_DIR):
        if entry.is_file() and entry.name.startswith(f"ref_{clean_id}"):
            return entry.path
    return None


def _run_synthesis(
    text: str,
    control: Optional[str],
    ref_path: Optional[str],
    use_prompt_text: bool,
    prompt_text: Optional[str],
    cfg_value: Optional[float],
    normalize: bool,
    denoise: bool,
    inference_timesteps: Optional[int],
    retry_badcase: Optional[bool],
    consistency_seed: Optional[int],
) -> tuple[np.ndarray, int, dict]:
    if not text or not text.strip():
        raise ValueError("Text is required.")

    effective_text = text.strip()
    if control and control.strip():
        effective_text = f"({control.strip()}) {effective_text}"

    cfg = float(cfg_value) if cfg_value is not None else 2.0
    timesteps = int(inference_timesteps) if inference_timesteps else int(os.environ.get("VOXCPM_TIMESTEPS", "20"))
    do_retry = bool(retry_badcase) if retry_badcase is not None else True

    kwargs = {
        "text": effective_text,
        "cfg_value": cfg,
        "inference_timesteps": timesteps,
        "retry_badcase": do_retry,
        "normalize": bool(normalize),
        "denoise": bool(denoise) and LOAD_DENOISER,
    }
    ratio = os.environ.get("VOXCPM_RETRY_RATIO", "5.4")
    if ratio:
        kwargs["retry_badcase_ratio_threshold"] = float(ratio)
    if ref_path:
        kwargs["reference_wav_path"] = ref_path
        if use_prompt_text and prompt_text and prompt_text.strip():
            kwargs["prompt_wav_path"] = ref_path
            kwargs["prompt_text"] = prompt_text.strip()

    with INFERENCE_LOCK:
        active_model = ensure_model_loaded()
        stable_seed = seed_inference(consistency_seed)
        t0 = time.perf_counter()
        wav_np: Optional[np.ndarray] = None
        sample_rate = int(active_model.tts_model.sample_rate)
        device_str = str(active_model.tts_model.device)
        try:
            with torch.inference_mode():
                wav = active_model.generate(**kwargs)
                if isinstance(wav, torch.Tensor):
                    wav_np = wav.detach().float().cpu().numpy()
                else:
                    wav_np = np.asarray(wav, dtype=np.float32)
                del wav
        finally:
            _last_used_at = time.monotonic()
            _cleanup_memory()
        elapsed = time.perf_counter() - t0

    if wav_np is None or wav_np.size == 0:
        raise RuntimeError("VoxCPM2 returned empty audio.")

    duration_sec = round(float(wav_np.shape[0]) / sample_rate, 3)
    median_f0 = estimate_median_f0_hz(wav_np, sample_rate)

    print(
        f"{APP_TAG} generate seed={stable_seed} cfg={cfg:.2f} steps={timesteps} "
        f"dur={duration_sec:.2f}s f0={median_f0:.1f}Hz elapsed={elapsed:.2f}s "
        f"device={device_str}",
        flush=True,
    )
    meta = {
        "seed": stable_seed,
        "sample_rate": sample_rate,
        "duration_sec": duration_sec,
        "median_f0_hz": median_f0,
        "elapsed_sec": round(elapsed, 3),
    }
    return wav_np, sample_rate, meta


# --- Gradio handler (preserves exact 11-arg contract) ---
def generate(
    text,
    control,
    audio,
    use_prompt_text,
    prompt_text,
    cfg_value,
    normalize,
    denoise,
    inference_timesteps=None,
    retry_badcase=None,
    consistency_seed=None,
):
    if not text or not text.strip():
        raise gr.Error("Text is required.")

    ref_path = None
    if audio is not None:
        ref_path = audio if isinstance(audio, str) else None
        if ref_path is None:
            try:
                sample_rate_in, samples = audio
            except (TypeError, ValueError) as exc:
                raise gr.Error("Reference audio could not be read.") from exc
            ref_path = os.path.join(REF_CACHE_DIR, "gradio_reference.wav")
            sf.write(ref_path, np.asarray(samples), int(sample_rate_in))

    try:
        wav_np, sample_rate, _ = _run_synthesis(
            text=text,
            control=control,
            ref_path=ref_path,
            use_prompt_text=bool(use_prompt_text),
            prompt_text=prompt_text,
            cfg_value=cfg_value,
            normalize=bool(normalize),
            denoise=bool(denoise),
            inference_timesteps=inference_timesteps,
            retry_badcase=retry_badcase,
            consistency_seed=consistency_seed,
        )
    except Exception as exc:  # noqa: BLE001
        raise gr.Error(str(exc)) from exc

    _cleanup_old_outputs()
    output = tempfile.NamedTemporaryFile(
        dir=GRADIO_OUT_DIR, prefix="delights-output-", suffix=".wav", delete=False
    )
    out_path = output.name
    output.close()
    sf.write(out_path, wav_np, sample_rate, subtype="PCM_24")
    return out_path


# --- Direct FastAPI app (bypasses Gradio SSE queue for local stability) ---
app = FastAPI(title="Delights Vox Local Server")


class ReferencePayload(BaseModel):
    audio_base64: str
    filename: str = "reference.wav"


class DirectGeneratePayload(BaseModel):
    text: str
    control: str = ""
    reference_id: Optional[str] = None
    reference_audio_base64: Optional[str] = None
    reference_filename: str = "reference.wav"
    use_prompt_text: bool = False
    prompt_text: str = ""
    cfg_value: float = 2.0
    normalize: bool = True
    denoise: bool = False
    inference_timesteps: int = 20
    retry_badcase: bool = True
    consistency_seed: int = 0


@app.get("/api/health")
def api_health():
    return {
        "ok": True,
        "app": "Delights Vox",
        "direct_api": True,
        "model_loaded": model is not None,
        "idle_unload_seconds": IDLE_UNLOAD_SECONDS,
        "device": _cached_device,
        "denoiser_loaded": LOAD_DENOISER,
        "sample_rate": _cached_sample_rate,
    }


@app.post("/api/unload")
def api_unload():
    with INFERENCE_LOCK:
        unloaded = _unload_model_locked(reason="manual")
    return {"ok": True, "unloaded": unloaded, "model_loaded": model is not None}


@app.post("/api/reference")
def api_upload_reference(payload: ReferencePayload):
    try:
        raw_bytes = _decode_base64_audio(payload.audio_base64)
        ext = os.path.splitext(payload.filename or "reference.wav")[1].lower() or ".wav"
        ref_id, ref_path = _store_reference_bytes(raw_bytes, ext=ext)
        ref_f0 = _get_cached_reference_f0(ref_id, ref_path)
        return {
            "ok": True,
            "reference_id": ref_id,
            "reference_median_f0_hz": round(float(ref_f0), 1),
        }
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"Invalid reference audio: {exc}") from exc

@app.post("/api/generate")
def api_generate(payload: DirectGeneratePayload):
    ref_path = None
    if payload.reference_id:
        ref_path = _find_cached_reference(payload.reference_id)
        if not ref_path and not payload.reference_audio_base64:
            raise HTTPException(status_code=404, detail="Cached reference_id not found. Re-upload reference.")
    if not ref_path and payload.reference_audio_base64:
        try:
            raw_bytes = _decode_base64_audio(payload.reference_audio_base64)
            ext = os.path.splitext(payload.reference_filename or "reference.wav")[1].lower() or ".wav"
            _, ref_path = _store_reference_bytes(raw_bytes, ext=ext)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=400, detail=f"Invalid reference audio: {exc}") from exc

    try:
        wav_np, sample_rate, meta = _run_synthesis(
            text=payload.text,
            control=payload.control,
            ref_path=ref_path,
            use_prompt_text=payload.use_prompt_text,
            prompt_text=payload.prompt_text,
            cfg_value=payload.cfg_value,
            normalize=payload.normalize,
            denoise=payload.denoise,
            inference_timesteps=payload.inference_timesteps,
            retry_badcase=payload.retry_badcase,
            consistency_seed=payload.consistency_seed,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        print(f"{APP_TAG} ERROR in /api/generate: {exc}", file=sys.stderr, flush=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    buf = io.BytesIO()
    sf.write(buf, wav_np, sample_rate, format="WAV", subtype="PCM_24")
    headers = {
        "X-Delights-Seed": str(meta["seed"]),
        "X-Delights-Sample-Rate": str(meta["sample_rate"]),
        "X-Delights-Duration-Sec": str(meta["duration_sec"]),
        "X-Delights-Median-F0-Hz": str(meta["median_f0_hz"]),
        "X-Delights-Elapsed-Sec": str(meta["elapsed_sec"]),
    }
    return Response(content=buf.getvalue(), media_type="audio/wav", headers=headers)


# --- Mount Gradio UI + /gradio_api/* at "/" (FastAPI /api/* routes take priority) ---
demo = gr.Interface(
    fn=generate,
    inputs=[
        gr.Textbox(label="text"),
        gr.Textbox(label="control"),
        gr.Audio(label="audio", type="filepath"),
        gr.Checkbox(label="use_prompt_text", value=False),
        gr.Textbox(label="prompt_text", value=""),
        gr.Slider(1.0, 4.0, value=2.0, step=0.1, label="cfg_value"),
        gr.Checkbox(label="normalize", value=True),
        gr.Checkbox(label="denoise", value=False),
        gr.Slider(4, 50, value=20, step=1, label="inference_timesteps"),
        gr.Checkbox(label="retry_badcase", value=True),
        gr.Number(value=0, precision=0, label="consistency_seed"),
    ],
    outputs=gr.Audio(label="output"),
    api_name="generate",
    flagging_mode="never",
    concurrency_limit=1,
    time_limit=None,
    delete_cache=(3600, 3600),
)
demo.queue(default_concurrency_limit=1, max_size=8)
app = gr.mount_gradio_app(app, demo, path="/")


if __name__ == "__main__":
    host = os.environ.get("VOXCPM_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = int(os.environ.get("VOXCPM_PORT", "7860"))
    print(f"{APP_TAG} serving Direct API + Gradio on http://{host}:{port}", flush=True)
    uvicorn.run(app, host=host, port=port, log_level="info")
