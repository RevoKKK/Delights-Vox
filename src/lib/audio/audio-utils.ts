import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { once } from "node:events";
import decodeMp3 from "@audio/decode-mp3";
import type { LoudnessTarget, OutputFormat } from "../types";

const PCM_AUDIO_FORMAT = 1;
const MASTER_SAMPLE_RATE = 48_000;
const MASTER_CHANNELS = 1;
const MASTER_BITS_PER_SAMPLE = 24;

export const MIN_CHUNK_SPEED = 0.8;
export const MAX_CHUNK_SPEED = 1.25;

interface ParsedWav {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  data: Buffer;
}

interface ParsedWavFile extends Omit<ParsedWav, "data"> {
  filePath: string;
  dataStart: number;
  dataSize: number;
}

export interface PcmWavConversionResult {
  wav: Buffer;
  remoteFormat: OutputFormat;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

export function clampChunkSpeed(speed: number | undefined): number {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return 1;
  const clamped = Math.min(MAX_CHUNK_SPEED, Math.max(MIN_CHUNK_SPEED, speed));
  return Math.round(clamped * 100) / 100;
}

async function readExact(
  handle: FileHandle,
  length: number,
  position: number,
) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead !== length) {
    throw new Error("Invalid WAV file.");
  }

  return buffer;
}

async function parsePcmWavFile(filePath: string): Promise<ParsedWavFile> {
  const handle = await fs.open(filePath, "r");

  try {
    const header = await readExact(handle, 12, 0);
    if (
      header.toString("ascii", 0, 4) !== "RIFF" ||
      header.toString("ascii", 8, 12) !== "WAVE"
    ) {
      throw new Error("Invalid WAV file.");
    }

    const stat = await handle.stat();
    let position = 12;
    let fmt: Omit<ParsedWav, "data"> | undefined;
    let dataStart: number | undefined;
    let dataSize: number | undefined;

    while (position + 8 <= stat.size) {
      const chunkHeader = await readExact(handle, 8, position);
      const chunkId = chunkHeader.toString("ascii", 0, 4);
      const chunkSize = chunkHeader.readUInt32LE(4);
      const chunkDataStart = position + 8;

      if (chunkId === "fmt ") {
        if (chunkSize < 16) {
          throw new Error("Invalid WAV format chunk.");
        }

        const format = await readExact(handle, 16, chunkDataStart);
        fmt = {
          audioFormat: format.readUInt16LE(0),
          channels: format.readUInt16LE(2),
          sampleRate: format.readUInt32LE(4),
          byteRate: format.readUInt32LE(8),
          blockAlign: format.readUInt16LE(12),
          bitsPerSample: format.readUInt16LE(14),
        };
      }

      if (chunkId === "data") {
        dataStart = chunkDataStart;
        dataSize = chunkSize;
      }

      if (fmt && dataStart !== undefined && dataSize !== undefined) {
        break;
      }

      position = chunkDataStart + chunkSize + (chunkSize % 2);
    }

    if (!fmt || dataStart === undefined || dataSize === undefined) {
      throw new Error("WAV file is missing audio data.");
    }

    if (fmt.audioFormat !== PCM_AUDIO_FORMAT) {
      throw new Error("Only PCM WAV audio is supported.");
    }

    return {
      ...fmt,
      filePath,
      dataStart,
      dataSize,
    };
  } finally {
    await handle.close();
  }
}

function parsePcmWavBuffer(buffer: Buffer): ParsedWav {
  if (
    buffer.length < 12 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Invalid WAV file.");
  }

  let position = 12;
  let fmt: Omit<ParsedWav, "data"> | undefined;
  let data: Buffer | undefined;

  while (position + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", position, position + 4);
    const chunkSize = buffer.readUInt32LE(position + 4);
    const chunkDataStart = position + 8;
    const chunkDataEnd = chunkDataStart + chunkSize;

    if (chunkDataEnd > buffer.length) {
      throw new Error("Invalid WAV chunk size.");
    }

    if (chunkId === "fmt ") {
      if (chunkSize < 16) {
        throw new Error("Invalid WAV format chunk.");
      }

      fmt = {
        audioFormat: buffer.readUInt16LE(chunkDataStart),
        channels: buffer.readUInt16LE(chunkDataStart + 2),
        sampleRate: buffer.readUInt32LE(chunkDataStart + 4),
        byteRate: buffer.readUInt32LE(chunkDataStart + 8),
        blockAlign: buffer.readUInt16LE(chunkDataStart + 12),
        bitsPerSample: buffer.readUInt16LE(chunkDataStart + 14),
      };
    }

    if (chunkId === "data") {
      data = buffer.subarray(chunkDataStart, chunkDataEnd);
    }

    if (fmt && data) {
      break;
    }

    position = chunkDataEnd + (chunkSize % 2);
  }

  if (!fmt || !data) {
    throw new Error("WAV file is missing audio data.");
  }

  if (fmt.audioFormat !== PCM_AUDIO_FORMAT) {
    throw new Error("Only PCM WAV audio is supported.");
  }

  return { ...fmt, data };
}

function createPcmWavHeader(
  wav: Omit<ParsedWav, "data">,
  dataSize: number,
) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(wav.audioFormat, 20);
  header.writeUInt16LE(wav.channels, 22);
  header.writeUInt32LE(wav.sampleRate, 24);
  header.writeUInt32LE(wav.byteRate, 28);
  header.writeUInt16LE(wav.blockAlign, 32);
  header.writeUInt16LE(wav.bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return header;
}

function writePart(stream: ReturnType<typeof createWriteStream>, part: Buffer) {
  if (!stream.write(part)) {
    return once(stream, "drain").then(() => undefined);
  }

  return Promise.resolve();
}

export function detectAudioBufferFormat(bytes: Uint8Array): OutputFormat {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WAVE"
  ) {
    return "wav";
  }

  if (
    (buffer.length >= 3 && buffer.toString("ascii", 0, 3) === "ID3") ||
    (buffer.length >= 2 &&
      buffer[0] === 0xff &&
      (buffer[1] & 0xe0) === 0xe0)
  ) {
    return "mp3";
  }

  throw new Error("Unsupported remote audio response.");
}

export async function detectAudioFileFormat(
  filePath: string,
): Promise<OutputFormat> {
  const handle = await fs.open(filePath, "r");

  try {
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return detectAudioBufferFormat(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function decodePcmSample(
  data: Buffer,
  position: number,
  bitsPerSample: number,
) {
  if (bitsPerSample === 16) {
    return data.readInt16LE(position) / 0x8000;
  }

  if (bitsPerSample === 24) {
    return data.readIntLE(position, 3) / 0x800000;
  }

  if (bitsPerSample === 32) {
    return data.readInt32LE(position) / 0x80000000;
  }

  throw new Error(`Unsupported PCM WAV bit depth: ${bitsPerSample}.`);
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number) {
  if (fromRate === toRate || input.length === 0) return input;
  const outputLength = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const output = new Float32Array(outputLength);
  const ratio = fromRate / toRate;

  for (let i = 0; i < outputLength; i += 1) {
    const pos = i * ratio;
    const left = Math.floor(pos);
    const right = Math.min(input.length - 1, left + 1);
    const frac = pos - left;
    output[i] = input[left] * (1 - frac) + input[right] * frac;
  }
  return output;
}

function pcmWavToChannelData(wav: ParsedWav) {
  const bytesPerSample = wav.bitsPerSample / 8;
  if (!Number.isInteger(bytesPerSample) || wav.blockAlign <= 0) {
    throw new Error("Invalid PCM WAV block alignment.");
  }

  const sampleCount = Math.floor(wav.data.length / wav.blockAlign);
  const channels = Array.from(
    { length: wav.channels },
    () => new Float32Array(sampleCount),
  );

  for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
    for (let channelIndex = 0; channelIndex < wav.channels; channelIndex += 1) {
      channels[channelIndex][sampleIndex] = decodePcmSample(
        wav.data,
        sampleIndex * wav.blockAlign + channelIndex * bytesPerSample,
        wav.bitsPerSample,
      );
    }
  }

  if (wav.sampleRate !== MASTER_SAMPLE_RATE) {
    return channels.map((ch) => resampleLinear(ch, wav.sampleRate, MASTER_SAMPLE_RATE));
  }

  return channels;
}

export function encodePcm24Wav(
  channelData: Float32Array[],
  sampleRate: number,
) {
  const normalizedChannels =
    sampleRate === MASTER_SAMPLE_RATE
      ? channelData
      : channelData.map((ch) => resampleLinear(ch, sampleRate, MASTER_SAMPLE_RATE));

  if (!normalizedChannels.length || normalizedChannels.some((channel) => channel.length === 0)) {
    throw new Error("Remote audio must contain at least one non-empty channel.");
  }

  const sampleCount = Math.min(...normalizedChannels.map((channel) => channel.length));
  const bytesPerSample = MASTER_BITS_PER_SAMPLE / 8;
  const blockAlign = MASTER_CHANNELS * bytesPerSample;
  const byteRate = MASTER_SAMPLE_RATE * blockAlign;
  const pcmData = Buffer.alloc(sampleCount * blockAlign);

  for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
    const mixedSample =
      normalizedChannels.reduce((sum, channel) => sum + channel[sampleIndex], 0) /
      normalizedChannels.length;
    const finiteSample = Number.isFinite(mixedSample) ? mixedSample : 0;
    const sample = Math.max(-1, Math.min(1, finiteSample));
    const integerSample =
      sample < 0
        ? Math.round(sample * 0x800000)
        : Math.round(sample * 0x7fffff);
    pcmData.writeIntLE(integerSample, sampleIndex * blockAlign, bytesPerSample);
  }

  const format: Omit<ParsedWav, "data"> = {
    audioFormat: PCM_AUDIO_FORMAT,
    channels: MASTER_CHANNELS,
    sampleRate: MASTER_SAMPLE_RATE,
    byteRate,
    blockAlign,
    bitsPerSample: MASTER_BITS_PER_SAMPLE,
  };

  return Buffer.concat([createPcmWavHeader(format, pcmData.length), pcmData]);
}

export async function convertRemoteAudioToPcm24Wav(
  bytes: Buffer,
): Promise<PcmWavConversionResult> {
  const remoteFormat = detectAudioBufferFormat(bytes);
  const decoded =
    remoteFormat === "mp3"
      ? await decodeMp3(bytes)
      : {
          channelData: pcmWavToChannelData(parsePcmWavBuffer(bytes)),
          sampleRate: MASTER_SAMPLE_RATE,
        };
  const { channelData, sampleRate } = decoded;

  const wav = encodePcm24Wav(channelData, sampleRate);
  validatePcm24MasterBuffer(wav);

  return {
    wav,
    remoteFormat,
    sampleRate: MASTER_SAMPLE_RATE,
    channels: MASTER_CHANNELS,
    bitsPerSample: MASTER_BITS_PER_SAMPLE,
  };
}

export function pcm24DurationSeconds(buffer: Buffer) {
  const wav = parsePcmWavBuffer(buffer);
  return wav.byteRate > 0 ? wav.data.length / wav.byteRate : 0;
}

export function validatePcm24MasterBuffer(buffer: Buffer) {
  const wav = parsePcmWavBuffer(buffer);

  if (
    wav.audioFormat !== PCM_AUDIO_FORMAT ||
    wav.sampleRate !== MASTER_SAMPLE_RATE ||
    wav.channels !== MASTER_CHANNELS ||
    wav.bitsPerSample !== MASTER_BITS_PER_SAMPLE
  ) {
    throw new Error("Generated WAV chunk does not match the PCM master format.");
  }
}

export function getPunctuationAwarePauseMilliseconds(scriptChunk: string) {
  const trimmed = scriptChunk.trim();

  // Burmese narration breathing cadence: full stop slightly wider than comma/clause.
  if (/[။.!?]$/u.test(trimmed)) {
    return 320;
  }

  if (/[၊,;:]$/u.test(trimmed)) {
    return 180;
  }

  return 120;
}

const INT24_MAX = 0x7fffff;
const INT24_MIN = -0x800000;
const MASTER_PEAK_TARGET_DBFS = -1;
const MASTER_FADE_MILLISECONDS = 6;
const CHUNK_EDGE_FADE_MILLISECONDS = 15;
const MASTER_MAX_GAIN = 6;
const MASTER_MAX_DATA_BYTES = 512 * 1024 * 1024;

const SILENCE_THRESHOLD_RATIO = 0.015;
const SILENCE_GUARD_MILLISECONDS = 25;
const CHUNK_LEVEL_MAX_ADJUSTMENT_DB = 3.5;

export interface PcmChunkMetrics {
  durationSeconds: number;
  activeRmsDbfs: number;
  peakDbfs: number;
  activeRatio: number;
  clippedRatio: number;
}

function dbfs(amplitude: number) {
  return amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity;
}

export function measurePcm24Chunk(buffer: Buffer): PcmChunkMetrics {
  const wav = parsePcmWavBuffer(buffer);
  if (wav.sampleRate !== MASTER_SAMPLE_RATE || wav.channels !== 1 || wav.bitsPerSample !== 24) {
    throw new Error("Generated WAV chunk does not match the PCM master format.");
  }

  const sampleCount = Math.floor(wav.data.length / 3);
  if (sampleCount === 0) {
    return { durationSeconds: 0, activeRmsDbfs: -Infinity, peakDbfs: -Infinity, activeRatio: 0, clippedRatio: 0 };
  }

  const CLIP_THRESHOLD = 0.992;
  let peak = 0;
  let clippedSamples = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const absSample = Math.abs(wav.data.readIntLE(index * 3, 3)) / INT24_MAX;
    if (absSample > peak) peak = absSample;
    if (absSample >= CLIP_THRESHOLD) clippedSamples += 1;
  }

  const activeThreshold = Math.max(peak * SILENCE_THRESHOLD_RATIO, Math.pow(10, -60 / 20));
  let activeSamples = 0;
  let squareSum = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = wav.data.readIntLE(index * 3, 3) / INT24_MAX;
    if (Math.abs(sample) < activeThreshold) continue;
    squareSum += sample * sample;
    activeSamples += 1;
  }

  const activeRms = activeSamples > 0 ? Math.sqrt(squareSum / activeSamples) : 0;
  return {
    durationSeconds: wav.data.length / wav.byteRate,
    activeRmsDbfs: dbfs(activeRms),
    peakDbfs: dbfs(peak),
    activeRatio: activeSamples / sampleCount,
    clippedRatio: clippedSamples / sampleCount,
  };
}
/**
 * Pitch-preserving WSOLA (Waveform Similarity Overlap-Add) time-stretch for 24-bit 48kHz mono PCM WAV.
 * speed > 1 speeds up speech (shorter duration); speed < 1 slows down speech (longer duration).
 * Non-destructive: callers apply this to temporary copies or preview responses while keeping raw takes intact.
 */
export function timeStretchPcm24WavBuffer(buffer: Buffer, speed: number): Buffer {
  const clampedSpeed = clampChunkSpeed(speed);
  if (Math.abs(clampedSpeed - 1) < 0.005) return buffer;

  const wav = parsePcmWavBuffer(buffer);
  if (wav.sampleRate !== MASTER_SAMPLE_RATE || wav.channels !== 1 || wav.bitsPerSample !== 24) {
    throw new Error("Generated WAV chunk does not match the PCM master format.");
  }

  const sampleCount = Math.floor(wav.data.length / 3);
  const winLen = Math.max(256, Math.round((wav.sampleRate * 0.03) / 2) * 2); // 30ms even window (1440 @ 48kHz)
  const hopS = winLen / 2; // 50% overlap (exact Hann COLA)
  const searchRadius = Math.round(wav.sampleRate * 0.012); // +/-12ms pitch-period search
  if (sampleCount < winLen + hopS) return buffer;

  const input = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    input[i] = wav.data.readIntLE(i * 3, 3) / 0x800000;
  }

  const hann = new Float32Array(winLen);
  for (let i = 0; i < winLen; i += 1) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winLen));
  }

  const maxStart = sampleCount - winLen;
  const maxTargetStart = sampleCount - hopS;
  const hopA = hopS * clampedSpeed;

  const normalizedCorrelation = (targetStart: number, candStart: number, stride: number) => {
    let dot = 0;
    let energyB = 0;
    for (let i = 0; i < hopS; i += stride) {
      const a = input[targetStart + i];
      const b = input[candStart + i];
      dot += a * b;
      energyB += b * b;
    }
    return energyB > 1e-12 ? dot / Math.sqrt(energyB) : -Infinity;
  };

  const findBestMatch = (rawTargetStart: number, nominalPos: number) => {
    const clampedNominal = Math.max(0, Math.min(maxStart, nominalPos));
    const targetStart = Math.max(0, Math.min(maxTargetStart, rawTargetStart));

    let energyA = 0;
    for (let i = 0; i < hopS; i += 4) {
      const a = input[targetStart + i];
      energyA += a * a;
    }
    if (energyA < 1e-9) return clampedNominal;

    const minOffset = Math.max(-searchRadius, -clampedNominal);
    const maxOffset = Math.min(searchRadius, maxStart - clampedNominal);

    let bestOffset = 0;
    let bestScore = -Infinity;
    for (let offset = minOffset; offset <= maxOffset; offset += 4) {
      const score = normalizedCorrelation(targetStart, clampedNominal + offset, 4);
      if (score > bestScore) {
        bestScore = score;
        bestOffset = offset;
      }
    }

    const fineMin = Math.max(minOffset, bestOffset - 4);
    const fineMax = Math.min(maxOffset, bestOffset + 4);
    bestScore = -Infinity;
    let fineBestOffset = bestOffset;
    for (let offset = fineMin; offset <= fineMax; offset += 1) {
      const score = normalizedCorrelation(targetStart, clampedNominal + offset, 2);
      if (score > bestScore) {
        bestScore = score;
        fineBestOffset = offset;
      }
    }

    return clampedNominal + fineBestOffset;
  };

  const outCapacity = Math.ceil(sampleCount / clampedSpeed) + winLen * 2 + searchRadius + 16;
  const output = new Float32Array(outCapacity);

  // Frame 0: unity gain on leading half, Hann falloff on trailing half.
  for (let i = 0; i < hopS; i += 1) {
    output[i] = input[i];
  }
  for (let i = hopS; i < winLen; i += 1) {
    output[i] = input[i] * hann[i];
  }

  let prevSrcPos = 0;
  let outPos = hopS;
  let frameIdx = 1;
  let writtenLen = winLen;

  while (true) {
    const nominalPos = Math.round(frameIdx * hopA);
    if (nominalPos >= maxStart) {
      const finalPos = findBestMatch(prevSrcPos + hopS, maxStart);
      for (let i = 0; i < hopS; i += 1) {
        output[outPos + i] += input[finalPos + i] * hann[i];
      }
      const tailStart = finalPos + hopS;
      const tailLen = sampleCount - tailStart;
      for (let i = 0; i < tailLen; i += 1) {
        output[outPos + hopS + i] = input[tailStart + i];
      }
      writtenLen = outPos + hopS + tailLen;
      break;
    }

    const bestPos = findBestMatch(prevSrcPos + hopS, nominalPos);
    for (let i = 0; i < winLen; i += 1) {
      output[outPos + i] += input[bestPos + i] * hann[i];
    }
    prevSrcPos = bestPos;
    outPos += hopS;
    frameIdx += 1;
  }

  return encodePcm24Wav([output.subarray(0, writtenLen)], wav.sampleRate);
}

export async function timeStretchPcm24WavFile(filePath: string, speed: number) {
  const clampedSpeed = clampChunkSpeed(speed);
  if (Math.abs(clampedSpeed - 1) < 0.005) return;
  const raw = await fs.readFile(filePath);
  const stretched = timeStretchPcm24WavBuffer(raw, clampedSpeed);
  await fs.writeFile(filePath, stretched);
}

function median(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export async function matchPcm24ChunkLoudness(filePaths: string[]) {
  const buffers = await Promise.all(filePaths.map((filePath) => fs.readFile(filePath)));
  const metrics = buffers.map(measurePcm24Chunk);
  const validLevels = metrics.map((item) => item.activeRmsDbfs).filter(Number.isFinite);
  if (validLevels.length < 2) return metrics.map(() => 0);

  const targetDbfs = median(validLevels);
  const adjustments: number[] = [];

  for (const [index, buffer] of buffers.entries()) {
    const metric = metrics[index];
    if (!Number.isFinite(metric.activeRmsDbfs) || !Number.isFinite(metric.peakDbfs)) {
      adjustments.push(0);
      continue;
    }

    const requestedDb = Math.max(
      -CHUNK_LEVEL_MAX_ADJUSTMENT_DB,
      Math.min(CHUNK_LEVEL_MAX_ADJUSTMENT_DB, targetDbfs - metric.activeRmsDbfs),
    );
    const peakSafeDb = MASTER_PEAK_TARGET_DBFS - metric.peakDbfs;
    const adjustmentDb = Math.min(requestedDb, peakSafeDb);
    adjustments.push(adjustmentDb);
    if (Math.abs(adjustmentDb) < 0.1) continue;

    const wav = parsePcmWavBuffer(buffer);
    const gain = Math.pow(10, adjustmentDb / 20);
    for (let sample = 0; sample < wav.data.length / 3; sample += 1) {
      const value = wav.data.readIntLE(sample * 3, 3) * gain;
      wav.data.writeIntLE(
        Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(value))),
        sample * 3,
        3,
      );
    }
    await fs.writeFile(filePaths[index], buffer);
  }

  return adjustments;
}

// Remove DC offset and sub-70Hz rumble/plosive thumps before loudness matching & stitching.
export async function cleanChunkPcm24File(filePath: string) {
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0) return;

  const handle = await fs.open(filePath, "r");
  let data: Buffer;
  try {
    data = Buffer.alloc(wav.dataSize);
    const { bytesRead } = await handle.read(data, 0, wav.dataSize, wav.dataStart);
    if (bytesRead !== wav.dataSize) return;
  } finally {
    await handle.close();
  }

  const sampleCount = Math.floor(wav.dataSize / bytesPerSample);
  if (sampleCount < 64) return;

  const samples = new Float64Array(sampleCount);
  let sum = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const s = data.readIntLE(i * 3, 3) / INT24_MAX;
    samples[i] = s;
    sum += s;
  }
  const mean = sum / sampleCount;

  // 2nd-order Butterworth high-pass filter at 70 Hz (Q = 0.7071)
  const omega = (2 * Math.PI * 70) / wav.sampleRate;
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const alpha = sinW / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  const b0 = ((1 + cosW) / 2) / a0;
  const b1 = -(1 + cosW) / a0;
  const b2 = ((1 + cosW) / 2) / a0;
  const a1 = (-2 * cosW) / a0;
  const a2 = (1 - alpha) / a0;

  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const x = samples[i] - mean;
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    const clamped = Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(y * INT24_MAX)));
    data.writeIntLE(clamped, i * 3, 3);
  }

  const header = createPcmWavHeader(wav, data.length);
  await fs.writeFile(filePath, Buffer.concat([header, data]));
}

export async function trimSilenceEdges(filePath: string) {
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0) return;

  const handle = await fs.open(filePath, "r");
  let data: Buffer;
  try {
    data = Buffer.alloc(wav.dataSize);
    const { bytesRead } = await handle.read(data, 0, wav.dataSize, wav.dataStart);
    if (bytesRead !== wav.dataSize) return;
  } finally {
    await handle.close();
  }

  const sampleCount = Math.floor(wav.dataSize / bytesPerSample);
  if (sampleCount === 0) return;

  // 10ms RMS windows prevent isolated micro-clicks from keeping dead trailing silence
  const windowSamples = Math.max(1, Math.round((wav.sampleRate * 10) / 1000));
  const frameCount = Math.ceil(sampleCount / windowSamples);
  const frameRms = new Float64Array(frameCount);
  let peakRms = 0;

  for (let f = 0; f < frameCount; f += 1) {
    const startSample = f * windowSamples;
    const endSample = Math.min(sampleCount, startSample + windowSamples);
    let sq = 0;
    for (let i = startSample; i < endSample; i += 1) {
      const s = data.readIntLE(i * bytesPerSample, bytesPerSample) / INT24_MAX;
      sq += s * s;
    }
    const rms = Math.sqrt(sq / Math.max(1, endSample - startSample));
    frameRms[f] = rms;
    if (rms > peakRms) peakRms = rms;
  }
  if (peakRms === 0) return;

  const rmsThreshold = Math.max(peakRms * 0.03, Math.pow(10, -52 / 20));
  let firstFrame = 0;
  while (firstFrame < frameCount && frameRms[firstFrame] < rmsThreshold) firstFrame += 1;
  let lastFrame = frameCount - 1;
  while (lastFrame > firstFrame && frameRms[lastFrame] < rmsThreshold) lastFrame -= 1;
  if (firstFrame >= lastFrame) return;

  const headGuard = Math.round((wav.sampleRate * SILENCE_GUARD_MILLISECONDS) / 1000);
  const tailGuard = Math.round((wav.sampleRate * 35) / 1000);
  const start = Math.max(0, firstFrame * windowSamples - headGuard);
  const end = Math.min(sampleCount, (lastFrame + 1) * windowSamples + tailGuard);
  if (start === 0 && end === sampleCount) return;

  const trimmed = data.subarray(start * bytesPerSample, end * bytesPerSample);
  const header = createPcmWavHeader(wav, trimmed.length);
  await fs.writeFile(filePath, Buffer.concat([header, trimmed]));
}

// Smooth 15ms raised-cosine fade-in/fade-out on every chunk so splice points never click or
// leave abrupt room-tone jumps between pauses.
export async function applyChunkEdgeFades(
  filePath: string,
  fadeMilliseconds = CHUNK_EDGE_FADE_MILLISECONDS,
) {
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0) return;

  const sampleCount = Math.floor(wav.dataSize / bytesPerSample);
  const fadeSamples = Math.min(
    Math.floor(sampleCount / 4),
    Math.round((wav.sampleRate * fadeMilliseconds) / 1000),
  );
  if (fadeSamples <= 1) return;

  const handle = await fs.open(filePath, "r+");
  try {
    const edgeBytes = fadeSamples * bytesPerSample;
    const head = Buffer.alloc(edgeBytes);
    const tail = Buffer.alloc(edgeBytes);

    await handle.read(head, 0, edgeBytes, wav.dataStart);
    await handle.read(tail, 0, edgeBytes, wav.dataStart + wav.dataSize - edgeBytes);

    for (let i = 0; i < fadeSamples; i += 1) {
      const fadeInGain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
      const headSample = Math.round(head.readIntLE(i * bytesPerSample, bytesPerSample) * fadeInGain);
      head.writeIntLE(Math.max(INT24_MIN, Math.min(INT24_MAX, headSample)), i * bytesPerSample, bytesPerSample);

      const fadeOutGain = 0.5 * (1 - Math.cos((Math.PI * (fadeSamples - 1 - i)) / fadeSamples));
      const tailSample = Math.round(tail.readIntLE(i * bytesPerSample, bytesPerSample) * fadeOutGain);
      tail.writeIntLE(Math.max(INT24_MIN, Math.min(INT24_MAX, tailSample)), i * bytesPerSample, bytesPerSample);
    }

    await handle.write(head, 0, edgeBytes, wav.dataStart);
    await handle.write(tail, 0, edgeBytes, wav.dataStart + wav.dataSize - edgeBytes);
  } finally {
    await handle.close();
  }
}

export async function normalizeMasterPeak(filePath: string) {
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0 || wav.dataSize > MASTER_MAX_DATA_BYTES) return;

  const handle = await fs.open(filePath, "r+");
  try {
    const data = Buffer.alloc(wav.dataSize);
    const { bytesRead } = await handle.read(data, 0, wav.dataSize, wav.dataStart);
    if (bytesRead !== wav.dataSize) return;

    const sampleCount = Math.floor(wav.dataSize / bytesPerSample);
    if (sampleCount === 0) return;

    let peak = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      const magnitude = Math.abs(data.readIntLE(i * bytesPerSample, bytesPerSample));
      if (magnitude > peak) peak = magnitude;
    }
    if (peak === 0) return;

    const targetInt = Math.pow(10, MASTER_PEAK_TARGET_DBFS / 20) * INT24_MAX;
    const gain = Math.min(MASTER_MAX_GAIN, targetInt / peak);
    const fadeSamples = Math.min(
      Math.floor(sampleCount / 2),
      Math.round((wav.sampleRate * MASTER_FADE_MILLISECONDS) / 1000)
    );

    for (let i = 0; i < sampleCount; i += 1) {
      let value = data.readIntLE(i * bytesPerSample, bytesPerSample) * gain;
      if (fadeSamples > 0) {
        if (i < fadeSamples) value *= (i + 1) / fadeSamples;
        else if (i >= sampleCount - fadeSamples) value *= (sampleCount - i) / fadeSamples;
      }
      const clamped = Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(value)));
      data.writeIntLE(clamped, i * bytesPerSample, bytesPerSample);
    }

    await handle.write(data, 0, wav.dataSize, wav.dataStart);
  } finally {
    await handle.close();
  }
}


export interface MasterLoudnessResult {
  target: LoudnessTarget;
  inputLufs: number;
  appliedGainDb: number;
}

function measureIntegratedLufs48k(samples: Float64Array, sampleRate: number): number {
  const n = samples.length;
  if (n === 0) return -Infinity;

  // ITU-R BS.1770-4 K-weighting biquads (exact at 48 kHz master sample rate)
  const k = new Float64Array(n);
  if (sampleRate === 48_000) {
    // Stage 1: +4 dB high-shelf pre-filter
    const b0 = 1.53512485958697;
    const b1 = -2.69169618940638;
    const b2 = 1.19839281085285;
    const a1 = -1.69065929318241;
    const a2 = 0.73248077421585;
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < n; i += 1) {
      const x = samples[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      k[i] = y;
    }

    // Stage 2: RLB high-pass filter (~38 Hz)
    const hb0 = 1.0;
    const hb1 = -2.0;
    const hb2 = 1.0;
    const ha1 = -1.99004745483398;
    const ha2 = 0.99007225036621;
    z1 = 0;
    z2 = 0;
    for (let i = 0; i < n; i += 1) {
      const x = k[i];
      const y = hb0 * x + z1;
      z1 = hb1 * x - ha1 * y + z2;
      z2 = hb2 * x - ha2 * y;
      k[i] = y;
    }
  } else {
    k.set(samples);
  }

  const blockSamples = Math.round(sampleRate * 0.4);
  const hopSamples = Math.max(1, Math.round(sampleRate * 0.1));
  if (n < blockSamples) {
    let sq = 0;
    for (let i = 0; i < n; i += 1) sq += k[i] * k[i];
    const meanSq = sq / n;
    return meanSq > 0 ? -0.691 + 10 * Math.log10(meanSq) : -Infinity;
  }

  const blockEnergies: number[] = [];
  for (let start = 0; start + blockSamples <= n; start += hopSamples) {
    let sq = 0;
    for (let i = start; i < start + blockSamples; i += 1) {
      const s = k[i];
      sq += s * s;
    }
    const meanSq = sq / blockSamples;
    const loudness = meanSq > 0 ? -0.691 + 10 * Math.log10(meanSq) : -Infinity;
    if (loudness > -70) {
      blockEnergies.push(meanSq);
    }
  }

  if (blockEnergies.length === 0) return -Infinity;
  const avgEnergy = blockEnergies.reduce((acc, v) => acc + v, 0) / blockEnergies.length;
  const relativeGate = -0.691 + 10 * Math.log10(avgEnergy) - 10;

  let gatedSum = 0;
  let gatedCount = 0;
  for (const energy of blockEnergies) {
    if (-0.691 + 10 * Math.log10(energy) > relativeGate) {
      gatedSum += energy;
      gatedCount += 1;
    }
  }

  if (gatedCount === 0) return -Infinity;
  return -0.691 + 10 * Math.log10(gatedSum / gatedCount);
}

export async function masterLoudnessPcm24File(
  filePath: string,
  target: LoudnessTarget = "raw"
): Promise<MasterLoudnessResult> {
  if (target === "raw") {
    await normalizeMasterPeak(filePath);
    return { target, inputLufs: -Infinity, appliedGainDb: 0 };
  }

  const targetLufs = target === "youtube" ? -14 : -16;
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0 || wav.dataSize > MASTER_MAX_DATA_BYTES) {
    return { target, inputLufs: -Infinity, appliedGainDb: 0 };
  }

  const handle = await fs.open(filePath, "r+");
  try {
    const data = Buffer.alloc(wav.dataSize);
    const { bytesRead } = await handle.read(data, 0, wav.dataSize, wav.dataStart);
    if (bytesRead !== wav.dataSize) {
      return { target, inputLufs: -Infinity, appliedGainDb: 0 };
    }

    const sampleCount = Math.floor(wav.dataSize / bytesPerSample);
    if (sampleCount === 0) return { target, inputLufs: -Infinity, appliedGainDb: 0 };

    const samples = new Float64Array(sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      samples[i] = data.readIntLE(i * bytesPerSample, bytesPerSample) / INT24_MAX;
    }

    const inputLufs = measureIntegratedLufs48k(samples, wav.sampleRate);
    if (!Number.isFinite(inputLufs)) {
      await normalizeMasterPeak(filePath);
      return { target, inputLufs: -Infinity, appliedGainDb: 0 };
    }

    const appliedGainDb = Math.max(-12, Math.min(14, targetLufs - inputLufs));
    const gain = Math.pow(10, appliedGainDb / 20);
    const ceiling = Math.pow(10, -1.0 / 20);
    const knee = Math.pow(10, -2.5 / 20);
    const headroom = ceiling - knee;
    const fadeSamples = Math.min(
      Math.floor(sampleCount / 2),
      Math.round((wav.sampleRate * MASTER_FADE_MILLISECONDS) / 1000)
    );

    for (let i = 0; i < sampleCount; i += 1) {
      let val = samples[i] * gain;
      const absVal = Math.abs(val);
      if (absVal > knee) {
        const limited = knee + headroom * Math.tanh((absVal - knee) / headroom);
        val = val < 0 ? -limited : limited;
      }
      if (fadeSamples > 0) {
        if (i < fadeSamples) val *= (i + 1) / fadeSamples;
        else if (i >= sampleCount - fadeSamples) val *= (sampleCount - i) / fadeSamples;
      }
      const clamped = Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(val * INT24_MAX)));
      data.writeIntLE(clamped, i * bytesPerSample, bytesPerSample);
    }

    await handle.write(data, 0, wav.dataSize, wav.dataStart);
    return { target, inputLufs, appliedGainDb };
  } finally {
    await handle.close();
  }
}

export async function preprocessReferenceAudioBuffer(
  bytes: Buffer
): Promise<{ wav: Buffer; cleaned: boolean }> {
  try {
    const converted = await convertRemoteAudioToPcm24Wav(bytes);
    const wav = parsePcmWavBuffer(converted.wav);
    const sampleCount = Math.floor(wav.data.length / 3);
    if (sampleCount < Math.round(wav.sampleRate * 0.25)) {
      return { wav: bytes, cleaned: false };
    }

    const samples = new Float64Array(sampleCount);
    let sum = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      const s = wav.data.readIntLE(i * 3, 3) / INT24_MAX;
      samples[i] = s;
      sum += s;
    }
    const mean = sum / sampleCount;

    // 2nd-order Butterworth 80 Hz HPF
    const omega = (2 * Math.PI * 80) / wav.sampleRate;
    const cosW = Math.cos(omega);
    const sinW = Math.sin(omega);
    const alpha = sinW / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    const b0 = ((1 + cosW) / 2) / a0;
    const b1 = -(1 + cosW) / a0;
    const b2 = ((1 + cosW) / 2) / a0;
    const a1 = (-2 * cosW) / a0;
    const a2 = (1 - alpha) / a0;

    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      const x = samples[i] - mean;
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      samples[i] = y;
    }

    // 10ms RMS edge trim with 80ms guard
    const win = Math.max(1, Math.round((wav.sampleRate * 10) / 1000));
    const frameCount = Math.ceil(sampleCount / win);
    const frameRms = new Float64Array(frameCount);
    let peakRms = 0;
    for (let f = 0; f < frameCount; f += 1) {
      const s0 = f * win;
      const s1 = Math.min(sampleCount, s0 + win);
      let sq = 0;
      for (let i = s0; i < s1; i += 1) sq += samples[i] * samples[i];
      const rms = Math.sqrt(sq / Math.max(1, s1 - s0));
      frameRms[f] = rms;
      if (rms > peakRms) peakRms = rms;
    }

    let start = 0;
    let end = sampleCount;
    if (peakRms > 0) {
      const thresh = Math.max(peakRms * 0.035, Math.pow(10, -48 / 20));
      let first = 0;
      while (first < frameCount && frameRms[first] < thresh) first += 1;
      let last = frameCount - 1;
      while (last > first && frameRms[last] < thresh) last -= 1;
      if (first < last) {
        const guard = Math.round(wav.sampleRate * 0.08);
        const candStart = Math.max(0, first * win - guard);
        const candEnd = Math.min(sampleCount, (last + 1) * win + guard);
        if (candEnd - candStart >= Math.round(wav.sampleRate * 1.5)) {
          start = candStart;
          end = candEnd;
        }
      }
    }

    const trimmed = samples.subarray(start, end);
    const trimmedLen = trimmed.length;
    const fade = Math.min(Math.round(wav.sampleRate * 0.01), Math.floor(trimmedLen / 8));
    if (fade > 1) {
      for (let i = 0; i < fade; i += 1) {
        const ramp = 0.5 * (1 - Math.cos((Math.PI * i) / fade));
        trimmed[i] *= ramp;
        trimmed[trimmedLen - 1 - i] *= ramp;
      }
    }

    let peak = 0;
    for (let i = 0; i < trimmedLen; i += 1) {
      const a = Math.abs(trimmed[i]);
      if (a > peak) peak = a;
    }

    let gain = 1;
    if (peak > 1e-6) {
      const activeThresh = Math.max(peak * 0.03, Math.pow(10, -50 / 20));
      let sq = 0;
      let activeCount = 0;
      for (let i = 0; i < trimmedLen; i += 1) {
        if (Math.abs(trimmed[i]) >= activeThresh) {
          sq += trimmed[i] * trimmed[i];
          activeCount += 1;
        }
      }
      const activeRms = activeCount > 0 ? Math.sqrt(sq / activeCount) : 0;
      if (activeRms > 1e-6) {
        const targetRms = Math.pow(10, -18 / 20);
        const reqGain = targetRms / activeRms;
        const maxGain = Math.pow(10, 12 / 20);
        const minGain = Math.pow(10, -12 / 20);
        const peakCap = Math.pow(10, -1.5 / 20) / peak;
        gain = Math.min(Math.max(reqGain, minGain), maxGain, peakCap);
      }
    }

    const pcmOut = Buffer.alloc(trimmedLen * 3);
    for (let i = 0; i < trimmedLen; i += 1) {
      const v = Math.max(-1, Math.min(1, trimmed[i] * gain));
      const intVal = Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(v * INT24_MAX)));
      pcmOut.writeIntLE(intVal, i * 3, 3);
    }

    const header = createPcmWavHeader(wav, pcmOut.length);
    return { wav: Buffer.concat([header, pcmOut]), cleaned: true };
  } catch {
    return { wav: bytes, cleaned: false };
  }
}

export async function validatePcm24MasterFile(filePath: string) {
  const wav = await parsePcmWavFile(filePath);

  if (
    wav.audioFormat !== PCM_AUDIO_FORMAT ||
    wav.sampleRate !== MASTER_SAMPLE_RATE ||
    wav.channels !== MASTER_CHANNELS ||
    wav.bitsPerSample !== MASTER_BITS_PER_SAMPLE
  ) {
    throw new Error("Generated WAV file does not match the PCM master format.");
  }
}

export async function mergeWavFiles(
  filePaths: string[],
  outputFilePath: string,
  gapMilliseconds: number | number[] = 180,
) {
  if (filePaths.length === 0) {
    throw new Error("No audio chunks were generated.");
  }

  const wavFiles = await Promise.all(filePaths.map(parsePcmWavFile));
  const [first, ...rest] = wavFiles;

  for (const wav of rest) {
    if (
      wav.audioFormat !== first.audioFormat ||
      wav.channels !== first.channels ||
      wav.sampleRate !== first.sampleRate ||
      wav.byteRate !== first.byteRate ||
      wav.blockAlign !== first.blockAlign ||
      wav.bitsPerSample !== first.bitsPerSample
    ) {
      throw new Error("Generated WAV chunks have incompatible formats.");
    }
  }

  if (
    first.audioFormat !== PCM_AUDIO_FORMAT ||
    first.sampleRate !== MASTER_SAMPLE_RATE ||
    first.channels !== MASTER_CHANNELS ||
    first.bitsPerSample !== MASTER_BITS_PER_SAMPLE
  ) {
    throw new Error("Generated WAV chunks do not match the PCM master format.");
  }

  const silenceSizes = filePaths.slice(0, -1).map((_, index) => {
    const milliseconds = Array.isArray(gapMilliseconds)
      ? (gapMilliseconds[index] ?? 120)
      : gapMilliseconds;
    return (
      Math.round((first.byteRate * milliseconds) / 1000 / first.blockAlign) *
      first.blockAlign
    );
  });
  const dataSize =
    wavFiles.reduce((sum, wav) => sum + wav.dataSize, 0) +
    silenceSizes.reduce((sum, size) => sum + size, 0);
  const output = createWriteStream(outputFilePath);

  try {
    await writePart(output, createPcmWavHeader(first, dataSize));

    for (const [index, wav] of wavFiles.entries()) {
      const input = createReadStream(wav.filePath, {
        start: wav.dataStart,
        end: wav.dataStart + wav.dataSize - 1,
      });

      for await (const part of input) {
        await writePart(output, Buffer.from(part));
      }

      const silenceSize = silenceSizes[index];
      if (silenceSize) {
        await writePart(output, Buffer.alloc(silenceSize));
      }
    }

    output.end();
    await once(output, "finish");
    await validatePcm24MasterFile(outputFilePath);
  } catch (error) {
    output.destroy();
    await fs.rm(outputFilePath, { force: true });
    throw error;
  }
}