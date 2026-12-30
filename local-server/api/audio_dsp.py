import io
import math
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf

try:
    from scipy.signal import (
        butter as _scipy_butter,
        lfilter as _scipy_lfilter,
        resample_poly as _scipy_resample_poly,
        sosfiltfilt as _scipy_sosfiltfilt,
    )
except Exception:
    _scipy_butter = None
    _scipy_lfilter = None
    _scipy_resample_poly = None
    _scipy_sosfiltfilt = None

MIN_CHUNK_SPEED = 0.8
MAX_CHUNK_SPEED = 1.25

CHUNK_LEVEL_MAX_ADJUSTMENT_DB = 4.5
MASTER_PEAK_TARGET_DBFS = -1.2
MASTER_FADE_MS = 6.0
CHUNK_EDGE_FADE_MS = 15.0
SILENCE_HEAD_GUARD_MS = 25.0
SILENCE_TAIL_GUARD_MS = 35.0
CLIP_THRESHOLD = 0.992


def clamp_chunk_speed(speed: Optional[float]) -> float:
    try:
        val = float(speed) if speed is not None else 1.0
    except (TypeError, ValueError):
        return 1.0
    if not math.isfinite(val):
        return 1.0
    return round(min(MAX_CHUNK_SPEED, max(MIN_CHUNK_SPEED, val)), 2)


def decode_wav_mono(wav_bytes: bytes) -> Tuple[np.ndarray, int]:
    data, sr = sf.read(io.BytesIO(wav_bytes), dtype="float32", always_2d=False)
    if data.ndim > 1:
        data = np.mean(data, axis=1, dtype=np.float32)
    return np.ascontiguousarray(data, dtype=np.float32), int(sr)


def encode_pcm24_wav(samples: np.ndarray, sample_rate: int) -> bytes:
    buf = io.BytesIO()
    clipped = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
    sf.write(buf, clipped, int(sample_rate), format="WAV", subtype="PCM_24")
    return buf.getvalue()


def _biquad_filter(samples: np.ndarray, b: Tuple[float, float, float], a: Tuple[float, float, float]) -> np.ndarray:
    """Fast 2nd-order IIR biquad filter (uses C scipy.signal.lfilter, with pure-NumPy FFT fallback)."""
    x = np.asarray(samples, dtype=np.float64)
    if x.size == 0:
        return np.asarray(samples, dtype=np.float32)
    b_arr = np.asarray(b, dtype=np.float64)
    a_arr = np.asarray(a, dtype=np.float64)
    if _scipy_lfilter is not None:
        return _scipy_lfilter(b_arr, a_arr, x).astype(np.float32)

    n = x.size
    nfft = 1 << (n + 512 - 1).bit_length()
    spec = np.fft.rfft(x, n=nfft)
    w = 2.0 * np.pi * np.fft.rfftfreq(nfft)
    z1 = np.exp(-1j * w)
    z2 = z1 * z1
    h = (b_arr[0] + b_arr[1] * z1 + b_arr[2] * z2) / (a_arr[0] + a_arr[1] * z1 + a_arr[2] * z2)
    return np.fft.irfft(spec * h, n=nfft)[:n].astype(np.float32)


def _clean_chunk_samples(samples: np.ndarray, sample_rate: int) -> np.ndarray:
    """DC offset removal + 70 Hz 2nd-order Butterworth HPF without early hard clipping."""
    if samples.size < 64 or sample_rate <= 0:
        return samples.astype(np.float32, copy=True)

    x = samples.astype(np.float64) - float(np.mean(samples))
    omega = (2.0 * math.pi * 70.0) / float(sample_rate)
    cos_w = math.cos(omega)
    sin_w = math.sin(omega)
    alpha = sin_w / (2.0 * math.sqrt(0.5))
    a0 = 1.0 + alpha
    b = (((1.0 + cos_w) / 2.0) / a0, -(1.0 + cos_w) / a0, ((1.0 + cos_w) / 2.0) / a0)
    a = (1.0, (-2.0 * cos_w) / a0, (1.0 - alpha) / a0)
    out = _biquad_filter(x, b, a).astype(np.float32)
    pk = float(np.max(np.abs(out))) if out.size else 0.0
    if pk > 0.912:
        out = (out * (0.912 / pk)).astype(np.float32)
    return out


def _ffmpeg_atempo_chain(speed: float) -> str:
    factors: List[float] = []
    rem = float(speed)
    while rem > 2.0:
        factors.append(2.0)
        rem /= 2.0
    while rem < 0.5:
        factors.append(0.5)
        rem /= 0.5
    factors.append(rem)
    return ",".join(f"atempo={f:.6f}" for f in factors)


def _stretch_with_ffmpeg_atempo(samples: np.ndarray, sample_rate: int, speed: float) -> Optional[np.ndarray]:
    import os
    import shutil
    import subprocess

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin or sample_rate <= 0:
        return None
    src = np.ascontiguousarray(samples, dtype=np.float32)
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "f32le",
        "-ar",
        str(int(sample_rate)),
        "-ac",
        "1",
        "-i",
        "pipe:0",
        "-af",
        _ffmpeg_atempo_chain(speed),
        "-f",
        "f32le",
        "-ar",
        str(int(sample_rate)),
        "-ac",
        "1",
        "pipe:1",
    ]
    kwargs = {"input": src.tobytes(), "capture_output": True, "check": True, "timeout": 30}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.run(cmd, **kwargs)
    except Exception:
        return None
    raw = proc.stdout or b""
    usable = (len(raw) // 4) * 4
    if usable <= 0:
        return None
    out = np.frombuffer(raw[:usable], dtype=np.float32).copy()
    if out.size == 0 or not np.all(np.isfinite(out)):
        return None
    expected = len(src) / float(speed)
    if out.size < 0.75 * expected or out.size > 1.35 * expected:
        return None
    pk = float(np.max(np.abs(out)))
    if pk > 0.96:
        out *= 0.96 / pk
    return out


def _time_stretch_wsola_exact(samples: np.ndarray, sample_rate: int, speed: float) -> np.ndarray:
    """1-sample-exact FFT-accelerated WSOLA fallback with exact unit-sum crossfade (zero edge clicks)."""
    hop_out = max(512, int(round(sample_rate * 0.020)))
    win_len = hop_out * 2
    hop_in = hop_out * speed
    search_rad = max(64, int(round(sample_rate * 0.016)))

    in_len = len(samples)
    if in_len <= win_len:
        return samples.astype(np.float32, copy=True)

    w_rise = (0.5 * (1.0 - np.cos(np.pi * np.arange(hop_out, dtype=np.float32) / float(hop_out)))).astype(np.float32)
    w_fall = (1.0 - w_rise).astype(np.float32)

    pieces: List[np.ndarray] = [samples[:hop_out].astype(np.float32, copy=True)]
    prev_in_pos = 0
    step_idx = 1

    while True:
        target_in = int(round(step_idx * hop_in))
        if target_in + win_len > in_len:
            break

        natural_start = prev_in_pos + hop_out
        if natural_start + hop_out > in_len:
            break

        lo = max(0, target_in - search_rad)
        hi = min(in_len - win_len, target_in + search_rad)
        best_in = target_in

        ref_f32 = samples[natural_start : natural_start + hop_out]
        if hi > lo:
            ref = ref_f32.astype(np.float64)
            ref_norm = float(np.linalg.norm(ref))
            cand_region = samples[lo : hi + hop_out].astype(np.float64)
            if ref_norm > 1e-7 and cand_region.size >= hop_out:
                n_lags = hi - lo + 1
                nfft = 1 << (cand_region.size + hop_out - 1).bit_length()
                cc = np.fft.irfft(
                    np.fft.rfft(cand_region, nfft) * np.conj(np.fft.rfft(ref, nfft)),
                    nfft,
                )[:n_lags]
                cs = np.concatenate(([0.0], np.cumsum(cand_region * cand_region)))
                win_energy = cs[hop_out : hop_out + n_lags] - cs[:n_lags]
                denom = np.sqrt(np.maximum(win_energy, 1e-12)) * ref_norm
                best_in = lo + int(np.argmax(cc / denom))

        cand_f32 = samples[best_in : best_in + hop_out]
        pieces.append(ref_f32 * w_fall + cand_f32 * w_rise)
        prev_in_pos = best_in
        step_idx += 1

    tail_start = prev_in_pos + hop_out
    if tail_start < in_len:
        tail_end = min(in_len, tail_start + hop_out)
        pieces.append(samples[tail_start:tail_end].astype(np.float32, copy=True))

    out = np.concatenate(pieces).astype(np.float32, copy=False)
    pk = float(np.max(np.abs(out))) if out.size else 0.0
    if pk > 0.96:
        out *= 0.96 / pk
    return out


def time_stretch_samples(samples: np.ndarray, sample_rate: int, speed: float) -> np.ndarray:
    """Pitch-preserving speech time-stretch (FFmpeg atempo primary, 1-sample-exact FFT WSOLA fallback)."""
    s = clamp_chunk_speed(speed)
    if abs(s - 1.0) < 0.005 or len(samples) < 2048:
        return samples
    ff_out = _stretch_with_ffmpeg_atempo(samples, sample_rate, s)
    if ff_out is not None:
        return ff_out
    return _time_stretch_wsola_exact(samples, sample_rate, s)


def time_stretch_wav_bytes(wav_bytes: bytes, speed: float) -> bytes:
    s = clamp_chunk_speed(speed)
    if abs(s - 1.0) < 0.005:
        return wav_bytes
    samples, sr = decode_wav_mono(wav_bytes)
    stretched = time_stretch_samples(samples, sr, s)
    return encode_pcm24_wav(stretched, sr)


def _trim_silence_edges(samples: np.ndarray, sample_rate: int) -> np.ndarray:
    """10ms RMS window trim, -52 dBFS floor, 25ms head / 35ms tail guard."""
    n = len(samples)
    if n < int(sample_rate * 0.05) or sample_rate <= 0:
        return samples

    win = max(1, int(round((sample_rate * 10.0) / 1000.0)))
    pad = (-n) % win
    padded = np.pad(samples.astype(np.float64), (0, pad)) if pad else samples.astype(np.float64)
    frames = padded.reshape(-1, win)
    frame_rms = np.sqrt(np.mean(frames * frames, axis=1))
    peak_rms = float(np.max(frame_rms)) if frame_rms.size else 0.0
    if peak_rms <= 0.0:
        return samples

    rms_thresh = max(peak_rms * 0.03, 10.0 ** (-52.0 / 20.0))
    active = np.flatnonzero(frame_rms >= rms_thresh)
    if active.size == 0:
        return samples

    first_frame = int(active[0])
    last_frame = int(active[-1])
    if first_frame >= last_frame and active.size <= 1:
        return samples

    head_guard = int(round((sample_rate * SILENCE_HEAD_GUARD_MS) / 1000.0))
    tail_guard = int(round((sample_rate * SILENCE_TAIL_GUARD_MS) / 1000.0))
    start = max(0, first_frame * win - head_guard)
    end = min(n, (last_frame + 1) * win + tail_guard)
    if end - start < int(sample_rate * 0.05):
        return samples
    return samples[start:end]


def _apply_edge_fades(samples: np.ndarray, sample_rate: int, fade_ms: float = CHUNK_EDGE_FADE_MS) -> np.ndarray:
    """Smooth raised-cosine fade-in/fade-out."""
    n = len(samples)
    fade_len = min(n // 4, max(16, int(round(sample_rate * fade_ms / 1000.0))))
    if fade_len <= 1:
        return samples
    out = samples.copy()
    ramp = (0.5 * (1.0 - np.cos(np.pi * np.arange(fade_len, dtype=np.float32) / float(fade_len)))).astype(np.float32)
    out[:fade_len] *= ramp
    out[-fade_len:] *= ramp[::-1]
    return out


def _active_rms_dbfs(samples: np.ndarray) -> float:
    if len(samples) == 0:
        return -90.0
    abs_s = np.abs(samples)
    peak = float(np.max(abs_s))
    if peak < 1e-6:
        return -90.0
    thresh = max(peak * 0.015, 10.0 ** (-60.0 / 20.0))
    active = samples[abs_s >= thresh]
    if len(active) < 64:
        active = samples
    rms = float(np.sqrt(np.mean(active.astype(np.float64) ** 2)))
    if rms < 1e-7:
        return -90.0
    return round(20.0 * math.log10(rms), 2)


def _peak_dbfs(samples: np.ndarray) -> float:
    if len(samples) == 0:
        return -90.0
    peak = float(np.max(np.abs(samples)))
    if peak < 1e-7:
        return -90.0
    return 20.0 * math.log10(peak)


def measure_wav_metrics(wav_bytes: bytes, text: str, median_f0_hz: float = 0.0) -> Dict[str, Any]:
    samples, sr = decode_wav_mono(wav_bytes)
    seconds = round(len(samples) / float(sr), 3) if sr > 0 else 0.0
    char_count = max(1, len(text.strip()))
    cps = round(char_count / max(seconds, 0.1), 2)
    active_rms = _active_rms_dbfs(samples)
    clipped_ratio = round(float(np.mean(np.abs(samples) >= CLIP_THRESHOLD)), 5) if len(samples) else 0.0
    return {
        "seconds": seconds,
        "charsPerSecond": cps,
        "medianF0Hz": round(float(median_f0_hz or 0.0), 1),
        "activeRmsDbfs": active_rms,
        "clippedRatio": clipped_ratio,
        "sampleRate": sr,
    }


def get_punctuation_pause_ms(text: str) -> int:
    trimmed = (text or "").strip()
    if not trimmed:
        return 300
    last = trimmed[-1]
    if last in ("။", ".", "?", "!"):
        return 420
    if last in ("၊", ",", ";", ":"):
        return 260
    return 320


def measure_integrated_lufs(samples: np.ndarray, sample_rate: int) -> float:
    """ITU-R BS.1770-4 K-weighted gated integrated LUFS."""
    n = len(samples)
    if n == 0 or sample_rate <= 0:
        return float("-inf")

    if sample_rate == 48_000:
        k = _biquad_filter(
            samples,
            (1.53512485958697, -2.69169618940638, 1.19839281085285),
            (1.0, -1.69065929318241, 0.73248077421585),
        )
        k = _biquad_filter(
            k,
            (1.0, -2.0, 1.0),
            (1.0, -1.99004745483398, 0.99007225036621),
        ).astype(np.float64)
    else:
        k = np.asarray(samples, dtype=np.float64)

    block_samples = int(round(sample_rate * 0.4))
    hop_samples = max(1, int(round(sample_rate * 0.1)))
    if n < block_samples:
        mean_sq = float(np.mean(k * k))
        return (-0.691 + 10.0 * math.log10(mean_sq)) if mean_sq > 0.0 else float("-inf")

    cs = np.concatenate(([0.0], np.cumsum(k * k)))
    starts = np.arange(0, n - block_samples + 1, hop_samples)
    mean_sqs = (cs[starts + block_samples] - cs[starts]) / float(block_samples)
    valid = mean_sqs > 0.0
    if not np.any(valid):
        return float("-inf")

    mean_sqs = mean_sqs[valid]
    loudnesses = -0.691 + 10.0 * np.log10(mean_sqs)
    abs_gated = mean_sqs[loudnesses > -70.0]
    if abs_gated.size == 0:
        return float("-inf")

    rel_gate = -0.691 + 10.0 * math.log10(float(np.mean(abs_gated))) - 10.0
    rel_gated = abs_gated[(-0.691 + 10.0 * np.log10(abs_gated)) > rel_gate]
    if rel_gated.size == 0:
        return float("-inf")

    return -0.691 + 10.0 * math.log10(float(np.mean(rel_gated)))


def _apply_gentle_opto_leveler(
    samples: np.ndarray,
    sample_rate: int,
    ratio: float = 1.9,
    knee_db: float = 6.0,
    max_gr_db: float = 3.5,
    attack_ms: float = 26.0,
    release_ms: float = 250.0,
) -> np.ndarray:
    """
    Stage 1: Gentle opto-style vocal leveler (slow 26ms attack preserves natural consonants,
    smooth 250ms release prevents pumping or AM grit). Smoothly tames loud peaks by <= 3.5 dB.
    """
    n = len(samples)
    if n < int(sample_rate * 0.25) or sample_rate <= 0:
        return samples.astype(np.float32, copy=True)

    active_rms = _active_rms_dbfs(samples)
    if active_rms <= -50.0:
        return samples.astype(np.float32, copy=True)

    # Set threshold 1.2 dB above active speech RMS so loud phrases level smoothly before the peak limiter
    thresh_db = active_rms + 1.2
    block = max(1, int(round(sample_rate * 0.010)))  # 10ms RMS detector
    num_blocks = (n + block - 1) // block
    pad = num_blocks * block - n
    x = np.asarray(samples, dtype=np.float64)
    padded = np.pad(x, (0, pad)) if pad else x
    blk_rms = np.sqrt(np.mean(padded.reshape(num_blocks, block) ** 2, axis=1))
    blk_db = 20.0 * np.log10(np.maximum(blk_rms, 1e-7))

    half_knee = knee_db * 0.5
    target_gr = np.zeros(num_blocks, dtype=np.float64)
    slope = 1.0 - (1.0 / max(1.01, ratio))
    for i in range(num_blocks):
        over = float(blk_db[i]) - thresh_db
        if over <= -half_knee:
            gr = 0.0
        elif over >= half_knee:
            gr = over * slope
        else:
            x_k = over + half_knee
            gr = slope * (x_k * x_k) / (2.0 * knee_db)
        target_gr[i] = min(max_gr_db, max(0.0, gr))

    if float(np.max(target_gr)) < 0.05:
        return samples.astype(np.float32, copy=True)

    dt_ms = (block / float(sample_rate)) * 1000.0
    att_c = 1.0 - math.exp(-dt_ms / max(1.0, attack_ms))
    rel_c = 1.0 - math.exp(-dt_ms / max(10.0, release_ms))

    smooth_gr = np.empty(num_blocks, dtype=np.float64)
    cur = 0.0
    for i in range(num_blocks):
        t_gr = float(target_gr[i])
        coeff = att_c if t_gr > cur else rel_c
        cur += (t_gr - cur) * coeff
        smooth_gr[i] = cur

    gain_blocks = 10.0 ** (-smooth_gr / 20.0)
    if num_blocks >= 3:
        gain_blocks = np.convolve(np.pad(gain_blocks, (1, 1), mode="edge"), [0.25, 0.5, 0.25], mode="valid")
    block_centers = (np.arange(num_blocks, dtype=np.float64) + 0.5) * block
    sample_idx = np.arange(n, dtype=np.float64)
    gain_curve = np.interp(sample_idx, block_centers, gain_blocks)
    return (x * gain_curve).astype(np.float32)

def _apply_transparent_lookahead_limiter(
    samples: np.ndarray,
    sample_rate: int,
    ceiling_dbfs: float = MASTER_PEAK_TARGET_DBFS,
    attack_ms: float = 6.0,
    release_ms: float = 180.0,
) -> np.ndarray:
    """
    Stage 2: Ultra-clean broadcast lookahead limiter (5ms hold plateau + cosine-smoothed gain curve).
    Eliminates 1ms slope kinks and harmonic distortion on voiced transients.
    """
    n = len(samples)
    if n == 0 or sample_rate <= 0:
        return samples.astype(np.float32, copy=True)

    ceiling = float(10.0 ** (ceiling_dbfs / 20.0))
    x = np.asarray(samples, dtype=np.float64)
    abs_x = np.abs(x)
    if float(np.max(abs_x)) <= ceiling:
        return x.astype(np.float32)

    block = max(1, int(round(sample_rate * 0.001)))
    num_blocks = (n + block - 1) // block
    pad = num_blocks * block - n
    padded = np.pad(abs_x, (0, pad)) if pad else abs_x
    block_peaks = padded.reshape(num_blocks, block).max(axis=1)

    # 5ms symmetric peak-hold plateau so smooth gain curve reaches full attenuation before peak arrives
    if num_blocks >= 5:
        p = np.pad(block_peaks, (2, 2), mode="edge")
        held_peaks = np.maximum.reduce([p[0:-4], p[1:-3], p[2:-2], p[3:-1], p[4:]])
    elif num_blocks >= 3:
        p = np.pad(block_peaks, (1, 1), mode="edge")
        held_peaks = np.maximum.reduce([p[0:-2], p[1:-1], p[2:]])
    else:
        held_peaks = block_peaks

    req_gain = np.where(held_peaks > ceiling, ceiling / np.maximum(held_peaks, 1e-12), 1.0)

    dt_ms = (block / float(sample_rate)) * 1000.0
    att_coeff = 1.0 - math.exp(-dt_ms / max(0.5, attack_ms))
    rel_coeff = 1.0 - math.exp(-dt_ms / max(5.0, release_ms))

    g_back = np.empty(num_blocks, dtype=np.float64)
    g = 1.0
    for i in range(num_blocks - 1, -1, -1):
        r = float(req_gain[i])
        if r < g:
            g = r
        else:
            g += (r - g) * att_coeff
            if g > r:
                g = r
        g_back[i] = g

    g_env = np.empty(num_blocks, dtype=np.float64)
    g = 1.0
    for i in range(num_blocks):
        r = float(g_back[i])
        if r < g:
            g = r
        else:
            g += (r - g) * rel_coeff
            if g > r:
                g = r
        g_env[i] = g

    # Smooth 1ms envelope corners inside the 5ms hold plateau so gain curve is C1-smooth (zero AM grit)
    if num_blocks >= 5:
        g_env = np.convolve(np.pad(g_env, (1, 1), mode="edge"), [0.25, 0.5, 0.25], mode="valid")

    block_centers = (np.arange(num_blocks, dtype=np.float64) + 0.5) * block
    sample_idx = np.arange(n, dtype=np.float64)
    gain_curve = np.interp(sample_idx, block_centers, g_env)
    out = x * gain_curve

    final_peak = float(np.max(np.abs(out)))
    if final_peak > ceiling:
        out *= ceiling / final_peak

    return out.astype(np.float32)

def compute_timbre_fingerprint(samples: np.ndarray, sample_rate: int, n_mels: int = 24) -> List[float]:
    """Fast numpy-only 24-band Log-Mel spectral envelope over active speech frames (JSON-safe list)."""
    if samples is None or len(samples) < 512 or sample_rate <= 0:
        return []
    x = np.asarray(samples, dtype=np.float32)
    win = max(256, int(round(sample_rate * 0.025)))
    hop = max(128, win // 2)
    if len(x) < win:
        return []
    n_fft = 1 << (win - 1).bit_length()
    n_frames = 1 + (len(x) - win) // hop
    if n_frames <= 0:
        return []
    # Cap analyzed frames to keep runtime < 5ms even on long clips
    step = max(1, n_frames // 200)
    idx = np.arange(0, n_frames, step)
    starts = idx * hop
    frames = np.stack([x[s : s + win] for s in starts], axis=0)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    peak_rms = float(np.max(rms)) if rms.size else 0.0
    if peak_rms <= 1e-6:
        return []
    active = frames[rms >= max(peak_rms * 0.12, 10.0 ** (-42.0 / 20.0))]
    if active.shape[0] < 3:
        active = frames

    window = np.hanning(win).astype(np.float32)
    power = np.abs(np.fft.rfft(active * window[None, :], n=n_fft, axis=1)) ** 2
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / float(sample_rate))

    def _hz_to_mel(hz: float) -> float:
        return 2595.0 * math.log10(1.0 + hz / 700.0)

    def _mel_to_hz(mel: float) -> float:
        return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)

    f_lo = 120.0
    f_hi = min(6800.0, sample_rate * 0.45)
    if f_hi <= f_lo + 200.0:
        return []
    mel_pts = np.linspace(_hz_to_mel(f_lo), _hz_to_mel(f_hi), n_mels + 2)
    hz_pts = np.array([_mel_to_hz(float(m)) for m in mel_pts], dtype=np.float32)

    fb = np.zeros((n_mels, len(freqs)), dtype=np.float32)
    for m in range(n_mels):
        left, center, right = hz_pts[m], hz_pts[m + 1], hz_pts[m + 2]
        up = (freqs - left) / max(1e-6, center - left)
        down = (right - freqs) / max(1e-6, right - center)
        fb[m] = np.maximum(0.0, np.minimum(up, down))

    mel_spec = np.matmul(power, fb.T) + 1e-8
    log_mel = np.log(mel_spec)
    # Subtract per-frame mean to make fingerprint invariant to loudness changes
    log_mel = log_mel - np.mean(log_mel, axis=1, keepdims=True)
    vec = np.mean(log_mel, axis=0)
    norm = float(np.linalg.norm(vec))
    if not math.isfinite(norm) or norm < 1e-6:
        return []
    vec = vec / norm
    return [round(float(v), 4) for v in vec]


def timbre_cosine_distance(vec_a: Optional[List[float]], vec_b: Optional[List[float]]) -> float:
    """Cosine distance in [0, 2] between two normalized timbre fingerprints (0 = identical timbre)."""
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    a = np.asarray(vec_a, dtype=np.float32)
    b = np.asarray(vec_b, dtype=np.float32)
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na < 1e-6 or nb < 1e-6:
        return 0.0
    sim = float(np.dot(a, b) / (na * nb))
    return max(0.0, min(2.0, 1.0 - sim))


def _apply_gentle_deesser(
    samples: np.ndarray,
    sample_rate: int,
    max_reduction_db: float = 2.5,
) -> np.ndarray:
    """Zero-phase split-band dynamic de-esser targeting harsh Burmese sibilance (5.5-8.5 kHz)."""
    if len(samples) < 512 or sample_rate < 20000 or _scipy_butter is None or _scipy_sosfiltfilt is None:
        return samples

    hi_hz = min(8600.0, sample_rate * 0.42)
    if hi_hz <= 5800.0:
        return samples
    sos = _scipy_butter(2, [5500.0, hi_hz], btype="bandpass", fs=float(sample_rate), output="sos")
    sib_band = _scipy_sosfiltfilt(sos, samples.astype(np.float64)).astype(np.float32)

    block = max(1, int(round(sample_rate * 0.008)))  # 8ms detector
    n_blk = (len(samples) + block - 1) // block
    pad_len = n_blk * block - len(samples)
    full_pad = np.pad(samples, (0, pad_len)).reshape(n_blk, block)
    sib_pad = np.pad(sib_band, (0, pad_len)).reshape(n_blk, block)

    full_rms = np.sqrt(np.mean(full_pad * full_pad, axis=1) + 1e-12)
    sib_rms = np.sqrt(np.mean(sib_pad * sib_pad, axis=1) + 1e-12)
    active_full = full_rms[full_rms > 0.015]
    if active_full.size < 5:
        return samples

    ratio = sib_rms / (full_rms + 1e-5)
    sib_thresh_abs = float(np.percentile(active_full, 65.0)) * 0.18
    gain_blk = np.ones(n_blk, dtype=np.float32)
    min_gain = float(10.0 ** (-max_reduction_db / 20.0))

    for i in range(n_blk):
        if sib_rms[i] > sib_thresh_abs and ratio[i] > 0.30:
            excess = (ratio[i] - 0.30) / 0.35
            red_db = min(max_reduction_db, excess * max_reduction_db)
            gain_blk[i] = max(min_gain, float(10.0 ** (-red_db / 20.0)))

    if float(np.min(gain_blk)) >= 0.995:
        return samples

    sm = np.empty_like(gain_blk)
    cur = 1.0
    for i in range(n_blk):
        target = float(gain_blk[i])
        coeff = 0.35 if target < cur else 0.14
        cur += (target - cur) * coeff
        sm[i] = cur
    if n_blk >= 3:
        sm = np.convolve(np.pad(sm, (1, 1), mode="edge"), [0.25, 0.5, 0.25], mode="valid").astype(np.float32)

    x_blk = (np.arange(n_blk, dtype=np.float32) + 0.5) * block
    x_smp = np.arange(len(samples), dtype=np.float32)
    gain_smp = np.interp(x_smp, x_blk, sm).astype(np.float32)
    return (samples - sib_band * (1.0 - gain_smp)).astype(np.float32)

def _generate_comfort_pause(num_samples: int, sample_rate: int, seed: int = 0) -> np.ndarray:
    """Ultra-subtle -78 dBFS warm comfort floor for mastered pauses so headphones never hear dead-zero clicks."""
    if num_samples <= 0:
        return np.zeros(0, dtype=np.float32)
    rng = np.random.default_rng(1337 + seed)
    white = rng.standard_normal(num_samples).astype(np.float32)
    # One-pole LPF ~350 Hz for soft room warmth
    rc = 1.0 / (2.0 * math.pi * 350.0)
    dt = 1.0 / float(max(8000, sample_rate))
    alpha = dt / (rc + dt)
    if _scipy_lfilter is not None:
        warm = _scipy_lfilter([alpha], [1.0, -(1.0 - alpha)], white).astype(np.float32)
    else:
        warm = white * 0.25
    rms = float(np.sqrt(np.mean(warm * warm))) + 1e-9
    target_rms = float(10.0 ** (-78.0 / 20.0))
    floor = warm * (target_rms / rms)
    fade = min(int(sample_rate * 0.015), num_samples // 3)
    if fade > 1:
        ramp = 0.5 * (1.0 - np.cos(np.pi * np.arange(fade, dtype=np.float32) / float(fade)))
        floor[:fade] *= ramp
        floor[-fade:] *= ramp[::-1]
    return floor.astype(np.float32)


def _normalize_master_peak(samples: np.ndarray, sample_rate: int) -> np.ndarray:
    if len(samples) == 0:
        return samples
    peak = float(np.max(np.abs(samples)))
    target_peak = 10.0 ** (MASTER_PEAK_TARGET_DBFS / 20.0)
    out = samples.astype(np.float32, copy=True)
    if peak > 1e-6:
        gain = min(target_peak / peak, 10.0 ** (6.0 / 20.0))
        if peak > target_peak or gain > 1.01:
            out = (out * gain).astype(np.float32)
    return _apply_edge_fades(out, sample_rate, fade_ms=MASTER_FADE_MS)


def _master_loudness(samples: np.ndarray, sample_rate: int, loudness_target: str) -> np.ndarray:
    """
    Natural Studio Voice Mastering (distortion-free):
      1) Zero-phase split-band de-esser (tames harsh sibilance only)
      2) Smooth opto vocal leveler (slow 26ms/250ms dynamics, zero AM distortion)
      3) Headroom-strict LUFS gain + smooth 5ms-lookahead peak safety limiter
         (caps max peak limiting to <= 2.2 dB so voice stays 100% clean and never raspy)
    """
    if len(samples) == 0 or loudness_target == "raw":
        return _normalize_master_peak(samples, sample_rate)

    target_lufs = -14.0 if loudness_target == "youtube" else -16.0
    deessed = _apply_gentle_deesser(samples, sample_rate)
    leveled = _apply_gentle_opto_leveler(deessed, sample_rate)
    input_lufs = measure_integrated_lufs(leveled, sample_rate)
    if not math.isfinite(input_lufs):
        return _normalize_master_peak(leveled, sample_rate)

    desired_gain_db = max(-12.0, min(8.0, target_lufs - input_lufs))

    win = max(1, int(round(sample_rate * 0.010)))
    n_blk = len(leveled) // win
    max_peak = float(np.max(np.abs(leveled)))
    if n_blk >= 10:
        blk_peaks = np.max(np.abs(leveled[: n_blk * win].reshape(n_blk, win)), axis=1)
        active_peaks = blk_peaks[blk_peaks > 0.02]
        p99_peak = float(np.percentile(active_peaks, 99.0)) if active_peaks.size >= 10 else max_peak
    else:
        p99_peak = max_peak

    p99_peak_db = 20.0 * math.log10(max(1e-7, p99_peak))
    max_peak_db = 20.0 * math.log10(max(1e-7, max_peak))
    # Cap both p99 speech (<= 1.2 dB GR) and absolute worst peak (<= 2.2 dB GR) so limiter stays 100% transparent
    p99_gain_cap_db = (MASTER_PEAK_TARGET_DBFS - p99_peak_db) + 1.2
    abs_peak_gain_cap_db = (MASTER_PEAK_TARGET_DBFS - max_peak_db) + 2.2
    natural_gain_cap_db = min(p99_gain_cap_db, abs_peak_gain_cap_db)
    applied_gain_db = min(desired_gain_db, max(0.0, natural_gain_cap_db)) if desired_gain_db > 0 else desired_gain_db

    scaled = leveled.astype(np.float64) * (10.0 ** (applied_gain_db / 20.0))
    limited = _apply_transparent_lookahead_limiter(
        scaled,
        sample_rate,
        ceiling_dbfs=MASTER_PEAK_TARGET_DBFS,
        attack_ms=6.0,
        release_ms=180.0,
    )
    return _apply_edge_fades(limited, sample_rate, fade_ms=MASTER_FADE_MS)

def _apply_edge_fades_2d(stereo: np.ndarray, sample_rate: int, fade_ms: float = MASTER_FADE_MS) -> np.ndarray:
    if stereo.ndim != 2 or stereo.shape[0] < 4 or sample_rate <= 0:
        return stereo.astype(np.float32, copy=True)
    out = stereo.astype(np.float32, copy=True)
    fade_len = min(int(round(sample_rate * fade_ms / 1000.0)), out.shape[0] // 3)
    if fade_len > 1:
        ramp = 0.5 * (1.0 - np.cos(np.pi * np.arange(fade_len, dtype=np.float32) / float(fade_len)))
        out[:fade_len, :] *= ramp[:, None]
        out[-fade_len:, :] *= ramp[::-1, None]
    return out


def _linked_lookahead_limiter_2d(
    stereo: np.ndarray,
    sample_rate: int,
    ceiling_dbfs: float = MASTER_PEAK_TARGET_DBFS,
    attack_ms: float = 6.0,
    release_ms: float = 180.0,
) -> np.ndarray:
    """Stereo-linked broadcast lookahead limiter (zero stereo image shift, C1-smooth gain)."""
    n = stereo.shape[0]
    if n == 0 or sample_rate <= 0:
        return stereo.astype(np.float32, copy=True)
    ceiling = float(10.0 ** (ceiling_dbfs / 20.0))
    x = np.asarray(stereo, dtype=np.float64)
    abs_x = np.maximum(np.abs(x[:, 0]), np.abs(x[:, 1]))
    if float(np.max(abs_x)) <= ceiling:
        return x.astype(np.float32)

    block = max(1, int(round(sample_rate * 0.001)))
    num_blocks = (n + block - 1) // block
    pad = num_blocks * block - n
    padded = np.pad(abs_x, (0, pad)) if pad else abs_x
    block_peaks = padded.reshape(num_blocks, block).max(axis=1)

    if num_blocks >= 5:
        p = np.pad(block_peaks, (2, 2), mode="edge")
        held_peaks = np.maximum.reduce([p[0:-4], p[1:-3], p[2:-2], p[3:-1], p[4:]])
    elif num_blocks >= 3:
        p = np.pad(block_peaks, (1, 1), mode="edge")
        held_peaks = np.maximum.reduce([p[0:-2], p[1:-1], p[2:]])
    else:
        held_peaks = block_peaks

    req_gain = np.where(held_peaks > ceiling, ceiling / np.maximum(held_peaks, 1e-12), 1.0)
    dt_ms = (block / float(sample_rate)) * 1000.0
    att_coeff = 1.0 - math.exp(-dt_ms / max(0.5, attack_ms))
    rel_coeff = 1.0 - math.exp(-dt_ms / max(5.0, release_ms))

    g_back = np.empty(num_blocks, dtype=np.float64)
    g = 1.0
    for i in range(num_blocks - 1, -1, -1):
        r = float(req_gain[i])
        if r < g:
            g = r
        else:
            g += (r - g) * att_coeff
            if g > r:
                g = r
        g_back[i] = g

    g_env = np.empty(num_blocks, dtype=np.float64)
    g = 1.0
    for i in range(num_blocks):
        r = float(g_back[i])
        if r < g:
            g = r
        else:
            g += (r - g) * rel_coeff
            if g > r:
                g = r
        g_env[i] = g

    if num_blocks >= 5:
        g_env = np.convolve(np.pad(g_env, (1, 1), mode="edge"), [0.25, 0.5, 0.25], mode="valid")

    block_centers = (np.arange(num_blocks, dtype=np.float64) + 0.5) * block
    sample_idx = np.arange(n, dtype=np.float64)
    gain_curve = np.interp(sample_idx, block_centers, g_env)
    out = x * gain_curve[:, None]

    final_peak = float(np.max(np.abs(out)))
    if final_peak > ceiling:
        out *= ceiling / final_peak
    return out.astype(np.float32)


def _master_loudness_stereo(stereo: np.ndarray, sample_rate: int, loudness_target: str) -> np.ndarray:
    """Stereo-linked studio mastering: zero-phase de-esser + linked opto leveler + linked lookahead limiter."""
    if stereo.shape[0] == 0:
        return stereo.astype(np.float32, copy=True)

    if loudness_target == "raw":
        ceiling = float(10.0 ** (MASTER_PEAK_TARGET_DBFS / 20.0))
        pk = float(np.max(np.abs(stereo)))
        out = stereo.astype(np.float32, copy=True)
        if pk > ceiling:
            out *= ceiling / pk
        return _apply_edge_fades_2d(out, sample_rate, fade_ms=MASTER_FADE_MS)

    target_lufs = -14.0 if loudness_target == "youtube" else -16.0
    left = _apply_gentle_deesser(stereo[:, 0], sample_rate)
    right = _apply_gentle_deesser(stereo[:, 1], sample_rate)

    # Constant-power mono detector for linked opto gain & LUFS measurement
    mono_det = ((left.astype(np.float64) + right.astype(np.float64)) * math.sqrt(0.5)).astype(np.float32)
    leveled_mono = _apply_gentle_opto_leveler(mono_det, sample_rate)

    # Apply smooth linked opto gain ratio to both L and R without shifting stereo pan
    n = len(mono_det)
    block = max(1, int(round(sample_rate * 0.010)))
    n_blk = (n + block - 1) // block
    pad = n_blk * block - n
    m_in_rms = np.sqrt(np.mean(np.pad(mono_det.astype(np.float64), (0, pad)).reshape(n_blk, block) ** 2, axis=1) + 1e-12)
    m_out_rms = np.sqrt(np.mean(np.pad(leveled_mono.astype(np.float64), (0, pad)).reshape(n_blk, block) ** 2, axis=1) + 1e-12)
    opto_ratio_blk = np.where(m_in_rms > 1e-4, np.clip(m_out_rms / m_in_rms, 0.5, 1.0), 1.0)
    if n_blk >= 3:
        opto_ratio_blk = np.convolve(np.pad(opto_ratio_blk, (1, 1), mode="edge"), [0.25, 0.5, 0.25], mode="valid")
    x_blk = (np.arange(n_blk, dtype=np.float64) + 0.5) * block
    opto_gain = np.interp(np.arange(n, dtype=np.float64), x_blk, opto_ratio_blk).astype(np.float32)

    leveled = np.stack([left * opto_gain, right * opto_gain], axis=1)
    leveled_det = ((leveled[:, 0].astype(np.float64) + leveled[:, 1].astype(np.float64)) * math.sqrt(0.5)).astype(np.float32)
    input_lufs = measure_integrated_lufs(leveled_det, sample_rate)
    if not math.isfinite(input_lufs):
        ceiling = float(10.0 ** (MASTER_PEAK_TARGET_DBFS / 20.0))
        pk = float(np.max(np.abs(leveled)))
        if pk > ceiling:
            leveled = leveled * (ceiling / pk)
        return _apply_edge_fades_2d(leveled, sample_rate, fade_ms=MASTER_FADE_MS)

    desired_gain_db = max(-12.0, min(8.0, target_lufs - input_lufs))
    abs_lr = np.maximum(np.abs(leveled[:, 0]), np.abs(leveled[:, 1]))
    max_peak = float(np.max(abs_lr))
    n_pblk = len(abs_lr) // block
    if n_pblk >= 10:
        blk_peaks = np.max(abs_lr[: n_pblk * block].reshape(n_pblk, block), axis=1)
        active_peaks = blk_peaks[blk_peaks > 0.02]
        p99_peak = float(np.percentile(active_peaks, 99.0)) if active_peaks.size >= 10 else max_peak
    else:
        p99_peak = max_peak

    p99_peak_db = 20.0 * math.log10(max(1e-7, p99_peak))
    max_peak_db = 20.0 * math.log10(max(1e-7, max_peak))
    p99_cap = (MASTER_PEAK_TARGET_DBFS - p99_peak_db) + 1.2
    abs_cap = (MASTER_PEAK_TARGET_DBFS - max_peak_db) + 2.2
    applied_gain_db = min(desired_gain_db, max(0.0, min(p99_cap, abs_cap))) if desired_gain_db > 0 else desired_gain_db

    scaled = leveled.astype(np.float64) * (10.0 ** (applied_gain_db / 20.0))
    limited = _linked_lookahead_limiter_2d(
        scaled,
        sample_rate,
        ceiling_dbfs=MASTER_PEAK_TARGET_DBFS,
        attack_ms=6.0,
        release_ms=180.0,
    )
    return _apply_edge_fades_2d(limited, sample_rate, fade_ms=MASTER_FADE_MS)


def _equal_power_pan_gains(pan: float) -> Tuple[float, float]:
    p = max(-1.0, min(1.0, float(pan or 0.0)))
    angle = (p + 1.0) * (math.pi * 0.25)
    return math.cos(angle), math.sin(angle)


def _prepare_timeline_chunks(
    chunk_items: List[Dict[str, Any]],
    speaker_switch_pause_ms: Optional[int] = None,
) -> Tuple[int, int, List[Dict[str, Any]]]:
    """
    Decode, clean, level-match (speaker-aware), and compute sample-accurate timeline positions
    (supporting both positive pauses and negative cross-talk overlaps up to -400ms).
    """
    decoded: List[Tuple[np.ndarray, int, Dict[str, Any]]] = []
    target_sr = 0
    for item in chunk_items:
        samples, sr = decode_wav_mono(item["wav_bytes"])
        if target_sr == 0:
            target_sr = sr
        elif sr != target_sr and len(samples) > 1:
            if _scipy_resample_poly is not None:
                g = math.gcd(int(target_sr), int(sr))
                samples = _scipy_resample_poly(samples, int(target_sr) // g, int(sr) // g).astype(np.float32)
            else:
                new_len = max(1, int(round(len(samples) * (target_sr / float(sr)))))
                x_old = np.linspace(0.0, 1.0, len(samples), dtype=np.float32)
                x_new = np.linspace(0.0, 1.0, new_len, dtype=np.float32)
                samples = np.interp(x_new, x_old, samples).astype(np.float32)

        cleaned = _clean_chunk_samples(samples, target_sr)
        cleaned = _trim_silence_edges(cleaned, target_sr)
        speed = clamp_chunk_speed(item.get("speed"))
        if abs(speed - 1.0) >= 0.005:
            cleaned = time_stretch_samples(cleaned, target_sr, speed)
        cleaned = _apply_edge_fades(cleaned, target_sr, fade_ms=CHUNK_EDGE_FADE_MS)
        decoded.append((cleaned, target_sr, item))

    rms_values = [_active_rms_dbfs(s) for s, _, _ in decoded]
    peak_values = [_peak_dbfs(s) for s, _, _ in decoded]

    # Detect multi-speaker for balanced cross-speaker loudness matching
    spk_ids = {str(item.get("speakerId") or "") for _, _, item in decoded if item.get("speakerId")}
    is_multi_speaker = len(spk_ids) >= 2
    max_adj_db = 6.0 if is_multi_speaker else CHUNK_LEVEL_MAX_ADJUSTMENT_DB

    if is_multi_speaker:
        per_spk_rms: Dict[str, List[float]] = {}
        for idx, (_, _, item) in enumerate(decoded):
            r = rms_values[idx]
            if r > -50.0:
                sid = str(item.get("speakerId") or "__default__")
                per_spk_rms.setdefault(sid, []).append(r)
        spk_medians = [float(np.median(vals)) for vals in per_spk_rms.values() if vals]
        target_rms = float(np.median(spk_medians)) if len(spk_medians) >= 2 else None
    else:
        valid_rms = [r for r in rms_values if r > -50.0]
        target_rms = float(np.median(valid_rms)) if len(valid_rms) >= 2 else None

    prepared: List[Dict[str, Any]] = []
    cursor_samples = 0
    total_samples = 0
    default_switch_ms = max(80, min(2000, int(speaker_switch_pause_ms))) if speaker_switch_pause_ms is not None else 260

    for idx, (samples, sr, item) in enumerate(decoded):
        chunk_rms = rms_values[idx]
        chunk_peak = peak_values[idx]
        if target_rms is not None and chunk_rms > -50.0 and chunk_peak > -80.0:
            requested_db = max(-max_adj_db, min(max_adj_db, target_rms - chunk_rms))
            peak_safe_db = MASTER_PEAK_TARGET_DBFS - chunk_peak
            adjustment_db = min(requested_db, peak_safe_db)
            if abs(adjustment_db) >= 0.1:
                matched = (samples * float(10.0 ** (adjustment_db / 20.0))).astype(np.float32)
            else:
                matched = samples
        else:
            matched = samples

        start_sample = cursor_samples
        end_sample = start_sample + len(samples)
        total_samples = max(total_samples, end_sample)

        is_last = idx == len(decoded) - 1
        if is_last:
            actual_pause_ms = 0
            next_cursor = end_sample
        else:
            explicit_pause = item.get("pauseAfterMs")
            next_samples = decoded[idx + 1][0]
            if explicit_pause is not None and int(explicit_pause) != 0:
                req_ms = int(explicit_pause)
                if req_ms < 0:
                    req_ms = max(-400, req_ms)
                else:
                    req_ms = max(60, min(5000, req_ms))
            else:
                next_item = decoded[idx + 1][2]
                cur_spk = item.get("speakerId")
                nxt_spk = next_item.get("speakerId")
                is_switch = bool(item.get("isSpeakerSwitchAfter")) or (
                    bool(cur_spk) and bool(nxt_spk) and cur_spk != nxt_spk
                )
                if is_switch:
                    req_ms = default_switch_ms
                else:
                    req_ms = max(60, min(5000, get_punctuation_pause_ms(str(item.get("text", "")))))

            if req_ms < 0:
                max_ov_samples = min(
                    int(round(sr * 0.40)),
                    int(len(samples) * 0.45),
                    int(len(next_samples) * 0.45),
                )
                ov_samples = min(abs(int(round(sr * req_ms / 1000.0))), max_ov_samples)
                next_cursor = max(start_sample + int(round(sr * 0.12)), end_sample - ov_samples)
                actual_pause_ms = -int(round((end_sample - next_cursor) * 1000.0 / float(sr)))
            else:
                gap_samples = int(round(sr * req_ms / 1000.0))
                next_cursor = end_sample + gap_samples
                actual_pause_ms = req_ms
                total_samples = max(total_samples, next_cursor)

        prepared.append(
            {
                "raw": samples,
                "matched": matched,
                "item": item,
                "startSample": start_sample,
                "endSample": end_sample,
                "timing": {
                    "masteredSeconds": round(len(samples) / float(sr), 3),
                    "masteredStartMs": int(round(start_sample * 1000.0 / float(sr))),
                    "masteredEndMs": int(round(end_sample * 1000.0 / float(sr))),
                    "actualPauseAfterMs": actual_pause_ms,
                },
            }
        )
        cursor_samples = next_cursor

    return target_sr, max(1, total_samples), prepared


def stitch_and_master_chunks(
    chunk_items: List[Dict[str, Any]],
    loudness_target: str = "youtube",
    stereo_pan: bool = False,
    speaker_switch_pause_ms: Optional[int] = None,
) -> Tuple[bytes, bytes, List[Dict[str, Any]]]:
    """
    Each item in chunk_items:
      { "wav_bytes": bytes, "text": str, "speed": float, "pauseAfterMs": Optional[int],
        "speakerId": Optional[str], "speakerName": Optional[str], "pan": Optional[float],
        "isSpeakerSwitchAfter": Optional[bool] }
    Returns (mastered_wav_bytes, raw_wav_bytes, timing_updates[{masteredSeconds, masteredStartMs, masteredEndMs, actualPauseAfterMs}])
    """
    if not chunk_items:
        raise ValueError("No chunk audio available to stitch.")

    target_sr, total_samples, prepared = _prepare_timeline_chunks(
        chunk_items, speaker_switch_pause_ms=speaker_switch_pause_ms
    )

    use_stereo = bool(stereo_pan) and any(
        abs(float(p["item"].get("pan") or 0.0)) >= 0.01 for p in prepared
    )

    raw_mono = np.zeros(total_samples, dtype=np.float32)
    timings: List[Dict[str, Any]] = []

    if use_stereo:
        matched_stereo = np.zeros((total_samples, 2), dtype=np.float32)
        for p in prepared:
            s, e = p["startSample"], p["endSample"]
            raw_mono[s:e] += p["raw"]
            g_l, g_r = _equal_power_pan_gains(float(p["item"].get("pan") or 0.0))
            matched_stereo[s:e, 0] += p["matched"] * float(g_l)
            matched_stereo[s:e, 1] += p["matched"] * float(g_r)
            timings.append(p["timing"])

        mastered_out = _master_loudness_stereo(matched_stereo, target_sr, loudness_target or "youtube")
    else:
        matched_mono = np.zeros(total_samples, dtype=np.float32)
        for p in prepared:
            s, e = p["startSample"], p["endSample"]
            raw_mono[s:e] += p["raw"]
            matched_mono[s:e] += p["matched"]
            timings.append(p["timing"])

        mastered_out = _master_loudness(matched_mono, target_sr, loudness_target or "youtube")

    raw_peak = float(np.max(np.abs(raw_mono))) if raw_mono.size else 0.0
    if raw_peak > 0.985:
        raw_mono = (raw_mono * (0.985 / raw_peak)).astype(np.float32)

    return encode_pcm24_wav(mastered_out, target_sr), encode_pcm24_wav(raw_mono, target_sr), timings


def build_speaker_stems(
    chunk_items: List[Dict[str, Any]],
    loudness_target: str = "youtube",
    speaker_switch_pause_ms: Optional[int] = None,
) -> Dict[str, Dict[str, Any]]:
    """
    Build sample-aligned, equal-length mono 24-bit WAV stems per speaker (for video editors / DAWs).
    Returns { speakerId: { "speakerId": str, "speakerName": str, "chunkCount": int, "wav_bytes": bytes } }.
    """
    if not chunk_items:
        raise ValueError("No chunk audio available to export stems.")

    target_sr, total_samples, prepared = _prepare_timeline_chunks(
        chunk_items, speaker_switch_pause_ms=speaker_switch_pause_ms
    )

    # Compute the same reference gain/ceiling across the combined mono mix so stems sum naturally
    mix_mono = np.zeros(total_samples, dtype=np.float32)
    speakers_meta: Dict[str, Dict[str, Any]] = {}
    for p in prepared:
        s, e = p["startSample"], p["endSample"]
        mix_mono[s:e] += p["matched"]
        sid = str(p["item"].get("speakerId") or "spk_main")
        sname = str(p["item"].get("speakerName") or "Main Speaker")
        if sid not in speakers_meta:
            speakers_meta[sid] = {"speakerId": sid, "speakerName": sname, "chunkCount": 0, "buf": np.zeros(total_samples, dtype=np.float32)}
        speakers_meta[sid]["buf"][s:e] += p["matched"]
        speakers_meta[sid]["chunkCount"] += 1

    stems_out: Dict[str, Dict[str, Any]] = {}
    for sid, meta in speakers_meta.items():
        mastered_stem = _master_loudness(meta["buf"], target_sr, loudness_target or "youtube")
        stems_out[sid] = {
            "speakerId": sid,
            "speakerName": meta["speakerName"],
            "chunkCount": meta["chunkCount"],
            "wav_bytes": encode_pcm24_wav(mastered_stem, target_sr),
        }
    return stems_out
