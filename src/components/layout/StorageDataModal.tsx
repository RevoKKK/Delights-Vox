"use client";

import { ExternalLink, FolderOpen, HardDrive, RefreshCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

interface ProjectStorageItem {
  jobId: string;
  title: string;
  folder: string;
  status: string;
  audioFile?: string;
  createdAt: string;
  totalBytes: number;
  totalSizeLabel: string;
  fileCount: number;
}

interface SharedStorageItem {
  id: string;
  label: string;
  description: string;
  path: string;
  fileCount: number;
  totalBytes: number;
  totalSizeLabel: string;
}

interface StorageOverview {
  root: string;
  projectCount: number;
  projectsSizeLabel: string;
  sharedSizeLabel: string;
  totalSizeLabel: string;
  checkpointsBytes: number;
  checkpointsSizeLabel: string;
  projects: ProjectStorageItem[];
  shared: SharedStorageItem[];
}

interface StorageDataModalProps {
  open: boolean;
  onClose: () => void;
}

export function StorageDataModal({ open, onClose }: StorageDataModalProps) {
  const [data, setData] = useState<StorageOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadStorage = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/storage/local", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not inspect local storage");
      setData((await response.json()) as StorageOverview);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not load storage overview");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setFeedback(null);
    void loadStorage();
  }, [open, loadStorage]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  async function openFolder(payload: { folderId?: string; jobId?: string }) {
    setFeedback(null);
    try {
      const response = await fetch("/api/storage/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const result = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) {
        throw new Error(result.error || "Could not open folder");
      }
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not open folder");
    }
  }

  async function clearCheckpoints() {
    setClearingCache(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/storage/local", { method: "DELETE" });
      const result = (await response.json()) as { ok?: boolean; removed?: number };
      if (!response.ok || !result.ok) throw new Error("Could not clear resume cache");
      setFeedback(
        result.removed
          ? `Cleared ${result.removed} cached resume folder${result.removed === 1 ? "" : "s"}.`
          : "Resume cache is already empty."
      );
      await loadStorage();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not clear resume cache");
    } finally {
      setClearingCache(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-studio-ink/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="storage-modal-title"
      onClick={onClose}
    >
      <div
        className="studio-card-bg flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-studio-border px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
              <HardDrive size={18} />
            </div>
            <div>
              <h2 id="storage-modal-title" className="text-base font-bold text-studio-text">
                Storage &amp; Local Data
              </h2>
              <p className="text-xs text-studio-muted">
                Project-based folders under <span className="font-mono">data/projects</span> and{" "}
                <span className="font-mono">data/shared</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadStorage()}
              disabled={loading}
              title="Refresh disk usage"
              className="studio-soft-chip-bg grid h-8 w-8 place-items-center rounded-lg border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-accent disabled:opacity-50"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close storage dialog"
              className="studio-soft-chip-bg grid h-8 w-8 place-items-center rounded-lg border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Summary Metrics */}
          <div className="grid grid-cols-3 gap-3">
            <div className="studio-control-bg rounded-xl border p-3">
              <p className="text-[11px] font-medium text-studio-muted">Total Used</p>
              <p className="mt-1 font-mono text-base font-bold tabular-nums text-studio-text">
                {data?.totalSizeLabel ?? "—"}
              </p>
            </div>
            <div className="studio-control-bg rounded-xl border p-3">
              <p className="text-[11px] font-medium text-studio-muted">
                Projects ({data?.projectCount ?? 0})
              </p>
              <p className="mt-1 font-mono text-base font-bold tabular-nums text-studio-text">
                {data?.projectsSizeLabel ?? "—"}
              </p>
            </div>
            <div className="studio-control-bg rounded-xl border p-3">
              <p className="text-[11px] font-medium text-studio-muted">Shared Assets</p>
              <p className="mt-1 font-mono text-base font-bold tabular-nums text-studio-text">
                {data?.sharedSizeLabel ?? "—"}
              </p>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void openFolder({ folderId: "projects" })}
              className="inline-flex items-center gap-1.5 rounded-xl bg-studio-accent px-3.5 py-2 text-xs font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover"
            >
              <FolderOpen size={14} />
              Open Projects Folder
            </button>
            <button
              type="button"
              onClick={() => void openFolder({ folderId: "shared" })}
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
            >
              <ExternalLink size={13} />
              Open Shared
            </button>
            <button
              type="button"
              onClick={() => void openFolder({ folderId: "data" })}
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
            >
              <ExternalLink size={13} />
              Open Data Root
            </button>
            <button
              type="button"
              onClick={() => void clearCheckpoints()}
              disabled={clearingCache || !data?.checkpointsBytes}
              className="ml-auto inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-600 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45 dark:text-amber-300"
            >
              <Trash2 size={13} />
              {clearingCache
                ? "Clearing..."
                : `Clear Cache (${data?.checkpointsSizeLabel ?? "0 B"})`}
            </button>
          </div>

          {feedback && (
            <p className="rounded-xl border border-studio-accent/30 bg-studio-accent/12 px-3 py-2 text-xs font-medium text-studio-text">
              {feedback}
            </p>
          )}

          {/* Shared Folders */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-studio-muted">
              Shared Library
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {(data?.shared ?? []).map((item) => (
                <div
                  key={item.id}
                  className="studio-nested-card-bg flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-studio-text">{item.label}</p>
                    <p className="truncate text-[11px] text-studio-muted">
                      {item.fileCount} files · <span className="font-mono">{item.totalSizeLabel}</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openFolder({ folderId: item.id })}
                    className="studio-soft-chip-bg shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Recent Projects */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-studio-muted">
              Recent Projects
            </h3>
            {data && data.projects.length === 0 ? (
              <p className="studio-nested-card-bg rounded-xl border px-3.5 py-4 text-xs text-studio-muted">
                No project folders yet. Generate a voice over to create your first project folder.
              </p>
            ) : (
              <div className="grid gap-2">
                {(data?.projects ?? []).map((proj) => (
                  <div
                    key={proj.jobId}
                    className="studio-nested-card-bg flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-studio-text">{proj.title}</p>
                      <p className="selectable truncate font-mono text-[11px] text-studio-muted">
                        {proj.folder} · {proj.totalSizeLabel}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void openFolder({ jobId: proj.jobId })}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-studio-accent/40 bg-studio-accent/12 px-2.5 py-1 text-[11px] font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast"
                    >
                      <FolderOpen size={12} />
                      Open
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
