"use client";

import { CheckCircle2, Layers, Loader2, Radio, Square, XCircle } from "lucide-react";

export type StudioStatus = "idle" | "saving" | "generating" | "completed" | "failed";

interface StatusPanelProps {
  status: StudioStatus;
  error?: string;
  completedChunks?: number;
  totalChunks?: number;
  progressMessage?: string;
  onCancel?: () => void;
  cancelling?: boolean;
  onOpenChunks?: () => void;
}

const labels: Record<StudioStatus, string> = {
  idle: "Idle",
  saving: "Saving script",
  generating: "Generating audio",
  completed: "Completed",
  failed: "Failed"
};

export function StatusPanel({ status, error, completedChunks, totalChunks, progressMessage, onCancel, cancelling, onOpenChunks }: StatusPanelProps) {
  const Icon =
    status === "completed" ? CheckCircle2 : status === "failed" ? XCircle : status === "idle" ? Radio : Loader2;
  const total = totalChunks ?? 0;
  const completed = completedChunks ?? 0;
  const percent = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
  const showProgress = (status === "generating" || status === "failed") && total > 0;

  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <Icon size={19} className={status === "saving" || status === "generating" ? "animate-spin" : ""} />
          </div>
          <h2 className="text-base font-semibold text-studio-text sm:text-lg">Status</h2>
        </div>
        <span
          className={`rounded-full border px-3 py-1 text-xs font-semibold ${
            status === "completed"
              ? "border-studio-accent/35 bg-studio-accent/15 text-studio-accent"
              : status === "failed"
                ? "border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-300"
                : status === "saving" || status === "generating"
                  ? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
                  : "border-studio-border bg-studio-panelSoft text-studio-muted"
          }`}
        >
          {labels[status]}
        </span>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-studio-muted sm:text-sm">
        {status === "idle" && "Waiting for a valid script."}
        {status === "saving" && "Writing Markdown files into local storage."}
        {status === "generating" && (progressMessage || "Generating audio through the selected provider.")}
        {status === "completed" && "Audio is ready for preview and download."}
        {status === "failed" && (error || "Something went wrong.")}
      </p>
      {showProgress && (
        <ChunkProgress completed={completed} total={total} percent={percent} failed={status === "failed"} />
      )}
      {status === "failed" && completed > 0 && onOpenChunks && (
        <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-studio-border/60 pt-3">
          <span className="text-[11px] text-studio-muted">
            {completed} completed segment{completed === 1 ? "" : "s"} saved and ready to inspect.
          </span>
          <button
            type="button"
            onClick={onOpenChunks}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-studio-accent/45 bg-studio-accent/12 px-3 py-1.5 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast"
          >
            <Layers size={13} />
            View Chunks ({completed})
          </button>
        </div>
      )}
      {status === "generating" && onCancel && (
        <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-studio-border/60 pt-3">
          <span className="text-[11px] text-studio-muted">
            Completed segments are auto-cached so you can resume later.
          </span>
          <button
            type="button"
            disabled={cancelling}
            onClick={onCancel}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-500 hover:text-white disabled:opacity-50 dark:text-red-300"
          >
            <Square size={11} fill="currentColor" />
            {cancelling ? "Stopping..." : "Stop"}
          </button>
        </div>
      )}
    </section>
  );
}

const MAX_VISIBLE_CELLS = 12;

interface ChunkProgressProps {
  completed: number;
  total: number;
  percent: number;
  failed?: boolean;
}

function ChunkProgress({ completed, total, percent, failed }: ChunkProgressProps) {
  type CellState = "done" | "active" | "failed" | "queued";
  const fullStates: CellState[] = [];
  for (let i = 0; i < total; i += 1) {
    if (i < completed) fullStates.push("done");
    else if (i === completed) fullStates.push(failed ? "failed" : "active");
    else fullStates.push("queued");
  }

  const cells = downsampleStates(fullStates, MAX_VISIBLE_CELLS);
  const failingSegment = Math.min(completed + 1, total);

  return (
    <div className="mt-4 grid gap-2">
      <div
        className="flex gap-1.5"
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={failed ? `Failed at segment ${failingSegment} of ${total}` : `Segment ${failingSegment} of ${total}`}
      >
        {cells.map((state, index) => (
          <span
            key={index}
            title={cellTitle(state)}
            className={`h-2 flex-1 rounded-full transition-colors duration-300 ${cellClassName(state)}`}
          />
        ))}
      </div>
      <span
        className={`text-xs font-medium tabular-nums ${
          failed ? "text-red-600 dark:text-red-300" : "text-studio-muted"
        }`}
      >
        {failed
          ? `Failed at segment ${failingSegment} of ${total}`
          : `Segment ${failingSegment} of ${total} · ${percent}%`}
      </span>
    </div>
  );
}

function cellClassName(state: "done" | "active" | "failed" | "queued") {
  if (state === "done") return "bg-studio-accent";
  if (state === "active") return "bg-studio-accent/55 motion-safe:animate-pulse";
  if (state === "failed") return "bg-red-500";
  return "bg-studio-border";
}

function cellTitle(state: "done" | "active" | "failed" | "queued") {
  if (state === "done") return "Done";
  if (state === "active") return "Generating";
  if (state === "failed") return "Failed";
  return "Queued";
}

function downsampleStates(states: ("done" | "active" | "failed" | "queued")[], max: number) {
  if (states.length <= max) return states;

  const out: ("done" | "active" | "failed" | "queued")[] = [];
  const bucketSize = states.length / max;
  for (let i = 0; i < max; i += 1) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    const bucket = states.slice(start, end);
    out.push(
      bucket.includes("failed")
        ? "failed"
        : bucket.includes("active")
          ? "active"
          : bucket.includes("done")
            ? "done"
            : "queued"
    );
  }
  return out;
}