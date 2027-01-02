import json
import logging
import os

logger = logging.getLogger("delights_vox.settings")
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .paths import ENV_LOCAL_PATH, LEXICON_DIR, atomic_write_text, ensure_data_dirs

router = APIRouter()

LEXICON_FILE = LEXICON_DIR / "burmese-lexicon.json"

DEFAULT_REWRITE_MODEL = "gemini-3.8-flash"
DEFAULT_AUTO_TAG_MODEL = "gemini-3.5-flash-lite"

GEMINI_REWRITE_MODELS: List[Dict[str, str]] = [
    {"id": "gemini-3.8-flash", "label": "Gemini 3.8 Flash (Recommended)", "tier": "free"},
    {"id": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen (Fast & Sharp)", "tier": "free"},
    {"id": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash-Lite (Fastest)", "tier": "free"},
    {"id": "gemini-3.6-flash", "label": "Gemini 3.6 Flash", "tier": "free"},
    {"id": "gemini-4-neon", "label": "Gemini 4 Neon (High Nuance · Paid)", "tier": "paid"},
    {"id": "gemini-4-argon", "label": "Gemini 4 Argon (Frontier · Paid)", "tier": "paid"},
    {"id": "gemini-4-carbon", "label": "Gemini 4 Carbon (Deep Reasoning · Paid)", "tier": "paid"},
    {"id": "gemini-3.1-pro-preview", "label": "Gemini 3.1 Pro Preview (Paid)", "tier": "paid"},
]

GEMINI_MODEL_ID_RE = re.compile(r"^gemini-[a-z0-9][a-z0-9._-]{1,80}$", re.IGNORECASE)

EXCLUDED_MODEL_PATTERNS = [
    re.compile(p, re.IGNORECASE)
    for p in (
        r"embedding",
        r"imagen",
        r"veo",
        r"lyria",
        r"aqa",
        r"tts",
        r"native-audio",
        r"audio",
        r"live",
        r"robotics",
        r"computer-use",
        r"deep-research",
        r"gemini-1\.",
        r"gemini-2\.0",
        r"gemini-2\.5",
    )
]


def is_valid_gemini_model_id(value: str) -> bool:
    return bool(GEMINI_MODEL_ID_RE.match((value or "").strip()))


def _is_text_generation_model(entry: Dict[str, Any]) -> bool:
    methods = entry.get("supportedGenerationMethods") or []
    if "generateContent" not in methods:
        return False
    model_id = re.sub(r"^models/", "", str(entry.get("name", ""))).strip()
    if not is_valid_gemini_model_id(model_id):
        return False
    return not any(pattern.search(model_id) for pattern in EXCLUDED_MODEL_PATTERNS)


def _model_sort_weight(model_id: str) -> int:
    for idx, item in enumerate(GEMINI_REWRITE_MODELS):
        if item["id"] == model_id:
            return idx
    if re.match(r"^gemini-4", model_id, re.IGNORECASE):
        return 100
    if re.match(r"^gemini-3\.8", model_id, re.IGNORECASE):
        return 110
    if re.match(r"^gemini-3\.6", model_id, re.IGNORECASE):
        return 120
    if re.match(r"^gemini-3\.5", model_id, re.IGNORECASE):
        return 130
    if re.match(r"^gemini-3", model_id, re.IGNORECASE):
        return 140
    return 200


BURMESE_LEXICON_STARTER_PRESET = [
    {"source": "AI", "spoken": "အေအိုင်", "note": "Abbreviation"},
    {"source": "CEO", "spoken": "စီအီးအို", "note": "Abbreviation"},
    {"source": "UI", "spoken": "ယူအိုင်", "note": "Abbreviation"},
    {"source": "UX", "spoken": "ယူအိတ်စ်", "note": "Abbreviation"},
    {"source": "PDF", "spoken": "ပီဒီအက်ဖ်", "note": "File format"},
    {"source": "FAQ", "spoken": "အက်ဖ်အေကျူ", "note": "Abbreviation"},
    {"source": "IQ", "spoken": "အိုင်ကျူ", "note": "Abbreviation"},
    {"source": "EQ", "spoken": "အီးကျူ", "note": "Abbreviation"},
    {"source": "ADHD", "spoken": "အေဒီအိပ်ချ်ဒီ", "note": "Psychology term"},
    {"source": "DNA", "spoken": "ဒီအန်အေ", "note": "Science term"},
    {"source": "MMK", "spoken": "ကျပ်", "note": "Currency"},
    {"source": "USD", "spoken": "အမေရိကန် ဒေါ်လာ", "note": "Currency"},
    {"source": "YouTube", "spoken": "ယူကျု", "note": "Platform"},
    {"source": "Facebook", "spoken": "ဖေ့စ်ဘွတ်ခ်", "note": "Platform"},
    {"source": "TikTok", "spoken": "တစ်တော့ခ်", "note": "Platform"},
    {"source": "Messenger", "spoken": "မက်ဆင်ဂျာ", "note": "Platform"},
    {"source": "Viber", "spoken": "ဗိုက်ဘာ", "note": "Platform"},
    {"source": "Google", "spoken": "ဂူဂဲလ်", "note": "Brand"},
    {"source": "Wi-Fi", "spoken": "ဝိုင်ဖိုင်", "note": "Tech term"},
    {"source": "Email", "spoken": "အီးမေးလ်", "note": "Tech term"},
    {"source": "Online", "spoken": "အွန်လိုင်း", "note": "Common loanword"},
    {"source": "Podcast", "spoken": "ပေါ့ဒ်ကတ်စ်", "note": "Media term"},
    {"source": "Placebo", "spoken": "ပလာစီဘို", "note": "Science term"},
    {"source": "Phonics", "spoken": "ဖိုးနစ်", "note": "Education term"},
]


def read_env_key(key: str) -> str:
    if ENV_LOCAL_PATH.exists():
        for line in ENV_LOCAL_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == key:
                return v.strip().strip('"').strip("'")
    return os.environ.get(key, "")


def write_env_key(key: str, value: str) -> None:
    value = str(value or "").replace("\r", "").replace("\n", "").strip()
    lines: List[str] = []
    if ENV_LOCAL_PATH.exists():
        lines = ENV_LOCAL_PATH.read_text(encoding="utf-8").splitlines()
    updated = False
    out_lines: List[str] = []
    for line in lines:
        if re.match(rf"^\s*{re.escape(key)}\s*=", line):
            if value:
                out_lines.append(f"{key}={value}")
            updated = True
        else:
            out_lines.append(line)
    if not updated and value:
        out_lines.append(f"{key}={value}")
    atomic_write_text(ENV_LOCAL_PATH, "\n".join(out_lines) + "\n")
    if value:
        os.environ[key] = value


def _mask_secret(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 10:
        return "***"
    return f"{value[:6]}...{value[-4:]}"


def read_burmese_lexicon() -> Dict[str, Any]:
    ensure_data_dirs()
    if LEXICON_FILE.exists():
        try:
            data = json.loads(LEXICON_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("entries"), list):
                return {"revision": str(data.get("revision", "rev_1")), "entries": data["entries"]}
        except Exception as exc:
            logger.warning("Failed to load Burmese lexicon %s: %s", LEXICON_FILE, exc)
    return {"revision": "builtin", "entries": []}


def save_burmese_lexicon(entries: List[Dict[str, Any]]) -> Dict[str, Any]:
    ensure_data_dirs()
    cleaned = []
    for item in entries:
        src = str(item.get("source") or "").strip()
        spk = str(item.get("spoken") or "").strip()
        note = str(item.get("note") or "").strip()
        if src and spk:
            entry: Dict[str, Any] = {"source": src, "spoken": spk}
            if note:
                entry["note"] = note
            cleaned.append(entry)
    revision = f"rev_{int(datetime.now(timezone.utc).timestamp() * 1000)}"
    payload = {"revision": revision, "entries": cleaned}
    atomic_write_text(LEXICON_FILE, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return payload


def _build_voxcpm2_endpoint_payload() -> Dict[str, Any]:
    port = os.environ.get("VOXCPM_PORT", "7860")
    local_url = f"http://127.0.0.1:{port}"
    base_url = read_env_key("VOXCPM2_BASE_URL") or local_url
    online_url = read_env_key("VOXCPM2_ONLINE_URL") or ""
    hf_token = read_env_key("HF_TOKEN") or ""
    is_local = bool(re.match(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?(/|$)", base_url, re.IGNORECASE))
    return {
        "baseUrl": base_url,
        "mode": "local" if is_local else "online",
        "localUrl": local_url,
        "onlineUrl": online_url,
        "hfTokenConfigured": bool(hf_token),
        "maskedHfToken": _mask_secret(hf_token),
    }


class EndpointSettingsPayload(BaseModel):
    baseUrl: Optional[str] = None
    mode: Optional[str] = None
    onlineUrl: Optional[str] = None
    hfToken: Optional[str] = None
    clearHfToken: Optional[bool] = False


@router.get("/api/settings/voxcpm2-endpoint")
def get_voxcpm2_endpoint():
    return _build_voxcpm2_endpoint_payload()


@router.post("/api/settings/voxcpm2-endpoint")
def post_voxcpm2_endpoint(payload: Optional[EndpointSettingsPayload] = None):
    if payload is not None:
        if payload.baseUrl and payload.baseUrl.strip():
            write_env_key("VOXCPM2_BASE_URL", payload.baseUrl.strip().rstrip("/"))
        if payload.onlineUrl is not None:
            write_env_key("VOXCPM2_ONLINE_URL", payload.onlineUrl.strip().rstrip("/"))
        if payload.clearHfToken:
            write_env_key("HF_TOKEN", "")
        elif payload.hfToken and payload.hfToken.strip():
            write_env_key("HF_TOKEN", payload.hfToken.strip())
    return {"ok": True, **_build_voxcpm2_endpoint_payload()}


def merge_starter_burmese_lexicon() -> Dict[str, Any]:
    current = read_burmese_lexicon()
    existing = list(current.get("entries", []))
    seen = {str(item.get("source", "")).strip().lower() for item in existing}
    added = 0
    for preset in BURMESE_LEXICON_STARTER_PRESET:
        key = preset["source"].strip().lower()
        if key not in seen:
            existing.append(dict(preset))
            seen.add(key)
            added += 1
    saved = save_burmese_lexicon(existing)
    return {**saved, "addedCount": added}


@router.get("/api/settings/burmese-lexicon")
def get_burmese_lexicon():
    lex = read_burmese_lexicon()
    return {
        **lex,
        "starterPresetCount": len(BURMESE_LEXICON_STARTER_PRESET),
        "starterPreset": BURMESE_LEXICON_STARTER_PRESET,
    }


class LexiconSavePayload(BaseModel):
    entries: List[Dict[str, Any]]


@router.put("/api/settings/burmese-lexicon")
def put_burmese_lexicon(payload: LexiconSavePayload):
    if len(payload.entries) > 500:
        raise HTTPException(status_code=400, detail="Too many Burmese lexicon entries (max 500)")
    sources = []
    for item in payload.entries:
        src = str(item.get("source") or "").strip()
        spk = str(item.get("spoken") or "").strip()
        if not src or not spk or len(src) > 120 or len(spk) > 120:
            raise HTTPException(status_code=400, detail="Invalid Burmese lexicon entries")
        sources.append(src.lower())
    if len(set(sources)) != len(sources):
        raise HTTPException(status_code=400, detail="Burmese lexicon source terms must be unique")
    saved = save_burmese_lexicon(payload.entries)
    return saved


@router.post("/api/settings/burmese-lexicon")
def post_burmese_lexicon():
    merged = merge_starter_burmese_lexicon()
    return {"ok": True, **merged}


class LexiconEntryUpsertPayload(BaseModel):
    source: str
    spoken: str
    note: Optional[str] = ""


@router.patch("/api/settings/burmese-lexicon/entry")
def patch_burmese_lexicon_entry(payload: LexiconEntryUpsertPayload):
    src = str(payload.source or "").strip()
    spk = str(payload.spoken or "").strip()
    note = str(payload.note or "").strip()[:160]
    if not src or not spk or len(src) > 120 or len(spk) > 120:
        raise HTTPException(status_code=400, detail="Source and spoken pronunciation are required (max 120 chars).")

    lex = read_burmese_lexicon()
    entries = list(lex.get("entries") or [])
    src_lower = src.lower()
    updated = False
    new_entry = {"source": src, "spoken": spk, "note": note or "Added from Chunk Editor"}
    for idx, item in enumerate(entries):
        if str(item.get("source") or "").strip().lower() == src_lower:
            entries[idx] = {**item, **new_entry}
            updated = True
            break
    if not updated:
        if len(entries) >= 500:
            raise HTTPException(status_code=400, detail="Burmese lexicon limit reached (max 500 entries).")
        entries.append(new_entry)

    saved = save_burmese_lexicon(entries)
    return {"ok": True, "updated": updated, "entry": new_entry, **saved}


@router.get("/api/settings/gemini")
def get_gemini_settings():
    api_key = read_env_key("GEMINI_API_KEY")
    model = read_env_key("GEMINI_MODEL") or DEFAULT_REWRITE_MODEL
    return {
        "configured": bool(api_key),
        "maskedKey": _mask_secret(api_key),
        "source": "local-env" if api_key else "missing",
        "model": model,
    }


class GeminiSettingsPayload(BaseModel):
    apiKey: Optional[str] = None
    model: Optional[str] = None


@router.post("/api/settings/gemini")
def post_gemini_settings(payload: GeminiSettingsPayload):
    if payload.apiKey is not None:
        cleaned_key = payload.apiKey.strip()
        if not cleaned_key:
            raise HTTPException(status_code=400, detail="Gemini API key is required")
        if len(cleaned_key) > 500:
            raise HTTPException(status_code=400, detail="Gemini API key is too long")
        write_env_key("GEMINI_API_KEY", cleaned_key)
    if payload.model is not None and payload.model.strip():
        cleaned_model = payload.model.strip()
        if not is_valid_gemini_model_id(cleaned_model):
            raise HTTPException(status_code=400, detail="Invalid Gemini model ID")
        write_env_key("GEMINI_MODEL", cleaned_model)
    return {"ok": True, **get_gemini_settings()}


@router.get("/api/settings/gemini/models")
def get_gemini_models():
    curated = [dict(item) for item in GEMINI_REWRITE_MODELS]
    api_key = read_env_key("GEMINI_API_KEY")

    if not api_key:
        return {
            "source": "curated",
            "defaultRewriteModel": DEFAULT_REWRITE_MODEL,
            "defaultAutoTagModel": DEFAULT_AUTO_TAG_MODEL,
            "models": curated,
        }

    req = urllib.request.Request(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
        headers={
            "Accept": "application/json",
            "x-goog-api-key": api_key,
        },
        method="GET",
    )

    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return {
            "source": "curated",
            "defaultRewriteModel": DEFAULT_REWRITE_MODEL,
            "defaultAutoTagModel": DEFAULT_AUTO_TAG_MODEL,
            "models": curated,
            "warning": f"Google Models API returned HTTP {exc.code}. Showing built-in list.",
        }
    except Exception:
        return {
            "source": "curated",
            "defaultRewriteModel": DEFAULT_REWRITE_MODEL,
            "defaultAutoTagModel": DEFAULT_AUTO_TAG_MODEL,
            "models": curated,
            "warning": "Could not reach Google Models API. Showing built-in list.",
        }

    raw_models = payload.get("models") if isinstance(payload.get("models"), list) else []
    curated_map = {item["id"]: item for item in curated}
    merged_map: Dict[str, Dict[str, Any]] = {}

    for entry in raw_models:
        if not isinstance(entry, dict) or not _is_text_generation_model(entry):
            continue
        model_id = re.sub(r"^models/", "", str(entry.get("name", ""))).strip()
        known = curated_map.get(model_id)
        item: Dict[str, Any] = {
            "id": model_id,
            "label": (known["label"] if known else (str(entry.get("displayName", "")).strip() or model_id)),
        }
        if known and known.get("tier"):
            item["tier"] = known["tier"]
        merged_map[model_id] = item

    # Keep curated options available even if the regional list omits an alias
    for fallback in curated:
        if fallback["id"] not in merged_map:
            merged_map[fallback["id"]] = fallback

    sorted_models = sorted(
        merged_map.values(),
        key=lambda m: (_model_sort_weight(m["id"]), m["id"]),
    )

    return {
        "source": "live",
        "defaultRewriteModel": DEFAULT_REWRITE_MODEL,
        "defaultAutoTagModel": DEFAULT_AUTO_TAG_MODEL,
        "models": sorted_models or curated,
    }
