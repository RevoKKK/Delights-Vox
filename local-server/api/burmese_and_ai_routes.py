import json
import os
import re
import socket
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .emotion_tags_and_chunker import (
    EMOTION_PRESETS,
    INLINE_TAG_RE,
    PAUSE_PRESETS,
    VOCALIZATION_PRESETS,
    VOXCPM2_VOCALIZATION_TAGS,
    _parse_speaker_prefix,
    parse_voice_vocalization,
    strip_inline_emotion_tags,
)
from .settings_routes import (
    DEFAULT_AUTO_TAG_MODEL,
    DEFAULT_REWRITE_MODEL,
    is_valid_gemini_model_id,
    read_burmese_lexicon,
    read_env_key,
)
from .spoken_numbers import convert_spoken_numbers

router = APIRouter()

MAX_SCRIPT_CHARACTERS = 100000
VIRAMA = "္"
TAG_START = "\uE000"
TAG_END = "\uE001"
TAG_DIGIT_BASE = 0xE010
MASKED_TAG_RE = re.compile(r"\uE000([\uE010-\uE01F]+)\uE001")


def _is_combining_mark(ch: str) -> bool:
    return bool(ch) and unicodedata.category(ch).startswith("M")


def _encode_tag_index(index: int) -> str:
    encoded = "".join(chr(TAG_DIGIT_BASE + int(ch, 16)) for ch in format(index, "x"))
    return f"{TAG_START}{encoded}{TAG_END}"


def _decode_tag_index(encoded: str) -> int:
    hex_str = "".join(format(ord(ch) - TAG_DIGIT_BASE, "x") for ch in encoded)
    return int(hex_str, 16)


_SPEAKER_PREFIX_SPLIT_RE = re.compile(r"^(\s*[^\n:\[\]：]{1,36}?\s*[:：])(.*)$")


def _mask_inline_tags(text: str) -> Tuple[str, List[str]]:
    tags: List[str] = []

    # Protect valid 'SpeakerName:' line prefixes so Burmese lexicon rules never alter speaker labels
    protected_lines: List[str] = []
    for line in text.split("\n"):
        if _parse_speaker_prefix(line):
            m_pref = _SPEAKER_PREFIX_SPLIT_RE.match(line)
            if m_pref:
                tok = _encode_tag_index(len(tags))
                tags.append(m_pref.group(1))
                line = tok + m_pref.group(2)
        protected_lines.append(line)
    text = "\n".join(protected_lines)

    def _rep(m: re.Match) -> str:
        tok = _encode_tag_index(len(tags))
        tags.append(m.group(0))
        return tok

    return INLINE_TAG_RE.sub(_rep, text), tags


def _restore_inline_tags(text: str, tags: List[str]) -> str:
    if not tags:
        return text
    return MASKED_TAG_RE.sub(lambda m: tags[_decode_tag_index(m.group(1))] if _decode_tag_index(m.group(1)) < len(tags) else "", text)


def normalize_burmese_text(script: str, entries: Optional[List[Dict[str, Any]]] = None, lexicon_revision: Optional[str] = None) -> Dict[str, Any]:
    if entries is None or lexicon_revision is None:
        lex = read_burmese_lexicon()
        entries = lex.get("entries", [])
        lexicon_revision = lex.get("revision", "rev_default")

    original_script = script
    changes: List[Dict[str, str]] = []

    canonical_digits = re.sub(r"[０-９]", lambda m: str(ord(m.group(0)) - 0xFF10), script)
    if canonical_digits != script:
        changes.append({"source": "Full-width digits", "spoken": "ASCII digits", "reason": "Safe numeric canonicalization"})

    base_text = unicodedata.normalize("NFC", canonical_digits)
    base_text = re.sub(r"\r\n?", "\n", base_text)
    base_text = re.sub(r"[ \t]+", " ", base_text)
    base_text = re.sub(r' *([၊။]) *(?![”"\'’)\]}»』」])', r"\1 ", base_text)
    base_text = re.sub(r' *([၊။]) +([”"\'’)\]}»』」])', r"\1\2 ", base_text)
    base_text = re.sub(r"\n{3,}", "\n\n", base_text).strip()

    masked, tags = _mask_inline_tags(base_text)
    normalized_script = masked

    ordered_entries = sorted(entries, key=lambda e: len(str(e.get("source", "")).strip()), reverse=True)
    for entry in ordered_entries:
        source = unicodedata.normalize("NFC", str(entry.get("source", "")).strip())
        spoken = str(entry.get("spoken", "")).strip()
        if not source or not spoken:
            continue

        starts_alnum = bool(re.match(r"[A-Za-z0-9]", source[0]))
        ends_alnum = bool(re.match(r"[A-Za-z0-9]", source[-1]))
        has_ascii_letter = bool(re.search(r"[A-Za-z]", source))
        flags = re.IGNORECASE if has_ascii_letter else 0
        matcher = re.compile(re.escape(source), flags)
        applied = False
        snapshot = normalized_script

        def _lex_sub(m: re.Match) -> str:
            nonlocal applied
            matched = m.group(0)
            before = snapshot[m.start() - 1] if m.start() > 0 else ""
            after = snapshot[m.end()] if m.end() < len(snapshot) else ""

            if _is_combining_mark(matched[0]) or before == VIRAMA or _is_combining_mark(after):
                return matched
            if starts_alnum and bool(re.match(r"[A-Za-z0-9]", before)):
                return matched
            if ends_alnum and bool(re.match(r"[A-Za-z0-9]", after)):
                return matched
            applied = True
            return spoken

        updated = matcher.sub(_lex_sub, snapshot)
        if not applied:
            continue
        normalized_script = updated
        changes.append(
            {
                "source": str(entry.get("source", "")).strip(),
                "spoken": spoken,
                "reason": str(entry.get("note", "")).strip() or "Local pronunciation lexicon",
            }
        )

    num_res = convert_spoken_numbers(normalized_script)
    normalized_script = num_res["text"]
    changes.extend(num_res["changes"])

    normalized_script = _restore_inline_tags(normalized_script, tags)
    normalized_script = re.sub(r"[ \t]+([၊။])", r"\1", normalized_script)
    normalized_script = re.sub(r"([၊။])(?![\s\x22\x27”’)\]}»』」]|$)", r"\1 ", normalized_script)
    normalized_script = re.sub(r"[ \t]{2,}", " ", normalized_script)
    normalized_script = re.sub(r" *\n *", "\n", normalized_script)
    normalized_script = re.sub(r"\n{3,}", "\n\n", normalized_script).strip()

    return {
        "originalScript": original_script,
        "normalizedScript": normalized_script,
        "changes": changes,
        "lexiconRevision": lexicon_revision,
    }


def _get_gemini_timeout_sec() -> float:
    raw = os.environ.get("GEMINI_REQUEST_TIMEOUT", "60000")
    try:
        ms = float(raw)
        if ms > 0:
            return ms / 1000.0
    except ValueError:
        pass
    return 60.0


def _normalize_for_comparison(text: str) -> str:
    s = text.replace("\r\n", "\n")
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r"\n{2,}", "\n", s)
    return s.strip()


def _canonicalize_allowed_tag(token: str, include_emotion: bool, include_pause: bool, include_vocalization: bool) -> str:
    m = INLINE_TAG_RE.fullmatch(token)
    if not m:
        return ""
    inner = re.sub(r"\s+", " ", m.group(1).strip().lower())
    if inner.startswith("pause") or inner in ("short pause", "long pause"):
        return token.lower() if include_pause else ""
    if re.match(r"^question-(ah|ei|en|oh)$", inner):
        return f"[Question-{inner[len('question-'):]}]" if include_vocalization else ""
    if inner == "surprise-yo":
        return "[Surprise-yo]" if include_vocalization else ""
    voc = parse_voice_vocalization(inner)
    if voc:
        return VOXCPM2_VOCALIZATION_TAGS[voc] if include_vocalization else ""
    return token.lower() if include_emotion else ""


def _sanitize_bracket_tags(text: str, include_emotion: bool, include_pause: bool, include_vocalization: bool) -> Tuple[str, int]:
    tag_count = 0

    def _rep(m: re.Match) -> str:
        nonlocal tag_count
        kept = _canonicalize_allowed_tag(m.group(0), include_emotion, include_pause, include_vocalization)
        if kept:
            tag_count += 1
        return kept

    cleaned = re.sub(r"\[[^\]]+\]", _rep, text)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r" *\n *", "\n", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned, tag_count


def _enforce_original_text_integrity(
    original_plain: str,
    candidate: str,
    include_emotion: bool,
    include_pause: bool,
    include_vocalization: bool,
) -> str:
    cleaned = re.sub(
        r"\[[^\]]+\]",
        lambda m: _canonicalize_allowed_tag(m.group(0), include_emotion, include_pause, include_vocalization),
        candidate,
    )
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned.replace("\r\n", "\n")).strip()

    if _normalize_for_comparison(strip_inline_emotion_tags(cleaned)) == _normalize_for_comparison(original_plain):
        return cleaned

    orig_lines = original_plain.replace("\r\n", "\n").split("\n")
    cand_non_empty = [
        {"raw": ln.strip(), "plain": _normalize_for_comparison(strip_inline_emotion_tags(ln.strip()))}
        for ln in cleaned.split("\n")
        if ln.strip()
    ]

    cand_cursor = 0
    rebuilt: List[str] = []
    for orig_line in orig_lines:
        orig_norm = _normalize_for_comparison(orig_line)
        if not orig_norm:
            rebuilt.append(orig_line)
            continue

        matched_line = None
        for i in range(cand_cursor, len(cand_non_empty)):
            if cand_non_empty[i]["plain"] == orig_norm:
                cand_cursor = i + 1
                matched_line = cand_non_empty[i]["raw"]
                break
        if matched_line is not None:
            rebuilt.append(matched_line)
            continue

        if cand_cursor >= len(cand_non_empty):
            rebuilt.append(orig_line)
            continue
        fallback = cand_non_empty[cand_cursor]["raw"]
        cand_cursor += 1

        lead_m = re.match(r"^(\s*(?:\[[^\]]+\]\s*)+)", fallback)
        trail_m = re.search(r"((?:\s*\[[^\]]+\])+)\s*$", fallback)
        lead_tags = " ".join(m.group(0) for m in INLINE_TAG_RE.finditer(lead_m.group(1))) if lead_m else ""
        trail_tags = " ".join(m.group(0) for m in INLINE_TAG_RE.finditer(trail_m.group(1))) if trail_m else ""

        line_out = orig_line
        if lead_tags:
            line_out = f"{lead_tags} {line_out}"
        if trail_tags and trail_tags != lead_tags:
            line_out = f"{line_out} {trail_tags}"
        rebuilt.append(line_out)

    return "\n".join(rebuilt)


def _build_tag_guidance(include_emotion: bool, include_pause: bool, include_vocalization: bool) -> str:
    if not (include_emotion or include_pause or include_vocalization):
        return "Do not add headings, markdown, bullet points, explanations, scene labels, speaker labels, or any square-bracket [...] tags or directions."

    emotion_tags = ", ".join(p["tag"] for p in EMOTION_PRESETS if p["category"] == "emotion")
    delivery_tags = ", ".join(p["tag"] for p in EMOTION_PRESETS if p["category"] == "delivery")
    vocalization_tags = ", ".join(p["tag"] for p in VOCALIZATION_PRESETS)
    pause_tags = ", ".join(p["tag"] for p in PAUSE_PRESETS)

    allowlist: List[str] = []
    rules: List[str] = []

    if include_emotion:
        allowlist.append(f"- Emotions (persistent until changed; reset with [neutral]): {emotion_tags}")
        allowlist.append(f"- Delivery Styles (persistent until changed; reset with [neutral]): {delivery_tags}")
        rules.append(
            "- Place [emotion] and [delivery] tags ONLY at the start of a sentence or paragraph — NEVER in the middle of a sentence. Keep 2–4 consecutive sentences sharing the same tone, reset to [neutral] after emotional peaks, and never repeat the same emotion tag back-to-back."
        )
    else:
        rules.append("- DO NOT insert any [emotion] or [delivery] tags.")

    if include_vocalization:
        allowlist.append(f"- Native VoxCPM2 Vocalizations (inline, do not split chunks): {vocalization_tags}")
        rules.append(
            "- Use native vocalizations sparingly only where genuinely fitting (1–2 in short scripts, 2–4 in long scripts), using exact spelling and capitalization. They may be placed at a sentence start or naturally inline."
        )
    else:
        rules.append("- DO NOT insert any vocalization tags such as [sigh], [laughing], or [Uhm].")

    if include_pause:
        allowlist.append(f"- Pauses: {pause_tags}")
        rules.append(
            "- Do NOT insert [pause] tags after every sentence; use them selectively only for deliberate dramatic beats, reveals, or major topic transitions (never before the first word)."
        )
    else:
        rules.append("- DO NOT insert any [pause ...] tags.")

    return "\n".join(
        [
            "Insert inline voice tags ONLY from this exact allowlist:",
            *allowlist,
            "Tagging rules:",
            *rules,
            "- NEVER invent custom bracketed tags outside the allowlist (no [music], [SFX], [narrator], [scene], [deep breath], [clears throat], etc.).",
            "- Do not add headings, markdown, bullet points, or explanations.",
        ]
    )


def _gemini_generate_raw(model: str, prompt: str, generation_config: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
    api_key = read_env_key("GEMINI_API_KEY")
    if not api_key:
        return 0, {"error": {"message": "Gemini API key is not configured."}}

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model, safe='')}:generateContent"
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": generation_config,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=_get_gemini_timeout_sec()) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="ignore")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"error": {"message": raw[:300] or f"HTTP {exc.code}"}}
        return exc.code, parsed
    except (TimeoutError, socket.timeout):
        return 504, {"error": {"message": "Gemini request timed out."}}
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, (TimeoutError, socket.timeout)):
            return 504, {"error": {"message": "Gemini request timed out."}}
        return 502, {"error": {"message": f"Gemini request failed: {exc.reason}"}}


class NormalizePayload(BaseModel):
    script: str
    lexiconRevision: Optional[str] = None


@router.post("/api/burmese/normalize")
def api_burmese_normalize(payload: NormalizePayload):
    text = (payload.script or "").strip()
    if len(text) < 10 or len(text) > MAX_SCRIPT_CHARACTERS:
        raise HTTPException(status_code=400, detail="Invalid Burmese normalization request")
    return normalize_burmese_text(text)


class RewritePayload(BaseModel):
    title: Optional[str] = ""
    script: str
    model: Optional[str] = None
    keepBurmese: Optional[bool] = None
    rewriteText: Optional[bool] = None
    includeEmotion: Optional[bool] = None
    includePause: Optional[bool] = None
    includeVocalization: Optional[bool] = None
    autoEmotionTags: Optional[bool] = None


@router.post("/api/rewrite")
def api_rewrite(payload: RewritePayload):
    script = (payload.script or "").strip()
    if len(script) < 10:
        return JSONResponse(status_code=400, content={"status": "failed", "error": "Script must be at least 10 characters"})
    if len(script) > MAX_SCRIPT_CHARACTERS:
        return JSONResponse(
            status_code=400,
            content={"status": "failed", "error": f"Script must be {MAX_SCRIPT_CHARACTERS:,} characters or fewer"},
        )

    model = (payload.model or "").strip() or DEFAULT_REWRITE_MODEL
    if not is_valid_gemini_model_id(model):
        return JSONResponse(status_code=400, content={"status": "failed", "error": "Invalid Gemini model ID"})

    legacy_tags = payload.autoEmotionTags
    keep_burmese = True if payload.keepBurmese is None else bool(payload.keepBurmese)
    rewrite_text = True if payload.rewriteText is None else bool(payload.rewriteText)
    include_emotion = (True if legacy_tags is None else bool(legacy_tags)) if payload.includeEmotion is None else bool(payload.includeEmotion)
    include_pause = (True if legacy_tags is None else bool(legacy_tags)) if payload.includePause is None else bool(payload.includePause)
    include_vocalization = (True if legacy_tags is None else bool(legacy_tags)) if payload.includeVocalization is None else bool(payload.includeVocalization)
    has_any_tag = include_emotion or include_pause or include_vocalization

    if not rewrite_text and not has_any_tag:
        return JSONResponse(
            status_code=400,
            content={"status": "failed", "error": "Enable at least one option (Rewrite, Emotion, Pause, or Vocalization)."},
        )

    plain_source = strip_inline_emotion_tags(script).strip()
    if not rewrite_text and len(plain_source) < 10:
        return JSONResponse(
            status_code=400,
            content={"status": "failed", "error": "Please enter at least 10 characters of spoken text before adding tags."},
        )

    if not read_env_key("GEMINI_API_KEY"):
        return JSONResponse(
            status_code=503,
            content={
                "status": "failed",
                "error": "Gemini API key is not configured.",
                "message": "Add GEMINI_API_KEY in Gemini API Settings first.",
            },
        )

    source_script = script if rewrite_text else plain_source
    tag_instructions = _build_tag_guidance(include_emotion, include_pause, include_vocalization)
    title_clean = (payload.title or "").strip()[:100]

    if not rewrite_text:
        prompt_parts = [
            "You are a voice-over director preparing a Burmese or English narration script for VoxCPM2 TTS voice cloning.",
            "TASK: Insert ONLY the allowed inline voice tags into the script below WITHOUT rewriting or changing a single word.",
            "STRICT INTEGRITY RULE: DO NOT change, add, delete, translate, correct, or rewrite ANY word, number, punctuation, or line break of the original text.",
            tag_instructions,
            "Output ONLY the tagged script text. Do not include markdown code fences, explanations, or quotes.",
            f"Title context: {title_clean}" if title_clean else "",
            "Original script:",
            source_script,
        ]
    else:
        lang_inst = (
            "Keep the rewritten script in Burmese/Myanmar language. Do not translate it into English."
            if keep_burmese
            else "Keep the original language unless the text clearly asks for another language."
        )
        prompt_parts = [
            "You are a senior narration script editor for a professional voice-over studio.",
            "Convert the user's original script into a narration-ready reading script.",
            lang_inst,
            "Do not change the story, category, facts, names, numbers, claims, message, or intent.",
            "Do not add documentary, warm story, brand, social, or any other separate style category.",
            tag_instructions,
            "Polish it for spoken delivery: add natural pauses using punctuation, short sentence breaks, smoother breath points, and clearer emphasis through wording and rhythm.",
            "Keep the output clean enough to paste directly into a TTS voice-over generator.",
            "Avoid making it much longer than the original. Output only the final narration-ready script.",
            f"Title context: {title_clean}" if title_clean else "",
            "Original script:",
            source_script,
        ]
    prompt = "\n\n".join(p for p in prompt_parts if p)

    status, data = _gemini_generate_raw(
        model,
        prompt,
        {"temperature": 0.45 if rewrite_text else 0.2, "topP": 0.9, "maxOutputTokens": 16384},
    )
    if status == 504:
        return JSONResponse(
            status_code=504,
            content={
                "status": "failed",
                "error": "Gemini request timed out.",
                "message": "Try a faster model or split a very long script.",
            },
        )
    if status < 200 or status >= 300:
        return JSONResponse(
            status_code=status if status >= 400 else 502,
            content={
                "status": "failed",
                "error": "Gemini script rewrite failed." if rewrite_text else "Gemini auto-tag failed.",
                "message": (data.get("error") or {}).get("message") or "Gemini returned an error.",
            },
        )

    candidates = data.get("candidates") or []
    parts = (candidates[0].get("content") or {}).get("parts") if candidates else []
    raw_output = "".join(str(p.get("text", "")) for p in (parts or [])).strip()
    if not raw_output:
        return JSONResponse(
            status_code=502,
            content={
                "status": "failed",
                "error": "Gemini returned an empty response.",
                "message": "Try a different model or shorten the script.",
            },
        )

    unwrapped = re.sub(r"\n?```$", "", re.sub(r"^```[\w-]*\n?", "", raw_output)).strip()
    if not rewrite_text:
        rewritten_script = _enforce_original_text_integrity(plain_source, unwrapped, include_emotion, include_pause, include_vocalization)
        tag_count = len(INLINE_TAG_RE.findall(rewritten_script))
    else:
        rewritten_script, tag_count = _sanitize_bracket_tags(unwrapped, include_emotion, include_pause, include_vocalization)

    return {
        "status": "completed",
        "title": title_clean or ("Narration Rewrite" if rewrite_text else "Tagged Script"),
        "originalCharacterCount": len(script),
        "rewrittenCharacterCount": len(rewritten_script),
        "model": model,
        "rewriteText": rewrite_text,
        "autoEmotionTags": has_any_tag,
        "tagCount": tag_count,
        "rewrittenScript": rewritten_script,
    }


class AutoTagPayload(BaseModel):
    script: str
    model: Optional[str] = None
    includeEmotion: Optional[bool] = True
    includePause: Optional[bool] = True
    includeVocalization: Optional[bool] = True


@router.post("/api/scripts/auto-tag")
def api_auto_tag(payload: AutoTagPayload):
    raw_script = payload.script or ""
    plain_script = strip_inline_emotion_tags(raw_script).strip()
    requested_model = (payload.model or "").strip()
    model = requested_model if (requested_model and is_valid_gemini_model_id(requested_model)) else DEFAULT_AUTO_TAG_MODEL

    include_emotion = payload.includeEmotion is not False
    include_pause = payload.includePause is not False
    include_vocalization = payload.includeVocalization is not False

    if not (include_emotion or include_pause or include_vocalization):
        return JSONResponse(
            status_code=400,
            content={"ok": False, "error": "Select at least one tag type (Emotion, Pause, or Vocalization)."},
        )
    if len(plain_script) < 10:
        return JSONResponse(
            status_code=400,
            content={"ok": False, "error": "Please enter at least 10 characters of script before using Auto Add."},
        )
    if len(raw_script) > MAX_SCRIPT_CHARACTERS:
        return JSONResponse(
            status_code=400,
            content={"ok": False, "error": f"Script must be {MAX_SCRIPT_CHARACTERS:,} characters or fewer."},
        )

    if not read_env_key("GEMINI_API_KEY"):
        return JSONResponse(
            status_code=400,
            content={"ok": False, "code": "MISSING_API_KEY", "error": "Gemini API key is not configured yet."},
        )

    emotion_tags = ", ".join(p["tag"] for p in EMOTION_PRESETS if p["category"] == "emotion")
    delivery_tags = ", ".join(p["tag"] for p in EMOTION_PRESETS if p["category"] == "delivery")
    vocalization_tags = ", ".join(p["tag"] for p in VOCALIZATION_PRESETS)
    pause_tags = ", ".join(p["tag"] for p in PAUSE_PRESETS)

    allowed_lines: List[str] = []
    placement_rules: List[str] = []
    if include_emotion:
        allowed_lines.append(f"- Emotions: {emotion_tags}")
        allowed_lines.append(f"- Delivery: {delivery_tags}")
        placement_rules.append(
            "Place [emotion] and [delivery] tags ONLY at the start of a sentence or paragraph — NEVER in the middle of a sentence. Keep 2–4 consecutive sentences sharing the same emotion, reset to [neutral] after emotional peaks, and never repeat the same emotion tag back-to-back."
        )
    else:
        placement_rules.append("DO NOT insert any [emotion] or [delivery] tags.")

    if include_vocalization:
        allowed_lines.append(f"- Native VoxCPM2 Vocalizations: {vocalization_tags}")
        placement_rules.append(
            "Use native vocalizations sparingly only where genuinely fitting (1–2 in short scripts, 2–4 in long scripts). They stay inline without splitting chunks and may be placed at a sentence start or naturally inline."
        )
    else:
        placement_rules.append("DO NOT insert any vocalization tags such as [sigh], [laughing], or [Uhm].")

    if include_pause:
        allowed_lines.append(f"- Pauses: {pause_tags}")
        placement_rules.append(
            "Use [pause] tags selectively only at major dramatic beats, reveals, or topic transitions (never before the first word and never after every sentence)."
        )
    else:
        placement_rules.append("DO NOT insert any [pause ...] tags.")

    numbered_rules = [f"{idx + 3}. {rule}" for idx, rule in enumerate(placement_rules)]
    numbered_rules.append(
        f"{len(placement_rules) + 3}. Output ONLY the tagged script text. Do not include markdown code fences, explanations, or quotes."
    )
    prompt = "\n".join(
        [
            "You are a voice-over director preparing a Burmese or English narration script for VoxCPM2 TTS voice cloning.",
            "TASK: Insert ONLY the selected inline voice tags below into the script without rewriting any words.",
            "",
            "STRICT RULES (MUST FOLLOW 100%):",
            "1. DO NOT change, add, delete, translate, correct, or rewrite ANY word, number, punctuation, or line break of the original text.",
            "2. ONLY insert tags from the ALLOWED TAGS list below using their exact spelling and capitalization.",
            *numbered_rules,
            "",
            "ALLOWED TAGS ONLY:",
            *allowed_lines,
            "",
            "ORIGINAL SCRIPT:",
            plain_script,
        ]
    )

    status, data = _gemini_generate_raw(model, prompt, {"temperature": 0.2})
    if status == 504:
        return JSONResponse(
            status_code=504,
            content={"ok": False, "error": "Gemini Auto Add timed out. Try a faster model or shorter script."},
        )
    if status < 200 or status >= 300:
        return JSONResponse(
            status_code=400 if 400 <= status < 500 else 502,
            content={
                "ok": False,
                "error": (data.get("error") or {}).get("message")
                or "Gemini API request failed. Please check your API key or model.",
            },
        )

    candidates = data.get("candidates") or []
    parts = (candidates[0].get("content") or {}).get("parts") if candidates else []
    raw_text = "".join(str(p.get("text", "")) for p in (parts or [])).strip()
    if not raw_text:
        return JSONResponse(
            status_code=502,
            content={"ok": False, "error": "Gemini returned an empty response. Please try again."},
        )

    unwrapped = re.sub(r"\n?```$", "", re.sub(r"^```[\w-]*\n?", "", raw_text)).strip()
    safe_tagged = _enforce_original_text_integrity(plain_script, unwrapped, include_emotion, include_pause, include_vocalization)
    tag_count = len(INLINE_TAG_RE.findall(safe_tagged))

    return {
        "ok": True,
        "model": model,
        "taggedScript": safe_tagged,
        "tagCount": tag_count,
    }
