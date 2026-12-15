"use client";

import { AlertCircle, CheckCircle2, Cloud, Cpu, Loader2, Play, Power, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppHeader, type EngineUiStatus } from "./AppHeader";

interface StudioPageShellProps {
  activeTab: "script" | "voiceover" | "history" | "storage";
  badge: string;
  title: string;
  description: string;
  aside?: ReactNode;
  children: ReactNode;
}

interface LocalEngineResponse {
  configured?: boolean;
  running?: boolean;
  reachable?: boolean;
}

interface HealthResponse {
  ok?: boolean;
  status?: string;
  backend?: "local" | "huggingface-space";
  message?: string;
  baseUrl?: string;
  latencyMs?: number;
}

function formatElapsed(seconds: number) {
  const mins = Math.floor(seconds / 60);
  const secs = String(seconds % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

export function StudioPageShell({ activeTab, title, description, children }: StudioPageShellProps) {
  const [engineStatus, setEngineStatus] = useState<EngineUiStatus>({
    phase: "checking",
    backend: "local",
    label: "Checking engine...",
    detail: "Checking voice engine status..."
  });
  const [checking, setChecking] = useState(false);
  const [startingLocal, setStartingLocal] = useState(false);
  const [showReadyFlash, setShowReadyFlash] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [localConfigured, setLocalConfigured] = useState(true);
  const hadNonReadyRef = useRef(false);
  const readyFlashTimerRef = useRef<number | null>(null);

  const pollEngine = useCallback(async (manual = false) => {
    if (manual) setChecking(true);
    try {
      const [healthRes, localRes] = await Promise.all([
        fetch("/api/providers/voxcpm2/health", { cache: "no-store" }).catch(() => null),
        fetch("/api/voxcpm-local", { cache: "no-store" }).catch(() => null)
      ]);

      // Parse JSON even on non-200 responses so exact failure reasons (HTTP 404, 401, 503, timeout) are displayed
      const health: HealthResponse | null = healthRes
        ? ((await healthRes.json().catch(() => null)) as HealthResponse | null)
        : null;
      const local: LocalEngineResponse | null = localRes
        ? ((await localRes.json().catch(() => null)) as LocalEngineResponse | null)
        : null;

      if (typeof local?.configured === "boolean") {
        setLocalConfigured(local.configured);
      }

      const backend: "local" | "huggingface-space" =
        health?.backend === "huggingface-space" ? "huggingface-space" : "local";

      if (health?.ok) {
        if (hadNonReadyRef.current) {
          setShowReadyFlash(true);
          if (readyFlashTimerRef.current) window.clearTimeout(readyFlashTimerRef.current);
          readyFlashTimerRef.current = window.setTimeout(() => {
            setShowReadyFlash(false);
            hadNonReadyRef.current = false;
          }, 2600);
        }

        setEngineStatus({
          phase: "ready",
          backend,
          label: backend === "huggingface-space" ? "Online Engine Ready" : "Local Engine Ready",
          detail:
            backend === "huggingface-space"
              ? `Connected to Hugging Face VoxCPM2${health.latencyMs ? ` (${health.latencyMs}ms)` : ""}.`
              : `Local GPU VoxCPM2 connected${health.latencyMs ? ` (${health.latencyMs}ms)` : ""}.`
        });
        return;
      }

      hadNonReadyRef.current = true;

      if (backend === "local" && local?.running && !local?.reachable) {
        setEngineStatus({
          phase: "loading",
          backend: "local",
          label: "Loading VoxCPM2...",
          detail: "Starting local VoxCPM2 server and loading GPU model weights..."
        });
        return;
      }

      if (backend === "huggingface-space") {
        setEngineStatus({
          phase: "offline",
          backend: "huggingface-space",
          label: "Online Unavailable",
          detail: health?.message || "Could not connect to the Hugging Face VoxCPM2 endpoint."
        });
        return;
      }

      setEngineStatus({
        phase: "offline",
        backend: "local",
        label: "Local Engine Standby",
        detail: "Local GPU engine is stopped to save VRAM. Click Start Local Engine when ready to generate."
      });
    } catch {
      hadNonReadyRef.current = true;
      setEngineStatus({
        phase: "offline",
        backend: "local",
        label: "Local Engine Standby",
        detail: "Could not reach voice engine status route."
      });
    } finally {
      if (manual) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void pollEngine(false);

    const handleEngineChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ stopped?: boolean; starting?: boolean }>).detail;
      if (detail?.stopped) {
        hadNonReadyRef.current = true;
        setShowReadyFlash(false);
        setEngineStatus({
          phase: "offline",
          backend: "local",
          label: "Local Engine Standby",
          detail: "Local GPU engine stopped and VRAM released. Click Start Local Engine when ready."
        });
        return;
      }
      if (detail?.starting) {
        hadNonReadyRef.current = true;
        setEngineStatus({
          phase: "loading",
          backend: "local",
          label: "Loading VoxCPM2...",
          detail: "Starting local VoxCPM2 server and loading GPU model weights..."
        });
      }
      void pollEngine(false);
    };

    window.addEventListener("delights-engine-changed", handleEngineChanged);
    return () => {
      window.removeEventListener("delights-engine-changed", handleEngineChanged);
      if (readyFlashTimerRef.current) window.clearTimeout(readyFlashTimerRef.current);
    };
  }, [pollEngine]);

  // Poll fast only while actively loading; poll gently in standby or ready
  useEffect(() => {
    const intervalMs =
      engineStatus.phase === "loading" || engineStatus.phase === "checking"
        ? 2500
        : engineStatus.phase === "ready"
          ? 18000
          : 12000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void pollEngine(false);
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [engineStatus.phase, pollEngine]);

  // Elapsed timer while engine is loading GPU weights
  useEffect(() => {
    if (engineStatus.phase !== "loading" && engineStatus.phase !== "checking") {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [engineStatus.phase]);

  async function startLocalEngine() {
    if (startingLocal) return;
    setStartingLocal(true);
    hadNonReadyRef.current = true;
    setEngineStatus({
      phase: "loading",
      backend: "local",
      label: "Loading VoxCPM2...",
      detail: "Launching local VoxCPM2 server silently and loading GPU model weights..."
    });
    try {
      await fetch("/api/voxcpm-local", { method: "POST" });
      window.dispatchEvent(new CustomEvent("delights-engine-changed", { detail: { starting: true } }));
    } finally {
      setStartingLocal(false);
      void pollEngine(false);
    }
  }

  const showBanner = engineStatus.phase !== "ready" || showReadyFlash;
  const isLocalStandby = engineStatus.phase === "offline" && engineStatus.backend === "local";

  return (
    <div className="flex min-h-screen w-full flex-col lg:flex-row">
      <AppHeader
        activeTab={activeTab}
        engineStatus={engineStatus}
        checkingEngine={checking}
        onRefreshEngine={() => void pollEngine(true)}
      />

      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1380px] px-4 py-6 sm:px-6 lg:px-9 lg:py-7">
          {/* Live Engine Status Banner — Standby / Loading / Online Error / Auto-Hiding Ready */}
          {showBanner && (
            <div
              role="status"
              className={`mb-5 overflow-hidden rounded-2xl border transition-all ${
                engineStatus.phase === "ready"
                  ? "border-studio-accent/35 bg-studio-accent/12"
                  : isLocalStandby
                    ? "border-studio-border bg-studio-panel"
                    : engineStatus.phase === "offline"
                      ? "border-amber-500/35 bg-amber-500/10"
                      : "border-studio-accent/30 bg-studio-panel"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={`grid h-8 w-8 shrink-0 place-items-center rounded-xl ${
                      engineStatus.phase === "ready"
                        ? "bg-studio-accent/20 text-studio-accent"
                        : isLocalStandby
                          ? "bg-studio-panelSoft text-studio-muted"
                          : engineStatus.phase === "offline"
                            ? "bg-amber-500/20 text-amber-600 dark:text-amber-300"
                            : "bg-studio-accent/15 text-studio-accent"
                    }`}
                  >
                    {engineStatus.phase === "ready" ? (
                      <CheckCircle2 size={16} />
                    ) : isLocalStandby ? (
                      <Power size={15} />
                    ) : engineStatus.phase === "offline" ? (
                      <AlertCircle size={16} />
                    ) : (
                      <Loader2 size={16} className="animate-spin" />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-studio-text sm:text-sm">
                        {engineStatus.backend === "huggingface-space" ? <Cloud size={13} /> : <Cpu size={13} />}
                        {engineStatus.label}
                      </span>
                      {(engineStatus.phase === "loading" || engineStatus.phase === "checking") && (
                        <span className="rounded-full bg-studio-accent/15 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-studio-accent">
                          {formatElapsed(elapsedSec)}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-studio-muted">{engineStatus.detail}</p>
                  </div>
                </div>

                {engineStatus.phase !== "ready" && (
                  <div className="flex items-center gap-2">
                    {isLocalStandby && localConfigured && (
                      <button
                        type="button"
                        disabled={startingLocal}
                        onClick={() => void startLocalEngine()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-studio-accent px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-studio-accentHover disabled:opacity-50"
                      >
                        <Play size={12} fill="currentColor" />
                        {startingLocal ? "Starting..." : "Start Local Engine"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={checking}
                      onClick={() => void pollEngine(true)}
                      className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 disabled:opacity-50"
                    >
                      <RefreshCw size={12} className={checking ? "animate-spin" : ""} />
                      {isLocalStandby ? "Refresh" : "Retry"}
                    </button>
                  </div>
                )}
              </div>

              {(engineStatus.phase === "loading" || engineStatus.phase === "checking") && (
                <div className="h-[3px] w-full overflow-hidden bg-studio-border/60">
                  <div className="studio-indeterminate-bar h-full w-1/3 rounded-full bg-gradient-to-r from-[#06B6D4] via-[#00AEB7] to-[#06B6D4]" />
                </div>
              )}
            </div>
          )}

          <header className="mb-6 border-b border-studio-border/60 pb-5">
            <h1 className="text-2xl font-bold tracking-tight text-studio-text sm:text-[1.7rem]">{title}</h1>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-studio-muted sm:text-sm">{description}</p>
          </header>

          <div className="pb-10">{children}</div>
        </div>
      </main>
    </div>
  );
}