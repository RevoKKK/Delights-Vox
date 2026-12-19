"use client";

import { Download, Plus, Save, Search, Sparkles, Trash2, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { normalizeBurmeseScript } from "@/lib/script/burmese-normalizer";
import type { BurmeseLexiconEntry } from "@/lib/types";

interface BurmeseLexiconModalProps {
  open: boolean;
  onClose: () => void;
  onLexiconSaved: () => void;
}

interface EditableLexiconRow extends BurmeseLexiconEntry {
  _id: string;
}

export function BurmeseLexiconModal({ open, onClose, onLexiconSaved }: BurmeseLexiconModalProps) {
  const nextRowIdRef = useRef(1);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const sourceInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const [rows, setRows] = useState<EditableLexiconRow[]>([]);
  const [starterPresetCount, setStarterPresetCount] = useState(24);
  const [searchQuery, setSearchQuery] = useState("");
  const [sandboxText, setSandboxText] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importingStarter, setImportingStarter] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [lexiconStatus, setLexiconStatus] = useState("");
  const [lexiconError, setLexiconError] = useState("");

  function makeRow(entry: BurmeseLexiconEntry): EditableLexiconRow {
    const id = `lex-row-${nextRowIdRef.current++}`;
    return {
      _id: id,
      source: entry.source ?? "",
      spoken: entry.spoken ?? "",
      note: entry.note ?? ""
    };
  }

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setLexiconError("");
    setLexiconStatus("");
    setSearchQuery("");
    setDirty(false);

    void fetch("/api/settings/burmese-lexicon", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => {
        if (!active) return;
        const loaded: BurmeseLexiconEntry[] = Array.isArray(data.entries) ? data.entries : [];
        setRows(loaded.map((entry) => makeRow(entry)));
        if (typeof data.starterPresetCount === "number") {
          setStarterPresetCount(data.starterPresetCount);
        }
      })
      .catch(() => {
        if (active) setLexiconError("Could not load the Burmese lexicon.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open]);

  // Close on Escape key
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !saving) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  // Auto-focus and scroll newly added row into view
  useEffect(() => {
    if (!pendingFocusId) return;
    const input = sourceInputRefs.current[pendingFocusId];
    if (input) {
      input.scrollIntoView({ behavior: "smooth", block: "nearest" });
      input.focus();
      setPendingFocusId(null);
    }
  }, [pendingFocusId, rows]);

  const { duplicateKeys, incompleteIds } = useMemo(() => {
    const counts = new Map<string, number>();
    const badIncomplete = new Set<string>();

    for (const row of rows) {
      const src = row.source.trim();
      const spk = row.spoken.trim();
      if ((src && !spk) || (!src && spk)) {
        badIncomplete.add(row._id);
      }
      if (src) {
        const key = src.toLocaleLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }

    const dups = new Set<string>();
    for (const [key, count] of counts.entries()) {
      if (count > 1) dups.add(key);
    }

    return { duplicateKeys: dups, incompleteIds: badIncomplete };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase();
    if (!q) return rows;
    return rows.filter(
      (row) =>
        row.source.toLocaleLowerCase().includes(q) ||
        row.spoken.toLocaleLowerCase().includes(q) ||
        (row.note || "").toLocaleLowerCase().includes(q)
    );
  }, [rows, searchQuery]);

  const sandboxPreview = useMemo(() => {
    if (!sandboxText.trim()) return null;
    const validEntries: BurmeseLexiconEntry[] = rows
      .filter((row) => row.source.trim() && row.spoken.trim())
      .map(({ source, spoken, note }) => ({ source: source.trim(), spoken: spoken.trim(), note: note?.trim() }));
    return normalizeBurmeseScript(sandboxText, validEntries, "sandbox");
  }, [sandboxText, rows]);

  if (!open) return null;

  function updateRow(id: string, patch: Partial<BurmeseLexiconEntry>) {
    setDirty(true);
    setLexiconError("");
    setRows((items) => items.map((item) => (item._id === id ? { ...item, ...patch } : item)));
  }

  function addEntryRow() {
    const created = makeRow({ source: "", spoken: "", note: "" });
    setDirty(true);
    setLexiconError("");
    setSearchQuery("");
    setRows((items) => [...items, created]);
    setPendingFocusId(created._id);
  }

  function deleteRow(id: string) {
    setDirty(true);
    setLexiconError("");
    setRows((items) => items.filter((item) => item._id !== id));
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLInputElement>, rowId: string) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      const lastVisible = filteredRows[filteredRows.length - 1];
      if (lastVisible && lastVisible._id === rowId) {
        addEntryRow();
      }
    }
  }

  async function importStarterPreset() {
    setImportingStarter(true);
    setLexiconError("");
    setLexiconStatus("");
    try {
      const response = await fetch("/api/settings/burmese-lexicon", { method: "POST" });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        setLexiconError(data.error || "Could not load starter preset.");
        return;
      }
      const serverEntries: BurmeseLexiconEntry[] = Array.isArray(data.entries) ? data.entries : [];
      if (!dirty) {
        setRows(serverEntries.map((entry) => makeRow(entry)));
        const added = Number(data.addedCount || 0);
        setLexiconStatus(
          added > 0
            ? `Added ${added} starter pronunciation ${added === 1 ? "entry" : "entries"} and saved.`
            : "All starter preset entries are already in your lexicon."
        );
        if (added > 0) onLexiconSaved();
      } else {
        // Preserve unsaved local rows while appending missing starter entries
        let mergedCount = 0;
        setRows((current) => {
          const existing = new Set(
            current.map((item) => item.source.trim().toLocaleLowerCase()).filter(Boolean)
          );
          const additions: EditableLexiconRow[] = [];
          for (const entry of serverEntries) {
            const key = entry.source.trim().toLocaleLowerCase();
            if (key && !existing.has(key)) {
              existing.add(key);
              additions.push(makeRow(entry));
              mergedCount += 1;
            }
          }
          return [...current, ...additions];
        });
        setLexiconStatus(
          mergedCount > 0
            ? `Merged ${mergedCount} starter ${mergedCount === 1 ? "entry" : "entries"} while keeping your unsaved edits. Click Save Lexicon to persist.`
            : "All starter preset entries are already present. Click Save Lexicon to save your edits."
        );
      }
    } catch {
      setLexiconError("Could not load starter preset.");
    } finally {
      setImportingStarter(false);
    }
  }

  function handleExportJson() {
    const cleanedEntries: BurmeseLexiconEntry[] = rows
      .filter((row) => row.source.trim() && row.spoken.trim())
      .map(({ source, spoken, note }) => ({
        source: source.trim(),
        spoken: spoken.trim(),
        ...(note?.trim() ? { note: note.trim() } : {})
      }));
    const payload = JSON.stringify({ entries: cleanedEntries }, null, 2) + "\n";
    const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "delights-vox-burmese-lexicon.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleImportJson(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setLexiconError("");
    setLexiconStatus("");
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const rawList = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : null;

      if (!rawList) {
        setLexiconError("Invalid JSON format. Expected an array or an object with an \"entries\" array.");
        return;
      }

      const validIncoming: BurmeseLexiconEntry[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const source = typeof rec.source === "string" ? rec.source.trim() : "";
        const spoken = typeof rec.spoken === "string" ? rec.spoken.trim() : "";
        const note = typeof rec.note === "string" ? rec.note.trim() : "";
        if (source && spoken) {
          validIncoming.push({ source, spoken, note });
        }
      }

      if (validIncoming.length === 0) {
        setLexiconError("No valid lexicon entries found in the selected JSON file.");
        return;
      }

      let added = 0;
      let updated = 0;
      setRows((current) => {
        const next = [...current];
        const byKey = new Map<string, number>();
        next.forEach((row, idx) => {
          const key = row.source.trim().toLocaleLowerCase();
          if (key) byKey.set(key, idx);
        });

        for (const incoming of validIncoming) {
          const key = incoming.source.toLocaleLowerCase();
          const existingIdx = byKey.get(key);
          if (existingIdx !== undefined) {
            next[existingIdx] = {
              ...next[existingIdx],
              source: incoming.source,
              spoken: incoming.spoken,
              note: incoming.note || next[existingIdx].note
            };
            updated += 1;
          } else {
            byKey.set(key, next.length);
            next.push(makeRow(incoming));
            added += 1;
          }
        }
        return next;
      });
      setDirty(true);
      setLexiconStatus(`Imported ${added} new and ${updated} updated entries. Click Save Lexicon to apply.`);
    } catch {
      setLexiconError("Could not parse JSON file. Please check the file syntax.");
    }
  }

  async function saveLexicon() {
    if (saving) return;
    setLexiconError("");
    setLexiconStatus("");

    if (incompleteIds.size > 0) {
      setLexiconError("Please fill in both Source and Spoken form for highlighted rows (or delete empty rows).");
      return;
    }
    if (duplicateKeys.size > 0) {
      setLexiconError(`Duplicate source terms found (${Array.from(duplicateKeys).slice(0, 3).join(", ")}). Each Source term must be unique.`);
      return;
    }

    const cleanedEntries: BurmeseLexiconEntry[] = rows
      .filter((entry) => entry.source.trim() && entry.spoken.trim())
      .map(({ source, spoken, note }) => ({
        source: source.trim(),
        spoken: spoken.trim(),
        ...(note?.trim() ? { note: note.trim() } : {})
      }));

    setSaving(true);
    try {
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
      setDirty(false);
      onClose();
      onLexiconSaved();
    } catch {
      setLexiconError("Could not save the Burmese lexicon.");
    } finally {
      setSaving(false);
    }
  }

  const hasValidationErrors = duplicateKeys.size > 0 || incompleteIds.size > 0;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 px-4 py-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        className="studio-card-bg flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
      >
        {/* Sticky Header */}
        <div className="flex flex-col gap-3 border-b border-studio-border/70 p-5 pb-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-studio-text">Burmese Pronunciation Lexicon</h2>
              <p className="text-sm text-studio-muted">
                Local replacements for names, brands, and loanwords (case-insensitive for English terms).
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              aria-label="Close lexicon"
              className="studio-soft-chip-bg grid h-9 w-9 shrink-0 place-items-center rounded-xl border text-studio-muted transition hover:text-studio-text disabled:opacity-50"
            >
              <X size={16} />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-studio-muted" />
              <input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search source, spoken form, or note..."
                className="studio-control-bg w-full rounded-xl border py-2 pl-8 pr-3 text-xs text-studio-text outline-none focus:border-studio-accent"
              />
            </div>
            <span className="text-xs font-medium tabular-nums text-studio-muted">
              {searchQuery.trim() ? `${filteredRows.length} / ${rows.length}` : `${rows.length} entries`}
            </span>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(event) => void handleImportJson(event)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              title="Import lexicon from JSON"
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
            >
              <Upload size={13} /> Import
            </button>
            <button
              type="button"
              disabled={rows.length === 0}
              onClick={handleExportJson}
              title="Export lexicon to JSON"
              className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 disabled:opacity-40"
            >
              <Download size={13} /> Export
            </button>
          </div>

          {lexiconStatus && (
            <p className="rounded-xl border border-studio-accent/30 bg-studio-accent/12 px-3 py-2 text-xs font-semibold text-studio-accent">
              {lexiconStatus}
            </p>
          )}
          {lexiconError && (
            <p className="rounded-xl border border-red-500/30 bg-red-500/12 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-300">
              {lexiconError}
            </p>
          )}
        </div>

        {/* Scrollable Entries List */}
        <div className="grid flex-1 content-start gap-2 overflow-y-auto px-5 py-4">
          {loading ? (
            <p className="py-8 text-center text-xs text-studio-muted">Loading lexicon...</p>
          ) : rows.length === 0 ? (
            <p className="rounded-xl border border-dashed border-studio-border px-4 py-6 text-center text-xs text-studio-muted">
              No custom entries yet. Click &ldquo;Load Starter Preset&rdquo; below or add your own terms.
            </p>
          ) : filteredRows.length === 0 ? (
            <p className="rounded-xl border border-dashed border-studio-border px-4 py-6 text-center text-xs text-studio-muted">
              No entries match &ldquo;{searchQuery}&rdquo;.
            </p>
          ) : (
            filteredRows.map((entry) => {
              const key = entry.source.trim().toLocaleLowerCase();
              const isDup = Boolean(key && duplicateKeys.has(key));
              const isIncomplete = incompleteIds.has(entry._id);
              const rowAlert = isDup || isIncomplete;

              return (
                <div
                  key={entry._id}
                  className={`studio-nested-card-bg grid gap-2 rounded-xl border p-2.5 sm:grid-cols-[1fr_1fr_1fr_auto] ${
                    rowAlert ? "border-red-500/50 bg-red-500/5" : ""
                  }`}
                >
                  <input
                    ref={(el) => {
                      sourceInputRefs.current[entry._id] = el;
                    }}
                    value={entry.source}
                    onChange={(event) => updateRow(entry._id, { source: event.target.value })}
                    onKeyDown={(event) => handleRowKeyDown(event, entry._id)}
                    placeholder="Source (e.g. YouTube)"
                    className={`studio-control-bg rounded-lg border px-2.5 py-2 text-sm text-studio-text outline-none focus:border-studio-accent ${
                      isDup ? "border-red-500/70" : ""
                    }`}
                  />
                  <input
                    value={entry.spoken}
                    onChange={(event) => updateRow(entry._id, { spoken: event.target.value })}
                    onKeyDown={(event) => handleRowKeyDown(event, entry._id)}
                    placeholder="Spoken form (e.g. ယူကျု)"
                    className={`studio-control-bg rounded-lg border px-2.5 py-2 text-sm text-studio-text outline-none focus:border-studio-accent ${
                      isIncomplete && !entry.spoken.trim() ? "border-red-500/70" : ""
                    }`}
                  />
                  <input
                    value={entry.note || ""}
                    onChange={(event) => updateRow(entry._id, { note: event.target.value })}
                    onKeyDown={(event) => handleRowKeyDown(event, entry._id)}
                    placeholder="Note (optional)"
                    className="studio-control-bg rounded-lg border px-2.5 py-2 text-sm text-studio-text outline-none focus:border-studio-accent"
                  />
                  <button
                    type="button"
                    onClick={() => deleteRow(entry._id)}
                    aria-label="Delete lexicon entry"
                    className="grid h-9 w-9 place-items-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-600 transition hover:bg-red-500/20 dark:text-red-300"
                  >
                    <Trash2 size={15} />
                  </button>
                  {rowAlert && (
                    <p className="text-[11px] font-medium text-red-600 dark:text-red-300 sm:col-span-4">
                      {isDup
                        ? "Duplicate Source term — keep only one entry per term."
                        : "Both Source and Spoken form are required."}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Live Sandbox Tester + Sticky Footer */}
        <div className="grid gap-3 border-t border-studio-border/70 bg-studio-panel/60 p-5 pt-3.5">
          <div className="grid gap-1.5">
            <input
              value={sandboxText}
              onChange={(event) => setSandboxText(event.target.value)}
              placeholder="Live test phrase (e.g. youtube မှာ AI 5G ကြည့်မယ်)..."
              className="studio-control-bg w-full rounded-xl border px-3 py-2 text-xs text-studio-text outline-none focus:border-studio-accent"
            />
            {sandboxPreview && (
              <div className="rounded-xl border border-studio-accent/25 bg-studio-accent/10 px-3 py-2 text-xs">
                <span className="font-semibold text-studio-accent">Preview: </span>
                <span className="selectable text-studio-text">{sandboxPreview.normalizedScript}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={addEntryRow}
                className="studio-soft-chip-bg inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold text-studio-text transition hover:border-studio-accent/60"
              >
                <Plus size={15} /> Add Entry
              </button>
              <button
                type="button"
                disabled={importingStarter || saving}
                onClick={() => void importStarterPreset()}
                className="inline-flex items-center gap-2 rounded-xl border border-studio-accent/35 bg-studio-accent/12 px-3 py-2 text-sm font-semibold text-studio-accent transition hover:bg-studio-accent/20 disabled:opacity-50"
              >
                <Sparkles size={15} />
                {importingStarter ? "Loading..." : `Load Starter Preset (${starterPresetCount})`}
              </button>
            </div>
            <button
              type="button"
              disabled={saving || hasValidationErrors}
              onClick={() => void saveLexicon()}
              className="inline-flex items-center gap-2 rounded-xl bg-studio-accent px-4 py-2 text-sm font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:opacity-50"
            >
              <Save size={15} /> {saving ? "Saving..." : "Save Lexicon"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
