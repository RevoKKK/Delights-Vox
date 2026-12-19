import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import {
  checkpointsDir,
  dataDir,
  draftsDir,
  ensureDataDirs,
  lexiconDir,
  logsDir,
  profilesDir,
  projectsDir,
  safePathInside,
  scriptsDir,
  sharedDir
} from "@/lib/file-utils";
import { findProjectDirSync } from "@/lib/storage/project-store";

export const runtime = "nodejs";

const ALLOWED_FOLDERS: Record<string, string> = {
  data: dataDir,
  projects: projectsDir,
  shared: sharedDir,
  scripts: scriptsDir,
  profiles: profilesDir,
  lexicon: lexiconDir,
  drafts: draftsDir,
  logs: logsDir,
  checkpoints: checkpointsDir
};

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      folderId?: string;
      jobId?: string;
      projectFolder?: string;
    };

    let folderPath: string | undefined;

    if (body.jobId) {
      const found = findProjectDirSync(body.jobId);
      if (!found) {
        return NextResponse.json({ ok: false, error: "Project folder not found." }, { status: 404 });
      }
      folderPath = found;
    } else if (body.projectFolder) {
      try {
        folderPath = safePathInside(projectsDir, body.projectFolder);
      } catch {
        return NextResponse.json({ ok: false, error: "Invalid project folder." }, { status: 400 });
      }
    } else if (body.folderId) {
      folderPath = ALLOWED_FOLDERS[body.folderId];
    }

    if (!folderPath) {
      return NextResponse.json({ ok: false, error: "Unknown local folder." }, { status: 400 });
    }

    await ensureDataDirs();
    await fs.mkdir(folderPath, { recursive: true });

    const command =
      process.platform === "win32"
        ? "explorer.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";

    const child = spawn(command, [folderPath], { detached: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();

    return NextResponse.json({ ok: true, path: folderPath });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Could not open folder." },
      { status: 500 }
    );
  }
}
