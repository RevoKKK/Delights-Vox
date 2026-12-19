import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteFile, ensureDataDirs, idStamp, localIsoString, projectsDir } from "../file-utils";
import { parseMarkdown, serializeMarkdown, toNumber } from "../script/markdown-utils";
import type { JobRecord, LoudnessTarget, OutputFormat, VoiceEmotion } from "../types";
import { readListeningReview } from "./listening-review-store";
import {
  allocateProjectDir,
  findProjectDirSync,
  getProjectJobFile,
  JOB_ID_REGEX,
  registerProjectDir,
  renameProjectForJob,
  unregisterProjectDir
} from "./project-store";

export function createJobId() {
  return `job_${idStamp()}`;
}

export async function saveJob(record: Omit<JobRecord, "createdAt"> & { createdAt?: string }) {
  await ensureDataDirs();
  const createdAt = record.createdAt || localIsoString();
  const { folderName, projectDir } = await allocateProjectDir(record.id, record.title, createdAt);

  const job: JobRecord = {
    ...record,
    createdAt,
    projectFolder: folderName
  };

  const markdown = serializeMarkdown(
    {
      id: job.id,
      scriptId: job.scriptId,
      title: job.title,
      projectFolder: folderName,
      provider: job.provider,
      format: job.format,
      speed: job.speed,
      emotion: job.emotion,
      styleIntensity: job.styleIntensity,
      cloneMode: job.cloneMode,
      cloneStrength: job.cloneStrength,
      inferenceTimesteps: job.inferenceTimesteps,
      denoiseReference: job.denoiseReference,
      normalizeText: job.normalizeText,
      voiceDescription: job.voiceDescription,
      loudnessTarget: job.loudnessTarget,
      status: job.status,
      audioFile: job.audioFile,
      rawAudioFile: job.rawAudioFile,
      error: job.error,
      completedChunks: job.completedChunks,
      totalChunks: job.totalChunks,
      progressMessage: job.progressMessage,
      voiceProfileId: job.voiceProfileId,
      lexiconRevision: job.lexiconRevision,
      normalizationChanges: job.normalizationChanges,
      referenceQualityScore: job.referenceQualityScore,
      referenceTranscriptUsed: job.referenceTranscriptUsed,
      createdAt: job.createdAt
    },
    job.content
  );

  await atomicWriteFile(getProjectJobFile(projectDir), markdown);
  return job;
}

function jobFromMarkdown(content: string, fallbackId = "", projectFolder?: string): JobRecord {
  const parsed = parseMarkdown(content);
  return {
    id: parsed.frontmatter.id || fallbackId,
    scriptId: parsed.frontmatter.scriptId || "",
    title: parsed.frontmatter.title || "Untitled",
    projectFolder: projectFolder || parsed.frontmatter.projectFolder,
    provider: parsed.frontmatter.provider || "unknown",
    format: (parsed.frontmatter.format || "wav") as OutputFormat,
    speed: toNumber(parsed.frontmatter.speed, 1),
    emotion: (parsed.frontmatter.emotion || "neutral") as VoiceEmotion,
    loudnessTarget:
      parsed.frontmatter.loudnessTarget === "youtube" ||
      parsed.frontmatter.loudnessTarget === "podcast" ||
      parsed.frontmatter.loudnessTarget === "raw"
        ? (parsed.frontmatter.loudnessTarget as LoudnessTarget)
        : undefined,
    status:
      parsed.frontmatter.status === "failed"
        ? "failed"
        : parsed.frontmatter.status === "generating"
          ? "generating"
          : "completed",
    audioFile: parsed.frontmatter.audioFile,
    rawAudioFile: parsed.frontmatter.rawAudioFile,
    error: parsed.frontmatter.error,
    completedChunks: toNumber(parsed.frontmatter.completedChunks, 0),
    totalChunks: toNumber(parsed.frontmatter.totalChunks, 0),
    progressMessage: parsed.frontmatter.progressMessage,
    voiceProfileId: parsed.frontmatter.voiceProfileId,
    lexiconRevision: parsed.frontmatter.lexiconRevision,
    normalizationChanges: toNumber(parsed.frontmatter.normalizationChanges, 0),
    referenceQualityScore: toNumber(parsed.frontmatter.referenceQualityScore, 0),
    referenceTranscriptUsed: parsed.frontmatter.referenceTranscriptUsed === "true",
    createdAt: parsed.frontmatter.createdAt || "",
    content: parsed.body
  } satisfies JobRecord;
}

export async function getJob(jobId: string): Promise<JobRecord | undefined> {
  if (!JOB_ID_REGEX.test(jobId)) return undefined;
  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) return undefined;

  try {
    const content = await fs.readFile(getProjectJobFile(projectDir), "utf8");
    const job = jobFromMarkdown(content, jobId, path.basename(projectDir));
    return { ...job, review: await readListeningReview(job.id) };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function renameJob(jobId: string, nextTitle: string): Promise<JobRecord> {
  await ensureDataDirs();
  if (!JOB_ID_REGEX.test(jobId)) {
    throw new Error("Invalid job id");
  }
  const cleanTitle = nextTitle.trim();
  if (!cleanTitle || cleanTitle.length > 100) {
    throw new Error("Title must be between 1 and 100 characters");
  }
  const existing = await getJob(jobId);
  const projectDir = findProjectDirSync(jobId);
  if (!existing || !projectDir) {
    const err = new Error("History item not found") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }

  const renamed = await renameProjectForJob(
    jobId,
    projectDir,
    cleanTitle,
    existing.audioFile,
    existing.createdAt
  );

  return saveJob({
    ...existing,
    title: cleanTitle,
    projectFolder: renamed.folderName,
    audioFile: renamed.audioFile
  });
}

export async function listJobs(limit = 100) {
  await ensureDataDirs();
  const entries = await fs.readdir(projectsDir, { withFileTypes: true });
  const loaded: JobRecord[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const projectDir = path.join(projectsDir, entry.name);
    try {
      const content = await fs.readFile(getProjectJobFile(projectDir), "utf8");
      const job = jobFromMarkdown(content, "", entry.name);
      if (job.id) {
        registerProjectDir(job.id, entry.name);
        loaded.push(job);
      }
    } catch {
      // Ignore non-job folders inside data/projects
    }
  }

  const sorted = loaded
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);

  return Promise.all(sorted.map(async (job) => ({ ...job, review: await readListeningReview(job.id) })));
}

export async function deleteJob(jobId: string) {
  await ensureDataDirs();

  if (!JOB_ID_REGEX.test(jobId)) {
    throw new Error("Invalid job id");
  }

  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) {
    const err = new Error("History item not found") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }

  let audioFile: string | undefined;
  try {
    const markdown = await fs.readFile(getProjectJobFile(projectDir), "utf8");
    audioFile = parseMarkdown(markdown).frontmatter.audioFile;
  } catch {
    // Proceed with deleting project directory
  }

  await fs.rm(projectDir, { recursive: true, force: true });
  unregisterProjectDir(jobId);

  return {
    jobId,
    audioFile,
    audioDeleted: Boolean(audioFile),
    projectFolder: path.basename(projectDir)
  };
}
