"use client";

import { Download, FileText, FolderOpen, Layers, Loader2, Pause, Play, Users, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface AudioResult {
  jobId?: string;
  audioUrl: string;
  filename: string;
  provider: string;
  createdAt: string;
  loudnessTarget?: "raw" | "youtube" | "podcast";
  speakerMode?: "single" | "multi";
}

function loudnessBadgeLabel(target?: string): string {
  if (target === "youtube") return "-14 LUFS";
  if (target === "podcast") return "-16 LUFS";
  if (target === "raw") return "Peak -1 dB";
  return "";
}

function formatReadableTimestamp(raw: string): string {
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

interface AudioPreviewProps {
  result?: AudioResult;
  onOpenChunks?: () => void;
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${remainder}`;
}

export function AudioPreview({ result, onOpenChunks }: AudioPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playbackRateRef = useRef(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [includeSpeakerSrt, setIncludeSpeakerSrt] = useState(true);
  const [exportingStems, setExportingStems] = useState(false);
  const [stemsMessage, setStemsMessage] = useState("");

  // Reset timeline ONLY when a new audio file or refreshed master version loads
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.load();
      audioRef.current.playbackRate = playbackRateRef.current;
    }
  }, [result?.audioUrl]);

  // Pause automatically if another player (History or Segment Studio) starts playing
  useEffect(() => {
    const onOtherPlay = (event: Event) => {
      const detail = (event as CustomEvent<{ sourceId?: string }>).detail;
      if (detail?.sourceId === "studio-preview") return;
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setIsPlaying(false);
      }
    };
    window.addEventListener("delights-vox-audio-play", onOtherPlay);
    return () => window.removeEventListener("delights-vox-audio-play", onOtherPlay);
  }, []);

  // Apply playback rate live without pausing or resetting currentTime
  useEffect(() => {
    playbackRateRef.current = playbackRate;
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const progress = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  async function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        if (audio.readyState === 0) {
          audio.load();
        }
        audio.playbackRate = playbackRate;
        window.dispatchEvent(new CustomEvent("delights-vox-audio-play", { detail: { sourceId: "studio-preview" } }));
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

  const togglePlaybackRef = useRef(togglePlayback);
  togglePlaybackRef.current = togglePlayback;

  // Press Space outside inputs, buttons, and modal dialogs to toggle Master WAV playback
  useEffect(() => {
    if (!result?.audioUrl) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A"].includes(target.tagName) ||
          target.closest('[role="dialog"]'))
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      void togglePlaybackRef.current();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [result?.audioUrl]);

  function seek(value: number) {
    const audio = audioRef.current;
    if (!audio || duration <= 0) return;
    const nextTime = (value / 100) * duration;
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  }

  function handleDownload() {
    if (!result) return;
    const link = document.createElement("a");
    link.href = result.audioUrl;
    link.download = result.filename || "delights-vox.wav";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function handleOpenFolder() {
    if (!result?.jobId) return;
    await fetch("/api/storage/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId: result.jobId })
    }).catch(() => undefined);
  }

  function handleDownloadSrt(preset: "youtube" | "tiktok") {
    if (!result?.jobId) return;
    const isMulti = result.speakerMode === "multi";
    const qs = new URLSearchParams({ preset });
    if (isMulti && includeSpeakerSrt) qs.set("includeSpeaker", "true");
    const link = document.createElement("a");
    link.href = `/api/history/${encodeURIComponent(result.jobId)}/srt?${qs.toString()}`;
    link.download = `${(result.filename || "delights-vox").replace(/\.[^.]+$/, "")}_${preset}.srt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function handleExportStems() {
    if (!result?.jobId || exportingStems) return;
    setExportingStems(true);
    setStemsMessage("");
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(result.jobId)}/stems`, { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; stems?: Array<{ filename: string }>; detail?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || "Could not export speaker stems.");
      }
      const names = (data.stems || []).map((s) => s.filename).join(", ");
      setStemsMessage(`Exported ${data.stems?.length || 0} stems to project stems/ folder (${names}).`);
    } catch (err) {
      setStemsMessage(err instanceof Error ? err.message : "Could not export speaker stems.");
    } finally {
      setExportingStems(false);
    }
  }

  const formattedDate = result ? formatReadableTimestamp(result.createdAt) : "";

  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <Volume2 size={19} />
          </div>
          <h2 className="text-base font-semibold text-studio-text sm:text-lg">Audio Preview</h2>
        </div>

        {result?.loudnessTarget && loudnessBadgeLabel(result.loudnessTarget) && (
          <span className="shrink-0 whitespace-nowrap rounded-full border border-studio-accent/35 bg-studio-accent/12 px-2.5 py-0.5 text-[10px] font-semibold tabular-nums text-studio-accent">
            {loudnessBadgeLabel(result.loudnessTarget)}
          </span>
        )}
      </div>

      {result ? (
        <div className="mt-4 grid gap-3">
          {/* Player Box */}
          <div className="studio-control-bg grid gap-3 rounded-xl border p-3.5">
            <audio
              key={result.audioUrl}
              ref={audioRef}
              preload="metadata"
              src={result.audioUrl}
              onLoadedMetadata={(event) => {
                event.currentTarget.playbackRate = playbackRateRef.current;
                setDuration(event.currentTarget.duration);
              }}
              onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
              onEnded={() => setIsPlaying(false)}
            />

            {/* Row 1: Play + Progress Bar */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => void togglePlayback()}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent text-studio-accentContrast shadow-sm shadow-studio-accent/25 transition hover:bg-studio-accentHover"
                aria-label={isPlaying ? "Pause preview audio" : "Play preview audio"}
              >
                {isPlaying ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
              </button>

              <div className="min-w-0 flex-1">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-studio-muted">
                  <span className="truncate font-medium text-studio-accent">Master WAV</span>
                  <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums">
                    {formatTime(currentTime)} / {formatTime(duration)}
                  </span>
                </div>

                <div className="group relative flex h-5 w-full items-center">
                  <div className="pointer-events-none h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700/60">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-studio-accent to-studio-secondary"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-studio-accent shadow-sm transition-transform group-hover:scale-110 dark:border-studio-ink"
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
                    aria-label={`Seek ${result.filename}`}
                  />
                </div>
              </div>
            </div>

            {/* Row 2: Speed Toggle + Edit Chunks */}
            <div className="flex items-center justify-between gap-2 border-t border-studio-border/60 pt-2.5">
              <div className="studio-soft-chip-bg inline-flex rounded-lg border p-0.5">
                {[0.8, 1, 1.2].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => setPlaybackRate(rate)}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold tabular-nums transition ${
                      playbackRate === rate
                        ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                        : "text-studio-muted hover:text-studio-text"
                    }`}
                  >
                    {rate.toFixed(1)}x
                  </button>
                ))}
              </div>

              {result.jobId && onOpenChunks && (
                <button
                  type="button"
                  onClick={onOpenChunks}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-studio-accent/45 bg-studio-accent/12 px-2.5 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast"
                  title="Edit or regenerate individual segments"
                >
                  <Layers size={13} />
                  Edit Chunks
                </button>
              )}
            </div>

            {/* Row 3: Uniform 2x2 Action Grid (never wraps unevenly) */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-studio-accent px-3 text-xs font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover"
              >
                <Download size={13} />
                Download WAV
              </button>
              <button
                type="button"
                disabled={!result.jobId}
                onClick={() => void handleOpenFolder()}
                className="studio-soft-chip-bg inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent disabled:opacity-45"
                title="Open project folder in File Explorer"
              >
                <FolderOpen size={13} />
                Open Folder
              </button>
              {result.jobId && (
                <>
                  <button
                    type="button"
                    onClick={() => handleDownloadSrt("youtube")}
                    className="studio-soft-chip-bg inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
                    title="Download YouTube (16:9) Myanmar-optimized SRT subtitles"
                  >
                    <FileText size={13} />
                    YouTube SRT
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadSrt("tiktok")}
                    className="studio-soft-chip-bg inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
                    title="Download TikTok / Shorts (9:16) Myanmar-optimized SRT subtitles"
                  >
                    <FileText size={13} />
                    TikTok SRT
                  </button>
                </>
              )}
            </div>

            {result.jobId && result.speakerMode === "multi" && (
              <div className="grid gap-2 border-t border-studio-border/60 pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-studio-muted">
                    <input
                      type="checkbox"
                      checked={includeSpeakerSrt}
                      onChange={(e) => setIncludeSpeakerSrt(e.target.checked)}
                    />
                    Include speaker names in SRT
                  </label>
                  <button
                    type="button"
                    disabled={exportingStems}
                    onClick={() => void handleExportStems()}
                    className="studio-soft-chip-bg inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent disabled:opacity-50"
                    title="Export sample-aligned per-speaker WAV stems into project stems/ folder"
                  >
                    {exportingStems ? <Loader2 size={12} className="animate-spin" /> : <Users size={12} />}
                    {exportingStems ? "Exporting..." : "Export Stems"}
                  </button>
                </div>
                {stemsMessage && (
                  <p className="rounded-lg border border-studio-accent/30 bg-studio-accent/10 px-2.5 py-1.5 text-[11px] font-medium text-studio-accent">
                    {stemsMessage}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Clean Compact Footer Metadata */}
          <div className="flex flex-col gap-0.5 px-0.5 text-xs text-studio-muted">
            <span className="selectable truncate font-mono font-medium text-studio-text" title={result.filename}>
              {result.filename}
            </span>
            <span className="text-[11px] tabular-nums">
              48kHz 24-bit · {result.provider}
              {formattedDate ? ` · ${formattedDate}` : ""}
            </span>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-xs text-studio-muted sm:text-sm">No audio generated yet.</p>
      )}
    </section>
  );
}
