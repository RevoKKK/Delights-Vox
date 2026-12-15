"use client";

import {
  Check,
  CheckCircle2,
  Clock3,
  Download,
  ExternalLink,
  Gauge,
  History,
  Layers,
  Pause,
  Play,
  RefreshCw,
  Save,
  Sparkles,
  Star,
  Trash2,
  Volume2,
  X
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  EMOTION_PRESETS,
  normalizeVoiceEmotion,
  VOCALIZATION_PRESETS
} from "@/lib/emotion-tags";
import type { ListeningReview, VoiceEmotion, VoiceVocalization } from "@/lib/types";

interface HistoryJob {
  id: string;
  title: string;
  provider: string;
  emotion: string;
  format: string;
  createdAt: string;
  audioFile?: string;
  rawAudioFile?: string;
  status: string;
  completedChunks?: number;
  totalChunks?: number;
  progressMessage?: string;
  review?: ListeningReview;
}

interface ChunkTakeItem {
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
  createdAt: string;
}

interface ChunkItem {
  index: number;
  text: string;
  file: string;
  emotion?: VoiceEmotion;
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
}

interface HistoryPanelProps {
  jobs: HistoryJob[];
  deletingJobId?: string;
  onDelete: (job: HistoryJob) => void;
  onReviewSaved?: () => void;
}

const emotionOptions = EMOTION_PRESETS.filter((item) => item.category === "emotion");
const deliveryOptions = EMOTION_PRESETS.filter((item) => item.category === "delivery");
const MAX_CUES_PER_CHUNK = 3;
const MIN_CHUNK_SPEED = 0.8;
const MAX_CHUNK_SPEED = 1.25;

function normalizeSpeedValue(speed: number | undefined) {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return 1;
  return Math.round(Math.min(MAX_CHUNK_SPEED, Math.max(MIN_CHUNK_SPEED, speed)) * 100) / 100;
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function medianValue(values: number[]) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isExpressiveChunk(chunk: ChunkItem) {
  const emotion = normalizeVoiceEmotion(chunk.emotion);
  return (
    emotion !== "neutral" ||
    Boolean(chunk.vocalizations?.length) ||
    Boolean(chunk.trailingVocalizations?.length)
  );
}

function HistoryAudioPlayer({ filename, version }: { filename: string; version?: number }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const baseAudioUrl = `/api/audio/${filename}`;
  const audioUrl = version ? `${baseAudioUrl}?v=${version}` : baseAudioUrl;
  const rawProgress = duration > 0 ? (currentTime / duration) * 100 : 0;
  const progress = Math.min(100, Math.max(0, rawProgress));

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !version) return;
    audio.pause();
    audio.load();
    setIsPlaying(false);
    setCurrentTime(0);
  }, [version]);

  async function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;

    if (audio.paused) {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }

  function seek(value: number) {
    const audio = audioRef.current;
    if (!audio || duration <= 0) return;
    const nextTime = (value / 100) * duration;
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  }

  function changePlaybackRate(value: number) {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = value;
    setPlaybackRate(value);
  }

  function handleDownload() {
    const link = document.createElement("a");
    link.href = audioUrl;
    link.download = filename || "delights-voice.wav";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function handleOpen() {
    window.open(audioUrl, "_blank", "noopener,noreferrer");
  }

  return (
    <div className="studio-control-bg rounded-xl border p-3.5">
      <audio
        ref={audioRef}
        preload="metadata"
        src={audioUrl}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onEnded={() => setIsPlaying(false)}
      />

      <div className="grid gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={togglePlayback}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent text-white shadow-sm shadow-studio-accent/25 transition hover:bg-studio-accentHover"
            aria-label={isPlaying ? "Pause audio" : "Play audio"}
          >
            {isPlaying ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
          </button>

          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex items-center justify-between gap-3 text-xs text-studio-muted">
              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-studio-accent">
                <Volume2 size={14} className="shrink-0" />
                <span>Voice over</span>
              </span>
              <span className="shrink-0 font-medium tabular-nums">
                {formatTime(currentTime)} / {formatTime(duration)}
              </span>
            </div>

            {/* Studio Teal Filled Seek Bar */}
            <div className="group relative flex h-5 w-full items-center">
              <div className="pointer-events-none h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700/60">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#06B6D4] to-[#00AEB7]"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-studio-accent shadow-sm transition-transform group-hover:scale-110 dark:border-[#0d111a]"
                style={{ left: `${progress}%` }}
              />
              <input
                type="range"
                min="0"
                max="100"
                step="0.1"
                value={progress}
                onChange={(event) => seek(Number(event.target.value))}
                className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                aria-label={`Seek ${filename}`}
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pl-0 sm:pl-[52px]">
          <div className="studio-soft-chip-bg flex rounded-lg border p-0.5">
            {[0.8, 1, 1.2].map((rate) => (
              <button
                key={rate}
                type="button"
                onClick={() => changePlaybackRate(rate)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold tabular-nums transition ${
                  playbackRate === rate
                    ? "bg-studio-accent text-white shadow-sm"
                    : "text-studio-muted hover:text-studio-text"
                }`}
              >
                {rate.toFixed(1)}x
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleDownload}
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
            >
              <Download size={13} />
              Download
            </button>
            <button
              type="button"
              onClick={handleOpen}
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
            >
              <ExternalLink size={13} />
              Open
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HistoryPanel({ jobs, deletingJobId, onDelete, onReviewSaved }: HistoryPanelProps) {
  const [reviewJob, setReviewJob] = useState<HistoryJob | undefined>();
  const [review, setReview] = useState({
    speakerSimilarity: 4,
    burmesePronunciation: 4,
    naturalness: 4,
    noise: 4,
    approval: "review_needed" as "approved" | "review_needed",
    notes: ""
  });
  const [reviewError, setReviewError] = useState("");

  // Segment Studio & Multi-Take A/B modal state
  const [chunkJob, setChunkJob] = useState<HistoryJob | undefined>();
  const [chunks, setChunks] = useState<ChunkItem[]>([]);
  const [chunkTexts, setChunkTexts] = useState<Record<number, string>>({});
  const [chunkEmotions, setChunkEmotions] = useState<Record<number, VoiceEmotion>>({});
  const [chunkVocalizations, setChunkVocalizations] = useState<Record<number, VoiceVocalization[]>>({});
  const [chunkSpeeds, setChunkSpeeds] = useState<Record<number, number>>({});
  const [openCuePickerIndex, setOpenCuePickerIndex] = useState<number | null>(null);
  const [chunksLoading, setChunksLoading] = useState(false);
  const [chunksError, setChunksError] = useState("");
  const [chunksStatus, setChunksStatus] = useState("");
  const [regeneratingIndex, setRegeneratingIndex] = useState<number | null>(null);
  const [applyingSpeedIndex, setApplyingSpeedIndex] = useState<number | null>(null);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [chunkAudioVersions, setChunkAudioVersions] = useState<Record<number, number>>({});
  const [jobAudioVersions, setJobAudioVersions] = useState<Record<string, number>>({});
  const chunkAudioRef = useRef<HTMLAudioElement | null>(null);

  function stopChunkPlayback() {
    if (chunkAudioRef.current) {
      chunkAudioRef.current.pause();
      chunkAudioRef.current = null;
    }
    setPlayingKey(null);
    useEffect(() => {
      return () => stopChunkPlayback();
    }, []);
  }

  function closeChunksModal() {
    stopChunkPlayback();
    setChunkJob(undefined);
    setChunks([]);
    setChunkSpeeds({});
    setOpenCuePickerIndex(null);
    setChunksError("");
    setChunksStatus("");
  }

  function syncDraftFieldsFromChunks(items: ChunkItem[]) {
    const textMap: Record<number, string> = {};
    const emotionMap: Record<number, VoiceEmotion> = {};
    const cueMap: Record<number, VoiceVocalization[]> = {};
    const speedMap: Record<number, number> = {};
    for (const item of items) {
      textMap[item.index] = item.text;
      emotionMap[item.index] = normalizeVoiceEmotion(item.emotion);
      cueMap[item.index] = item.vocalizations ? [...item.vocalizations] : [];
      speedMap[item.index] = normalizeSpeedValue(item.speed);
    }
    setChunkTexts(textMap);
    setChunkEmotions(emotionMap);
    setChunkVocalizations(cueMap);
    setChunkSpeeds(speedMap);
  }

  async function openChunksModal(job: HistoryJob) {
    stopChunkPlayback();
    setChunkJob(job);
    setChunks([]);
    setChunkTexts({});
    setChunkEmotions({});
    setChunkVocalizations({});
    setChunkSpeeds({});
    setOpenCuePickerIndex(null);
    setChunksError("");
    setChunksStatus("");
    setChunksLoading(true);
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks`, { cache: "no-store" });
      const data = (await response.json()) as { available?: boolean; chunks?: ChunkItem[]; error?: string };
      if (!response.ok || !data.available || !data.chunks?.length) {
        setChunksError("Segment editing is available for jobs generated after the Step 4 upgrade.");
        return;
      }
      setChunks(data.chunks);
      syncDraftFieldsFromChunks(data.chunks);
    } catch {
      setChunksError("Could not load segments for this job.");
    } finally {
      setChunksLoading(false);
    }
  }

  async function togglePlayAudio(jobId: string, index: number, takeId?: number) {
    const key = takeId ? `${index}:take:${takeId}` : `${index}:active`;
    if (playingKey === key) {
      stopChunkPlayback();
      return;
    }
    stopChunkPlayback();
    const version = chunkAudioVersions[index] || Date.now();
    const params = new URLSearchParams({ v: String(version) });
    if (takeId) {
      params.set("takeId", String(takeId));
    } else {
      const matched = chunks.find((item) => item.index === index);
      const previewSpeed = normalizeSpeedValue(chunkSpeeds[index] ?? matched?.speed);
      params.set("speed", previewSpeed.toFixed(2));
    }
    const audio = new Audio(`/api/history/${encodeURIComponent(jobId)}/chunks/${index}?${params.toString()}`);
    chunkAudioRef.current = audio;
    audio.onended = () => setPlayingKey(null);
    audio.onerror = () => setPlayingKey(null);
    try {
      await audio.play();
      setPlayingKey(key);
    } catch {
      setPlayingKey(null);
    }
  }

  function toggleChunkVocalization(index: number, cue: VoiceVocalization) {
    setChunkVocalizations((prev) => {
      const current = prev[index] ?? [];
      if (current.includes(cue)) {
        return { ...prev, [index]: current.filter((item) => item !== cue) };
      }
      if (current.length >= MAX_CUES_PER_CHUNK) {
        return prev;
      }
      return { ...prev, [index]: [...current, cue] };
    });
  }

  async function regenerateChunk(index: number) {
    if (!chunkJob || regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null) return;
    stopChunkPlayback();
    setRegeneratingIndex(index);
    setChunksError("");
    const currentChunk = chunks.find((item) => item.index === index);
    const emotion = chunkEmotions[index] ?? normalizeVoiceEmotion(currentChunk?.emotion);
    const vocalizations = chunkVocalizations[index] ?? [];
    setChunksStatus(`Regenerating segment #${index + 1} [${emotion}] and re-merging master WAV...`);

    try {
      const response = await fetch(
        `/api/history/${encodeURIComponent(chunkJob.id)}/chunks/${index}/regenerate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: chunkTexts[index] ?? currentChunk?.text ?? "",
            emotion,
            vocalizations
          })
        }
      );
      const data = (await response.json()) as {
        ok?: boolean;
        chunk?: ChunkItem;
        chunks?: ChunkItem[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.chunks) {
        throw new Error(data.error || "Could not regenerate segment.");
      }

      const now = Date.now();
      setChunks(data.chunks);
      if (data.chunk) {
        setChunkTexts((prev) => ({ ...prev, [index]: data.chunk!.text }));
        setChunkEmotions((prev) => ({ ...prev, [index]: normalizeVoiceEmotion(data.chunk!.emotion) }));
        setChunkVocalizations((prev) => ({ ...prev, [index]: data.chunk!.vocalizations ?? [] }));
        setChunkSpeeds((prev) => ({ ...prev, [index]: normalizeSpeedValue(data.chunk!.speed) }));
      }
      setChunkAudioVersions((prev) => ({ ...prev, [index]: now }));
      setJobAudioVersions((prev) => ({ ...prev, [chunkJob.id]: now }));
      const newTakeId = data.chunk?.activeTakeId ?? data.chunk?.takes;
      setChunksStatus(
        `Segment #${index + 1} saved as Take #${newTakeId ?? "?"} and master audio re-merged.`
      );
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not regenerate segment.");
      setChunksStatus("");
    } finally {
      setRegeneratingIndex(null);
    }
  }

  async function applyChunkSpeed(index: number, overrideSpeed?: number) {
    if (!chunkJob || regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null) return;
    const currentChunk = chunks.find((item) => item.index === index);
    const targetSpeed = normalizeSpeedValue(overrideSpeed ?? chunkSpeeds[index] ?? currentChunk?.speed);
    stopChunkPlayback();
    setApplyingSpeedIndex(index);
    setChunksError("");
    setChunksStatus(`Applying ${targetSpeed.toFixed(2)}x speed to segment #${index + 1} and re-merging master WAV...`);

    try {
      const response = await fetch(
        `/api/history/${encodeURIComponent(chunkJob.id)}/chunks/${index}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ speed: targetSpeed })
        }
      );
      const data = (await response.json()) as {
        ok?: boolean;
        chunk?: ChunkItem;
        chunks?: ChunkItem[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.chunks) {
        throw new Error(data.error || "Could not update segment speed.");
      }

      const now = Date.now();
      setChunks(data.chunks);
      if (data.chunk) {
        setChunkSpeeds((prev) => ({ ...prev, [index]: normalizeSpeedValue(data.chunk!.speed) }));
      }
      setChunkAudioVersions((prev) => ({ ...prev, [index]: now }));
      setJobAudioVersions((prev) => ({ ...prev, [chunkJob.id]: now }));
      setChunksStatus(
        `Segment #${index + 1} speed updated to ${targetSpeed.toFixed(2)}x (pitch preserved). Master audio re-merged.`
      );
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not update segment speed.");
      setChunksStatus("");
    } finally {
      setApplyingSpeedIndex(null);
    }
  }

  async function switchTake(index: number, takeId: number) {
    if (!chunkJob || regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null) return;
    const key = `${index}:take:${takeId}`;
    stopChunkPlayback();
    setSwitchingKey(key);
    setChunksError("");
    setChunksStatus(`Switching segment #${index + 1} to Take #${takeId} and re-merging master WAV...`);

    try {
      const response = await fetch(
        `/api/history/${encodeURIComponent(chunkJob.id)}/chunks/${index}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ takeId })
        }
      );
      const data = (await response.json()) as {
        ok?: boolean;
        chunk?: ChunkItem;
        chunks?: ChunkItem[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.chunks) {
        throw new Error(data.error || "Could not switch take.");
      }

      const now = Date.now();
      setChunks(data.chunks);
      if (data.chunk) {
        setChunkTexts((prev) => ({ ...prev, [index]: data.chunk!.text }));
        setChunkEmotions((prev) => ({ ...prev, [index]: normalizeVoiceEmotion(data.chunk!.emotion) }));
        setChunkVocalizations((prev) => ({ ...prev, [index]: data.chunk!.vocalizations ?? [] }));
        setChunkSpeeds((prev) => ({ ...prev, [index]: normalizeSpeedValue(data.chunk!.speed) }));
      }
      setChunkAudioVersions((prev) => ({ ...prev, [index]: now }));
      setJobAudioVersions((prev) => ({ ...prev, [chunkJob.id]: now }));
      setChunksStatus(`Segment #${index + 1} switched to Take #${takeId}. Master audio updated.`);
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not switch take.");
      setChunksStatus("");
    } finally {
      setSwitchingKey(null);
    }
  }

  function openReview(job: HistoryJob) {
    setReviewJob(job);
    setReviewError("");
    setReview(
      job.review
        ? {
            speakerSimilarity: job.review.speakerSimilarity,
            burmesePronunciation: job.review.burmesePronunciation,
            naturalness: job.review.naturalness,
            noise: job.review.noise,
            approval: job.review.approval,
            notes: job.review.notes || ""
          }
        : {
            speakerSimilarity: 4,
            burmesePronunciation: 4,
            naturalness: 4,
            noise: 4,
            approval: "review_needed",
            notes: ""
          }
    );
  }

  async function saveReview() {
    if (!reviewJob) return;
    const response = await fetch(`/api/history/${encodeURIComponent(reviewJob.id)}/review`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(review)
    });
    const data = await response.json();
    if (!response.ok) {
      setReviewError(data.error || "Could not save listening QA.");
      return;
    }
    setReviewJob(undefined);
    onReviewSaved?.();
  }

  // Anchor median CPS and F0 on neutral chunks when available.
  const neutralChunks = chunks.filter((chunk) => !isExpressiveChunk(chunk));
  const baselinePool = neutralChunks.length > 0 ? neutralChunks : chunks;
  const medianCps = medianValue(baselinePool.map((c) => c.charsPerSecond).filter((v) => v > 0));
  const medianF0 = medianValue(baselinePool.map((c) => c.medianF0Hz).filter((v) => v > 0));
  const modalBusy = regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null;

  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <Clock3 size={19} />
          </div>
          <h2 className="text-base font-semibold text-studio-text sm:text-lg">Recent Outputs</h2>
        </div>
        <span className="studio-soft-chip-bg rounded-full border px-3 py-1 text-xs font-semibold tabular-nums text-studio-muted">
          {jobs.length} {jobs.length === 1 ? "job" : "jobs"}
        </span>
      </div>

      <div className="grid gap-3">
        {jobs.length === 0 && (
          <p className="rounded-xl border border-dashed border-studio-border px-4 py-8 text-center text-sm text-studio-muted">
            Generated jobs will appear here.
          </p>
        )}
        {jobs.map((job) => (
          <article
            key={job.id}
            className="studio-nested-card-bg grid gap-4 rounded-2xl border p-4 lg:grid-cols-[minmax(240px,0.38fr)_minmax(0,0.62fr)] lg:items-center"
          >
            <div className="grid gap-3">
              <div className="min-w-0">
                <h3 className="truncate font-semibold text-studio-text">{job.title}</h3>
                <p className="mt-0.5 text-xs tabular-nums text-studio-muted">{job.createdAt}</p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs text-studio-muted">
                <span className="studio-soft-chip-bg rounded-full border px-2.5 py-0.5">{job.provider}</span>
                <span className="studio-soft-chip-bg rounded-full border px-2.5 py-0.5">{job.emotion}</span>
                <span className="studio-soft-chip-bg rounded-full border px-2.5 py-0.5">{job.format}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-studio-border px-2.5 py-1 text-xs font-medium text-studio-muted">
                  {job.status}
                  {job.status === "generating" && job.totalChunks ? ` ${job.completedChunks || 0}/${job.totalChunks}` : ""}
                </span>
                <span
                  className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
                    job.review?.approval === "approved"
                      ? "border-studio-accent/35 bg-studio-accent/12 text-studio-accent"
                      : "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {job.review
                    ? `${job.review.overallScore}/100 ${job.review.approval === "approved" ? "approved" : "review needed"}`
                    : "review needed"}
                </span>
                {job.audioFile && job.status === "completed" && (
                  <button
                    type="button"
                    onClick={() => void openChunksModal(job)}
                    className="inline-flex items-center gap-1 rounded-full border border-studio-accent/40 bg-studio-accent/12 px-2.5 py-1 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-white"
                  >
                    <Layers size={13} /> Chunks
                  </button>
                )}
                {job.audioFile && (
                  <button
                    type="button"
                    onClick={() => openReview(job)}
                    className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
                  >
                    <Star size={13} /> Review
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDelete(job)}
                  disabled={deletingJobId === job.id}
                  className="inline-flex items-center gap-1 rounded-full border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-600 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-400/35 dark:text-red-300"
                  aria-label={`Delete ${job.title}`}
                >
                  <Trash2 size={13} />
                  {deletingJobId === job.id ? "Deleting" : "Delete"}
                </button>
              </div>
              {job.status === "generating" && job.progressMessage && (
                <p className="text-xs text-studio-muted">{job.progressMessage}</p>
              )}
            </div>
            {job.audioFile && (
              <div className="flex flex-col gap-2">
                {job.rawAudioFile && <p className="text-xs font-medium text-studio-muted">Mastered</p>}
                <HistoryAudioPlayer filename={job.audioFile} version={jobAudioVersions[job.id]} />
                {job.rawAudioFile && (
                  <>
                    <p className="text-xs font-medium text-studio-muted">Raw (un-mastered) — A/B</p>
                    <HistoryAudioPlayer filename={job.rawAudioFile} />
                  </>
                )}
              </div>
            )}
          </article>
        ))}
      </div>

      {/* Segment Studio + Multi-Take A/B + Instant Speed Modal */}
      {chunkJob && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 px-4 py-6 backdrop-blur-sm">
          <section
            role="dialog"
            aria-modal="true"
            className="studio-card-bg flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border p-5 shadow-2xl"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-studio-text">Segment Studio — {chunkJob.title}</h2>
                <p className="text-xs text-studio-muted">
                  Fine-tune per-segment speed instantly (no regenerate), edit text/emotion/cues, or switch among up to 5 saved takes.
                </p>
              </div>
              <button
                type="button"
                onClick={closeChunksModal}
                aria-label="Close segment studio"
                className="studio-soft-chip-bg grid h-9 w-9 shrink-0 place-items-center rounded-xl border text-studio-muted transition hover:text-studio-text"
              >
                <X size={16} />
              </button>
            </div>

            {chunksStatus && (
              <p className="mb-3 rounded-xl border border-studio-accent/30 bg-studio-accent/12 px-3 py-2 text-xs font-semibold text-studio-accent">
                {chunksStatus}
              </p>
            )}
            {chunksError && (
              <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/12 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-300">
                {chunksError}
              </p>
            )}

            <div className="grid flex-1 gap-3 overflow-y-auto pr-1">
              {chunksLoading && <p className="py-6 text-center text-sm text-studio-muted">Loading segments...</p>}
              {chunks.map((chunk) => {
                const expressive = isExpressiveChunk(chunk);
                const paceDrift =
                  medianCps > 0 ? Math.max(chunk.charsPerSecond / medianCps, medianCps / chunk.charsPerSecond) : 1;
                const pitchSemitones =
                  medianF0 > 0 && chunk.medianF0Hz > 0 ? Math.abs(12 * Math.log2(chunk.medianF0Hz / medianF0)) : 0;
                const flagged = !expressive && (paceDrift > 1.22 || pitchSemitones > 2.2);
                const isBusy = regeneratingIndex === chunk.index;
                const isApplyingSpeed = applyingSpeedIndex === chunk.index;
                const activePlayKey = `${chunk.index}:active`;
                const isPlayingActive = playingKey === activePlayKey;
                const selectedEmotion = chunkEmotions[chunk.index] ?? normalizeVoiceEmotion(chunk.emotion);
                const selectedCues = chunkVocalizations[chunk.index] ?? [];
                const savedSpeed = normalizeSpeedValue(chunk.speed);
                const draftSpeed = normalizeSpeedValue(chunkSpeeds[chunk.index] ?? savedSpeed);
                const speedDirty = Math.abs(draftSpeed - savedSpeed) >= 0.005;
                const activeTakeId = chunk.activeTakeId ?? chunk.takes;
                const takeHistory = chunk.takeHistory ?? [];
                const cuePickerOpen = openCuePickerIndex === chunk.index;

                return (
                  <div
                    key={chunk.index}
                    className={`rounded-2xl border p-3.5 ${
                      flagged
                        ? "border-amber-500/40 bg-amber-500/5"
                        : "studio-nested-card-bg"
                    }`}
                  >
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded-full bg-studio-accent/15 px-2.5 py-0.5 font-bold text-studio-accent">
                          #{chunk.index + 1}
                        </span>
                        <span className="studio-soft-chip-bg rounded-full border px-2 py-0.5 font-semibold text-studio-text">
                          Take #{activeTakeId}
                        </span>
                        {Math.abs(savedSpeed - 1) >= 0.005 && (
                          <span className="rounded-full border border-studio-accent/35 bg-studio-accent/12 px-2 py-0.5 font-semibold text-studio-accent">
                            {savedSpeed.toFixed(2)}x
                          </span>
                        )}
                        {expressive && (
                          <span className="rounded-full border border-studio-accent/35 bg-studio-accent/12 px-2 py-0.5 font-semibold text-studio-accent">
                            [{normalizeVoiceEmotion(chunk.emotion)}]
                          </span>
                        )}
                        {chunk.pauseAfterMs ? (
                          <span className="studio-soft-chip-bg rounded-full border px-2 py-0.5 text-studio-muted">
                            pause {(chunk.pauseAfterMs / 1000).toFixed(1)}s
                          </span>
                        ) : null}
                        <span className="tabular-nums text-studio-muted">{chunk.seconds.toFixed(1)}s</span>
                        <span
                          className={
                            !expressive && paceDrift > 1.22
                              ? "font-semibold tabular-nums text-amber-600 dark:text-amber-300"
                              : "tabular-nums text-studio-muted"
                          }
                        >
                          {chunk.charsPerSecond.toFixed(1)} cps
                        </span>
                        {chunk.medianF0Hz > 0 && (
                          <span
                            className={
                              !expressive && pitchSemitones > 2.2
                                ? "font-semibold tabular-nums text-amber-600 dark:text-amber-300"
                                : "tabular-nums text-studio-muted"
                            }
                          >
                            {chunk.medianF0Hz.toFixed(0)} Hz
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void togglePlayAudio(chunkJob.id, chunk.index)}
                          className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
                        >
                          {isPlayingActive ? <Pause size={13} /> : <Play size={13} />}
                          {isPlayingActive ? "Stop" : "Play"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void regenerateChunk(chunk.index)}
                          disabled={modalBusy}
                          className="inline-flex items-center gap-1 rounded-xl bg-studio-accent px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-studio-accentHover disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <RefreshCw size={13} className={isBusy ? "animate-spin" : ""} />
                          {isBusy ? "Regenerating..." : "Regenerate"}
                        </button>
                      </div>
                    </div>

                    {/* Per-Chunk Instant Speed Control (Pitch-Preserving WSOLA) */}
                    <div className="studio-control-bg mb-2.5 flex flex-wrap items-center gap-2 rounded-xl border px-2.5 py-1.5">
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-studio-muted">
                        <Gauge size={13} />
                        Speed
                      </span>
                      <input
                        type="range"
                        min={MIN_CHUNK_SPEED}
                        max={MAX_CHUNK_SPEED}
                        step={0.05}
                        disabled={modalBusy}
                        value={draftSpeed}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          if (playingKey === activePlayKey) stopChunkPlayback();
                          setChunkSpeeds((prev) => ({ ...prev, [chunk.index]: next }));
                        }}
                        aria-label={`Segment #${chunk.index + 1} speed`}
                        className="w-28 sm:w-36"
                      />
                      <span
                        className={`min-w-[3rem] text-xs font-bold tabular-nums ${
                          Math.abs(draftSpeed - 1) >= 0.005 ? "text-studio-accent" : "text-studio-text"
                        }`}
                      >
                        {draftSpeed.toFixed(2)}x
                      </span>
                      {speedDirty && (
                        <button
                          type="button"
                          disabled={modalBusy}
                          onClick={() => void applyChunkSpeed(chunk.index)}
                          className="inline-flex items-center gap-1 rounded-lg bg-studio-accent px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-studio-accentHover disabled:opacity-45"
                        >
                          {isApplyingSpeed ? "Applying..." : "Apply Speed"}
                        </button>
                      )}
                      {(Math.abs(draftSpeed - 1) >= 0.005 || Math.abs(savedSpeed - 1) >= 0.005) && (
                        <button
                          type="button"
                          disabled={modalBusy}
                          onClick={() => {
                            if (Math.abs(savedSpeed - 1) >= 0.005) {
                              void applyChunkSpeed(chunk.index, 1);
                            } else {
                              if (playingKey === activePlayKey) stopChunkPlayback();
                              setChunkSpeeds((prev) => ({ ...prev, [chunk.index]: 1 }));
                            }
                          }}
                          className="studio-soft-chip-bg rounded-lg border px-2 py-1 text-[11px] font-semibold text-studio-muted transition hover:text-studio-text disabled:opacity-45"
                        >
                          Reset
                        </button>
                      )}
                      {speedDirty && !isApplyingSpeed && (
                        <span className="text-[11px] text-studio-muted">
                          Play previews {draftSpeed.toFixed(2)}x before saving
                        </span>
                      )}
                    </div>

                    {/* Per-Chunk Emotion & Vocalization Controls */}
                    <div className="mb-2.5 flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-muted">
                        <span>Emotion</span>
                        <select
                          value={selectedEmotion}
                          disabled={modalBusy}
                          onChange={(event) =>
                            setChunkEmotions((prev) => ({
                              ...prev,
                              [chunk.index]: event.target.value as VoiceEmotion
                            }))
                          }
                          className="studio-control-bg rounded-xl border px-2.5 py-1 text-xs font-semibold text-studio-text outline-none focus:border-studio-accent"
                        >
                          <optgroup label="Emotions">
                            {emotionOptions.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.label}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Delivery Styles">
                            {deliveryOptions.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.label}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </label>

                      <button
                        type="button"
                        onClick={() => setOpenCuePickerIndex(cuePickerOpen ? null : chunk.index)}
                        className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold transition ${
                          selectedCues.length > 0
                            ? "border-studio-accent/40 bg-studio-accent/12 text-studio-accent"
                            : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                        }`}
                      >
                        <Sparkles size={12} />
                        {selectedCues.length > 0 ? `Cues (${selectedCues.length}/${MAX_CUES_PER_CHUNK})` : "Add Cues"}
                      </button>

                      {selectedCues.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          {selectedCues.map((cue) => (
                            <span
                              key={cue}
                              className="inline-flex items-center gap-1 rounded-full bg-studio-accent/15 px-2 py-0.5 text-[11px] font-semibold text-studio-accent"
                            >
                              [{cue}]
                              <button
                                type="button"
                                onClick={() => toggleChunkVocalization(chunk.index, cue)}
                                aria-label={`Remove ${cue}`}
                                className="hover:text-red-500"
                              >
                                <X size={11} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {cuePickerOpen && (
                      <div className="studio-control-bg mb-2.5 rounded-xl border p-2.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11px] text-studio-muted">
                          <span>Select up to {MAX_CUES_PER_CHUNK} vocalization cues for next regenerate</span>
                          {selectedCues.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setChunkVocalizations((prev) => ({ ...prev, [chunk.index]: [] }))}
                              className="font-semibold text-red-600 hover:underline dark:text-red-300"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {VOCALIZATION_PRESETS.map((preset) => {
                            const active = selectedCues.includes(preset.id);
                            const disabled = !active && selectedCues.length >= MAX_CUES_PER_CHUNK;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                disabled={disabled}
                                onClick={() => toggleChunkVocalization(chunk.index, preset.id)}
                                title={preset.hint}
                                className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                                  active
                                    ? "border-studio-accent bg-studio-accent text-white"
                                    : "studio-soft-chip-bg text-studio-text hover:border-studio-accent/60 disabled:opacity-40"
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <textarea
                      value={chunkTexts[chunk.index] ?? chunk.text}
                      onChange={(event) =>
                        setChunkTexts((prev) => ({ ...prev, [chunk.index]: event.target.value }))
                      }
                      rows={2}
                      className="studio-control-bg w-full rounded-xl border px-3 py-2 text-sm text-studio-text focus:border-studio-accent focus:outline-none"
                    />

                    {/* Multi-Take A/B History Strip */}
                    {takeHistory.length > 1 && (
                      <div className="studio-control-bg mt-2.5 rounded-xl border p-2.5">
                        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-studio-muted">
                          <History size={12} />
                          <span>Saved Takes ({takeHistory.length}/5) — Listen A/B &amp; switch anytime</span>
                        </div>
                        <div className="grid gap-1.5">
                          {takeHistory.map((take) => {
                            const isActiveTake = take.id === activeTakeId;
                            const takePlayKey = `${chunk.index}:take:${take.id}`;
                            const isPlayingTake = playingKey === takePlayKey;
                            const isSwitchingTake = switchingKey === takePlayKey;

                            return (
                              <div
                                key={take.id}
                                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-xs ${
                                  isActiveTake
                                    ? "border-studio-accent/40 bg-studio-accent/10"
                                    : "studio-soft-chip-bg"
                                }`}
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-bold text-studio-text">Take #{take.id}</span>
                                  <span className="rounded-full border border-studio-border px-2 py-0.5 text-[11px] font-medium text-studio-muted">
                                    {normalizeVoiceEmotion(take.emotion)}
                                  </span>
                                  {take.vocalizations && take.vocalizations.length > 0 && (
                                    <span className="text-[11px] text-studio-accent">
                                      {take.vocalizations.map((v) => `[${v}]`).join(" ")}
                                    </span>
                                  )}
                                  <span className="text-[11px] tabular-nums text-studio-muted">
                                    {take.seconds.toFixed(1)}s
                                  </span>
                                  {take.medianF0Hz > 0 && (
                                    <span className="text-[11px] tabular-nums text-studio-muted">
                                      {take.medianF0Hz.toFixed(0)} Hz
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void togglePlayAudio(chunkJob.id, chunk.index, take.id)}
                                    className="studio-control-bg inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold text-studio-text hover:border-studio-accent/60"
                                  >
                                    {isPlayingTake ? <Pause size={11} /> : <Play size={11} />}
                                    {isPlayingTake ? "Stop" : "Play"}
                                  </button>
                                  {isActiveTake ? (
                                    <span className="inline-flex items-center gap-1 rounded-lg bg-studio-accent/15 px-2 py-1 text-[11px] font-semibold text-studio-accent">
                                      <Check size={11} /> Active
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={modalBusy}
                                      onClick={() => void switchTake(chunk.index, take.id)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-studio-accent/40 bg-studio-accent/10 px-2 py-1 text-[11px] font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-white disabled:opacity-45"
                                    >
                                      {isSwitchingTake ? "Switching..." : "Use Take"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* Listening QA Review Modal */}
      {reviewJob && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 px-4 backdrop-blur-sm">
          <section
            role="dialog"
            aria-modal="true"
            className="studio-card-bg w-full max-w-lg rounded-2xl border p-5 shadow-2xl"
          >
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-studio-text">Listening QA</h2>
                <p className="text-sm text-studio-muted">Score the generated voice after listening.</p>
              </div>
              <button
                type="button"
                onClick={() => setReviewJob(undefined)}
                aria-label="Close listening QA"
                className="studio-soft-chip-bg grid h-9 w-9 place-items-center rounded-xl border text-studio-muted transition hover:text-studio-text"
              >
                <X size={16} />
              </button>
            </div>
            <div className="grid gap-3">
              {(
                [
                  ["speakerSimilarity", "Speaker similarity"],
                  ["burmesePronunciation", "Burmese pronunciation"],
                  ["naturalness", "Naturalness"],
                  ["noise", "Clean audio"]
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="grid gap-2 text-sm font-medium text-studio-muted">
                  <span className="flex justify-between">
                    <span>{label}</span>
                    <strong className="tabular-nums text-studio-text">{review[key]}/5</strong>
                  </span>
                  <input
                    type="range"
                    min="1"
                    max="5"
                    step="1"
                    value={review[key]}
                    onChange={(event) => setReview((value) => ({ ...value, [key]: Number(event.target.value) }))}
                    className="w-full"
                  />
                </label>
              ))}
              <label className="studio-control-bg flex items-center justify-between rounded-xl border px-3 py-3 text-sm text-studio-muted">
                <span className="inline-flex items-center gap-2">
                  <CheckCircle2 size={15} className="text-studio-accent" /> Approve for production
                </span>
                <input
                  type="checkbox"
                  checked={review.approval === "approved"}
                  onChange={(event) =>
                    setReview((value) => ({ ...value, approval: event.target.checked ? "approved" : "review_needed" }))
                  }
                  className="h-4 w-4 accent-studio-accent"
                />
              </label>
              <textarea
                value={review.notes}
                onChange={(event) => setReview((value) => ({ ...value, notes: event.target.value }))}
                maxLength={1000}
                placeholder="Optional notes..."
                className="studio-control-bg min-h-20 rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
              />
              {reviewError && <p className="text-sm text-red-600 dark:text-red-300">{reviewError}</p>}
              <button
                type="button"
                onClick={() => void saveReview()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-studio-accent px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-studio-accentHover"
              >
                <Save size={15} /> Save Listening QA
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}