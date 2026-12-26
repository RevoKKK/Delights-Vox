"use client";

import { BookPlus, Check, Gauge, History, ListMusic, Merge, Pause, Play, RefreshCw, Scissors, Search, Sparkles, Square, Timer, Users, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  EMOTION_PRESETS,
  normalizeVoiceEmotion,
  VOCALIZATION_PRESETS
} from "@/lib/script/emotion-tags";
import { getSpeakerColorStyle } from "@/lib/script/dialogue-utils";
import type { SpeakerConfig, VoiceEmotion, VoiceVocalization } from "@/lib/types";

interface ChunkTakeItem {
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

interface ChunkItem {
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

interface ChunkEditorModalProps {
  job: { id: string; title: string };
  onClose: () => void;
  onMasterAudioUpdated: (jobId: string, version: number) => void;
  onLexiconSaved?: () => void;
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
  { value: "-250", label: "Overlap -0.25s" },
  { value: "-150", label: "Overlap -0.15s" },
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

export function ChunkEditorModal({ job, onClose, onMasterAudioUpdated, onLexiconSaved }: ChunkEditorModalProps) {
  const [chunks, setChunks] = useState<ChunkItem[]>([]);
  const [chunkTexts, setChunkTexts] = useState<Record<number, string>>({});
  const [chunkEmotions, setChunkEmotions] = useState<Record<number, VoiceEmotion>>({});
  const [chunkVocalizations, setChunkVocalizations] = useState<Record<number, VoiceVocalization[]>>({});
  const [chunkSpeeds, setChunkSpeeds] = useState<Record<number, number>>({});
  const [projectSpeakers, setProjectSpeakers] = useState<SpeakerConfig[]>([]);
  const [chunkSpeakers, setChunkSpeakers] = useState<Record<number, string>>({});
  const [speakerFilter, setSpeakerFilter] = useState<string>("all");
  const [openCuePickerIndex, setOpenCuePickerIndex] = useState<number | null>(null);
  const [chunksLoading, setChunksLoading] = useState(true);
  const [chunksError, setChunksError] = useState("");
  const [chunksStatus, setChunksStatus] = useState("");
  const [regeneratingIndex, setRegeneratingIndex] = useState<number | null>(null);
  const [applyingSpeedIndex, setApplyingSpeedIndex] = useState<number | null>(null);
  const [applyingPauseIndex, setApplyingPauseIndex] = useState<number | null>(null);
  const [openPausePickerIndex, setOpenPausePickerIndex] = useState<number | null>(null);
  const [structuralBusyIndex, setStructuralBusyIndex] = useState<number | null>(null);
  const [openLexiconIndex, setOpenLexiconIndex] = useState<number | null>(null);
  const [lexSource, setLexSource] = useState("");
  const [lexSpoken, setLexSpoken] = useState("");
  const [savingLexicon, setSavingLexicon] = useState(false);
  const [filterMode, setFilterMode] = useState<"all" | "flagged" | "edited" | "expressive">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [autoPlayNext, setAutoPlayNext] = useState(true);
  const [activeChunkIndex, setActiveChunkIndex] = useState<number>(0);
  const [confirmDiscardKey, setConfirmDiscardKey] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);
  const batchCancelRef = useRef(false);
  const autoPlayNextRef = useRef(true);
  autoPlayNextRef.current = autoPlayNext;
  const visibleChunksRef = useRef<ChunkItem[]>([]);
  const chunkCardRefs = useRef<Record<number, HTMLDivElement | null>>({});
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

  // Proper top-level cleanup & global overlap guard
  useEffect(() => {
    const onOtherPlay = (event: Event) => {
      const detail = (event as CustomEvent<{ sourceId?: string }>).detail;
      if (detail?.sourceId === "chunk-editor") return;
      stopChunkPlayback();
    };
    window.addEventListener("delights-vox-audio-play", onOtherPlay);
    return () => {
      window.removeEventListener("delights-vox-audio-play", onOtherPlay);
      stopChunkPlayback();
    };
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
    setOpenPausePickerIndex(null);
    setOpenLexiconIndex(null);
    setChunksError("");
    setChunksStatus("");
    setChunksLoading(true);

    void (async () => {
      try {
        const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks`, { cache: "no-store" });
        const data = (await response.json()) as { available?: boolean; chunks?: ChunkItem[]; speakers?: SpeakerConfig[]; error?: string };
        if (cancelled) return;
        if (!response.ok || !data.available || !data.chunks?.length) {
          setChunksError("No saved audio segments were found for this project yet.");
          return;
        }
        setChunks(data.chunks);
        setProjectSpeakers(Array.isArray(data.speakers) ? data.speakers : []);
        const textMap: Record<number, string> = {};
        const emotionMap: Record<number, VoiceEmotion> = {};
        const cueMap: Record<number, VoiceVocalization[]> = {};
        const speedMap: Record<number, number> = {};
        const spkMap: Record<number, string> = {};
        for (const item of data.chunks) {
          textMap[item.index] = item.text;
          emotionMap[item.index] = normalizeVoiceEmotion(item.emotion);
          cueMap[item.index] = item.vocalizations ? [...item.vocalizations] : [];
          speedMap[item.index] = normalizeSpeedValue(item.speed);
          if (item.speakerId) spkMap[item.index] = item.speakerId;
        }
        setChunkTexts(textMap);
        setChunkEmotions(emotionMap);
        setChunkVocalizations(cueMap);
        setChunkSpeeds(speedMap);
        setChunkSpeakers(spkMap);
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
    setActiveChunkIndex(index);
    const audio = new Audio(`/api/history/${encodeURIComponent(job.id)}/chunks/${index}?${params.toString()}`);
    chunkAudioRef.current = audio;
    audio.onended = () => {
      setPlayingKey(null);
      if (!takeId && autoPlayNextRef.current) {
        const list = visibleChunksRef.current;
        const pos = list.findIndex((c) => c.index === index);
        if (pos >= 0 && pos + 1 < list.length) {
          const nextIdx = list[pos + 1].index;
          setActiveChunkIndex(nextIdx);
          chunkCardRefs.current[nextIdx]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          void togglePlayAudioRef.current(nextIdx);
        }
      }
    };
    audio.onerror = () => setPlayingKey(null);
    try {
      window.dispatchEvent(new CustomEvent("delights-vox-audio-play", { detail: { sourceId: "chunk-editor" } }));
      await audio.play();
      setPlayingKey(key);
    } catch {
      setPlayingKey(null);
    }
  }

  const togglePlayAudioRef = useRef(togglePlayAudio);
  togglePlayAudioRef.current = togglePlayAudio;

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
    if (regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null || structuralBusyIndex !== null) return;
    stopChunkPlayback();
    setRegeneratingIndex(index);
    setChunksError("");
    const currentChunk = chunks.find((item) => item.index === index);
    const draftText = (chunkTexts[index] ?? currentChunk?.text ?? "").trim();
    if (!draftText) {
      setChunksError(`Segment #${index + 1} text cannot be empty.`);
      setRegeneratingIndex(null);
      return;
    }
    const emotion = chunkEmotions[index] ?? normalizeVoiceEmotion(currentChunk?.emotion);
    const vocalizations = chunkVocalizations[index] ?? [];
    const speakerId = chunkSpeakers[index] ?? currentChunk?.speakerId;
    setChunksStatus(`Regenerating segment #${index + 1} [${emotion}] and re-merging master WAV...`);

    try {
      const response = await fetch(
        `/api/history/${encodeURIComponent(job.id)}/chunks/${index}/regenerate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: draftText,
            emotion,
            vocalizations,
            speakerId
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
        if (data.chunk.speakerId) {
          setChunkSpeakers((prev) => ({ ...prev, [index]: data.chunk!.speakerId! }));
        }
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
    if (regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null || structuralBusyIndex !== null) return;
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
        ? nextPauseMs < 0
          ? `Setting overlap after segment #${index + 1} to ${nextPauseMs}ms and re-merging master WAV...`
          : `Setting pause after segment #${index + 1} to ${(nextPauseMs / 1000).toFixed(1)}s and re-merging master WAV...`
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
          ? nextPauseMs < 0
            ? `Overlap after segment #${index + 1} set to ${nextPauseMs}ms. Master audio re-merged.`
            : `Pause after segment #${index + 1} set to ${(nextPauseMs / 1000).toFixed(1)}s. Master audio re-merged.`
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
    if (regeneratingIndex !== null || switchingKey !== null || applyingSpeedIndex !== null || structuralBusyIndex !== null) return;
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

  function syncAllChunkDrafts(nextChunks: ChunkItem[], versionStamp: number) {
    setChunks(nextChunks);
    const textMap: Record<number, string> = {};
    const emotionMap: Record<number, VoiceEmotion> = {};
    const cueMap: Record<number, VoiceVocalization[]> = {};
    const speedMap: Record<number, number> = {};
    const versionMap: Record<number, number> = {};
    for (const item of nextChunks) {
      textMap[item.index] = item.text;
      emotionMap[item.index] = normalizeVoiceEmotion(item.emotion);
      cueMap[item.index] = item.vocalizations ? [...item.vocalizations] : [];
      speedMap[item.index] = normalizeSpeedValue(item.speed);
      versionMap[item.index] = versionStamp;
    }
    setChunkTexts(textMap);
    setChunkEmotions(emotionMap);
    setChunkVocalizations(cueMap);
    setChunkSpeeds(speedMap);
    setChunkAudioVersions(versionMap);
  }

  async function splitChunkAtCursor(index: number) {
    if (modalBusy) return;
    const currentChunk = chunks.find((item) => item.index === index);
    const fullText = chunkTexts[index] ?? currentChunk?.text ?? "";
    const textarea = textareaRefs.current[index];
    const cursor = textarea ? (textarea.selectionStart ?? 0) : 0;

    if (!textarea || cursor <= 0 || cursor >= fullText.length) {
      setChunksError(`Place the cursor inside segment #${index + 1} text where you want to split, then click Split.`);
      return;
    }

    const leftText = fullText.slice(0, cursor).trim();
    const rightText = fullText.slice(cursor).trim();
    if (!leftText || !rightText) {
      setChunksError(`Both halves of segment #${index + 1} must contain spoken text to split.`);
      return;
    }

    stopChunkPlayback();
    setStructuralBusyIndex(index);
    setOpenCuePickerIndex(null);
    setOpenPausePickerIndex(null);
    setOpenLexiconIndex(null);
    setChunksError("");
    const emotion = chunkEmotions[index] ?? normalizeVoiceEmotion(currentChunk?.emotion);
    const vocalizations = chunkVocalizations[index] ?? [];
    setChunksStatus(`Splitting segment #${index + 1} into 2 segments and re-merging master WAV...`);

    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks/${index}/split`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leftText, rightText, emotion, vocalizations })
      });
      const data = (await response.json()) as { ok?: boolean; chunks?: ChunkItem[]; error?: string };
      if (!response.ok || !data.ok || !data.chunks) {
        throw new Error(data.error || "Could not split segment.");
      }
      const now = Date.now();
      syncAllChunkDrafts(data.chunks, now);
      onMasterAudioUpdated(job.id, now);
      setChunksStatus(`Split segment #${index + 1} into #${index + 1} & #${index + 2}. Master audio re-merged.`);
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not split segment.");
      setChunksStatus("");
    } finally {
      setStructuralBusyIndex(null);
    }
  }

  async function mergeChunkWithNext(index: number) {
    if (modalBusy || index + 1 >= chunks.length) return;
    const currentChunk = chunks.find((item) => item.index === index);
    const nextChunk = chunks.find((item) => item.index === index + 1);
    if (!currentChunk || !nextChunk) return;

    const leftText = (chunkTexts[index] ?? currentChunk.text).trim();
    const rightText = (chunkTexts[index + 1] ?? nextChunk.text).trim();
    const mergedText = `${leftText} ${rightText}`.trim();
    if (!mergedText || mergedText.length > 1000) {
      setChunksError("Merged segment text must be between 1 and 1,000 characters.");
      return;
    }

    stopChunkPlayback();
    setStructuralBusyIndex(index);
    setOpenCuePickerIndex(null);
    setOpenPausePickerIndex(null);
    setOpenLexiconIndex(null);
    setChunksError("");
    const emotion = chunkEmotions[index] ?? normalizeVoiceEmotion(currentChunk.emotion);
    const vocalizations = chunkVocalizations[index] ?? [];
    setChunksStatus(`Merging segments #${index + 1} & #${index + 2} and re-merging master WAV...`);

    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks/${index}/merge-next`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: mergedText, emotion, vocalizations })
      });
      const data = (await response.json()) as { ok?: boolean; chunks?: ChunkItem[]; error?: string };
      if (!response.ok || !data.ok || !data.chunks) {
        throw new Error(data.error || "Could not merge segments.");
      }
      const now = Date.now();
      syncAllChunkDrafts(data.chunks, now);
      onMasterAudioUpdated(job.id, now);
      setChunksStatus(`Merged segments #${index + 1} & #${index + 2} into #${index + 1}. Master audio re-merged.`);
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not merge segments.");
      setChunksStatus("");
    } finally {
      setStructuralBusyIndex(null);
    }
  }

  function openQuickLexicon(chunkIndex: number, fallbackText: string) {
    if (openLexiconIndex === chunkIndex) {
      setOpenLexiconIndex(null);
      return;
    }
    setOpenCuePickerIndex(null);
    setOpenPausePickerIndex(null);
    const textarea = textareaRefs.current[chunkIndex];
    const current = chunkTexts[chunkIndex] ?? fallbackText;
    let selected = "";
    if (textarea && textarea.selectionEnd > textarea.selectionStart) {
      selected = current.slice(textarea.selectionStart, textarea.selectionEnd).trim();
    }
    setLexSource(selected);
    setLexSpoken("");
    setOpenLexiconIndex(chunkIndex);
  }

  async function saveQuickLexicon(chunkIndex: number, applyToChunk: boolean) {
    const src = lexSource.trim();
    const spk = lexSpoken.trim();
    if (!src || !spk) {
      setChunksError("Enter both the original word and spoken pronunciation to save to Lexicon.");
      return;
    }
    setSavingLexicon(true);
    setChunksError("");
    try {
      const response = await fetch("/api/settings/burmese-lexicon/entry", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: src, spoken: spk, note: "Added from Chunk Editor" })
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not save lexicon entry.");
      }
      if (applyToChunk) {
        const currentChunk = chunks.find((item) => item.index === chunkIndex);
        const currentText = chunkTexts[chunkIndex] ?? currentChunk?.text ?? "";
        const nextText = currentText.split(src).join(spk);
        setChunkTexts((prev) => ({ ...prev, [chunkIndex]: nextText }));
      }
      onLexiconSaved?.();
      setOpenLexiconIndex(null);
      setLexSource("");
      setLexSpoken("");
      setChunksStatus(
        applyToChunk
          ? `Saved "${src} → ${spk}" to Lexicon and updated segment #${chunkIndex + 1} text. Click Regenerate to apply.`
          : `Saved "${src} → ${spk}" to Burmese Lexicon for future scripts.`
      );
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Could not save lexicon entry.");
    } finally {
      setSavingLexicon(false);
    }
  }

  const neutralChunks = chunks.filter((chunk) => !isExpressiveChunk(chunk));
  const baselinePool = neutralChunks.length > 0 ? neutralChunks : chunks;
  const medianCps = medianValue(baselinePool.map((c) => c.charsPerSecond).filter((v) => v > 0));
  const medianF0 = medianValue(baselinePool.map((c) => c.medianF0Hz).filter((v) => v > 0));

  const speakerIndexMap = new Map<string, number>();
  projectSpeakers.forEach((s, idx) => speakerIndexMap.set(s.id, idx));

  const perSpeakerBaseline = new Map<string, { cps: number; f0: number }>();
  if (projectSpeakers.length >= 2) {
    for (const sp of projectSpeakers) {
      const spNeutral = baselinePool.filter((c) => c.speakerId === sp.id);
      const pool = spNeutral.length > 0 ? spNeutral : chunks.filter((c) => c.speakerId === sp.id);
      perSpeakerBaseline.set(sp.id, {
        cps: medianValue(pool.map((c) => c.charsPerSecond).filter((v) => v > 0)),
        f0: medianValue(pool.map((c) => c.medianF0Hz).filter((v) => v > 0))
      });
    }
  }
  const getChunkBaselines = (chunk: ChunkItem) => {
    if (chunk.speakerId && perSpeakerBaseline.has(chunk.speakerId)) {
      return perSpeakerBaseline.get(chunk.speakerId)!;
    }
    return { cps: medianCps, f0: medianF0 };
  };
  const modalBusy =
    regeneratingIndex !== null ||
    switchingKey !== null ||
    applyingSpeedIndex !== null ||
    applyingPauseIndex !== null ||
    structuralBusyIndex !== null ||
    batchProgress !== null;

  const isChunkEdited = (chunk: ChunkItem) => {
    const draft = chunkTexts[chunk.index] ?? chunk.text;
    const emo = chunkEmotions[chunk.index] ?? normalizeVoiceEmotion(chunk.emotion);
    const cues = chunkVocalizations[chunk.index] ?? [];
    const spk = chunkSpeakers[chunk.index] ?? chunk.speakerId;
    return (
      draft.trim() !== chunk.text.trim() ||
      emo !== normalizeVoiceEmotion(chunk.emotion) ||
      cues.join(",") !== (chunk.vocalizations ?? []).join(",") ||
      (Boolean(chunk.speakerId) && spk !== chunk.speakerId)
    );
  };

  const isChunkFlagged = (chunk: ChunkItem) => {
    if (chunk.qaWarning) return true;
    const expressive = isExpressiveChunk(chunk);
    if (expressive) return false;
    const base = getChunkBaselines(chunk);
    const paceDrift =
      base.cps > 0 ? Math.max(chunk.charsPerSecond / base.cps, base.cps / chunk.charsPerSecond) : 1;
    const pitchSemitones =
      base.f0 > 0 && chunk.medianF0Hz > 0 ? Math.abs(12 * Math.log2(chunk.medianF0Hz / base.f0)) : 0;
    return paceDrift > 1.22 || pitchSemitones > 2.2;
  };

  const flaggedChunks = chunks.filter(isChunkFlagged);
  const flaggedCount = flaggedChunks.length;
  const editedCount = chunks.filter(isChunkEdited).length;
  const expressiveCount = chunks.filter(isExpressiveChunk).length;

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const visibleChunks = chunks.filter((chunk) => {
    if (filterMode === "flagged" && !isChunkFlagged(chunk)) return false;
    if (filterMode === "edited" && !isChunkEdited(chunk)) return false;
    if (filterMode === "expressive" && !isExpressiveChunk(chunk)) return false;
    if (speakerFilter !== "all" && chunk.speakerId !== speakerFilter) return false;
    if (trimmedSearch) {
      const txt = (chunkTexts[chunk.index] ?? chunk.text).toLowerCase();
      const numMatch = `#${chunk.index + 1}` === trimmedSearch || String(chunk.index + 1) === trimmedSearch;
      if (!txt.includes(trimmedSearch) && !numMatch) return false;
    }
    return true;
  });
  visibleChunksRef.current = visibleChunks;

  async function regenerateAllFlagged() {
    if (modalBusy || flaggedChunks.length === 0) return;
    stopChunkPlayback();
    batchCancelRef.current = false;
    const targets = flaggedChunks.map((c) => c.index);
    setBatchProgress({ current: 0, total: targets.length });
    setChunksError("");
    let lastChunks: ChunkItem[] | null = null;
    let completed = 0;

    try {
      for (let i = 0; i < targets.length; i += 1) {
        if (batchCancelRef.current) break;
        const idx = targets[i];
        const currentChunk = chunks.find((item) => item.index === idx);
        const draftText = (chunkTexts[idx] ?? currentChunk?.text ?? "").trim();
        if (!draftText) continue;
        const emotion = chunkEmotions[idx] ?? normalizeVoiceEmotion(currentChunk?.emotion);
        const vocalizations = chunkVocalizations[idx] ?? [];
        const isLast = i === targets.length - 1;
        setRegeneratingIndex(idx);
        setBatchProgress({ current: i + 1, total: targets.length });
        setChunksStatus(`Batch QA fix: regenerating segment #${idx + 1} (${i + 1}/${targets.length})...`);

        const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks/${idx}/regenerate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: draftText,
            emotion,
            vocalizations,
            skipRestitch: !isLast
          })
        });
        const data = (await response.json()) as { ok?: boolean; chunk?: ChunkItem; chunks?: ChunkItem[]; error?: string };
        if (!response.ok || !data.ok || !data.chunks) {
          throw new Error(data.error || `Could not regenerate segment #${idx + 1}.`);
        }
        lastChunks = data.chunks;
        completed += 1;
        const now = Date.now();
        setChunks(data.chunks);
        if (data.chunk) {
          setChunkTexts((prev) => ({ ...prev, [idx]: data.chunk!.text }));
          setChunkEmotions((prev) => ({ ...prev, [idx]: normalizeVoiceEmotion(data.chunk!.emotion) }));
          setChunkVocalizations((prev) => ({ ...prev, [idx]: data.chunk!.vocalizations ?? [] }));
          setChunkSpeeds((prev) => ({ ...prev, [idx]: normalizeSpeedValue(data.chunk!.speed) }));
        }
        setChunkAudioVersions((prev) => ({ ...prev, [idx]: now }));
      }

      // If stopped early after completing >=1 chunk with skipRestitch, trigger a final re-merge via active speed PATCH
      if (batchCancelRef.current && completed > 0 && lastChunks) {
        const lastIdx = targets[completed - 1];
        const lastSpeed = normalizeSpeedValue(lastChunks.find((c) => c.index === lastIdx)?.speed);
        await fetch(`/api/history/${encodeURIComponent(job.id)}/chunks/${lastIdx}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ speed: lastSpeed })
        }).catch(() => undefined);
      }

      if (completed > 0) {
        onMasterAudioUpdated(job.id, Date.now());
      }
      setChunksStatus(
        batchCancelRef.current
          ? `Stopped batch QA fix after ${completed}/${targets.length} segment(s). Master audio re-merged.`
          : `Regenerated all ${completed} flagged segment(s) and re-merged master audio.`
      );
    } catch (caught) {
      setChunksError(caught instanceof Error ? caught.message : "Batch regenerate failed.");
      setChunksStatus("");
    } finally {
      setRegeneratingIndex(null);
      setBatchProgress(null);
      batchCancelRef.current = false;
    }
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (openCuePickerIndex !== null || openPausePickerIndex !== null || openLexiconIndex !== null) {
          event.preventDefault();
          setOpenCuePickerIndex(null);
          setOpenPausePickerIndex(null);
          setOpenLexiconIndex(null);
          return;
        }
        if (!modalBusy) {
          event.preventDefault();
          stopChunkPlayback();
          onClose();
        }
        return;
      }

      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName))) {
        return;
      }

      const list = visibleChunksRef.current;
      if (list.length === 0) return;

      if (event.code === "Space" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        const targetChunk = list.find((c) => c.index === activeChunkIndex) ?? list[0];
        void togglePlayAudioRef.current(targetChunk.index);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const curPos = list.findIndex((c) => c.index === activeChunkIndex);
        const nextPos =
          event.key === "ArrowDown"
            ? (curPos < 0 ? 0 : Math.min(list.length - 1, curPos + 1))
            : (curPos <= 0 ? 0 : curPos - 1);
        const nextIdx = list[nextPos].index;
        setActiveChunkIndex(nextIdx);
        chunkCardRefs.current[nextIdx]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        if (playingKey !== null) {
          void togglePlayAudioRef.current(nextIdx);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [modalBusy, openCuePickerIndex, openPausePickerIndex, openLexiconIndex, activeChunkIndex, playingKey, stopChunkPlayback, onClose]);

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

        {!chunksLoading && chunks.length > 0 && (
          <div className="mb-3 grid gap-2 rounded-xl border border-studio-border/60 bg-studio-bg/35 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: `All (${chunks.length})` },
                    { id: "flagged", label: `Flagged (${flaggedCount})` },
                    { id: "edited", label: `Edited (${editedCount})` },
                    { id: "expressive", label: `Expressive (${expressiveCount})` }
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterMode(tab.id)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                      filterMode === tab.id
                        ? tab.id === "flagged" && flaggedCount > 0
                          ? "border-amber-500/50 bg-amber-500/20 text-amber-700 dark:text-amber-300"
                          : "border-studio-accent/50 bg-studio-accent/15 text-studio-accent"
                        : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAutoPlayNext((prev) => !prev)}
                  title="Automatically play the next segment when current segment finishes (Shortcuts: Space = Play/Stop, ↑/↓ = Navigate)"
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    autoPlayNext
                      ? "border-studio-accent/50 bg-studio-accent/15 text-studio-accent"
                      : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                  }`}
                >
                  <ListMusic size={12} />
                  Auto-Play Next {autoPlayNext ? "ON" : "OFF"}
                </button>

                {batchProgress ? (
                  <button
                    type="button"
                    onClick={() => {
                      batchCancelRef.current = true;
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-600 transition hover:bg-red-500/25 dark:text-red-300"
                  >
                    <Square size={11} fill="currentColor" />
                    Stop ({batchProgress.current}/{batchProgress.total})
                  </button>
                ) : (
                  flaggedCount > 0 && (
                    <button
                      type="button"
                      disabled={modalBusy}
                      onClick={() => void regenerateAllFlagged()}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/45 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-700 transition hover:bg-amber-500/25 disabled:opacity-45 dark:text-amber-300"
                    >
                      <RefreshCw size={11} />
                      Regenerate Flagged ({flaggedCount})
                    </button>
                  )
                )}
              </div>
            </div>

            {projectSpeakers.length >= 2 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-studio-muted">
                  <Users size={11} />
                  Speaker:
                </span>
                <button
                  type="button"
                  onClick={() => setSpeakerFilter("all")}
                  className={`rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition ${
                    speakerFilter === "all"
                      ? "border-studio-accent/50 bg-studio-accent/15 text-studio-accent"
                      : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                  }`}
                >
                  All
                </button>
                {projectSpeakers.map((sp, idx) => {
                  const color = getSpeakerColorStyle(sp.color, idx);
                  const count = chunks.filter((c) => c.speakerId === sp.id).length;
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => setSpeakerFilter(sp.id)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition ${
                        speakerFilter === sp.id
                          ? color.badge
                          : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${color.dot}`} />
                      {sp.name} ({count})
                    </button>
                  );
                })}
              </div>
            )}

            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-studio-muted" />
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search segment text or #number... (Space = Play/Stop, ↑/↓ = Prev/Next)"
                className="studio-control-bg w-full rounded-lg border py-1.5 pl-8 pr-7 text-xs text-studio-text outline-none focus:border-studio-accent"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-studio-muted hover:text-studio-text"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
        )}
        <div className="grid flex-1 gap-3 overflow-y-auto pr-1">
          {chunksLoading && <p className="py-6 text-center text-sm text-studio-muted">Loading segments...</p>}
          {visibleChunks.map((chunk) => {
            const expressive = isExpressiveChunk(chunk);
            const cardBase = getChunkBaselines(chunk);
            const paceDrift =
              cardBase.cps > 0 ? Math.max(chunk.charsPerSecond / cardBase.cps, cardBase.cps / chunk.charsPerSecond) : 1;
            const pitchSemitones =
              cardBase.f0 > 0 && chunk.medianF0Hz > 0 ? Math.abs(12 * Math.log2(chunk.medianF0Hz / cardBase.f0)) : 0;
            const selectedSpeakerId = chunkSpeakers[chunk.index] ?? chunk.speakerId ?? "";
            const spkObj = projectSpeakers.find((s) => s.id === (chunk.speakerId || selectedSpeakerId));
            const spkColor = spkObj
              ? getSpeakerColorStyle(spkObj.color, speakerIndexMap.get(spkObj.id) ?? 0)
              : null;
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
            const currentDraftText = chunkTexts[chunk.index] ?? chunk.text;
            const hasUnsavedDraft =
              currentDraftText.trim() !== chunk.text.trim() ||
              selectedEmotion !== normalizeVoiceEmotion(chunk.emotion) ||
              selectedCues.join(",") !== (chunk.vocalizations ?? []).join(",");

            return (
              <div
                key={chunk.index}
                ref={(el) => {
                  chunkCardRefs.current[chunk.index] = el;
                }}
                onClick={() => setActiveChunkIndex(chunk.index)}
                className={`rounded-2xl border p-3.5 transition ${
                  flagged ? "border-amber-500/40 bg-amber-500/5" : "studio-nested-card-bg"
                } ${activeChunkIndex === chunk.index ? "ring-1 ring-studio-accent/55" : ""}`}
              >
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded-full bg-studio-accent/15 px-2.5 py-0.5 font-bold text-studio-accent">
                      #{chunk.index + 1}
                    </span>
                    {chunk.speakerName && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${
                          spkColor ? spkColor.badge : "studio-soft-chip-bg text-studio-text"
                        }`}
                      >
                        {spkColor && <span className={`h-1.5 w-1.5 rounded-full ${spkColor.dot}`} />}
                        {chunk.speakerName}
                      </span>
                    )}
                    <span className="studio-soft-chip-bg rounded-full border px-2 py-0.5 font-semibold text-studio-text">
                      Take #{activeTakeId}
                    </span>
                    {hasUnsavedDraft && (
                      <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        Edited · click Regenerate
                      </span>
                    )}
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
                        {chunk.pauseAfterMs < 0
                          ? `overlap ${chunk.pauseAfterMs}ms`
                          : `pause ${(chunk.pauseAfterMs / 1000).toFixed(1)}s`}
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

                  {projectSpeakers.length >= 2 && (
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-muted">
                      <span>Speaker</span>
                      <select
                        value={selectedSpeakerId}
                        disabled={modalBusy}
                        onChange={(event) =>
                          setChunkSpeakers((prev) => ({ ...prev, [chunk.index]: event.target.value }))
                        }
                        className="studio-control-bg rounded-xl border px-2.5 py-1 text-xs font-semibold text-studio-text outline-none focus:border-studio-accent"
                      >
                        {projectSpeakers.map((sp) => (
                          <option key={sp.id} value={sp.id}>
                            {sp.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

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

                  <button
                    type="button"
                    disabled={modalBusy}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => openQuickLexicon(chunk.index, chunk.text)}
                    title="Highlight a word below (or type it) to save its pronunciation to Burmese Lexicon"
                    className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold transition disabled:opacity-45 ${
                      openLexiconIndex === chunk.index
                        ? "border-studio-accent/40 bg-studio-accent/12 text-studio-accent"
                        : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                    }`}
                  >
                    <BookPlus size={12} />
                    + Lexicon
                  </button>

                  <button
                    type="button"
                    disabled={modalBusy}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void splitChunkAtCursor(chunk.index)}
                    title="Place cursor inside the text below and click Split to divide into 2 segments"
                    className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text disabled:opacity-45"
                  >
                    <Scissors size={12} />
                    {structuralBusyIndex === chunk.index ? "Working..." : "Split"}
                  </button>

                  {chunk.index < chunks.length - 1 && (
                    <button
                      type="button"
                      disabled={modalBusy}
                      onClick={() => void mergeChunkWithNext(chunk.index)}
                      title={`Combine segment #${chunk.index + 1} with segment #${chunk.index + 2} into one segment`}
                      className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text disabled:opacity-45"
                    >
                      <Merge size={12} />
                      Merge Next
                    </button>
                  )}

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

                {openLexiconIndex === chunk.index && (
                  <div className="studio-control-bg mb-2.5 rounded-xl border p-2.5">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-studio-muted">
                      <span>Quick Save to Burmese Lexicon (highlight a word below before clicking + Lexicon to auto-fill)</span>
                      <button
                        type="button"
                        onClick={() => setOpenLexiconIndex(null)}
                        className="text-studio-muted hover:text-studio-text"
                        aria-label="Close quick lexicon"
                      >
                        <X size={12} />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={lexSource}
                        onChange={(event) => setLexSource(event.target.value)}
                        placeholder="Original word (e.g. AI)"
                        className="studio-soft-chip-bg min-w-36 flex-1 rounded-lg border px-2.5 py-1 text-xs text-studio-text outline-none focus:border-studio-accent"
                      />
                      <span className="text-xs font-semibold text-studio-muted">→</span>
                      <input
                        type="text"
                        value={lexSpoken}
                        onChange={(event) => setLexSpoken(event.target.value)}
                        placeholder="Spoken pronunciation (e.g. အေအိုင်)"
                        className="studio-soft-chip-bg min-w-44 flex-1 rounded-lg border px-2.5 py-1 text-xs text-studio-text outline-none focus:border-studio-accent"
                      />
                      <button
                        type="button"
                        disabled={savingLexicon}
                        onClick={() => void saveQuickLexicon(chunk.index, false)}
                        className="studio-soft-chip-bg rounded-lg border px-2.5 py-1 text-[11px] font-semibold text-studio-text transition hover:border-studio-accent/60 disabled:opacity-45"
                      >
                        {savingLexicon ? "Saving..." : "Save"}
                      </button>
                      <button
                        type="button"
                        disabled={savingLexicon}
                        onClick={() => void saveQuickLexicon(chunk.index, true)}
                        className="rounded-lg bg-studio-accent px-2.5 py-1 text-[11px] font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:opacity-45"
                      >
                        Save &amp; Replace
                      </button>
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
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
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
                                  onClick={() => {
                                    if (hasUnsavedDraft && confirmDiscardKey !== takePlayKey) {
                                      setConfirmDiscardKey(takePlayKey);
                                      return;
                                    }
                                    setConfirmDiscardKey(null);
                                    void switchTake(chunk.index, take.id);
                                  }}
                                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition disabled:opacity-45 ${
                                    confirmDiscardKey === takePlayKey
                                      ? "border-amber-500/60 bg-amber-500/20 text-amber-700 dark:text-amber-300"
                                      : "border-studio-accent/40 bg-studio-accent/10 text-studio-accent hover:bg-studio-accent hover:text-studio-accentContrast"
                                  }`}
                                >
                                  {isSwitchingTake
                                    ? "Switching..."
                                    : confirmDiscardKey === takePlayKey
                                      ? "Discard Edit & Use?"
                                      : "Use Take"}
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