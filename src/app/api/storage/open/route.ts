import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { dataDir, ensureDataDirs } from "@/lib/file-utils";

export const runtime = "nodejs";

const ALLOWED_FOLDERS: Record<string, string> = {
  data: dataDir,
  scripts: path.join(dataDir, "scripts"),
  jobs: path.join(dataDir, "jobs"),
  outputs: path.join(dataDir, "outputs"),
  profiles: path.join(dataDir, "profiles"),
  reviews: path.join(dataDir, "reviews"),
  memory: path.join(dataDir, "memory")
};

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { folderId?: string };
    const folderPath = body.folderId ? ALLOWED_FOLDERS[body.folderId] : undefined;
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