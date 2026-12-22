"use client";

import { Check, Gauge, History, Pause, Play, RefreshCw, Sparkles, Timer, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  EMOTION_PRESETS,
  normalizeVoiceEmotion,
  VOCALIZATION_PRESETS
} from "@/lib/script/emotion-tags";
import type { VoiceEmotion, VoiceVocalization } from "@/lib/types";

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
  clippedRatio?: number;
  qaWarning?: string;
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
  clippedRatio?: number;
  qaWarning?: string;
}

interface ChunkEditorModalProps {
  job: { id: string; title: string };
  onClose: () => void;
  onMasterAudioUpdated: (jobId: string, version: number) => void;
}

const emotionOptions = EMOTION_PRESETS.filter((item) => item.category === "emotion");
const deliveryOptions = EMOTION_PRESETS.filter((item) => item.category === "delivery");
const MAX_CUES_PER_CHUNK = 3;
const MIN_CHUNK_SPEED = 0.8;
const MAX_CHUNK_SPEED = 1.25;
const INLINE_PAUSE_PRESETS = [
  { label: "+0.3s", tag: "[pause 0.3s]" },
  { label: "+0.5s", tag: "[pause 0.5s]" },
  { label: "+0.8s", tag: "[pause 0.8s]" },
  { label: "+1.2s", tag: "[pause 1.2s]" },
  { label: "+1.8s", tag: "[pause 1.8s]" }
];
const INLINE_PAUSE_COUNT_REGEX = /\[pause(?:\s+\d+(?:\.\d+)?\s*(?:ms|s)?)?\]/gi;
const CHUNK_PAUSE_OPTIONS = [
  { value: "", label: "Auto" },
  { value: "300", label: "0.3s" },
  { value: "500", label: "0.5s" },
  { value: "800", label: "0.8s" },
  { value: "1200", label: "1.2s" },
  { value: "1800", label: "1.8s" },
  { value: "2500", label: "2.5s" }
];

function normalizeSpeedValue(speed: number | undefined) {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return 1;
  return Math.round(Math.min(MAX_CHUNK_SPEED, Math.max(MIN_CHUNK_SPEED, speed)) * 100) / 100;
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

export function ChunkEditorModal({ job, onClose, onMasterAudioUpdated }: ChunkEditorModalProps) {
  const [chunks, setChunks] = useState<ChunkItem[]>([]);
  const [chunkTexts, setChunkTexts] = useState<Record<number, string>>({});
  const [chunkEmotions, setChunkEmotions] = useState<Record<number, VoiceEmotion>>({});
  const [chunkVocalizations, setChunkVocalizations] = useState<Record<number, VoiceVocalization[]>>({});
  const [chunkSpeeds, setChunkSpeeds] = useState<Record<number, number>>({});
  const [openCuePickerIndex, setOpenCuePickerIndex] = useState<number | null>(null);
  const [chunksLoading, setChunksLoading] = useState(true);
  const [chunksError, setChunksError] = useState("");
  const [chunksStatus, setChunksStatus] = useState("");
  const [regeneratingIndex, setRegeneratingIndex] = useState<number | null>(null);
  const [applyingSpeedIndex, setApplyingSpeedIndex] = useState<number | null>(null);
  const [applyingPauseIndex, setApplyingPauseIndex] = useState<number | null>(null);
  const [openPausePickerIndex, setOpenPausePickerIndex] = useState<number | null>(null);
  const textareaRefs = useRef<Record<number, HTMLTextAreaElement | null>>({});
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [chunkAudioVersions, setChunkAudioVersions] = useState<Record<number, number>>({});
  const chunkAudioRef = useRef<HTMLAudioElement | null>(null);

  const stopChunkPlayback = useCallback(() => {
    if (chunkAudioRef.current) {
      chunkAudioRef.current.pause();
      chunkAudioRef.current = null;
    }
    setPlayingKey(null);
  }, []);

  // Proper top-level cleanup so chunk audio always stops on modal close or tab switch
  useEffect(() => {
    return () => stopChunkPlayback();
  }, [stopChunkPlayback]);

  useEffect(() => {
    let cancelled = false;
    stopChunkPlayback();
    setChunks([]);
    setChunkTexts({});
    setChunkEmotions({});
    setChunkVocalizations({});
    setChunkSpeeds({});
    setOpenCuePickerIndex(null);
    setChunksError("");
    setChunksStatus("");
    setChunksLoading(true);

    void (async () => {
      try {
        const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks`, { cache: "no-store" });
        const data = (await response.json()) as { available?: boolean; chunks?: ChunkItem[]; error?: string };
        if (cancelled) return;
        if (!response.ok || !data.available || !data.chunks?.length) {
          setChunksError("No saved audio segments were found for this project yet.");
          return;
        }
        setChunks(data.chunks);
        const textMap: Record<number, string> = {};
        const emotionMap: Record<number, VoiceEmotion> = {};
        const cueMap: Record<number, VoiceVocalization[]> = {};
        const speedMap: Record<number, number> = {};
        for (const item of data.chunks) {
          textMap[item.index] = item.text;
          emotionMap[item.index] = normalizeVoiceEmotion(item.emotion);
          cueMap[item.index] = item.vocalizations ? [...item.vocalizations] : [];
          speedMap[item.index] = normalizeSpeedValue(item.speed);
        }
        setChunkTexts(textMap);
        setChunkEmotions(emotionMap);
        setChunkVocalizations(cueMap);
        setChunkSpeeds(speedMap);
      } catch {
        if (!cancelled) setChunksError("Could not load segments for this job.");
      } finally {
        if (!cancelled) setChunksLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [job.id, stopChunkPlayback]);

  function handleClose() {
    stopChunkPlayback();
    onClose();
  }

  async function togglePlayAudio(index: number, takeId?: number) {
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
    const audio = new Audio(`/api/history/${encodeURIComponent(job.id)}/chunks/${index}?${params.toString()}`);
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
      if (current.length >= MAX_CUES_PER_CHUNK) return prev;
      return { ...prev, [index]: [...current, cue] };
    });
  }

  async function regenerateChunk(index: number) {
    if (regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null) return;
    stopChunkPlayback();
    setRegeneratingIndex(index);
    setChunksError("");
    const currentChunk = chunks.find((item) => item.index === index);
    const emotion = chunkEmotions[index] ?? normalizeVoiceEmotion(currentChunk?.emotion);
    const vocalizations = chunkVocalizations[index] ?? [];
    setChunksStatus(`Regenerating segment #${index + 1} [${emotion}] and re-merging master WAV...`);

    try {
      const response = await fetch(
        `/api/history/${encodeURIComponent(job.id)}/chunks/${index}/regenerate`,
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
      onMasterAudioUpdated(job.id, now);
      const newTakeId = data.chunk?.activeTakeId ?? data.chunk?.takes;
      setChunksStatus(`Segment #${index + 1} saved as Take #${newTakeId ?? "?"} and master audio re-merged.`);
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not regenerate segment.");
      setChunksStatus("");
    } finally {
      setRegeneratingIndex(null);
    }
  }

  async function applyChunkSpeed(index: number, overrideSpeed?: number) {
    if (regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null) return;
    const currentChunk = chunks.find((item) => item.index === index);
    const targetSpeed = normalizeSpeedValue(overrideSpeed ?? chunkSpeeds[index] ?? currentChunk?.speed);
    stopChunkPlayback();
    setApplyingSpeedIndex(index);
    setChunksError("");
    setChunksStatus(`Applying ${targetSpeed.toFixed(2)}x speed to segment #${index + 1} and re-merging master WAV...`);

    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks/${index}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ speed: targetSpeed })
      });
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
      onMasterAudioUpdated(job.id, now);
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

  function insertInlinePause(chunkIndex: number, fallbackText: string, tag: string) {
    const current = chunkTexts[chunkIndex] ?? fallbackText;
    const textarea = textareaRefs.current[chunkIndex];
    if (!textarea) {
      const sep = current.length > 0 && !/\s$/.test(current) ? " " : "";
      setChunkTexts((prev) => ({ ...prev, [chunkIndex]: `${current}${sep}${tag} ` }));
      return;
    }

    const start = textarea.selectionStart ?? current.length;
    const end = textarea.selectionEnd ?? start;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const leadSpace = before.length > 0 && !/\s$/.test(before) ? " " : "";
    const trailSpace = after.length > 0 && !/^\s/.test(after) ? " " : " ";
    const nextValue = `${before}${leadSpace}${tag}${trailSpace}${after}`;
    const nextCursor = before.length + leadSpace.length + tag.length + trailSpace.length;

    setChunkTexts((prev) => ({ ...prev, [chunkIndex]: nextValue }));
    window.requestAnimationFrame(() => {
      const el = textareaRefs.current[chunkIndex];
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  async function applyChunkPause(index: number, nextPauseMs: number | null) {
    if (regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null || applyingPauseIndex !== null) return;
    stopChunkPlayback();
    setApplyingPauseIndex(index);
    setChunksError("");
    setChunksStatus(
      nextPauseMs
        ? `Setting pause after segment #${index + 1} to ${(nextPauseMs / 1000).toFixed(1)}s and re-merging master WAV...`
        : `Resetting pause after segment #${index + 1} to Auto and re-merging master WAV...`
    );

    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks/${index}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pauseAfterMs: nextPauseMs })
      });
      const data = (await response.json()) as {
        ok?: boolean;
        chunks?: ChunkItem[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.chunks) {
        throw new Error(data.error || "Could not update segment pause.");
      }

      const now = Date.now();
      setChunks(data.chunks);
      onMasterAudioUpdated(job.id, now);
      setChunksStatus(
        nextPauseMs
          ? `Pause after segment #${index + 1} set to ${(nextPauseMs / 1000).toFixed(1)}s. Master audio re-merged.`
          : `Pause after segment #${index + 1} reset to Auto. Master audio re-merged.`
      );
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not update segment pause.");
      setChunksStatus("");
    } finally {
      setApplyingPauseIndex(null);
    }
  }

  async function switchTake(index: number, takeId: number) {
    if (regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null) return;
    const key = `${index}:take:${takeId}`;
    stopChunkPlayback();
    setSwitchingKey(key);
    setChunksError("");
    setChunksStatus(`Switching segment #${index + 1} to Take #${takeId} and re-merging master WAV...`);

    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks/${index}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ takeId })
      });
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
      onMasterAudioUpdated(job.id, now);
      setChunksStatus(`Segment #${index + 1} switched to Take #${takeId}. Master audio updated.`);
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not switch take.");
      setChunksStatus("");
    } finally {
      setSwitchingKey(null);
    }
  }

  const [showFlaggedOnly, setShowFlaggedOnly] = useState(false);
  const neutralChunks = chunks.filter((chunk) => !isExpressiveChunk(chunk));
  const baselinePool = neutralChunks.length > 0 ? neutralChunks : chunks;
  const medianCps = medianValue(baselinePool.map((c) => c.charsPerSecond).filter((v) => v > 0));
  const medianF0 = medianValue(baselinePool.map((c) => c.medianF0Hz).filter((v) => v > 0));
  const modalBusy = regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null || applyingPauseIndex !== null;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (openCuePickerIndex !== null || openPausePickerIndex !== null) {
        event.preventDefault();
        setOpenCuePickerIndex(null);
        setOpenPausePickerIndex(null);
        return;
      }
      if (!modalBusy) {
        event.preventDefault();
        stopChunkPlayback();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [modalBusy, openCuePickerIndex, openPausePickerIndex, stopChunkPlayback, onClose]);
  const isChunkFlagged = (chunk: ChunkItem) => {
    if (chunk.qaWarning) return true;
    const expressive = isExpressiveChunk(chunk);
    if (expressive) return false;
    const paceDrift =
      medianCps > 0 ? Math.max(chunk.charsPerSecond / medianCps, medianCps / chunk.charsPerSecond) : 1;
    const pitchSemitones =
      medianF0 > 0 && chunk.medianF0Hz > 0 ? Math.abs(12 * Math.log2(chunk.medianF0Hz / medianF0)) : 0;
    return paceDrift > 1.22 || pitchSemitones > 2.2;
  };
  const flaggedCount = chunks.filter(isChunkFlagged).length;
  const visibleChunks = showFlaggedOnly ? chunks.filter(isChunkFlagged) : chunks;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 px-4 py-6 backdrop-blur-sm">
      <section
        role="dialog"
        aria-modal="true"
        className="studio-card-bg flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border p-5 shadow-2xl"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-studio-text">Segment Studio — {job.title}</h2>
            <p className="text-xs text-studio-muted">
              Fine-tune per-segment speed instantly (no regenerate), edit text/emotion/cues, or switch among up to 5 saved takes.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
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

        {!chunksLoading && flaggedCount > 0 && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs">
            <span className="font-medium text-amber-700 dark:text-amber-300">
              {flaggedCount} segment{flaggedCount > 1 ? "s" : ""} flagged by QA check — review or regenerate for steadier output.
            </span>
            <button
              type="button"
              onClick={() => setShowFlaggedOnly((prev) => !prev)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                showFlaggedOnly
                  ? "border-amber-500 bg-amber-500 text-slate-950"
                  : "border-amber-500/40 text-amber-700 hover:bg-amber-500/15 dark:text-amber-200"
              }`}
            >
              {showFlaggedOnly ? "Showing Flagged Only" : `Show Flagged Only (${flaggedCount})`}
            </button>
          </div>
        )}
        <div className="grid flex-1 gap-3 overflow-y-auto pr-1">
          {chunksLoading && <p className="py-6 text-center text-sm text-studio-muted">Loading segments...</p>}
          {visibleChunks.map((chunk) => {
            const expressive = isExpressiveChunk(chunk);
            const paceDrift =
              medianCps > 0 ? Math.max(chunk.charsPerSecond / medianCps, medianCps / chunk.charsPerSecond) : 1;
            const pitchSemitones =
              medianF0 > 0 && chunk.medianF0Hz > 0 ? Math.abs(12 * Math.log2(chunk.medianF0Hz / medianF0)) : 0;
            const flagged = Boolean(chunk.qaWarning) || (!expressive && (paceDrift > 1.22 || pitchSemitones > 2.2));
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
                  flagged ? "border-amber-500/40 bg-amber-500/5" : "studio-nested-card-bg"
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
                    {chunk.qaWarning && (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        QA: {chunk.qaWarning}
                      </span>
                    )}
                    <span className="hidden">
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
                      onClick={() => void togglePlayAudio(chunk.index)}
                      className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
                    >
                      {isPlayingActive ? <Pause size={13} /> : <Play size={13} />}
                      {isPlayingActive ? "Stop" : "Play"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void regenerateChunk(chunk.index)}
                      disabled={modalBusy}
                      className="inline-flex items-center gap-1 rounded-xl bg-studio-accent px-3 py-1.5 text-xs font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:cursor-not-allowed disabled:opacity-50"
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
                      className="inline-flex items-center gap-1 rounded-lg bg-studio-accent px-2.5 py-1 text-[11px] font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:opacity-45"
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

                  {chunk.index < chunks.length - 1 && (
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-muted">
                      <span>Pause after</span>
                      <select
                        value={chunk.pauseAfterMs ? String(chunk.pauseAfterMs) : ""}
                        disabled={modalBusy}
                        onChange={(event) => {
                          const raw = event.target.value;
                          void applyChunkPause(chunk.index, raw ? Number(raw) : null);
                        }}
                        className="studio-control-bg rounded-xl border px-2.5 py-1 text-xs font-semibold text-studio-text outline-none focus:border-studio-accent"
                      >
                        {CHUNK_PAUSE_OPTIONS.map((opt) => (
                          <option key={opt.value || "auto"} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                        {chunk.pauseAfterMs &&
                          !CHUNK_PAUSE_OPTIONS.some((opt) => opt.value === String(chunk.pauseAfterMs)) && (
                            <option value={String(chunk.pauseAfterMs)}>
                              {(chunk.pauseAfterMs / 1000).toFixed(1)}s
                            </option>
                          )}
                      </select>
                    </label>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setOpenPausePickerIndex(null);
                      setOpenCuePickerIndex(cuePickerOpen ? null : chunk.index);
                    }}
                    className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold transition ${
                      selectedCues.length > 0
                        ? "border-studio-accent/40 bg-studio-accent/12 text-studio-accent"
                        : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                    }`}
                  >
                    <Sparkles size={12} />
                    {selectedCues.length > 0 ? `Cues (${selectedCues.length}/${MAX_CUES_PER_CHUNK})` : "Add Cues"}
                  </button>

                  {(() => {
                    const inlinePauseMatches = (chunkTexts[chunk.index] ?? chunk.text).match(INLINE_PAUSE_COUNT_REGEX);
                    const inlinePauseCount = inlinePauseMatches ? inlinePauseMatches.length : 0;
                    const pausePickerOpen = openPausePickerIndex === chunk.index;
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          setOpenCuePickerIndex(null);
                          setOpenPausePickerIndex(pausePickerOpen ? null : chunk.index);
                        }}
                        title="Insert an inline [pause ...] tag anywhere inside this segment text"
                        className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold transition ${
                          pausePickerOpen || inlinePauseCount > 0
                            ? "border-studio-accent/40 bg-studio-accent/12 text-studio-accent"
                            : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                        }`}
                      >
                        <Timer size={12} />
                        {inlinePauseCount > 0 ? `Pause (${inlinePauseCount})` : "+ Pause"}
                      </button>
                    );
                  })()}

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
                      <span>Place cursor in the text below and click a native VoxCPM2 cue, then click Regenerate</span>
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
                      {VOCALIZATION_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertInlinePause(chunk.index, chunk.text, preset.tag)}
                          title={`${preset.hint} — inserts ${preset.tag} at cursor`}
                          className="studio-soft-chip-bg rounded-lg border px-2.5 py-1 text-[11px] font-semibold text-studio-text transition hover:border-studio-accent/60 hover:bg-studio-accent/15 hover:text-studio-accent"
                        >
                          {preset.label} <span className="font-mono text-[10px] opacity-70">{preset.tag}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {openPausePickerIndex === chunk.index && (
                  <div className="studio-control-bg mb-2.5 rounded-xl border p-2.5">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-studio-muted">
                      <span>Place cursor in the text below, pick a pause, then click Regenerate</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {INLINE_PAUSE_PRESETS.map((preset) => (
                        <button
                          key={preset.tag}
                          type="button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertInlinePause(chunk.index, chunk.text, preset.tag)}
                          title={`Insert ${preset.tag} at cursor`}
                          className="studio-soft-chip-bg rounded-lg border px-2.5 py-1 text-[11px] font-semibold text-studio-text transition hover:border-studio-accent/60 hover:bg-studio-accent/15 hover:text-studio-accent"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <textarea
                  ref={(el) => {
                    textareaRefs.current[chunk.index] = el;
                  }}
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
                              isActiveTake ? "border-studio-accent/40 bg-studio-accent/10" : "studio-soft-chip-bg"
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
                                onClick={() => void togglePlayAudio(chunk.index, take.id)}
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
                                  className="inline-flex items-center gap-1 rounded-lg border border-studio-accent/40 bg-studio-accent/10 px-2 py-1 text-[11px] font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast disabled:opacity-45"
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
  );
}