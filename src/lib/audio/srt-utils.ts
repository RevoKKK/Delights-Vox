import { getPunctuationAwarePauseMilliseconds } from "./audio-utils";
import { stripInlineEmotionTags } from "../script/emotion-tags";
import type { JobChunkManifest } from "../storage/job-chunk-store";

export type SrtPreset = "youtube" | "tiktok";

interface SrtPresetConfig {
  maxUnits: number;
  minCueMs: number;
}

const PRESET_CONFIG: Record<SrtPreset, SrtPresetConfig> = {
  // 16:9 YouTube: comfortable 1-2 lines even with large mobile-readable font sizes
  youtube: { maxUnits: 26, minCueMs: 450 },
  // 9:16 TikTok / Shorts: punchy 1-2 lines inside vertical safe margins
  tiktok: { maxUnits: 12, minCueMs: 320 }
};

// Keeps Burmese orthographic syllables (kinzi, stacked subjoiners, medials, vowels, asat coda, tones)
// and Latin/numeric words completely intact so subtitles never break mid-syllable.
const TOKEN_REGEX =
  /(?:[\u1004\u101B]\u103A\u1039)?[\u1000-\u102A\u103F\u104E](?:\u1039[\u1000-\u1021])?[\u103B-\u103E]*[\u102B-\u1032\u1036-\u1038\u103A]*(?:[\u1000-\u1021]\u103A(?![\u1039\u102B-\u1032\u103B-\u103E])[\u1036-\u1038]*)?|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|\s+|./gu;

interface Token {
  text: string;
  units: number;
  isBreakAfter: boolean;
  isSpace: boolean;
}

function tokenizeText(text: string): Token[] {
  const raw = text.match(TOKEN_REGEX) ?? [];
  return raw.map((part) => {
    const isSpace = /^\s+$/.test(part);
    if (isSpace) {
      return { text: " ", units: 0.35, isBreakAfter: true, isSpace: true };
    }
    if (/^[၊,;:\-—–)]+$/.test(part)) {
      return { text: part, units: 0.45, isBreakAfter: true, isSpace: false };
    }
    if (/^[A-Za-z0-9]/.test(part)) {
      return { text: part, units: Math.max(0.8, part.length * 0.55), isBreakAfter: false, isSpace: false };
    }
    return { text: part, units: 1, isBreakAfter: false, isSpace: false };
  });
}

function splitSentences(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const parts: string[] = [];
  let current = "";
  const lines = normalized.split(/\n+/);

  for (const line of lines) {
    const cleanLine = line.replace(/\s+/g, " ").trim();
    if (!cleanLine) continue;

    for (let i = 0; i < cleanLine.length; i += 1) {
      const ch = cleanLine[i];
      current += ch;
      if (ch === "။" || ch === "." || ch === "!" || ch === "?") {
        // Keep closing quotes/brackets attached to the sentence
        while (i + 1 < cleanLine.length && /["”’)\]]/.test(cleanLine[i + 1])) {
          i += 1;
          current += cleanLine[i];
        }
        // Avoid splitting decimals like 1.5
        if (ch === "." && i > 0 && i + 1 < cleanLine.length && /\d/.test(cleanLine[i - 1]) && /\d/.test(cleanLine[i + 1])) {
          continue;
        }
        const trimmed = current.trim();
        if (trimmed) parts.push(trimmed);
        current = "";
      }
    }
    const leftover = current.trim();
    if (leftover) {
      parts.push(leftover);
      current = "";
    }
  }

  return parts;
}

function splitSentenceBalanced(sentence: string, maxUnits: number): Array<{ text: string; units: number }> {
  const tokens = tokenizeText(sentence);
  const totalUnits = tokens.reduce((sum, tok) => sum + tok.units, 0);
  if (totalUnits <= maxUnits || tokens.length <= 2) {
    return [{ text: sentence.trim(), units: Math.max(1, totalUnits) }];
  }

  const targetCount = Math.max(2, Math.ceil(totalUnits / maxUnits));

  const segments: Array<{ text: string; units: number }> = [];
  let startIdx = 0;

  for (let seg = 0; seg < targetCount - 1 && startIdx < tokens.length; seg += 1) {
    const remainingSegs = targetCount - seg;
    const remainingUnits = tokens.slice(startIdx).reduce((sum, t) => sum + t.units, 0);
    const goal = Math.min(maxUnits, remainingUnits / remainingSegs);

    let acc = 0;
    let bestIdx = -1;
    let bestScore = Infinity;

    for (let i = startIdx; i < tokens.length - 1; i += 1) {
      acc += tokens[i].units;
      if (acc > maxUnits * 1.08 && bestIdx !== -1) break;

      const dist = Math.abs(acc - goal);
      const isNaturalBreak = tokens[i].isBreakAfter || tokens[i + 1]?.isSpace;
      // Strongly prefer breaking at spaces or Myanmar clause punctuation (၊) near the balanced target
      const score = dist - (isNaturalBreak ? 2.4 : 0);

      if (acc >= Math.min(3, goal * 0.45) && score < bestScore) {
        bestScore = score;
        bestIdx = i + 1;
      }
    }

    if (bestIdx <= startIdx || bestIdx >= tokens.length) {
      break;
    }

    const slice = tokens.slice(startIdx, bestIdx);
    const text = slice.map((t) => t.text).join("").trim();
    const units = slice.reduce((sum, t) => sum + t.units, 0);
    if (text) {
      segments.push({ text, units: Math.max(1, units) });
    }
    startIdx = bestIdx;
    while (startIdx < tokens.length && tokens[startIdx].isSpace) {
      startIdx += 1;
    }
  }

  if (startIdx < tokens.length) {
    const tail = tokens.slice(startIdx);
    const text = tail.map((t) => t.text).join("").trim();
    const units = tail.reduce((sum, t) => sum + t.units, 0);
    if (text) {
      segments.push({ text, units: Math.max(1, units) });
    }
  }

  return segments.length > 0 ? segments : [{ text: sentence.trim(), units: Math.max(1, totalUnits) }];
}

function formatSrtTimestamp(totalMs: number): string {
  const safeMs = Math.max(0, Math.round(totalMs));
  const hours = Math.floor(safeMs / 3_600_000);
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000);
  const seconds = Math.floor((safeMs % 60_000) / 1_000);
  const millis = safeMs % 1_000;
  return (
    String(hours).padStart(2, "0") +
    ":" +
    String(minutes).padStart(2, "0") +
    ":" +
    String(seconds).padStart(2, "0") +
    "," +
    String(millis).padStart(3, "0")
  );
}

export function buildSrtFromManifest(manifest: JobChunkManifest, preset: SrtPreset = "youtube"): string {
  const config = PRESET_CONFIG[preset] ?? PRESET_CONFIG.youtube;
  const blocks: string[] = [];
  let cursorMs = 0;
  let cueNumber = 1;

  for (let index = 0; index < manifest.chunks.length; index += 1) {
    const chunk = manifest.chunks[index];
    const effectiveSpeed = typeof chunk.speed === "number" && chunk.speed > 0 ? chunk.speed : 1;
    const durationSeconds =
      typeof chunk.masteredSeconds === "number" && chunk.masteredSeconds > 0
        ? chunk.masteredSeconds
        : chunk.seconds / effectiveSpeed;
    const chunkDurationMs = Math.max(200, Math.round(durationSeconds * 1000));
    const chunkStartMs = cursorMs;
    const chunkEndMs = chunkStartMs + chunkDurationMs;

    const cleanText = stripInlineEmotionTags(chunk.text).trim();
    const sentences = splitSentences(cleanText);
    const cues: Array<{ text: string; units: number }> = [];

    for (const sentence of sentences) {
      cues.push(...splitSentenceBalanced(sentence, config.maxUnits));
    }

    if (cues.length > 0) {
      const totalUnits = cues.reduce((sum, c) => sum + c.units, 0) || cues.length;
      let cueCursorMs = chunkStartMs;

      for (let cIdx = 0; cIdx < cues.length; cIdx += 1) {
        const cue = cues[cIdx];
        const isLastCue = cIdx === cues.length - 1;
        const shareMs = isLastCue
          ? Math.max(config.minCueMs, chunkEndMs - cueCursorMs)
          : Math.max(config.minCueMs, Math.round((cue.units / totalUnits) * chunkDurationMs));
        const cueEndMs = isLastCue ? chunkEndMs : Math.min(chunkEndMs - 50, cueCursorMs + shareMs);

        blocks.push(
          `${cueNumber}\n${formatSrtTimestamp(cueCursorMs)} --> ${formatSrtTimestamp(Math.max(cueCursorMs + 120, cueEndMs))}\n${cue.text}`
        );
        cueNumber += 1;
        cueCursorMs = Math.max(cueCursorMs + 120, cueEndMs);
      }
    }

    const isLastChunk = index === manifest.chunks.length - 1;
    const pauseMs = isLastChunk
      ? 0
      : typeof chunk.actualPauseAfterMs === "number" && chunk.actualPauseAfterMs >= 0
        ? chunk.actualPauseAfterMs
        : typeof chunk.pauseAfterMs === "number" && chunk.pauseAfterMs > 0
          ? chunk.pauseAfterMs
          : getPunctuationAwarePauseMilliseconds(chunk.text);

    cursorMs = chunkEndMs + pauseMs;
  }

  return blocks.join("\n\n") + (blocks.length > 0 ? "\n" : "");
}
