"use client";

import { CheckCircle2, Languages, RefreshCcw } from "lucide-react";
import type { BurmeseNormalizationResult } from "@/lib/types";

interface Props {
  result?: BurmeseNormalizationResult;
  loading: boolean;
  approved: boolean;
  onRefresh: () => void;
  onApprove: () => void;
}

export function NormalizationApprovalPanel({ result, loading, approved, onRefresh, onApprove }: Props) {
  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <Languages size={19} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-studio-text sm:text-lg">Burmese Pronunciation Preview</h2>
            <p className="text-xs text-studio-muted sm:text-sm">
              Review safe normalization and local lexicon replacements before generation.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 sm:text-sm"
        >
          <RefreshCcw size={14} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      {result ? (
        <div className="mt-4 grid gap-3">
          <textarea
            readOnly
            value={result.normalizedScript}
            className="studio-control-bg min-h-36 w-full rounded-xl border px-3.5 py-2.5 text-sm leading-6 text-studio-text outline-none"
          />
          <p className="text-xs text-studio-muted">
            {result.changes.length} lexicon replacement{result.changes.length === 1 ? "" : "s"} · revision{" "}
            {result.lexiconRevision}
          </p>
          <button
            type="button"
            onClick={onApprove}
            className={`inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
              approved
                ? "border-studio-accent/35 bg-studio-accent/15 text-studio-accent"
                : "border-transparent bg-studio-accent text-white shadow-sm shadow-studio-accent/20 hover:bg-studio-accentHover"
            }`}
          >
            <CheckCircle2 size={16} />
            {approved ? "Pronunciation Preview Approved" : "Approve Pronunciation Preview"}
          </button>
        </div>
      ) : (
        <p className="mt-4 text-xs text-studio-muted sm:text-sm">
          {loading ? "Preparing preview..." : "Paste a valid Burmese script to prepare the pronunciation preview."}
        </p>
      )}
    </section>
  );
}