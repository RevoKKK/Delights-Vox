"use client";

import { BookOpen, CheckCircle2, Eye, FileText, Languages, RefreshCcw } from "lucide-react";
import { useMemo, useState } from "react";
import type { BurmeseNormalizationChange, BurmeseNormalizationResult } from "@/lib/types";

interface Props {
  result?: BurmeseNormalizationResult;
  loading: boolean;
  approved: boolean;
  onRefresh: () => void;
  onApprove: () => void;
  onOpenLexicon?: () => void;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface TextSegment {
  text: string;
  change?: BurmeseNormalizationChange;
}

function buildHighlightedSegments(text: string, changes: BurmeseNormalizationChange[]): TextSegment[] {
  const usable = changes.filter(
    (c) => c.spoken && c.spoken.trim().length > 0 && c.source !== "Full-width digits"
  );
  if (usable.length === 0) return [{ text }];

  const bySpoken = new Map<string, BurmeseNormalizationChange>();
  for (const change of usable) {
    const key = change.spoken.trim();
    if (!bySpoken.has(key)) bySpoken.set(key, change);
  }

  const patterns = Array.from(bySpoken.keys())
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);

  if (patterns.length === 0) return [{ text }];

  const regex = new RegExp(`(${patterns.join("|")})`, "gu");
  const segments: TextSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(regex)) {
    const idx = match.index ?? 0;
    const matchedText = match[0];
    if (idx > lastIndex) {
      segments.push({ text: text.slice(lastIndex, idx) });
    }
    segments.push({ text: matchedText, change: bySpoken.get(matchedText) });
    lastIndex = idx + matchedText.length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex) });
  }

  return segments.length > 0 ? segments : [{ text }];
}

export function NormalizationApprovalPanel({ result, loading, approved, onRefresh, onApprove, onOpenLexicon }: Props) {
  const [plainMode, setPlainMode] = useState(false);
  const [showAllChanges, setShowAllChanges] = useState(false);

  const highlightedSegments = useMemo(() => {
    if (!result) return [];
    return buildHighlightedSegments(result.normalizedScript, result.changes);
  }, [result]);

  const displayedChanges = useMemo(() => {
    if (!result) return [];
    const seen = new Set<string>();
    return result.changes.filter((change) => {
      const key = `${change.source}->${change.spoken}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [result]);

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
        <div className="flex flex-wrap items-center gap-2">
          {onOpenLexicon && (
            <button
              type="button"
              onClick={onOpenLexicon}
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 sm:text-sm"
            >
              <BookOpen size={14} className="text-studio-accent" /> Lexicon
            </button>
          )}
          {result && result.changes.length > 0 && (
            <button
              type="button"
              onClick={() => setPlainMode((prev) => !prev)}
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
            >
              {plainMode ? <Eye size={13} /> : <FileText size={13} />}
              {plainMode ? "Highlights" : "Plain"}
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 sm:text-sm"
          >
            <RefreshCcw size={14} className={loading ? "animate-spin" : ""} /> Refresh
          </button>
        </div>
      </div>

      {result ? (
        <div className="mt-4 grid gap-3">
          {plainMode || result.changes.length === 0 ? (
            <textarea
              readOnly
              value={result.normalizedScript}
              className="studio-control-bg min-h-36 w-full rounded-xl border px-3.5 py-2.5 text-sm leading-6 text-studio-text outline-none"
            />
          ) : (
            <div className="studio-control-bg selectable max-h-56 min-h-36 w-full overflow-y-auto whitespace-pre-wrap break-words rounded-xl border px-3.5 py-2.5 text-sm leading-7 text-studio-text">
              {highlightedSegments.map((segment, index) =>
                segment.change ? (
                  <mark
                    key={index}
                    title={`${segment.change.source} → ${segment.change.spoken} (${segment.change.reason})`}
                    className="rounded bg-studio-secondary/15 px-1 py-0.5 font-semibold text-studio-text ring-1 ring-studio-secondary/45"
                  >
                    {segment.text}
                  </mark>
                ) : (
                  <span key={index}>{segment.text}</span>
                )
              )}
            </div>
          )}

          {displayedChanges.length > 0 && (
            <div
              className={`flex flex-wrap gap-1.5 ${
                showAllChanges ? "max-h-52 overflow-y-auto rounded-xl border border-studio-border/50 p-2" : ""
              }`}
            >
              {(showAllChanges ? displayedChanges : displayedChanges.slice(0, 12)).map((change, index) => (
                <span
                  key={`${change.source}-${index}`}
                  title={change.reason}
                  className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] text-studio-muted"
                >
                  <span className="font-medium text-studio-text">{change.source}</span>
                  <span className="text-studio-secondary">→</span>
                  <span className="font-medium text-studio-secondary">{change.spoken}</span>
                </span>
              ))}
              {displayedChanges.length > 12 && (
                <button
                  type="button"
                  onClick={() => setShowAllChanges((prev) => !prev)}
                  className="inline-flex items-center rounded-lg border border-studio-accent/40 bg-studio-accent/10 px-2 py-0.5 text-[11px] font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast"
                >
                  {showAllChanges ? "Show less" : `+${displayedChanges.length - 12} more`}
                </button>
              )}
            </div>
          )}

          <p className="text-xs text-studio-muted">
            {result.changes.length} replacement{result.changes.length === 1 ? "" : "s"} · revision{" "}
            {result.lexiconRevision}
          </p>
          <button
            type="button"
            onClick={onApprove}
            className={`inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
              approved
                ? "border-studio-accent/35 bg-studio-accent/15 text-studio-accent"
                : "border-transparent bg-studio-accent text-studio-accentContrast shadow-sm shadow-studio-accent/20 hover:bg-studio-accentHover"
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
