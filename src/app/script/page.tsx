"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  CheckCircle2,
  Copy,
  Eraser,
  FilePenLine,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  WandSparkles,
  X
} from "lucide-react";
import { StudioPageShell } from "@/components/layout/StudioPageShell";
import { INLINE_TAG_REGEX, stripInlineEmotionTags } from "@/lib/script/emotion-tags";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script/script-limits";
import {
  DEFAULT_REWRITE_MODEL,
  GEMINI_REWRITE_MODELS,
  type GeminiModelOption,
  type GeminiRewriteModel
} from "@/lib/script/script-rewrite";

type RewriteStatus = "idle" | "rewriting" | "completed" | "failed";
type SyncStatus = "idle" | "syncing" | "synced" | "failed";
type KeySaveStatus = "idle" | "saving" | "saved" | "failed";

interface RewriteResponse {
  status: "completed" | "failed";
  title?: string;
  rewrittenScript?: string;
  rewrittenCharacterCount?: number;
  originalCharacterCount?: number;
  model?: string;
  autoEmotionTags?: boolean;
  tagCount?: number;
  error?: string;
  message?: string;
}

interface GeminiSettingsResponse {
  configured: boolean;
  maskedKey: string;
}

interface GeminiModelsResponse {
  source?: "live" | "curated";
  models?: GeminiModelOption[];
  warning?: string;
}

interface ScriptSessionState {
  title?: string;
  script?: string;
  model?: string;
  keepBurmese?: boolean;
  rewriteText?: boolean;
  includeEmotion?: boolean;
  includePause?: boolean;
  includeVocalization?: boolean;
  autoEmotionTags?: boolean;
  rewrittenScript?: string;
}

const SCRIPT_SESSION_KEY = "delights-script-session-v1";

const statusLabels: Record<RewriteStatus, string> = {
  idle: "Idle",
  rewriting: "Rewriting",
  completed: "Completed",
  failed: "Failed"
};

export default function ScriptPage() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [script, setScript] = useState("");
  const [model, setModel] = useState<GeminiRewriteModel>(DEFAULT_REWRITE_MODEL);
  const [availableModels, setAvailableModels] = useState<GeminiModelOption[]>([...GEMINI_REWRITE_MODELS]);
  const [modelsSource, setModelsSource] = useState<"live" | "curated">("curated");
  const [modelsLoading, setModelsLoading] = useState(false);
  const [keepBurmese, setKeepBurmese] = useState(true);
  const [rewriteText, setRewriteText] = useState(true);
  const [includeEmotion, setIncludeEmotion] = useState(true);
  const [includePause, setIncludePause] = useState(true);
  const [includeVocalization, setIncludeVocalization] = useState(true);
  const [status, setStatus] = useState<RewriteStatus>("idle");
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [maskedGeminiKey, setMaskedGeminiKey] = useState("");
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [keySaveStatus, setKeySaveStatus] = useState<KeySaveStatus>("idle");
  const [keyError, setKeyError] = useState("");
  const [error, setError] = useState("");
  const [rewrittenScript, setRewrittenScript] = useState("");
  const [copied, setCopied] = useState(false);
  const [sessionHydrated, setSessionHydrated] = useState(false);

  // Restore Script tab state when navigating back from another tab (resets on app close/reopen)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(SCRIPT_SESSION_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as ScriptSessionState;
        if (typeof saved.title === "string") setTitle(saved.title);
        if (typeof saved.script === "string") setScript(saved.script);
        if (typeof saved.model === "string" && saved.model.trim()) setModel(saved.model);
        if (typeof saved.keepBurmese === "boolean") setKeepBurmese(saved.keepBurmese);
        if (typeof saved.rewriteText === "boolean") setRewriteText(saved.rewriteText);
        if (typeof saved.includeEmotion === "boolean") {
          setIncludeEmotion(saved.includeEmotion);
        } else if (typeof saved.autoEmotionTags === "boolean") {
          setIncludeEmotion(saved.autoEmotionTags);
        }
        if (typeof saved.includePause === "boolean") {
          setIncludePause(saved.includePause);
        } else if (typeof saved.autoEmotionTags === "boolean") {
          setIncludePause(saved.autoEmotionTags);
        }
        if (typeof saved.includeVocalization === "boolean") {
          setIncludeVocalization(saved.includeVocalization);
        } else if (typeof saved.autoEmotionTags === "boolean") {
          setIncludeVocalization(saved.autoEmotionTags);
        }
        if (typeof saved.rewrittenScript === "string") setRewrittenScript(saved.rewrittenScript);
      }
    } catch {
      // Ignore storage read errors
    } finally {
      setSessionHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!sessionHydrated) return;
    try {
      const payload: ScriptSessionState = {
        title,
        script,
        model,
        keepBurmese,
        rewriteText,
        includeEmotion,
        includePause,
        includeVocalization,
        rewrittenScript
      };
      sessionStorage.setItem(SCRIPT_SESSION_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [sessionHydrated, title, script, model, keepBurmese, rewriteText, includeEmotion, includePause, includeVocalization, rewrittenScript]);

  const loadGeminiModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const response = await fetch("/api/settings/gemini/models", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as GeminiModelsResponse;
      if (Array.isArray(data.models) && data.models.length > 0) {
        setAvailableModels(data.models);
        setModelsSource(data.source === "live" ? "live" : "curated");
        setModel((current) =>
          data.models!.some((item) => item.id === current) ? current : data.models![0].id
        );
      }
    } catch {
      // Keep current model list
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const loadGeminiSettings = useCallback(async () => {
    try {
      const response = await fetch("/api/settings/gemini", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as GeminiSettingsResponse;
      setGeminiConfigured(data.configured);
      setMaskedGeminiKey(data.maskedKey || "");
    } catch {
      setGeminiConfigured(false);
      setMaskedGeminiKey("");
    }
  }, []);

  useEffect(() => {
    void loadGeminiSettings();
    void loadGeminiModels();
  }, [loadGeminiSettings, loadGeminiModels]);

  const scriptError = useMemo(() => {
    const trimmed = script.trim();
    if (!trimmed) return "Script is required.";
    if (trimmed.length < 10) return "Script must be at least 10 characters.";
    if (trimmed.length > MAX_SCRIPT_CHARACTERS) {
      return `Script must be ${MAX_SCRIPT_CHARACTERS.toLocaleString()} characters or fewer.`;
    }
    return "";
  }, [script]);

  const rewriteTagCount = useMemo(() => {
    if (!rewrittenScript) return 0;
    const matches = rewrittenScript.match(INLINE_TAG_REGEX);
    return matches ? matches.length : 0;
  }, [rewrittenScript]);

  const syncVoiceOverDraft = useCallback(
    async (nextScript: string) => {
      if (!nextScript.trim() || nextScript.trim().length < 10) return false;

      setSyncStatus("syncing");
      const response = await fetch("/api/drafts/voice-over", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title ? `${title} Narration` : "Narration Rewrite",
          script: nextScript
        })
      });

      if (!response.ok) {
        setSyncStatus("failed");
        return false;
      }

      setSyncStatus("synced");
      return true;
    },
    [title]
  );

  useEffect(() => {
    if (!rewrittenScript.trim() || rewrittenScript.trim().length < 10) return;

    const timeout = window.setTimeout(() => {
      void syncVoiceOverDraft(rewrittenScript);
    }, 700);

    return () => window.clearTimeout(timeout);
  }, [rewrittenScript, syncVoiceOverDraft]);

  const hasAnyTagOption = includeEmotion || includePause || includeVocalization;
  const hasAnyAction = rewriteText || hasAnyTagOption;

  async function rewriteScript() {
    if (!hasAnyAction) {
      setStatus("failed");
      setError("Enable at least one option (Rewrite, Emotion, Pause, or Vocalization).");
      return;
    }
    if (scriptError) {
      setStatus("failed");
      setError(scriptError);
      return;
    }

    setStatus("rewriting");
    setError("");
    setRewrittenScript("");

    try {
      const response = await fetch("/api/rewrite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          script,
          model,
          keepBurmese,
          rewriteText,
          includeEmotion,
          includePause,
          includeVocalization
        })
      });
      const data = (await response.json()) as RewriteResponse;
      if (!response.ok || data.status === "failed" || !data.rewrittenScript) {
        throw new Error(data.message || data.error || "Script rewrite failed.");
      }

      setRewrittenScript(data.rewrittenScript);
      await syncVoiceOverDraft(data.rewrittenScript);
      setStatus("completed");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Script rewrite failed.");
      setStatus("failed");
    }
  }

  function stripTagsFromRewrite() {
    if (!rewrittenScript || rewriteTagCount === 0) return;
    setRewrittenScript((current) => stripInlineEmotionTags(current));
  }

  async function copyRewrite() {
    if (!rewrittenScript) return;
    await navigator.clipboard.writeText(rewrittenScript);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  async function useInVoiceOver() {
    if (!rewrittenScript) return;
    const synced = await syncVoiceOverDraft(rewrittenScript);

    if (!synced) {
      setStatus("failed");
      setError("Could not sync script to Voice Over.");
      return;
    }

    router.push("/");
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
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not save Gemini API key.");
      }

      setGeminiApiKey("");
      setGeminiConfigured(Boolean(data.configured));
      setMaskedGeminiKey(data.maskedKey || "");
      setKeySaveStatus("saved");
      void loadGeminiModels();
      window.setTimeout(() => {
        setSettingsOpen(false);
        setKeySaveStatus("idle");
      }, 600);
    } catch (caught) {
      setKeySaveStatus("failed");
      setKeyError(caught instanceof Error ? caught.message : "Could not save Gemini API key.");
    }
  }

  return (
    <StudioPageShell
      activeTab="script"
      badge="AI narration rewrite"
      title="Script"
      description="Polish the original script with natural pauses, emphasis, and optional emotion tags, then use the same script in Voice Over."
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
        <section className="studio-card-bg rounded-2xl border p-5">
          <div className="mb-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
                <FilePenLine size={19} />
              </div>
              <div>
                <h2 className="text-base font-semibold text-studio-text sm:text-lg">Original Script</h2>
                <p className="text-xs text-studio-muted sm:text-sm">Paste the source script before narration rewrite.</p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-studio-border bg-studio-panelSoft px-3 py-1 text-xs font-medium tabular-nums text-studio-muted">
              {script.length}/{MAX_SCRIPT_CHARACTERS.toLocaleString()}
            </span>
          </div>

          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-studio-muted" htmlFor="rewrite-title">
            Title
          </label>
          <input
            id="rewrite-title"
            maxLength={100}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Optional script title"
            className="studio-control-bg mb-4 w-full rounded-xl border px-3.5 py-2.5 text-sm text-studio-text outline-none transition placeholder:text-studio-muted/65 focus:border-studio-accent"
          />

          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-studio-muted" htmlFor="rewrite-script">
            Script
          </label>
          <textarea
            id="rewrite-script"
            value={script}
            onChange={(event) => setScript(event.target.value)}
            placeholder="Paste the original script here..."
            className="studio-control-bg min-h-[26rem] w-full resize-y rounded-2xl border px-4 py-3 text-sm leading-7 text-studio-text outline-none transition placeholder:text-studio-muted/60 focus:border-studio-accent sm:text-[15px]"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
            <span className={scriptError ? "font-medium text-red-600 dark:text-red-400" : "text-studio-muted"}>
              {scriptError || (rewriteText ? "Gemini will rewrite this into narration-ready spoken flow." : "Tag-only mode: Gemini will insert selected tags without changing a single word.")}
            </span>
            <span className="font-medium tabular-nums text-studio-muted">
              {script.trim().split(/\s+/).filter(Boolean).length} words
            </span>
          </div>
        </section>

        <aside className="grid content-start gap-5">
          <section className="studio-card-bg rounded-2xl border p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
                  <WandSparkles size={19} />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-studio-text sm:text-lg">Rewrite Settings</h2>
                  <p className="text-xs text-studio-muted sm:text-sm">Choose Gemini model for spoken pacing polish.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSettingsOpen(true);
                  setKeySaveStatus("idle");
                  setKeyError("");
                }}
                className="studio-soft-chip-bg grid h-9 w-9 shrink-0 place-items-center rounded-xl border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text"
                aria-label="Open Gemini API settings"
                title="Gemini API settings"
              >
                <Settings size={17} />
              </button>
            </div>

            <div className="mt-5 grid gap-3.5">
              <div className="studio-control-bg flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-xs sm:text-sm">
                <span className="inline-flex items-center gap-2 font-medium text-studio-muted">
                  <KeyRound size={15} />
                  Gemini API
                </span>
                <span
                  className={
                    geminiConfigured
                      ? "font-semibold text-studio-accent"
                      : "font-semibold text-amber-600 dark:text-amber-300"
                  }
                >
                  {geminiConfigured ? `Configured ${maskedGeminiKey}` : "Not configured"}
                </span>
              </div>

              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2 text-sm font-medium text-studio-muted">
                  <label htmlFor="rewrite-model">Gemini model</label>
                  <button
                    type="button"
                    disabled={modelsLoading}
                    onClick={() => void loadGeminiModels()}
                    title="Fetch latest available Gemini models from your API key"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-studio-accent transition hover:underline disabled:opacity-50"
                  >
                    <RefreshCw size={11} className={modelsLoading ? "animate-spin" : ""} />
                    {modelsLoading ? "Syncing..." : modelsSource === "live" ? "Live list" : "Refresh models"}
                  </button>
                </div>
                <select
                  id="rewrite-model"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  className="studio-control-bg rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
                >
                  {availableModels.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="studio-control-bg grid gap-2.5 rounded-xl border p-3.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-studio-muted">
                  Processing Options
                </span>

                <label className="flex cursor-pointer items-start justify-between gap-3 text-sm">
                  <span className="grid gap-0.5">
                    <span className="font-medium text-studio-text">Rewrite Narration</span>
                    <span className="text-xs text-studio-muted">
                      Polish wording for spoken flow. Turn off to keep original text untouched.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={rewriteText}
                    onChange={(event) => setRewriteText(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-studio-accent"
                  />
                </label>

                <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-studio-border/60 pt-2.5 text-sm">
                  <span className="grid gap-0.5">
                    <span className="font-medium text-studio-text">Emotion &amp; Delivery Tags</span>
                    <span className="text-xs text-studio-muted">
                      Tone &amp; delivery shifts like [calm], [serious], [storytelling].
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={includeEmotion}
                    onChange={(event) => setIncludeEmotion(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-studio-accent"
                  />
                </label>

                <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-studio-border/60 pt-2.5 text-sm">
                  <span className="grid gap-0.5">
                    <span className="font-medium text-studio-text">Pause Tags</span>
                    <span className="text-xs text-studio-muted">
                      Natural beats and dramatic breaks like [pause 0.6s], [pause 1.0s].
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={includePause}
                    onChange={(event) => setIncludePause(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-studio-accent"
                  />
                </label>

                <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-studio-border/60 pt-2.5 text-sm">
                  <span className="grid gap-0.5">
                    <span className="font-medium text-studio-text">Vocalization Cues</span>
                    <span className="text-xs text-studio-muted">
                      Native VoxCPM2 cues like [sigh], [laughing], [Uhm].
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={includeVocalization}
                    onChange={(event) => setIncludeVocalization(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-studio-accent"
                  />
                </label>
              </div>

              <label
                className={`studio-control-bg flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-sm font-medium text-studio-muted transition ${
                  rewriteText ? "" : "opacity-55"
                }`}
              >
                <span>Keep Burmese language</span>
                <input
                  type="checkbox"
                  disabled={!rewriteText}
                  checked={keepBurmese}
                  onChange={(event) => setKeepBurmese(event.target.checked)}
                  className="h-4 w-4 accent-studio-accent"
                />
              </label>

              {!hasAnyAction && (
                <p className="text-xs font-medium text-amber-600 dark:text-amber-300">
                  Enable at least one processing option above.
                </p>
              )}

              <button
                type="button"
                disabled={Boolean(scriptError) || !hasAnyAction || status === "rewriting"}
                onClick={rewriteScript}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-studio-accent hover:bg-studio-accentHover px-5 py-3.5 text-sm font-semibold text-studio-accentContrast shadow-md shadow-studio-accent/25 transition disabled:cursor-not-allowed disabled:bg-studio-border disabled:bg-none disabled:text-studio-muted disabled:shadow-none"
              >
                {status === "rewriting" ? <Loader2 size={17} className="animate-spin" /> : <Sparkles size={17} />}
                {status === "rewriting"
                  ? rewriteText
                    ? "Rewriting..."
                    : "Adding Tags..."
                  : rewriteText
                    ? hasAnyTagOption
                      ? "Rewrite & Add Tags"
                      : "Rewrite Narration"
                    : "Add Tags Only"}
              </button>
            </div>
          </section>

          <section className="studio-card-bg rounded-2xl border p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
                  {status === "rewriting" ? <Loader2 size={19} className="animate-spin" /> : <CheckCircle2 size={19} />}
                </div>
                <h2 className="text-base font-semibold text-studio-text sm:text-lg">Rewrite Status</h2>
              </div>
              <span
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                  status === "completed"
                    ? "border-studio-accent/35 bg-studio-accent/15 text-studio-accent"
                    : status === "failed"
                      ? "border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-300"
                      : "border-studio-border bg-studio-panelSoft text-studio-muted"
                }`}
              >
                {statusLabels[status]}
              </span>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-studio-muted sm:text-sm">
              {status === "idle" && "Waiting for a valid script."}
              {status === "rewriting" &&
                (rewriteText
                  ? hasAnyTagOption
                    ? "Sending the script to Gemini for narration rewrite with your selected tags."
                    : "Sending the script to Gemini for narration rewrite."
                  : "Adding your selected voice tags without changing a single word of the original script.")}
              {status === "completed" &&
                (syncStatus === "synced"
                  ? "Rewrite is synced. Open Voice Over to generate audio from the same script."
                  : syncStatus === "syncing"
                    ? "Rewrite is ready and syncing into Voice Over."
                    : "Rewrite is ready. Review it, then open Voice Over.")}
              {status === "failed" && (error || "Rewrite failed.")}
            </p>
          </section>
        </aside>

        <section className="studio-card-bg rounded-2xl border p-5 lg:col-span-2">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
                <Sparkles size={19} />
              </div>
              <div>
                <h2 className="text-base font-semibold text-studio-text sm:text-lg">Narration Rewrite</h2>
                <p className="text-xs text-studio-muted sm:text-sm">
                  Edit here; the same script auto-syncs into Voice Over.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {rewriteTagCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-studio-accent/35 bg-studio-accent/15 px-3 py-1.5 text-xs font-semibold text-studio-accent">
                  <Sparkles size={12} />
                  {rewriteTagCount} {rewriteTagCount === 1 ? "tag" : "tags"}
                </span>
              )}
              {rewriteTagCount > 0 && (
                <button
                  type="button"
                  onClick={stripTagsFromRewrite}
                  className="inline-flex items-center gap-1.5 rounded-full border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-500/20 dark:border-red-400/40 dark:text-red-300"
                  title="Remove all inline emotion, vocalization, and pause tags"
                >
                  <Eraser size={13} />
                  Strip Tags
                </button>
              )}
              {rewrittenScript && (
                <span
                  className={`studio-soft-chip-bg inline-flex items-center rounded-full border px-3 py-1.5 text-xs font-semibold ${
                    syncStatus === "failed" ? "text-red-600 dark:text-red-300" : "text-studio-muted"
                  }`}
                >
                  {syncStatus === "syncing"
                    ? "Syncing"
                    : syncStatus === "synced"
                      ? "Synced to Voice Over"
                      : syncStatus === "failed"
                        ? "Sync failed"
                        : "Ready"}
                </span>
              )}
              <button
                type="button"
                disabled={!rewrittenScript}
                onClick={copyRewrite}
                className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 disabled:cursor-not-allowed disabled:opacity-45 sm:text-sm"
              >
                {copied ? <Check size={14} className="text-studio-accent" /> : <Copy size={14} />}
                {copied ? "Copied" : "Copy"}
              </button>
              <button
                type="button"
                disabled={!rewrittenScript}
                onClick={useInVoiceOver}
                className="inline-flex items-center gap-1.5 rounded-xl bg-studio-accent px-4 py-2 text-xs font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:cursor-not-allowed disabled:bg-studio-border disabled:text-studio-muted sm:text-sm"
              >
                <Send size={14} />
                Open Voice Over
              </button>
            </div>
          </div>

          <textarea
            value={rewrittenScript}
            onChange={(event) => setRewrittenScript(event.target.value)}
            placeholder="The rewritten narration script will appear here..."
            className="studio-control-bg min-h-80 w-full resize-y rounded-2xl border px-4 py-3 text-sm leading-7 text-studio-text outline-none transition placeholder:text-studio-muted/60 focus:border-studio-accent sm:text-[15px]"
          />
        </section>
      </div>

      {settingsOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 px-4 backdrop-blur-sm">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="gemini-settings-title"
            className="studio-card-bg w-full max-w-md rounded-2xl border p-5 shadow-2xl"
          >
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
                  <KeyRound size={18} />
                </div>
                <div>
                  <h2 id="gemini-settings-title" className="text-base font-semibold text-studio-text">
                    Gemini API Key
                  </h2>
                  <p className="text-xs text-studio-muted">
                    Saved locally in <code>.env.local</code> as <code>GEMINI_API_KEY</code>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="studio-soft-chip-bg grid h-8 w-8 shrink-0 place-items-center rounded-xl border text-studio-muted transition hover:text-studio-text"
                aria-label="Close Gemini settings"
              >
                <X size={15} />
              </button>
            </div>

            <div className="grid gap-3.5">
              <div className="studio-control-bg flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs">
                <span className="text-studio-muted">Current status</span>
                <span
                  className={
                    geminiConfigured
                      ? "font-semibold text-studio-accent"
                      : "font-semibold text-amber-600 dark:text-amber-300"
                  }
                >
                  {geminiConfigured ? `Configured ${maskedGeminiKey}` : "Not configured"}
                </span>
              </div>

              <label className="grid gap-1.5 text-xs font-semibold uppercase tracking-wide text-studio-muted">
                API key
                <input
                  id="gemini-api-key"
                  type="password"
                  value={geminiApiKey}
                  onChange={(event) => setGeminiApiKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && geminiApiKey.trim() && keySaveStatus !== "saving") {
                      void saveGeminiApiKey();
                    }
                  }}
                  placeholder="Paste your Gemini API key"
                  className="studio-control-bg rounded-xl border px-3.5 py-2.5 text-sm font-normal normal-case tracking-normal text-studio-text outline-none transition focus:border-studio-accent"
                />
              </label>

              <p className="text-xs leading-5 text-studio-muted">
                The key is stored only on this machine and shared with Voice Over Auto Add. Do not commit{" "}
                <code>.env.local</code>.
              </p>

              {keyError && (
                <p className="rounded-xl border border-red-500/30 bg-red-500/12 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-300">
                  {keyError}
                </p>
              )}

              <button
                type="button"
                disabled={!geminiApiKey.trim() || keySaveStatus === "saving"}
                onClick={saveGeminiApiKey}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-studio-accent px-4 py-2.5 text-sm font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {keySaveStatus === "saving" ? <Loader2 size={16} className="animate-spin" /> : <KeyRound size={16} />}
                {keySaveStatus === "saved" ? "Saved" : keySaveStatus === "saving" ? "Saving..." : "Save API Key"}
              </button>
            </div>
          </section>
        </div>
      )}
    </StudioPageShell>
  );
}