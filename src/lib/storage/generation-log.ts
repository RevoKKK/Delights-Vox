import fs from "node:fs/promises";
import path from "node:path";
import { ensureDataDirs, logsDir } from "../file-utils";

const generationLogPath = path.join(logsDir, "generation.log");
const rotatedLogPath = path.join(logsDir, "generation.prev.log");
const MAX_LOG_BYTES = 5 * 1024 * 1024;
let appendsSinceCheck = 25;

async function rotateLogIfNeeded() {
  appendsSinceCheck += 1;
  if (appendsSinceCheck < 25) return;
  appendsSinceCheck = 0;

  try {
    const stat = await fs.stat(generationLogPath);
    if (stat.size >= MAX_LOG_BYTES) {
      await fs.rm(rotatedLogPath, { force: true }).catch(() => undefined);
      await fs.rename(generationLogPath, rotatedLogPath);
    }
  } catch {
    // Log file not created yet or rotation skipped
  }
}

export async function appendGenerationLog(event: string, details: Record<string, string | number | boolean | undefined> = {}) {
  await ensureDataDirs();
  await rotateLogIfNeeded();
  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    event,
    ...details
  });
  await fs.appendFile(generationLogPath, `${entry}\n`, "utf8");
}
