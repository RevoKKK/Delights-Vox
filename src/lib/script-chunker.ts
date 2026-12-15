const primaryBoundary = /([^။.!?\n]+[။.!?]?|\n+)/g;
const secondaryBoundary = /([^၊,;:]+[၊,;:]?)/g;

function splitGraphemes(text: string): string[] {
  const SegmenterCtor = (
    Intl as unknown as {
      Segmenter?: new (
        locales?: string,
        options?: { granularity: "grapheme" | "word" | "sentence" }
      ) => { segment: (input: string) => Iterable<{ segment: string }> };
    }
  ).Segmenter;

  if (typeof SegmenterCtor === "function") {
    const segmenter = new SegmenterCtor("my", { granularity: "grapheme" });
    return Array.from(segmenter.segment(text), (part) => part.segment);
  }

  return Array.from(text);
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

function splitOversizedSegment(segment: string, maxCharacters: number): string[] {
  const trimmed = segment.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxCharacters) return [trimmed];

  // Try splitting on Burmese/English mid-sentence pauses (၊ , ; :) first before hard-splitting.
  const clauses = Array.from(trimmed.matchAll(secondaryBoundary))
    .map((match) => match[0].trim())
    .filter(Boolean);

  if (clauses.length > 1) {
    const grouped: string[] = [];
    let current = "";

    for (const clause of clauses) {
      if (clause.length > maxCharacters) {
        if (current) {
          grouped.push(current);
          current = "";
        }
        grouped.push(...splitByGraphemeLimit(clause, maxCharacters));
        continue;
      }

      const candidate = current ? `${current} ${clause}` : clause;
      if (candidate.length <= maxCharacters) {
        current = candidate;
      } else {
        if (current) grouped.push(current);
        current = clause;
      }
    }

    if (current) grouped.push(current);
    return grouped;
  }

  return splitByGraphemeLimit(trimmed, maxCharacters);
}

function mergeTinyChunks(chunks: string[], maxCharacters: number): string[] {
  if (chunks.length <= 1) return chunks;

  const minCharacters = Math.min(55, Math.max(25, Math.floor(maxCharacters * 0.32)));
  const softMaxCharacters = Math.round(maxCharacters * 1.25);
  const merged: string[] = [];

  for (const chunk of chunks) {
    const prev = merged[merged.length - 1];
    if (prev && chunk.length < minCharacters && prev.length + 1 + chunk.length <= softMaxCharacters) {
      merged[merged.length - 1] = `${prev} ${chunk}`;
      continue;
    }
    merged.push(chunk);
  }

  // Also check if the very first chunk ended up tiny and can safely merge into chunk #2.
  if (
    merged.length >= 2 &&
    merged[0].length < minCharacters &&
    merged[0].length + 1 + merged[1].length <= softMaxCharacters
  ) {
    merged[1] = `${merged[0]} ${merged[1]}`;
    merged.shift();
  }

  return merged;
}

export function splitScriptIntoChunks(script: string, maxCharacters: number) {
  const normalized = script.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const segments = Array.from(normalized.matchAll(primaryBoundary))
    .map((match) => match[0].trim())
    .filter(Boolean)
    .flatMap((segment) => splitOversizedSegment(segment, maxCharacters));

  const chunks: string[] = [];
  let current = "";

  for (const segment of segments) {
    const candidate = current ? `${current} ${segment}` : segment;
    if (candidate.length <= maxCharacters) {
      current = candidate;
      continue;
    }

    if (current) chunks.push(current);
    current = segment;
  }

  if (current) chunks.push(current);
  return mergeTinyChunks(chunks, maxCharacters);
}