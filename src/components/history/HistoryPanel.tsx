"use client";

import { CornerUpLeft, FolderOpen,
  CheckCircle2,
  Check,
  Clock3,
  Pencil,
  Search,
  Download,
  Layers,
  Pause,
  Play,
  Save,
  Star,
  Trash2,
  Volume2,
  X, FileText } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChunkEditorModal } from "@/components/history/ChunkEditorModal";
import type { ListeningReview } from "@/lib/types";

interface HistoryJob {
  id: string;
  title: string;
  projectFolder?: string;
  provider: string;
  emotion: string;
  format: string;
  loudnessTarget?: string;
  createdAt: string;
  audioFile?: string;
  rawAudioFile?: string;
  status: string;
  completedChunks?: number;
  totalChunks?: number;
  hasChunks?: boolean;
  chunkCount?: number;
  progressMessage?: string;
  review?: ListeningReview;
}

interface HistoryPanelProps {
  jobs: HistoryJob[];
  deletingJobId?: string;
  loadingJobId?: string;
  onLoadProject?: (job: HistoryJob) => void;
  onDelete: (job: HistoryJob) => void;
  onReviewSaved?: () => void;
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function HistoryAudioPlayer({ filename, version, jobId }: { filename: string; version?: number; jobId?: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const encodedFile = encodeURIComponent(filename);
  const baseAudioUrl = jobId
    ? `/api/audio/${encodedFile}?jobId=${encodeURIComponent(jobId)}`
    : `/api/audio/${encodedFile}`;
  const audioUrl = version
    ? `${baseAudioUrl}${baseAudioUrl.includes("?") ? "&" : "?"}v=${version}`
    : baseAudioUrl;
  const rawProgress = duration > 0 ? (currentTime / duration) * 100 : 0;
  const progress = Math.min(100, Math.max(0, rawProgress));

  const playerId = `history-${jobId || "x"}-${filename}`;

  useEffect(() => {
    const onOtherPlay = (event: Event) => {
      const detail = (event as CustomEvent<{ sourceId?: string }>).detail;
      if (detail?.sourceId === playerId) return;
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setIsPlaying(false);
      }
    };
    window.addEventListener("delights-vox-audio-play", onOtherPlay);
    return () => window.removeEventListener("delights-vox-audio-play", onOtherPlay);
  }, [playerId]);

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
        if (audio.readyState === 0) { audio.load(); }
        window.dispatchEvent(new CustomEvent("delights-vox-audio-play", { detail: { sourceId: playerId } }));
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
    link.download = filename || "delights-vox.wav";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function handleDownloadSrt(preset: "youtube" | "tiktok") {
    if (!jobId) return;
    const link = document.createElement("a");
    link.href = `/api/history/${encodeURIComponent(jobId)}/srt?preset=${preset}`;
    link.download = `${(filename || "delights-vox").replace(/\.[^.]+$/, "")}_${preset}.srt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  return (
    <div className="studio-control-bg rounded-xl border p-3.5">
      <audio
        key={audioUrl}
        ref={audioRef}
        preload="metadata"
        src={audioUrl}
        onLoadedMetadata={(event) => {
          event.currentTarget.playbackRate = playbackRate;
          setDuration(event.currentTarget.duration);
        }}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onEnded={() => setIsPlaying(false)}
      />

      <div className="grid gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={togglePlayback}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent text-studio-accentContrast shadow-sm shadow-studio-accent/25 transition hover:bg-studio-accentHover"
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
                    ? "bg-studio-accent text-studio-accentContrast shadow-sm"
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
            {jobId && (
              <>
                <button
                  type="button"
                  onClick={() => handleDownloadSrt("youtube")}
                  className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
                  title="Download YouTube (16:9) Myanmar-optimized SRT subtitles"
                >
                  <FileText size={13} />
                  YT SRT
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadSrt("tiktok")}
                  className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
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
  );
}

export function HistoryPanel({ jobs, deletingJobId, loadingJobId, onLoadProject, onDelete, onReviewSaved }: HistoryPanelProps) {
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
  const [chunkJob, setChunkJob] = useState<HistoryJob | undefined>();
  const [jobAudioVersions, setJobAudioVersions] = useState<Record<string, number>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "completed" | "failed">("all");
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [renamingJobId, setRenamingJobId] = useState<string | null>(null);
  const [renameError, setRenameError] = useState("");

  const statusCounts = useMemo(() => {
    let completed = 0;
    let failed = 0;
    for (const job of jobs) {
      if (job.status === "completed") completed += 1;
      else if (job.status === "failed") failed += 1;
    }
    return { all: jobs.length, completed, failed };
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase();
    return jobs.filter((job) => {
      if (statusFilter !== "all" && job.status !== statusFilter) return false;
      if (!q) return true;
      return (
        job.title.toLocaleLowerCase().includes(q) ||
        (job.audioFile || "").toLocaleLowerCase().includes(q) ||
        (job.projectFolder || "").toLocaleLowerCase().includes(q) ||
        job.emotion.toLocaleLowerCase().includes(q) ||
        job.provider.toLocaleLowerCase().includes(q)
      );
    });
  }, [jobs, searchQuery, statusFilter]);

  function startRename(job: HistoryJob) {
    setEditingJobId(job.id);
    setEditingTitle(job.title);
    setRenameError("");
  }

  function cancelRename() {
    setEditingJobId(null);
    setEditingTitle("");
    setRenameError("");
  }

  async function commitRename(jobId: string) {
    const trimmed = editingTitle.trim();
    if (!trimmed) {
      setRenameError("Title cannot be empty.");
      return;
    }
    setRenamingJobId(jobId);
    setRenameError("");
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(jobId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed })
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        setRenameError(data.error || "Could not rename job.");
        return;
      }
      setEditingJobId(null);
      setEditingTitle("");
      onReviewSaved?.();
    } catch {
      setRenameError("Could not rename job.");
    } finally {
      setRenamingJobId(null);
    }
  }

  function loudnessBadge(target?: string): string | null {
    if (target === "youtube") return "-14 LUFS";
    if (target === "podcast") return "-16 LUFS";
    if (target === "raw") return "Peak -1 dB";
    return null;
  }

  async function openProjectFolder(jobId: string) {
    await fetch("/api/storage/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId })
    }).catch(() => undefined);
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

  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <Clock3 size={19} />
          </div>
          <h2 className="text-base font-semibold text-studio-text sm:text-lg">Recent Outputs</h2>
        </div>
        <span className="studio-soft-chip-bg rounded-full border px-3 py-1 text-xs font-semibold tabular-nums text-studio-muted">
          {filteredJobs.length === jobs.length
            ? `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}`
            : `${filteredJobs.length} of ${jobs.length} jobs`}
        </span>
      </div>

      {jobs.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-studio-muted" />
            <input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search jobs by title, filename, or emotion..."
              className="studio-control-bg w-full rounded-xl border py-2 pl-8 pr-3 text-xs text-studio-text outline-none focus:border-studio-accent"
            />
          </div>
          <div className="studio-soft-chip-bg flex rounded-xl border p-0.5 text-xs">
            {(
              [
                { id: "all", label: "All", count: statusCounts.all },
                { id: "completed", label: "Completed", count: statusCounts.completed },
                { id: "failed", label: "Failed", count: statusCounts.failed }
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-lg px-2.5 py-1 font-semibold tabular-nums transition ${
                  statusFilter === tab.id
                    ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                    : "text-studio-muted hover:text-studio-text"
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>
        </div>
      )}

      {renameError && (
        <p className="mb-3 rounded-xl border border-red-500/35 bg-red-500/12 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-300">
          {renameError}
        </p>
      )}

      <div className="grid gap-3">
        {jobs.length === 0 && (
          <p className="rounded-xl border border-dashed border-studio-border px-4 py-8 text-center text-sm text-studio-muted">
            Generated jobs will appear here.
          </p>
        )}
        {jobs.length > 0 && filteredJobs.length === 0 && (
          <p className="rounded-xl border border-dashed border-studio-border px-4 py-8 text-center text-sm text-studio-muted">
            No history jobs match the current filter.
          </p>
        )}
        {filteredJobs.map((job) => (
          <article
            key={job.id}
            className="studio-nested-card-bg grid gap-3.5 rounded-2xl border p-4"
          >
            {/* Option A: Left Metadata + Status Pills | Right Compact Action Toolbar */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1 space-y-2">
                {editingJobId === job.id ? (
                  <div className="flex max-w-md items-center gap-1.5">
                    <input
                      autoFocus
                      maxLength={100}
                      value={editingTitle}
                      onChange={(event) => setEditingTitle(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void commitRename(job.id);
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          cancelRename();
                        }
                      }}
                      className="studio-control-bg min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm font-semibold text-studio-text outline-none focus:border-studio-accent"
                    />
                    <button
                      type="button"
                      disabled={renamingJobId === job.id}
                      onClick={() => void commitRename(job.id)}
                      aria-label="Save title"
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-studio-accent text-studio-accentContrast transition hover:bg-studio-accentHover disabled:opacity-50"
                    >
                      <Check size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={renamingJobId === job.id}
                      onClick={cancelRename}
                      aria-label="Cancel rename"
                      className="studio-soft-chip-bg grid h-7 w-7 shrink-0 place-items-center rounded-lg border text-studio-muted transition hover:text-studio-text"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <h3 className="truncate text-[15px] font-semibold text-studio-text">{job.title}</h3>
                    <button
                      type="button"
                      onClick={() => startRename(job)}
                      title="Rename project"
                      aria-label={`Rename ${job.title}`}
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-studio-muted transition hover:bg-studio-accent/12 hover:text-studio-accent"
                    >
                      <Pencil size={12} />
                    </button>
                  </div>
                )}

                <p className="text-xs tabular-nums text-studio-muted">
                  {job.createdAt} · {job.provider} · {job.emotion} ·{" "}
                  {job.format === "wav" ? "WAV 48kHz 24-bit" : job.format}
                </p>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 font-medium ${
                      job.status === "completed"
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                        : job.status === "failed"
                          ? "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300"
                          : "border-studio-accent/35 bg-studio-accent/12 text-studio-accent"
                    }`}
                  >
                    {job.status}
                    {(job.status === "generating" || job.status === "failed") && job.totalChunks
                      ? ` ${job.completedChunks || 0}/${job.totalChunks}`
                      : ""}
                  </span>
                  {loudnessBadge(job.loudnessTarget) && (
                    <span className="studio-soft-chip-bg rounded-full border px-2.5 py-0.5 font-medium text-studio-muted">
                      {loudnessBadge(job.loudnessTarget)}
                    </span>
                  )}
                  <span
                    className={`rounded-full border px-2.5 py-0.5 font-medium ${
                      job.review?.approval === "approved"
                        ? "border-studio-accent/35 bg-studio-accent/12 text-studio-accent"
                        : "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    }`}
                  >
                    {job.review
                      ? `${job.review.overallScore}/100 ${job.review.approval === "approved" ? "approved" : "review needed"}`
                      : "review needed"}
                  </span>
                </div>

                {job.status === "generating" && job.progressMessage && (
                  <p className="text-xs text-studio-muted">{job.progressMessage}</p>
                )}
              </div>

              {/* Compact Action Toolbar */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:pt-0.5">
                {onLoadProject && (
                  <button
                    type="button"
                    disabled={loadingJobId === job.id}
                    onClick={() => onLoadProject(job)}
                    title="Load script, profile, and settings into Voice Over"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-studio-accent px-3 text-xs font-semibold text-studio-accentContrast shadow-sm transition hover:bg-studio-accentHover disabled:opacity-50"
                  >
                    <CornerUpLeft size={13} />
                    {loadingJobId === job.id ? "Loading..." : "Load"}
                  </button>
                )}

                {job.status !== "generating" &&
                  ((job.audioFile && job.status === "completed") || job.hasChunks || (job.completedChunks ?? 0) > 0) && (
                    <button
                      type="button"
                      onClick={() => setChunkJob(job)}
                      title={
                        job.status === "completed"
                          ? "Edit individual audio chunks"
                          : "Inspect or edit completed chunks from this stopped/failed run"
                      }
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-studio-accent/45 bg-studio-accent/10 px-3 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast"
                    >
                      <Layers size={13} />
                      {job.status === "completed"
                        ? "Chunks"
                        : `Chunks (${job.chunkCount || job.completedChunks || 0})`}
                    </button>
                  )}

                <span aria-hidden="true" className="mx-0.5 hidden h-5 w-px bg-studio-border sm:inline-block" />

                <button
                  type="button"
                  onClick={() => void openProjectFolder(job.id)}
                  title={job.projectFolder ? `Open folder: ${job.projectFolder}` : "Open project folder"}
                  aria-label={`Open folder for ${job.title}`}
                  className="studio-soft-chip-bg grid h-8 w-8 place-items-center rounded-lg border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-accent"
                >
                  <FolderOpen size={14} />
                </button>

                {job.audioFile && (
                  <button
                    type="button"
                    onClick={() => openReview(job)}
                    title={job.review ? `Listening QA (${job.review.overallScore}/100)` : "Add Listening QA review"}
                    aria-label={`Review ${job.title}`}
                    className={`grid h-8 w-8 place-items-center rounded-lg border transition ${
                      job.review?.approval === "approved"
                        ? "border-studio-accent/40 bg-studio-accent/12 text-studio-accent hover:bg-studio-accent hover:text-studio-accentContrast"
                        : "studio-soft-chip-bg text-studio-muted hover:border-studio-accent/60 hover:text-studio-accent"
                    }`}
                  >
                    <Star size={14} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onDelete(job)}
                  disabled={deletingJobId === job.id}
                  title="Delete project"
                  aria-label={`Delete ${job.title}`}
                  className="grid h-8 w-8 place-items-center rounded-lg border border-red-500/35 bg-red-500/10 text-red-600 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-400/35 dark:text-red-300"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
            {job.audioFile && (
              <div className="flex flex-col gap-2">
                {job.rawAudioFile && <p className="text-xs font-medium text-studio-muted">Mastered</p>}
                <HistoryAudioPlayer filename={job.audioFile} version={jobAudioVersions[job.id]} jobId={job.id} />
                {job.rawAudioFile && (
                  <>
                    <p className="text-xs font-medium text-studio-muted">Raw (un-mastered) — A/B</p>
                    <HistoryAudioPlayer filename={job.rawAudioFile} version={jobAudioVersions[job.id]} jobId={job.id} />
                  </>
                )}
              </div>
            )}
          </article>
        ))}
      </div>

      {chunkJob && (
        <ChunkEditorModal
          job={chunkJob}
          onClose={() => setChunkJob(undefined)}
          onMasterAudioUpdated={(jobId, version) =>
            setJobAudioVersions((prev) => ({ ...prev, [jobId]: version }))
          }
        />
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
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-studio-accent px-4 py-2.5 text-sm font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover"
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