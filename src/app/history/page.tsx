"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { HistoryPanel } from "@/components/history/HistoryPanel";
import { StudioPageShell } from "@/components/layout/StudioPageShell";
import { useVoiceWorkspace } from "@/contexts/VoiceWorkspaceProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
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

export default function HistoryPage() {
  const router = useRouter();
  const ws = useVoiceWorkspace();
  const [jobs, setJobs] = useState<HistoryJob[]>([]);
  const [deletingJobId, setDeletingJobId] = useState<string | undefined>();
  const [loadingJobId, setLoadingJobId] = useState<string | undefined>();
  const [pendingDeleteJob, setPendingDeleteJob] = useState<HistoryJob | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    const response = await fetch("/api/history", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { jobs: HistoryJob[] };
    setJobs(data.jobs);
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    if (!jobs.some((job) => job.status === "generating")) return;
    const timer = window.setInterval(() => void loadHistory(), 2000);
    return () => window.clearInterval(timer);
  }, [jobs, loadHistory]);

  async function handleLoadProject(job: HistoryJob) {
    setActionError(null);
    setLoadingJobId(job.id);
    try {
      const ok = await ws.loadProjectFromHistory(job.id);
      if (!ok) {
        setActionError(`Could not load project "${job.title}".`);
        return;
      }
      router.push("/");
    } finally {
      setLoadingJobId(undefined);
    }
  }

  async function confirmDeleteHistoryJob() {
    if (!pendingDeleteJob) return;
    const target = pendingDeleteJob;
    setActionError(null);
    setDeletingJobId(target.id);
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(target.id)}`, {
        method: "DELETE"
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not delete project");
      }
      ws.syncDeletedProject(target.id);
      setPendingDeleteJob(null);
      await loadHistory();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not delete project");
      setPendingDeleteJob(null);
    } finally {
      setDeletingJobId(undefined);
    }
  }

  return (
    <StudioPageShell
      activeTab="history"
      badge="Local studio projects"
      title="Projects"
      description="Load saved projects back into Voice Over, edit individual chunks, open project folders, or delete old projects."
    >
      {actionError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-red-500/35 bg-red-500/12 px-4 py-2.5 text-xs font-semibold text-red-600 dark:text-red-300">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="rounded-md px-2 py-0.5 text-[11px] hover:bg-red-500/15"
          >
            Dismiss
          </button>
        </div>
      )}

      <HistoryPanel
        jobs={jobs}
        deletingJobId={deletingJobId}
        loadingJobId={loadingJobId}
        onLoadProject={(job) => void handleLoadProject(job)}
        onDelete={(job) => setPendingDeleteJob(job)}
        onReviewSaved={() => void loadHistory()}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteJob)}
        title="Delete Project?"
        description="This permanently deletes the entire project folder including mastered audio, script, chunks, and generation logs."
        detail={pendingDeleteJob ? pendingDeleteJob.projectFolder || pendingDeleteJob.title : undefined}
        confirmLabel={deletingJobId ? "Deleting..." : "Delete Project"}
        busy={Boolean(deletingJobId)}
        onConfirm={() => void confirmDeleteHistoryJob()}
        onCancel={() => setPendingDeleteJob(null)}
      />
    </StudioPageShell>
  );
}
