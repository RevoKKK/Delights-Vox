import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  checkpointsDir,
  dataDir,
  draftsDir,
  ensureDataDirs,
  lexiconDir,
  logsDir,
  profilesDir,
  projectsDir,
  scriptsDir,
  sharedDir
} from "@/lib/file-utils";
import { listJobs } from "@/lib/storage/job-store";

export const runtime = "nodejs";

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

async function computeDirStats(dirPath: string): Promise<{ bytes: number; files: number; latestMs: number }> {
  let bytes = 0;
  let files = 0;
  let latestMs = 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = await computeDirStats(fullPath);
        bytes += sub.bytes;
        files += sub.files;
        if (sub.latestMs > latestMs) latestMs = sub.latestMs;
      } else if (entry.isFile() && !entry.name.startsWith(".")) {
        const stat = await fs.stat(fullPath).catch(() => null);
        if (stat) {
          bytes += stat.size;
          files += 1;
          if (stat.mtimeMs > latestMs) latestMs = stat.mtimeMs;
        }
      }
    }
  } catch {
    // Directory may not exist yet
  }
  return { bytes, files, latestMs };
}

export async function GET() {
  await ensureDataDirs();

  const jobs = await listJobs(100);
  const projects = await Promise.all(
    jobs.map(async (job) => {
      const folder = job.projectFolder || "";
      const fullPath = folder ? path.join(projectsDir, folder) : "";
      const stats = fullPath ? await computeDirStats(fullPath) : { bytes: 0, files: 0, latestMs: 0 };
      return {
        jobId: job.id,
        title: job.title,
        folder,
        status: job.status,
        audioFile: job.audioFile,
        createdAt: job.createdAt,
        totalBytes: stats.bytes,
        totalSizeLabel: formatBytes(stats.bytes),
        fileCount: stats.files
      };
    })
  );

  const sharedDefs = [
    { id: "profiles", label: "Voice Profiles", description: "Saved reference voices & metadata", dir: profilesDir },
    { id: "lexicon", label: "Burmese Lexicon", description: "Shared pronunciation dictionary", dir: lexiconDir },
    { id: "scripts", label: "Script Library", description: "Saved drafts from the Script tab", dir: scriptsDir },
    { id: "checkpoints", label: "Resume Cache", description: "Temporary segments for resuming stopped runs", dir: checkpointsDir },
    { id: "drafts", label: "Draft State", description: "Active rewrite-to-voiceover handoff", dir: draftsDir },
    { id: "logs", label: "System Logs", description: "App-level server & diagnostics log", dir: logsDir }
  ];

  const shared = await Promise.all(
    sharedDefs.map(async (def) => {
      const stats = await computeDirStats(def.dir);
      return {
        id: def.id,
        label: def.label,
        description: def.description,
        path: def.dir,
        fileCount: stats.files,
        totalBytes: stats.bytes,
        totalSizeLabel: formatBytes(stats.bytes)
      };
    })
  );

  const projectsBytes = projects.reduce((sum, item) => sum + item.totalBytes, 0);
  const sharedBytes = shared.reduce((sum, item) => sum + item.totalBytes, 0);
  const checkpointsItem = shared.find((item) => item.id === "checkpoints");

  return NextResponse.json({
    root: dataDir,
    projectsRoot: projectsDir,
    sharedRoot: sharedDir,
    projectCount: projects.length,
    projectsBytes,
    projectsSizeLabel: formatBytes(projectsBytes),
    sharedBytes,
    sharedSizeLabel: formatBytes(sharedBytes),
    totalBytes: projectsBytes + sharedBytes,
    totalSizeLabel: formatBytes(projectsBytes + sharedBytes),
    checkpointsBytes: checkpointsItem?.totalBytes ?? 0,
    checkpointsSizeLabel: checkpointsItem?.totalSizeLabel ?? "0 B",
    projects: projects.slice(0, 20),
    shared,
    updatedAt: new Date().toISOString()
  });
}

export async function DELETE() {
  await ensureDataDirs();
  let removed = 0;
  try {
    const entries = await fs.readdir(checkpointsDir, { withFileTypes: true });
    for (const entry of entries) {
      await fs.rm(path.join(checkpointsDir, entry.name), { recursive: true, force: true });
      removed += 1;
    }
  } catch {
    // Ignore if already empty
  }
  return NextResponse.json({ ok: true, removed });
}
