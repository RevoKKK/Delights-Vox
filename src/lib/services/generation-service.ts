import { stripInlineEmotionTags } from "@/lib/script/emotion-tags";
import { idStamp, localIsoString, pruneStaleCheckpoints } from "@/lib/file-utils";
import { detectScriptLanguage } from "@/lib/script/language-utils";
import { normalizeBurmeseScript } from "@/lib/script/burmese-normalizer";
import { preflightProvider } from "@/lib/providers/provider-capabilities";
import { getProvider } from "@/lib/providers";
import { RemoteProviderError } from "@/lib/providers/hf-utils";
import { createJobId, saveJob } from "@/lib/storage/job-store";
import { readBurmeseLexicon } from "@/lib/storage/burmese-lexicon-store";
import { allocateProjectDir, saveProjectScriptFile } from "@/lib/storage/project-store";
import { getVoiceProfile } from "@/lib/storage/voice-profile-store";
import type { GenerateVoiceRequest, GenerateVoiceResult, JobRecord, ProviderPreflightResult } from "@/lib/types";

export class ProviderPreflightError extends Error {
  constructor(public preflight: ProviderPreflightResult) {
    super(preflight.message);
    this.name = "ProviderPreflightError";
  }
}

export interface GenerationStarted {
  jobId: string;
  scriptId: string;
  status: "generating";
  provider: GenerateVoiceRequest["provider"];
  format: GenerateVoiceRequest["format"];
  createdAt: string;
}

const globalGenerationState = globalThis as typeof globalThis & {
  __delightsActiveGenerationJobs?: Set<string>;
  __delightsActiveJobControllers?: Map<string, AbortController>;
};

const activeGenerationJobs =
  globalGenerationState.__delightsActiveGenerationJobs ??
  (globalGenerationState.__delightsActiveGenerationJobs = new Set<string>());

const activeJobControllers =
  globalGenerationState.__delightsActiveJobControllers ??
  (globalGenerationState.__delightsActiveJobControllers = new Map<string, AbortController>());

export function isGenerationJobActive(jobId: string): boolean {
  return activeGenerationJobs.has(jobId);
}

export function getActiveGenerationJobIds(): string[] {
  return Array.from(activeGenerationJobs);
}

export function cancelGenerationJob(jobId: string): boolean {
  const controller = activeJobControllers.get(jobId);
  if (!controller) return false;
  controller.abort();
  return true;
}

function providerErrorMessage(error: unknown) {
  if (error instanceof RemoteProviderError) return error.publicMessage;
  if (error instanceof Error) return error.message;
  return "Audio generation failed";
}

function formatJobContent(providerName: string, audio: GenerateVoiceResult) {
  const metadata = audio.metadata ? `\nMetadata: ${JSON.stringify(audio.metadata)}` : "";
  return `Generated voice metadata.\n\nProvider: ${providerName}\nFormat: ${audio.format}\nAudio file: ${audio.filename}${metadata}`;
}

type BaseJob = Omit<JobRecord, "status" | "content" | "createdAt"> & { createdAt: string };

type GenerationContext = {
  baseJob: BaseJob;
  effectiveInput: GenerateVoiceRequest;
  scriptId: string;
  title: string;
};

async function runGeneration({ baseJob, effectiveInput, scriptId, title }: GenerationContext) {
  let lastProgress: { completedChunks: number; totalChunks: number; progressMessage?: string } | undefined;
  const controller = new AbortController();
  activeJobControllers.set(baseJob.id, controller);

  try {
    const provider = getProvider(effectiveInput.provider);
    const audio = await provider.generate({
      ...effectiveInput,
      jobId: baseJob.id,
      scriptId,
      title,
      abortSignal: controller.signal,
      onProgress: async (progress) => {
        lastProgress = {
          completedChunks: progress.completedChunks,
          totalChunks: progress.totalChunks,
          progressMessage: progress.message
        };
        await saveJob({
          ...baseJob,
          status: "generating",
          ...progress,
          progressMessage: progress.message,
          content: progress.message
        });
      }
    });

    await saveJob({
      ...baseJob,
      format: audio.format,
      status: "completed",
      completedChunks: lastProgress?.totalChunks,
      totalChunks: lastProgress?.totalChunks,
      progressMessage: "Audio generation completed.",
      audioFile: audio.filename,
      rawAudioFile: audio.rawAudioFile,
      content: formatJobContent(provider.name, audio)
    });
  } catch (error) {
    const wasCancelled =
      controller.signal.aborted ||
      (error instanceof Error && error.name === "GenerationCancelledError");
    await saveJob({
      ...baseJob,
      status: "failed",
      completedChunks: lastProgress?.completedChunks,
      totalChunks: lastProgress?.totalChunks,
      progressMessage: wasCancelled
        ? "Stopped cleanly. Completed segments are cached for resume."
        : lastProgress?.progressMessage,
      error: wasCancelled
        ? "Stopped by user. Completed segments are saved — click Generate again with the same script to resume."
        : providerErrorMessage(error),
      content: wasCancelled
        ? "Generation stopped by user. Completed segments remain cached for checkpoint resume."
        : "Generation failed before audio output was created."
    }).catch(() => undefined);
  } finally {
    activeJobControllers.delete(baseJob.id);
    activeGenerationJobs.delete(baseJob.id);
  }
}

export async function startVoiceGeneration(input: GenerateVoiceRequest): Promise<GenerationStarted> {
  if (activeGenerationJobs.size > 0) {
    throw new RemoteProviderError("Generation already in progress", {
      publicMessage: "Another voice generation is already running. Please wait for it to finish first."
    });
  }

  let effectiveInput = { ...input };
  if (input.voiceProfileId) {
    const saved = await getVoiceProfile(input.voiceProfileId);
    effectiveInput = {
      ...effectiveInput,
      referenceAudio: effectiveInput.referenceAudio || saved.referenceAudio,
      referenceText: effectiveInput.referenceText || saved.profile.referenceText,
      referenceQualityReport: effectiveInput.referenceQualityReport || saved.profile.qualityReport
    };
  }

  const spokenScript = stripInlineEmotionTags(effectiveInput.script);
  const isBurmeseScript = detectScriptLanguage(spokenScript).code === "my";

  if (isBurmeseScript && effectiveInput.referenceQualityReport?.status === "block") {
    throw new RemoteProviderError("Blocked reference audio", {
      publicMessage: "Reference audio quality is blocked. Upload a cleaner voice sample."
    });
  }

  const originalScript = effectiveInput.script;
  let normalizedScriptForProject: string | undefined;
  let normalizationChanges = 0;
  if (isBurmeseScript) {
    const lexicon = await readBurmeseLexicon();
    const normalized = normalizeBurmeseScript(effectiveInput.script, lexicon.entries, lexicon.revision);
    if (
      !effectiveInput.normalizationApproved ||
      effectiveInput.lexiconRevision !== lexicon.revision ||
      effectiveInput.approvedNormalizedScript !== normalized.normalizedScript
    ) {
      throw new RemoteProviderError("Burmese normalization approval required", {
        publicMessage: "Burmese pronunciation preview changed. Review and approve it before generation."
      });
    }
    normalizationChanges = normalized.changes.length;
    normalizedScriptForProject = normalized.normalizedScript;
    effectiveInput = { ...effectiveInput, script: normalized.normalizedScript };
  }

  const preflight = preflightProvider(effectiveInput);
  if (!preflight.ok) {
    throw new ProviderPreflightError(preflight);
  }

  const jobId = createJobId();
  const scriptId = `script_${idStamp()}`;
  const createdAt = localIsoString();
  const projectTitle = effectiveInput.title?.trim() || "Untitled";
  const { folderName, projectDir } = await allocateProjectDir(jobId, projectTitle, createdAt);
  const baseJob = {
    id: jobId,
    scriptId,
    title: projectTitle,
    projectFolder: folderName,
    provider: effectiveInput.provider,
    format: effectiveInput.format,
    speed: effectiveInput.speed,
    emotion: effectiveInput.emotion,
    styleIntensity: effectiveInput.styleIntensity,
    cloneMode: effectiveInput.cloneMode,
    cloneStrength: effectiveInput.cloneStrength,
    inferenceTimesteps: effectiveInput.inferenceTimesteps,
    denoiseReference: effectiveInput.denoiseReference,
    normalizeText: effectiveInput.normalizeText,
    voiceDescription: effectiveInput.voiceDescription,
    loudnessTarget: effectiveInput.loudnessTarget ?? "youtube",
    voiceProfileId: effectiveInput.voiceProfileId,
    lexiconRevision: effectiveInput.lexiconRevision,
    normalizationChanges,
    referenceQualityScore: effectiveInput.referenceQualityReport?.score,
    referenceTranscriptUsed: false,
    createdAt
  };

  void pruneStaleCheckpoints(7).catch(() => undefined);
  activeGenerationJobs.add(jobId);

  try {
    await saveJob({
      ...baseJob,
      status: "generating",
      completedChunks: 0,
      totalChunks: 0,
      progressMessage: "Preparing audio generation.",
      content: "Generation is in progress."
    });
    await saveProjectScriptFile(projectDir, {
      title: projectTitle,
      originalScript,
      normalizedScript: normalizedScriptForProject,
      createdAt
    });
  } catch (error) {
    activeGenerationJobs.delete(jobId);
    throw error;
  }

  void runGeneration({
    baseJob,
    effectiveInput,
    scriptId,
    title: projectTitle
  }).catch(() => undefined);

  return {
    jobId,
    scriptId,
    status: "generating",
    provider: effectiveInput.provider,
    format: effectiveInput.format,
    createdAt
  };
}