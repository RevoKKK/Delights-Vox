const CLOSING_PUNCTUATION = new Set(['"', "'", "”", "’", ")", "]", "»", "』", "」"]);
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "fig", "no"]);
const CLAUSE_PUNCTUATION = /[၊,;:—–]/;
const COMBINING_MARK_OR_VIRAMA = /[\p{M}\u1039]/u;

const BURMESE_CLAUSE_CONNECTORS = [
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
  "ဆိုရင်"
];

interface SegmenterInstance {
  segment: (input: string) => Iterable<{ segment: string; index: number }>;
}

type SegmenterConstructor = new (
  locales?: string,
  options?: { granularity: "grapheme" | "word" | "sentence" }
) => SegmenterInstance;

function getSegmenter(granularity: "grapheme" | "word"): SegmenterInstance | null {
  const SegmenterCtor = (Intl as unknown as { Segmenter?: SegmenterConstructor }).Segmenter;
  if (typeof SegmenterCtor !== "function") return null;
  return new SegmenterCtor("my", { granularity });
}

function splitGraphemes(text: string): string[] {
  const segmenter = getSegmenter("grapheme");
  if (segmenter) {
    return Array.from(segmenter.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

function getSegmentBoundaries(text: string, granularity: "grapheme" | "word"): number[] {
  const segmenter = getSegmenter(granularity);
  if (!segmenter) {
    const indices: number[] = [];
    let offset = 0;
    for (const ch of Array.from(text)) {
      offset += ch.length;
      indices.push(offset);
    }
    return indices;
  }

  const indices: number[] = [];
  for (const part of segmenter.segment(text)) {
    const end = part.index + part.segment.length;
    if (end > 0 && end < text.length) {
      indices.push(end);
    }
  }
  return indices;
}

function isSentenceEndingPeriod(text: string, index: number): boolean {
  const prev = index > 0 ? text[index - 1] : "";
  const next = text[index + 1] ?? "";

  // Skip ellipsis ("...") and decimals ("1.5")
  if (prev === "." || next === ".") return false;
  if (/\d/.test(prev) && /\d/.test(next)) return false;

  // Skip single-letter initialisms like "U.S." or "a.m."
  const prev2 = index > 1 ? text[index - 2] : "";
  if (/[A-Za-z]/.test(prev) && !/[A-Za-z]/.test(prev2) && /[A-Za-z]/.test(next)) {
    return false;
  }

  // Skip common English abbreviations (Mr., Dr., etc.)
  const wordMatch = text.slice(Math.max(0, index - 8), index).match(/([A-Za-z]+)$/);
  if (wordMatch && ABBREVIATIONS.has(wordMatch[1].toLowerCase())) {
    return false;
  }

  // Require end-of-text, whitespace, closing punctuation, or Burmese character after period
  let probe = index + 1;
  while (probe < text.length && CLOSING_PUNCTUATION.has(text[probe])) {
    probe += 1;
  }
  const afterClosing = text[probe] ?? "";
  return afterClosing === "" || /\s/.test(afterClosing) || /[\u1000-\u109F]/.test(afterClosing);
}

/**
 * Splits a single paragraph into complete sentences without breaking decimals,
 * abbreviations, or detaching closing quotes from `။` / `.` / `?` / `!`.
 */
function splitParagraphIntoSentences(paragraph: string): string[] {
  const text = paragraph.trim();
  if (!text) return [];

  const sentences: string[] = [];
  let start = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    const isHardEnd = ch === "။" || ch === "?" || ch === "!";
    const isPeriodEnd = ch === "." && isSentenceEndingPeriod(text, i);

    if (isHardEnd || isPeriodEnd) {
      let end = i + 1;
      while (end < text.length && (text[end] === "။" || text[end] === "?" || text[end] === "!")) {
        end += 1;
      }
      while (end < text.length && CLOSING_PUNCTUATION.has(text[end])) {
        end += 1;
      }

      const sentence = text.slice(start, end).trim();
      if (sentence) sentences.push(sentence);

      start = end;
      while (start < text.length && /\s/.test(text[start])) {
        start += 1;
      }
      i = start;
      continue;
    }

    i += 1;
  }

  if (start < text.length) {
    const tail = text.slice(start).trim();
    if (tail) sentences.push(tail);
  }

  return sentences;
}

function splitByGraphemeLimit(text: string, maxCharacters: number): string[] {
  const graphemes = splitGraphemes(text.trim());
  const chunks: string[] = [];
  let start = 0;

  while (start < graphemes.length) {
    let end = start;
    let charLen = 0;
    let lastSpaceEnd = -1;

    while (end < graphemes.length) {
      const nextLen = charLen + graphemes[end].length;
      if (nextLen > maxCharacters && end > start) break;
      charLen = nextLen;
      if (/^\s+$/.test(graphemes[end]) && charLen >= maxCharacters * 0.45) {
        lastSpaceEnd = end;
      }
      end += 1;
    }

    const cut = end < graphemes.length && lastSpaceEnd > start ? lastSpaceEnd : end;
    const piece = graphemes.slice(start, cut).join("").trim();
    if (piece) chunks.push(piece);
    start = cut;
    while (start < graphemes.length && /^\s+$/.test(graphemes[start])) {
      start += 1;
    }
  }

  return chunks;
}

function pickClosestCandidate(candidates: number[], idealCut: number, minCut: number, maxCut: number): number | null {
  let best: number | null = null;
  let bestDist = Infinity;

  for (const idx of candidates) {
    if (idx < minCut || idx > maxCut) continue;
    const dist = Math.abs(idx - idealCut);
    if (dist < bestDist) {
      bestDist = dist;
      best = idx;
    }
  }

  return best;
}

function findBalancedSplitPoint(text: string, idealCut: number, minCut: number, maxCut: number): number | null {
  // Tier 1: Clause punctuation (၊ , ; : — –), keeping punctuation & closing quote on the left.
  const clauseCandidates: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (CLAUSE_PUNCTUATION.test(text[i])) {
      let end = i + 1;
      while (end < text.length && CLOSING_PUNCTUATION.has(text[end])) {
        end += 1;
      }
      clauseCandidates.push(end);
    }
  }
  const clauseCut = pickClosestCandidate(clauseCandidates, idealCut, minCut, maxCut);
  if (clauseCut !== null) return clauseCut;

  // Tier 2: Common Burmese clause connectors (split cleanly BEFORE the connector).
  const connectorCandidates: number[] = [];
  for (const connector of BURMESE_CLAUSE_CONNECTORS) {
    let from = minCut;
    while (from <= maxCut) {
      const found = text.indexOf(connector, from);
      if (found === -1 || found > maxCut) break;
      const before = found > 0 ? text[found - 1] : "";
      if (!COMBINING_MARK_OR_VIRAMA.test(text[found]) && before !== "\u1039") {
        connectorCandidates.push(found);
      }
      from = found + connector.length;
    }
  }
  const connectorCut = pickClosestCandidate(connectorCandidates, idealCut, minCut, maxCut);
  if (connectorCut !== null) return connectorCut;

  // Tier 3: Whitespace boundary.
  const spaceCandidates: number[] = [];
  for (let i = minCut; i <= maxCut && i < text.length; i += 1) {
    if (/\s/.test(text[i])) {
      spaceCandidates.push(i);
    }
  }
  const spaceCut = pickClosestCandidate(spaceCandidates, idealCut, minCut, maxCut);
  if (spaceCut !== null) return spaceCut;

  // Tier 4: Burmese word boundary (Intl.Segmenter).
  const wordCut = pickClosestCandidate(getSegmentBoundaries(text, "word"), idealCut, minCut, maxCut);
  if (wordCut !== null) return wordCut;

  // Tier 5: Grapheme cluster boundary (never cuts combining marks or asat).
  return pickClosestCandidate(getSegmentBoundaries(text, "grapheme"), idealCut, minCut, maxCut);
}

/**
 * Only called when a SINGLE sentence exceeds `hardMaxCharacters` (run-on sentence).
 * Splits near the balanced midpoint instead of greedy left-packing so neither side becomes tiny.
 */
function splitOversizedSentenceBalanced(
  sentence: string,
  softMaxCharacters: number,
  hardMaxCharacters: number
): string[] {
  const trimmed = sentence.trim();
  if (!trimmed) return [];
  if (trimmed.length <= hardMaxCharacters) return [trimmed];

  const targetLen = Math.max(softMaxCharacters, Math.round(hardMaxCharacters * 0.72));
  const desiredParts = Math.max(2, Math.ceil(trimmed.length / targetLen));
  const idealCut = Math.round(trimmed.length / desiredParts);
  const minCut = Math.max(45, Math.floor(idealCut * 0.55));
  const maxCut = Math.min(hardMaxCharacters, Math.max(minCut, Math.min(trimmed.length - 45, Math.ceil(idealCut * 1.45))));

  const cut = findBalancedSplitPoint(trimmed, idealCut, minCut, maxCut);
  if (cut === null || cut <= 0 || cut >= trimmed.length) {
    return splitByGraphemeLimit(trimmed, hardMaxCharacters);
  }

  const left = trimmed.slice(0, cut).trim();
  const right = trimmed.slice(cut).trim();
  if (!left || !right) {
    return splitByGraphemeLimit(trimmed, hardMaxCharacters);
  }

  return [
    ...splitOversizedSentenceBalanced(left, softMaxCharacters, hardMaxCharacters),
    ...splitOversizedSentenceBalanced(right, softMaxCharacters, hardMaxCharacters)
  ];
}

function mergeTinyChunks(chunks: string[], softMaxCharacters: number, hardMaxCharacters: number): string[] {
  if (chunks.length <= 1) return chunks;

  const minCharacters = Math.min(75, Math.max(35, Math.floor(softMaxCharacters * 0.28)));
  const merged: string[] = [];

  for (const chunk of chunks) {
    const prev = merged[merged.length - 1];
    if (prev && chunk.length < minCharacters && prev.length + 1 + chunk.length <= hardMaxCharacters) {
      merged[merged.length - 1] = `${prev} ${chunk}`;
      continue;
    }
    merged.push(chunk);
  }

  // If the first chunk is tiny and fits within the hard ceiling, merge it forward.
  if (
    merged.length >= 2 &&
    merged[0].length < minCharacters &&
    merged[0].length + 1 + merged[1].length <= hardMaxCharacters
  ) {
    merged[1] = `${merged[0]} ${merged[1]}`;
    merged.shift();
  }

  return merged;
}

/**
 * Sentence-first two-tier script chunker:
 * - Packs 2-3 short/medium sentences up to `maxCharacters` (soft target).
 * - Never splits a single sentence before `။` / `.` / `?` / `!` while <= `hardMaxCharacters`.
 * - Balances splits at clause boundaries only for unusually long run-on sentences (> hardMaxCharacters).
 */
export function splitScriptIntoChunks(
  script: string,
  maxCharacters: number,
  hardMaxCharacters?: number
): string[] {
  const normalized = script.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const softMax = Math.max(80, Math.round(maxCharacters));
  const hardMax = Math.max(softMax, Math.round(hardMaxCharacters ?? softMax * 1.65));
  const minCharacters = Math.min(75, Math.max(35, Math.floor(softMax * 0.28)));

  // Respect explicit blank-line paragraph breaks (\n\n) so paragraphs keep natural narrative pacing.
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((block) => block.replace(/\n+/g, " ").replace(/[ \t]{2,}/g, " ").trim())
    .filter(Boolean);

  const chunks: string[] = [];

  for (const paragraph of paragraphs) {
    const sentences = splitParagraphIntoSentences(paragraph).flatMap((sentence) =>
      splitOversizedSentenceBalanced(sentence, softMax, hardMax)
    );

    let current = "";
    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i];
      if (!current) {
        current = sentence;
        continue;
      }

      const candidate = `${current} ${sentence}`;
      const isShortTrailingSentence = i === sentences.length - 1 && sentence.length < minCharacters;

      if (candidate.length <= softMax || (isShortTrailingSentence && candidate.length <= hardMax)) {
        current = candidate;
        continue;
      }

      chunks.push(current);
      current = sentence;
    }

    if (current) {
      chunks.push(current);
    }
  }

  return mergeTinyChunks(chunks, softMax, hardMax);
}