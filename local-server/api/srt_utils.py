import math
import re
from difflib import SequenceMatcher
from typing import Any, Dict, List, Optional, Tuple

from .audio_dsp import get_punctuation_pause_ms
from .emotion_tags_and_chunker import strip_inline_emotion_tags

PRESET_CONFIG: Dict[str, Dict[str, int]] = {
    # 16:9 YouTube: clean 1-line readable cues (~24-42 Burmese chars)
    "youtube": {"maxUnits": 16, "minCueMs": 420},
    # 9:16 TikTok / Shorts: punchy vertical-safe cues (~12-24 Burmese chars)
    "tiktok": {"maxUnits": 8, "minCueMs": 300},
}

# Keeps Burmese orthographic syllables (kinzi, stacked subjoiners, medials, vowels, asat coda, tones)
# and Latin/numeric words completely intact so subtitles never break mid-syllable.
TOKEN_RE = re.compile(
    r"(?:[\u1004\u101B]\u103A\u1039)?[\u1000-\u102A\u103F\u104E](?:\u1039[\u1000-\u1021])?[\u103B-\u103E]*[\u102B-\u1032\u1036-\u1038\u103A]*(?:[\u1000-\u1021]\u103A(?![\u1039\u102B-\u1032\u103B-\u103E])[\u1036-\u1038]*)?"
    r"|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*"
    r"|\s+|.",
    re.UNICODE,
)

# Discourse & clause starters (bonus on spaces, or Tier-2 fallback ONLY when no space exists)
BURMESE_BREAK_BEFORE = (
    "ဘာကြောင့်လဲဆိုတော့",
    "ဘာလို့လဲဆိုတော့",
    "အဲဒါကြောင့်",
    "အဲဒါကတော့",
    "အခါကျတော့",
    "ဒါပေမဲ့",
    "သို့သော်",
    "ပြီးတော့",
    "ဒါကြောင့်",
    "တကယ်တော့",
    "ဒါ့အပြင်",
    "ဆိုပေမဲ့",
    "နောက်တစ်နေ့",
    "အဲဒီလို",
    "ဒါဆိုရင်",
    "ဒါဆို",
    "ဥပမာ",
)

# Burmese possessives, demonstratives & modifiers that MUST stay attached to the following noun/verb
BURMESE_NO_BREAK_AFTER = {
    "ငါ့",
    "ငါ",
    "ကိုယ့်",
    "သူ့",
    "မင်း",
    "မင်းရဲ့",
    "ငါ့ရဲ့",
    "ကိုယ့်ရဲ့",
    "သူ့ရဲ့",
    "ကျွန်တော့်",
    "ကျွန်တော့်ရဲ့",
    "ကျွန်မ",
    "ကျွန်မရဲ့",
    "သူမ",
    "သူမရဲ့",
    "ဒီ",
    "ဒီလို",
    "အဲဒီ",
    "အဲဒီလို",
    "ဟို",
    "မ",
    "အရမ်း",
    "တကယ်",
    "သိပ်",
    "အလွန်",
    "ပို",
    "ပိုပြီး",
    "ဘယ်",
}

CLOSING_QUOTES = set('"\'”’)]}»』」')
OPENING_QUOTES = set('"\'“‘([{«『「')
CLAUSE_PUNCT_RE = re.compile(r"^[၊,;:\-—–)]+$")
LATIN_NUM_RE = re.compile(r"^[A-Za-z0-9]")


def _tokenize(text: str) -> List[Dict[str, Any]]:
    tokens: List[Dict[str, Any]] = []
    for m in TOKEN_RE.finditer(text):
        part = m.group(0)
        start = m.start()
        end = m.end()
        if part.isspace():
            tokens.append({"text": " ", "units": 0.35, "isClausePunct": False, "isSpace": True, "start": start, "end": end})
        elif CLAUSE_PUNCT_RE.match(part):
            tokens.append({"text": part, "units": 0.45, "isClausePunct": True, "isSpace": False, "start": start, "end": end})
        elif LATIN_NUM_RE.match(part):
            tokens.append({"text": part, "units": max(0.8, len(part) * 0.55), "isClausePunct": False, "isSpace": False, "start": start, "end": end})
        else:
            tokens.append({"text": part, "units": 1.0, "isClausePunct": False, "isSpace": False, "start": start, "end": end})
    return tokens


def split_sentences(text: str) -> List[str]:
    """Always start a new subtitle cue whenever a sentence ends (။ . ? ! or newline)."""
    normalized = text.replace("\r\n", "\n").strip()
    if not normalized:
        return []

    parts: List[str] = []
    for raw_line in re.split(r"\n+", normalized):
        clean_line = re.sub(r"\s+", " ", raw_line).strip()
        if not clean_line:
            continue
        current = ""
        i = 0
        n = len(clean_line)
        while i < n:
            ch = clean_line[i]
            current += ch
            if ch in ("။", ".", "!", "?"):
                if ch == "." and i > 0 and i + 1 < n and clean_line[i - 1].isdigit() and clean_line[i + 1].isdigit():
                    i += 1
                    continue
                while i + 1 < n and clean_line[i + 1] in ("။", "!", "?"):
                    i += 1
                    current += clean_line[i]
                while i + 1 < n and clean_line[i + 1] in CLOSING_QUOTES:
                    i += 1
                    current += clean_line[i]
                trimmed = current.strip()
                if trimmed:
                    parts.append(trimmed)
                current = ""
            i += 1
        leftover = current.strip()
        if leftover:
            parts.append(leftover)
    return parts


def _find_connector_starts(sentence: str, tokens: List[Dict[str, Any]]) -> set[int]:
    start_to_idx = {t["start"]: i for i, t in enumerate(tokens)}
    cuts: set[int] = set()
    for conn in BURMESE_BREAK_BEFORE:
        pos = 0
        while True:
            found = sentence.find(conn, pos)
            if found == -1:
                break
            if found > 0 and found in start_to_idx:
                cuts.add(start_to_idx[found])
            pos = found + len(conn)
    return cuts


def _preceding_word_info(tokens: List[Dict[str, Any]], cut_idx: int) -> tuple[str, bool]:
    """Return (clean_word_before_cut, started_with_opening_quote) to prevent orphaning possessives/quotes."""
    end = cut_idx - 1
    while end >= 0 and tokens[end]["isSpace"]:
        end -= 1
    if end < 0:
        return "", False
    start = end
    while start > 0 and not tokens[start - 1]["isSpace"] and not tokens[start - 1]["isClausePunct"]:
        start -= 1
    raw_word = "".join(t["text"] for t in tokens[start : end + 1])
    started_open_quote = bool(raw_word) and raw_word[0] in OPENING_QUOTES
    clean_word = raw_word.lstrip("".join(OPENING_QUOTES)).rstrip("".join(CLOSING_QUOTES))
    return clean_word, started_open_quote


def split_sentence_balanced(sentence: str, max_units: int) -> List[Dict[str, Any]]:
    """
    Strictly prefer space and clause punctuation (၊ / ,) breaks so multi-syllable words stay intact.
    Strongly prefers breaking BEFORE opening quotes and avoids breaking right AFTER Burmese
    possessives/modifiers (e.g., 'ငါ့ ပိုက်ဆံတွေ', 'ကိုယ့် ...', 'ဒီ ...').
    """
    trimmed = sentence.strip()
    if not trimmed:
        return []
    tokens = _tokenize(trimmed)
    total_units = sum(t["units"] for t in tokens)
    if total_units <= max_units * 1.15 or len(tokens) <= 2:
        return [{"text": trimmed, "units": max(1.0, total_units)}]

    connector_cuts = _find_connector_starts(trimmed, tokens)
    target_count = max(2, math.ceil(total_units / max_units))
    min_piece_units = max(2.5, min(4.5, max_units * 0.30))
    tier1_max = max(max_units * 1.45, max_units + 4.0)

    segments: List[Dict[str, Any]] = []
    start_idx = 0

    for seg in range(target_count - 1):
        if start_idx >= len(tokens):
            break
        remaining_segs = target_count - seg
        remaining_units = sum(t["units"] for t in tokens[start_idx:])
        if remaining_units <= max_units * 1.15:
            break
        goal = min(float(max_units), remaining_units / remaining_segs)

        best_t1_idx = -1
        best_t1_score = float("inf")
        best_t2_idx = -1
        best_t2_score = float("inf")
        best_t3_idx = -1
        best_t3_score = float("inf")

        acc = 0.0
        for i in range(start_idx, len(tokens) - 1):
            acc += tokens[i]["units"]
            if acc > tier1_max and best_t1_idx != -1:
                break

            rem_after = remaining_units - acc
            if acc < min_piece_units or rem_after < min_piece_units:
                continue

            cut_idx = i + 1
            if tokens[cut_idx]["text"] in CLOSING_QUOTES or tokens[cut_idx]["isClausePunct"]:
                continue
            if tokens[i]["text"] in OPENING_QUOTES:
                continue

            dist = abs(acc - goal)

            is_punct_break = tokens[i]["isClausePunct"]
            is_space_break = tokens[i]["isSpace"] or tokens[cut_idx]["isSpace"]
            if is_punct_break or is_space_break:
                if acc <= tier1_max:
                    next_non_space = cut_idx
                    while next_non_space < len(tokens) and tokens[next_non_space]["isSpace"]:
                        next_non_space += 1

                    bonus = 2.8 if is_punct_break else 0.0
                    if next_non_space in connector_cuts:
                        bonus += 2.0
                    # Prefer starting a new line right at an opening quote (e.g. အဲဒါကတော့ | "ငါ့ ပိုက်ဆံတွေ)
                    if next_non_space < len(tokens) and tokens[next_non_space]["text"] in OPENING_QUOTES:
                        bonus += 4.2

                    penalty = 0.0
                    prev_word, started_open_quote = _preceding_word_info(tokens, cut_idx)
                    if prev_word in BURMESE_NO_BREAK_AFTER:
                        penalty += 7.5
                    if started_open_quote:
                        penalty += 5.0

                    score = dist - bonus + penalty
                    if score < best_t1_score:
                        best_t1_score = score
                        best_t1_idx = cut_idx
                continue

            if acc <= max_units * 1.25 and cut_idx in connector_cuts:
                if dist < best_t2_score:
                    best_t2_score = dist
                    best_t2_idx = cut_idx
            elif acc <= max_units * 1.2:
                if dist < best_t3_score:
                    best_t3_score = dist
                    best_t3_idx = cut_idx

        best_idx = best_t1_idx if best_t1_idx != -1 else (best_t2_idx if best_t2_idx != -1 else best_t3_idx)
        if best_idx <= start_idx or best_idx >= len(tokens):
            break

        piece_tokens = tokens[start_idx:best_idx]
        piece_text = "".join(t["text"] for t in piece_tokens).strip()
        piece_units = sum(t["units"] for t in piece_tokens)
        if piece_text:
            segments.append({"text": piece_text, "units": max(1.0, piece_units)})

        start_idx = best_idx
        while start_idx < len(tokens) and tokens[start_idx]["isSpace"]:
            start_idx += 1

    if start_idx < len(tokens):
        tail_tokens = tokens[start_idx:]
        tail_text = "".join(t["text"] for t in tail_tokens).strip()
        tail_units = sum(t["units"] for t in tail_tokens)
        if tail_text:
            segments.append({"text": tail_text, "units": max(1.0, tail_units)})

    return segments if segments else [{"text": trimmed, "units": max(1.0, total_units)}]


def _format_srt_ts(total_ms: int) -> str:
    safe_ms = max(0, int(round(total_ms)))
    hours = safe_ms // 3_600_000
    minutes = (safe_ms % 3_600_000) // 60_000
    seconds = (safe_ms % 60_000) // 1_000
    millis = safe_ms % 1_000
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def _clean_subtitle_text(text: str, speaker_re: Optional[re.Pattern] = None, strip_lines: bool = False) -> str:
    raw = (text or "").replace("\r\n", "\n")
    lines_out: List[str] = []
    for line in raw.split("\n"):
        if speaker_re is not None:
            line = speaker_re.sub("", line, count=1)
        line = strip_inline_emotion_tags(line)
        line = re.sub(r"[ \t]+", " ", line).strip()
        line = re.sub(r"[ \t]+([၊။])", r"\1", line)
        if line or not strip_lines:
            lines_out.append(line)
    return "\n".join([ln for ln in lines_out if ln]) if strip_lines else " ".join([ln for ln in lines_out if ln]).strip()


def _align_chunks_to_original(
    chunks: List[Dict[str, Any]],
    original_script: str,
    speaker_names: List[str],
) -> List[str]:
    names = sorted({n.strip() for n in speaker_names if n and n.strip()}, key=len, reverse=True)
    speaker_re = (
        re.compile(r"^\s*(?:" + "|".join(re.escape(n) for n in names) + r")\s*[:：]\s*", re.IGNORECASE)
        if names
        else None
    )

    norm_chunks = [_clean_subtitle_text(str(ch.get("text") or ""), speaker_re=speaker_re, strip_lines=False) for ch in chunks]
    orig_clean = _clean_subtitle_text(original_script, speaker_re=speaker_re, strip_lines=True)
    if not orig_clean:
        return norm_chunks

    non_empty_indices = [i for i, txt in enumerate(norm_chunks) if txt]
    if not non_empty_indices:
        return norm_chunks

    parts: List[str] = []
    spans: List[Tuple[int, int]] = []
    cursor = 0
    for idx in non_empty_indices:
        txt = norm_chunks[idx]
        if parts:
            parts.append("\n")
            cursor += 1
        start_p = cursor
        parts.append(txt)
        cursor += len(txt)
        spans.append((start_p, cursor))
    norm_full = "".join(parts)

    sm = SequenceMatcher(None, norm_full, orig_clean, autojunk=False)
    if sm.ratio() < 0.25:
        return norm_chunks

    opcodes = sm.get_opcodes()
    mapped: List[str] = []
    prev_start = 0
    orig_len = len(orig_clean)

    for k in range(len(non_empty_indices) - 1):
        sep_idx = spans[k][1]
        orig_end = prev_start
        orig_next = prev_start
        for tag, i1, i2, j1, j2 in opcodes:
            if i1 <= sep_idx < i2:
                if tag == "equal":
                    orig_end = j1 + (sep_idx - i1)
                    orig_next = orig_end + 1
                elif tag == "delete":
                    orig_end = j1
                    orig_next = j1
                else:
                    frac = (sep_idx - i1) / float(max(1, i2 - i1))
                    target_j = j1 + frac * (j2 - j1)
                    ws_pos = [j for j in range(j1, j2) if orig_clean[j].isspace()]
                    if ws_pos:
                        best_ws = min(
                            ws_pos,
                            key=lambda j: (abs(j - target_j), 0 if orig_clean[j] == "\n" else 1),
                        )
                        orig_end = best_ws
                        orig_next = best_ws + 1
                    else:
                        edge = j1 if abs(j1 - target_j) <= abs(j2 - target_j) else j2
                        orig_end = edge
                        orig_next = edge
                break
        orig_end = max(prev_start, min(orig_len, orig_end))
        orig_next = max(orig_end, min(orig_len, orig_next))
        mapped.append(orig_clean[prev_start:orig_end].strip())
        prev_start = orig_next

    mapped.append(orig_clean[prev_start:orig_len].strip())

    result = list(norm_chunks)
    for pos, chunk_idx in enumerate(non_empty_indices):
        if mapped[pos]:
            result[chunk_idx] = mapped[pos]
    return result


def build_srt_from_manifest(
    manifest: Dict[str, Any],
    preset: str = "youtube",
    include_speaker: bool = False,
    speaker_filter: Optional[str] = None,
    original_script: Optional[str] = None,
) -> str:
    cfg = PRESET_CONFIG.get((preset or "youtube").lower(), PRESET_CONFIG["youtube"])
    max_units = cfg["maxUnits"]
    min_cue_ms = cfg["minCueMs"]

    filter_key = re.sub(r"\s+", " ", (speaker_filter or "").strip()).lower()
    blocks: List[str] = []
    chunks = manifest.get("chunks", []) or []

    display_texts: Optional[List[str]] = None
    if original_script and original_script.strip():
        spk_names: List[str] = []
        for sp in manifest.get("speakers") or []:
            if isinstance(sp, dict) and sp.get("name"):
                spk_names.append(str(sp["name"]))
        for ch in chunks:
            if ch.get("speakerName"):
                spk_names.append(str(ch["speakerName"]))
        display_texts = _align_chunks_to_original(chunks, original_script, spk_names)

    cursor_ms = 0
    cue_number = 1

    for idx, ch in enumerate(chunks):
        speed = float(ch.get("speed") or 1.0)
        if speed <= 0:
            speed = 1.0
        mastered_sec = ch.get("masteredSeconds")
        raw_sec = float(ch.get("seconds") or 0.0)
        duration_sec = float(mastered_sec) if (isinstance(mastered_sec, (int, float)) and mastered_sec > 0) else (raw_sec / speed)
        chunk_dur_ms = max(200, int(round(duration_sec * 1000.0)))

        m_start = ch.get("masteredStartMs")
        m_end = ch.get("masteredEndMs")
        if isinstance(m_start, (int, float)) and isinstance(m_end, (int, float)) and m_end > m_start:
            chunk_start_ms = max(0, int(round(m_start)))
            chunk_end_ms = max(chunk_start_ms + 150, int(round(m_end)))
            chunk_dur_ms = chunk_end_ms - chunk_start_ms
        else:
            chunk_start_ms = cursor_ms
            chunk_end_ms = chunk_start_ms + chunk_dur_ms

        spk_id = str(ch.get("speakerId") or "").strip().lower()
        spk_name = str(ch.get("speakerName") or "").strip()
        spk_name_key = re.sub(r"\s+", " ", spk_name).lower()
        matches_filter = (not filter_key) or (filter_key in (spk_id, spk_name_key))

        if matches_filter:
            chosen_text = display_texts[idx] if display_texts is not None else str(ch.get("text") or "")
            clean_text = strip_inline_emotion_tags(chosen_text).strip()
            clean_text = re.sub(r"[ \t]+([၊။])", r"\1", clean_text)
            sentences = split_sentences(clean_text)

            cues: List[Dict[str, Any]] = []
            for sentence in sentences:
                cues.extend(split_sentence_balanced(sentence, max_units))

            if cues:
                total_units = sum(c["units"] for c in cues) or float(len(cues))
                cue_cursor_ms = chunk_start_ms
                prefix = f"{spk_name}: " if (include_speaker and spk_name) else ""
                for c_idx, cue in enumerate(cues):
                    is_last_cue = c_idx == len(cues) - 1
                    if is_last_cue:
                        cue_end_ms = max(cue_cursor_ms + 120, chunk_end_ms)
                    else:
                        share_ms = max(min_cue_ms, int(round((cue["units"] / total_units) * chunk_dur_ms)))
                        remaining_cues = len(cues) - c_idx - 1
                        latest_end = max(cue_cursor_ms + 150, chunk_end_ms - remaining_cues * 150)
                        cue_end_ms = min(latest_end, cue_cursor_ms + share_ms)

                    blocks.append(
                        f"{cue_number}\n{_format_srt_ts(cue_cursor_ms)} --> {_format_srt_ts(cue_end_ms)}\n{prefix}{cue['text']}"
                    )
                    cue_number += 1
                    cue_cursor_ms = cue_end_ms

        is_last_chunk = idx == len(chunks) - 1
        if is_last_chunk:
            pause_ms = 0
        else:
            actual_pause = ch.get("actualPauseAfterMs")
            explicit_pause = ch.get("pauseAfterMs")
            if isinstance(actual_pause, (int, float)):
                pause_ms = int(round(actual_pause))
            elif isinstance(explicit_pause, (int, float)) and explicit_pause != 0:
                pause_ms = int(round(explicit_pause))
            else:
                pause_ms = get_punctuation_pause_ms(str(ch.get("text") or ""))

        cursor_ms = max(chunk_start_ms + 120, chunk_end_ms + pause_ms)

    return "\n\n".join(blocks) + ("\n" if blocks else "")
