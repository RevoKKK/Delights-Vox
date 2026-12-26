"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { useEngineStatus } from "@/contexts/EngineStatusProvider";
import type { StudioStatus } from "@/components/voiceover/StatusPanel";
import { analyzeReferenceAudio } from "@/lib/audio/browser-reference-audio";
import { stripInlineEmotionTags } from "@/lib/script/emotion-tags";
import { createSpeakerConfig, detectSpeakersInScript, normalizeSpeakerKey } from "@/lib/script/dialogue-utils";
import { detectScriptLanguage } from "@/lib/script/language-utils";
import { preflightProvider } from "@/lib/providers/provider-capabilities";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script/script-limits";
import type {
  BurmeseNormalizationResult,
  CloneMode,
  LoudnessTarget,
  ProviderPreflightResult,
  ReferenceAudioPayload,
  ReferenceQualityReport,
  SpeakerConfig,
  SpeakerMode,
  StyleIntensity,
  UnlabeledSpeakerMode,
  VoiceEmotion,
  VoiceProfileSummary,
  VoiceProvider
} from "@/lib/types";

export interface WorkspaceAudioResult {
  jobId?: string;
  audioUrl: string;
  filename: string;
  provider: string;
  createdAt: string;
  loudnessTarget?: LoudnessTarget;
  speakerMode?: SpeakerMode;
}

interface VoiceOverDraft {
  title?: string;
  script?: string;
}

interface PolledJob {
  id?: string;
  jobId?: string;
  title?: string;
  originalScript?: string;
  status?: string;
  completedChunks?: number;
  totalChunks?: number;
  progressMessage?: string;
  audioUrl?: string;
  audioFile?: string;
  speed?: number;
  emotion?: VoiceEmotion;
  styleIntensity?: StyleIntensity;
  cloneMode?: CloneMode;
  cloneStrength?: number;
  inferenceTimesteps?: number;
  denoiseReference?: boolean;
  normalizeText?: boolean;
  voiceProfileId?: string;
  voiceDescription?: string;
  referenceAudio?: ReferenceAudioPayload;
  loudnessTarget?: LoudnessTarget;
  speakerMode?: SpeakerMode;
  speakers?: SpeakerConfig[];
  unlabeledMode?: UnlabeledSpeakerMode;
  stereoPan?: boolean;
  speakerSwitchPauseMs?: number;
  provider?: string;
  createdAt?: string;
  error?: string;
}

function playCompletionChime() {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99];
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

interface VoiceWorkspaceContextValue {
  title: string;
  setTitle: (value: string) => void;
  script: string;
  setScript: (value: string) => void;
  provider: VoiceProvider;
  speed: number;
  setSpeed: (value: number) => void;
  emotion: VoiceEmotion;
  setEmotion: (value: VoiceEmotion) => void;
  styleIntensity: StyleIntensity;
  setStyleIntensity: (value: StyleIntensity) => void;
  cloneMode: CloneMode;
  setCloneMode: (value: CloneMode) => void;
  cloneStrength: number;
  setCloneStrength: (value: number) => void;
  inferenceTimesteps: number;
  setInferenceTimesteps: (value: number) => void;
  voiceMode: "clone" | "design";
  setVoiceMode: (value: "clone" | "design") => void;
  voiceDescription: string;
  setVoiceDescription: (value: string) => void;
  denoiseReference: boolean;
  setDenoiseReference: (value: boolean) => void;
  normalizeText: boolean;
  setNormalizeText: (value: boolean) => void;
  loudnessTarget: LoudnessTarget;
  setLoudnessTarget: (value: LoudnessTarget) => void;
  speakerMode: SpeakerMode;
  setSpeakerMode: (value: SpeakerMode) => void;
  speakers: SpeakerConfig[];
  unlabeledMode: UnlabeledSpeakerMode;
  setUnlabeledMode: (value: UnlabeledSpeakerMode) => void;
  stereoPan: boolean;
  setStereoPan: (value: boolean) => void;
  speakerSwitchPauseMs: number;
  setSpeakerSwitchPauseMs: (value: number) => void;
  addSpeaker: (name?: string) => void;
  updateSpeaker: (id: string, patch: Partial<SpeakerConfig>) => void;
  removeSpeaker: (id: string) => void;
  uploadSpeakerAudio: (id: string, file: File | null) => Promise<void>;
  switchToMultiSpeakerWithDetected: () => void;
  status: StudioStatus;
  cancelling: boolean;
  error: string;
  progress: { completed: number; total: number; message: string } | undefined;
  audioResult: WorkspaceAudioResult | undefined;
  referenceAudio: ReferenceAudioPayload | undefined;
  referenceAudioError: string;
  referenceText: string;
  setReferenceText: (value: string) => void;
  referenceQualityReport: ReferenceQualityReport | undefined;
  profiles: VoiceProfileSummary[];
  selectedProfileId: string;
  normalization: BurmeseNormalizationResult | undefined;
  normalizationLoading: boolean;
  normalizationApproved: boolean;
  setNormalizationApproved: (value: boolean) => void;
  completionToast: string | null;
  dismissToast: () => void;
  spokenScript: string;
  isBurmeseScript: boolean;
  scriptError: string;
  isGenerating: boolean;
  referenceRequirementError: string;
  generateDisabled: boolean;
  capabilityDisabled: boolean;
  disabledReason: string;
  refreshNormalization: () => Promise<void>;
  handleReferenceAudioChange: (file: File | null) => Promise<void>;
  selectProfile: (id: string) => void;
  saveProfile: (name: string, consent: boolean) => Promise<void>;
  deleteSelectedProfile: () => Promise<void>;
  generateAudio: () => Promise<void>;
  handleCancelGeneration: () => Promise<void>;
  consumePendingScriptDraft: () => Promise<void>;
  lastJobId: string | null;
  loadProjectFromHistory: (jobId: string) => Promise<boolean>;
  syncDeletedProject: (jobId: string) => void;
  syncRenamedProject: (jobId: string, nextTitle: string, nextAudioFile?: string) => void;
  resetWorkspace: () => void;
  refreshAudioPreviewVersion: (jobId: string, version: number) => void;
}

const VoiceWorkspaceContext = createContext<VoiceWorkspaceContextValue | null>(null);

export function VoiceWorkspaceProvider({ children }: { children: ReactNode }) {
  const { providerHealth } = useEngineStatus();

  const [title, setTitle] = useState("");
  const [script, setScript] = useState("");
  const [provider] = useState<VoiceProvider>("voxcpm2");
  const [speed, setSpeed] = useState(1);
  const [emotion, setEmotion] = useState<VoiceEmotion>("neutral");
  const [styleIntensity, setStyleIntensity] = useState<StyleIntensity>("subtle");
  const [cloneMode, setCloneMode] = useState<CloneMode>("high_fidelity");
  const [cloneStrength, setCloneStrength] = useState(2.0);
  const [inferenceTimesteps, setInferenceTimesteps] = useState(20);
  const [voiceMode, setVoiceMode] = useState<"clone" | "design">("clone");
  const [voiceDescription, setVoiceDescription] = useState("");
  const [denoiseReference, setDenoiseReference] = useState(false);
  const [normalizeText, setNormalizeText] = useState(true);
  const [loudnessTarget, setLoudnessTarget] = useState<LoudnessTarget>("youtube");
  const [speakerMode, setSpeakerMode] = useState<SpeakerMode>("single");
  const [speakers, setSpeakers] = useState<SpeakerConfig[]>(() => [
    createSpeakerConfig(0, "Host"),
    createSpeakerConfig(1, "Guest")
  ]);
  const [unlabeledMode, setUnlabeledMode] = useState<UnlabeledSpeakerMode>("continue");
  const [stereoPan, setStereoPan] = useState(false);
  const [speakerSwitchPauseMs, setSpeakerSwitchPauseMs] = useState(260);
  const [status, setStatus] = useState<StudioStatus>("idle");
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [lastJobId, setLastJobId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<{ completed: number; total: number; message: string } | undefined>();
  const [audioResult, setAudioResult] = useState<WorkspaceAudioResult | undefined>();
  const [referenceAudio, setReferenceAudio] = useState<ReferenceAudioPayload | undefined>();
  const [referenceAudioError, setReferenceAudioError] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const [referenceQualityReport, setReferenceQualityReport] = useState<ReferenceQualityReport | undefined>();
  const [profiles, setProfiles] = useState<VoiceProfileSummary[]>([]);
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [normalization, setNormalization] = useState<BurmeseNormalizationResult | undefined>();
  const [normalizationLoading, setNormalizationLoading] = useState(false);
  const [normalizationApproved, setNormalizationApproved] = useState(false);
  const [completionToast, setCompletionToast] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activePollJobRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const normAbortRef = useRef<AbortController | null>(null);
  const bootCleanupRef = useRef<Promise<void> | null>(null);

  const spokenScript = useMemo(() => stripInlineEmotionTags(script), [script]);
  const isBurmeseScript = useMemo(() => detectScriptLanguage(spokenScript).code === "my", [spokenScript]);

  useEffect(() => {
    mountedRef.current = true;
    // Clear any stale disk draft from a previous app session so reopening always starts clean
    bootCleanupRef.current = fetch("/api/drafts/voice-over", { method: "DELETE" })
      .then(() => undefined)
      .catch(() => undefined);

    return () => {
      mountedRef.current = false;
      activePollJobRef.current = null;
      normAbortRef.current?.abort();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((message: string) => {
    setCompletionToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setCompletionToast(null);
    }, 6500);
  }, []);

  const dismissToast = useCallback(() => {
    setCompletionToast(null);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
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
            jobId: job.jobId || job.id || jobId,
            audioUrl: job.audioUrl,
            filename,
            provider: job.provider || provider,
            createdAt: job.createdAt || "",
            loudnessTarget: job.loudnessTarget || loudnessTarget,
            speakerMode: job.speakerMode ?? speakerMode
          });
          setStatus("completed");
          setProgress(undefined);
          playCompletionChime();
          showToast(filename ? `Audio ready: ${filename}` : "Voice generation completed.");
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
    [loudnessTarget, provider, showToast, speakerMode]
  );

  // Reattach only if an active generation job is still running on the server
  useEffect(() => {
    async function reattachActiveJob() {
      try {
        const response = await fetch("/api/history", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { jobs?: PolledJob[] };
        const jobs = Array.isArray(data.jobs) ? data.jobs : [];
        const activeJob = jobs.find((item) => item?.status === "generating" && typeof item.id === "string");
        if (!activeJob?.id || !mountedRef.current || activePollJobRef.current) return;

        setStatus("generating");
        setActiveJobId(activeJob.id);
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
        // Optional reconnect
      }
    }

    void reattachActiveJob();
  }, [pollJobUntilDone]);

  const loadProfiles = useCallback(async (): Promise<VoiceProfileSummary[]> => {
    try {
      const response = await fetch("/api/voice-profiles", { cache: "no-store" });
      if (!response.ok) return [];
      const data = (await response.json()) as { profiles: VoiceProfileSummary[] };
      setProfiles(data.profiles);
      setProfilesLoaded(true);
      return data.profiles;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (!profilesLoaded || !selectedProfileId) return;
    const exists = profiles.some((item) => item.id === selectedProfileId);
    if (!exists) {
      setSelectedProfileId("");
      setReferenceQualityReport(undefined);
    }
  }, [profiles, profilesLoaded, selectedProfileId]);

  const refreshNormalization = useCallback(async () => {
    normAbortRef.current?.abort();

    if (detectScriptLanguage(spokenScript).code !== "my" || spokenScript.length < 10) {
      setNormalization(undefined);
      setNormalizationApproved(false);
      setNormalizationLoading(false);
      return;
    }

    const controller = new AbortController();
    normAbortRef.current = controller;
    setNormalizationLoading(true);
    setNormalizationApproved(false);

    try {
      const response = await fetch("/api/burmese/normalize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error("Could not prepare Burmese pronunciation preview.");
      const data = (await response.json()) as BurmeseNormalizationResult;
      if (!controller.signal.aborted) {
        setNormalization(data);
      }
    } catch (caught) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      if (!controller.signal.aborted) {
        setNormalization(undefined);
      }
    } finally {
      if (!controller.signal.aborted) {
        setNormalizationLoading(false);
      }
    }
  }, [script, spokenScript]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshNormalization(), 450);
    return () => window.clearTimeout(timer);
  }, [refreshNormalization]);

  // Consume one-shot draft transferred from Script tab during the current session
  const consumePendingScriptDraft = useCallback(async () => {
    if (bootCleanupRef.current) {
      await bootCleanupRef.current;
    }
    try {
      const response = await fetch("/api/drafts/voice-over", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as { draft: VoiceOverDraft | null };
      if (!data.draft) return;
      if (data.draft.title) setTitle(data.draft.title);
      if (data.draft.script) setScript(data.draft.script);
      await fetch("/api/drafts/voice-over", { method: "DELETE" }).catch(() => undefined);
    } catch {
      // Optional draft transfer
    }
  }, []);

  const handleReferenceAudioChange = useCallback(async (file: File | null) => {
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
  }, []);

  const selectProfile = useCallback(
    (id: string) => {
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
    },
    [profiles]
  );

  const saveProfile = useCallback(
    async (name: string, consent: boolean) => {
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
    },
    [referenceAudio, referenceQualityReport, referenceText, cloneMode, cloneStrength, denoiseReference, normalizeText]
  );

  const deleteSelectedProfile = useCallback(async () => {
    if (!selectedProfileId) return;
    await fetch(`/api/voice-profiles/${encodeURIComponent(selectedProfileId)}`, { method: "DELETE" });
    setSelectedProfileId("");
    setReferenceText("");
    setReferenceQualityReport(undefined);
    await loadProfiles();
  }, [selectedProfileId, loadProfiles]);


  const addSpeaker = useCallback((name?: string) => {
    setSpeakers((prev) => [...prev, createSpeakerConfig(prev.length, name)]);
  }, []);

  const updateSpeaker = useCallback((id: string, patch: Partial<SpeakerConfig>) => {
    setSpeakers((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const removeSpeaker = useCallback((id: string) => {
    setSpeakers((prev) => (prev.length <= 1 ? prev : prev.filter((item) => item.id !== id)));
  }, []);

  const uploadSpeakerAudio = useCallback(async (id: string, file: File | null) => {
    if (!file) {
      setSpeakers((prev) => prev.map((s) => (s.id === id ? { ...s, referenceAudio: undefined } : s)));
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read audio file."));
        reader.readAsDataURL(file);
      });
      const report = await analyzeReferenceAudio(file).catch(() => undefined);
      setSpeakers((prev) =>
        prev.map((s) =>
          s.id === id
            ? {
                ...s,
                voiceMode: "clone",
                voiceProfileId: "",
                referenceAudio: {
                  dataUrl,
                  filename: file.name,
                  mimeType: file.type || "audio/wav",
                  size: file.size,
                  durationSeconds: report?.durationSeconds
                }
              }
            : s
        )
      );
    } catch {
      // Ignore failed local read
    }
  }, []);

  const switchToMultiSpeakerWithDetected = useCallback(() => {
    const detected = detectSpeakersInScript(script);
    if (detected.length > 0) {
      setSpeakers((prev) => {
        const existingByKey = new Map(prev.map((s) => [normalizeSpeakerKey(s.name), s]));
        const nextList: SpeakerConfig[] = [];
        detected.forEach((d, idx) => {
          const found = existingByKey.get(d.key);
          if (found) {
            nextList.push(found);
          } else {
            const profId = idx === 0 && selectedProfileId ? selectedProfileId : "";
            nextList.push(createSpeakerConfig(idx, d.name, profId));
          }
        });
        return nextList;
      });
    }
    setSpeakerMode("multi");
  }, [script, selectedProfileId]);

  const loadProjectFromHistory = useCallback(
    async (jobId: string): Promise<boolean> => {
      try {
        const response = await fetch(`/api/history/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        if (!response.ok) return false;
        const job = (await response.json()) as PolledJob;
        setLastJobId(jobId);

        const latestProfiles = profilesLoaded ? profiles : await loadProfiles();

        setTitle(job.title || "");
        setScript(job.originalScript || "");
        if (typeof job.speed === "number" && Number.isFinite(job.speed)) setSpeed(job.speed);
        if (job.emotion) setEmotion(job.emotion);
        if (job.styleIntensity) setStyleIntensity(job.styleIntensity);
        if (job.cloneMode) setCloneMode(job.cloneMode);
        if (typeof job.cloneStrength === "number" && Number.isFinite(job.cloneStrength)) {
          setCloneStrength(job.cloneStrength);
        }
        if (typeof job.inferenceTimesteps === "number" && Number.isFinite(job.inferenceTimesteps)) {
          setInferenceTimesteps(job.inferenceTimesteps);
        }
        if (typeof job.denoiseReference === "boolean") setDenoiseReference(job.denoiseReference);
        if (typeof job.normalizeText === "boolean") setNormalizeText(job.normalizeText);
        if (job.loudnessTarget) setLoudnessTarget(job.loudnessTarget);
        if (job.speakerMode === "multi" && Array.isArray(job.speakers) && job.speakers.length > 0) {
          setSpeakerMode("multi");
          setSpeakers(
            job.speakers.map((s, idx) => ({
              ...createSpeakerConfig(idx, s.name, s.voiceProfileId || ""),
              ...s,
              voiceMode: s.voiceMode === "design" ? "design" : "clone",
              speed: typeof s.speed === "number" ? s.speed : 1,
              emotion: s.emotion || "neutral",
              cloneStrength: typeof s.cloneStrength === "number" ? s.cloneStrength : 2.0,
              pan: typeof s.pan === "number" ? s.pan : 0
            }))
          );
          if (job.unlabeledMode === "main" || job.unlabeledMode === "continue") {
            setUnlabeledMode(job.unlabeledMode);
          }
          setStereoPan(Boolean(job.stereoPan));
          if (typeof job.speakerSwitchPauseMs === "number") {
            setSpeakerSwitchPauseMs(job.speakerSwitchPauseMs);
          }
        } else {
          setSpeakerMode("single");
        }

        const matchedProfile = job.voiceProfileId
          ? latestProfiles.find((item) => item.id === job.voiceProfileId)
          : undefined;

        setReferenceAudio(undefined);
        setReferenceAudioError("");

        if (matchedProfile) {
          setVoiceMode("clone");
          setVoiceDescription("");
          setSelectedProfileId(matchedProfile.id);
          setReferenceText(matchedProfile.referenceText || "");
          setReferenceQualityReport(matchedProfile.qualityReport);
        } else if (job.referenceAudio) {
          setVoiceMode("clone");
          setVoiceDescription("");
          setSelectedProfileId("");
          setReferenceText("");
          try {
            const refRes = await fetch(job.referenceAudio.dataUrl);
            const refBlob = await refRes.blob();
            const refFile = new File([refBlob], job.referenceAudio.filename || "reference.wav", {
              type: job.referenceAudio.mimeType || refBlob.type || "audio/wav"
            });
            const report = await analyzeReferenceAudio(refFile);
            setReferenceAudio({
              ...job.referenceAudio,
              size: refBlob.size || job.referenceAudio.size,
              durationSeconds: report.durationSeconds
            });
            setReferenceQualityReport(report);
          } catch {
            setReferenceAudio(job.referenceAudio);
            setReferenceQualityReport(undefined);
          }
        } else if (job.voiceDescription && job.voiceDescription.trim()) {
          setVoiceMode("design");
          setVoiceDescription(job.voiceDescription);
          setSelectedProfileId("");
          setReferenceText("");
          setReferenceQualityReport(undefined);
        } else {
          setVoiceMode("clone");
          setVoiceDescription("");
          setSelectedProfileId("");
          setReferenceText("");
          setReferenceQualityReport(undefined);
        }

        if (job.status === "completed" && job.audioUrl && job.audioFile) {
          setAudioResult({
            jobId: job.jobId || jobId,
            audioUrl: job.audioUrl,
            filename: job.audioFile,
            provider: job.provider || provider,
            createdAt: job.createdAt || "",
            loudnessTarget: job.loudnessTarget,
            speakerMode: job.speakerMode || "single"
          });
          setStatus("completed");
        } else {
          setAudioResult(undefined);
          setStatus("idle");
        }

        setError("");
        setProgress(undefined);
        setNormalizationApproved(false);
        showToast(`Loaded project: ${job.title || "Untitled"}`);
        return true;
      } catch {
        return false;
      }
    },
    [profiles, profilesLoaded, loadProfiles, provider, showToast]
  );

  const syncDeletedProject = useCallback((jobId: string) => {
    setAudioResult((current) => (current?.jobId === jobId ? undefined : current));
  }, []);

  const syncRenamedProject = useCallback((jobId: string, nextTitle: string, nextAudioFile?: string) => {
    setAudioResult((current) => {
      if (!current || current.jobId !== jobId) return current;
      const filename = nextAudioFile || current.filename;
      return {
        ...current,
        filename,
        audioUrl: `/api/audio/${encodeURIComponent(filename)}?jobId=${encodeURIComponent(jobId)}`
      };
    });
    if (nextTitle) {
      setTitle((current) => current);
    }
  }, []);

  const resetWorkspace = useCallback(() => {
    setTitle("");
    setScript("");
    setAudioResult(undefined);
    setStatus("idle");
    setError("");
    setProgress(undefined);
    setNormalization(undefined);
    setNormalizationApproved(false);
    showToast("Started a new project.");
  }, [showToast]);

  const refreshAudioPreviewVersion = useCallback((jobId: string, version: number) => {
    setAudioResult((current) => {
      if (!current || current.jobId !== jobId) return current;
      const base = current.audioUrl.replace(/[?&]v=\d+/, "");
      const sep = base.includes("?") ? "&" : "?";
      return {
        ...current,
        audioUrl: `${base}${sep}v=${version}`
      };
    });
  }, []);

  const engineReady = providerHealth?.ok === true;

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

  const multiSpeakerValidationError = useMemo(() => {
    if (speakerMode !== "multi") return "";
    if (!speakers.length) return "Add at least one speaker in Multi-Speaker Cast.";
    for (let i = 0; i < speakers.length; i += 1) {
      const sp = speakers[i];
      if (!sp.name.trim()) return `Speaker #${i + 1} needs a name.`;
      if (sp.voiceMode === "design") {
        if (!sp.voiceDescription?.trim()) return `Speaker "${sp.name}" needs a Voice Design description.`;
      } else if (!sp.voiceProfileId && !sp.referenceAudio) {
        return `Speaker "${sp.name}" needs a Voice Profile or reference audio clip.`;
      }
    }
    return "";
  }, [speakerMode, speakers]);

  const generateAudio = useCallback(async () => {
    if (speakerMode === "multi") {
      if (scriptError || multiSpeakerValidationError) {
        setError(scriptError || multiSpeakerValidationError);
        setStatus("failed");
        return;
      }
      if (isBurmeseScript && !normalizationApproved) {
        setError("Approve Burmese pronunciation preview before generating.");
        setStatus("failed");
        return;
      }
    } else {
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
    }
    setStatus("saving");
    setError("");
    setAudioResult(undefined);
    setLastJobId(null);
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
          loudnessTarget,
          referenceAudio: voiceMode === "design" ? undefined : referenceAudio,
          referenceText,
          voiceDescription: voiceMode === "design" ? voiceDescription : undefined,
          voiceProfileId: voiceMode === "design" ? undefined : selectedProfileId || undefined,
          referenceQualityReport,
          approvedNormalizedScript: normalization?.normalizedScript,
          lexiconRevision: normalization?.lexiconRevision,
          normalizationApproved,
          speakerMode,
          speakers: speakerMode === "multi" ? speakers : undefined,
          unlabeledMode: speakerMode === "multi" ? unlabeledMode : undefined,
          stereoPan: speakerMode === "multi" ? stereoPan : false,
          speakerSwitchPauseMs: speakerMode === "multi" ? speakerSwitchPauseMs : undefined
        })
      });
      const data = await response.json();

      if (!response.ok || data.status === "failed" || !data.jobId) {
        throw new Error(data.message || data.error || "Generation failed");
      }

      setStatus("generating");
      setActiveJobId(data.jobId as string);
      setLastJobId(data.jobId as string);
      setCancelling(false);
      try {
        await pollJobUntilDone(data.jobId as string);
      } finally {
        setActiveJobId(null);
        setCancelling(false);
      }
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
    loudnessTarget,
    referenceQualityReport,
    normalization?.normalizedScript,
    normalization?.lexiconRevision,
    pollJobUntilDone,
    speakerMode,
    speakers,
    unlabeledMode,
    stereoPan,
    speakerSwitchPauseMs,
    multiSpeakerValidationError,
    isBurmeseScript
  ]);

  const handleCancelGeneration = useCallback(async () => {
    const targetJobId = activeJobId || activePollJobRef.current;
    if (!targetJobId || cancelling) return;
    setCancelling(true);
    try {
      await fetch(`/api/history/${encodeURIComponent(targetJobId)}/cancel`, { method: "POST" });
    } catch {
      setCancelling(false);
    }
  }, [activeJobId, cancelling]);

  const isGenerating = status === "saving" || status === "generating";
  const isDesign = voiceMode === "design";
  const referenceRequirementError = isDesign
    ? voiceDescription.trim()
      ? ""
      : "Describe the voice to design (e.g. a calm young man, warm tone)."
    : referenceAudioError ||
      (!referenceAudio && !selectedProfileId
        ? "Delights Vox requires reference audio for voice cloning."
        : referenceAudio?.durationSeconds && referenceAudio.durationSeconds < 3
          ? "Reference audio is too short. Use at least 3 seconds, ideally 6-15 seconds."
          : referenceAudio?.durationSeconds && referenceAudio.durationSeconds > 50
            ? "Reference audio is too long. Trim it to 6-30 seconds of clean speech."
            : "");

  const effectiveVoiceError = speakerMode === "multi" ? multiSpeakerValidationError : referenceRequirementError;

  const generateDisabled =
    Boolean(scriptError) ||
    isGenerating ||
    !engineReady ||
    Boolean(effectiveVoiceError) ||
    (isBurmeseScript &&
      ((speakerMode === "single" && referenceQualityReport?.status === "block") || !normalizationApproved));

  const activePreflight: ProviderPreflightResult =
    speakerMode === "multi"
      ? {
          ...preflightProvider({
            provider,
            script: spokenScript,
            referenceAudio: undefined,
            voiceProfileId: undefined,
            referenceText: "",
            normalizationApproved,
            cloneMode,
            voiceDescription: undefined
          }),
          ok: !multiSpeakerValidationError && (!isBurmeseScript || normalizationApproved),
          message:
            multiSpeakerValidationError ||
            (isBurmeseScript && !normalizationApproved
              ? "Review and approve Burmese pronunciation preview before generating."
              : "Ready")
        }
      : preflightProvider({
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
      ? "Start the local Delights Vox engine before generating audio."
      : "") ||
    effectiveVoiceError ||
    (speakerMode === "single" && referenceQualityReport?.status === "block"
      ? "Reference audio quality is blocked. Upload a cleaner voice sample."
      : "") ||
    (!activePreflight.ok ? activePreflight.message : "");

  const value: VoiceWorkspaceContextValue = {
    title,
    setTitle,
    script,
    setScript,
    provider,
    speed,
    setSpeed,
    emotion,
    setEmotion,
    styleIntensity,
    setStyleIntensity,
    cloneMode,
    setCloneMode,
    cloneStrength,
    setCloneStrength,
    inferenceTimesteps,
    setInferenceTimesteps,
    voiceMode,
    setVoiceMode,
    voiceDescription,
    setVoiceDescription,
    denoiseReference,
    setDenoiseReference,
    normalizeText,
    setNormalizeText,
    loudnessTarget,
    setLoudnessTarget,
    speakerMode,
    setSpeakerMode,
    speakers,
    unlabeledMode,
    setUnlabeledMode,
    stereoPan,
    setStereoPan,
    speakerSwitchPauseMs,
    setSpeakerSwitchPauseMs,
    addSpeaker,
    updateSpeaker,
    removeSpeaker,
    uploadSpeakerAudio,
    switchToMultiSpeakerWithDetected,
    status,
    cancelling,
    error,
    progress,
    audioResult,
    lastJobId,
    referenceAudio,
    referenceAudioError,
    referenceText,
    setReferenceText,
    referenceQualityReport,
    profiles,
    selectedProfileId,
    normalization,
    normalizationLoading,
    normalizationApproved,
    setNormalizationApproved,
    completionToast,
    dismissToast,
    spokenScript,
    isBurmeseScript,
    scriptError,
    isGenerating,
    referenceRequirementError: effectiveVoiceError,
    generateDisabled,
    capabilityDisabled,
    disabledReason,
    refreshNormalization,
    handleReferenceAudioChange,
    selectProfile,
    saveProfile,
    deleteSelectedProfile,
    generateAudio,
    handleCancelGeneration,
    consumePendingScriptDraft,
    loadProjectFromHistory,
    syncDeletedProject,
    syncRenamedProject,
    resetWorkspace,
    refreshAudioPreviewVersion
  };

  return <VoiceWorkspaceContext.Provider value={value}>{children}</VoiceWorkspaceContext.Provider>;
}

export function useVoiceWorkspace() {
  const ctx = useContext(VoiceWorkspaceContext);
  if (!ctx) {
    throw new Error("useVoiceWorkspace must be used within VoiceWorkspaceProvider");
  }
  return ctx;
}
