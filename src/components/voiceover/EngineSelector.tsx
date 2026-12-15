"use client";

import { Cloud, Cpu, KeyRound, RefreshCw, Server } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_HF_SPACE_URL,
  DEFAULT_LOCAL_URL,
  isLocalEndpointUrl,
  useEngineStatus,
  type ProviderHealthStatus
} from "@/components/layout/EngineStatusProvider";
import { StatusDot, type StatusTone } from "@/components/ui/StatusDot";

const healthLabel: Record<ProviderHealthStatus, string> = {
  connected: "connected",
  timeout: "timeout",
  rate_limited: "rate limited",
  unavailable: "stopped",
  invalid_response: "invalid response"
};

const healthClassName: Record<ProviderHealthStatus, string> = {
  connected: "border-studio-accent/35 bg-studio-accent/15 text-studio-accent",
  timeout: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  rate_limited: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  unavailable: "border-studio-border bg-studio-panelSoft text-studio-muted",
  invalid_response: "border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-300"
};

const healthTone: Record<ProviderHealthStatus, { tone: StatusTone; pulse: boolean }> = {
  connected: { tone: "success", pulse: false },
  timeout: { tone: "warning", pulse: true },
  rate_limited: { tone: "warning", pulse: true },
  unavailable: { tone: "idle", pulse: false },
  invalid_response: { tone: "danger", pulse: false }
};

export function EngineSelector() {
  const {
    providerHealth,
    providerHealthLoading,
    localStatus,
    endpointSettings,
    endpointLoaded,
    startingLocal,
    stoppingLocal,
    endpointSaving,
    refreshEngine,
    refreshLocalStatus,
    startLocalEngine,
    useLocalEngine,
    stopLocalEngine,
    connectOnlineEngine,
    clearSavedHfToken
  } = useEngineStatus();

  const [selectedTab, setSelectedTab] = useState<"local" | "online">(endpointSettings.mode);
  const tabSyncedRef = useRef(false);
  const [onlineUrlInput, setOnlineUrlInput] = useState(endpointSettings.onlineUrl || DEFAULT_HF_SPACE_URL);
  const [hfTokenInput, setHfTokenInput] = useState("");
  const [endpointNote, setEndpointNote] = useState("");

  useEffect(() => {
    if (!endpointLoaded) return;
    setOnlineUrlInput((prev) =>
      prev === DEFAULT_HF_SPACE_URL && endpointSettings.onlineUrl ? endpointSettings.onlineUrl : prev
    );
    if (!tabSyncedRef.current) {
      setSelectedTab(endpointSettings.mode);
      tabSyncedRef.current = true;
    }
  }, [endpointLoaded, endpointSettings.mode, endpointSettings.onlineUrl]);

  async function handleStartOrUseLocal() {
    setEndpointNote("");
    const result =
      localStatus.reachable && endpointSettings.mode === "online"
        ? await useLocalEngine()
        : await startLocalEngine();
    setEndpointNote(result.message);
  }

  async function handleStopLocal() {
    setEndpointNote("Stopping local engine and freeing GPU VRAM...");
    const result = await stopLocalEngine();
    setEndpointNote(result.message);
  }

  async function handleConnectOnline() {
    setEndpointNote("");
    const result = await connectOnlineEngine({
      baseUrl: onlineUrlInput,
      hfToken: hfTokenInput.trim() || undefined
    });
    if (result.ok) setHfTokenInput("");
    setEndpointNote(result.message);
  }

  async function handleClearHfToken() {
    const result = await clearSavedHfToken(onlineUrlInput);
    setEndpointNote(result.message);
  }

  const isLocalActive = endpointSettings.mode === "local";
  const isOnlineActive = endpointSettings.mode === "online";
  const isLocalHealth = isLocalEndpointUrl(providerHealth?.baseUrl);

  const badgeText = providerHealthLoading
    ? "Checking..."
    : providerHealth
      ? isLocalHealth
        ? providerHealth.ok
          ? "Local connected"
          : localStatus.running
            ? "Local loading..."
            : "Local stopped"
        : `Online ${providerHealth.status === "unavailable" ? "unavailable" : healthLabel[providerHealth.status]}`
      : "Not checked";

  const badgeTone: { tone: StatusTone; pulse: boolean } = providerHealthLoading
    ? { tone: "warning", pulse: true }
    : isLocalHealth && !providerHealth?.ok && localStatus.running
      ? { tone: "warning", pulse: true }
      : providerHealth
        ? isLocalHealth
          ? healthTone[providerHealth.status]
          : providerHealth.status === "unavailable"
            ? { tone: "danger", pulse: false }
            : healthTone[providerHealth.status]
        : { tone: "idle", pulse: false };

  const badgeClass =
    isLocalHealth && !providerHealth?.ok && localStatus.running
      ? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
      : providerHealth
        ? !isLocalHealth && providerHealth.status === "unavailable"
          ? "border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-300"
          : healthClassName[providerHealth.status]
        : "border-studio-border bg-studio-panelSoft text-studio-muted";

  const localStartDisabled =
    startingLocal ||
    stoppingLocal ||
    endpointSaving ||
    (isLocalActive && (localStatus.reachable || localStatus.running)) ||
    (!isLocalActive && localStatus.running && !localStatus.reachable);

  return (
    <section className="grid gap-3 border-t border-studio-border/60 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-studio-text">
          <Server size={15} className="text-studio-accent" /> Delights Voice Engine
        </span>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-semibold ${badgeClass}`}>
            <StatusDot tone={badgeTone.tone} pulse={badgeTone.pulse} />
            {badgeText}
          </span>
          <button
            type="button"
            onClick={() => {
              void refreshEngine(true);
              void refreshLocalStatus();
            }}
            disabled={providerHealthLoading}
            className="studio-soft-chip-bg grid h-8 w-8 place-items-center rounded-lg border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text disabled:opacity-50"
            aria-label="Refresh Delights Voice backend health"
          >
            <RefreshCw size={14} className={providerHealthLoading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1 rounded-xl border border-studio-border bg-studio-panelSoft/80 p-1">
        <button
          type="button"
          onClick={() => setSelectedTab("local")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
            selectedTab === "local"
              ? "bg-studio-accent text-white shadow-sm"
              : "text-studio-muted hover:text-studio-text"
          }`}
        >
          <Cpu size={13} />
          <span>Local GPU</span>
          {isLocalActive && providerHealth?.ok && (
            <span
              aria-label="Active backend"
              className={`h-1.5 w-1.5 rounded-full ${selectedTab === "local" ? "bg-white" : "bg-emerald-400"}`}
            />
          )}
        </button>
        <button
          type="button"
          onClick={() => setSelectedTab("online")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
            selectedTab === "online"
              ? "bg-studio-accent text-white shadow-sm"
              : "text-studio-muted hover:text-studio-text"
          }`}
        >
          <Cloud size={13} />
          <span>Online (HF)</span>
          {isOnlineActive && providerHealth?.ok && (
            <span
              aria-label="Active backend"
              className={`h-1.5 w-1.5 rounded-full ${selectedTab === "online" ? "bg-white" : "bg-emerald-400"}`}
            />
          )}
        </button>
      </div>

      <p className="text-xs leading-relaxed text-studio-muted">
        {providerHealth?.message || "Click Start to launch the local engine or connect an Online Hugging Face Space."}
        {providerHealth?.latencyMs !== undefined && providerHealth.latencyMs > 0
          ? ` ${providerHealth.latencyMs}ms.`
          : ""}
      </p>

      {selectedTab === "local" ? (
        <>
          {isOnlineActive && (
            <p className="rounded-xl border border-studio-accent/30 bg-studio-accent/10 px-3 py-2 text-xs text-studio-accent">
              Online (HF) stays active until you click{" "}
              <strong>{localStatus.reachable ? "Use Local" : "Start"}</strong>.
            </p>
          )}
          <div className="studio-control-bg flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs">
            <span className="font-medium text-studio-text">Local GPU Server</span>
            <code className="selectable font-mono text-studio-muted">{DEFAULT_LOCAL_URL}</code>
          </div>
          {localStatus.configured && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-medium text-studio-muted">
                <StatusDot
                  tone={localStatus.reachable ? "success" : localStatus.running ? "warning" : "idle"}
                  pulse={!localStatus.reachable && localStatus.running}
                />
                Local server:{" "}
                {stoppingLocal
                  ? "stopping…"
                  : localStatus.reachable
                    ? "running"
                    : localStatus.running
                      ? "loading…"
                      : "stopped"}
              </span>
              <button
                type="button"
                disabled={localStartDisabled}
                onClick={() => void handleStartOrUseLocal()}
                className="inline-flex items-center gap-1 rounded-lg bg-studio-accent px-3 py-1 text-xs font-semibold text-white transition hover:bg-studio-accentHover disabled:cursor-not-allowed disabled:bg-studio-border disabled:text-studio-muted"
              >
                {startingLocal
                  ? "Starting..."
                  : localStatus.reachable && isOnlineActive
                    ? "Use Local"
                    : "Start"}
              </button>
              <button
                type="button"
                disabled={stoppingLocal || (!localStatus.running && !localStatus.reachable)}
                onClick={() => void handleStopLocal()}
                className="studio-soft-chip-bg rounded-lg border px-3 py-1 text-xs font-semibold text-studio-text transition hover:border-red-500/50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:text-red-300"
              >
                {stoppingLocal ? "Stopping..." : "Stop"}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="studio-nested-card-bg grid gap-2.5 rounded-xl border p-3">
          {isLocalActive && providerHealth?.ok && (
            <p className="rounded-lg border border-studio-accent/30 bg-studio-accent/10 px-2.5 py-1.5 text-[11px] text-studio-accent">
              Local GPU stays active until you click <strong>Connect Online Engine</strong>.
            </p>
          )}
          <label className="grid gap-1 text-xs font-medium text-studio-muted">
            Hugging Face VoxCPM2 Space URL
            <input
              type="url"
              value={onlineUrlInput}
              onChange={(event) => setOnlineUrlInput(event.target.value)}
              placeholder={DEFAULT_HF_SPACE_URL}
              className="studio-control-bg rounded-lg border px-2.5 py-2 font-mono text-xs text-studio-text outline-none focus:border-studio-accent"
            />
          </label>

          <label className="grid gap-1 text-xs font-medium text-studio-muted">
            <span className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1">
                <KeyRound size={12} /> HF Token (optional)
              </span>
              {endpointSettings.hfTokenConfigured && (
                <button
                  type="button"
                  onClick={() => void handleClearHfToken()}
                  className="text-[11px] font-semibold text-red-600 hover:underline dark:text-red-300"
                >
                  Remove ({endpointSettings.maskedHfToken})
                </button>
              )}
            </span>
            <input
              type="password"
              value={hfTokenInput}
              onChange={(event) => setHfTokenInput(event.target.value)}
              placeholder={
                endpointSettings.hfTokenConfigured
                  ? "Saved locally (paste to replace)"
                  : "hf_... (for private Spaces or higher quota)"
              }
              className="studio-control-bg rounded-lg border px-2.5 py-2 text-xs text-studio-text outline-none focus:border-studio-accent"
            />
          </label>

          <button
            type="button"
            disabled={endpointSaving || !onlineUrlInput.trim()}
            onClick={() => void handleConnectOnline()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-studio-accent px-3 py-2 text-xs font-semibold text-white transition hover:bg-studio-accentHover disabled:opacity-45"
          >
            <Cloud size={13} />
            {endpointSaving ? "Connecting..." : "Connect Online Engine"}
          </button>
        </div>
      )}

      {endpointNote && <p className="text-xs leading-5 text-studio-muted">{endpointNote}</p>}
    </section>
  );
}