"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Eraser,
  FileText,
  KeyRound,
  Keyboard,
  Loader2,
  RefreshCw,
  Sparkles,
  Undo2,
  WandSparkles,
  X
} from "lucide-react";
import {
  EMOTION_PRESETS,
  INLINE_TAG_REGEX,
  PAUSE_PRESETS,
  stripInlineEmotionTags,
  VOCALIZATION_PRESETS
} from "@/lib/emotion-tags";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script-limits";
import {
  DEFAULT_AUTO_TAG_MODEL,
  GEMINI_REWRITE_MODELS,
  type GeminiModelOption
} from "@/lib/script-rewrite";

interface ScriptInputProps {
  title: string;
  script: string;
  error?: string;
  onTitleChange: (value: string) => void;
  onScriptChange: (value: string) => void;
}

type TagCategory = "emotion" | "delivery" | "vocalization" | "pause";
type KeySaveStatus = "idle" | "saving" | "saved" | "failed";

interface GeminiSettingsResponse {
  configured: boolean;
  maskedKey: string;
}

interface GeminiModelsResponse {
  source?: "live" | "curated";
  models?: GeminiModelOption[];
}

const AUTO_TAG_MODEL_SESSION_KEY = "delights-autotag-model-v1";

const emotionItems = EMOTION_PRESETS.filter((item) => item.category === "emotion");
const deliveryItems = EMOTION_PRESETS.filter((item) => item.category === "delivery");

export function ScriptInput({ title, script, error, onTitleChange, onScriptChange }: ScriptInputProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [activeCategory, setActiveCategory] = useState<TagCategory>("emotion");
  const [toolbarOpen, setToolbarOpen] = useState(true);

  // Auto Add (Gemini) state
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [maskedGeminiKey, setMaskedGeminiKey] = useState("");
  const [autoTagModel, setAutoTagModel] = useState<string>(DEFAULT_AUTO_TAG_MODEL);
  const [availableModels, setAvailableModels] = useState<GeminiModelOption[]>([...GEMINI_REWRITE_MODELS]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [keySaveStatus, setKeySaveStatus] = useState<KeySaveStatus>("idle");
  const [keyError, setKeyError] = useState("");
  const [pendingAutoTag, setPendingAutoTag] = useState(false);

  const [autoTagging, setAutoTagging] = useState(false);
  const [autoTagStatus, setAutoTagStatus] = useState("");
  const [autoTagError, setAutoTagError] = useState("");
  const [undoScript, setUndoScript] = useState<string | null>(null);

  useEffect(() => {
    try {
      const savedModel = sessionStorage.getItem(AUTO_TAG_MODEL_SESSION_KEY);
      if (savedModel && savedModel.trim()) {
        setAutoTagModel(savedModel.trim());
      }
    } catch {
      // Ignore storage read errors
    }
  }, []);

  const handleModelChange = (nextModel: string) => {
    setAutoTagModel(nextModel);
    try {
      sessionStorage.setItem(AUTO_TAG_MODEL_SESSION_KEY, nextModel);
    } catch {
      // Ignore storage write errors
    }
  };

  const loadGeminiSettings = useCallback(async () => {
    try {
      const response = await fetch("/api/settings/gemini", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as GeminiSettingsResponse;
      setGeminiConfigured(Boolean(data.configured));
      setMaskedGeminiKey(data.maskedKey || "");
    } catch {
      setGeminiConfigured(false);
      setMaskedGeminiKey("");
    }
  }, []);

  const loadGeminiModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const response = await fetch("/api/settings/gemini/models", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as GeminiModelsResponse;
      if (Array.isArray(data.models) && data.models.length > 0) {
        setAvailableModels(data.models);
      }
    } catch {
      // Keep built-in fallback models
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGeminiSettings();
  }, [loadGeminiSettings]);

  useEffect(() => {
    if (keyModalOpen) {
      void loadGeminiModels();
    }
  }, [keyModalOpen, loadGeminiModels]);

  const tagCount = useMemo(() => {
    const matches = script.match(INLINE_TAG_REGEX);
    return matches ? matches.length : 0;
  }, [script]);

  const spokenText = useMemo(() => stripInlineEmotionTags(script).trim(), [script]);

  const spokenWordCount = useMemo(() => {
    return spokenText ? spokenText.split(/\s+/).filter(Boolean).length : 0;
  }, [spokenText]);

  function insertTag(tag: string) {
    const textarea = textareaRef.current;
    if (!textarea) {
      const separator = script.length > 0 && !/\s$/.test(script) ? " " : "";
      onScriptChange(`${script}${separator}${tag} `);
      return;
    }

    const start = textarea.selectionStart ?? script.length;
    const end = textarea.selectionEnd ?? start;
    const before = script.slice(0, start);
    const after = script.slice(end);

    const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const needsTrailingSpace = after.length === 0 || !/^\s/.test(after);
    const insertion = `${needsLeadingSpace ? " " : ""}${tag}${needsTrailingSpace ? " " : ""}`;
    const nextScript = `${before}${insertion}${after}`;
    const nextCursor = before.length + insertion.length;

    onScriptChange(nextScript);

    window.requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(nextCursor, nextCursor);
    });
  }

  function clearAllTags() {
    if (tagCount === 0) return;
    setUndoScript(script);
    setAutoTagStatus("");
    setAutoTagError("");
    onScriptChange(stripInlineEmotionTags(script));
  }

  function handleUndoAutoTag() {
    if (undoScript === null) return;
    onScriptChange(undoScript);
    setUndoScript(null);
    setAutoTagStatus("");
    setAutoTagError("");
  }

  async function runAutoAddTags() {
    setAutoTagError("");
    setAutoTagStatus("");

    if (spokenText.length < 10) {
      setAutoTagError("Enter at least 10 characters of script before using Auto Add.");
      return;
    }

    setAutoTagging(true);
    try {
      const response = await fetch("/api/script/auto-tag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script, model: autoTagModel })
      });
      const data = (await response.json()) as {
        ok?: boolean;
        code?: string;
        model?: string;
        taggedScript?: string;
        tagCount?: number;
        error?: string;
      };

      if (data.code === "MISSING_API_KEY") {
        setGeminiConfigured(false);
        setPendingAutoTag(true);
        setKeyError("");
        setKeySaveStatus("idle");
        setKeyModalOpen(true);
        return;
      }

      if (!response.ok || !data.ok || typeof data.taggedScript !== "string") {
        throw new Error(data.error || "Could not auto-add voice tags.");
      }

      setUndoScript(script);
      onScriptChange(data.taggedScript);
      const added = data.tagCount ?? 0;
      const usedModel = data.model || autoTagModel;
      setAutoTagStatus(
        added > 0
          ? `Added ${added} voice ${added === 1 ? "tag" : "tags"} (${usedModel}) without changing your original text.`
          : "No additional tags needed for this script."
      );
    } catch (caught) {
      setAutoTagError(caught instanceof Error ? caught.message : "Could not auto-add voice tags.");
    } finally {
      setAutoTagging(false);
    }
  }

  function handleAutoAddClick() {
    if (autoTagging) return;
    if (!geminiConfigured) {
      setPendingAutoTag(spokenText.length >= 10);
      setKeyError("");
      setKeySaveStatus("idle");
      setKeyModalOpen(true);
      return;
    }
    void runAutoAddTags();
  }

  async function saveGeminiApiKey() {
    setKeySaveStatus("saving");
    setKeyError("");

    try {
      const response = await fetch("/api/settings/gemini", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: geminiApiKey })
      });
      const data = (await response.json()) as {
        ok?: boolean;
        configured?: boolean;
        maskedKey?: string;
        error?: string;
      };
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not save Gemini API key.");
      }

      const shouldRunNow = pendingAutoTag && spokenText.length >= 10;
      setGeminiApiKey("");
      setGeminiConfigured(Boolean(data.configured));
      setMaskedGeminiKey(data.maskedKey || "");
      setKeySaveStatus("saved");
      setPendingAutoTag(false);
      void loadGeminiModels();

      window.setTimeout(() => {
        setKeyModalOpen(false);
        setKeySaveStatus("idle");
        if (shouldRunNow) {
          void runAutoAddTags();
        }
      }, 500);
    } catch (caught) {
      setKeySaveStatus("failed");
      setKeyError(caught instanceof Error ? caught.message : "Could not save Gemini API key.");
    }
  }

  const categoryTabs: Array<{ id: TagCategory; label: string; count: number }> = [
    { id: "emotion", label: "Emotions", count: emotionItems.length },
    { id: "delivery", label: "Delivery", count: deliveryItems.length },
    { id: "vocalization", label: "Vocalizations", count: VOCALIZATION_PRESETS.length },
    { id: "pause", label: "Pauses", count: PAUSE_PRESETS.length }
  ];

  const activeItems =
    activeCategory === "emotion"
      ? emotionItems.map((item) => ({ tag: item.tag, label: item.label, hint: item.hint }))
      : activeCategory === "delivery"
        ? deliveryItems.map((item) => ({ tag: item.tag, label: item.label, hint: item.hint }))
        : activeCategory === "vocalization"
          ? VOCALIZATION_PRESETS.map((item) => ({ tag: item.tag, label: item.label, hint: item.hint }))
          : PAUSE_PRESETS.map((item) => ({ tag: item.tag, label: item.label, hint: `Insert ${item.tag} silence` }));

  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <Keyboard size={19} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-studio-text sm:text-lg">Script Input</h2>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {tagCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-studio-accent/35 bg-studio-accent/15 px-3 py-1 text-xs font-semibold text-studio-accent">
              <Sparkles size={12} />
              {tagCount} {tagCount === 1 ? "tag" : "tags"}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-full border border-studio-border bg-studio-panelSoft px-3 py-1 text-xs font-medium tabular-nums text-studio-muted">
            <FileText size={13} />
            {script.length}/{MAX_SCRIPT_CHARACTERS.toLocaleString()}
          </span>
        </div>
      </div>

      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-studio-muted" htmlFor="title">
        Title
      </label>
      <input
        id="title"
        maxLength={100}
        value={title}
        onChange={(event) => onTitleChange(event.target.value)}
        placeholder="Optional script title"
        className="studio-control-bg mb-4 w-full rounded-xl border px-3.5 py-2.5 text-sm text-studio-text outline-none transition placeholder:text-studio-muted/65 focus:border-studio-accent"
      />

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <label className="block text-xs font-semibold uppercase tracking-wide text-studio-muted" htmlFor="script">
          Script
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setToolbarOpen((open) => !open)}
            className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
          >
            <Sparkles size={13} className="text-studio-accent" />
            {toolbarOpen ? "Hide Voice Tags" : "Voice Tags"}
          </button>

          <button
            type="button"
            onClick={handleAutoAddClick}
            disabled={autoTagging || (geminiConfigured && spokenText.length < 10)}
            title={
              !geminiConfigured
                ? "Configure Gemini API key to auto-insert voice tags without changing your text"
                : spokenText.length < 10
                  ? "Paste at least 10 characters of script to use Auto Add"
                  : `Auto-insert voice & pause tags using ${autoTagModel} without changing a single word`
            }
            className="inline-flex items-center gap-1.5 rounded-full border border-studio-accent/40 bg-studio-accent/15 px-3 py-1 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast disabled:cursor-not-allowed disabled:opacity-45"
          >
            {autoTagging ? <Loader2 size={12} className="animate-spin" /> : <WandSparkles size={12} />}
            {autoTagging ? "Adding Tags..." : "Auto Add"}
          </button>

          <button
            type="button"
            onClick={() => {
              setPendingAutoTag(false);
              setKeyError("");
              setKeySaveStatus("idle");
              setKeyModalOpen(true);
            }}
            title={
              geminiConfigured
                ? `Gemini Auto Add (${autoTagModel}) · Key ${maskedGeminiKey}`
                : "Set Gemini API Key & Model for Auto Add"
            }
            aria-label="Gemini API key and model settings"
            className="studio-soft-chip-bg relative grid h-7 w-7 place-items-center rounded-full border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text"
          >
            <KeyRound size={12} />
            <span
              aria-hidden="true"
              className={`absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full ${
                geminiConfigured ? "bg-studio-accent" : "bg-amber-400"
              }`}
            />
          </button>

          {undoScript !== null && (
            <button
              type="button"
              onClick={handleUndoAutoTag}
              className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
              title="Revert script to before the last tag change"
            >
              <Undo2 size={12} />
              Undo
            </button>
          )}

          {tagCount > 0 && (
            <button
              type="button"
              onClick={clearAllTags}
              className="inline-flex items-center gap-1.5 rounded-full border border-red-500/35 bg-red-500/10 px-3 py-1 text-xs font-semibold text-red-600 transition hover:border-red-500/60 hover:bg-red-500/20 dark:border-red-400/40 dark:bg-red-500/15 dark:text-red-300 dark:hover:bg-red-500/25"
              title="Remove all [emotion], [vocalization], and [pause] tags from script"
            >
              <Eraser size={12} />
              Clear Tags
            </button>
          )}
        </div>
      </div>

      {autoTagStatus && (
        <p className="mb-3 rounded-xl border border-studio-accent/30 bg-studio-accent/12 px-3 py-2 text-xs font-medium text-studio-accent">
          {autoTagStatus}
        </p>
      )}
      {autoTagError && (
        <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/12 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-300">
          {autoTagError}
        </p>
      )}

      {toolbarOpen && (
        <div className="studio-control-bg mb-3 rounded-xl border p-3">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {categoryTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveCategory(tab.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    activeCategory === tab.id
                      ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                      : "studio-soft-chip-bg border text-studio-muted hover:text-studio-text"
                  }`}
                >
                  {tab.label}
                  <span className="ml-1 opacity-75">({tab.count})</span>
                </button>
              ))}
            </div>
            <span className="text-[11px] text-studio-muted">Click to insert at cursor</span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {activeItems.map((item) => (
              <button
                key={item.tag}
                type="button"
                onClick={() => insertTag(item.tag)}
                title={item.hint}
                className="studio-soft-chip-bg rounded-lg border px-2.5 py-1 text-xs font-medium text-studio-text transition hover:border-studio-accent/60 hover:bg-studio-accent/15 hover:text-studio-accent"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <textarea
        ref={textareaRef}
        id="script"
        value={script}
        onChange={(event) => {
          setAutoTagStatus("");
          setAutoTagError("");
          onScriptChange(event.target.value);
        }}
        placeholder="Paste the voice script here... Tip: click Auto Add or insert [calm], [excited], [sighs], or [pause 0.8s] anywhere."
        className="studio-control-bg min-h-72 w-full resize-y rounded-2xl border px-4 py-3 text-sm leading-7 text-studio-text outline-none transition placeholder:text-studio-muted/60 focus:border-studio-accent sm:text-[15px]"
      />

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
        <span className={error ? "font-medium text-red-600 dark:text-red-400" : "text-studio-muted"}>
          {error || "Long scripts are chunked automatically with inline tags preserved into one final WAV."}
        </span>
        <span className="font-medium tabular-nums text-studio-muted">{spokenWordCount} spoken words</span>
      </div>

      {/* Gemini Auto Add Model & API Key Modal */}
      {keyModalOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 px-4 backdrop-blur-sm">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="voiceover-gemini-key-title"
            className="studio-card-bg w-full max-w-md rounded-2xl border p-5 shadow-2xl"
          >
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
                  <KeyRound size={18} />
                </div>
                <div>
                  <h2 id="voiceover-gemini-key-title" className="text-base font-semibold text-studio-text">
                    Gemini Auto Add Settings
                  </h2>
                  <p className="text-xs text-studio-muted">
                    Choose model and API key for voice tagging (original text stays unchanged).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setKeyModalOpen(false);
                  setPendingAutoTag(false);
                }}
                aria-label="Close Gemini settings dialog"
                className="studio-soft-chip-bg grid h-8 w-8 shrink-0 place-items-center rounded-xl border text-studio-muted transition hover:text-studio-text"
              >
                <X size={15} />
              </button>
            </div>

            <div className="grid gap-3.5">
              <div className="studio-control-bg flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs">
                <span className="text-studio-muted">API Key Status</span>
                <span
                  className={
                    geminiConfigured
                      ? "font-semibold text-studio-accent"
                      : "font-semibold text-amber-600 dark:text-amber-300"
                  }
                >
                  {geminiConfigured ? `Configured (${maskedGeminiKey})` : "Not configured"}
                </span>
              </div>

              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wide text-studio-muted">
                  <label htmlFor="autotag-model">Auto Add Model</label>
                  <button
                    type="button"
                    disabled={modelsLoading}
                    onClick={() => void loadGeminiModels()}
                    className="inline-flex items-center gap-1 normal-case tracking-normal text-studio-accent hover:underline disabled:opacity-50"
                  >
                    <RefreshCw size={11} className={modelsLoading ? "animate-spin" : ""} />
                    {modelsLoading ? "Refreshing..." : "Refresh"}
                  </button>
                </div>
                <select
                  id="autotag-model"
                  value={autoTagModel}
                  onChange={(event) => handleModelChange(event.target.value)}
                  className="studio-control-bg rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
                >
                  {availableModels.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>

              <label className="grid gap-1.5 text-xs font-semibold uppercase tracking-wide text-studio-muted">
                API Key {geminiConfigured && <span className="font-normal normal-case">(optional to replace)</span>}
                <input
                  type="password"
                  value={geminiApiKey}
                  onChange={(event) => setGeminiApiKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && geminiApiKey.trim() && keySaveStatus !== "saving") {
                      void saveGeminiApiKey();
                    }
                  }}
                  placeholder={geminiConfigured ? "Paste a new key to replace" : "Paste your Gemini API key"}
                  className="studio-control-bg rounded-xl border px-3.5 py-2.5 text-sm font-normal normal-case tracking-normal text-studio-text outline-none transition focus:border-studio-accent"
                />
              </label>

              <p className="text-xs leading-5 text-studio-muted">
                Saved locally in <code>.env.local</code> and shared with the Script tab. Never committed to Git.
              </p>

              {keyError && (
                <p className="rounded-xl border border-red-500/30 bg-red-500/12 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-300">
                  {keyError}
                </p>
              )}

              <button
                type="button"
                disabled={!geminiApiKey.trim() || keySaveStatus === "saving"}
                onClick={() => void saveGeminiApiKey()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-studio-accent px-4 py-2.5 text-sm font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {keySaveStatus === "saving" ? <Loader2 size={16} className="animate-spin" /> : <KeyRound size={16} />}
                {keySaveStatus === "saved"
                  ? "Saved"
                  : keySaveStatus === "saving"
                    ? "Saving..."
                    : pendingAutoTag
                      ? "Save Key & Auto Add Tags"
                      : "Save API Key"}
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}