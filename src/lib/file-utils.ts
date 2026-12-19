import path from "node:path";
import fs from "node:fs/promises";

// Local user data is runtime state, not a build input. Keep native launcher files
// (webview2-profile, window-state.ini) at data/ root and organize app data under
// data/projects/ and data/shared/.
export const dataDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "data");
export const projectsDir = path.join(dataDir, "projects");
export const sharedDir = path.join(dataDir, "shared");
export const scriptsDir = path.join(sharedDir, "scripts");
export const profilesDir = path.join(sharedDir, "profiles");
export const lexiconDir = path.join(sharedDir, "lexicon");
export const draftsDir = path.join(sharedDir, "drafts");
export const logsDir = path.join(sharedDir, "logs");
export const checkpointsDir = path.join(sharedDir, "checkpoints");
export const memoryFile = path.join(sharedDir, "memory", "MEMORY.md");
export const burmeseLexiconFile = path.join(lexiconDir, "burmese-lexicon.json");

const WINDOWS_RESERVED_NAME_REGEX = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export async function ensureDataDirs() {
  await Promise.all([
    fs.mkdir(projectsDir, { recursive: true }),
    fs.mkdir(scriptsDir, { recursive: true }),
    fs.mkdir(profilesDir, { recursive: true }),
    fs.mkdir(lexiconDir, { recursive: true }),
    fs.mkdir(draftsDir, { recursive: true }),
    fs.mkdir(logsDir, { recursive: true }),
    fs.mkdir(checkpointsDir, { recursive: true })
  ]);
}

export function sanitizeFilename(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_");
}

/**
 * Windows-safe project/file segment that preserves Burmese Unicode characters
 * while stripping illegal filesystem characters and reserved Windows device names.
 */
export function sanitizeProjectSegment(value: string, fallback = "Untitled") {
  const cleaned = value
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 80)
    .replace(/[.\s]+$/g, "");

  if (!cleaned) return fallback;
  if (WINDOWS_RESERVED_NAME_REGEX.test(cleaned)) return `${cleaned}_vox`;
  return cleaned;
}

export function safeJoin(baseDir: string, filename: string) {
  const safe = sanitizeFilename(filename);
  if (safe !== filename || safe.includes("..")) {
    throw new Error("Invalid filename");
  }

  const resolved = path.resolve(baseDir, safe);
  const base = path.resolve(baseDir);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error("Invalid file path");
  }

  return resolved;
}

/**
 * Unicode-safe path join that blocks path traversal while allowing Burmese filenames.
 */
export function safePathInside(baseDir: string, segment: string) {
  if (
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.includes("\0") ||
    segment.includes("..")
  ) {
    throw new Error("Invalid filename");
  }

  const resolved = path.resolve(baseDir, segment);
  const base = path.resolve(baseDir);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error("Invalid file path");
  }

  return resolved;
}

export function buildContentDisposition(type: "inline" | "attachment", filename: string) {
  const ext = path.extname(filename) || "";
  const stem = filename.slice(0, filename.length - ext.length);
  const asciiStem = stem.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "delights_vox";
  const asciiFallback = `${asciiStem}${ext.replace(/[^\x20-\x7E]/g, "")}`;
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function formatLocalDatePrefix(dateOrIso?: Date | string) {
  if (typeof dateOrIso === "string") {
    const match = dateOrIso.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  const date = dateOrIso instanceof Date ? dateOrIso : new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export async function readMarkdownFiles(dir: string) {
  await fs.mkdir(dir, { recursive: true });
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name);

  return Promise.all(
    files.map(async (filename) => ({
      filename,
      content: await fs.readFile(path.join(dir, filename), "utf8")
    }))
  );
}

export function wordCount(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const matches = trimmed.match(
    /[\u1000-\u1021](?!(?:\u1037?\u103A(?![\u103B-\u103E])|\u1039))|[\u1023-\u102A\u103F\u104C-\u104F]|[\u1040-\u1049]+(?:[.,][\u1040-\u1049]+)*|\d+(?:[.,]\d+)*|[A-Za-z]+(?:['’\-][A-Za-z0-9]+)*/g
  );
  return matches ? matches.length : 0;
}

export function localIsoString(date = new Date()) {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  const offsetHours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  const pad = (value: number) => String(value).padStart(2, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${offsetHours}:${minutes}`;
}

export function idStamp(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}_${Math.random().toString(36).slice(2, 7)}`;
}

export async function atomicWriteFile(filePath: string, data: string | Buffer) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  try {
    if (typeof data === "string") {
      await fs.writeFile(tempPath, data, "utf8");
    } else {
      await fs.writeFile(tempPath, data);
    }
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

let lastCheckpointPruneAt = 0;

export async function pruneStaleCheckpoints(maxAgeDays = 7): Promise<number> {
  const now = Date.now();
  if (now - lastCheckpointPruneAt < 60 * 60 * 1000) return 0;
  lastCheckpointPruneAt = now;

  const maxAgeMs = Math.max(1, maxAgeDays) * 24 * 60 * 60 * 1000;
  let removed = 0;

  try {
    const entries = await fs.readdir(checkpointsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(checkpointsDir, entry.name);
      try {
        const stat = await fs.stat(dirPath);
        if (now - stat.mtimeMs > maxAgeMs) {
          await fs.rm(dirPath, { recursive: true, force: true });
          removed += 1;
        }
      } catch {
        // Ignore individual entry stat/rm failures
      }
    }
  } catch {
    // Checkpoints directory does not exist yet
  }

  return removed;
}
