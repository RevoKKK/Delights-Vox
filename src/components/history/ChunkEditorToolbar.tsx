"use client";

import { ListMusic, RefreshCw, Search, Square, Users, X } from "lucide-react";
import { getSpeakerColorStyle } from "@/lib/script/dialogue-utils";
import type { SpeakerConfig } from "@/lib/types";
import type { ChunkFilterMode, ChunkItem } from "./chunk-editor-types";

interface ChunkEditorToolbarProps {
  chunks: ChunkItem[];
  flaggedCount: number;
  editedCount: number;
  expressiveCount: number;
  filterMode: ChunkFilterMode;
  onFilterModeChange: (mode: ChunkFilterMode) => void;
  autoPlayNext: boolean;
  onToggleAutoPlayNext: () => void;
  batchProgress: { current: number; total: number } | null;
  onCancelBatch: () => void;
  modalBusy: boolean;
  onRegenerateAllFlagged: () => void;
  projectSpeakers: SpeakerConfig[];
  speakerFilter: string;
  onSpeakerFilterChange: (speakerId: string) => void;
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
}

export function ChunkEditorToolbar({
  chunks,
  flaggedCount,
  editedCount,
  expressiveCount,
  filterMode,
  onFilterModeChange,
  autoPlayNext,
  onToggleAutoPlayNext,
  batchProgress,
  onCancelBatch,
  modalBusy,
  onRegenerateAllFlagged,
  projectSpeakers,
  speakerFilter,
  onSpeakerFilterChange,
  searchQuery,
  onSearchQueryChange
}: ChunkEditorToolbarProps) {
  return (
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
              onClick={() => onFilterModeChange(tab.id)}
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
            onClick={onToggleAutoPlayNext}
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
              onClick={onCancelBatch}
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
                onClick={onRegenerateAllFlagged}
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
            onClick={() => onSpeakerFilterChange("all")}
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
                onClick={() => onSpeakerFilterChange(sp.id)}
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
          onChange={(event) => onSearchQueryChange(event.target.value)}
          placeholder="Search segment text or #number... (Space = Play/Stop, ↑/↓ = Prev/Next)"
          className="studio-control-bg w-full rounded-lg border py-1.5 pl-8 pr-7 text-xs text-studio-text outline-none focus:border-studio-accent"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => onSearchQueryChange("")}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 text-studio-muted hover:text-studio-text"
          >
            <X size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
