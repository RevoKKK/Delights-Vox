"use client";


import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Eraser,
  FilePlus2,
  FileText,
  KeyRound,
  Keyboard,
  Loader2,
  RefreshCw,
  Sparkles,
  Undo2,
  Users,
  WandSparkles,
  X
} from "lucide-react";
import {
  EMOTION_PRESETS,
  INLINE_TAG_REGEX,
  PAUSE_PRESETS,
  stripInlineEmotionTags,
  VOCALIZATION_PRESETS
} from "@/lib/script/emotion-tags";
import { countSpokenWords } from "@/lib/script/language-utils";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script/script-limits";
import {
  detectSpeakersInScript,
  getSpeakerColorStyle,
  SAMPLE_PODCAST_SCRIPT
} from "@/lib/script/dialogue-utils";
import type { SpeakerConfig, SpeakerMode } from "@/lib/types";
import {
  DEFAULT_AUTO_TAG_MODEL,
  GEMINI_REWRITE_MODELS,
  type GeminiModelOption
} from "@/lib/script/script-rewrite";

interface ScriptInputProps {
  title: string;
  script: string;
  error?: string;
  onTitleChange: (value: string) => void;
  onScriptChange: (value: string) => void;
  onNewProject?: () => void;
  newProjectDisabled?: boolean;
  speakerMode?: SpeakerMode;
  speakers?: SpeakerConfig[];
  onSwitchToMultiSpeaker?: () => void;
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

export function ScriptInput({ title, script, error, onTitleChange, onScriptChange, onNewProject, newProjectDisabled, speakerMode = "single", speakers = [], onSwitchToMultiSpeaker }: ScriptInputProps) {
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

  const [autoIncludeEmotion, setAutoIncludeEmotion] = useState(true);
  const [autoIncludePause, setAutoIncludePause] = useState(true);
  const [autoIncludeVocalization, setAutoIncludeVocalization] = useState(true);
  const [autoTagging, setAutoTagging] = useState(false);
  const [autoMenuOpen, setAutoMenuOpen] = useState(false);
  const autoMenuRef = useRef<HTMLDivElement | null>(null);
  const [autoTagStatus, setAutoTagStatus] = useState("");
  const [autoTagError, setAutoTagError] = useState("");
  const [undoScript, setUndoScript] = useState<string | null>(null);
  const [dismissedMultiHint, setDismissedMultiHint] = useState(false);

  const detectedSpeakers = useMemo(() => detectSpeakersInScript(script), [script]);

  function insertSpeakerPrefix(name: string) {
    const label = `${name.trim() || "Speaker"}: `;
    const el = textareaRef.current;
    if (!el) {
      const prefix = script.trim() && !script.endsWith("\n") ? "\n" : "";
      onScriptChange(`${script}${prefix}${label}`);
      return;
    }
    const start = el.selectionStart ?? script.length;
    const end = el.selectionEnd ?? start;
    const before = script.slice(0, start);
    const after = script.slice(end);
    const needNewline = before.length > 0 && !before.endsWith("\n");
    const insert = `${needNewline ? "\n" : ""}${label}`;
    const nextVal = `${before}${insert}${after}`;
    const nextPos = before.length + insert.length;
    onScriptChange(nextVal);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextPos, nextPos);
    });
  }

  const autoSelectedCount =
    Number(autoIncludeEmotion) + Number(autoIncludePause) + Number(autoIncludeVocalization);

  useEffect(() => {
    if (!autoMenuOpen) return;
    function handlePointerDown(event: MouseEvent) {
      if (autoMenuRef.current && !autoMenuRef.current.contains(event.target as Node)) {
        setAutoMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setAutoMenuOpen(false);
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [autoMenuOpen]);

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

  const spokenWordCount = useMemo(() => countSpokenWords(spokenText), [spokenText]);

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

    if (!autoIncludeEmotion && !autoIncludePause && !autoIncludeVocalization) {
      setAutoTagError("Select at least one tag type (Emotion, Pause, or Vocalization).");
      return;
    }

    if (spokenText.length < 10) {
      setAutoTagError("Enter at least 10 characters of script before using Auto Tags.");
      return;
    }

    setAutoTagging(true);
    try {
      const response = await fetch("/api/scripts/auto-tag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script,
          model: autoTagModel,
          includeEmotion: autoIncludeEmotion,
          includePause: autoIncludePause,
          includeVocalization: autoIncludeVocalization
        })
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
      setAutoMenuOpen(false);
      setPendingAutoTag(spokenText.length >= 10);
      setKeyError("");
      setKeySaveStatus("idle");
      setKeyModalOpen(true);
      return;
    }
    if (autoSelectedCount === 0) {
      setAutoMenuOpen(true);
      return;
    }
    setAutoMenuOpen(false);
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
          {onNewProject && (
            <button
              type="button"
              disabled={newProjectDisabled}
              onClick={onNewProject}
              title="Start a new project (clears project name & script)"
              className="studio-soft-chip-bg inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              <FilePlus2 size={12} />
              New Project
            </button>
          )}
        </div>
      </div>

      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-studio-muted" htmlFor="title">
        Project Name
      </label>
      <input
        id="title"
        maxLength={100}
        value={title}
        onChange={(event) => onTitleChange(event.target.value)}
        placeholder="e.g. Placebo Ep 01 (becomes folder & WAV name)"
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
          <div ref={autoMenuRef} className="relative inline-flex items-stretch">
            <div className="inline-flex items-stretch overflow-hidden rounded-full border border-studio-accent/40 bg-studio-accent/15">
              <button
                type="button"
                onClick={handleAutoAddClick}
                disabled={autoTagging || (geminiConfigured && spokenText.length < 10)}
                title={
                  !geminiConfigured
                    ? "Set up Gemini API key to run Auto Tags"
                    : spokenText.length < 10
                      ? "Paste at least 10 characters of script to use Auto Tags"
                      : autoSelectedCount === 0
                        ? "Choose at least one tag type"
                        : `Auto Tags (${autoSelectedCount}/3 selected) using ${autoTagModel} — keeps original text untouched`
                }
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast disabled:cursor-not-allowed disabled:opacity-45"
              >
                {autoTagging ? <Loader2 size={12} className="animate-spin" /> : <WandSparkles size={12} />}
                <span>
                  {autoTagging
                    ? "Tagging..."
                    : autoSelectedCount < 3
                      ? `Auto Tags (${autoSelectedCount}/3)`
                      : "Auto Tags"}
                </span>
              </button>
              <span aria-hidden="true" className="w-px bg-studio-accent/30" />
              <button
                type="button"
                disabled={autoTagging}
                onClick={() => setAutoMenuOpen((open) => !open)}
                aria-haspopup="menu"
                aria-expanded={autoMenuOpen}
                aria-label="Auto Tags options and Gemini settings"
                title="Choose tag types & Gemini model"
                className="relative inline-flex items-center justify-center px-2 py-1 text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ChevronDown size={13} className={`transition-transform ${autoMenuOpen ? "rotate-180" : ""}`} />
                {!geminiConfigured && (
                  <span
                    aria-hidden="true"
                    className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-400"
                  />
                )}
              </button>
            </div>

            {autoMenuOpen && (
              <div
                role="menu"
                className="studio-card-bg absolute right-0 top-full z-30 mt-2 w-64 rounded-xl border border-studio-border p-2 shadow-xl"
              >
                <div className="mb-1.5 flex items-center justify-between px-2 pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-studio-muted">
                  <span>Auto Tags Options</span>
                  <span className="tabular-nums text-studio-accent">{autoSelectedCount}/3</span>
                </div>

                <div className="grid gap-1">
                  {[
                    {
                      label: "Emotion & Delivery",
                      hint: "[calm], [serious], [storytelling]",
                      checked: autoIncludeEmotion,
                      toggle: () => setAutoIncludeEmotion((v) => !v)
                    },
                    {
                      label: "Pause",
                      hint: "[pause 0.3s] – [pause 1.5s]",
                      checked: autoIncludePause,
                      toggle: () => setAutoIncludePause((v) => !v)
                    },
                    {
                      label: "Vocalization",
                      hint: "[sigh], [laughing], [Uhm]",
                      checked: autoIncludeVocalization,
                      toggle: () => setAutoIncludeVocalization((v) => !v)
                    }
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={item.checked}
                      onClick={item.toggle}
                      className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                        item.checked
                          ? "bg-studio-accent/12 text-studio-text"
                          : "text-studio-muted hover:bg-studio-panelSoft hover:text-studio-text"
                      }`}
                    >
                      <span className="grid gap-0.5">
                        <span className="text-xs font-semibold leading-tight text-studio-text">{item.label}</span>
                        <span className="text-[11px] leading-tight text-studio-muted">{item.hint}</span>
                      </span>
                      <span
                        aria-hidden="true"
                        className={`grid h-4 w-4 shrink-0 place-items-center rounded border transition ${
                          item.checked
                            ? "border-studio-accent bg-studio-accent text-studio-accentContrast"
                            : "border-studio-border bg-transparent"
                        }`}
                      >
                        {item.checked && <Check size={11} strokeWidth={3} />}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="my-1.5 border-t border-studio-border/80" />

                <button
                  type="button"
                  onClick={() => {
                    setAutoMenuOpen(false);
                    setPendingAutoTag(false);
                    setKeyError("");
                    setKeySaveStatus("idle");
                    setKeyModalOpen(true);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition hover:bg-studio-panelSoft"
                >
                  <span className="inline-flex items-center gap-2 font-medium text-studio-text">
                    <KeyRound size={13} className="text-studio-muted" />
                    <span>Gemini Key &amp; Model</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        geminiConfigured ? "bg-emerald-500" : "bg-amber-400"
                      }`}
                    />
                    <span className={geminiConfigured ? "text-studio-muted" : "text-amber-500 dark:text-amber-300"}>
                      {geminiConfigured ? "Ready" : "Set Key"}
                    </span>
                  </span>
                </button>
              </div>
            )}
          </div>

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

      {/* Single-mode Smart Multi-Speaker Paste Hint */}
      {speakerMode === "single" && detectedSpeakers.length >= 2 && !dismissedMultiHint && onSwitchToMultiSpeaker && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-studio-accent/35 bg-studio-accent/10 px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-studio-text">
            <Users size={13} className="text-studio-accent" />
            Detected {detectedSpeakers.length} speakers ({detectedSpeakers.slice(0, 3).map((d) => d.name).join(", ")})
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onSwitchToMultiSpeaker}
              className="rounded-lg bg-studio-accent px-2.5 py-1 text-[11px] font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover"
            >
              Switch to Multi-Speaker
            </button>
            <button
              type="button"
              onClick={() => setDismissedMultiHint(true)}
              aria-label="Dismiss multi-speaker hint"
              className="studio-soft-chip-bg grid h-6 w-6 place-items-center rounded-lg border text-studio-muted hover:text-studio-text"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      )}

      {/* Multi-Speaker Quick-Insert Speaker Chips */}
      {speakerMode === "multi" && (
        <div className="studio-control-bg mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-studio-muted">
              <Users size={12} className="text-studio-accent" />
              Insert speaker:
            </span>
            {speakers.map((spk, idx) => {
              const color = getSpeakerColorStyle(spk.color, idx);
              return (
                <button
                  key={spk.id}
                  type="button"
                  onClick={() => insertSpeakerPrefix(spk.name)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-xs font-semibold transition hover:brightness-110 ${color.badge}`}
                  title={`Insert "${spk.name}: " at cursor`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${color.dot}`} />
                  {spk.name || `Speaker ${idx + 1}`}:
                </button>
              );
            })}
          </div>
          {!script.trim() && (
            <button
              type="button"
              onClick={() => onScriptChange(SAMPLE_PODCAST_SCRIPT)}
              className="studio-soft-chip-bg rounded-lg border px-2 py-0.5 text-[11px] font-semibold text-studio-accent transition hover:border-studio-accent/60"
            >
              Insert Sample Dialogue
            </button>
          )}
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
        placeholder={speakerMode === "multi" ? "Write dialogue using Host: and Guest: on new lines... You can combine with [warm], [chuckle], or [pause 0.5s]." : "Paste the voice script here... Tip: use Host: and Guest: on new lines for Multi-Speaker podcasts, or click Auto Add for voice tags."}
        className="studio-control-bg min-h-72 w-full resize-y rounded-2xl border px-4 py-3 text-sm leading-7 text-studio-text outline-none transition placeholder:text-studio-muted/60 focus:border-studio-accent sm:text-[15px]"
      />

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
        <span className={error ? "font-medium text-red-600 dark:text-red-400" : "text-studio-muted"}>
          {error || "Long scripts are chunked automatically with inline tags preserved into one final WAV."}
        </span>
        <span className="font-medium tabular-nums text-studio-muted">{spokenWordCount} spoken words</span>
      </div>

      {/* Gemini Auto Tags Model & API Key Modal */}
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
                    Gemini Auto Tags Settings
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