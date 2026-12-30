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

import numpy as np
import soundfile as sf
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

# Lazy-loaded in background so FastAPI binds port 7860 in ~1s
torch = None
VoxCPM = None
_ML_IMPORT_LOCK = threading.Lock()
_ENGINE_STATE = {
    "stage": "initializing",
    "ready": False,
    "message": "Starting local GPU engine...",
    "error": "",
}


def _install_torchaudio_soundfile_shim():
    """Bypass torchaudio>=2.9 torchcodec/FFmpeg DLL dependency on Windows via soundfile."""
    try:
        import soundfile as sf
        import torchaudio
    except Exception:
        return
    if getattr(torchaudio, "_delights_sf_shim", False):
        return

    _orig_load = torchaudio.load
    _orig_save = torchaudio.save

    def _sf_load(
        uri,
        frame_offset: int = 0,
        num_frames: int = -1,
        normalize: bool = True,
        channels_first: bool = True,
        format=None,
        buffer_size: int = 4096,
        backend=None,
    ):
        try:
            src = os.fspath(uri) if isinstance(uri, os.PathLike) else uri
            dtype = "float32" if normalize else "int16"
            data, sr = sf.read(
                src,
                start=int(frame_offset or 0),
                frames=int(num_frames) if num_frames is not None else -1,
                dtype=dtype,
                always_2d=True,
            )
            arr = data.T.copy() if channels_first else data.copy()
            return torch.from_numpy(arr), int(sr)
        except Exception:
            return _orig_load(
                uri,
                frame_offset=frame_offset,
                num_frames=num_frames,
                normalize=normalize,
                channels_first=channels_first,
                format=format,
                buffer_size=buffer_size,
                backend=backend,
            )

    def _sf_save(
        uri,
        src,
        sample_rate: int,
        channels_first: bool = True,
        format=None,
        encoding=None,
        bits_per_sample=None,
        buffer_size: int = 4096,
        backend=None,
        compression=None,
    ):
        try:
            dst = os.fspath(uri) if isinstance(uri, os.PathLike) else uri
            arr = src.detach().cpu().numpy()
            if arr.ndim == 2 and channels_first:
                arr = arr.T
            subtype = None
            if bits_per_sample == 24:
                subtype = "PCM_24"
            elif bits_per_sample == 32:
                subtype = "FLOAT"
            elif bits_per_sample == 16:
                subtype = "PCM_16"
            sf.write(dst, arr, int(sample_rate), subtype=subtype)
            return
        except Exception:
            return _orig_save(
                uri,
                src,
                sample_rate,
                channels_first=channels_first,
                format=format,
                encoding=encoding,
                bits_per_sample=bits_per_sample,
                buffer_size=buffer_size,
                backend=backend,
                compression=compression,
            )

    torchaudio.load = _sf_load
    torchaudio.save = _sf_save
    torchaudio._delights_sf_shim = True


def _ensure_ml_imports():
    global torch, VoxCPM
    if torch is not None and VoxCPM is not None:
        return
    with _ML_IMPORT_LOCK:
        if torch is None:
            _ENGINE_STATE["stage"] = "loading_libs"
            _ENGINE_STATE["message"] = "Loading PyTorch & CUDA..."
            import torch as _torch
            torch = _torch
            _install_torchaudio_soundfile_shim()
        if VoxCPM is None:
            from voxcpm import VoxCPM as _VoxCPM
            VoxCPM = _VoxCPM


def _get_engine_state():
    return dict(_ENGINE_STATE)

APP_TAG = "[delights-local]"
MODEL = os.environ.get("VOXCPM_MODEL_DIR", "openbmb/VoxCPM2")
DEVICE = os.environ.get("VOXCPM_DEVICE", "auto").strip().lower()
if DEVICE not in {"auto", "cpu", "mps", "cuda"}:
    raise ValueError("VOXCPM_DEVICE must be auto, cpu, mps, or cuda.")

# Denoiser is ON by default so noisy reference clips are cleaned automatically.
# Set VOXCPM_LOAD_DENOISER=0 in environment to disable if startup time/VRAM is tight.
LOAD_DENOISER = os.environ.get("VOXCPM_LOAD_DENOISER", "1") not in ("0", "false", "no")

TEMP_ROOT = os.path.join(tempfile.gettempdir(), "delights-vox")
REF_CACHE_DIR = os.path.join(TEMP_ROOT, "references")
TEMP_OUT_DIR = os.path.join(TEMP_ROOT, "outputs")
os.makedirs(REF_CACHE_DIR, exist_ok=True)
os.makedirs(TEMP_OUT_DIR, exist_ok=True)

model = None
_cached_device = DEVICE
_cached_sample_rate = 24000


def _cleanup_memory():
    """Release temporary tensors and fragmented GPU VRAM between chunks."""
    gc.collect()
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()
    elif torch is not None and hasattr(torch, "mps") and torch.backends.mps.is_available():
        torch.mps.empty_cache()


def _cleanup_old_outputs(max_age_seconds: int = 900):
    """Prevent temporary output WAV files from piling up on disk."""
    now = time.time()
    try:
        for entry in os.scandir(TEMP_OUT_DIR):
            if not entry.is_file():
                continue
            if now - entry.stat().st_mtime > max_age_seconds:
                try:
                    os.remove(entry.path)
                except OSError:
                    pass
    except OSError:
        pass


def _has_mps_available() -> bool:
    return bool(
        torch is not None
        and hasattr(torch, "backends")
        and hasattr(torch.backends, "mps")
        and torch.backends.mps.is_available()
    )


def _resolve_runtime_device() -> Optional[str]:
    req = DEVICE
    if torch is None:
        return None if req == "auto" else req
    has_cuda = bool(torch.cuda.is_available())
    has_mps = _has_mps_available()

    if req == "auto":
        if has_cuda:
            return "cuda"
        if has_mps:
            return "mps"
        return "cpu"
    if req == "cuda" and not has_cuda:
        fallback = "mps" if has_mps else "cpu"
        print(f"{APP_TAG} CUDA requested but no CUDA GPU is available; falling back to {fallback.upper()}.", flush=True)
        return fallback
    if req == "mps" and not has_mps:
        fallback = "cuda" if has_cuda else "cpu"
        print(f"{APP_TAG} MPS requested but Apple Silicon MPS is unavailable; falling back to {fallback.upper()}.", flush=True)
        return fallback
    return req


def _preload_and_warmup_background():
    """Load PyTorch, VoxCPM2, and warm GPU in the background so FastAPI responds instantly."""
    global model, _cached_device, _cached_sample_rate, _last_used_at
    with INFERENCE_LOCK:
        try:
            _ensure_ml_imports()
            if model is None:
                _ENGINE_STATE["stage"] = "loading_model"
                _ENGINE_STATE["message"] = "Loading VoxCPM2 GPU model..."
                print(
                    f"{APP_TAG} background loading VoxCPM2 from '{MODEL}' "
                    f"(device={DEVICE}, denoiser={LOAD_DENOISER}) ...",
                    flush=True,
                )
                model = VoxCPM.from_pretrained(
                    MODEL,
                    load_denoiser=LOAD_DENOISER,
                    device=_resolve_runtime_device(),
                )
                _cached_device = str(model.tts_model.device)
                _cached_sample_rate = int(model.tts_model.sample_rate)
                print(f"{APP_TAG} model loaded on {_cached_device}.", flush=True)
            _ENGINE_STATE["stage"] = "warming_up"
            _ENGINE_STATE["message"] = "Warming up GPU engine..."
            print(f"{APP_TAG} warmup ...", flush=True)
            with torch.inference_mode():
                _warm = model.generate(
                    text="မင်္ဂလာပါ။ ဒါက မော်ဒယ်ကို သွေးပူလေ့ကျင့်ခန်းအနေနဲ့ အသုံးပြုသော စာကြောင်း ဖြစ်ပါတယ်။",
                    cfg_value=2.0,
                    inference_timesteps=10,
                )
            del _warm
            _cleanup_memory()
            _last_used_at = time.monotonic()
            _ENGINE_STATE["stage"] = "ready"
            _ENGINE_STATE["ready"] = True
            _ENGINE_STATE["error"] = ""
            _ENGINE_STATE["message"] = f"Local GPU ready ({_cached_device})."
            print(f"{APP_TAG} warmup done.", flush=True)
        except Exception as exc:  # noqa: BLE001
            _ENGINE_STATE["stage"] = "error"
            _ENGINE_STATE["ready"] = False
            _ENGINE_STATE["error"] = str(exc)
            _ENGINE_STATE["message"] = f"Local GPU load failed: {exc}"
            print(f"{APP_TAG} background preload/warmup failed: {exc}", file=sys.stderr, flush=True)


INFERENCE_LOCK = threading.Lock()
IDLE_UNLOAD_SECONDS = 0  # Disabled: keep GPU model resident while Delights Vox is open
_last_used_at = time.monotonic()


def ensure_model_loaded():
    """Return the loaded VoxCPM model, transparently reloading if auto-unloaded while idle."""
    global model, _cached_device, _cached_sample_rate, _last_used_at
    _ensure_ml_imports()
    if model is None:
        print(f"{APP_TAG} reloading VoxCPM2 model after idle VRAM unload ...", flush=True)
        model = VoxCPM.from_pretrained(
            MODEL,
            load_denoiser=LOAD_DENOISER,
            device=_resolve_runtime_device(),
        )
        _cached_device = str(model.tts_model.device)
        _cached_sample_rate = int(model.tts_model.sample_rate)
        _ENGINE_STATE["stage"] = "ready"
        _ENGINE_STATE["ready"] = True
        _ENGINE_STATE["error"] = ""
        _ENGINE_STATE["message"] = f"Local GPU ready ({_cached_device})."
        print(f"{APP_TAG} model reloaded on {_cached_device}.", flush=True)
    _last_used_at = time.monotonic()
    return model


def _unload_model_locked(reason: str = "idle") -> bool:
    global model
    if model is None:
        return False
    model = None
    _cleanup_memory()
    if torch is not None and torch.cuda.is_available() and hasattr(torch.cuda, "ipc_collect"):
        try:
            torch.cuda.ipc_collect()
        except Exception:
            pass
    _ENGINE_STATE["stage"] = "unloaded"
    _ENGINE_STATE["ready"] = False
    _ENGINE_STATE["message"] = "Local GPU model unloaded (VRAM released). Click Start or Generate to load."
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
    _ensure_ml_imports()
    torch.manual_seed(stable_seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(stable_seed)
    return stable_seed


def estimate_median_f0_hz(wav: np.ndarray, sample_rate: int) -> float:
    """Fast octave-stable YIN pitch estimator (65-380 Hz) matching v1.0.2 consistency guard."""
    try:
        mono = wav.mean(axis=1) if wav.ndim > 1 else wav
        mono = np.asarray(mono, dtype=np.float32)
        if mono.size < max(1024, sample_rate // 10) or sample_rate <= 0:
            return 0.0

        # Boxcar downsample to ~16 kHz
        stride = max(1, int(sample_rate // 16000))
        usable = (mono.size // stride) * stride
        y = mono[:usable].reshape(-1, stride).mean(axis=1).astype(np.float64)
        eff_sr = float(sample_rate) / float(stride)

        min_lag = max(16, int(eff_sr / 380.0))
        max_lag = min(int(eff_sr / 65.0), 320)
        window_size = max_lag
        frame_size = window_size + max_lag
        if y.size < frame_size or max_lag <= min_lag + 2:
            return 0.0

        base_hop = max(160, int(eff_sr * 0.02))
        hop = max(base_hop, (y.size - frame_size) // 140)
        nfft = 1 << (frame_size - 1).bit_length()
        lags = np.arange(1, max_lag + 1, dtype=np.float64)
        pitches = []

        for start in range(0, y.size - frame_size + 1, hop):
            seg = y[start : start + frame_size]
            seg = seg - float(np.mean(seg))
            x0 = seg[:window_size]
            if float(np.sqrt(np.mean(x0 * x0))) < 0.015:
                continue

            # Exact YIN difference via FFT cross-correlation + cumulative energy
            e0 = float(np.dot(x0, x0))
            cs = np.concatenate(([0.0], np.cumsum(seg * seg)))
            e1 = cs[window_size : window_size + max_lag + 1] - cs[: max_lag + 1]
            r = np.fft.irfft(np.fft.rfft(seg, n=nfft) * np.conj(np.fft.rfft(x0, n=nfft)), n=nfft)[: max_lag + 1]
            diff = np.maximum(0.0, e0 + e1 - 2.0 * r)

            running = np.cumsum(diff[1:])
            cmndf = np.ones(max_lag + 1, dtype=np.float64)
            nz = running > 1e-12
            cmndf[1:][nz] = (diff[1:][nz] * lags[nz]) / running[nz]

            below = np.flatnonzero(cmndf[min_lag:max_lag] < 0.18)
            if below.size == 0:
                continue
            best_lag = int(min_lag + below[0])
            while best_lag + 1 < max_lag and cmndf[best_lag + 1] < cmndf[best_lag]:
                best_lag += 1

            if min_lag < best_lag < max_lag:
                y0, y1, y2 = cmndf[best_lag - 1], cmndf[best_lag], cmndf[best_lag + 1]
                denom = 2.0 * (2.0 * y1 - y0 - y2)
                refined = (best_lag + (y2 - y0) / denom) if abs(denom) > 1e-12 else float(best_lag)
                hz = eff_sr / refined
                if 65.0 <= hz <= 380.0:
                    pitches.append(hz)

        if len(pitches) < 2:
            return 0.0
        return round(float(np.median(pitches)), 1)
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
    cancel_event: Optional[threading.Event] = None,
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
        hook_handles = []
        if cancel_event is not None:
            if cancel_event.is_set():
                raise InterruptedError("Generation stopped by user.")

            def _cancel_pre_hook(_mod, _inp):
                if cancel_event.is_set():
                    raise InterruptedError("Generation stopped by user.")

            tts_mod = getattr(active_model, "tts_model", None)
            if tts_mod is not None:
                targets = [
                    getattr(tts_mod, "base_lm", None),
                    getattr(tts_mod, "feat_decoder", None),
                ]
                targets = [m for m in targets if m is not None and hasattr(m, "register_forward_pre_hook")]
                if not targets and hasattr(tts_mod, "register_forward_pre_hook"):
                    targets = [tts_mod]
                for target_mod in targets:
                    hook_handles.append(target_mod.register_forward_pre_hook(_cancel_pre_hook))

        try:
            with torch.inference_mode():
                wav = active_model.generate(**kwargs)
                if isinstance(wav, torch.Tensor):
                    wav_np = wav.detach().float().cpu().numpy()
                else:
                    wav_np = np.asarray(wav, dtype=np.float32)
                del wav
        finally:
            for handle in hook_handles:
                try:
                    handle.remove()
                except Exception:
                    pass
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



# --- Standalone FastAPI app (Delights Vox Studio + Local GPU Engine) ---
app = FastAPI(title="Delights Vox Studio", version="1.1.0")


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


@app.get("/api/engine/health")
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

@app.post("/api/engine/generate")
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





# --- Mount Delights Vox Studio API & Static UI ---
from api.core_routes import register_engine_control_callbacks, register_engine_state_callback
from api.history_and_generation_routes import register_synth_callback
from api.mount_all import mount_delights_vox_api


def _studio_inprocess_synth(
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
):
    ref_path = None
    ref_f0 = 0.0
    if ref_audio_b64:
        raw_bytes = _decode_base64_audio(ref_audio_b64)
        ref_id, ref_path = _store_reference_bytes(raw_bytes, ext=ref_ext or ".wav")
        ref_f0 = _get_cached_reference_f0(ref_id, ref_path)
    wav_np, sample_rate, meta = _run_synthesis(
        text=text,
        control=control or "",
        ref_path=ref_path,
        use_prompt_text=bool(ref_text and ref_path),
        prompt_text=ref_text or "",
        cfg_value=float(cfg),
        normalize=bool(normalize),
        denoise=bool(denoise),
        inference_timesteps=int(steps),
        retry_badcase=True,
        consistency_seed=int(seed),
        cancel_event=cancel_event,
    )
    buf = io.BytesIO()
    sf.write(buf, wav_np, sample_rate, format="WAV", subtype="PCM_24")
    out_meta = dict(meta) if isinstance(meta, dict) else {}
    out_meta["reference_median_f0_hz"] = round(float(ref_f0), 1)
    return buf.getvalue(), out_meta


def _request_engine_load():
    if _ENGINE_STATE.get("stage") in {"unloaded", "stopped", "error"}:
        _ENGINE_STATE["stage"] = "loading_model"
        _ENGINE_STATE["ready"] = False
        _ENGINE_STATE["message"] = "Loading VoxCPM2 GPU model..."
        threading.Thread(target=_preload_and_warmup_background, name="voxcpm-reload", daemon=True).start()


def _request_engine_unload():
    with INFERENCE_LOCK:
        unloaded = _unload_model_locked(reason="manual")
        if not unloaded:
            _ENGINE_STATE["stage"] = "unloaded"
            _ENGINE_STATE["ready"] = False
            _ENGINE_STATE["message"] = "Local GPU model unloaded (VRAM released)."
        return unloaded


register_engine_state_callback(_get_engine_state)
register_engine_control_callbacks(_request_engine_load, _request_engine_unload)
register_synth_callback(_studio_inprocess_synth)
mount_delights_vox_api(app)


if __name__ == "__main__":
    host = os.environ.get("VOXCPM_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = int(os.environ.get("VOXCPM_PORT", "7860"))
    threading.Thread(target=_preload_and_warmup_background, name="voxcpm-preload", daemon=True).start()
    print(f"{APP_TAG} serving Direct FastAPI on http://{host}:{port}", flush=True)
    uvicorn.run(app, host=host, port=port, log_level="info")
