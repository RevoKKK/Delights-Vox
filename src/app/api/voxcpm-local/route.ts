import { NextResponse } from "next/server";
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { dataDir, ensureDataDirs, logsDir } from "@/lib/file-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LOCAL_PORT = Number(process.env.VOXCPM_PORT || "7860");
const LOCAL_HOST = "127.0.0.1";
const LOCAL_URL = `http://${LOCAL_HOST}:${LOCAL_PORT}`;
const pidFile = path.join(/*turbopackIgnore: true*/ dataDir, "voxcpm-local.pid");
const getProjectRoot = () => (globalThis as { process?: NodeJS.Process }).process?.cwd() ?? ".";
const projectRoot = getProjectRoot();
const serverDir = [projectRoot, "local-server"].join(path.sep);
const serverScriptPath = [serverDir, "server.py"].join(path.sep);
const winVenvPython = [serverDir, ".voxcpm-venv", "Scripts", "python.exe"].join(path.sep);
const unixVenvPython = [serverDir, ".voxcpm-venv", "bin", "python"].join(path.sep);
const bashLauncherPath = [projectRoot, "scripts", "voxcpm-local.sh"].join(path.sep);

async function fileExists(targetPath: string) {
  return fs.access(/*turbopackIgnore: true*/ targetPath).then(() => true).catch(() => false);
}

async function readPid() {
  try {
    const pid = Number((await fs.readFile(/*turbopackIgnore: true*/ pidFile, "utf8")).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isPortListening(port: number, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, LOCAL_HOST);
  });
}

async function probeEndpoint(pathname: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 900);
  try {
    const response = await fetch(`${LOCAL_URL}${pathname}`, {
      signal: controller.signal,
      cache: "no-store"
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function reachable() {
  // Fast TCP check avoids Windows localhost IPv6 timeout lag when the server is stopped
  if (!(await isPortListening(LOCAL_PORT))) return false;
  if (await probeEndpoint("/api/health")) return true;
  return probeEndpoint("/gradio_api/info");
}

function runHiddenCommand(command: string, args: string[], timeoutMs = 4000): Promise<string> {
  return new Promise((resolve) => {
    execFile(/*turbopackIgnore: true*/ command, /*turbopackIgnore: true*/ args, { windowsHide: true, timeout: timeoutMs }, (_err, stdout) => {
      resolve(stdout || "");
    });
  });
}

async function killProcessTree(pid: number) {
  if (process.platform === "win32") {
    await runHiddenCommand("taskkill", ["/pid", String(pid), "/t", "/f"]);
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

async function killPortListenersWindows(port: number) {
  const output = await runHiddenCommand("netstat", ["-ano", "-p", "TCP"]);
  const pids = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes(`:${port} `) && !line.includes(`:${port}\t`)) continue;
    if (!/LISTENING/i.test(line)) continue;
    const parts = line.trim().split(/\s+/);
    const pid = Number(parts[parts.length - 1]);
    if (Number.isInteger(pid) && pid > 0) {
      pids.add(pid);
    }
  }

  for (const pid of pids) {
    await killProcessTree(pid);
  }
}

async function resolveLaunchConfig() {
  const hasServerScript = await fileExists(serverScriptPath);

  if (process.platform === "win32") {
    if (hasServerScript && (await fileExists(winVenvPython))) {
      return {
        command: winVenvPython,
        args: [serverScriptPath],
        cwd: serverDir
      };
    }
    return null;
  }

  if (hasServerScript && (await fileExists(unixVenvPython))) {
    return {
      command: unixVenvPython,
      args: [serverScriptPath],
      cwd: serverDir
    };
  }

  if (await fileExists(bashLauncherPath)) {
    return {
      command: "bash",
      args: [bashLauncherPath],
      cwd: projectRoot
    };
  }

  return null;
}

export async function GET() {
  const [pid, launchConfig, isReachable] = await Promise.all([
    readPid(),
    resolveLaunchConfig(),
    reachable()
  ]);

  const pidAlive = pid ? isAlive(pid) : false;
  if (pid && !pidAlive && !isReachable) {
    await fs.rm(/*turbopackIgnore: true*/ pidFile, { force: true }).catch(() => undefined);
  }

  return NextResponse.json({
    configured: Boolean(launchConfig),
    running: pidAlive || isReachable,
    reachable: isReachable
  });
}

export async function POST() {
  const existingPid = await readPid();
  if (await reachable()) {
    return NextResponse.json({ started: true, alreadyRunning: true });
  }
  if (existingPid && isAlive(existingPid)) {
    return NextResponse.json({ started: true, alreadyRunning: true, loading: true, pid: existingPid });
  }

  const launchConfig = await resolveLaunchConfig();
  if (!launchConfig) {
    return NextResponse.json(
      {
        ok: false,
        error:
          process.platform === "win32"
            ? "Local Python virtualenv not found at local-server\\.voxcpm-venv\\Scripts\\python.exe."
            : "Local VoxCPM2 server launcher is missing."
      },
      { status: 500 }
    );
  }

  await ensureDataDirs();
  const logPath = path.join(/*turbopackIgnore: true*/ logsDir, "voxcpm-local.log");
  const MAX_LOG_BYTES = 5 * 1024 * 1024;
  let logOpenFlag: "a" | "w" = "a";
  try {
    const stat = await fs.stat(/*turbopackIgnore: true*/ logPath);
    if (stat.size > MAX_LOG_BYTES) {
      logOpenFlag = "w";
    }
  } catch {
    // Log file does not exist yet
  }
  const logFd = openSync(/*turbopackIgnore: true*/ logPath, logOpenFlag);

  try {
    // Keep detached=false on Windows so libuv applies CREATE_NO_WINDOW and never pops up a CMD window
    const child = spawn(/*turbopackIgnore: true*/ launchConfig.command, /*turbopackIgnore: true*/ launchConfig.args, {
      cwd: /*turbopackIgnore: true*/ launchConfig.cwd,
      detached: process.platform !== "win32",
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        VOXCPM_HOST: process.env.VOXCPM_HOST || "127.0.0.1"
      },
      stdio: ["ignore", logFd, logFd]
    });

    child.on("error", (error) => {
      console.error("[delights-local] failed to spawn local server:", error);
    });

    child.unref();
    if (child.pid) {
      await fs.writeFile(/*turbopackIgnore: true*/ pidFile, String(child.pid), "utf8");
    }

    return NextResponse.json({ started: true, pid: child.pid ?? null });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to start local server.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  } finally {
    closeSync(logFd);
  }
}

export async function DELETE() {
  const pid = await readPid();
  if (pid && isAlive(pid)) {
    await killProcessTree(pid);
  }

  if (process.platform === "win32" && (await isPortListening(LOCAL_PORT, 150))) {
    await killPortListenersWindows(LOCAL_PORT);
  }

  await fs.rm(/*turbopackIgnore: true*/ pidFile, { force: true }).catch(() => undefined);
  return NextResponse.json({ stopped: true });
}