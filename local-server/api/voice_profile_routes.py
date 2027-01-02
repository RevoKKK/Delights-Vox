import base64
import io
import logging

logger = logging.getLogger("delights_vox.profiles")
import json
import os
import re
import secrets
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .audio_dsp import encode_pcm24_wav
from .paths import PROFILES_DIR, atomic_write_bytes, atomic_write_text, ensure_data_dirs

router = APIRouter()


def _local_iso_string() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _id_stamp() -> str:
    return f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}"


def _assert_profile_id(profile_id: str) -> None:
    if not re.match(r"^profile_[a-zA-Z0-9_-]+$", profile_id or ""):
        raise HTTPException(status_code=400, detail="Invalid voice profile id")


def _safe_filename(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", name or "reference.wav")
    cleaned = re.sub(r"_+", "_", cleaned).strip("._")
    return cleaned or "reference.wav"


def _atomic_write_text(path: Path, text: str) -> None:
    atomic_write_text(path, text)



def _atomic_write_bytes(path: Path, data: bytes) -> None:
    atomic_write_bytes(path, data)



def _decode_data_url(data_url: str) -> Tuple[str, bytes]:
    m = re.match(r"^data:(audio/[a-zA-Z0-9.+-]+);base64,(.+)$", (data_url or "").strip())
    if not m:
        raise HTTPException(status_code=400, detail="Voice profile requires a valid audio file")
    return m.group(1), base64.b64decode(m.group(2))


def _public_profile(record: Dict[str, Any]) -> Dict[str, Any]:
    created_at = str(record.get("createdAt") or _local_iso_string())
    return {
        "id": str(record.get("id") or ""),
        "name": str(record.get("name") or ""),
        "consentedAt": str(record.get("consentedAt") or created_at),
        "referenceFilename": str(record.get("referenceFilename") or record.get("referenceAudioFilename") or "reference.wav"),
        "referenceSize": int(record.get("referenceSize") or 0),
        "referenceText": str(record.get("referenceText") or ""),
        "qualityReport": record.get("qualityReport") or {},
        "preferredCloneMode": "balanced" if record.get("preferredCloneMode") == "balanced" else "high_fidelity",
        "preferredCloneStrength": float(record.get("preferredCloneStrength") if record.get("preferredCloneStrength") is not None else 2.0),
        "preferredDenoiseReference": bool(record.get("preferredDenoiseReference", False)),
        "preferredNormalizeText": True if record.get("preferredNormalizeText") is None else bool(record.get("preferredNormalizeText")),
        "createdAt": created_at,
    }


def _list_profiles_internal() -> List[Dict[str, Any]]:
    ensure_data_dirs()
    profiles: List[Dict[str, Any]] = []
    for fp in PROFILES_DIR.glob("profile_*.json"):
        if not re.match(r"^profile_[a-zA-Z0-9_-]+\.json$", fp.name):
            continue
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            profiles.append(_public_profile(data))
        except Exception as exc:
            logger.warning("Failed to load voice profile %s: %s", fp.name, exc)
    profiles.sort(key=lambda p: p.get("createdAt", ""), reverse=True)
    return profiles


def _safe_profile_meta_path(profile_id: str) -> Path:
    _assert_profile_id(profile_id)
    candidate = (PROFILES_DIR / f"{profile_id}.json").resolve()
    if PROFILES_DIR.resolve() not in candidate.parents:
        raise HTTPException(status_code=400, detail="Invalid voice profile ID")
    return candidate


def get_voice_profile_with_audio(profile_id: str) -> Optional[Dict[str, Any]]:
    meta_path = _safe_profile_meta_path(profile_id)
    if not meta_path.exists():
        return None
    record = json.loads(meta_path.read_text(encoding="utf-8"))
    audio_file = record.get("referenceAudioFile")
    audio_path = PROFILES_DIR / Path(audio_file).name if audio_file else None
    pub = _public_profile(record)
    if audio_path and audio_path.exists():
        raw = audio_path.read_bytes()
        ext = audio_path.suffix.lower()
        mime = record.get("referenceAudioMime") or (
            "audio/mpeg" if ext == ".mp3" else ("audio/mp4" if ext == ".m4a" else "audio/wav")
        )
        pub["referenceSize"] = pub["referenceSize"] or len(raw)
        return {
            **pub,
            "profile": pub,
            "referenceAudio": {
                "dataUrl": f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}",
                "filename": pub["referenceFilename"],
                "mimeType": mime,
                "size": len(raw),
            },
        }
    return {**pub, "profile": pub}


def _preprocess_reference_audio(raw_bytes: bytes) -> Tuple[bytes, bool]:
    """Decode, remove DC offset, trim long silence edges, normalize peak gently, return PCM_24 WAV."""
    try:
        data, sr = sf.read(io.BytesIO(raw_bytes), dtype="float32", always_2d=False)
    except Exception:
        return raw_bytes, False

    if data.ndim > 1:
        data = np.mean(data, axis=1, dtype=np.float32)
    samples = np.ascontiguousarray(data, dtype=np.float32)
    if len(samples) < 256 or sr <= 0:
        return raw_bytes, False

    # Remove DC offset
    samples = samples - float(np.mean(samples))

    # Trim leading/trailing silence below -42 dBFS (keeping 80ms natural margin)
    thresh = 10.0 ** (-42.0 / 20.0)
    above = np.flatnonzero(np.abs(samples) >= thresh)
    if len(above) > 0:
        pad = int(round(sr * 0.08))
        start = max(0, int(above[0]) - pad)
        end = min(len(samples), int(above[-1]) + pad + 1)
        if end - start >= int(sr * 0.5):
            samples = samples[start:end]

    # Gentle peak normalization to -1.5 dBFS (~0.84)
    peak = float(np.max(np.abs(samples)))
    if peak > 1e-4:
        gain = min(4.0, 0.84 / peak)
        samples = samples * gain

    return encode_pcm24_wav(samples, int(sr)), True


@router.get("/api/voice-profiles")
def list_voice_profiles():
    return {"profiles": _list_profiles_internal()}


class CreateProfilePayload(BaseModel):
    name: str
    consent: bool = False
    referenceAudio: Dict[str, Any]
    referenceText: Optional[str] = ""
    qualityReport: Dict[str, Any]
    preferredCloneMode: Optional[str] = "high_fidelity"
    preferredCloneStrength: Optional[float] = 2.0
    preferredDenoiseReference: Optional[bool] = False
    preferredNormalizeText: Optional[bool] = True


@router.post("/api/voice-profiles")
def create_voice_profile(payload: CreateProfilePayload):
    ensure_data_dirs()
    name = (payload.name or "").strip()
    if not name or len(name) > 80:
        raise HTTPException(status_code=400, detail="Profile name must be between 1 and 80 characters")
    if not payload.consent:
        raise HTTPException(status_code=400, detail="Consent is required before saving a local voice profile")
    if payload.qualityReport.get("status") == "block":
        raise HTTPException(status_code=400, detail="Blocked reference audio cannot be saved as a voice profile")

    mime, audio_bytes = _decode_data_url(str(payload.referenceAudio.get("dataUrl", "")))
    if not audio_bytes or len(audio_bytes) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Reference audio must be between 1 byte and 10MB")

    profile_id = f"profile_{_id_stamp()}"
    orig_name = _safe_filename(str(payload.referenceAudio.get("filename", "reference.wav")))
    ext = Path(orig_name).suffix.lower() or ".wav"
    audio_filename = f"{profile_id}{ext}"
    created_at = _local_iso_string()

    _atomic_write_bytes(PROFILES_DIR / audio_filename, audio_bytes)

    record: Dict[str, Any] = {
        "id": profile_id,
        "name": name,
        "consentedAt": created_at,
        "referenceFilename": orig_name,
        "referenceAudioFile": audio_filename,
        "referenceAudioMime": mime,
        "referenceSize": int(payload.referenceAudio.get("size") or len(audio_bytes)),
        "referenceText": (payload.referenceText or "").strip()[:2000],
        "qualityReport": payload.qualityReport,
        "preferredCloneMode": "balanced" if payload.preferredCloneMode == "balanced" else "high_fidelity",
        "preferredCloneStrength": max(1.0, min(3.0, float(payload.preferredCloneStrength if payload.preferredCloneStrength is not None else 2.0))),
        "preferredDenoiseReference": bool(payload.preferredDenoiseReference),
        "preferredNormalizeText": True if payload.preferredNormalizeText is None else bool(payload.preferredNormalizeText),
        "createdAt": created_at,
    }
    _atomic_write_text(PROFILES_DIR / f"{profile_id}.json", json.dumps(record, ensure_ascii=False, indent=2) + "\n")
    return JSONResponse(status_code=201, content={"profile": _public_profile(record)})


@router.get("/api/voice-profiles/{profile_id}")
def get_voice_profile(profile_id: str):
    record = get_voice_profile_with_audio(profile_id)
    if not record:
        raise HTTPException(status_code=404, detail="Voice profile not found")
    return {"profile": record["profile"], "referenceAudio": record.get("referenceAudio")}


@router.delete("/api/voice-profiles/{profile_id}")
def delete_voice_profile(profile_id: str):
    meta_path = _safe_profile_meta_path(profile_id)
    if not meta_path.exists():
        raise HTTPException(status_code=404, detail="Voice profile not found")
    try:
        record = json.loads(meta_path.read_text(encoding="utf-8"))
        audio_file = record.get("referenceAudioFile")
        if audio_file:
            (PROFILES_DIR / Path(audio_file).name).unlink(missing_ok=True)
    except Exception:
        pass
    meta_path.unlink(missing_ok=True)
    return {"ok": True, "deleted": True}


class ReferencePreviewPayload(BaseModel):
    dataUrl: Optional[str] = None
    profileId: Optional[str] = None
    referenceAudio: Optional[Dict[str, Any]] = None


@router.post("/api/reference/preview")
def preview_reference(payload: ReferencePreviewPayload):
    data_url = payload.dataUrl or (payload.referenceAudio or {}).get("dataUrl")
    if (not isinstance(data_url, str) or not data_url.startswith("data:audio/")) and payload.profileId:
        stored = get_voice_profile_with_audio(payload.profileId)
        if stored and isinstance(stored.get("referenceAudio"), dict):
            cand = stored["referenceAudio"].get("dataUrl")
            if isinstance(cand, str) and cand.startswith("data:audio/"):
                data_url = cand

    if not isinstance(data_url, str) or not data_url.startswith("data:audio/"):
        raise HTTPException(status_code=400, detail="No reference audio available for preview.")

    comma_idx = data_url.find(",")
    if comma_idx <= 0:
        raise HTTPException(status_code=400, detail="Invalid reference audio data.")

    try:
        raw_bytes = base64.b64decode(data_url[comma_idx + 1 :])
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 reference audio data.")

    out_bytes, cleaned = _preprocess_reference_audio(raw_bytes)
    return Response(
        content=out_bytes,
        status_code=200,
        media_type="audio/wav" if cleaned else "application/octet-stream",
        headers={
            "X-Delights-Cleaned": "1" if cleaned else "0",
            "Cache-Control": "no-store",
        },
    )
