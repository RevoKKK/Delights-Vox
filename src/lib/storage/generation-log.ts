import fs from "node:fs/promises";
import path from "node:path";
import { ensureDataDirs, logsDir } from "../file-utils";
import { findProjectDirSync, getProjectLogFile } from "./project-store";

const appLogPath = path.join(logsDir, "app.log");
const rotatedAppLogPath = path.join(logsDir, "app.prev.log");
const MAX_LOG_BYTES = 5 * 1024 * 1024;
let appendsSinceCheck = 25;

async function rotateAppLogIfNeeded() {
  appendsSinceCheck += 1;
  if (appendsSinceCheck < 25) return;
  appendsSinceCheck = 0;

  try {
    const stat = await fs.stat(appLogPath);
    if (stat.size >= MAX_LOG_BYTES) {
      await fs.rm(rotatedAppLogPath, { force: true }).catch(() => undefined);
      await fs.rename(appLogPath, rotatedAppLogPath);
    }
  } catch {
    // Log file not created yet
  }
}

export async function appendGenerationLog(
  event: string,
  details: Record<string, string | number | boolean | undefined> = {}
) {
  await ensureDataDirs();
  const entry = `${JSON.stringify({
    timestamp: new Date().toISOString(),
    event,
    ...details
  })}\n`;

  const jobId = typeof details.jobId === "string" ? details.jobId : undefined;
  const projectDir = jobId ? findProjectDirSync(jobId) : null;

  if (projectDir) {
    const logPath = getProjectLogFile(projectDir);
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.appendFile(logPath, entry, "utf8");
    return;
  }

  await rotateAppLogIfNeeded();
  await fs.appendFile(appLogPath, entry, "utf8");
}
