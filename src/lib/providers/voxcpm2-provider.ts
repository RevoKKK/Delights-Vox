import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  applyChunkEdgeFades,
  clampChunkSpeed,
  cleanChunkPcm24File,
  convertRemoteAudioToPcm24Wav,
  getPunctuationAwarePauseMilliseconds,
  matchPcm24ChunkLoudness,
  measurePcm24Chunk,
  mergeWavFiles,
  masterLoudnessPcm24File,
  normalizeMasterPeak,
  pcm24DurationSeconds,
  preprocessReferenceAudioBuffer,
  timeStretchPcm24WavFile,
  trimSilenceEdges,
  validatePcm24MasterFile,
  type PcmWavConversionResult
} from "../audio/audio-utils";
import {
  buildEmotionControlPrompt,
  formatTextWithVoxCPM2Vocalizations,
  stripInlineEmotionTags,
  normalizeStyleIntensity,
  normalizeVoiceEmotion,
  speedGuidanceText,
  splitTaggedScriptIntoChunks,
  type StyleIntensity,
  type TaggedScriptChunk,
  type VoiceEmotion,
  type VoiceVocalization
} from "../script/emotion-tags";
import { checkpointsDir, ensureDataDirs, idStamp, safePathInside, sanitizeFilename } from "../file-utils";
import { buildProjectAudioFilename, findProjectDirSync, getProjectStudioDir } from "../storage/project-store";
import { REMOTE_TTS_CHUNK_CHARACTERS, REMOTE_TTS_SENTENCE_MAX_CHARACTERS } from "../script/script-limits";
import type { GenerateVoiceInput, GenerateVoiceResult, LoudnessTarget, ReferenceAudioPayload } from "../types";
import { appendGenerationLog } from "../storage/generation-log";
import {
  applyActiveTakeToChunk,
  applySpeedToChunk,
  buildChunkTakeFilename,
  getJobChunksDir,
  pruneChunkTakeHistory,
  readJobChunkManifest,
  readJobReferenceDataUrl,
  resolveJobChunkWavPath,
  saveJobReferenceCopy,
  writeJobChunkManifest,
  type ChunkTakeEntry,
  type JobChunkManifest,
  type SavedChunkEntry
} from "../storage/job-chunk-store";
import type { TTSProvider } from "./base";
import {
  assertOkResponse,
  extractAudioUrlFromEvents,
  fetchTextWithTimeout,
  fetchWithTimeout,
  getHFInferenceTimeout,
  getHFRequestTimeout,
  parseSSEData,
  parseUploadResponse,
  readJsonResponse,
  RemoteProviderError,
  shouldRetryHFError,
  summarizeRemoteEvents,
  TimeoutError,
  withRetry
} from "./hf-utils";
import {
  getHFToken,
  getVoxCPM2BaseUrl,
  isHuggingFaceHost,
  isLocalVoxCPM2Endpoint,
  supportsLocalDirectApi,
  toFastLocalBaseUrl
} from "./voxcpm2-health";

interface ChunkSynthContext {
  emotion: VoiceEmotion;
  styleIntensity: StyleIntensity;
  speed: number;
  vocalizations?: VoiceVocalization[];
  trailingVocalizations?: VoiceVocalization[];
  voiceDescription?: string;
  cloneMode?: "balanced" | "high_fidelity";
  cloneStrength?: number;
  normalizeText?: boolean;
  denoiseReference?: boolean;
  inferenceTimesteps?: number;
  referenceAudio?: ReferenceAudioPayload;
}

function buildHFHeaders(hfToken: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  return hfToken ? { ...extra, Authorization: `Bearer ${hfToken}` } : extra;
}

function buildControlInstruction(ctx: ChunkSynthContext, hasReferenceAudio: boolean) {
  const emotionPrompt = buildEmotionControlPrompt(
    ctx.emotion,
    ctx.speed,
    ctx.styleIntensity,
    ctx.vocalizations ?? [],
    ctx.trailingVocalizations ?? []
  );

  const isVoiceDesign = !hasReferenceAudio && Boolean(ctx.voiceDescription?.trim());
  if (isVoiceDesign) {
    return [ctx.voiceDescription!.trim(), emotionPrompt].filter(Boolean).join(", ");
  }

  // Pure Reference Cloning: when emotion is neutral, speed is ~1.0, and no vocalization tags exist,
  // emotionPrompt is "" so no English prefix is sent before Burmese speech.
  return emotionPrompt;
}

function resolveCloneStrength(input: Pick<ChunkSynthContext, "cloneMode" | "cloneStrength">) {
  const cloneMode = input.cloneMode || "high_fidelity";
  const defaultStrength = cloneMode === "high_fidelity" ? 2.0 : 1.7;
  return Math.min(3, Math.max(1, input.cloneStrength ?? defaultStrength));
}

function resolveTimesteps(input: Pick<ChunkSynthContext, "inferenceTimesteps">) {
  return Math.min(50, Math.max(4, input.inferenceTimesteps ?? 20));
}

function resolveExtraGenerateParams(
  isLocal: boolean,
  inferenceTimesteps: number | undefined,
  consistencySeed: number,
) {
  if (isLocal) {
    return [Math.min(50, Math.max(4, inferenceTimesteps ?? 20)), true, consistencySeed];
  }
  const raw = process.env.VOXCPM2_EXTRA_PARAMS?.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function stableVoiceSeed(input: GenerateVoiceInput, intensity: StyleIntensity) {
  const identity = input.referenceAudio?.dataUrl || input.voiceDescription?.trim() || "delights-vox";
  const controls = `${input.cloneMode || "high_fidelity"}|${resolveCloneStrength(input)}|${normalizeVoiceEmotion(input.emotion)}|${intensity}|${input.speed}`;
  const digest = createHash("sha256").update(identity).update(controls).digest();
  return digest.readUInt32BE(0) & 0x7fffffff;
}

function alternateTakeSeed(seed: number, takeIndex: number) {
  return (seed + takeIndex * 104_729) & 0x7fffffff;
}

function buildCheckpointKey(
  input: GenerateVoiceInput,
  chunks: TaggedScriptChunk[],
  seed: number,
  intensity: StyleIntensity
) {
  const identity = input.referenceAudio?.dataUrl || input.voiceDescription?.trim() || "delights-vox";
  const serializedChunks = chunks
    .map(
      (chunk) =>
        `${chunk.emotion}|${(chunk.vocalizations ?? []).join(",")}|${(chunk.trailingVocalizations ?? []).join(",")}|${chunk.pauseAfterMs ?? ""}|${chunk.text}`
    )
    .join("\n<<<CHUNK>>>\n");

  return createHash("sha256")
    .update(identity)
    .update("|")
    .update(String(seed))
    .update("|")
    .update(intensity)
    .update("|")
    .update(String(resolveTimesteps(input)))
    .update("|")
    .update(String(input.denoiseReference ?? false))
    .update("|")
    .update(String(input.normalizeText ?? true))
    .update("|")
    .update(serializedChunks)
    .digest("hex")
    .slice(0, 24);
}

function keepRawOutput() {
  const value = process.env.DELIGHTS_KEEP_RAW_OUTPUT?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function decodeReferenceAudio(referenceAudio: ReferenceAudioPayload) {
  const match = referenceAudio.dataUrl.match(/^data:(audio\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    throw new RemoteProviderError("Invalid reference audio", {
      publicMessage: "Delights Vox requires a valid audio reference file."
    });
  }

  return {
    mimeType: match[1],
    bytes: Buffer.from(match[2], "base64")
  };
}

// --- Direct FastAPI Local Client ---
// --- Direct FastAPI Local Client ---
async function uploadReferenceDirectWithMeta(
  baseUrl: string,
  referenceAudio: ReferenceAudioPayload
): Promise<{ referenceId: string; referenceMedianF0Hz: number }> {
  const filename = sanitizeFilename(referenceAudio.filename || "reference.wav");
  const response = await fetchWithTimeout(`${baseUrl}/api/reference`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      audio_base64: referenceAudio.dataUrl,
      filename
    })
  });
  assertOkResponse(response, "Local reference audio upload failed");
  const json = await readJsonResponse<{
    ok?: boolean;
    reference_id?: string;
    reference_median_f0_hz?: number;
  }>(response, "Invalid reference upload response from local server.");
  if (!json.reference_id) {
    throw new RemoteProviderError("Missing reference_id", {
      publicMessage: "Local server did not return a reference id."
    });
  }
  const referenceMedianF0Hz =
    typeof json.reference_median_f0_hz === "number" && Number.isFinite(json.reference_median_f0_hz)
      ? json.reference_median_f0_hz
      : 0;
  return { referenceId: json.reference_id, referenceMedianF0Hz };
}

async function uploadReferenceDirect(baseUrl: string, referenceAudio: ReferenceAudioPayload): Promise<string> {
  const uploaded = await uploadReferenceDirectWithMeta(baseUrl, referenceAudio);
  return uploaded.referenceId;
}
async function generateChunkDirect(
  baseUrl: string,
  ctx: ChunkSynthContext,
  referenceId: string | undefined,
  scriptChunk: string,
  consistencySeed: number,
  includeInlineReference = false
): Promise<{ audioBytes: Buffer; medianF0Hz: number }> {
  const controlInstruction = buildControlInstruction(ctx, Boolean(referenceId || ctx.referenceAudio));
  const preparedText = formatTextWithVoxCPM2Vocalizations(
    scriptChunk,
    ctx.vocalizations,
    ctx.trailingVocalizations
  );
  const payload = {
    text: preparedText.text,
    control: controlInstruction,
    reference_id: referenceId ?? null,
    reference_audio_base64: includeInlineReference && ctx.referenceAudio ? ctx.referenceAudio.dataUrl : null,
    reference_filename: sanitizeFilename(ctx.referenceAudio?.filename || "reference.wav"),
    use_prompt_text: false,
    prompt_text: "",
    cfg_value: resolveCloneStrength(ctx),
    // Disable remote text normalizer when native [laughing]/[sigh]/[Uhm] tags are present so brackets stay intact
    normalize: preparedText.hasNativeTag ? false : (ctx.normalizeText ?? true),
    denoise: ctx.denoiseReference ?? false,
    inference_timesteps: resolveTimesteps(ctx),
    retry_badcase: true,
    consistency_seed: consistencySeed
  };

  const response = await fetchWithTimeout(
    `${baseUrl}/api/generate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    getHFInferenceTimeout()
  );

  if (response.status === 404 && !includeInlineReference && ctx.referenceAudio) {
    return generateChunkDirect(baseUrl, ctx, undefined, scriptChunk, consistencySeed, true);
  }

  if (response.status >= 500) {
    const detail = await response.text().catch(() => "");
    throw new RemoteProviderError(`Local server error HTTP ${response.status}: ${detail.slice(0, 200)}`, {
      statusCode: response.status,
      publicMessage: "Local voice server encountered an error on this segment.",
      retryable: true
    });
  }

  assertOkResponse(response, "Local VoxCPM2 synthesis failed");
  const audioBytes = Buffer.from(await response.arrayBuffer());
  if (audioBytes.length === 0) {
    throw new RemoteProviderError("Empty local audio response", {
      publicMessage: "Local voice server returned empty audio.",
      retryable: true
    });
  }

  const parsedF0 = Number(response.headers.get("x-delights-median-f0-hz") || "0");
  const medianF0Hz = Number.isFinite(parsedF0) && parsedF0 > 0 ? parsedF0 : 0;
  return { audioBytes, medianF0Hz };
}

// --- Gradio / Hugging Face Space Client ---
async function uploadReferenceAudioGradio(
  baseUrl: string,
  referenceAudio: ReferenceAudioPayload,
  hfToken?: string
) {
  const { bytes, mimeType } = decodeReferenceAudio(referenceAudio);
  const preprocessed = await preprocessReferenceAudioBuffer(bytes);
  const uploadBytes = preprocessed.wav;
  const uploadMime = preprocessed.cleaned ? "audio/wav" : mimeType;
  const baseName = sanitizeFilename(referenceAudio.filename || "reference.wav");
  const filename = preprocessed.cleaned ? `${baseName.replace(/\.[^.]+$/, "")}.wav` : baseName;
  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(uploadBytes)], { type: uploadMime }), filename);

  const response = await fetchWithTimeout(`${baseUrl}/gradio_api/upload`, {
    method: "POST",
    headers: buildHFHeaders(hfToken),
    body: form
  });
  assertOkResponse(response, "VoxCPM2 reference audio upload failed");

  const json = await readJsonResponse<unknown>(response, "Invalid response from VoxCPM2 Space.");
  return parseUploadResponse(json);
}

async function submitVoxCPM2Generation(
  baseUrl: string,
  ctx: ChunkSynthContext,
  uploadedReferencePath: string | undefined,
  scriptChunk: string,
  isLocal: boolean,
  consistencySeed: number,
  hfToken?: string
) {
  const cloneStrength = resolveCloneStrength(ctx);
  const denoiseReference = ctx.denoiseReference ?? false;
  const preparedText = formatTextWithVoxCPM2Vocalizations(
    scriptChunk,
    ctx.vocalizations,
    ctx.trailingVocalizations
  );
  const normalizeText = preparedText.hasNativeTag ? false : (ctx.normalizeText ?? true);
  const controlInstruction = buildControlInstruction(ctx, Boolean(uploadedReferencePath));
  const extraParams = resolveExtraGenerateParams(isLocal, ctx.inferenceTimesteps, consistencySeed);
  const data: unknown[] = [
    preparedText.text,
    controlInstruction,
    uploadedReferencePath
      ? {
          path: uploadedReferencePath,
          orig_name: sanitizeFilename(ctx.referenceAudio?.filename || "reference.wav"),
          mime_type: ctx.referenceAudio?.mimeType || "audio/wav",
          meta: { _type: "gradio.FileData" }
        }
      : null,
    false,
    "",
    cloneStrength,
    normalizeText,
    denoiseReference,
    ...extraParams
  ];

  const response = await fetchWithTimeout(`${baseUrl}/gradio_api/call/generate`, {
    method: "POST",
    headers: buildHFHeaders(hfToken, { "Content-Type": "application/json" }),
    body: JSON.stringify({ data })
  });
  assertOkResponse(response, "VoxCPM2 remote inference failed");

  const json = await readJsonResponse<{ event_id?: string }>(response, "Invalid response from VoxCPM2 Space.");
  if (!json.event_id) {
    throw new RemoteProviderError("Missing Gradio event id", {
      publicMessage: "Invalid response from VoxCPM2 Space."
    });
  }

  return { eventId: json.event_id };
}

async function fetchVoxCPM2Result(
  baseUrl: string,
  eventId: string,
  jobId: string,
  chunkIndex: number,
  chunkCount: number,
  hfToken?: string
) {
  const { response: resultResponse, text: resultText } = await fetchTextWithTimeout(
    `${baseUrl}/gradio_api/call/generate/${eventId}`,
    {
      method: "GET",
      headers: buildHFHeaders(hfToken, { Accept: "text/event-stream" })
    }
  );
  assertOkResponse(resultResponse, "VoxCPM2 remote inference failed");

  const events = parseSSEData(resultText);
  try {
    return extractAudioUrlFromEvents(events, baseUrl);
  } catch (error) {
    await appendGenerationLog("remote_sse_without_audio", {
      jobId,
      chunk: chunkIndex + 1,
      chunks: chunkCount,
      events: JSON.stringify(summarizeRemoteEvents(events)),
      error: diagnosticError(error)
    });
    throw error;
  }
}

function shouldRetrySubmit(error: unknown) {
  return error instanceof RemoteProviderError && error.retryable;
}

const SUBMIT_RETRY_ATTEMPTS = 5;

// --- Smart Emotion-Aware Consistency Guard ---
// --- Smart Emotion-Aware Consistency Guard ---
const BADCASE_MAX_RETRIES = 2;
const SOFT_CONSISTENCY_MAX_RETRIES = 1;
const BADCASE_MIN_SECONDS = 5;
const BADCASE_MIN_CHARS_PER_SECOND = 4.5;
const BADCASE_SILENCE_RMS_DBFS = -46;
const BADCASE_MAX_CLIPPED_RATIO = 0.005;
const BADCASE_TRUNCATION_MIN_CHARS = 20;
const BADCASE_TRUNCATION_MAX_CPS = 34;
const FIRST_CHUNK_MIN_CPS = 5.5;
const FIRST_CHUNK_MAX_CPS = 26;
const CONSISTENCY_MAX_PACE_RATIO = 1.22;
const CONSISTENCY_MAX_LEVEL_DELTA_DB = 4.5;
const CONSISTENCY_MAX_PITCH_SEMITONES = 2.2;
const REFERENCE_ANCHOR_MAX_PITCH_SEMITONES = 3.2;
const EXPRESSIVE_MAX_LEVEL_DELTA_DB = 6.5;

interface TakeStats {
  charsPerSecond: number;
  activeRmsDbfs: number;
  medianF0Hz: number;
  seconds: number;
  clippedRatio?: number;
  textLength?: number;
}

interface CheckpointMeta {
  chunkCount: number;
  updatedAt: string;
  stats: Record<string, TakeStats & { seed?: number; takes?: number }>;
}

function median(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function pitchDeltaSemitones(f0Hz: number, baselineHz: number) {
  if (!(f0Hz > 0) || !(baselineHz > 0)) return 0;
  return Math.abs(12 * Math.log2(f0Hz / baselineHz));
}

function countSpokenUnits(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  try {
    const SegmenterCtor = (
      Intl as unknown as {
        Segmenter?: new (
          locales?: string,
          options?: { granularity: "grapheme" }
        ) => { segment: (input: string) => Iterable<{ segment: string }> };
      }
    ).Segmenter;
    if (typeof SegmenterCtor === "function") {
      let count = 0;
      for (const _part of new SegmenterCtor("my", { granularity: "grapheme" }).segment(trimmed)) {
        count += 1;
      }
      return count;
    }
  } catch {
    // Fallback below
  }
  return trimmed.replace(/\p{M}+/gu, "").length;
}

function estimateMedianF0HzFromWav(wav: Buffer): number {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    return 0;
  }

  let sampleRate = 48_000;
  let channels = 1;
  let bitsPerSample = 24;
  let dataOffset = -1;
  let dataLength = 0;

  let pos = 12;
  while (pos + 8 <= wav.length) {
    const chunkId = wav.toString("ascii", pos, pos + 4);
    const chunkSize = wav.readUInt32LE(pos + 4);
    const bodyStart = pos + 8;
    if (chunkId === "fmt " && bodyStart + 16 <= wav.length) {
      channels = wav.readUInt16LE(bodyStart + 2) || 1;
      sampleRate = wav.readUInt32LE(bodyStart + 4) || 48_000;
      bitsPerSample = wav.readUInt16LE(bodyStart + 14) || 24;
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataLength = Math.min(chunkSize, wav.length - bodyStart);
      break;
    }
    pos = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataLength <= 0 || (bitsPerSample !== 16 && bitsPerSample !== 24)) {
    return 0;
  }

  const bytesPerSample = bitsPerSample / 8;
  const bytesPerFrame = bytesPerSample * channels;
  const totalFrames = Math.floor(dataLength / bytesPerFrame);
  if (totalFrames < 1024) return 0;

  // Downsample to ~16 kHz mono for fast, octave-stable YIN F0 estimation
  const stride = Math.max(1, Math.floor(sampleRate / 16_000));
  const effRate = sampleRate / stride;
  const sampleCount = Math.floor(totalFrames / stride);
  const samples = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i += 1) {
    const byteIdx = dataOffset + i * stride * bytesPerFrame;
    if (bitsPerSample === 24) {
      const b0 = wav[byteIdx] ?? 0;
      const b1 = wav[byteIdx + 1] ?? 0;
      const b2 = wav[byteIdx + 2] ?? 0;
      let val = b0 | (b1 << 8) | (b2 << 16);
      if (val & 0x800000) val |= ~0xffffff;
      samples[i] = val / 8_388_608;
    } else {
      samples[i] = wav.readInt16LE(byteIdx) / 32_768;
    }
  }

  const minLag = Math.max(16, Math.floor(effRate / 380)); // 380 Hz upper bound
  const maxLag = Math.min(Math.floor(effRate / 65), 320); // 65 Hz lower bound
  const windowSize = maxLag;
  const frameSize = windowSize + maxLag;
  if (sampleCount < frameSize) return 0;

  const baseHop = Math.max(160, Math.floor(effRate * 0.02));
  const maxFrames = 140;
  const hop = Math.max(baseHop, Math.floor((sampleCount - frameSize) / maxFrames));
  const diff = new Float32Array(maxLag + 1);
  const cmndf = new Float32Array(maxLag + 1);
  const pitches: number[] = [];

  for (let start = 0; start + frameSize <= sampleCount; start += hop) {
    let mean = 0;
    for (let i = 0; i < frameSize; i += 1) mean += samples[start + i];
    mean /= frameSize;

    let energy = 0;
    for (let i = 0; i < windowSize; i += 1) {
      const v = samples[start + i] - mean;
      energy += v * v;
    }
    if (Math.sqrt(energy / windowSize) < 0.015) continue;

    diff[0] = 0;
    cmndf[0] = 1;
    let runningSum = 0;
    for (let lag = 1; lag <= maxLag; lag += 1) {
      let sum = 0;
      for (let j = 0; j < windowSize; j += 1) {
        const d = samples[start + j] - samples[start + j + lag];
        sum += d * d;
      }
      diff[lag] = sum;
      runningSum += sum;
      cmndf[lag] = runningSum > 0 ? (sum * lag) / runningSum : 1;
    }

    let bestLag = -1;
    for (let lag = minLag; lag < maxLag; lag += 1) {
      if (cmndf[lag] < 0.18) {
        while (lag + 1 < maxLag && cmndf[lag + 1] < cmndf[lag]) {
          lag += 1;
        }
        bestLag = lag;
        break;
      }
    }

    if (bestLag > minLag && bestLag < maxLag) {
      const y0 = cmndf[bestLag - 1];
      const y1 = cmndf[bestLag];
      const y2 = cmndf[bestLag + 1];
      const denom = 2 * (2 * y1 - y0 - y2);
      const refinedLag = denom !== 0 ? bestLag + (y2 - y0) / denom : bestLag;
      const hz = effRate / refinedLag;
      if (hz >= 65 && hz <= 380) {
        pitches.push(hz);
      }
    }
  }

  if (pitches.length < 2) return 0;
  pitches.sort((a, b) => a - b);
  const mid = Math.floor(pitches.length / 2);
  const median = pitches.length % 2 ? pitches[mid] : (pitches[mid - 1] + pitches[mid]) / 2;
  return Number(median.toFixed(1));
}

function takeStats(chunkText: string, wav: Buffer, medianF0Hz = 0): TakeStats {
  const measured = measurePcm24Chunk(wav);
  const textLength = countSpokenUnits(stripInlineEmotionTags(chunkText));
  const resolvedF0Hz =
    Number.isFinite(medianF0Hz) && medianF0Hz > 0
      ? Number(medianF0Hz.toFixed(1))
      : estimateMedianF0HzFromWav(wav);
  return {
    charsPerSecond: measured.durationSeconds > 0 ? textLength / measured.durationSeconds : Infinity,
    activeRmsDbfs: measured.activeRmsDbfs,
    medianF0Hz: resolvedF0Hz,
    seconds: measured.durationSeconds,
    clippedRatio: measured.clippedRatio,
    textLength,
  };
}

function isSevereBadcase(stats: TakeStats) {
  if (!Number.isFinite(stats.charsPerSecond) || !Number.isFinite(stats.activeRmsDbfs)) return true;
  if (stats.activeRmsDbfs < BADCASE_SILENCE_RMS_DBFS || stats.seconds < 0.25) return true;
  if ((stats.clippedRatio ?? 0) > BADCASE_MAX_CLIPPED_RATIO) return true;
  if (stats.seconds > BADCASE_MIN_SECONDS && stats.charsPerSecond < BADCASE_MIN_CHARS_PER_SECOND) return true;
  if ((stats.textLength ?? 0) >= BADCASE_TRUNCATION_MIN_CHARS && stats.charsPerSecond > BADCASE_TRUNCATION_MAX_CPS) {
    return true;
  }
  return false;
}

function consistencyScore(
  stats: TakeStats,
  baseline: TakeStats[],
  isExpressive: boolean,
  referenceF0Hz = 0
) {
  if (!Number.isFinite(stats.charsPerSecond) || !Number.isFinite(stats.activeRmsDbfs)) return Infinity;
  const badcasePenalty = isSevereBadcase(stats) ? 100 : 0;

  if (isExpressive) {
    if (baseline.length === 0) return badcasePenalty;
    const level = median(baseline.map((item) => item.activeRmsDbfs));
    return badcasePenalty + Math.abs(stats.activeRmsDbfs - level) / 4;
  }

  if (baseline.length === 0) {
    const anchorPenalty = stats.seconds > 2.5 ? Math.abs(Math.log(stats.charsPerSecond / 13)) * 5 : 0;
    const openingBadcase = stats.charsPerSecond < FIRST_CHUNK_MIN_CPS ? 100 : 0;
    const refPitchPenalty =
      referenceF0Hz > 0 && stats.medianF0Hz > 0
        ? pitchDeltaSemitones(stats.medianF0Hz, referenceF0Hz) * 1.8
        : 0;
    return badcasePenalty + openingBadcase + anchorPenalty + refPitchPenalty;
  }

  const pace = median(baseline.map((item) => item.charsPerSecond));
  const level = median(baseline.map((item) => item.activeRmsDbfs));
  const validF0s = baseline.map((item) => item.medianF0Hz).filter((v) => v > 0);
  const anchorF0 = validF0s.length > 0 ? median(validF0s) : referenceF0Hz;
  const pitchPenalty =
    anchorF0 > 0 && stats.medianF0Hz > 0
      ? pitchDeltaSemitones(stats.medianF0Hz, anchorF0) * 2.5
      : 0;

  return (
    badcasePenalty +
    Math.abs(Math.log(stats.charsPerSecond / pace)) * 12 +
    Math.abs(stats.activeRmsDbfs - level) / 3 +
    pitchPenalty
  );
}

function isConsistencyOutlier(
  stats: TakeStats,
  baseline: TakeStats[],
  isExpressive: boolean,
  referenceF0Hz = 0
) {
  if (isSevereBadcase(stats)) return true;

  if (isExpressive) {
    if (baseline.length === 0) return false;
    const level = median(baseline.map((item) => item.activeRmsDbfs));
    return Math.abs(stats.activeRmsDbfs - level) > EXPRESSIVE_MAX_LEVEL_DELTA_DB;
  }

  if (baseline.length === 0) {
    if (stats.seconds > 2.5 && (stats.charsPerSecond < FIRST_CHUNK_MIN_CPS || stats.charsPerSecond > FIRST_CHUNK_MAX_CPS)) {
      return true;
    }
    if (referenceF0Hz > 0 && stats.medianF0Hz > 0) {
      const refSemitones = pitchDeltaSemitones(stats.medianF0Hz, referenceF0Hz);
      if (refSemitones > REFERENCE_ANCHOR_MAX_PITCH_SEMITONES) return true;
    }
    return false;
  }

  const pace = median(baseline.map((item) => item.charsPerSecond));
  const level = median(baseline.map((item) => item.activeRmsDbfs));
  const paceRatio = Math.max(stats.charsPerSecond / pace, pace / stats.charsPerSecond);
  if (paceRatio > CONSISTENCY_MAX_PACE_RATIO) return true;
  if (Math.abs(stats.activeRmsDbfs - level) > CONSISTENCY_MAX_LEVEL_DELTA_DB) return true;

  const validF0s = baseline.map((item) => item.medianF0Hz).filter((v) => v > 0);
  const anchorF0 = validF0s.length > 0 ? median(validF0s) : referenceF0Hz;
  if (anchorF0 > 0 && stats.medianF0Hz > 0) {
    const semitones = pitchDeltaSemitones(stats.medianF0Hz, anchorF0);
    if (semitones > CONSISTENCY_MAX_PITCH_SEMITONES) return true;
  }

  return false;
}

function getOutlierMaxRetries(
  stats: TakeStats,
  baseline: TakeStats[],
  isExpressive: boolean,
  referenceF0Hz = 0
) {
  if (isSevereBadcase(stats)) return BADCASE_MAX_RETRIES;
  if (isConsistencyOutlier(stats, baseline, isExpressive, referenceF0Hz)) return SOFT_CONSISTENCY_MAX_RETRIES;
  return 0;
}
async function downloadRemoteAudio(audioUrl: string, hfToken?: string) {
  const response = await fetchWithTimeout(audioUrl, {
    method: "GET",
    headers: buildHFHeaders(isHuggingFaceHost(audioUrl) ? hfToken : undefined)
  });
  assertOkResponse(response, "VoxCPM2 audio download failed");

  const contentType = response.headers.get("content-type") || "";
  if (contentType && !contentType.includes("audio") && !contentType.includes("octet-stream")) {
    throw new RemoteProviderError("Unexpected VoxCPM2 audio response type", {
      publicMessage: "Invalid response from VoxCPM2 Space."
    });
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) {
    throw new RemoteProviderError("Empty VoxCPM2 audio response", {
      publicMessage: "VoxCPM2 audio download failed."
    });
  }

  return bytes;
}

function normalizeVoxCPM2Error(error: unknown) {
  if (error instanceof TimeoutError) return "Remote inference timed out.";
  if (error instanceof RemoteProviderError) return error.publicMessage;
  return "VoxCPM2 remote inference failed";
}

function diagnosticError(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return "Unknown remote inference error";
}

function computeInterChunkPauses(chunks: Array<{ text: string; pauseAfterMs?: number }>) {
  return chunks.slice(0, -1).map((chunk) => {
    if (typeof chunk.pauseAfterMs === "number" && chunk.pauseAfterMs > 0) {
      return chunk.pauseAfterMs;
    }
    return getPunctuationAwarePauseMilliseconds(chunk.text);
  });
}

// --- Shared Mastering Pipeline ---
async function masterAndMergeChunks(
  rawChunkPaths: string[],
  chunkMeta: Array<{ text: string; pauseAfterMs?: number; speed?: number }>,
  outputFilePath: string,
  jobId: string,
  workDir: string,
  loudnessTarget: LoudnessTarget = "raw"
) {
  const workingPaths: string[] = [];
  for (const [index, srcPath] of rawChunkPaths.entries()) {
    const dstPath = path.join(workDir, `master-${index}.wav`);
    await fs.copyFile(srcPath, dstPath);
    workingPaths.push(dstPath);
  }

  const interChunkPauses = computeInterChunkPauses(chunkMeta);

  const masteredDurations: number[] = [];
  for (const [index, chunkPath] of workingPaths.entries()) {
    await cleanChunkPcm24File(chunkPath);
    await trimSilenceEdges(chunkPath);
    const chunkSpeed = clampChunkSpeed(chunkMeta[index]?.speed);
    if (chunkSpeed !== 1) {
      await timeStretchPcm24WavFile(chunkPath, chunkSpeed);
    }
    await applyChunkEdgeFades(chunkPath, 15);
    masteredDurations.push(pcm24DurationSeconds(await fs.readFile(chunkPath)));
  }
  const loudnessAdjustments = await matchPcm24ChunkLoudness(workingPaths);
  await appendGenerationLog("chunk_loudness_matched", {
    jobId,
    adjustmentsDb: loudnessAdjustments.map((value) => value.toFixed(2)).join(","),
  });

  const tmpMasterPath = `${outputFilePath}.remerge.tmp`;
  await mergeWavFiles(workingPaths, tmpMasterPath, interChunkPauses);
  const loudnessStats = await masterLoudnessPcm24File(tmpMasterPath, loudnessTarget);
  await appendGenerationLog("master_loudness_applied", {
    jobId,
    target: loudnessTarget,
    inputLufs: Number.isFinite(loudnessStats.inputLufs) ? loudnessStats.inputLufs.toFixed(2) : "n/a",
    appliedGainDb: loudnessStats.appliedGainDb.toFixed(2),
  });
  try {
    await fs.rename(tmpMasterPath, outputFilePath);
  } catch {
    await fs.copyFile(tmpMasterPath, outputFilePath);
    await fs.rm(tmpMasterPath, { force: true }).catch(() => undefined);
  }

  return { interChunkPauses, workingPaths, masteredDurations };
}

// --- Checkpoint Storage Helpers ---
const CHECKPOINT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function getCheckpointsRoot() {
  return checkpointsDir;
}

async function pruneOldCheckpoints() {
  const root = getCheckpointsRoot();
  const now = Date.now();
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(root, entry.name);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (stat && now - stat.mtimeMs > CHECKPOINT_MAX_AGE_MS) {
        await fs.rm(fullPath, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  } catch {
    // Checkpoint root may not exist yet.
  }
}

async function loadCheckpointMeta(metaPath: string, expectedChunkCount: number): Promise<CheckpointMeta> {
  try {
    const raw = await fs.readFile(metaPath, "utf8");
    const parsed = JSON.parse(raw) as CheckpointMeta;
    if (parsed && parsed.chunkCount === expectedChunkCount && parsed.stats && typeof parsed.stats === "object") {
      return parsed;
    }
  } catch {
    // Fresh checkpoint
  }
  return { chunkCount: expectedChunkCount, updatedAt: new Date().toISOString(), stats: {} };
}

async function saveCheckpointMeta(metaPath: string, meta: CheckpointMeta) {
  meta.updatedAt = new Date().toISOString();
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2), "utf8");
}

async function isValidCheckpointWav(filePath: string) {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size <= 44) return false;
    await validatePcm24MasterFile(filePath);
    return true;
  } catch {
    return false;
  }
}

async function generateRemote(input: GenerateVoiceInput) {
  const referenceAudio = input.referenceAudio;
  const isVoiceDesign = !referenceAudio && Boolean(input.voiceDescription?.trim());
  if (!referenceAudio && !isVoiceDesign) {
    throw new RemoteProviderError("Missing reference audio", {
      publicMessage: "Delights Vox requires reference audio for voice cloning."
    });
  }

  await ensureDataDirs();
  await pruneOldCheckpoints();

  const rawBaseUrl = await getVoxCPM2BaseUrl();
  const isLocal = await isLocalVoxCPM2Endpoint();
  const baseUrl = isLocal ? toFastLocalBaseUrl(rawBaseUrl) : rawBaseUrl;
  const hfToken = !isLocal && isHuggingFaceHost(baseUrl) ? (await getHFToken()) || undefined : undefined;  
  const useDirectApi = isLocal ? await supportsLocalDirectApi(baseUrl) : false;
  const baseEmotion = normalizeVoiceEmotion(input.emotion);
  const styleIntensity = normalizeStyleIntensity(input.styleIntensity);
  const consistencySeed = stableVoiceSeed(input, styleIntensity);
  const taggedChunks = splitTaggedScriptIntoChunks(
    input.script,
    REMOTE_TTS_CHUNK_CHARACTERS,
    baseEmotion,
    REMOTE_TTS_SENTENCE_MAX_CHARACTERS
  );
  if (taggedChunks.length === 0) {
    throw new RemoteProviderError("Empty script", {
      publicMessage: "Script is required."
    });
  }

  let directReferenceId: string | undefined;
  let uploadedReferencePath: string | undefined;
  let referenceMedianF0Hz = 0;
    if (referenceAudio) {
    if (useDirectApi) {
      const uploaded = await withRetry(
        () => uploadReferenceDirectWithMeta(baseUrl, referenceAudio),
        shouldRetryHFError,
        2,
        async (error, attempt) => {
          await appendGenerationLog("reference_upload_retry", {
            jobId: input.jobId,
            transport: "direct-api",
            attempt,
            error: diagnosticError(error)
          });
        }
      );
      directReferenceId = uploaded.referenceId;
      referenceMedianF0Hz = uploaded.referenceMedianF0Hz;
    } else {
        uploadedReferencePath = await withRetry(
        () => uploadReferenceAudioGradio(baseUrl, referenceAudio, hfToken),
        shouldRetryHFError,
        2,
        async (error, attempt) => {
          await appendGenerationLog("reference_upload_retry", {
            jobId: input.jobId,
            transport: "gradio",
            attempt,
            error: diagnosticError(error)
          });
        }
      );
    }
  }

  const outputStem = sanitizeFilename(`voice_${idStamp()}`);
  const checkpointKey = buildCheckpointKey(input, taggedChunks, consistencySeed, styleIntensity);
  const checkpointDir = path.join(getCheckpointsRoot(), checkpointKey);
  const checkpointMetaPath = path.join(checkpointDir, "meta.json");
  await fs.mkdir(checkpointDir, { recursive: true });
  const checkpointMeta = await loadCheckpointMeta(checkpointMetaPath, taggedChunks.length);

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "delights-voxcpm2-"));
  let result: GenerateVoiceResult | undefined;

  try {
    const checkpointChunkPaths: string[] = [];
    const savedChunkEntries: SavedChunkEntry[] = [];
    const remoteFormats = new Set<string>();
    const neutralBaselineStats: TakeStats[] = [];
    let resumedChunks = 0;
    const expressiveChunkCount = taggedChunks.filter((c) => c.hasExplicitEmotion).length;

    await appendGenerationLog("generation_started", {
      jobId: input.jobId,
      provider: "voxcpm2",
      backend: isLocal ? (useDirectApi ? "local-direct-api" : "local-gradio") : "huggingface-space",
      consistencySeed: isLocal ? consistencySeed : "unsupported",
      baseEmotion,
      styleIntensity,
      expressiveChunks: expressiveChunkCount,
      checkpointKey,
      characters: input.script.length,
      chunks: taggedChunks.length
    });
    await input.onProgress?.({
      completedChunks: 0,
      totalChunks: taggedChunks.length,
      message: `Preparing ${taggedChunks.length} audio segment${taggedChunks.length === 1 ? "" : "s"}.`
    });

    if (!isLocal && taggedChunks.length > 1 && uploadedReferencePath) {
      try {
        const warmupCtx: ChunkSynthContext = {
          emotion: "neutral",
          styleIntensity,
          speed: input.speed,
          voiceDescription: input.voiceDescription,
          cloneMode: input.cloneMode,
          cloneStrength: input.cloneStrength,
          normalizeText: input.normalizeText,
          denoiseReference: input.denoiseReference,
          inferenceTimesteps: input.inferenceTimesteps,
          referenceAudio
        };
        const warmupSubmission = await submitVoxCPM2Generation(
          baseUrl,
          warmupCtx,
          uploadedReferencePath,
          "။",
          false,
          consistencySeed,
          hfToken
        );
        await fetchVoxCPM2Result(baseUrl, warmupSubmission.eventId, input.jobId, -1, taggedChunks.length, hfToken);
        await appendGenerationLog("warmup_completed", { jobId: input.jobId });
      } catch (error) {
        await appendGenerationLog("warmup_failed", { jobId: input.jobId, error: diagnosticError(error) });
      }
    }

    const assertNotCancelled = () => {
      if (input.abortSignal?.aborted) {
        const err = new Error("Generation stopped by user.");
        err.name = "GenerationCancelledError";
        throw err;
      }
    };

    for (const [chunkIndex, chunk] of taggedChunks.entries()) {
      assertNotCancelled();
      const checkpointFileName = `chunk-${String(chunkIndex).padStart(4, "0")}.wav`;
      const checkpointChunkPath = path.join(checkpointDir, checkpointFileName);
      const bundleTakeFileName = buildChunkTakeFilename(chunkIndex, 1);

      if (await isValidCheckpointWav(checkpointChunkPath)) {
        const cached = checkpointMeta.stats[String(chunkIndex)];
        const cachedStats = cached || takeStats(chunk.text, await fs.readFile(checkpointChunkPath), 0);
        if (!chunk.hasExplicitEmotion) {
          neutralBaselineStats.push(cachedStats);
        }
        checkpointChunkPaths.push(checkpointChunkPath);

        const createdAt = new Date().toISOString();
        const takeEntry: ChunkTakeEntry = {
          id: 1,
          file: bundleTakeFileName,
          text: chunk.text,
          emotion: chunk.emotion,
          vocalizations: chunk.vocalizations,
          trailingVocalizations: chunk.trailingVocalizations,
          seed: cached?.seed ?? consistencySeed,
          seconds: Number(cachedStats.seconds.toFixed(3)),
          charsPerSecond: Number(cachedStats.charsPerSecond.toFixed(2)),
          medianF0Hz: Number((cachedStats.medianF0Hz || 0).toFixed(1)),
          activeRmsDbfs: Number(cachedStats.activeRmsDbfs.toFixed(2)),
          createdAt
        };
        savedChunkEntries.push({
          index: chunkIndex,
          text: chunk.text,
          file: bundleTakeFileName,
          emotion: chunk.emotion,
          vocalizations: chunk.vocalizations,
          trailingVocalizations: chunk.trailingVocalizations,
          pauseAfterMs: chunk.pauseAfterMs,
          speed: 1,
          seed: takeEntry.seed,
          takes: 1,
          activeTakeId: 1,
          takeHistory: [takeEntry],
          seconds: takeEntry.seconds,
          charsPerSecond: takeEntry.charsPerSecond,
          medianF0Hz: takeEntry.medianF0Hz,
          activeRmsDbfs: takeEntry.activeRmsDbfs
        });
        remoteFormats.add("wav");
        resumedChunks += 1;

        await appendGenerationLog("chunk_resumed", {
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: taggedChunks.length,
          emotion: chunk.emotion,
          seconds: cachedStats.seconds.toFixed(2),
          charsPerSecond: cachedStats.charsPerSecond.toFixed(2),
          medianF0Hz: cachedStats.medianF0Hz.toFixed(1)
        });
        await input.onProgress?.({
          completedChunks: chunkIndex + 1,
          totalChunks: taggedChunks.length,
          message: `Resumed saved segment ${chunkIndex + 1} of ${taggedChunks.length}.`
        });
        continue;
      }

      const chunkCtx: ChunkSynthContext = {
        emotion: chunk.emotion,
        styleIntensity,
        speed: input.speed,
        vocalizations: chunk.vocalizations,
        trailingVocalizations: chunk.trailingVocalizations,
        voiceDescription: input.voiceDescription,
        cloneMode: input.cloneMode,
        cloneStrength: input.cloneStrength,
        normalizeText: input.normalizeText,
        denoiseReference: input.denoiseReference,
        inferenceTimesteps: input.inferenceTimesteps,
        referenceAudio
      };

      await appendGenerationLog("chunk_started", {
        jobId: input.jobId,
        chunk: chunkIndex + 1,
        chunks: taggedChunks.length,
        emotion: chunk.emotion,
        vocalizations: (chunk.vocalizations ?? []).join(","),
        characters: chunk.text.length
      });
      await input.onProgress?.({
        completedChunks: chunkIndex,
        totalChunks: taggedChunks.length,
        message: `Generating segment ${chunkIndex + 1} of ${taggedChunks.length}${chunk.emotion !== "neutral" ? ` [${chunk.emotion}]` : ""}.`
      });

      const logStageRetry = (stage: string) => async (error: unknown, attempt: number) => {
        await appendGenerationLog("chunk_retry", {
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: taggedChunks.length,
          stage,
          attempt,
          error: diagnosticError(error)
        });
      };

      const produceTake = async (
        takeIndex: number
      ): Promise<{ converted: PcmWavConversionResult; medianF0Hz: number; seed: number }> => {
        assertNotCancelled();
        const takeSeed = alternateTakeSeed(consistencySeed, takeIndex);

        if (useDirectApi) {
          const directResult = await withRetry(
            () => generateChunkDirect(baseUrl, chunkCtx, directReferenceId, chunk.text, takeSeed),
            shouldRetryHFError,
            2,
            logStageRetry("direct-generate")
          );
          try {
            const converted = await convertRemoteAudioToPcm24Wav(directResult.audioBytes);
            return { converted, medianF0Hz: directResult.medianF0Hz, seed: takeSeed };
          } catch {
            throw new RemoteProviderError("Local audio decode failed", {
              publicMessage: "Local voice server returned an audio segment that could not be decoded into PCM WAV."
            });
          }
        }

        const submission = await withRetry(
          () => submitVoxCPM2Generation(baseUrl, chunkCtx, uploadedReferencePath, chunk.text, isLocal, takeSeed, hfToken),
          shouldRetrySubmit,
          SUBMIT_RETRY_ATTEMPTS,
          logStageRetry("submit")
        );
        const remoteAudioUrl = await withRetry(
          () => fetchVoxCPM2Result(baseUrl, submission.eventId, input.jobId, chunkIndex, taggedChunks.length, hfToken),
          shouldRetryHFError,
          2,
          logStageRetry("result")
        );
        const audio = await withRetry(
          () => downloadRemoteAudio(remoteAudioUrl, hfToken),
          shouldRetryHFError,
          2,
          logStageRetry("download")
        );
        try {
          const converted = await convertRemoteAudioToPcm24Wav(audio);
          return { converted, medianF0Hz: 0, seed: takeSeed };
        } catch {
          throw new RemoteProviderError("Remote audio decode failed", {
            publicMessage: "VoxCPM2 returned an audio segment that could not be decoded into PCM WAV."
          });
        }
      };

      const isExpressive = chunk.hasExplicitEmotion;
      let best = await produceTake(0);
      let selectedStats = takeStats(chunk.text, best.converted.wav, best.medianF0Hz);
      let selectedScore = consistencyScore(selectedStats, neutralBaselineStats, isExpressive, referenceMedianF0Hz);
      let takeCount = 1;

      for (
        let attempt = 1;
        attempt <= getOutlierMaxRetries(selectedStats, neutralBaselineStats, isExpressive, referenceMedianF0Hz);
        attempt += 1
      ) {
        await appendGenerationLog("chunk_consistency_retry", {
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: taggedChunks.length,
          emotion: chunk.emotion,
          expressive: isExpressive,
          severeBadcase: isSevereBadcase(selectedStats),
          attempt,
          seconds: selectedStats.seconds.toFixed(2),
          charsPerSecond: selectedStats.charsPerSecond.toFixed(2),
          medianF0Hz: selectedStats.medianF0Hz.toFixed(1),
          referenceF0Hz: referenceMedianF0Hz.toFixed(1),
          activeRmsDbfs: selectedStats.activeRmsDbfs.toFixed(2),
          clippedRatio: ((selectedStats.clippedRatio ?? 0) * 100).toFixed(2),
        });
        const candidate = await produceTake(attempt);
        const candidateStats = takeStats(chunk.text, candidate.converted.wav, candidate.medianF0Hz);
        const candidateScore = consistencyScore(candidateStats, neutralBaselineStats, isExpressive, referenceMedianF0Hz);
        takeCount += 1;
        if (candidateScore < selectedScore) {
          best = candidate;
          selectedStats = candidateStats;
          selectedScore = candidateScore;
        }
      }

      if (isSevereBadcase(selectedStats) || isConsistencyOutlier(selectedStats, neutralBaselineStats, isExpressive, referenceMedianF0Hz)) {
        await appendGenerationLog("chunk_qa_warning", {
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: taggedChunks.length,
          severeBadcase: isSevereBadcase(selectedStats),
          seconds: selectedStats.seconds.toFixed(2),
          charsPerSecond: selectedStats.charsPerSecond.toFixed(2),
          medianF0Hz: selectedStats.medianF0Hz.toFixed(1),
          referenceF0Hz: referenceMedianF0Hz.toFixed(1),
          activeRmsDbfs: selectedStats.activeRmsDbfs.toFixed(2),
        });
      }

      if (!isExpressive) {
        neutralBaselineStats.push(selectedStats);
      }

      const tmpChunkPath = `${checkpointChunkPath}.tmp`;
      await fs.writeFile(tmpChunkPath, best.converted.wav);
      await fs.rename(tmpChunkPath, checkpointChunkPath);

      checkpointMeta.stats[String(chunkIndex)] = {
        ...selectedStats,
        seed: best.seed,
        takes: takeCount
      };
      await saveCheckpointMeta(checkpointMetaPath, checkpointMeta);

      checkpointChunkPaths.push(checkpointChunkPath);

      const createdAt = new Date().toISOString();
      const takeEntry: ChunkTakeEntry = {
        id: 1,
        file: bundleTakeFileName,
        text: chunk.text,
        emotion: chunk.emotion,
        vocalizations: chunk.vocalizations,
        trailingVocalizations: chunk.trailingVocalizations,
        seed: best.seed,
        seconds: Number(selectedStats.seconds.toFixed(3)),
        charsPerSecond: Number(selectedStats.charsPerSecond.toFixed(2)),
        medianF0Hz: Number((selectedStats.medianF0Hz || 0).toFixed(1)),
        activeRmsDbfs: Number(selectedStats.activeRmsDbfs.toFixed(2)),
        createdAt
      };
      savedChunkEntries.push({
        index: chunkIndex,
        text: chunk.text,
        file: bundleTakeFileName,
        emotion: chunk.emotion,
        vocalizations: chunk.vocalizations,
        trailingVocalizations: chunk.trailingVocalizations,
        pauseAfterMs: chunk.pauseAfterMs,
        speed: 1,
        seed: best.seed,
        takes: 1,
        activeTakeId: 1,
        takeHistory: [takeEntry],
        seconds: takeEntry.seconds,
        charsPerSecond: takeEntry.charsPerSecond,
        medianF0Hz: takeEntry.medianF0Hz,
        activeRmsDbfs: takeEntry.activeRmsDbfs
      });
      remoteFormats.add(best.converted.remoteFormat);

      await appendGenerationLog("chunk_completed", {
        jobId: input.jobId,
        chunk: chunkIndex + 1,
        chunks: taggedChunks.length,
        emotion: chunk.emotion,
        remoteFormat: best.converted.remoteFormat,
        pcmWavBytes: best.converted.wav.length,
        seconds: selectedStats.seconds.toFixed(2),
        charsPerSecond: selectedStats.charsPerSecond.toFixed(2),
        medianF0Hz: selectedStats.medianF0Hz.toFixed(1),
        activeRmsDbfs: selectedStats.activeRmsDbfs.toFixed(2),
        takesEvaluated: takeCount,
      });
      await input.onProgress?.({
        completedChunks: chunkIndex + 1,
        totalChunks: taggedChunks.length,
        message: `Generated segment ${chunkIndex + 1} of ${taggedChunks.length}.`
      });
    }

    const projectDir = findProjectDirSync(input.jobId);
    if (!projectDir) {
      throw new Error(`Project folder not found for job ${input.jobId}`);
    }
    const studioDir = getProjectStudioDir(projectDir);
    await fs.mkdir(studioDir, { recursive: true });
    const format = "wav";
    const filename = buildProjectAudioFilename(input.title || "Untitled");
    const audioFilePath = safePathInside(projectDir, filename);

    await appendGenerationLog("merge_started", {
      jobId: input.jobId,
      chunks: taggedChunks.length,
      resumedChunks,
      format,
      encoding: "pcm_s24le"
    });

    let rawAudioFile: string | undefined;
    if (keepRawOutput()) {
      rawAudioFile = "raw.wav";
      const pauses = computeInterChunkPauses(taggedChunks);
      await mergeWavFiles([...checkpointChunkPaths], safePathInside(studioDir, rawAudioFile), pauses);
    }

    assertNotCancelled();
    const loudnessTarget: LoudnessTarget = input.loudnessTarget ?? "youtube";
    const mastered = await masterAndMergeChunks(
      checkpointChunkPaths,
      taggedChunks,
      audioFilePath,
      input.jobId,
      workDir,
      loudnessTarget
    );
    for (let i = 0; i < savedChunkEntries.length; i += 1) {
      savedChunkEntries[i].masteredSeconds = Number((mastered.masteredDurations[i] ?? savedChunkEntries[i].seconds).toFixed(3));
      savedChunkEntries[i].actualPauseAfterMs = mastered.interChunkPauses[i] ?? 0;
    }

    try {
      const bundleDir = getJobChunksDir(input.jobId);
      await fs.mkdir(bundleDir, { recursive: true });
      for (const [index, srcPath] of checkpointChunkPaths.entries()) {
        const dstPath = resolveJobChunkWavPath(input.jobId, savedChunkEntries[index].file);
        await fs.copyFile(srcPath, dstPath);
      }

      let referenceFile: string | undefined;
      if (referenceAudio) {
        const decoded = decodeReferenceAudio(referenceAudio);
        referenceFile = await saveJobReferenceCopy(
          input.jobId,
          decoded.bytes,
          referenceAudio.filename || "reference.wav"
        );
      }

      const manifest: JobChunkManifest = {
        jobId: input.jobId,
        audioFile: filename,
        consistencySeed,
        cloneMode: input.cloneMode || "high_fidelity",
        cloneStrength: resolveCloneStrength(input),
        inferenceTimesteps: resolveTimesteps(input),
        emotion: baseEmotion,
        styleIntensity,
        speed: input.speed,
        denoiseReference: input.denoiseReference ?? false,
        normalizeText: input.normalizeText ?? true,
        voiceDescription: input.voiceDescription,
        referenceFile,
        referenceFilename: referenceAudio?.filename,
        referenceMimeType: referenceAudio?.mimeType,
        chunks: savedChunkEntries,
        updatedAt: new Date().toISOString()
      };
      await writeJobChunkManifest(manifest);
    } catch (bundleError) {
      await appendGenerationLog("chunk_bundle_save_failed", {
        jobId: input.jobId,
        error: diagnosticError(bundleError)
      });
    }

    await fs.rm(checkpointDir, { recursive: true, force: true }).catch(() => undefined);

    await appendGenerationLog("generation_completed", {
      jobId: input.jobId,
      chunks: taggedChunks.length,
      resumedChunks,
      filename,
      format,
      rawCopy: Boolean(rawAudioFile)
    });

    result = {
      filename,
      audioFilePath,
      format,
      localAudioUrl: `/api/audio/${encodeURIComponent(filename)}?jobId=${encodeURIComponent(input.jobId)}`,
      rawAudioFile,
      metadata: {
        inferenceBackend: isLocal ? (useDirectApi ? "local-voxcpm2-direct" : "local-voxcpm2") : "huggingface-space",
        remoteBaseUrl: baseUrl,
        remoteFormats: [...remoteFormats].join(","),
        outputEncoding: "pcm_s24le",
        outputSampleRate: 48_000,
        outputChannels: 1,
        outputBitDepth: 24,
        pausePolicy: "tag-and-burmese-punctuation-aware",
        chunkEdgeFadeMs: 15,
        mode: expressiveChunkCount > 0 ? "voxcpm2-tagged-expressive-cloning" : "voxcpm2-pure-cloning",
        baseEmotion,
        styleIntensity,
        expressiveChunkCount,
        cloneMode: input.cloneMode || "high_fidelity",
        cloneStrength: resolveCloneStrength(input),
        denoiseReference: input.denoiseReference ?? false,
        normalizeText: input.normalizeText ?? true,
        referenceTranscriptUsed: false,
        paceGuidance: speedGuidanceText(input.speed) || "reference-native",
        chunkedGeneration: taggedChunks.length > 1,
        chunkCount: taggedChunks.length,
        resumedChunks,
        chunkMaxCharacters: REMOTE_TTS_CHUNK_CHARACTERS,
        chunkHardMaxCharacters: REMOTE_TTS_SENTENCE_MAX_CHARACTERS,
        deterministicChunks: isLocal,
        consistencySeed: isLocal ? consistencySeed : 0,
        consistencySelection: useDirectApi ? "emotion-aware-pace-pitch-f0-and-rms" : "emotion-aware-pace-and-rms",
        chunkLoudnessMatched: true,
        originalCharacters: input.script.length,
        timeoutMs: getHFRequestTimeout(),
        inferenceTimeoutMs: getHFInferenceTimeout()
      }
    };
  } catch (error) {
    await appendGenerationLog("generation_failed", {
      jobId: input.jobId,
      chunks: taggedChunks.length,
      checkpointSavedAt: checkpointDir,
      error: diagnosticError(error),
      publicMessage: normalizeVoxCPM2Error(error)
    });
    throw error;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }

  if (!result) throw new Error("VoxCPM2 generation completed without a local audio result.");
  return result;
}

// --- Single-Chunk Regenerate (with Emotion/Vocalization override + 5-Take History) ---
const INLINE_CHUNK_PAUSE_REGEX = /\[pause(?:\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?\]/gi;

interface InlinePauseSegment {
  text: string;
  pauseAfterMs: number;
}

function parseInlinePauseSegments(inputText: string): {
  hasInlinePause: boolean;
  leadingPauseMs: number;
  segments: InlinePauseSegment[];
  spokenOnlyText: string;
} {
  INLINE_CHUNK_PAUSE_REGEX.lastIndex = 0;
  let hasInlinePause = false;
  let leadingPauseMs = 0;
  const segments: InlinePauseSegment[] = [];

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_CHUNK_PAUSE_REGEX.exec(inputText)) !== null) {
    hasInlinePause = true;
    const before = inputText.slice(lastIndex, match.index).trim();
    if (before) {
      segments.push({ text: before, pauseAfterMs: 0 });
    }

    const rawAmount = match[1] ? Number(match[1]) : 0.6;
    const unit = (match[2] || "s").toLowerCase();
    const pauseMs = Math.round(
      Math.min(5000, Math.max(100, Number.isFinite(rawAmount) ? (unit === "ms" ? rawAmount : rawAmount * 1000) : 600))
    );

    if (segments.length === 0) {
      leadingPauseMs = Math.min(5000, leadingPauseMs + pauseMs);
    } else {
      const prev = segments[segments.length - 1];
      prev.pauseAfterMs = Math.min(5000, prev.pauseAfterMs + pauseMs);
    }

    lastIndex = match.index + match[0].length;
  }

  const tail = inputText.slice(lastIndex).trim();
  if (tail) {
    segments.push({ text: tail, pauseAfterMs: 0 });
  }

  return {
    hasInlinePause,
    leadingPauseMs,
    segments,
    spokenOnlyText: segments.map((item) => item.text).join(" ").trim()
  };
}

function parseWavPcmLayout(wav: Buffer) {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Invalid WAV buffer for inline pause stitching.");
  }
  let channels = 1;
  let sampleRate = 48_000;
  let bitsPerSample = 24;
  let dataOffset = -1;
  let dataLength = 0;
  let pos = 12;

  while (pos + 8 <= wav.length) {
    const chunkId = wav.toString("ascii", pos, pos + 4);
    const chunkSize = wav.readUInt32LE(pos + 4);
    const bodyStart = pos + 8;
    if (chunkId === "fmt " && bodyStart + 16 <= wav.length) {
      channels = wav.readUInt16LE(bodyStart + 2) || 1;
      sampleRate = wav.readUInt32LE(bodyStart + 4) || 48_000;
      bitsPerSample = wav.readUInt16LE(bodyStart + 14) || 24;
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataLength = Math.min(chunkSize, wav.length - bodyStart);
      break;
    }
    pos = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataLength <= 0) {
    throw new Error("Missing PCM data chunk for inline pause stitching.");
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const alignedLength = dataLength - (dataLength % blockAlign);
  return {
    channels,
    sampleRate,
    bitsPerSample,
    bytesPerSample,
    blockAlign,
    pcm: Buffer.from(wav.subarray(dataOffset, dataOffset + alignedLength))
  };
}

function applyShortEdgeFade(pcm: Buffer, sampleRate: number, channels: number, bitsPerSample: number) {
  if (bitsPerSample !== 24 && bitsPerSample !== 16) return;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const totalFrames = Math.floor(pcm.length / blockAlign);
  const fadeFrames = Math.min(Math.floor(sampleRate * 0.008), Math.floor(totalFrames / 4));
  if (fadeFrames <= 1) return;

  const scaleFrame = (frameIdx: number, gain: number) => {
    for (let ch = 0; ch < channels; ch += 1) {
      const offset = frameIdx * blockAlign + ch * bytesPerSample;
      if (bitsPerSample === 24) {
        let val = pcm[offset] | (pcm[offset + 1] << 8) | (pcm[offset + 2] << 16);
        if (val & 0x800000) val |= ~0xffffff;
        const next = Math.max(-8_388_608, Math.min(8_388_607, Math.round(val * gain)));
        pcm[offset] = next & 0xff;
        pcm[offset + 1] = (next >> 8) & 0xff;
        pcm[offset + 2] = (next >> 16) & 0xff;
      } else {
        const val = pcm.readInt16LE(offset);
        const next = Math.max(-32_768, Math.min(32_767, Math.round(val * gain)));
        pcm.writeInt16LE(next, offset);
      }
    }
  };

  for (let i = 0; i < fadeFrames; i += 1) {
    const gain = i / fadeFrames;
    scaleFrame(i, gain);
    scaleFrame(totalFrames - 1 - i, gain);
  }
}

function concatPcmWavBuffersWithPauses(wavBuffers: Buffer[], pausesAfterMs: number[], leadingPauseMs = 0): Buffer {
  const layouts = wavBuffers.map(parseWavPcmLayout);
  const { channels, sampleRate, bitsPerSample, blockAlign } = layouts[0];
  const makeSilence = (ms: number) => {
    if (!ms || ms <= 0) return Buffer.alloc(0);
    const frames = Math.round((ms / 1000) * sampleRate);
    return Buffer.alloc(frames * blockAlign);
  };

  const parts: Buffer[] = [];
  if (leadingPauseMs > 0) {
    parts.push(makeSilence(leadingPauseMs));
  }

  for (let i = 0; i < layouts.length; i += 1) {
    const pcm = layouts[i].pcm;
    applyShortEdgeFade(pcm, sampleRate, channels, bitsPerSample);
    parts.push(pcm);
    const pauseMs = pausesAfterMs[i] ?? 0;
    if (pauseMs > 0) {
      parts.push(makeSilence(pauseMs));
    }
  }

  const combinedPcm = Buffer.concat(parts);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + combinedPcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(combinedPcm.length, 40);
  return Buffer.concat([header, combinedPcm]);
}

export async function regenerateSingleJobChunk(
  jobId: string,
  chunkIndex: number,
  options: {
    text?: string;
    emotion?: VoiceEmotion;
    vocalizations?: VoiceVocalization[];
    seedOffset?: number;
  } = {}
): Promise<{ manifest: JobChunkManifest; updatedChunk: SavedChunkEntry }> {
  const manifest = await readJobChunkManifest(jobId);
  if (!manifest) {
    throw new RemoteProviderError("Missing chunk bundle", {
      publicMessage: "Chunk editing is only available for newly generated jobs."
    });
  }

  const target = manifest.chunks[chunkIndex];
  if (!target) {
    throw new RemoteProviderError("Invalid chunk index", {
      publicMessage: `Segment #${chunkIndex + 1} does not exist.`
    });
  }

  const chunkText = (options.text !== undefined ? options.text : target.text).trim();
  if (!chunkText) {
    throw new RemoteProviderError("Empty chunk text", {
      publicMessage: "Segment text cannot be empty."
    });
  }

  const chunkEmotion = options.emotion !== undefined ? normalizeVoiceEmotion(options.emotion) : target.emotion;
  const chunkVocalizations = options.vocalizations !== undefined ? options.vocalizations : target.vocalizations;
  
  const rawBaseUrl = await getVoxCPM2BaseUrl();
  const isLocal = await isLocalVoxCPM2Endpoint();
  const baseUrl = isLocal ? toFastLocalBaseUrl(rawBaseUrl) : rawBaseUrl;
  const hfToken = !isLocal && isHuggingFaceHost(baseUrl) ? (await getHFToken()) || undefined : undefined;
  const useDirectApi = isLocal ? await supportsLocalDirectApi(baseUrl) : false;

  const refDataUrl = await readJobReferenceDataUrl(manifest);
  const referenceAudio: ReferenceAudioPayload | undefined = refDataUrl
    ? {
        dataUrl: refDataUrl,
        filename: manifest.referenceFilename || "reference.wav",
        mimeType: manifest.referenceMimeType || "audio/wav",
        size: refDataUrl.length
      }
    : undefined;

  if (!referenceAudio && !manifest.voiceDescription?.trim()) {
    throw new RemoteProviderError("Missing saved reference audio", {
      publicMessage: "Saved reference audio for this job is unavailable."
    });
  }

  const maxExistingId = Math.max(target.takes, ...target.takeHistory.map((item) => item.id));
  const nextTakeId = maxExistingId + 1;
  const seedJump = Math.max(1, options.seedOffset ?? 1);
  const nextSeed = alternateTakeSeed(manifest.consistencySeed, nextTakeId + seedJump - 1);

  const synthCtx: ChunkSynthContext = {
    emotion: chunkEmotion,
    styleIntensity: manifest.styleIntensity,
    speed: manifest.speed,
    vocalizations: chunkVocalizations,
    trailingVocalizations: target.trailingVocalizations,
    voiceDescription: manifest.voiceDescription,
    cloneMode: manifest.cloneMode,
    cloneStrength: manifest.cloneStrength,
    normalizeText: manifest.normalizeText,
    denoiseReference: manifest.denoiseReference,
    inferenceTimesteps: manifest.inferenceTimesteps,
    referenceAudio
  };

  const parsedInline = parseInlinePauseSegments(chunkText);
  if (parsedInline.hasInlinePause && parsedInline.segments.length === 0) {
    throw new RemoteProviderError("Pause-only chunk text", {
      publicMessage: "Segment must include spoken text in addition to [pause ...] tags."
    });
  }
  const subSegments = parsedInline.hasInlinePause
    ? parsedInline.segments
    : [{ text: chunkText, pauseAfterMs: 0 }];
  const spokenTextForStats = stripInlineEmotionTags(parsedInline.hasInlinePause ? parsedInline.spokenOnlyText : chunkText);

  let converted: PcmWavConversionResult;
  let medianF0Hz = 0;

  if (useDirectApi) {
    const refId = referenceAudio ? await uploadReferenceDirect(baseUrl, referenceAudio) : undefined;
    const subResults: PcmWavConversionResult[] = [];
    const subF0s: number[] = [];
    for (let subIdx = 0; subIdx < subSegments.length; subIdx += 1) {
      const subSeed = nextSeed > 0 ? nextSeed + subIdx : 0;
      const subCtx: ChunkSynthContext = {
        ...synthCtx,
        vocalizations: subIdx === 0 ? synthCtx.vocalizations : [],
        trailingVocalizations: subIdx === subSegments.length - 1 ? synthCtx.trailingVocalizations : []
      };
      const directResult = await generateChunkDirect(baseUrl, subCtx, refId, subSegments[subIdx].text, subSeed);
      subResults.push(await convertRemoteAudioToPcm24Wav(directResult.audioBytes));
      if (directResult.medianF0Hz > 0) subF0s.push(directResult.medianF0Hz);
    }
    if (subResults.length === 1 && parsedInline.leadingPauseMs === 0 && subSegments[0].pauseAfterMs === 0) {
      converted = subResults[0];
      medianF0Hz = subF0s[0] ?? 0;
    } else {
      const stitchedWav = concatPcmWavBuffersWithPauses(
        subResults.map((item) => item.wav),
        subSegments.map((item) => item.pauseAfterMs),
        parsedInline.leadingPauseMs
      );
      converted = { ...subResults[0], wav: stitchedWav };
      medianF0Hz = subF0s.length > 0 ? subF0s.reduce((a, b) => a + b, 0) / subF0s.length : 0;
    }
  } else {
    const uploadedPath = referenceAudio ? await uploadReferenceAudioGradio(baseUrl, referenceAudio, hfToken) : undefined;
    const subResults: PcmWavConversionResult[] = [];
    for (let subIdx = 0; subIdx < subSegments.length; subIdx += 1) {
      const subSeed = nextSeed > 0 ? nextSeed + subIdx : 0;
      const subCtx: ChunkSynthContext = {
        ...synthCtx,
        vocalizations: subIdx === 0 ? synthCtx.vocalizations : [],
        trailingVocalizations: subIdx === subSegments.length - 1 ? synthCtx.trailingVocalizations : []
      };
      const submission = await submitVoxCPM2Generation(
        baseUrl,
        subCtx,
        uploadedPath,
        subSegments[subIdx].text,
        isLocal,
        subSeed,
        hfToken
      );
      const remoteAudioUrl = await fetchVoxCPM2Result(
        baseUrl,
        submission.eventId,
        jobId,
        chunkIndex,
        manifest.chunks.length,
        hfToken
      );
      const audio = await downloadRemoteAudio(remoteAudioUrl, hfToken);
      subResults.push(await convertRemoteAudioToPcm24Wav(audio));
    }
    if (subResults.length === 1 && parsedInline.leadingPauseMs === 0 && subSegments[0].pauseAfterMs === 0) {
      converted = subResults[0];
    } else {
      const stitchedWav = concatPcmWavBuffersWithPauses(
        subResults.map((item) => item.wav),
        subSegments.map((item) => item.pauseAfterMs),
        parsedInline.leadingPauseMs
      );
      converted = { ...subResults[0], wav: stitchedWav };
    }
  }

  const newTakeFile = buildChunkTakeFilename(chunkIndex, nextTakeId);
  const targetWavPath = resolveJobChunkWavPath(jobId, newTakeFile);
  const tmpChunkPath = `${targetWavPath}.tmp`;
  await fs.writeFile(tmpChunkPath, converted.wav);
  await fs.rename(tmpChunkPath, targetWavPath);

  const stats = takeStats(spokenTextForStats, converted.wav, medianF0Hz);
  const newTakeEntry: ChunkTakeEntry = {
    id: nextTakeId,
    file: newTakeFile,
    text: chunkText,
    emotion: chunkEmotion,
    vocalizations: chunkVocalizations,
    trailingVocalizations: target.trailingVocalizations,
    seed: nextSeed,
    seconds: Number(stats.seconds.toFixed(3)),
    charsPerSecond: Number(stats.charsPerSecond.toFixed(2)),
    medianF0Hz: Number((stats.medianF0Hz || 0).toFixed(1)),
    activeRmsDbfs: Number(stats.activeRmsDbfs.toFixed(2)),
    createdAt: new Date().toISOString()
  };

  const withAddedTake: SavedChunkEntry = {
    ...target,
    takes: nextTakeId,
    takeHistory: [...target.takeHistory, newTakeEntry]
  };
  const activated = applyActiveTakeToChunk(withAddedTake, nextTakeId) ?? withAddedTake;
  const pruned = await pruneChunkTakeHistory(jobId, activated);
  manifest.chunks[chunkIndex] = pruned;

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "delights-remerge-"));
  try {
    const allChunkPaths = manifest.chunks.map((entry) => resolveJobChunkWavPath(jobId, entry.file));
    const projectDir = findProjectDirSync(jobId);
    if (!projectDir) throw new Error("Project folder not found for job.");
    const masterPath = safePathInside(projectDir, manifest.audioFile);
    const mastered = await masterAndMergeChunks(
      allChunkPaths,
      manifest.chunks,
      masterPath,
      jobId,
      workDir,
      manifest.loudnessTarget ?? "raw"
    );
    for (let i = 0; i < manifest.chunks.length; i += 1) {
      manifest.chunks[i].masteredSeconds = Number((mastered.masteredDurations[i] ?? manifest.chunks[i].seconds).toFixed(3));
      manifest.chunks[i].actualPauseAfterMs = mastered.interChunkPauses[i] ?? 0;
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }

  await writeJobChunkManifest(manifest);
  await appendGenerationLog("chunk_regenerated", {
    jobId,
    chunk: chunkIndex + 1,
    chunks: manifest.chunks.length,
    takeId: nextTakeId,
    emotion: chunkEmotion,
    seed: nextSeed,
    seconds: pruned.seconds,
    charsPerSecond: pruned.charsPerSecond,
    medianF0Hz: pruned.medianF0Hz
  });

  return { manifest, updatedChunk: pruned };
}

// --- Instant Take Switcher / Undo ---
export async function switchJobChunkTake(
  jobId: string,
  chunkIndex: number,
  takeId: number
): Promise<{ manifest: JobChunkManifest; updatedChunk: SavedChunkEntry }> {
  const manifest = await readJobChunkManifest(jobId);
  if (!manifest) {
    throw new RemoteProviderError("Missing chunk bundle", {
      publicMessage: "Chunk editing is only available for newly generated jobs."
    });
  }

  const target = manifest.chunks[chunkIndex];
  if (!target) {
    throw new RemoteProviderError("Invalid chunk index", {
      publicMessage: `Segment #${chunkIndex + 1} does not exist.`
    });
  }

  const switched = applyActiveTakeToChunk(target, takeId);
  if (!switched) {
    throw new RemoteProviderError("Take not found", {
      publicMessage: `Take #${takeId} is no longer available for segment #${chunkIndex + 1}.`
    });
  }

  await fs.access(resolveJobChunkWavPath(jobId, switched.file));
  manifest.chunks[chunkIndex] = switched;

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "delights-switch-"));
  try {
    const allChunkPaths = manifest.chunks.map((entry) => resolveJobChunkWavPath(jobId, entry.file));
    const projectDir = findProjectDirSync(jobId);
    if (!projectDir) throw new Error("Project folder not found for job.");
    const masterPath = safePathInside(projectDir, manifest.audioFile);
    const mastered = await masterAndMergeChunks(
      allChunkPaths,
      manifest.chunks,
      masterPath,
      jobId,
      workDir,
      manifest.loudnessTarget ?? "raw"
    );
    for (let i = 0; i < manifest.chunks.length; i += 1) {
      manifest.chunks[i].masteredSeconds = Number((mastered.masteredDurations[i] ?? manifest.chunks[i].seconds).toFixed(3));
      manifest.chunks[i].actualPauseAfterMs = mastered.interChunkPauses[i] ?? 0;
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }

  await writeJobChunkManifest(manifest);
  await appendGenerationLog("chunk_take_switched", {
    jobId,
    chunk: chunkIndex + 1,
    takeId,
    emotion: switched.emotion
  });

  return { manifest, updatedChunk: switched };
}

// --- Instant Per-Chunk Speed Adjustment (pitch-preserving WSOLA, zero GPU re-inference) ---
export async function updateJobChunkSpeed(
  jobId: string,
  chunkIndex: number,
  speed: number
): Promise<{ manifest: JobChunkManifest; updatedChunk: SavedChunkEntry }> {
  const manifest = await readJobChunkManifest(jobId);
  if (!manifest) {
    throw new RemoteProviderError("Missing chunk bundle", {
      publicMessage: "Chunk editing is only available for newly generated jobs."
    });
  }

  const target = manifest.chunks[chunkIndex];
  if (!target) {
    throw new RemoteProviderError("Invalid chunk index", {
      publicMessage: `Segment #${chunkIndex + 1} does not exist.`
    });
  }

  const nextSpeed = clampChunkSpeed(speed);
  await fs.access(resolveJobChunkWavPath(jobId, target.file));
  const updated = applySpeedToChunk(target, nextSpeed);
  manifest.chunks[chunkIndex] = updated;

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "delights-speed-"));
  try {
    const allChunkPaths = manifest.chunks.map((entry) => resolveJobChunkWavPath(jobId, entry.file));
    const projectDir = findProjectDirSync(jobId);
    if (!projectDir) throw new Error("Project folder not found for job.");
    const masterPath = safePathInside(projectDir, manifest.audioFile);
    const mastered = await masterAndMergeChunks(
      allChunkPaths,
      manifest.chunks,
      masterPath,
      jobId,
      workDir,
      manifest.loudnessTarget ?? "raw"
    );
    for (let i = 0; i < manifest.chunks.length; i += 1) {
      manifest.chunks[i].masteredSeconds = Number((mastered.masteredDurations[i] ?? manifest.chunks[i].seconds).toFixed(3));
      manifest.chunks[i].actualPauseAfterMs = mastered.interChunkPauses[i] ?? 0;
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }

  await writeJobChunkManifest(manifest);
  await appendGenerationLog("chunk_speed_updated", {
    jobId,
    chunk: chunkIndex + 1,
    speed: nextSpeed.toFixed(2),
    seconds: updated.seconds,
    charsPerSecond: updated.charsPerSecond
  });

  return { manifest, updatedChunk: updated };
}

export const voxcpm2Provider: TTSProvider = {
  id: "voxcpm2",
  name: "VoxCPM2",
  async generate(input) {
    try {
      return await generateRemote(input);
    } catch (error) {
      throw new RemoteProviderError("VoxCPM2 remote inference failed", {
        publicMessage: normalizeVoxCPM2Error(error)
      });
    }
  }
};

export async function updateJobChunkPause(
  jobId: string,
  chunkIndex: number,
  pauseAfterMs: number | null
): Promise<{ manifest: JobChunkManifest; updatedChunk: SavedChunkEntry }> {
  const manifest = await readJobChunkManifest(jobId);
  if (!manifest || !manifest.chunks[chunkIndex]) {
    throw new RemoteProviderError("Chunk manifest missing", {
      publicMessage: "Saved segment data was not found for this job."
    });
  }

  const target = manifest.chunks[chunkIndex];
  const nextPause =
    typeof pauseAfterMs === "number" && Number.isFinite(pauseAfterMs) && pauseAfterMs > 0
      ? Math.round(Math.min(5000, Math.max(100, pauseAfterMs)))
      : undefined;

  manifest.chunks[chunkIndex] = {
    ...target,
    pauseAfterMs: nextPause
  };

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "delights-pause-"));
  try {
    const allChunkPaths = manifest.chunks.map((entry) => resolveJobChunkWavPath(jobId, entry.file));
    const projectDir = findProjectDirSync(jobId);
    if (!projectDir) throw new Error("Project folder not found for job.");
    const masterPath = safePathInside(projectDir, manifest.audioFile);
    const mastered = await masterAndMergeChunks(
      allChunkPaths,
      manifest.chunks,
      masterPath,
      jobId,
      workDir,
      manifest.loudnessTarget ?? "raw"
    );
    for (let i = 0; i < manifest.chunks.length; i += 1) {
      manifest.chunks[i].masteredSeconds = Number(
        (mastered.masteredDurations[i] ?? manifest.chunks[i].seconds).toFixed(3)
      );
      manifest.chunks[i].actualPauseAfterMs = mastered.interChunkPauses[i] ?? 0;
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }

  manifest.updatedAt = new Date().toISOString();
  await writeJobChunkManifest(manifest);
  await appendGenerationLog("chunk_pause_updated", {
    jobId,
    chunk: chunkIndex + 1,
    pauseAfterMs: nextPause ?? 0
  });

  return {
    manifest,
    updatedChunk: manifest.chunks[chunkIndex]
  };
}
