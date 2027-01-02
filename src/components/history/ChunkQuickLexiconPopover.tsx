"use client";

import { X } from "lucide-react";

interface ChunkQuickLexiconPopoverProps {
  source: string;
  spoken: string;
  saving: boolean;
  onSourceChange: (value: string) => void;
  onSpokenChange: (value: string) => void;
  onSave: (applyToChunk: boolean) => void;
  onClose: () => void;
}

export function ChunkQuickLexiconPopover({
  source,
  spoken,
  saving,
  onSourceChange,
  onSpokenChange,
  onSave,
  onClose
}: ChunkQuickLexiconPopoverProps) {
  return (
    <div className="studio-control-bg mb-2.5 rounded-xl border p-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-studio-muted">
        <span>Quick Save to Burmese Lexicon (highlight a word below before clicking + Lexicon to auto-fill)</span>
        <button
          type="button"
          onClick={onClose}
          className="text-studio-muted hover:text-studio-text"
          aria-label="Close quick lexicon"
        >
          <X size={12} />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="text"
          value={source}
          onChange={(event) => onSourceChange(event.target.value)}
          placeholder="Original word (e.g. AI)"
          className="studio-soft-chip-bg min-w-36 flex-1 rounded-lg border px-2.5 py-1 text-xs text-studio-text outline-none focus:border-studio-accent"
        />
        <span className="text-xs font-semibold text-studio-muted">→</span>
        <input
          type="text"
          value={spoken}
          onChange={(event) => onSpokenChange(event.target.value)}
          placeholder="Spoken pronunciation (e.g. အေအိုင်)"
          className="studio-soft-chip-bg min-w-44 flex-1 rounded-lg border px-2.5 py-1 text-xs text-studio-text outline-none focus:border-studio-accent"
        />
        <button
          type="button"
          disabled={saving}
          onClick={() => onSave(false)}
          className="studio-soft-chip-bg rounded-lg border px-2.5 py-1 text-[11px] font-semibold text-studio-text transition hover:border-studio-accent/60 disabled:opacity-45"
        >
          {saving ? "Saving..." : "Save"}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => onSave(true)}
          className="rounded-lg bg-studio-accent px-2.5 py-1 text-[11px] font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:opacity-45"
        >
          Save &amp; Replace
        </button>
      </div>
    </div>
  );
}
