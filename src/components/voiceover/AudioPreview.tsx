"use client";

import { Download, FileText, Pause, Play, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface AudioResult {
  jobId?: string;
  audioUrl: string;
  filename: string;
  provider: string;
  createdAt: string;
  loudnessTarget?: "raw" | "youtube" | "podcast";
}

function loudnessBadgeLabel(target?: string): string {
  if (target === "youtube") return "-14 LUFS";
  if (target === "podcast") return "-16 LUFS";
  if (target === "raw") return "Peak -1 dB";
  return "";
}

interface AudioPreviewProps {
  result?: AudioResult;
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${remainder}`;
}

export function AudioPreview({ result }: AudioPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playbackRateRef = useRef(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);

  // Reset timeline ONLY when a new audio file loads
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.playbackRate = playbackRateRef.current;
    }
  }, [result?.audioUrl]);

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
        audio.playbackRate = playbackRate;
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

  function changePlaybackRate(rate: number) {
    setPlaybackRate(rate);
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

  function handleDownloadSrt(preset: "youtube" | "tiktok") {
    if (!result?.jobId) return;
    const link = document.createElement("a");
    link.href = `/api/history/${encodeURIComponent(result.jobId)}/srt?preset=${preset}`;
    link.download = `${(result.filename || "delights-vox").replace(/\.[^.]+$/, "")}_${preset}.srt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
          <Volume2 size={19} />
        </div>
        <h2 className="text-base font-semibold text-studio-text sm:text-lg">Audio Preview</h2>
      </div>

      {result ? (
        <div className="mt-4 grid gap-3.5">
          <div className="studio-control-bg rounded-xl border p-3.5">
            <audio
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

            <div className="grid gap-3">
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
                    <span className="truncate font-medium text-studio-accent">Generated master</span>
                    <span className="shrink-0 font-medium tabular-nums">
                      {formatTime(currentTime)} / {formatTime(duration)}
                    </span>
                  </div>

                  {/* Studio Teal Filled Seek Bar */}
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

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="studio-soft-chip-bg flex rounded-lg border p-0.5">
                  {[0.8, 1, 1.2].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => changePlaybackRate(rate)}
                      className={`rounded-md px-2 py-1 text-xs font-semibold tabular-nums transition ${
                        playbackRate === rate
                          ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                          : "text-studio-muted hover:text-studio-text"
                      }`}
                    >
                      {rate.toFixed(1)}x
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-studio-accent/40 bg-studio-accent/12 px-3 py-1.5 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast"
                  >
                    <Download size={13} />
                    Download
                  </button>
                  {result.jobId && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleDownloadSrt("youtube")}
                        className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
                        title="Download YouTube (16:9) Myanmar-optimized SRT subtitles"
                      >
                        <FileText size={13} />
                        YT SRT
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadSrt("tiktok")}
                        className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
                        title="Download TikTok / Shorts (9:16) Myanmar-optimized SRT subtitles"
                      >
                        <FileText size={13} />
                        TikTok SRT
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-1.5 px-0.5 text-xs text-studio-muted">
            <span className="selectable break-all font-mono font-medium text-studio-text">{result.filename}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span>
                Provider: {result.provider} · {result.createdAt}
              </span>
              {loudnessBadgeLabel(result.loudnessTarget) && (
                <span className="rounded-full border border-studio-accent/35 bg-studio-accent/12 px-2 py-0.5 text-[10px] font-semibold text-studio-accent">
                  {loudnessBadgeLabel(result.loudnessTarget)} · 48kHz 24-bit
                </span>
              )}
            </div>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-xs text-studio-muted sm:text-sm">No audio generated yet.</p>
      )}
    </section>
  );
}