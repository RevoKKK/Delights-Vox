import re
import unicodedata
from typing import Any, Dict, List, Optional, Tuple

VOICE_EMOTIONS = (
    "neutral",
    "calm",
    "warm",
    "cheerful",
    "excited",
    "hopeful",
    "curious",
    "serious",
    "confident",
    "dramatic",
    "suspenseful",
    "sad",
    "tender",
    "angry",
    "fearful",
    "sarcastic",
    "whisper",
    "soft",
    "shouting",
    "storytelling",
    "rushed",
    "slow",
)

VOICE_VOCALIZATIONS = ("laughing", "sigh", "uhm", "shh", "surprise", "hnn")
STYLE_INTENSITIES = ("subtle", "balanced", "expressive")

EMOTION_PRESETS: List[Dict[str, str]] = [
    {"id": "neutral", "category": "emotion", "tag": "[neutral]"},
    {"id": "calm", "category": "emotion", "tag": "[calm]"},
    {"id": "warm", "category": "emotion", "tag": "[warm]"},
    {"id": "cheerful", "category": "emotion", "tag": "[cheerful]"},
    {"id": "excited", "category": "emotion", "tag": "[excited]"},
    {"id": "hopeful", "category": "emotion", "tag": "[hopeful]"},
    {"id": "curious", "category": "emotion", "tag": "[curious]"},
    {"id": "serious", "category": "emotion", "tag": "[serious]"},
    {"id": "confident", "category": "emotion", "tag": "[confident]"},
    {"id": "dramatic", "category": "emotion", "tag": "[dramatic]"},
    {"id": "suspenseful", "category": "emotion", "tag": "[suspenseful]"},
    {"id": "sad", "category": "emotion", "tag": "[sad]"},
    {"id": "tender", "category": "emotion", "tag": "[tender]"},
    {"id": "angry", "category": "emotion", "tag": "[angry]"},
    {"id": "fearful", "category": "emotion", "tag": "[fearful]"},
    {"id": "sarcastic", "category": "emotion", "tag": "[sarcastic]"},
    {"id": "whisper", "category": "delivery", "tag": "[whisper]"},
    {"id": "soft", "category": "delivery", "tag": "[soft]"},
    {"id": "shouting", "category": "delivery", "tag": "[shouting]"},
    {"id": "storytelling", "category": "delivery", "tag": "[storytelling]"},
    {"id": "rushed", "category": "delivery", "tag": "[rushed]"},
    {"id": "slow", "category": "delivery", "tag": "[slow]"},
]

VOCALIZATION_PRESETS: List[Dict[str, str]] = [
    {"id": "laughing", "tag": "[laughing]"},
    {"id": "sigh", "tag": "[sigh]"},
    {"id": "uhm", "tag": "[Uhm]"},
    {"id": "shh", "tag": "[Shh]"},
    {"id": "surprise", "tag": "[Surprise-wa]"},
    {"id": "hnn", "tag": "[Dissatisfaction-hnn]"},
]

VOXCPM2_VOCALIZATION_TAGS: Dict[str, str] = {
    "laughing": "[laughing]",
    "sigh": "[sigh]",
    "uhm": "[Uhm]",
    "shh": "[Shh]",
    "surprise": "[Surprise-wa]",
    "hnn": "[Dissatisfaction-hnn]",
}

PAUSE_PRESETS: List[Dict[str, str]] = [
    {"label": "Pause 0.3s", "tag": "[pause 0.3s]"},
    {"label": "Pause 0.6s", "tag": "[pause 0.6s]"},
    {"label": "Pause 1.0s", "tag": "[pause 1.0s]"},
    {"label": "Pause 1.5s", "tag": "[pause 1.5s]"},
]

EMOTION_ALIASES: Dict[str, str] = {
    "energetic": "excited",
    "happy": "cheerful",
    "empathetic": "tender",
    "nervous": "fearful",
    "scared": "fearful",
    "whispers": "whisper",
    "whispering": "whisper",
    "shout": "shouting",
    "shouts": "shouting",
    "yelling": "shouting",
}

VOCALIZATION_ALIASES: Dict[str, str] = {
    "laugh": "laughing",
    "laughs": "laughing",
    "chuckle": "laughing",
    "chuckles": "laughing",
    "chuckling": "laughing",
    "giggle": "laughing",
    "giggles": "laughing",
    "giggling": "laughing",
    "sighs": "sigh",
    "sighing": "sigh",
    "exhale": "sigh",
    "exhales": "sigh",
    "deep breath": "sigh",
    "inhales": "sigh",
    "breath": "sigh",
    "um": "uhm",
    "surprise-wa": "surprise",
    "surprise-yo": "surprise",
    "gasp": "surprise",
    "gasps": "surprise",
    "gasping": "surprise",
    "dissatisfaction-hnn": "hnn",
    "snort": "hnn",
    "snorts": "hnn",
}

INLINE_TAG_RE = re.compile(
    r"\[(neutral|calm|warm|cheerful|happy|excited|energetic|hopeful|curious|serious|confident|"
    r"dramatic|suspenseful|sad|tender|empathetic|angry|fearful|nervous|scared|sarcastic|"
    r"whisper|whispers|whispering|soft|shouting|shout|shouts|yelling|storytelling|rushed|slow|"
    r"laughs|laugh|laughing|chuckles|chuckle|chuckling|giggles|giggle|giggling|"
    r"sighs|sigh|sighing|uhm|um|shh|surprise-wa|surprise-yo|surprise|"
    r"dissatisfaction-hnn|hnn|question-(?:ah|ei|en|oh)|"
    r"gasp|gasps|gasping|clears\s+throat|coughs|cough|coughing|snorts|snort|"
    r"crying|cry|sobs|sobbing|yawn|yawns|yawning|exhales|exhale|deep\s+breath|inhales|breath|"
    r"short\s+pause|long\s+pause|pause(?:\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?)\]",
    re.IGNORECASE,
)

EMOTION_PROMPTS: Dict[str, Dict[str, str]] = {
    "calm": {
        "subtle": "calm and steady tone",
        "balanced": "calm, gentle, steady tone",
        "expressive": "deeply calm, soothing, unhurried tone",
    },
    "warm": {
        "subtle": "slightly warm and friendly tone",
        "balanced": "warm, friendly, natural tone",
        "expressive": "very warm, heartfelt, welcoming tone",
    },
    "cheerful": {
        "subtle": "lightly smiling, pleasant tone",
        "balanced": "cheerful, bright, smiling tone",
        "expressive": "very cheerful, joyful, upbeat tone",
    },
    "excited": {
        "subtle": "slightly upbeat, lively tone",
        "balanced": "energetic, enthusiastic, bright tone",
        "expressive": "very excited, high-energy, lively tone",
    },
    "hopeful": {
        "subtle": "gently optimistic tone",
        "balanced": "hopeful, uplifting, encouraging tone",
        "expressive": "deeply hopeful, warm, uplifting tone",
    },
    "curious": {
        "subtle": "slightly inquisitive tone",
        "balanced": "curious, intrigued, wondering tone",
        "expressive": "very curious, eager, questioning tone",
    },
    "serious": {
        "subtle": "slightly serious, measured tone",
        "balanced": "serious, grounded, steady tone",
        "expressive": "deeply serious, solemn, focused tone",
    },
    "confident": {
        "subtle": "steady, self-assured tone",
        "balanced": "confident, clear, firm tone",
        "expressive": "strongly confident, decisive, firm tone",
    },
    "dramatic": {
        "subtle": "slightly emphatic, dramatic tone",
        "balanced": "dramatic, expressive inflection",
        "expressive": "intense, heightened dramatic inflection",
    },
    "suspenseful": {
        "subtle": "slightly tense, intriguing tone",
        "balanced": "suspenseful, hushed, tense tone",
        "expressive": "deeply suspenseful, tense, hushed tone",
    },
    "sad": {
        "subtle": "slightly soft and reflective tone",
        "balanced": "soft, gentle, melancholic tone",
        "expressive": "sorrowful, tender, deeply emotional tone",
    },
    "tender": {
        "subtle": "gentle, reassuring tone",
        "balanced": "tender, caring, comforting tone",
        "expressive": "deeply tender, affectionate, heartfelt tone",
    },
    "angry": {
        "subtle": "firm, slightly irritated tone",
        "balanced": "frustrated, stern, sharp angry tone",
        "expressive": "strongly angry, sharp, forceful tone",
    },
    "fearful": {
        "subtle": "slightly uneasy, hesitant tone",
        "balanced": "anxious, nervous, uneasy tone",
        "expressive": "fearful, trembling, tense worried tone",
    },
    "sarcastic": {
        "subtle": "mildly dry, playful undertone",
        "balanced": "sarcastic, dry, ironic tone",
        "expressive": "sharply sarcastic, deadpan ironic tone",
    },
    "whisper": {
        "subtle": "quiet, soft-spoken intimate tone",
        "balanced": "soft, hushed, whisper-like tone",
        "expressive": "very quiet, breathy whisper",
    },
    "soft": {
        "subtle": "gently lowered volume",
        "balanced": "soft-spoken, gentle, low volume",
        "expressive": "very soft, delicate, quiet tone",
    },
    "shouting": {
        "subtle": "raised, emphatic projection",
        "balanced": "loud, urgent, strongly projected tone",
        "expressive": "intense shouting, loud high-energy projection",
    },
    "storytelling": {
        "subtle": "natural flowing cadence",
        "balanced": "engaging, expressive narrative cadence",
        "expressive": "vivid, expressive cadence with clear emphasis",
    },
    "rushed": {
        "subtle": "slightly brisk, lively pace",
        "balanced": "hurried, urgent, fast pace",
        "expressive": "very fast, breathless, urgent pace",
    },
    "slow": {
        "subtle": "slightly unhurried, measured pace",
        "balanced": "slow, deliberate, thoughtful pace",
        "expressive": "very slow, weighty, deliberate pace",
    },
}


def normalize_voice_emotion(value: Optional[str]) -> str:
    lowered = re.sub(r"\s+", " ", (value or "neutral").strip().lower())
    if lowered in EMOTION_ALIASES:
        return EMOTION_ALIASES[lowered]
    if lowered in VOICE_EMOTIONS:
        return lowered
    return "neutral"


def parse_voice_vocalization(value: Optional[str]) -> Optional[str]:
    lowered = re.sub(r"\s+", " ", (value or "").strip().lower())
    if lowered in VOCALIZATION_ALIASES:
        return VOCALIZATION_ALIASES[lowered]
    if lowered in VOICE_VOCALIZATIONS:
        return lowered
    return None


def normalize_style_intensity(value: Optional[str]) -> str:
    lowered = (value or "balanced").strip().lower()
    return lowered if lowered in STYLE_INTENSITIES else "balanced"


def speed_guidance_text(speed: float) -> str:
    if speed <= 0.85:
        return "slow, deliberate pacing"
    if speed <= 0.95:
        return "slightly slower pacing"
    if speed >= 1.15:
        return "brisk pacing"
    if speed >= 1.05:
        return "slightly faster pacing"
    return ""


def build_emotion_control_prompt(emotion: str, speed: float, intensity: str = "balanced") -> str:
    norm_emotion = normalize_voice_emotion(emotion)
    norm_intensity = normalize_style_intensity(intensity)
    parts: List[str] = []
    if norm_emotion != "neutral" and norm_emotion in EMOTION_PROMPTS:
        parts.append(EMOTION_PROMPTS[norm_emotion][norm_intensity])
    pace = speed_guidance_text(speed)
    if pace:
        parts.append(pace)
    return ", ".join(parts)


def strip_inline_emotion_tags(script: str) -> str:
    return re.sub(r"[ \t]{2,}", " ", INLINE_TAG_RE.sub(" ", script)).strip()


def format_text_with_voxcpm2_vocalizations(
    raw_text: str,
    leading_vocalizations: Optional[List[str]] = None,
    trailing_vocalizations: Optional[List[str]] = None,
) -> Tuple[str, bool]:
    has_native = False

    def _replace(m: re.Match) -> str:
        nonlocal has_native
        inner = m.group(1).strip()
        lower = inner.lower()
        if re.match(r"^question-(ah|ei|en|oh)$", lower):
            has_native = True
            return f"[Question-{lower[len('question-'):]}]"
        if lower == "surprise-yo":
            has_native = True
            return "[Surprise-yo]"
        parsed = parse_voice_vocalization(inner)
        if parsed:
            has_native = True
            return VOXCPM2_VOCALIZATION_TAGS[parsed]
        return m.group(0)

    normalized_body = re.sub(r"\[([^\]]+)\]", _replace, raw_text).strip()
    lead_tags = [VOXCPM2_VOCALIZATION_TAGS[p] for c in (leading_vocalizations or []) if (p := parse_voice_vocalization(c))]
    tail_tags = [VOXCPM2_VOCALIZATION_TAGS[p] for c in (trailing_vocalizations or []) if (p := parse_voice_vocalization(c))]

    result = normalized_body
    if lead_tags:
        prefix = " ".join(lead_tags)
        if not result.startswith(prefix):
            result = f"{prefix} {result}" if result else prefix
        has_native = True
    if tail_tags:
        suffix = " ".join(tail_tags)
        if not result.endswith(suffix):
            result = f"{result} {suffix}" if result else suffix
        has_native = True
    return result, has_native


# --- Sentence-First Two-Tier Script Chunker (Exact port of script-chunker.ts) ---

CLOSING_PUNCTUATION = {'"', "'", "”", "’", ")", "]", "»", "』", "」"}
ABBREVIATIONS = {"mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "fig", "no"}
CLAUSE_PUNCTUATION = set("၊,;:—–")
BURMESE_CLAUSE_CONNECTORS = (
    "ဘာကြောင့်လဲဆိုတော့",
    "အဲဒါကြောင့်",
    "ဒါပေမဲ့",
    "သို့သော်",
    "ပြီးတော့",
    "ဒါကြောင့်",
    "တကယ်တော့",
    "ဒါ့အပြင်",
    "ဆိုပေမဲ့",
    "ဖြစ်ပြီး",
    "ဆိုရင်",
)


def _is_combining_mark(ch: str) -> bool:
    return bool(ch) and unicodedata.category(ch).startswith("M")


def _split_grapheme_clusters(text: str) -> List[str]:
    clusters: List[str] = []
    i = 0
    n = len(text)
    while i < n:
        cluster = text[i]
        i += 1
        while i < n:
            if _is_combining_mark(text[i]):
                cluster += text[i]
                i += 1
            elif cluster.endswith("\u1039"):
                cluster += text[i]
                i += 1
            else:
                break
        clusters.append(cluster)
    return clusters


def _grapheme_boundaries(text: str) -> List[int]:
    indices: List[int] = []
    offset = 0
    for g in _split_grapheme_clusters(text):
        offset += len(g)
        if 0 < offset < len(text):
            indices.append(offset)
    return indices


def _is_sentence_ending_period(text: str, index: int) -> bool:
    prev = text[index - 1] if index > 0 else ""
    nxt = text[index + 1] if index + 1 < len(text) else ""
    if prev == "." or nxt == ".":
        return False
    if prev.isdigit() and nxt.isdigit():
        return False
    prev2 = text[index - 2] if index > 1 else ""
    if prev.isalpha() and prev.isascii() and not (prev2.isalpha() and prev2.isascii()) and nxt.isalpha() and nxt.isascii():
        return False
    m = re.search(r"([A-Za-z]+)$", text[max(0, index - 8) : index])
    if m and m.group(1).lower() in ABBREVIATIONS:
        return False
    probe = index + 1
    while probe < len(text) and text[probe] in CLOSING_PUNCTUATION:
        probe += 1
    after = text[probe] if probe < len(text) else ""
    return after == "" or after.isspace() or ("\u1000" <= after <= "\u109F")


def _split_paragraph_into_sentences(paragraph: str) -> List[str]:
    text = paragraph.strip()
    if not text:
        return []
    sentences: List[str] = []
    start = 0
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        is_hard = ch in ("။", "?", "!")
        is_period = ch == "." and _is_sentence_ending_period(text, i)
        if is_hard or is_period:
            end = i + 1
            while end < n and text[end] in ("။", "?", "!"):
                end += 1
            while end < n and text[end] in CLOSING_PUNCTUATION:
                end += 1
            sent = text[start:end].strip()
            if sent:
                sentences.append(sent)
            start = end
            while start < n and text[start].isspace():
                start += 1
            i = start
            continue
        i += 1
    if start < n:
        tail = text[start:].strip()
        if tail:
            sentences.append(tail)
    return sentences


def _split_by_grapheme_limit(text: str, max_chars: int) -> List[str]:
    graphemes = _split_grapheme_clusters(text.strip())
    chunks: List[str] = []
    start = 0
    n = len(graphemes)
    while start < n:
        end = start
        char_len = 0
        last_space_end = -1
        while end < n:
            next_len = char_len + len(graphemes[end])
            if next_len > max_chars and end > start:
                break
            char_len = next_len
            if graphemes[end].isspace() and char_len >= max_chars * 0.45:
                last_space_end = end
            end += 1
        cut = last_space_end if (end < n and last_space_end > start) else end
        piece = "".join(graphemes[start:cut]).strip()
        if piece:
            chunks.append(piece)
        start = cut
        while start < n and graphemes[start].isspace():
            start += 1
    return chunks


def _pick_closest(candidates: List[int], ideal: int, min_cut: int, max_cut: int) -> Optional[int]:
    best = None
    best_dist = 10**9
    for idx in candidates:
        if idx < min_cut or idx > max_cut:
            continue
        dist = abs(idx - ideal)
        if dist < best_dist:
            best_dist = dist
            best = idx
    return best


def _find_balanced_split_point(text: str, ideal: int, min_cut: int, max_cut: int) -> Optional[int]:
    clause_candidates: List[int] = []
    for i, ch in enumerate(text):
        if ch in CLAUSE_PUNCTUATION:
            end = i + 1
            while end < len(text) and text[end] in CLOSING_PUNCTUATION:
                end += 1
            clause_candidates.append(end)
    cut = _pick_closest(clause_candidates, ideal, min_cut, max_cut)
    if cut is not None:
        return cut

    connector_candidates: List[int] = []
    for conn in BURMESE_CLAUSE_CONNECTORS:
        pos = min_cut
        while pos <= max_cut:
            found = text.find(conn, pos)
            if found == -1 or found > max_cut:
                break
            before = text[found - 1] if found > 0 else ""
            if not _is_combining_mark(text[found]) and text[found] != "\u1039" and before != "\u1039":
                connector_candidates.append(found)
            pos = found + len(conn)
    cut = _pick_closest(connector_candidates, ideal, min_cut, max_cut)
    if cut is not None:
        return cut

    space_candidates = [i for i in range(min_cut, min(max_cut + 1, len(text))) if text[i].isspace()]
    cut = _pick_closest(space_candidates, ideal, min_cut, max_cut)
    if cut is not None:
        return cut

    return _pick_closest(_grapheme_boundaries(text), ideal, min_cut, max_cut)


def _split_oversized_sentence_balanced(sentence: str, soft_max: int, hard_max: int) -> List[str]:
    trimmed = sentence.strip()
    if not trimmed:
        return []
    if len(trimmed) <= hard_max:
        return [trimmed]
    target_len = max(soft_max, round(hard_max * 0.72))
    desired_parts = max(2, -(-len(trimmed) // target_len))
    ideal = round(len(trimmed) / desired_parts)
    min_cut = max(45, int(ideal * 0.55))
    max_cut = min(hard_max, max(min_cut, min(len(trimmed) - 45, int(-(-(ideal * 1.45) // 1)))))
    cut = _find_balanced_split_point(trimmed, ideal, min_cut, max_cut)
    if cut is None or cut <= 0 or cut >= len(trimmed):
        return _split_by_grapheme_limit(trimmed, hard_max)
    left, right = trimmed[:cut].strip(), trimmed[cut:].strip()
    if not left or not right:
        return _split_by_grapheme_limit(trimmed, hard_max)
    return _split_oversized_sentence_balanced(left, soft_max, hard_max) + _split_oversized_sentence_balanced(right, soft_max, hard_max)


def _merge_tiny_chunks(chunks: List[str], soft_max: int, hard_max: int) -> List[str]:
    if len(chunks) <= 1:
        return chunks
    min_chars = min(75, max(35, int(soft_max * 0.28)))
    merged: List[str] = []
    for ch in chunks:
        if merged and len(ch) < min_chars and len(merged[-1]) + 1 + len(ch) <= hard_max:
            merged[-1] = f"{merged[-1]} {ch}"
            continue
        merged.append(ch)
    if len(merged) >= 2 and len(merged[0]) < min_chars and len(merged[0]) + 1 + len(merged[1]) <= hard_max:
        merged[1] = f"{merged[0]} {merged[1]}"
        merged.pop(0)
    return merged


def split_script_into_chunks(script: str, max_characters: int = 260, hard_max_characters: Optional[int] = None) -> List[str]:
    normalized = script.replace("\r\n", "\n").strip()
    if not normalized:
        return []
    soft_max = max(80, round(max_characters))
    hard_max = max(soft_max, round(hard_max_characters if hard_max_characters is not None else soft_max * 1.65))
    min_chars = min(75, max(35, int(soft_max * 0.28)))

    paragraphs = [
        re.sub(r"[ \t]{2,}", " ", re.sub(r"\n+", " ", blk)).strip()
        for blk in re.split(r"\n{2,}", normalized)
    ]
    paragraphs = [p for p in paragraphs if p]

    chunks: List[str] = []
    for para in paragraphs:
        sentences: List[str] = []
        for s in _split_paragraph_into_sentences(para):
            sentences.extend(_split_oversized_sentence_balanced(s, soft_max, hard_max))
        current = ""
        for idx, sent in enumerate(sentences):
            if not current:
                current = sent
                continue
            cand = f"{current} {sent}"
            is_short_tail = (idx == len(sentences) - 1) and len(sent) < min_chars
            if len(cand) <= soft_max or (is_short_tail and len(cand) <= hard_max):
                current = cand
                continue
            chunks.append(current)
            current = sent
        if current:
            chunks.append(current)
    return _merge_tiny_chunks(chunks, soft_max, hard_max)


def _parse_pause_tag_ms(tag_name: str, amount_str: Optional[str], unit: Optional[str]) -> int:
    if tag_name == "short pause":
        return 350
    if tag_name == "long pause":
        return 1200
    try:
        numeric = float(amount_str) if amount_str else 0.8
    except ValueError:
        return 800
    if numeric <= 0:
        return 800
    ms = numeric if (unit and unit.lower() == "ms") else numeric * 1000.0
    return max(150, min(4000, round(ms)))


def split_tagged_script_into_chunks(
    script: str,
    max_characters: int = 260,
    default_emotion: str = "neutral",
    hard_max_characters: Optional[int] = None,
) -> List[Dict[str, Any]]:
    normalized = script.replace("\r\n", "\n").strip()
    if not normalized:
        return []

    result: List[Dict[str, Any]] = []
    active_emotion = normalize_voice_emotion(default_emotion)
    active_explicit = active_emotion != "neutral"
    pending_span = ""
    last_index = 0

    def flush_pending():
        nonlocal pending_span
        cleaned = pending_span.strip()
        pending_span = ""
        if not cleaned:
            return
        for piece in split_script_into_chunks(cleaned, max_characters, hard_max_characters):
            p = piece.strip()
            if not p:
                continue
            result.append(
                {
                    "text": p,
                    "emotion": active_emotion,
                    "hasExplicitEmotion": active_explicit,
                    "pauseAfterMs": None,
                }
            )

    for m in INLINE_TAG_RE.finditer(normalized):
        pending_span += normalized[last_index : m.start()]
        full_inner = re.sub(r"\s+", " ", m.group(1).strip().lower())
        if full_inner.startswith("pause") or full_inner in ("short pause", "long pause"):
            flush_pending()
            pause_ms = _parse_pause_tag_ms(full_inner, m.group(2), m.group(3))
            if result:
                prev_ms = result[-1].get("pauseAfterMs") or 0
                result[-1]["pauseAfterMs"] = min(4000, prev_ms + pause_ms)
        else:
            is_special_native = bool(re.match(r"^question-(ah|ei|en|oh)$", full_inner)) or full_inner == "surprise-yo"
            voc = parse_voice_vocalization(full_inner)
            if voc or is_special_native:
                native_tag = (
                    "[Surprise-yo]"
                    if full_inner == "surprise-yo"
                    else (f"[Question-{full_inner[len('question-'):]}]" if is_special_native else VOXCPM2_VOCALIZATION_TAGS[voc])
                )
                needs_space = bool(pending_span) and not pending_span[-1].isspace()
                pending_span += f"{' ' if needs_space else ''}{native_tag} "
            else:
                next_emotion = normalize_voice_emotion(full_inner)
                if next_emotion != active_emotion:
                    flush_pending()
                    active_emotion = next_emotion
                    active_explicit = active_emotion != "neutral"
                elif pending_span and not pending_span[-1].isspace():
                    pending_span += " "
        last_index = m.end()

    pending_span += normalized[last_index:]
    flush_pending()

    merged: List[Dict[str, Any]] = []
    for item in result:
        spoken_only = strip_inline_emotion_tags(item["text"])
        _, has_native = format_text_with_voxcpm2_vocalizations(item["text"])
        if not spoken_only and has_native and merged:
            prev = merged[-1]
            prev["text"] = f"{prev['text'].rstrip()} {item['text'].strip()}"
            prev["hasExplicitEmotion"] = True
            if item.get("pauseAfterMs"):
                prev["pauseAfterMs"] = min(4000, (prev.get("pauseAfterMs") or 0) + item["pauseAfterMs"])
            continue
        if has_native:
            item["hasExplicitEmotion"] = True
        merged.append(item)

    return merged


# ====================================================================
# Multi-Speaker Dialogue Parser & Turn-Aware Chunker (v1.1)
# ====================================================================
_SPEAKER_LINE_RE = re.compile(r"^\s*([^\n:\[\]：]{1,36}?)\s*[:：](.*)$")
_ONLY_DIGITS_OR_PUNCT_RE = re.compile(r"^[\d\u1040-\u1049\s\.,\-_/#()+]+$")
_NON_SPEAKER_LABELS = {
    "http",
    "https",
    "ftp",
    "mailto",
    "note",
    "notes",
    "tip",
    "tips",
    "example",
    "warning",
    "summary",
    "title",
    "chapter",
    "scene",
    "မှတ်ချက်",
    "ဥပမာ",
    "သတိပြုရန်",
    "အကျဉ်းချုပ်",
}


def _norm_speaker_key(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).lower()


def _slug_speaker_id(name: str, fallback_idx: int = 1) -> str:
    ascii_part = re.sub(r"[^a-z0-9]+", "_", _norm_speaker_key(name)).strip("_")
    if ascii_part:
        return f"spk_{ascii_part[:24]}"
    # Deterministic hex suffix for non-ASCII (e.g. Burmese) names
    hex_id = "".join(f"{ord(c):x}" for c in _norm_speaker_key(name)[:6])
    return f"spk_{hex_id or fallback_idx}"


def _parse_speaker_prefix(line: str, known_keys: Optional[set[str]] = None) -> Optional[Tuple[str, str]]:
    """
    Parse 'SpeakerName: spoken text' at the start of a line.
    Returns (label, remainder) if valid speaker turn, otherwise None.
    """
    m = _SPEAKER_LINE_RE.match(line)
    if not m:
        return None
    raw_label = re.sub(r"\s+", " ", m.group(1).strip())
    rest = m.group(2)
    if not raw_label:
        return None
    # Reject URLs like https://...
    if rest.startswith("//"):
        return None
    # Reject pure numbers / timestamps like 10:30 or ၁၀:၃၀
    if _ONLY_DIGITS_OR_PUNCT_RE.match(raw_label):
        return None
    if rest and rest[0].isdigit() and len(raw_label) <= 4:
        return None
    key = _norm_speaker_key(raw_label)
    known = known_keys or set()
    # If explicitly defined in Cast Panel, always accept
    if key in known:
        return raw_label, rest.strip()
    # Heuristic guards for unmapped labels
    if key in _NON_SPEAKER_LABELS:
        return None
    if len(raw_label.split()) > 4:
        return None
    if any(ch in raw_label for ch in ("။", "၊", "?", "!", '"', "'", "(", ")")):
        return None
    return raw_label, rest.strip()


def detect_speakers_in_script(script: str, known_names: Optional[List[str]] = None) -> List[str]:
    """Return unique speaker labels in order of first appearance."""
    normalized = (script or "").replace("\r\n", "\n")
    known_keys = {_norm_speaker_key(n) for n in (known_names or []) if _norm_speaker_key(n)}
    seen: set[str] = set()
    ordered: List[str] = []
    for line in normalized.split("\n"):
        parsed = _parse_speaker_prefix(line, known_keys)
        if not parsed:
            continue
        label, _ = parsed
        key = _norm_speaker_key(label)
        if key not in seen:
            seen.add(key)
            ordered.append(label)
    return ordered


def split_dialogue_script_into_chunks(
    script: str,
    speakers: Optional[List[Dict[str, Any]]] = None,
    max_characters: int = 260,
    default_emotion: str = "neutral",
    hard_max_characters: Optional[int] = None,
    unlabeled_mode: str = "continue",
) -> List[Dict[str, Any]]:
    """
    Parse a multi-speaker dialogue script ('Host: ...', 'Guest: ...') into turn-isolated chunks.
    Never merges two different speakers into the same chunk.
    unlabeled_mode:
      - 'continue': unlabeled lines continue the active speaker (best for podcasts/dialogues)
      - 'main': unlabeled lines revert to the primary/first speaker (best for narrator + quotes)
    """
    normalized = (script or "").replace("\r\n", "\n").strip()
    if not normalized:
        return []

    speaker_list = [s for s in (speakers or []) if isinstance(s, dict) and str(s.get("name") or "").strip()]
    by_key: Dict[str, Dict[str, Any]] = {}
    for idx, sp in enumerate(speaker_list):
        name = str(sp.get("name") or "").strip()
        key = _norm_speaker_key(name)
        if not key or key in by_key:
            continue
        by_key[key] = {
            "id": str(sp.get("id") or _slug_speaker_id(name, idx + 1)).strip(),
            "name": name,
            "defaultEmotion": normalize_voice_emotion(sp.get("defaultEmotion") or sp.get("emotion") or default_emotion),
        }

    if by_key:
        main_speaker = next(iter(by_key.values()))
    else:
        main_speaker = {
            "id": "spk_main",
            "name": "Host",
            "defaultEmotion": normalize_voice_emotion(default_emotion),
        }
        by_key[_norm_speaker_key(main_speaker["name"])] = main_speaker

    known_keys = set(by_key.keys())
    mode = "main" if str(unlabeled_mode or "").strip().lower() == "main" else "continue"

    def resolve_speaker(label: str) -> Dict[str, Any]:
        key = _norm_speaker_key(label)
        if key in by_key:
            return by_key[key]
        created = {
            "id": _slug_speaker_id(label, len(by_key) + 1),
            "name": label.strip(),
            "defaultEmotion": normalize_voice_emotion(default_emotion),
        }
        by_key[key] = created
        known_keys.add(key)
        return created

    turns: List[Dict[str, Any]] = []
    active_speaker = main_speaker
    buf_lines: List[str] = []

    def flush_turn():
        nonlocal buf_lines
        body = "\n".join(buf_lines).strip()
        buf_lines = []
        if body:
            turns.append({"speaker": active_speaker, "text": body})

    for raw_line in normalized.split("\n"):
        stripped = raw_line.strip()
        if not stripped:
            if buf_lines:
                buf_lines.append("")
            continue

        parsed = _parse_speaker_prefix(raw_line, known_keys)
        if parsed:
            label, rest = parsed
            next_speaker = resolve_speaker(label)
            if next_speaker["id"] != active_speaker["id"] or buf_lines:
                flush_turn()
            active_speaker = next_speaker
            if rest:
                buf_lines.append(rest)
        else:
            if mode == "main" and active_speaker["id"] != main_speaker["id"]:
                flush_turn()
                active_speaker = main_speaker
            buf_lines.append(stripped)

    flush_turn()

    all_chunks: List[Dict[str, Any]] = []
    for turn in turns:
        spk = turn["speaker"]
        turn_text = turn["text"]

        # Preserve standalone/leading [pause ...] tags at the start of a turn on the previous chunk
        lead_pause_ms = 0
        while True:
            lead_m = re.match(
                r"^\s*\[(pause(?:\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?|short\s+pause|long\s+pause)\]\s*",
                turn_text,
                flags=re.IGNORECASE,
            )
            if not lead_m:
                break
            inner = re.sub(r"\s+", " ", lead_m.group(1).strip().lower())
            lead_pause_ms = min(4000, lead_pause_ms + _parse_pause_tag_ms(inner, lead_m.group(2), lead_m.group(3)))
            turn_text = turn_text[lead_m.end() :]

        if lead_pause_ms > 0 and all_chunks:
            prev_p = all_chunks[-1].get("pauseAfterMs") or 0
            all_chunks[-1]["pauseAfterMs"] = min(4000, prev_p + lead_pause_ms)

        if not turn_text.strip():
            continue

        sub_chunks = split_tagged_script_into_chunks(
            turn_text,
            max_characters=max_characters,
            default_emotion=spk["defaultEmotion"],
            hard_max_characters=hard_max_characters,
        )
        for ch in sub_chunks:
            all_chunks.append(
                {
                    **ch,
                    "speakerId": spk["id"],
                    "speakerName": spk["name"],
                    "isSpeakerSwitchAfter": False,
                }
            )

    for idx in range(len(all_chunks) - 1):
        all_chunks[idx]["isSpeakerSwitchAfter"] = (
            all_chunks[idx]["speakerId"] != all_chunks[idx + 1]["speakerId"]
        )

    return all_chunks
