"use client";

import {
  Cloud,
  Cpu,
  Gauge,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  Wand2,
  X
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusDot, type StatusTone } from "@/components/StatusDot";
import { EMOTION_PRESETS } from "@/lib/emotion-tags";
import { assessReferenceAudio } from "@/lib/reference-audio-quality";
import type {
  BurmeseLexiconEntry,
  CloneMode,
  ReferenceAudioPayload,
  ReferenceQualityReport,
  StyleIntensity,
  VoiceEmotion,
  VoiceProfileSummary,
  VoiceProvider
} from "@/lib/types";

export type ProviderHealthStatus = "connected" | "timeout" | "rate_limited" | "unavailable" | "invalid_response";

export interface ProviderHealth {
  ok: boolean;
  status: ProviderHealthStatus;
  backend?: "local" | "huggingface-space";
  message: string;
  baseUrl?: string;
  latencyMs?: number;
  checkedAt?: string;
}

interface EndpointSettingsResponse {
  baseUrl?: string;
  mode?: "local" | "online";
  localUrl?: string;
  onlineUrl?: string;
  hfTokenConfigured?: boolean;
  maskedHfToken?: string;
  error?: string;
}

function isLocalUrl(url?: string) {
  return Boolean(url && /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/.test(url));
}

const DEFAULT_LOCAL_URL = "http://localhost:7860";
const DEFAULT_HF_SPACE_URL = "https://openbmb-voxcpm-demo.hf.space";

interface VoiceSettingsProps {
  provider: VoiceProvider;
  voiceMode: "clone" | "design";
  onVoiceModeChange: (value: "clone" | "design") => void;
  voiceDescription: string;
  onVoiceDescriptionChange: (value: string) => void;
  speed: number;
  emotion: VoiceEmotion;
  styleIntensity: StyleIntensity;
  cloneMode: CloneMode;
  cloneStrength: number;
  inferenceTimesteps: number;
  denoiseReference: boolean;
  normalizeText: boolean;
  referenceAudio?: ReferenceAudioPayload;
  referenceText: string;
  referenceQualityReport?: ReferenceQualityReport;
  profiles: VoiceProfileSummary[];
  selectedProfileId?: string;
  referenceAudioError?: string;
  providerHealth?: ProviderHealth;
  providerHealthLoading?: boolean;
  onSpeedChange: (value: number) => void;
  onEmotionChange: (value: VoiceEmotion) => void;
  onStyleIntensityChange: (value: StyleIntensity) => void;
  onCloneModeChange: (value: CloneMode) => void;
  onCloneStrengthChange: (value: number) => void;
  onInferenceTimestepsChange: (value: number) => void;
  onDenoiseReferenceChange: (value: boolean) => void;
  onNormalizeTextChange: (value: boolean) => void;
  onReferenceAudioChange: (file: File | null) => void;
  onReferenceTextChange: (value: string) => void;
  onProfileSelect: (id: string) => void;
  onProfileSave: (name: string, consent: boolean) => void;
  onProfileDelete: () => void;
  onLexiconSaved: () => void;
  onRefreshProviderHealth?: () => void;
}

const healthLabel: Record<ProviderHealthStatus, string> = {
  connected: "connected",
  timeout: "timeout",
  rate_limited: "rate limited",
  unavailable: "stopped",
  invalid_response: "invalid response"
};

const healthClassName: Record<ProviderHealthStatus, string> = {
  connected: "border-studio-accent/35 bg-studio-accent/15 text-studio-accent",
  timeout: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  rate_limited: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  unavailable: "border-studio-border bg-studio-panelSoft text-studio-muted",
  invalid_response: "border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-300"
};

const healthTone: Record<ProviderHealthStatus, { tone: StatusTone; pulse: boolean }> = {
  connected: { tone: "success", pulse: false },
  timeout: { tone: "warning", pulse: true },
  rate_limited: { tone: "warning", pulse: true },
  unavailable: { tone: "idle", pulse: false },
  invalid_response: { tone: "danger", pulse: false }
};

const emotionOptions = EMOTION_PRESETS.filter((item) => item.category === "emotion");
const deliveryOptions = EMOTION_PRESETS.filter((item) => item.category === "delivery");

const intensityOptions: Array<{ id: StyleIntensity; label: string; hint: string }> = [
  { id: "subtle", label: "Subtle", hint: "Gentle emotional tint; highest speaker stability" },
  { id: "balanced", label: "Balanced", hint: "Natural emotional expression with steady timbre" },
  { id: "expressive", label: "Expressive", hint: "Stronger emotional shifts for storytelling" }
];

export function VoiceSettings({
  provider,
  voiceMode,
  onVoiceModeChange,
  voiceDescription,
  onVoiceDescriptionChange,
  speed,
  emotion,
  styleIntensity,
  cloneMode,
  cloneStrength,
  denoiseReference,
  normalizeText,
  referenceAudio,
  referenceText,
  referenceQualityReport,
  profiles,
  selectedProfileId,
  referenceAudioError,
  providerHealth,
  providerHealthLoading = false,
  onSpeedChange,
  onEmotionChange,
  onStyleIntensityChange,
  onCloneModeChange,
  onCloneStrengthChange,
  inferenceTimesteps,
  onInferenceTimestepsChange,
  onDenoiseReferenceChange,
  onNormalizeTextChange,
  onReferenceAudioChange,
  onReferenceTextChange,
  onProfileSelect,
  onProfileSave,
  onProfileDelete,
  onLexiconSaved,
  onRefreshProviderHealth
}: VoiceSettingsProps) {
  const referenceAssessment = assessReferenceAudio(referenceAudio);
  const isCloneProvider = provider === "voxcpm2";
  const canDesign = isCloneProvider && isLocalUrl(providerHealth?.baseUrl);

  useEffect(() => {
    if (!canDesign && voiceMode === "design") onVoiceModeChange("clone");
  }, [canDesign, voiceMode, onVoiceModeChange]);

  const [profileName, setProfileName] = useState("");
  const [profileConsent, setProfileConsent] = useState(false);
  const [lexiconOpen, setLexiconOpen] = useState(false);
  const [lexiconEntries, setLexiconEntries] = useState<BurmeseLexiconEntry[]>([]);
  const [starterPresetCount, setStarterPresetCount] = useState(24);
  const [lexiconImporting, setLexiconImporting] = useState(false);
  const [lexiconStatus, setLexiconStatus] = useState("");
  const [lexiconError, setLexiconError] = useState("");

  // Local vs Online (Hugging Face Space) engine settings
  const [engineMode, setEngineMode] = useState<"local" | "online">("local");
  const [endpoint, setEndpoint] = useState(DEFAULT_LOCAL_URL);
  const [onlineUrlInput, setOnlineUrlInput] = useState(DEFAULT_HF_SPACE_URL);
  const [hfTokenInput, setHfTokenInput] = useState("");
  const [hfTokenConfigured, setHfTokenConfigured] = useState(false);
  const [maskedHfToken, setMaskedHfToken] = useState("");
  const [endpointSaving, setEndpointSaving] = useState(false);
  const [stoppingLocal, setStoppingLocal] = useState(false);
  const [endpointNote, setEndpointNote] = useState("");
  const [localStatus, setLocalStatus] = useState({ configured: false, running: false, reachable: false });

  // Reference Audio Quick-Play
  const refAudioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const refBlobUrlRef = useRef<string | null>(null);
  const [refPlaying, setRefPlaying] = useState(false);
  const [refPlayError, setRefPlayError] = useState("");

  const stopReferencePreview = () => {
    if (refAudioPlayerRef.current) {
      refAudioPlayerRef.current.pause();
      refAudioPlayerRef.current = null;
    }
    if (refBlobUrlRef.current) {
      URL.revokeObjectURL(refBlobUrlRef.current);
      refBlobUrlRef.current = null;
    }
    setRefPlaying(false);
  };

  useEffect(() => {
    stopReferencePreview();
    setRefPlayError("");
  }, [referenceAudio?.dataUrl, selectedProfileId]);

  useEffect(() => {
    return () => stopReferencePreview();
  }, []);

  async function toggleReferencePreview() {
    if (refPlaying) {
      stopReferencePreview();
      return;
    }
    setRefPlayError("");

    let audioSrc = referenceAudio?.dataUrl || "";

    if (!audioSrc && selectedProfileId) {
      try {
        const res = await fetch(`/api/voice-profiles/${encodeURIComponent(selectedProfileId)}`, {
          cache: "no-store"
        });
        if (res.ok) {
          const contentType = res.headers.get("content-type") || "";
          if (contentType.startsWith("audio/")) {
            const blob = await res.blob();
            const blobUrl = URL.createObjectURL(blob);
            refBlobUrlRef.current = blobUrl;
            audioSrc = blobUrl;
          } else {
            const data = (await res.json()) as {
              referenceAudio?: { dataUrl?: string };
              profile?: { referenceAudio?: { dataUrl?: string }; audioUrl?: string };
              audioUrl?: string;
            };
            audioSrc =
              data.referenceAudio?.dataUrl ||
              data.profile?.referenceAudio?.dataUrl ||
              data.audioUrl ||
              data.profile?.audioUrl ||
              "";
          }
        }
      } catch {
        // Handled below
      }
    }

    if (!audioSrc) {
      setRefPlayError("Preview is available for newly uploaded reference audio.");
      return;
    }

    const audio = new Audio(audioSrc);
    refAudioPlayerRef.current = audio;
    audio.onended = () => stopReferencePreview();
    audio.onerror = () => {
      stopReferencePreview();
      setRefPlayError("Could not play this reference audio file.");
    };
    try {
      await audio.play();
      setRefPlaying(true);
    } catch {
      stopReferencePreview();
      setRefPlayError("Could not start playback.");
    }
  }

  const refreshLocalStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/voxcpm-local", { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      setLocalStatus(data);
    } catch {
      // Ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    void fetch("/api/settings/voxcpm2-endpoint", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: EndpointSettingsResponse) => {
        const currentUrl = data.baseUrl || DEFAULT_LOCAL_URL;
        setEndpoint(currentUrl);
        setEngineMode(data.mode || (isLocalUrl(currentUrl) ? "local" : "online"));
        if (data.onlineUrl) {
          setOnlineUrlInput(data.onlineUrl);
        } else if (!isLocalUrl(currentUrl)) {
          setOnlineUrlInput(currentUrl);
        }
        setHfTokenConfigured(Boolean(data.hfTokenConfigured));
        setMaskedHfToken(data.maskedHfToken || "");
      })
      .catch(() => undefined);
    void refreshLocalStatus();
  }, [refreshLocalStatus]);

  // Keep localStatus synchronized with top banner Start/Retry actions and health changes
  useEffect(() => {
    const onEngineChanged = () => void refreshLocalStatus();
    window.addEventListener("delights-engine-changed", onEngineChanged);
    return () => window.removeEventListener("delights-engine-changed", onEngineChanged);
  }, [refreshLocalStatus]);

  useEffect(() => {
    if (providerHealth?.backend === "local" && providerHealth.ok) {
      setLocalStatus((prev) => ({ ...prev, running: true, reachable: true }));
    }
  }, [providerHealth?.backend, providerHealth?.ok]);

  // Gently poll local status while warming up so Start -> running flips smoothly
  useEffect(() => {
    if (!localStatus.running || localStatus.reachable) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshLocalStatus();
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [localStatus.running, localStatus.reachable, refreshLocalStatus]);

  async function saveEndpointConfig(payload: {
    baseUrl: string;
    mode: "local" | "online";
    onlineUrl?: string;
    hfToken?: string;
    clearHfToken?: boolean;
  }) {
    setEndpointSaving(true);
    setEndpointNote("");
    try {
      const response = await fetch("/api/settings/voxcpm2-endpoint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = (await response.json()) as EndpointSettingsResponse;
      if (!response.ok) {
        setEndpointNote(data.error || "Could not save the endpoint.");
        return false;
      }
      if (data.baseUrl) setEndpoint(data.baseUrl);
      if (data.mode) setEngineMode(data.mode);
      if (data.onlineUrl) setOnlineUrlInput(data.onlineUrl);
      setHfTokenConfigured(Boolean(data.hfTokenConfigured));
      setMaskedHfToken(data.maskedHfToken || "");
      setHfTokenInput("");
      setEndpointNote(
        payload.mode === "online"
          ? `Switched to Online Hugging Face Space. Checking ${data.baseUrl}...`
          : `Switched to Local GPU engine (${data.baseUrl}).`
      );
      window.dispatchEvent(new CustomEvent("delights-engine-changed", { detail: { mode: payload.mode } }));
      onRefreshProviderHealth?.();
      void refreshLocalStatus();
      return true;
    } finally {
      setEndpointSaving(false);
    }
  }

  async function switchToLocalMode() {
    setEngineMode("local");
    if (!isLocalUrl(endpoint)) {
      await saveEndpointConfig({ baseUrl: DEFAULT_LOCAL_URL, mode: "local" });
    }
  }

  async function connectOnlineSpace() {
    const trimmedUrl = onlineUrlInput.trim();
    if (!trimmedUrl) {
      setEndpointNote(`Enter your Hugging Face Space URL (e.g. ${DEFAULT_HF_SPACE_URL}).`);
      return;
    }
    await saveEndpointConfig({
      baseUrl: trimmedUrl,
      mode: "online",
      onlineUrl: trimmedUrl,
      hfToken: hfTokenInput.trim() || undefined
    });
  }

  async function clearSavedHfToken() {
    await saveEndpointConfig({
      baseUrl: isLocalUrl(endpoint) ? DEFAULT_LOCAL_URL : endpoint,
      mode: engineMode,
      onlineUrl: onlineUrlInput.trim() || undefined,
      clearHfToken: true
    });
  }

  async function startLocal() {
    if (endpointSaving || stoppingLocal) return;
    setEndpointSaving(true);
    setEndpointNote("Starting local Delights Voice engine silently in background...");
    setLocalStatus((prev) => ({ ...prev, running: true }));
    try {
      const response = await fetch("/api/voxcpm-local", { method: "POST" });
      const data = await response.json();
      if (!response.ok) {
        setLocalStatus((prev) => ({ ...prev, running: false, reachable: false }));
        setEndpointNote(data.error || "Could not start the local Delights Voice server.");
        return;
      }
      if (!isLocalUrl(endpoint)) {
        await saveEndpointConfig({ baseUrl: DEFAULT_LOCAL_URL, mode: "local" });
      }
      setEndpointNote(
        data.alreadyRunning && !data.loading
          ? "Local Delights Voice engine is connected."
          : "Loading local VoxCPM2 model into GPU. First load can take a moment."
      );
      window.dispatchEvent(new CustomEvent("delights-engine-changed", { detail: { starting: true } }));
      onRefreshProviderHealth?.();
      void refreshLocalStatus();
    } finally {
      setEndpointSaving(false);
    }
  }

  async function stopLocal() {
    if (stoppingLocal) return;
    setStoppingLocal(true);
    // Instant optimistic UI update so Stop never feels laggy
    setLocalStatus((prev) => ({ ...prev, running: false, reachable: false }));
    setEndpointNote("Stopping local engine and freeing GPU VRAM...");
    window.dispatchEvent(new CustomEvent("delights-engine-changed", { detail: { stopped: true } }));

    try {
      await fetch("/api/voxcpm-local", { method: "DELETE" });
      setEndpointNote("Local Delights Voice server stopped and GPU VRAM released.");
    } catch {
      setEndpointNote("Could not confirm local server stop. Click Refresh to verify.");
    } finally {
      setStoppingLocal(false);
      window.dispatchEvent(new CustomEvent("delights-engine-changed", { detail: { stopped: true } }));
      onRefreshProviderHealth?.();
      void refreshLocalStatus();
    }
  }

  useEffect(() => {
    if (!lexiconOpen) return;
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
  }, [lexiconOpen]);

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
    setLexiconOpen(false);
    onLexiconSaved();
  }

  const activeIntensityHint =
    intensityOptions.find((item) => item.id === styleIntensity)?.hint ?? "";

  const isLocalHealth = isLocalUrl(providerHealth?.baseUrl);
  const badgeText = providerHealthLoading
    ? "Checking..."
    : providerHealth
      ? isLocalHealth
        ? providerHealth.ok
          ? "Local connected"
          : localStatus.running
            ? "Local loading..."
            : "Local stopped"
        : `Online ${providerHealth.status === "unavailable" ? "unavailable" : healthLabel[providerHealth.status]}`
      : "Not checked";

  const badgeTone: { tone: StatusTone; pulse: boolean } = providerHealthLoading
    ? { tone: "warning", pulse: true }
    : isLocalHealth && !providerHealth?.ok && localStatus.running
      ? { tone: "warning", pulse: true }
      : providerHealth
        ? isLocalHealth
          ? healthTone[providerHealth.status]
          : providerHealth.status === "unavailable"
            ? { tone: "danger", pulse: false }
            : healthTone[providerHealth.status]
        : { tone: "idle", pulse: false };

  const badgeClass =
    isLocalHealth && !providerHealth?.ok && localStatus.running
      ? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
      : providerHealth
        ? !isLocalHealth && providerHealth.status === "unavailable"
          ? "border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-300"
          : healthClassName[providerHealth.status]
        : "border-studio-border bg-studio-panelSoft text-studio-muted";

  return (
    <section className="studio-card-bg rounded-2xl border p-5">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
          <SlidersHorizontal size={19} />
        </div>
        <div>
          <h2 className="text-base font-semibold text-studio-text sm:text-lg">Voice Settings</h2>
        </div>
      </div>

      <div className="mt-5 grid gap-4">
        {isCloneProvider && (
          <div className="grid gap-4">
            {/* Engine Mode Section: Local GPU vs Online Hugging Face Space */}
            <section className="grid gap-3 border-t border-studio-border/60 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-studio-text">
                  <Server size={15} className="text-studio-accent" /> Delights Voice Engine
                </span>
                <div className="flex items-center gap-2">
                  <span className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-semibold ${badgeClass}`}>
                    <StatusDot tone={badgeTone.tone} pulse={badgeTone.pulse} />
                    {badgeText}
                  </span>
                  {onRefreshProviderHealth && (
                    <button
                      type="button"
                      onClick={() => {
                        onRefreshProviderHealth();
                        void refreshLocalStatus();
                      }}
                      disabled={providerHealthLoading}
                      className="studio-soft-chip-bg grid h-8 w-8 place-items-center rounded-lg border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text disabled:opacity-50"
                      aria-label="Refresh Delights Voice backend health"
                    >
                      <RefreshCw size={14} className={providerHealthLoading ? "animate-spin" : ""} />
                    </button>
                  )}
                </div>
              </div>

              {/* Local GPU / Online Hugging Face Mode Switcher */}
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-studio-border bg-studio-panelSoft/80 p-1">
                <button
                  type="button"
                  disabled={endpointSaving}
                  onClick={() => void switchToLocalMode()}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                    engineMode === "local"
                      ? "bg-studio-accent text-white shadow-sm"
                      : "text-studio-muted hover:text-studio-text"
                  }`}
                >
                  <Cpu size={13} />
                  Local GPU
                </button>
                <button
                  type="button"
                  disabled={endpointSaving}
                  onClick={() => setEngineMode("online")}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                    engineMode === "online"
                      ? "bg-studio-accent text-white shadow-sm"
                      : "text-studio-muted hover:text-studio-text"
                  }`}
                >
                  <Cloud size={13} />
                  Online (HF)
                </button>
              </div>

              <p className="text-xs leading-relaxed text-studio-muted">
                {providerHealth?.message || "Click Start to launch the local engine or connect an Online Hugging Face Space."}
                {providerHealth?.latencyMs !== undefined && providerHealth.latencyMs > 0
                  ? ` ${providerHealth.latencyMs}ms.`
                  : ""}
              </p>

              {engineMode === "local" ? (
                <>
                  <div className="studio-control-bg flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs">
                    <span className="font-medium text-studio-text">Local GPU Server</span>
                    <code className="selectable font-mono text-studio-muted">
                      {isLocalUrl(endpoint) ? endpoint : DEFAULT_LOCAL_URL}
                    </code>
                  </div>
                  {localStatus.configured && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-2 text-xs font-medium text-studio-muted">
                        <StatusDot
                          tone={
                            localStatus.reachable
                              ? "success"
                              : localStatus.running
                                ? "warning"
                                : "idle"
                          }
                          pulse={!localStatus.reachable && localStatus.running}
                        />
                        Local server:{" "}
                        {stoppingLocal
                          ? "stopping…"
                          : localStatus.reachable
                            ? "running"
                            : localStatus.running
                              ? "loading…"
                              : "stopped"}
                      </span>
                      <button
                        type="button"
                        disabled={endpointSaving || stoppingLocal || localStatus.reachable || localStatus.running}
                        onClick={() => void startLocal()}
                        className="inline-flex items-center gap-1 rounded-lg bg-studio-accent px-3 py-1 text-xs font-semibold text-white transition hover:bg-studio-accentHover disabled:cursor-not-allowed disabled:bg-studio-border disabled:text-studio-muted"
                      >
                        Start
                      </button>
                      <button
                        type="button"
                        disabled={stoppingLocal || (!localStatus.running && !localStatus.reachable)}
                        onClick={() => void stopLocal()}
                        className="studio-soft-chip-bg rounded-lg border px-3 py-1 text-xs font-semibold text-studio-text transition hover:border-red-500/50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:text-red-300"
                      >
                        {stoppingLocal ? "Stopping..." : "Stop"}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="studio-nested-card-bg grid gap-2.5 rounded-xl border p-3">
                  <label className="grid gap-1 text-xs font-medium text-studio-muted">
                    Hugging Face VoxCPM2 Space URL
                    <input
                      type="url"
                      value={onlineUrlInput}
                      onChange={(event) => setOnlineUrlInput(event.target.value)}
                      placeholder={DEFAULT_HF_SPACE_URL}
                      className="studio-control-bg rounded-lg border px-2.5 py-2 font-mono text-xs text-studio-text outline-none focus:border-studio-accent"
                    />
                  </label>

                  <label className="grid gap-1 text-xs font-medium text-studio-muted">
                    <span className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1">
                        <KeyRound size={12} /> HF Token (optional)
                      </span>
                      {hfTokenConfigured && (
                        <button
                          type="button"
                          onClick={() => void clearSavedHfToken()}
                          className="text-[11px] font-semibold text-red-600 hover:underline dark:text-red-300"
                        >
                          Remove ({maskedHfToken})
                        </button>
                      )}
                    </span>
                    <input
                      type="password"
                      value={hfTokenInput}
                      onChange={(event) => setHfTokenInput(event.target.value)}
                      placeholder={hfTokenConfigured ? "Saved locally (paste to replace)" : "hf_... (for private Spaces or higher quota)"}
                      className="studio-control-bg rounded-lg border px-2.5 py-2 text-xs text-studio-text outline-none focus:border-studio-accent"
                    />
                  </label>

                  <button
                    type="button"
                    disabled={endpointSaving || !onlineUrlInput.trim()}
                    onClick={() => void connectOnlineSpace()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-studio-accent px-3 py-2 text-xs font-semibold text-white transition hover:bg-studio-accentHover disabled:opacity-45"
                  >
                    <Cloud size={13} />
                    {endpointSaving ? "Connecting..." : "Connect Online Engine"}
                  </button>
                </div>
              )}

              {endpointNote && <p className="text-xs leading-5 text-studio-muted">{endpointNote}</p>}
            </section>

            <div className="grid grid-cols-2 gap-1 rounded-xl border border-studio-border bg-studio-panelSoft/80 p-1">
              <button
                type="button"
                onClick={() => onVoiceModeChange("clone")}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  voiceMode === "clone"
                    ? "bg-studio-accent text-white shadow-sm"
                    : "text-studio-muted hover:text-studio-text"
                }`}
              >
                Clone a voice
              </button>
              <button
                type="button"
                disabled={!canDesign}
                onClick={() => canDesign && onVoiceModeChange("design")}
                title={
                  canDesign
                    ? ""
                    : "Voice Design needs the local Delights Voice server (no reference audio required)."
                }
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  voiceMode === "design"
                    ? "bg-studio-accent text-white shadow-sm"
                    : "text-studio-muted hover:text-studio-text"
                } disabled:cursor-not-allowed disabled:opacity-40`}
              >
                Design a voice
              </button>
            </div>
            {!canDesign && voiceMode === "design" && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Voice Design needs the local Delights Voice server. Switch to Clone, or start the local server.
              </p>
            )}
            {!canDesign && voiceMode !== "design" && (
              <p className="text-xs text-studio-muted">Voice Design is available on the local server only.</p>
            )}

            {voiceMode === "design" && (
              <label className="grid gap-2 text-sm font-medium text-studio-muted">
                Voice description
                <textarea
                  value={voiceDescription}
                  onChange={(event) => onVoiceDescriptionChange(event.target.value)}
                  maxLength={500}
                  placeholder="A calm young man, warm tone, slightly slow…"
                  className="studio-control-bg min-h-24 rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
                />
                <span className="text-xs font-normal text-studio-muted">
                  No reference needed — creates a new voice from this description.
                </span>
              </label>
            )}

            {voiceMode === "clone" && (
              <>
                <label className="grid gap-2 text-sm font-medium text-studio-muted">
                  Saved voice profile
                  <select
                    value={selectedProfileId || ""}
                    onChange={(event) => onProfileSelect(event.target.value)}
                    className="studio-control-bg rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
                  >
                    <option value="">Use a new upload</option>
                    {profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="grid gap-2 text-sm font-medium text-studio-muted">
                  <span className="inline-flex items-center gap-2">
                    <UploadCloud size={15} /> Reference audio
                  </span>
                  <input
                    type="file"
                    accept="audio/*"
                    onChange={(event) => onReferenceAudioChange(event.target.files?.[0] || null)}
                    className="studio-control-bg block w-full rounded-xl border px-3 py-2.5 text-xs text-studio-text file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-studio-accent file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-studio-accentHover"
                  />
                </label>

                <div className="flex items-start justify-between gap-2">
                  <p
                    className={
                      referenceAudioError
                        ? "text-xs font-medium text-red-600 dark:text-red-400"
                        : "text-xs text-studio-muted"
                    }
                  >
                    {referenceAudioError ||
                      (referenceAudio
                        ? `${referenceAudio.filename} (${Math.ceil(referenceAudio.size / 1024)} KB${
                            referenceAudio.durationSeconds ? `, ${referenceAudio.durationSeconds.toFixed(1)}s` : ""
                          })`
                        : selectedProfileId
                          ? "Saved local voice profile selected."
                          : "Upload a clean voice reference for Delights Voice Clone.")}
                  </p>

                  {(referenceAudio || selectedProfileId) && (
                    <button
                      type="button"
                      onClick={() => void toggleReferencePreview()}
                      title={refPlaying ? "Stop reference preview" : "Quick-play reference voice"}
                      className="studio-soft-chip-bg inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 hover:text-studio-accent"
                    >
                      {refPlaying ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
                      {refPlaying ? "Stop" : "Test"}
                    </button>
                  )}
                </div>

                {refPlayError && <p className="text-xs text-amber-600 dark:text-amber-300">{refPlayError}</p>}

                {(referenceAudio || selectedProfileId) && (
                  <div className="grid gap-2">
                    <div className="flex items-center justify-between gap-3 text-xs sm:text-sm">
                      <span className="inline-flex items-center gap-2 font-medium text-studio-muted">
                        <Gauge size={15} /> Reference quality
                      </span>
                      <span className="font-semibold tabular-nums text-studio-text">
                        {referenceQualityReport?.score ?? referenceAssessment.score}/100
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-studio-border">
                      <div
                        className="h-full rounded-full bg-studio-accent"
                        style={{ width: `${referenceQualityReport?.score ?? referenceAssessment.score}%` }}
                      />
                    </div>
                    <p className="text-xs text-studio-muted">
                      {referenceQualityReport
                        ? `${referenceQualityReport.status.toUpperCase()} · ${referenceQualityReport.issues.join(" ") || "Clean reference audio."}`
                        : referenceAssessment.message}
                    </p>
                  </div>
                )}

                <label className="grid gap-2 text-sm font-medium text-studio-muted">
                  Reference transcript <span className="font-normal text-studio-muted">(optional)</span>
                  <textarea
                    value={referenceText}
                    onChange={(event) => onReferenceTextChange(event.target.value)}
                    maxLength={2000}
                    placeholder="Optional notes — not required to generate..."
                    className="studio-control-bg min-h-24 rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
                  />
                  <span className="text-xs font-normal leading-5 text-studio-muted">
                    Optional. Cloning uses the reference audio only — you don&apos;t need to type the transcript, and it is not sent to the model.
                  </span>
                </label>

                {referenceAudio && !selectedProfileId && (
                  <div className="grid gap-2">
                    <input
                      value={profileName}
                      onChange={(event) => setProfileName(event.target.value)}
                      placeholder="Optional local profile name"
                      className="studio-control-bg rounded-xl border px-3 py-2 text-sm text-studio-text outline-none focus:border-studio-accent"
                    />
                    <label className="flex items-start gap-2 text-xs leading-5 text-studio-muted">
                      <input
                        type="checkbox"
                        checked={profileConsent}
                        onChange={(event) => setProfileConsent(event.target.checked)}
                        className="mt-1 h-4 w-4 accent-studio-accent"
                      />
                      Save this consented voice sample and notes on this device for repeated use.
                    </label>
                    <button
                      type="button"
                      disabled={!profileName.trim() || !profileConsent || referenceQualityReport?.status === "block"}
                      onClick={() => onProfileSave(profileName, profileConsent)}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-studio-accent px-3 py-2 text-sm font-semibold text-white transition hover:bg-studio-accentHover disabled:opacity-45"
                    >
                      <Save size={15} /> Save Local Profile
                    </button>
                  </div>
                )}
                {selectedProfileId && (
                  <button
                    type="button"
                    onClick={onProfileDelete}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-600 transition hover:bg-red-500/20 dark:border-red-400/35 dark:text-red-300"
                  >
                    <Trash2 size={15} /> Delete Selected Profile
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {isCloneProvider && (
          <details className="border-t border-studio-border/60 pt-4">
            <summary className="cursor-pointer text-sm font-semibold text-studio-text">Advanced tuning</summary>
            <div className="mt-4 grid gap-4">
              <label className="grid gap-2 text-sm font-medium text-studio-muted">
                <span className="inline-flex items-center gap-2">
                  <Wand2 size={15} /> Clone mode
                </span>
                <select
                  value={cloneMode}
                  onChange={(event) => onCloneModeChange(event.target.value as CloneMode)}
                  className="studio-control-bg rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
                >
                  <option value="high_fidelity">high fidelity</option>
                  <option value="balanced">balanced</option>
                </select>
              </label>

              <label className="grid gap-2.5 text-sm font-medium text-studio-muted">
                <span className="flex justify-between">
                  Clone strength <span className="tabular-nums text-studio-text">{cloneStrength.toFixed(1)}</span>
                </span>
                <input
                  type="range"
                  min="1"
                  max="3"
                  step="0.1"
                  value={cloneStrength}
                  onChange={(event) => onCloneStrengthChange(Number(event.target.value))}
                  className="w-full"
                />
              </label>

              <label className="grid gap-2.5 text-sm font-medium text-studio-muted">
                <span className="flex justify-between">
                  Quality steps <span className="tabular-nums text-studio-text">{inferenceTimesteps}</span>
                </span>
                <input
                  type="range"
                  min="4"
                  max="50"
                  step="1"
                  value={inferenceTimesteps}
                  onChange={(event) => onInferenceTimestepsChange(Number(event.target.value))}
                  className="w-full"
                />
                <span className="text-xs font-normal text-studio-muted">
                  Higher = better quality, slower. Delights Voice Clone locks one voice seed across every chunk automatically.
                </span>
              </label>

              <div className="grid gap-3 text-sm text-studio-muted">
                <label className="flex items-center justify-between gap-3 px-1 py-1">
                  <span>Reference denoise</span>
                  <input
                    type="checkbox"
                    checked={denoiseReference}
                    onChange={(event) => onDenoiseReferenceChange(event.target.checked)}
                    className="h-4 w-4 accent-studio-accent"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 px-1 py-1">
                  <span>Text normalization</span>
                  <input
                    type="checkbox"
                    checked={normalizeText}
                    onChange={(event) => onNormalizeTextChange(event.target.checked)}
                    className="h-4 w-4 accent-studio-accent"
                  />
                </label>
                <label className="grid gap-2.5 px-1 py-1 text-sm font-medium text-studio-muted">
                  <span className="flex justify-between">
                    Speed <span className="tabular-nums text-studio-text">{speed.toFixed(1)}x</span>
                  </span>
                  <input
                    type="range"
                    min="0.8"
                    max="1.2"
                    step="0.1"
                    value={speed}
                    onChange={(event) => onSpeedChange(Number(event.target.value))}
                    className="w-full"
                  />
                  <span className="text-xs font-normal leading-5 text-studio-muted">
                    Used as pace guidance. Keep at 1.0x with Neutral for the steadiest Burmese narration.
                  </span>
                </label>
              </div>
            </div>
          </details>
        )}

        <div className="grid gap-3 border-t border-studio-border/60 pt-4">
          <label className="grid gap-2 text-sm font-medium text-studio-muted">
            Base Emotion
            <select
              value={emotion}
              onChange={(event) => onEmotionChange(event.target.value as VoiceEmotion)}
              className="studio-control-bg rounded-xl border px-3 py-2.5 text-sm text-studio-text outline-none focus:border-studio-accent"
            >
              <optgroup label="Emotions">
                {emotionOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Delivery Styles">
                {deliveryOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </optgroup>
            </select>
            <span className="text-xs font-normal text-studio-muted">
              Applied to untagged lines. Inline script tags like [excited] or [whisper] override per segment.
            </span>
          </label>

          <div className="grid gap-2">
            <span className="text-sm font-medium text-studio-muted">Style Intensity</span>
            <div className="grid grid-cols-3 gap-1 rounded-xl border border-studio-border bg-studio-panelSoft/80 p-1">
              {intensityOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => onStyleIntensityChange(option.id)}
                  title={option.hint}
                  className={`rounded-lg px-2 py-2 text-xs font-semibold transition ${
                    styleIntensity === option.id
                      ? "bg-studio-accent text-white shadow-sm"
                      : "text-studio-muted hover:text-studio-text"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <span className="text-xs text-studio-muted">{activeIntensityHint}</span>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setLexiconOpen(true)}
        className="studio-soft-chip-bg mt-4 inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60"
      >
        <Settings size={14} className="text-studio-accent" /> Burmese Pronunciation Lexicon
      </button>

      {lexiconOpen && (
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
                onClick={() => setLexiconOpen(false)}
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
      )}
    </section>
  );
}