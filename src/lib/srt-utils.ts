import { getPunctuationAwarePauseMilliseconds } from "./audio-utils";
import { stripInlineEmotionTags } from "./emotion-tags";
import type { JobChunkManifest } from "./storage/job-chunk-store";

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

export function buildSrtFromManifest(manifest: JobChunkManifest): string {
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
    const durationMs = Math.max(150, Math.round(durationSeconds * 1000));

    const startMs = cursorMs;
    const endMs = startMs + durationMs;
    const cleanText = stripInlineEmotionTags(chunk.text).replace(/\s+/g, " ").trim();

    if (cleanText) {
      blocks.push(`${cueNumber}\n${formatSrtTimestamp(startMs)} --> ${formatSrtTimestamp(endMs)}\n${cleanText}`);
      cueNumber += 1;
    }

    const isLast = index === manifest.chunks.length - 1;
    const pauseMs = isLast
      ? 0
      : typeof chunk.actualPauseAfterMs === "number" && chunk.actualPauseAfterMs >= 0
        ? chunk.actualPauseAfterMs
        : typeof chunk.pauseAfterMs === "number" && chunk.pauseAfterMs > 0
          ? chunk.pauseAfterMs
          : getPunctuationAwarePauseMilliseconds(chunk.text);

    cursorMs = endMs + pauseMs;
  }

  return blocks.join("\n\n") + (blocks.length > 0 ? "\n" : "");
}
