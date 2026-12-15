"use client";

import { CheckCircle2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioPreview } from "@/components/AudioPreview";
import { GenerateButton } from "@/components/GenerateButton";
import { NormalizationApprovalPanel } from "@/components/NormalizationApprovalPanel";
import { ScriptInput } from "@/components/ScriptInput";
import { StatusPanel, type StudioStatus } from "@/components/StatusPanel";
import { StudioPageShell } from "@/components/StudioPageShell";
import { VoiceSettings, type ProviderHealth } from "@/components/VoiceSettings";
import { analyzeReferenceAudio } from "@/lib/browser-reference-audio";
import { stripInlineEmotionTags } from "@/lib/emotion-tags";
import { detectScriptLanguage } from "@/lib/language-utils";
import { preflightProvider } from "@/lib/provider-capabilities";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script-limits";
import type {
  BurmeseNormalizationResult,
  CloneMode,
  ProviderPreflightResult,
  ReferenceAudioPayload,
  ReferenceQualityReport,
  StyleIntensity,
  VoiceEmotion,
  VoiceProfileSummary,
  VoiceProvider
} from "@/lib/types";

interface AudioResult {
  audioUrl: string;
  filename: string;
  provider: string;
  createdAt: string;
}

interface VoiceOverDraft {
  title?: string;
  script?: string;
}

interface PolledJob {
  id?: string;
  status?: string;
  completedChunks?: number;
  totalChunks?: number;
  progressMessage?: string;
  audioUrl?: string;
  audioFile?: string;
  provider?: string;
  createdAt?: string;
  error?: string;
}

interface VoiceSessionSettings {
  selectedProfileId?: string;
  voiceMode?: "clone" | "design";
  voiceDescription?: string;
  speed?: number;
  emotion?: VoiceEmotion;
  styleIntensity?: StyleIntensity;
  cloneMode?: CloneMode;
  cloneStrength?: number;
  inferenceTimesteps?: number;
  denoiseReference?: boolean;
  normalizeText?: boolean;
  referenceText?: string;
  referenceQualityReport?: ReferenceQualityReport;
  referenceAudio?: ReferenceAudioPayload;
  audioResult?: AudioResult;
}

// Stored in sessionStorage so settings survive tab navigation but reset cleanly when app closes and reopens.
const SESSION_SETTINGS_KEY = "delights-voice-session-v1";

function playCompletionChime() {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99]; // Soft C5 -> E5 -> G5 studio chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.09);

      gain.gain.setValueAtTime(0.0001, now + idx * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.09 + 0.32);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.09);
      osc.stop(now + idx * 0.09 + 0.35);
    });

    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 800);
  } catch {
    // Ignore audio context restrictions
  }
}

export default function Home() {
  const [title, setTitle] = useState("");
  const [script, setScript] = useState("");
  const [provider] = useState<VoiceProvider>("voxcpm2");
  const [speed, setSpeed] = useState(1);
  // Neutral + 1.0x speed activates pure reference cloning (no English style prefix) for steady Burmese pitch.
  const [emotion, setEmotion] = useState<VoiceEmotion>("neutral");
  const [styleIntensity, setStyleIntensity] = useState<StyleIntensity>("subtle");
  const [cloneMode, setCloneMode] = useState<CloneMode>("high_fidelity");
  const [cloneStrength, setCloneStrength] = useState(2.0);
  const [inferenceTimesteps, setInferenceTimesteps] = useState(20);
  const [voiceMode, setVoiceMode] = useState<"clone" | "design">("clone");
  const [voiceDescription, setVoiceDescription] = useState("");
  const [denoiseReference, setDenoiseReference] = useState(false);
  const [normalizeText, setNormalizeText] = useState(true);
  const [status, setStatus] = useState<StudioStatus>("idle");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<{ completed: number; total: number; message: string } | undefined>();
  const [audioResult, setAudioResult] = useState<AudioResult | undefined>();
  const [referenceAudio, setReferenceAudio] = useState<ReferenceAudioPayload | undefined>();
  const [referenceAudioError, setReferenceAudioError] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const [referenceQualityReport, setReferenceQualityReport] = useState<ReferenceQualityReport | undefined>();
  const [profiles, setProfiles] = useState<VoiceProfileSummary[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [normalization, setNormalization] = useState<BurmeseNormalizationResult | undefined>();
  const [normalizationLoading, setNormalizationLoading] = useState(false);
  const [normalizationApproved, setNormalizationApproved] = useState(false);
  const [providerHealth, setProviderHealth] = useState<ProviderHealth | undefined>();
  const [providerHealthLoading, setProviderHealthLoading] = useState(false);
  const [healthPollEpoch, setHealthPollEpoch] = useState(0);
  const [draftReady, setDraftReady] = useState(false);
  const [sessionHydrated, setSessionHydrated] = useState(false);
  const [completionToast, setCompletionToast] = useState<string | null>(null);
  const loadedDraftRef = useRef(false);
  const mountedRef = useRef(true);
  const activePollJobRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const spokenScript = useMemo(() => stripInlineEmotionTags(script), [script]);
  const isBurmeseScript = useMemo(() => detectScriptLanguage(spokenScript).code === "my", [spokenScript]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activePollJobRef.current = null;
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Restore session settings when returning from another tab (automatically resets on app close/reopen)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(SESSION_SETTINGS_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as VoiceSessionSettings;
        if (typeof saved.selectedProfileId === "string") setSelectedProfileId(saved.selectedProfileId);
        if (saved.voiceMode === "clone" || saved.voiceMode === "design") setVoiceMode(saved.voiceMode);
        if (typeof saved.voiceDescription === "string") setVoiceDescription(saved.voiceDescription);
        if (typeof saved.speed === "number" && Number.isFinite(saved.speed)) setSpeed(saved.speed);
        if (saved.emotion) setEmotion(saved.emotion);
        if (saved.styleIntensity) setStyleIntensity(saved.styleIntensity);
        if (saved.cloneMode) setCloneMode(saved.cloneMode);
        if (typeof saved.cloneStrength === "number" && Number.isFinite(saved.cloneStrength)) {
          setCloneStrength(saved.cloneStrength);
        }
        if (typeof saved.inferenceTimesteps === "number" && Number.isFinite(saved.inferenceTimesteps)) {
          setInferenceTimesteps(saved.inferenceTimesteps);
        }
        if (typeof saved.denoiseReference === "boolean") setDenoiseReference(saved.denoiseReference);
        if (typeof saved.normalizeText === "boolean") setNormalizeText(saved.normalizeText);
        if (typeof saved.referenceText === "string") setReferenceText(saved.referenceText);
        if (saved.referenceQualityReport) setReferenceQualityReport(saved.referenceQualityReport);
        if (saved.referenceAudio) setReferenceAudio(saved.referenceAudio);
        if (saved.audioResult) setAudioResult(saved.audioResult);
      }
    } catch {
      // Ignore invalid or restricted session storage
    } finally {
      setSessionHydrated(true);
    }
  }, []);

  // Persist current session settings across tab switches
  useEffect(() => {
    if (!sessionHydrated) return;
    const basePayload: VoiceSessionSettings = {
      selectedProfileId,
      voiceMode,
      voiceDescription,
      speed,
      emotion,
      styleIntensity,
      cloneMode,
      cloneStrength,
      inferenceTimesteps,
      denoiseReference,
      normalizeText,
      referenceText,
      referenceQualityReport,
      audioResult
    };

    try {
      const includeRefAudio = referenceAudio && referenceAudio.dataUrl.length <= 3_500_000;
      const fullPayload: VoiceSessionSettings = includeRefAudio
        ? { ...basePayload, referenceAudio }
        : basePayload;
      sessionStorage.setItem(SESSION_SETTINGS_KEY, JSON.stringify(fullPayload));
    } catch {
      try {
        sessionStorage.setItem(SESSION_SETTINGS_KEY, JSON.stringify(basePayload));
      } catch {
        // Ignore storage quota errors
      }
    }
  }, [
    sessionHydrated,
    selectedProfileId,
    voiceMode,
    voiceDescription,
    speed,
    emotion,
    styleIntensity,
    cloneMode,
    cloneStrength,
    inferenceTimesteps,
    denoiseReference,
    normalizeText,
    referenceText,
    referenceQualityReport,
    referenceAudio,
    audioResult
  ]);

  const showDoneToast = useCallback((filename: string) => {
    setCompletionToast(filename ? `Audio ready: ${filename}` : "Voice generation completed.");
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setCompletionToast(null);
    }, 6500);
  }, []);

  const pollJobUntilDone = useCallback(
    async (jobId: string) => {
      activePollJobRef.current = jobId;

      while (mountedRef.current && activePollJobRef.current === jobId) {
        await new Promise((resolve) => setTimeout(resolve, 1300));
        if (!mountedRef.current || activePollJobRef.current !== jobId) return;

        let job: PolledJob;
        try {
          const poll = await fetch(`/api/history/${encodeURIComponent(jobId)}`, { cache: "no-store" });
          if (poll.status === 404) {
            activePollJobRef.current = null;
            setStatus("idle");
            setProgress(undefined);
            return;
          }
          if (!poll.ok) continue;
          job = (await poll.json()) as PolledJob;
        } catch {
          continue;
        }

        if (!mountedRef.current || activePollJobRef.current !== jobId) return;

        if (typeof job.totalChunks === "number" && job.totalChunks > 0) {
          setProgress({
            completed: job.completedChunks ?? 0,
            total: job.totalChunks,
            message: job.progressMessage ?? ""
          });
        }

        if (job.status === "completed" && job.audioUrl) {
          activePollJobRef.current = null;
          const filename = job.audioFile || "";
          setAudioResult({
            audioUrl: job.audioUrl,
            filename,
            provider: job.provider || provider,
            createdAt: job.createdAt || ""
          });
          setStatus("completed");
          setProgress(undefined);
          playCompletionChime();
          showDoneToast(filename);
          return;
        }

        if (job.status === "failed") {
          activePollJobRef.current = null;
          setError(job.error || "Generation failed");
          setStatus("failed");
          setProgress(undefined);
          return;
        }
      }
    },
    [provider, showDoneToast]
  );

  // Auto-reattach if returning while a background generation is still running
  useEffect(() => {
    async function reattachActiveJob() {
      try {
        const response = await fetch("/api/history", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as
          | PolledJob[]
          | { jobs?: PolledJob[]; items?: PolledJob[] };
        const jobs = Array.isArray(data)
          ? data
          : Array.isArray(data.jobs)
            ? data.jobs
            : Array.isArray(data.items)
              ? data.items
              : [];
        const activeJob = jobs.find((item) => item?.status === "generating" && typeof item.id === "string");
        if (!activeJob?.id || !mountedRef.current || activePollJobRef.current) return;

        setStatus("generating");
        setError("");
        if (typeof activeJob.totalChunks === "number" && activeJob.totalChunks > 0) {
          setProgress({
            completed: activeJob.completedChunks ?? 0,
            total: activeJob.totalChunks,
            message: activeJob.progressMessage ?? "Resumed live generation progress."
          });
        }
        void pollJobUntilDone(activeJob.id);
      } catch {
        // Optional reconnect on startup.
      }
    }

    void reattachActiveJob();
  }, [pollJobUntilDone]);

  useEffect(() => {
    async function loadDraft() {
      try {
        const response = await fetch("/api/drafts/voice-over", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { draft: VoiceOverDraft | null };
        if (!data.draft) return;
        if (data.draft.title) setTitle(data.draft.title);
        if (data.draft.script) setScript(data.draft.script);
        loadedDraftRef.current = true;
      } catch {
        // Optional draft transfer.
      } finally {
        setDraftReady(true);
      }
    }

    void loadDraft();
  }, []);

  const loadProfiles = useCallback(async () => {
    const response = await fetch("/api/voice-profiles", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { profiles: VoiceProfileSummary[] };
    setProfiles(data.profiles);
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  // If a session-restored profile was deleted elsewhere, clear its selection safely
  useEffect(() => {
    if (!sessionHydrated || !selectedProfileId || profiles.length === 0) return;
    const exists = profiles.some((item) => item.id === selectedProfileId);
    if (!exists) {
      setSelectedProfileId("");
    }
  }, [profiles, selectedProfileId, sessionHydrated]);

  const refreshNormalization = useCallback(async () => {
    if (detectScriptLanguage(spokenScript).code !== "my" || spokenScript.length < 10) {
      setNormalization(undefined);
      setNormalizationApproved(false);
      return;
    }
    setNormalizationLoading(true);
    setNormalizationApproved(false);
    try {
      const response = await fetch("/api/burmese/normalize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script })
      });
      if (!response.ok) throw new Error("Could not prepare Burmese pronunciation preview.");
      setNormalization((await response.json()) as BurmeseNormalizationResult);
    } catch {
      setNormalization(undefined);
    } finally {
      setNormalizationLoading(false);
    }
  }, [script, spokenScript]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshNormalization(), 450);
    return () => window.clearTimeout(timer);
  }, [refreshNormalization]);

  useEffect(() => {
    if (!draftReady) return;
    if (!script.trim()) {
      const timeout = window.setTimeout(() => {
        void fetch("/api/drafts/voice-over", { method: "DELETE" });
      }, 600);

      return () => window.clearTimeout(timeout);
    }
    if (script.trim().length < 10) return;

    const timeout = window.setTimeout(() => {
      void fetch("/api/drafts/voice-over", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, script })
      });
      loadedDraftRef.current = false;
    }, loadedDraftRef.current ? 1200 : 600);

    return () => window.clearTimeout(timeout);
  }, [draftReady, script, title]);

  const checkProviderHealth = useCallback(async (silent = false): Promise<boolean> => {
    if (!silent) setProviderHealthLoading(true);
    try {
      const response = await fetch("/api/providers/voxcpm2/health", { cache: "no-store" });
      const data = (await response.json()) as ProviderHealth;
      setProviderHealth(data);
      return data.ok === true;
    } catch {
      setProviderHealth({
        ok: false,
        status: "unavailable",
        message: "Could not reach the Delights Voice server health route.",
        checkedAt: new Date().toISOString()
      });
      return false;
    } finally {
      if (!silent) setProviderHealthLoading(false);
    }
  }, []);

  const refreshProviderHealth = useCallback(async () => {
    setHealthPollEpoch((value) => value + 1);
    window.dispatchEvent(new Event("delights-engine-changed"));
    await checkProviderHealth(false);
  }, [checkProviderHealth]);

  useEffect(() => {
    void checkProviderHealth(false);
    const onEngineChanged = () => void checkProviderHealth(true);
    window.addEventListener("delights-engine-changed", onEngineChanged);
    return () => window.removeEventListener("delights-engine-changed", onEngineChanged);
  }, [checkProviderHealth]);

  const engineReady = providerHealth?.ok === true;
  const isOnlineBackend = providerHealth?.backend === "huggingface-space";

  // Auto-poll every 3s while engine is connecting/warming up
  useEffect(() => {
    if (engineReady) return;

    let cancelled = false;
    let attempts = 0;
    let timer: number | undefined;

    const scheduleNext = () => {
      if (cancelled || attempts >= 40) return;
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        if (document.visibilityState === "visible") {
          attempts += 1;
          const ready = await checkProviderHealth(true);
          if (ready || cancelled) return;
        }
        scheduleNext();
      }, 3000);
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [engineReady, healthPollEpoch, checkProviderHealth]);

  const scriptError = useMemo(() => {
    const trimmed = script.trim();
    if (!trimmed) return "Script is required.";
    if (trimmed.length < 10) return "Script must be at least 10 characters.";
    if (spokenScript.length < 10) {
      return "Spoken script (excluding emotion and pause tags) must be at least 10 characters.";
    }
    if (trimmed.length > MAX_SCRIPT_CHARACTERS) {
      return `Script must be ${MAX_SCRIPT_CHARACTERS.toLocaleString()} characters or fewer.`;
    }
    return "";
  }, [script, spokenScript]);

  async function handleReferenceAudioChange(file: File | null) {
    setSelectedProfileId("");
    setReferenceAudio(undefined);
    setReferenceQualityReport(undefined);
    setReferenceText("");
    setReferenceAudioError("");

    if (!file) return;
    if (!file.type.startsWith("audio/")) {
      setReferenceAudioError("Reference audio must be an audio file.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setReferenceAudioError("Reference audio must be 10MB or smaller.");
      return;
    }

    try {
      const report = await analyzeReferenceAudio(file);

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read reference audio."));
        reader.readAsDataURL(file);
      });
      setReferenceAudio({
        dataUrl,
        filename: file.name,
        mimeType: file.type,
        size: file.size,
        durationSeconds: report.durationSeconds
      });
      setReferenceQualityReport(report);
    } catch (caught) {
      setReferenceAudioError(caught instanceof Error ? caught.message : "Could not read reference audio.");
    }
  }

  function selectProfile(id: string) {
    setSelectedProfileId(id);
    setReferenceAudio(undefined);
    setReferenceAudioError("");
    const profile = profiles.find((item) => item.id === id);
    setReferenceText(profile?.referenceText || "");
    setReferenceQualityReport(profile?.qualityReport);
    if (profile) {
      setCloneMode(profile.preferredCloneMode);
      setCloneStrength(profile.preferredCloneStrength);
      setDenoiseReference(profile.preferredDenoiseReference);
      setNormalizeText(profile.preferredNormalizeText);
    }
  }

  async function saveProfile(name: string, consent: boolean) {
    if (!referenceAudio || !referenceQualityReport) return;
    const response = await fetch("/api/voice-profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        consent,
        referenceAudio,
        referenceText,
        qualityReport: referenceQualityReport,
        preferredCloneMode: cloneMode,
        preferredCloneStrength: cloneStrength,
        preferredDenoiseReference: denoiseReference,
        preferredNormalizeText: normalizeText
      })
    });
    const data = await response.json();
    if (!response.ok) {
      setReferenceAudioError(data.error || "Could not save local voice profile.");
      return;
    }
    const profile = data.profile as VoiceProfileSummary;
    setProfiles((items) => [profile, ...items.filter((item) => item.id !== profile.id)]);
    setSelectedProfileId(profile.id);
    setReferenceAudio(undefined);
  }

  async function deleteProfile() {
    if (!selectedProfileId || !window.confirm("Delete this local voice profile and its saved reference audio?")) return;
    await fetch(`/api/voice-profiles/${encodeURIComponent(selectedProfileId)}`, { method: "DELETE" });
    setSelectedProfileId("");
    setReferenceText("");
    setReferenceQualityReport(undefined);
    await loadProfiles();
  }

  const generateAudio = useCallback(async () => {
    const preflight = preflightProvider({
      provider,
      script: spokenScript,
      referenceAudio: voiceMode === "design" ? undefined : referenceAudio,
      voiceProfileId: voiceMode === "design" ? undefined : selectedProfileId || undefined,
      referenceText,
      normalizationApproved,
      cloneMode,
      voiceDescription: voiceMode === "design" ? voiceDescription : undefined
    });
    if (scriptError || !preflight.ok) {
      setError(scriptError || preflight.message);
      setStatus("failed");
      return;
    }
    setStatus("saving");
    setError("");
    setAudioResult(undefined);
    setProgress(undefined);

    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          script,
          provider,
          format: "wav",
          speed,
          emotion,
          styleIntensity,
          cloneMode,
          cloneStrength,
          inferenceTimesteps,
          denoiseReference,
          normalizeText,
          referenceAudio: voiceMode === "design" ? undefined : referenceAudio,
          referenceText,
          voiceDescription: voiceMode === "design" ? voiceDescription : undefined,
          voiceProfileId: voiceMode === "design" ? undefined : selectedProfileId || undefined,
          referenceQualityReport,
          approvedNormalizedScript: normalization?.normalizedScript,
          lexiconRevision: normalization?.lexiconRevision,
          normalizationApproved
        })
      });
      const data = await response.json();

      if (!response.ok || data.status === "failed" || !data.jobId) {
        throw new Error(data.message || data.error || "Generation failed");
      }

      setStatus("generating");
      await pollJobUntilDone(data.jobId as string);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Generation failed");
      setStatus("failed");
      setProgress(undefined);
    }
  }, [
    provider,
    spokenScript,
    voiceMode,
    referenceAudio,
    selectedProfileId,
    referenceText,
    normalizationApproved,
    cloneMode,
    voiceDescription,
    scriptError,
    title,
    script,
    speed,
    emotion,
    styleIntensity,
    cloneStrength,
    inferenceTimesteps,
    denoiseReference,
    normalizeText,
    referenceQualityReport,
    normalization?.normalizedScript,
    normalization?.lexiconRevision,
    pollJobUntilDone
  ]);

  const isGenerating = status === "saving" || status === "generating";
  const isDesign = voiceMode === "design";
  const referenceRequirementError = isDesign
    ? voiceDescription.trim()
      ? ""
      : "Describe the voice to design (e.g. a calm young man, warm tone)."
    : referenceAudioError ||
      (!referenceAudio && !selectedProfileId
        ? "Delights Voice Clone requires reference audio for voice cloning."
        : referenceAudio?.durationSeconds && referenceAudio.durationSeconds < 3
          ? "Reference audio is too short. Use at least 3 seconds, ideally 6-15 seconds."
          : referenceAudio?.durationSeconds && referenceAudio.durationSeconds > 50
            ? "Reference audio is too long. Trim it to 6-30 seconds of clean speech."
            : "");
  const generateDisabled =
    Boolean(scriptError) ||
    isGenerating ||
    !engineReady ||
    Boolean(referenceRequirementError) ||
    (isBurmeseScript && (referenceQualityReport?.status === "block" || !normalizationApproved));
  const activePreflight: ProviderPreflightResult = preflightProvider({
    provider,
    script: spokenScript,
    referenceAudio: isDesign ? undefined : referenceAudio,
    voiceProfileId: isDesign ? undefined : selectedProfileId || undefined,
    referenceText,
    normalizationApproved,
    cloneMode,
    voiceDescription: isDesign ? voiceDescription : undefined
  });
  const capabilityDisabled = !activePreflight.ok;
  const disabledReason =
    scriptError ||
    (!engineReady
      ? isOnlineBackend
        ? "Connect a reachable Hugging Face VoxCPM2 Space before generating audio."
        : "Start the local Delights Voice engine before generating audio."
      : "") ||
    referenceRequirementError ||
    (referenceQualityReport?.status === "block" ? "Reference audio quality is blocked. Upload a cleaner voice sample." : "") ||
    (!activePreflight.ok ? activePreflight.message : "");

  // Keyboard shortcut: Ctrl+Enter starts generation when ready
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key !== "Enter") return;
      if (generateDisabled || capabilityDisabled) return;
      event.preventDefault();
      void generateAudio();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [generateDisabled, capabilityDisabled, generateAudio]);

  return (
    <StudioPageShell
      activeTab="voiceover"
      badge="Delights Voice Clone"
      title="Voice Over"
      description="Paste your Burmese script, add a clean voice sample, generate audio locally or online, and refine any segment in History."
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
        <div className="grid gap-5">
          <ScriptInput
            title={title}
            script={script}
            error={scriptError}
            onTitleChange={setTitle}
            onScriptChange={setScript}
          />
          {isBurmeseScript && (
            <NormalizationApprovalPanel
              result={normalization}
              loading={normalizationLoading}
              approved={normalizationApproved}
              onRefresh={() => void refreshNormalization()}
              onApprove={() => setNormalizationApproved(true)}
            />
          )}
        </div>

        <aside className="grid content-start gap-5">
          <VoiceSettings
            provider={provider}
            voiceMode={voiceMode}
            onVoiceModeChange={setVoiceMode}
            voiceDescription={voiceDescription}
            onVoiceDescriptionChange={setVoiceDescription}
            speed={speed}
            emotion={emotion}
            styleIntensity={styleIntensity}
            cloneMode={cloneMode}
            cloneStrength={cloneStrength}
            inferenceTimesteps={inferenceTimesteps}
            onInferenceTimestepsChange={setInferenceTimesteps}
            denoiseReference={denoiseReference}
            normalizeText={normalizeText}
            referenceAudio={referenceAudio}
            referenceText={referenceText}
            referenceQualityReport={referenceQualityReport}
            profiles={profiles}
            selectedProfileId={selectedProfileId}
            referenceAudioError={referenceRequirementError}
            providerHealth={providerHealth}
            providerHealthLoading={providerHealthLoading}
            onSpeedChange={setSpeed}
            onEmotionChange={setEmotion}
            onStyleIntensityChange={setStyleIntensity}
            onCloneModeChange={setCloneMode}
            onCloneStrengthChange={setCloneStrength}
            onDenoiseReferenceChange={setDenoiseReference}
            onNormalizeTextChange={setNormalizeText}
            onReferenceAudioChange={handleReferenceAudioChange}
            onReferenceTextChange={setReferenceText}
            onProfileSelect={selectProfile}
            onProfileSave={(name, consent) => void saveProfile(name, consent)}
            onProfileDelete={() => void deleteProfile()}
            onLexiconSaved={() => void refreshNormalization()}
            onRefreshProviderHealth={refreshProviderHealth}
          />
          <GenerateButton
            disabled={generateDisabled || capabilityDisabled}
            loading={isGenerating}
            disabledReason={disabledReason}
            engineLabel={isOnlineBackend ? "Generate Online Audio" : "Generate Local Audio"}
            onClick={() => void generateAudio()}
          />
          <StatusPanel
            status={status}
            error={error}
            completedChunks={progress?.completed}
            totalChunks={progress?.total}
            progressMessage={progress?.message}
          />
          <AudioPreview result={audioResult} />
        </aside>
      </div>

      {/* Generation Complete Toast */}
      {completionToast && (
        <div
          role="status"
          className="studio-card-bg fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-3 rounded-2xl border border-studio-accent/45 px-4 py-3 shadow-2xl"
        >
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <CheckCircle2 size={17} />
          </div>
          <p className="min-w-0 flex-1 truncate text-xs font-semibold text-studio-text sm:text-sm">
            {completionToast}
          </p>
          <button
            type="button"
            onClick={() => setCompletionToast(null)}
            aria-label="Dismiss notification"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-studio-muted transition hover:bg-studio-panelSoft hover:text-studio-text"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </StudioPageShell>
  );
}