"use client";

import { Plus, Save, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { BurmeseLexiconEntry } from "@/lib/types";

interface BurmeseLexiconModalProps {
  open: boolean;
  onClose: () => void;
  onLexiconSaved: () => void;
}

export function BurmeseLexiconModal({ open, onClose, onLexiconSaved }: BurmeseLexiconModalProps) {
  const [lexiconEntries, setLexiconEntries] = useState<BurmeseLexiconEntry[]>([]);
  const [starterPresetCount, setStarterPresetCount] = useState(24);
  const [lexiconImporting, setLexiconImporting] = useState(false);
  const [lexiconStatus, setLexiconStatus] = useState("");
  const [lexiconError, setLexiconError] = useState("");

  useEffect(() => {
    if (!open) return;
    setLexiconError("");
    setLexiconStatus("");
    void fetch("/api/settings/burmese-lexicon", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => {
        setLexiconEntries(data.entries || []);
        if (typeof data.starterPresetCount === "number") {
          setStarterPresetCount(data.starterPresetCount);
        }
      })
      .catch(() => setLexiconError("Could not load the Burmese lexicon."));
  }, [open]);

  if (!open) return null;

  async function importStarterPreset() {
    setLexiconImporting(true);
    setLexiconError("");
    setLexiconStatus("");
    try {
      const response = await fetch("/api/settings/burmese-lexicon", { method: "POST" });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        setLexiconError(data.error || "Could not load starter preset.");
        return;
      }
      setLexiconEntries(data.entries || []);
      const added = Number(data.addedCount || 0);
      setLexiconStatus(
        added > 0
          ? `Added ${added} starter pronunciation ${added === 1 ? "entry" : "entries"} and saved.`
          : "All starter preset entries are already in your lexicon."
      );
      if (added > 0) onLexiconSaved();
    } catch {
      setLexiconError("Could not load starter preset.");
    } finally {
      setLexiconImporting(false);
    }
  }

  async function saveLexicon() {
    setLexiconError("");
    setLexiconStatus("");
    const cleanedEntries = lexiconEntries.filter((entry) => entry.source.trim() || entry.spoken.trim());
    const response = await fetch("/api/settings/burmese-lexicon", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: cleanedEntries })
    });
    const data = await response.json();
    if (!response.ok) {
      setLexiconError(data.error || "Could not save the Burmese lexicon.");
      return;
    }
    onClose();
    onLexiconSaved();
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 px-4 backdrop-blur-sm">
      <section
        role="dialog"
        aria-modal="true"
        className="studio-card-bg max-h-[85vh] w-full max-w-2xl overflow-auto rounded-2xl border p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-studio-text">Burmese Pronunciation Lexicon</h2>
            <p className="text-sm text-studio-muted">Local replacements for names, brands, and loanwords.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lexicon"
            className="studio-soft-chip-bg grid h-9 w-9 place-items-center rounded-xl border text-studio-muted transition hover:text-studio-text"
          >
            <X size={16} />
          </button>
        </div>

        {lexiconStatus && (
          <p className="mb-3 rounded-xl border border-studio-accent/30 bg-studio-accent/12 px-3 py-2 text-xs font-semibold text-studio-accent">
            {lexiconStatus}
          </p>
        )}
        {lexiconError && (
          <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/12 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-300">
            {lexiconError}
          </p>
        )}

        <div className="grid gap-2">
          {lexiconEntries.length === 0 && (
            <p className="rounded-xl border border-dashed border-studio-border px-4 py-4 text-center text-xs text-studio-muted">
              No custom entries yet. Click &ldquo;Load Starter Preset&rdquo; below or add your own terms.
            </p>
          )}
          {lexiconEntries.map((entry, index) => (
            <div
              key={`${entry.source}-${index}`}
              className="studio-nested-card-bg grid gap-2 rounded-xl border p-2.5 sm:grid-cols-[1fr_1fr_1fr_auto]"
            >
              <input
                value={entry.source}
                onChange={(event) =>
                  setLexiconEntries((items) =>
                    items.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, source: event.target.value } : item
                    )
                  )
                }
                placeholder="Source"
                className="studio-control-bg rounded-lg border px-2.5 py-2 text-sm text-studio-text outline-none focus:border-studio-accent"
              />
              <input
                value={entry.spoken}
                onChange={(event) =>
                  setLexiconEntries((items) =>
                    items.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, spoken: event.target.value } : item
                    )
                  )
                }
                placeholder="Spoken form"
                className="studio-control-bg rounded-lg border px-2.5 py-2 text-sm text-studio-text outline-none focus:border-studio-accent"
              />
              <input
                value={entry.note || ""}
                onChange={(event) =>
                  setLexiconEntries((items) =>
                    items.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, note: event.target.value } : item
                    )
                  )
                }
                placeholder="Note"
                className="studio-control-bg rounded-lg border px-2.5 py-2 text-sm text-studio-text outline-none focus:border-studio-accent"
              />
              <button
                type="button"
                onClick={() =>
                  setLexiconEntries((items) => items.filter((_, itemIndex) => itemIndex !== index))
                }
                aria-label="Delete lexicon entry"
                className="grid h-9 w-9 place-items-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-600 transition hover:bg-red-500/20 dark:text-red-300"
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setLexiconEntries((items) => [...items, { source: "", spoken: "", note: "" }])}
              className="studio-soft-chip-bg inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold text-studio-text transition hover:border-studio-accent/60"
            >
              <Plus size={15} /> Add Entry
            </button>
            <button
              type="button"
              disabled={lexiconImporting}
              onClick={() => void importStarterPreset()}
              className="inline-flex items-center gap-2 rounded-xl border border-studio-accent/35 bg-studio-accent/12 px-3 py-2 text-sm font-semibold text-studio-accent transition hover:bg-studio-accent/20 disabled:opacity-50"
            >
              <Sparkles size={15} />
              {lexiconImporting ? "Loading..." : `Load Starter Preset (${starterPresetCount})`}
            </button>
          </div>
          <button
            type="button"
            onClick={() => void saveLexicon()}
            className="inline-flex items-center gap-2 rounded-xl bg-studio-accent px-4 py-2 text-sm font-semibold text-white transition hover:bg-studio-accentHover"
          >
            <Save size={15} /> Save Lexicon
          </button>
        </div>
      </section>
    </div>
  );
}