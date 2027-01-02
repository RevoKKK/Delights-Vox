import { EMOTION_PRESETS, normalizeVoiceEmotion } from "@/lib/script/emotion-tags";
import type { VoiceEmotion, VoiceVocalization } from "@/lib/types";

export interface ChunkTakeItem {
  id: number;
  file: string;
  text: string;
  emotion: VoiceEmotion;
  speakerId?: string;
  speakerName?: string;
  vocalizations?: VoiceVocalization[];
  trailingVocalizations?: VoiceVocalization[];
  seed: number;
  seconds: number;
  charsPerSecond: number;
  medianF0Hz: number;
  activeRmsDbfs: number;
  clippedRatio?: number;
  qaWarning?: string;
  createdAt: string;
}

export interface ChunkItem {
  index: number;
  text: string;
  file: string;
  emotion?: VoiceEmotion;
  speakerId?: string;
  speakerName?: string;
  vocalizations?: VoiceVocalization[];
  trailingVocalizations?: VoiceVocalization[];
  pauseAfterMs?: number;
  speed?: number;
  seed: number;
  takes: number;
  activeTakeId?: number;
  takeHistory?: ChunkTakeItem[];
  seconds: number;
  charsPerSecond: number;
  medianF0Hz: number;
  activeRmsDbfs: number;
  clippedRatio?: number;
  qaWarning?: string;
}

export interface ChunkEditorModalProps {
  job: { id: string; title: string };
  onClose: () => void;
  onMasterAudioUpdated: (jobId: string, version: number) => void;
  onLexiconSaved?: () => void;
}

export type ChunkFilterMode = "all" | "flagged" | "edited" | "expressive";

export const emotionOptions = EMOTION_PRESETS.filter((item) => item.category === "emotion");
export const deliveryOptions = EMOTION_PRESETS.filter((item) => item.category === "delivery");
export const MAX_CUES_PER_CHUNK = 3;
export const MIN_CHUNK_SPEED = 0.8;
export const MAX_CHUNK_SPEED = 1.25;

export const INLINE_PAUSE_PRESETS = [
  { label: "+0.3s", tag: "[pause 0.3s]" },
  { label: "+0.5s", tag: "[pause 0.5s]" },
  { label: "+0.8s", tag: "[pause 0.8s]" },
  { label: "+1.2s", tag: "[pause 1.2s]" },
  { label: "+1.8s", tag: "[pause 1.8s]" }
];

export const INLINE_PAUSE_COUNT_REGEX = /\[pause(?:\s+\d+(?:\.\d+)?\s*(?:ms|s)?)?\]/gi;

export const CHUNK_PAUSE_OPTIONS = [
  { value: "", label: "Auto" },
  { value: "-250", label: "Overlap -0.25s" },
  { value: "-150", label: "Overlap -0.15s" },
  { value: "300", label: "0.3s" },
  { value: "500", label: "0.5s" },
  { value: "800", label: "0.8s" },
  { value: "1200", label: "1.2s" },
  { value: "1800", label: "1.8s" },
  { value: "2500", label: "2.5s" }
];

export function normalizeSpeedValue(speed: number | undefined) {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return 1;
  return Math.round(Math.min(MAX_CHUNK_SPEED, Math.max(MIN_CHUNK_SPEED, speed)) * 100) / 100;
}

export function medianValue(values: number[]) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function isExpressiveChunk(chunk: ChunkItem) {
  const emotion = normalizeVoiceEmotion(chunk.emotion);
  return (
    emotion !== "neutral" ||
    Boolean(chunk.vocalizations?.length) ||
    Boolean(chunk.trailingVocalizations?.length)
  );
}
