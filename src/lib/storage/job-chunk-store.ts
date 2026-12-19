import fs from "node:fs/promises";
import path from "node:path";
import { clampChunkSpeed } from "../audio/audio-utils";
import { normalizeStyleIntensity, normalizeVoiceEmotion } from "../script/emotion-tags";
import { sanitizeFilename } from "../file-utils";
import { findProjectDirSync, getProjectChunksDirPath, JOB_ID_REGEX } from "./project-store";
import type { CloneMode, LoudnessTarget, StyleIntensity, VoiceEmotion, VoiceVocalization } from "../types";

export const MAX_TAKES_PER_CHUNK = 5;

export interface ChunkTakeEntry {
  id: number;
  file: string;
  text: string;
  emotion: VoiceEmotion;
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

export interface SavedChunkEntry {
  index: number;
  text: string;
  file: string;
  emotion: VoiceEmotion;
  vocalizations?: VoiceVocalization[];
  trailingVocalizations?: VoiceVocalization[];
  pauseAfterMs?: number;
  speed?: number;
  seed: number;
  takes: number;
  activeTakeId: number;
  takeHistory: ChunkTakeEntry[];
  seconds: number;
  charsPerSecond: number;
  medianF0Hz: number;
  activeRmsDbfs: number;
  clippedRatio?: number;
  qaWarning?: string;
  masteredSeconds?: number;
  actualPauseAfterMs?: number;
}

export interface JobChunkManifest {
  jobId: string;
  audioFile: string;
  consistencySeed: number;
  cloneMode: CloneMode;
  cloneStrength: number;
  inferenceTimesteps: number;
  emotion: VoiceEmotion;
  styleIntensity: StyleIntensity;
  speed: number;
  denoiseReference: boolean;
  normalizeText: boolean;
  loudnessTarget?: LoudnessTarget;
  voiceDescription?: string;
  referenceFile?: string;
  referenceFilename?: string;
  referenceMimeType?: string;
  chunks: SavedChunkEntry[];
  updatedAt: string;
}

const SAFE_CHUNK_WAV_REGEX = /^chunk-\d{4}(?:-take-\d+)?\.wav$/;

export function validateJobId(jobId: string) {
  return JOB_ID_REGEX.test(jobId);
}

export function getJobChunksDir(jobId: string) {
  if (!validateJobId(jobId)) {
    throw new Error("Invalid job id.");
  }
  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) {
    throw new Error("Project folder not found for job.");
  }
  return getProjectChunksDirPath(projectDir);
}

export function buildChunkTakeFilename(chunkIndex: number, takeId: number) {
  return `chunk-${String(chunkIndex).padStart(4, "0")}-take-${takeId}.wav`;
}

function normalizeChunkEntry(
  raw: Partial<SavedChunkEntry>,
  fallbackIndex: number,
  fallbackEmotion: VoiceEmotion,
  fallbackTimestamp: string
): SavedChunkEntry {
  const index = typeof raw.index === "number" ? raw.index : fallbackIndex;
  const emotion = normalizeVoiceEmotion(raw.emotion || fallbackEmotion);
  const file = raw.file || `chunk-${String(index).padStart(4, "0")}.wav`;
  const takes = Math.max(1, typeof raw.takes === "number" ? raw.takes : 1);

  const normalizedHistory: ChunkTakeEntry[] =
    Array.isArray(raw.takeHistory) && raw.takeHistory.length > 0
      ? raw.takeHistory.map((item, idx) => ({
          id: typeof item.id === "number" && item.id > 0 ? item.id : idx + 1,
          file: item.file || file,
          text: item.text ?? raw.text ?? "",
          emotion: normalizeVoiceEmotion(item.emotion || emotion),
          vocalizations: item.vocalizations,
          trailingVocalizations: item.trailingVocalizations,
          seed: typeof item.seed === "number" ? item.seed : raw.seed ?? 0,
          seconds: typeof item.seconds === "number" ? item.seconds : raw.seconds ?? 0,
          charsPerSecond: typeof item.charsPerSecond === "number" ? item.charsPerSecond : raw.charsPerSecond ?? 0,
          medianF0Hz: typeof item.medianF0Hz === "number" ? item.medianF0Hz : raw.medianF0Hz ?? 0,
          activeRmsDbfs: typeof item.activeRmsDbfs === "number" ? item.activeRmsDbfs : raw.activeRmsDbfs ?? 0,
          createdAt: item.createdAt || fallbackTimestamp
        }))
      : [
          {
            id: 1,
            file,
            text: raw.text ?? "",
            emotion,
            vocalizations: raw.vocalizations,
            trailingVocalizations: raw.trailingVocalizations,
            seed: raw.seed ?? 0,
            seconds: raw.seconds ?? 0,
            charsPerSecond: raw.charsPerSecond ?? 0,
            medianF0Hz: raw.medianF0Hz ?? 0,
            activeRmsDbfs: raw.activeRmsDbfs ?? 0,
            createdAt: fallbackTimestamp
          }
        ];

  const requestedActive = typeof raw.activeTakeId === "number" ? raw.activeTakeId : normalizedHistory[normalizedHistory.length - 1].id;
  const activeTake =
    normalizedHistory.find((item) => item.id === requestedActive) ??
    normalizedHistory[normalizedHistory.length - 1];
  const speed = clampChunkSpeed(raw.speed);
  const effectiveSeconds = speed === 1 ? activeTake.seconds : Number((activeTake.seconds / speed).toFixed(3));
  const effectiveCps = speed === 1 ? activeTake.charsPerSecond : Number((activeTake.charsPerSecond * speed).toFixed(2));

  return {
    index,
    text: activeTake.text,
    file: activeTake.file,
    emotion: activeTake.emotion,
    vocalizations: activeTake.vocalizations,
    trailingVocalizations: activeTake.trailingVocalizations,
    pauseAfterMs: typeof raw.pauseAfterMs === "number" ? raw.pauseAfterMs : undefined,
    speed,
    seed: activeTake.seed,
    takes: Math.max(takes, ...normalizedHistory.map((item) => item.id)),
    activeTakeId: activeTake.id,
    takeHistory: normalizedHistory,
    seconds: effectiveSeconds,
    charsPerSecond: effectiveCps,
    medianF0Hz: activeTake.medianF0Hz,
    activeRmsDbfs: activeTake.activeRmsDbfs
  };
}

function normalizeManifest(raw: Partial<JobChunkManifest>, jobId: string): JobChunkManifest | null {
  if (!raw || !raw.audioFile || !Array.isArray(raw.chunks)) return null;
  const updatedAt = raw.updatedAt || new Date().toISOString();
  const baseEmotion = normalizeVoiceEmotion(raw.emotion);
  return {
    jobId: raw.jobId || jobId,
    audioFile: raw.audioFile,
    consistencySeed: typeof raw.consistencySeed === "number" ? raw.consistencySeed : 0,
    cloneMode: raw.cloneMode === "balanced" ? "balanced" : "high_fidelity",
    cloneStrength: typeof raw.cloneStrength === "number" ? raw.cloneStrength : 2.0,
    inferenceTimesteps: typeof raw.inferenceTimesteps === "number" ? raw.inferenceTimesteps : 20,
    emotion: baseEmotion,
    styleIntensity: normalizeStyleIntensity(raw.styleIntensity),
    speed: typeof raw.speed === "number" ? raw.speed : 1,
    denoiseReference: Boolean(raw.denoiseReference),
    normalizeText: raw.normalizeText ?? true,
    voiceDescription: raw.voiceDescription,
    referenceFile: raw.referenceFile,
    referenceFilename: raw.referenceFilename,
    referenceMimeType: raw.referenceMimeType,
    chunks: raw.chunks.map((chunk, idx) => normalizeChunkEntry(chunk, idx, baseEmotion, updatedAt)),
    updatedAt
  };
}

export async function readJobChunkManifest(jobId: string): Promise<JobChunkManifest | null> {
  if (!validateJobId(jobId)) return null;
  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) return null;
  const manifestPath = path.join(getProjectChunksDirPath(projectDir), "manifest.json");
  try {
    const raw = await fs.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<JobChunkManifest>;
    return normalizeManifest(parsed, jobId);
  } catch {
    return null;
  }
}

export async function writeJobChunkManifest(manifest: JobChunkManifest) {
  const dir = getJobChunksDir(manifest.jobId);
  await fs.mkdir(dir, { recursive: true });
  manifest.updatedAt = new Date().toISOString();
  const manifestPath = path.join(dir, "manifest.json");
  const tmpPath = `${manifestPath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(manifest, null, 2), "utf8");
  await fs.rename(tmpPath, manifestPath);
}

export async function saveJobReferenceCopy(
  jobId: string,
  bytes: Buffer,
  filename: string
): Promise<string> {
  const dir = getJobChunksDir(jobId);
  await fs.mkdir(dir, { recursive: true });
  const ext = path.extname(sanitizeFilename(filename || "reference.wav")).toLowerCase() || ".wav";
  const refFile = `reference${ext}`;
  await fs.writeFile(path.join(dir, refFile), bytes);
  return refFile;
}

export async function readJobReferenceDataUrl(manifest: JobChunkManifest): Promise<string | undefined> {
  if (!manifest.referenceFile) return undefined;
  const refPath = path.join(getJobChunksDir(manifest.jobId), path.basename(manifest.referenceFile));
  try {
    const bytes = await fs.readFile(refPath);
    const mime = manifest.referenceMimeType || "audio/wav";
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch {
    return undefined;
  }
}

export function resolveJobChunkWavPath(jobId: string, chunkFile: string) {
  const dir = getJobChunksDir(jobId);
  const safeName = path.basename(chunkFile);
  if (!SAFE_CHUNK_WAV_REGEX.test(safeName)) {
    throw new Error("Invalid chunk filename.");
  }
  return path.join(dir, safeName);
}

export function applyActiveTakeToChunk(entry: SavedChunkEntry, takeId: number): SavedChunkEntry | null {
  const selected = entry.takeHistory.find((item) => item.id === takeId);
  if (!selected) return null;
  return {
    ...entry,
    activeTakeId: selected.id,
    file: selected.file,
    text: selected.text,
    emotion: selected.emotion,
    vocalizations: selected.vocalizations,
    trailingVocalizations: selected.trailingVocalizations,
    speed: 1,
    seed: selected.seed,
    seconds: selected.seconds,
    charsPerSecond: selected.charsPerSecond,
    medianF0Hz: selected.medianF0Hz,
    activeRmsDbfs: selected.activeRmsDbfs
  };
}

export function applySpeedToChunk(entry: SavedChunkEntry, speed: number): SavedChunkEntry {
  const nextSpeed = clampChunkSpeed(speed);
  const activeTake = entry.takeHistory.find((item) => item.id === entry.activeTakeId);
  const baseSeconds = activeTake ? activeTake.seconds : entry.seconds * clampChunkSpeed(entry.speed);
  const baseCps = activeTake ? activeTake.charsPerSecond : entry.charsPerSecond / clampChunkSpeed(entry.speed);

  return {
    ...entry,
    speed: nextSpeed,
    seconds: nextSpeed === 1 ? baseSeconds : Number((baseSeconds / nextSpeed).toFixed(3)),
    charsPerSecond: nextSpeed === 1 ? baseCps : Number((baseCps * nextSpeed).toFixed(2))
  };
}

/**
 * Keeps at most `maxTakes` entries in takeHistory, pruning the oldest non-active takes
 * and deleting their WAV files from disk. The currently active take is never pruned.
 */
export async function pruneChunkTakeHistory(
  jobId: string,
  entry: SavedChunkEntry,
  maxTakes = MAX_TAKES_PER_CHUNK
): Promise<SavedChunkEntry> {
  if (entry.takeHistory.length <= maxTakes) return entry;

  const kept = [...entry.takeHistory];
  const filesToDelete: string[] = [];

  while (kept.length > maxTakes) {
    const pruneIdx = kept.findIndex((item) => item.id !== entry.activeTakeId);
    if (pruneIdx === -1) break;
    const [removed] = kept.splice(pruneIdx, 1);
    if (removed && removed.file !== entry.file) {
      filesToDelete.push(removed.file);
    }
  }

  for (const filename of filesToDelete) {
    try {
      await fs.unlink(resolveJobChunkWavPath(jobId, filename));
    } catch {
      // Ignore already-removed files
    }
  }

  return {
    ...entry,
    takeHistory: kept
  };
}

export async function deleteJobChunkBundle(jobId: string) {
  if (!validateJobId(jobId)) return;
  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) return;
  await fs.rm(getProjectChunksDirPath(projectDir), { recursive: true, force: true }).catch(() => undefined);
}