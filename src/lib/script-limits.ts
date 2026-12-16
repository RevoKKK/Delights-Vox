export const MAX_SCRIPT_CHARACTERS = 50000;

function parsePositiveInt(raw: string | undefined, fallback: number, min: number): number {
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= min) {
    return Math.round(parsed);
  }
  return fallback;
}

// Two opposing failure modes (VoxCPM #302):
//   bigger chunks -> long single takes drift mid-take (conditioning goes self-referential);
//   smaller chunks -> more independent takes -> more segment-to-segment timbre variation.
// Burmese Unicode code units expand ~1.5x per spoken syllable, so 260 chars (~10-15s, 2-3 short
// sentences) is a clean soft target, while 430 chars acts as the hard ceiling so a single
// sentence is never split before `။` unless it is an unusually long run-on sentence.
// Tune in .env.local without rebuild: VOXCPM_CHUNK_CHARS and VOXCPM_SENTENCE_MAX_CHARS.
export const REMOTE_TTS_CHUNK_CHARACTERS = parsePositiveInt(process.env.VOXCPM_CHUNK_CHARS, 260, 100);

export const REMOTE_TTS_SENTENCE_MAX_CHARACTERS = Math.max(
  REMOTE_TTS_CHUNK_CHARACTERS,
  parsePositiveInt(
    process.env.VOXCPM_SENTENCE_MAX_CHARS,
    Math.round(REMOTE_TTS_CHUNK_CHARACTERS * 1.65),
    REMOTE_TTS_CHUNK_CHARACTERS
  )
);