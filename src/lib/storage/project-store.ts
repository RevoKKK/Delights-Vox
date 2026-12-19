import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  atomicWriteFile,
  ensureDataDirs,
  formatLocalDatePrefix,
  projectsDir,
  safePathInside,
  sanitizeProjectSegment,
  wordCount
} from "../file-utils";
import { parseMarkdown, serializeMarkdown } from "../script/markdown-utils";

export const JOB_ID_REGEX = /^job_[a-zA-Z0-9_-]+$/;

const globalCache = globalThis as typeof globalThis & {
  __delightsProjectDirCache?: Map<string, string>;
};

const projectDirCache =
  globalCache.__delightsProjectDirCache ??
  (globalCache.__delightsProjectDirCache = new Map<string, string>());

export function getProjectStudioDir(projectDirPath: string) {
  return path.join(projectDirPath, "_studio");
}

export function getProjectJobFile(projectDirPath: string) {
  return path.join(getProjectStudioDir(projectDirPath), "job.md");
}

export function getProjectChunksDirPath(projectDirPath: string) {
  return path.join(getProjectStudioDir(projectDirPath), "chunks");
}

export function getProjectReviewFile(projectDirPath: string) {
  return path.join(getProjectStudioDir(projectDirPath), "review.json");
}

export function getProjectLogFile(projectDirPath: string) {
  return path.join(getProjectStudioDir(projectDirPath), "generation.log");
}

export function buildProjectAudioFilename(title: string) {
  return `${sanitizeProjectSegment(title, "Untitled")}.wav`;
}

export function registerProjectDir(jobId: string, folderName: string) {
  if (JOB_ID_REGEX.test(jobId) && folderName) {
    projectDirCache.set(jobId, folderName);
  }
}

export function unregisterProjectDir(jobId: string) {
  projectDirCache.delete(jobId);
}

function readJobIdFromFileSync(jobFilePath: string): string | null {
  try {
    const raw = fsSync.readFileSync(jobFilePath, "utf8");
    const match = raw.match(/^id:\s*"?([^"\r\n]+)"?\s*$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

export function findProjectDirSync(jobId: string): string | null {
  if (!JOB_ID_REGEX.test(jobId)) return null;

  const cachedFolder = projectDirCache.get(jobId);
  if (cachedFolder) {
    const cachedPath = path.join(projectsDir, cachedFolder);
    if (fsSync.existsSync(getProjectStudioDir(cachedPath))) {
      return cachedPath;
    }
    projectDirCache.delete(jobId);
  }

  let entries: fsSync.Dirent[];
  try {
    entries = fsSync.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }

  let matchedPath: string | null = null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidatePath = path.join(projectsDir, entry.name);
    const foundId = readJobIdFromFileSync(getProjectJobFile(candidatePath));
    if (foundId) {
      projectDirCache.set(foundId, entry.name);
      if (foundId === jobId) {
        matchedPath = candidatePath;
      }
    }
  }

  return matchedPath;
}

async function resolveUniqueFolderName(baseName: string, excludeFolderName?: string): Promise<string> {
  await fs.mkdir(projectsDir, { recursive: true });
  const entries = await fs.readdir(projectsDir, { withFileTypes: true });
  const existing = new Set(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name.toLocaleLowerCase())
  );
  if (excludeFolderName) {
    existing.delete(excludeFolderName.toLocaleLowerCase());
  }

  if (!existing.has(baseName.toLocaleLowerCase())) {
    return baseName;
  }

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${baseName} (${suffix})`;
    if (!existing.has(candidate.toLocaleLowerCase())) {
      return candidate;
    }
  }
  return `${baseName} (${Date.now()})`;
}

export async function allocateProjectDir(
  jobId: string,
  title: string,
  createdAt?: string
): Promise<{ folderName: string; projectDir: string }> {
  await ensureDataDirs();
  const existing = findProjectDirSync(jobId);
  if (existing) {
    return { folderName: path.basename(existing), projectDir: existing };
  }

  const datePrefix = formatLocalDatePrefix(createdAt);
  const baseName = `${datePrefix}_${sanitizeProjectSegment(title, "Untitled")}`;
  const folderName = await resolveUniqueFolderName(baseName);
  const projectDir = safePathInside(projectsDir, folderName);

  await fs.mkdir(getProjectStudioDir(projectDir), { recursive: true });
  registerProjectDir(jobId, folderName);

  return { folderName, projectDir };
}

export async function saveProjectScriptFile(
  projectDir: string,
  input: {
    title: string;
    originalScript: string;
    normalizedScript?: string;
    createdAt: string;
  }
) {
  const cleanTitle = input.title.trim() || "Untitled";
  const body =
    input.normalizedScript && input.normalizedScript.trim() !== input.originalScript.trim()
      ? `${input.originalScript.trim()}\n\n---\n\n## Normalized Pronunciation Script\n\n${input.normalizedScript.trim()}`
      : input.originalScript.trim();

  const markdown = serializeMarkdown(
    {
      title: cleanTitle,
      createdAt: input.createdAt,
      characterCount: input.originalScript.length,
      wordCount: wordCount(input.originalScript)
    },
    body
  );

  await atomicWriteFile(path.join(projectDir, "script.md"), markdown);
}

export async function readProjectOriginalScript(projectDir: string): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(projectDir, "script.md"), "utf8");
    const parsed = parseMarkdown(raw);
    const marker = "\n\n---\n\n## Normalized Pronunciation Script";
    const idx = parsed.body.indexOf(marker);
    return (idx >= 0 ? parsed.body.slice(0, idx) : parsed.body).trim();
  } catch {
    return "";
  }
}

export async function renameProjectForJob(
  jobId: string,
  oldProjectDir: string,
  nextTitle: string,
  currentAudioFile?: string,
  createdAt?: string
): Promise<{ projectDir: string; folderName: string; audioFile?: string }> {
  const oldFolderName = path.basename(oldProjectDir);
  const dateMatch = oldFolderName.match(/^(\d{4}-\d{2}-\d{2})_/);
  const datePrefix = dateMatch ? dateMatch[1] : formatLocalDatePrefix(createdAt);

  let nextAudioFile = currentAudioFile;

  // 1. Rename mastered WAV inside project folder if present
  if (currentAudioFile) {
    const ext = path.extname(currentAudioFile) || ".wav";
    const desiredAudioFile = `${sanitizeProjectSegment(nextTitle, "Untitled")}${ext}`;
    if (desiredAudioFile !== currentAudioFile) {
      try {
        const oldAudioPath = safePathInside(oldProjectDir, currentAudioFile);
        const newAudioPath = safePathInside(oldProjectDir, desiredAudioFile);
        await fs.access(oldAudioPath);
        await fs.rename(oldAudioPath, newAudioPath);
        nextAudioFile = desiredAudioFile;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
          // Keep original filename if locked on Windows, do not lose the job
          nextAudioFile = currentAudioFile;
        }
      }
    }
  }

  // 2. Update chunks/manifest.json audioFile if chunk studio manifest exists
  if (nextAudioFile && nextAudioFile !== currentAudioFile) {
    const manifestPath = path.join(getProjectChunksDirPath(oldProjectDir), "manifest.json");
    try {
      const raw = await fs.readFile(manifestPath, "utf8");
      const parsed = JSON.parse(raw) as { audioFile?: string; updatedAt?: string };
      parsed.audioFile = nextAudioFile;
      parsed.updatedAt = new Date().toISOString();
      await atomicWriteFile(manifestPath, JSON.stringify(parsed, null, 2));
    } catch {
      // Manifest may not exist
    }
  }

  // 3. Update script.md title frontmatter if present
  const scriptPath = path.join(oldProjectDir, "script.md");
  try {
    const rawScript = await fs.readFile(scriptPath, "utf8");
    const updatedScript = rawScript.replace(/^title:.*$/m, `title: ${JSON.stringify(nextTitle.trim())}`);
    if (updatedScript !== rawScript) {
      await atomicWriteFile(scriptPath, updatedScript);
    }
  } catch {
    // script.md may not exist
  }

  // 4. Rename project folder YYYY-MM-DD_<NewTitle>
  const desiredBase = `${datePrefix}_${sanitizeProjectSegment(nextTitle, "Untitled")}`;
  const targetFolderName =
    desiredBase.toLocaleLowerCase() === oldFolderName.toLocaleLowerCase()
      ? oldFolderName
      : await resolveUniqueFolderName(desiredBase, oldFolderName);

  let finalProjectDir = oldProjectDir;
  let finalFolderName = oldFolderName;

  if (targetFolderName !== oldFolderName) {
    const nextProjectDir = safePathInside(projectsDir, targetFolderName);
    await fs.rename(oldProjectDir, nextProjectDir);
    finalProjectDir = nextProjectDir;
    finalFolderName = targetFolderName;
  }

  registerProjectDir(jobId, finalFolderName);
  return {
    projectDir: finalProjectDir,
    folderName: finalFolderName,
    audioFile: nextAudioFile
  };
}

export async function findAudioFileAcrossProjects(filename: string): Promise<string | null> {
  try {
    const entries = await fs.readdir(projectsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const projectDir = path.join(projectsDir, entry.name);
      try {
        const direct = safePathInside(projectDir, filename);
        await fs.access(direct);
        return direct;
      } catch {
        // Try _studio/raw.wav
      }
      try {
        const studioPath = safePathInside(getProjectStudioDir(projectDir), filename);
        await fs.access(studioPath);
        return studioPath;
      } catch {
        // Continue scanning
      }
    }
  } catch {
    // projectsDir does not exist yet
  }
  return null;
}
