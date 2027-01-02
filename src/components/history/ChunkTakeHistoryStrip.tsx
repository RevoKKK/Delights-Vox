"use client";

import { Check, History, Pause, Play } from "lucide-react";
import { normalizeVoiceEmotion } from "@/lib/script/emotion-tags";
import type { ChunkTakeItem } from "./chunk-editor-types";

interface ChunkTakeHistoryStripProps {
  chunkIndex: number;
  takeHistory: ChunkTakeItem[];
  activeTakeId: number;
  playingKey: string | null;
  switchingKey: string | null;
  confirmDiscardKey: string | null;
  hasUnsavedDraft: boolean;
  modalBusy: boolean;
  onTogglePlayTake: (chunkIndex: number, takeId: number) => void;
  onRequestConfirmDiscard: (key: string | null) => void;
  onSwitchTake: (chunkIndex: number, takeId: number) => void;
}

export function ChunkTakeHistoryStrip({
  chunkIndex,
  takeHistory,
  activeTakeId,
  playingKey,
  switchingKey,
  confirmDiscardKey,
  hasUnsavedDraft,
  modalBusy,
  onTogglePlayTake,
  onRequestConfirmDiscard,
  onSwitchTake
}: ChunkTakeHistoryStripProps) {
  if (takeHistory.length <= 1) return null;

  return (
    <div className="studio-control-bg mt-2.5 rounded-xl border p-2.5">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-studio-muted">
        <History size={12} />
        <span>Saved Takes ({takeHistory.length}/5) — Listen A/B &amp; switch anytime</span>
      </div>
      <div className="grid gap-1.5">
        {takeHistory.map((take) => {
          const isActiveTake = take.id === activeTakeId;
          const takePlayKey = `${chunkIndex}:take:${take.id}`;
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
                  onClick={() => onTogglePlayTake(chunkIndex, take.id)}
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
                        onRequestConfirmDiscard(takePlayKey);
                        return;
                      }
                      onRequestConfirmDiscard(null);
                      onSwitchTake(chunkIndex, take.id);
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
  );
}
