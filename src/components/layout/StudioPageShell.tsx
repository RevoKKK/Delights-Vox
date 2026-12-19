"use client";

import { AlertCircle, CheckCircle2, Cloud, Cpu, Loader2, Play, Power, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { AppHeader } from "@/components/layout/AppHeader";
import { useEngineStatus } from "@/components/layout/EngineStatusProvider";

interface StudioPageShellProps {
  activeTab?: "script" | "voiceover" | "history";
  badge?: string;
  title: string;
  description: string;
  aside?: ReactNode;
  children: ReactNode;
}

function formatElapsed(seconds: number) {
  const mins = Math.floor(seconds / 60);
  const secs = String(seconds % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

/**
 * Mounted once in src/app/layout.tsx so the Sidebar and Engine Status Banner stay alive
 * across page switches with zero status flicker or duplicate Hugging Face pings.
 */
export function StudioAppFrame({ children }: { children: ReactNode }) {
  const {
    engineStatus,
    localStatus,
    providerHealthLoading,
    startingLocal,
    showReadyFlash,
    elapsedSec,
    refreshEngine,
    startLocalEngine
  } = useEngineStatus();

  const showBanner = engineStatus.phase !== "ready" || showReadyFlash;
  const isLocalStandby = engineStatus.phase === "offline" && engineStatus.backend === "local";

  return (
    <div className="flex min-h-screen w-full flex-col overflow-x-clip lg:flex-row">
      <AppHeader />

      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1380px] px-4 py-6 sm:px-6 lg:px-9 lg:py-7">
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
                    {isLocalStandby && localStatus.configured && (
                      <button
                        type="button"
                        disabled={startingLocal}
                        onClick={() => void startLocalEngine()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-studio-accent px-3.5 py-1.5 text-xs font-semibold text-studio-accentContrast transition hover:bg-studio-accentHover disabled:opacity-50"
                      >
                        <Play size={12} fill="currentColor" />
                        {startingLocal ? "Starting..." : "Start Local Engine"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={providerHealthLoading}
                      onClick={() => void refreshEngine(true)}
                      className="studio-soft-chip-bg inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold text-studio-text transition hover:border-studio-accent/60 disabled:opacity-50"
                    >
                      <RefreshCw size={12} className={providerHealthLoading ? "animate-spin" : ""} />
                      {isLocalStandby ? "Refresh" : "Retry"}
                    </button>
                  </div>
                )}
              </div>

              {(engineStatus.phase === "loading" || engineStatus.phase === "checking") && (
                <div className="h-[3px] w-full overflow-hidden bg-studio-border/60">
                  <div className="studio-indeterminate-bar h-full w-1/3 rounded-full bg-gradient-to-r from-studio-accent via-studio-secondary to-studio-accent" />
                </div>
              )}
            </div>
          )}

          {children}
        </div>
      </main>
    </div>
  );
}

export function StudioPageShell({ title, description, aside, children }: StudioPageShellProps) {
  return (
    <>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-studio-border/60 pb-5">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight text-studio-text sm:text-[1.7rem]">{title}</h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-studio-muted sm:text-sm">{description}</p>
        </div>
        {aside && <div className="shrink-0">{aside}</div>}
      </header>
      <div className="pb-10">{children}</div>
    </>
  );
}