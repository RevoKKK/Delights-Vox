import { INLINE_TAG_REGEX } from "./emotion-tags";
import { convertSpokenNumbers } from "./spoken-numbers";
import type { BurmeseLexiconEntry, BurmeseNormalizationChange, BurmeseNormalizationResult } from "../types";

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Any Unicode combining mark (Mn/Mc/Me) — Burmese medials, vowel signs, tone marks, asat.
const COMBINING_MARK = /\p{M}/u;
// MYANMAR SIGN VIRAMA: invisibly subjoins the FOLLOWING consonant into the current cluster.
const VIRAMA = "္";
const ASCII_LETTER = /[A-Za-z]/;
const ASCII_ALNUM = /[A-Za-z0-9]/;

// Private-Use Area sentinels for inline tag placeholders (contains zero digits, Latin, or Burmese chars).
const TAG_START = "\uE000";
const TAG_END = "\uE001";
const TAG_DIGIT_BASE = 0xe010;
const MASKED_TAG_REGEX = /\uE000([\uE010-\uE01F]+)\uE001/g;

function encodeTagIndex(index: number): string {
  const hex = index.toString(16);
  let encoded = "";
  for (const ch of hex) {
    encoded += String.fromCharCode(TAG_DIGIT_BASE + parseInt(ch, 16));
  }
  return `${TAG_START}${encoded}${TAG_END}`;
}

function decodeTagIndex(encoded: string): number {
  let hex = "";
  for (const ch of encoded) {
    hex += (ch.charCodeAt(0) - TAG_DIGIT_BASE).toString(16);
  }
  return parseInt(hex, 16);
}

function maskInlineTags(text: string): { masked: string; tags: string[] } {
  const tags: string[] = [];
  INLINE_TAG_REGEX.lastIndex = 0;
  const masked = text.replace(INLINE_TAG_REGEX, (match) => {
    const token = encodeTagIndex(tags.length);
    tags.push(match);
    return token;
  });
  return { masked, tags };
}

function restoreInlineTags(text: string, tags: string[]): string {
  if (tags.length === 0) return text;
  return text.replace(MASKED_TAG_REGEX, (_match, encoded: string) => {
    const idx = decodeTagIndex(encoded);
    return tags[idx] ?? "";
  });
}

export function normalizeBurmeseScript(
  script: string,
  entries: BurmeseLexiconEntry[],
  lexiconRevision: string
): BurmeseNormalizationResult {
  const originalScript = script;
  const changes: BurmeseNormalizationChange[] = [];

  const canonicalDigits = script.replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10));
  if (canonicalDigits !== script) {
    changes.push({ source: "Full-width digits", spoken: "ASCII digits", reason: "Safe numeric canonicalization" });
  }

  const baseText = canonicalDigits
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *([၊။]) *(?![”"'’)\]}»』」])/g, "$1 ")
    .replace(/ *([၊။]) +([”"'’)\]}»』」])/g, "$1$2 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // 1. Protect inline [emotion], [vocalization], and [pause Xs] tags before lexicon & number conversion.
  const { masked, tags } = maskInlineTags(baseText);
  let normalizedScript = masked;

  // 2. Apply local pronunciation lexicon first so custom entries (e.g. 5G, MP3, AI) take priority.
  const orderedEntries = [...entries].sort((a, b) => b.source.trim().length - a.source.trim().length);
  for (const entry of orderedEntries) {
    const source = entry.source.trim().normalize("NFC");
    const spoken = entry.spoken.trim();
    if (!source || !spoken) continue;

    const startsWithAlnum = ASCII_ALNUM.test(source[0]);
    const endsWithAlnum = ASCII_ALNUM.test(source[source.length - 1]);
    const hasAsciiLetter = ASCII_LETTER.test(source);
    const matcher = new RegExp(escapeRegExp(source), hasAsciiLetter ? "giu" : "gu");
    let applied = false;

    const updated = normalizedScript.replace(matcher, (match: string, offset: number, full: string) => {
      const before = offset > 0 ? full[offset - 1] : "";
      const after = full[offset + match.length] ?? "";

      // Never cut a Burmese grapheme cluster.
      const startsMidCluster = COMBINING_MARK.test(match[0]) || before === VIRAMA;
      const endsMidCluster = COMBINING_MARK.test(after);
      if (startsMidCluster || endsMidCluster) return match;

      // Never replace an ASCII/numeric term inside another Latin/numeric token (e.g. "AI" in "MAIN", "5G" in "15G").
      if (startsWithAlnum && ASCII_ALNUM.test(before)) return match;
      if (endsWithAlnum && ASCII_ALNUM.test(after)) return match;

      applied = true;
      return spoken;
    });

    if (!applied) continue;
    normalizedScript = updated;
    changes.push({
      source: entry.source.trim(),
      spoken,
      reason: entry.note?.trim() || "Local pronunciation lexicon"
    });
  }

  // 3. Script-aware spoken numbers (0-9 -> English words, ၀-၉ -> Burmese words).
  const numberResult = convertSpokenNumbers(normalizedScript);
  normalizedScript = numberResult.text;
  changes.push(...numberResult.changes);

  // 4. Restore protected inline tags and tidy spacing without collapsing newlines.
  normalizedScript = restoreInlineTags(normalizedScript, tags)
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    originalScript,
    normalizedScript,
    changes,
    lexiconRevision
  };
}
