"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";

export type EnginePhase = "checking" | "loading" | "ready" | "offline";
export type ProviderHealthStatus = "connected" | "timeout" | "rate_limited" | "unavailable" | "invalid_response";

export interface ProviderHealth {
  ok: boolean;
  status: ProviderHealthStatus;
  backend?: "local";
  message: string;
  baseUrl?: string;
  latencyMs?: number;
  checkedAt?: string;
}

export interface EngineUiStatus {
  phase: EnginePhase;
  backend: "local";
  label: string;
  detail: string;
}

export interface LocalEngineStatus {
  configured: boolean;
  running: boolean;
  reachable: boolean;
}

export interface EndpointSettingsState {
  baseUrl: string;
  mode: "local";
}

interface ActionResult {
  ok: boolean;
  message: string;
}

interface EngineStatusContextValue {
  providerHealth?: ProviderHealth;
  providerHealthLoading: boolean;
  engineStatus: EngineUiStatus;
  localStatus: LocalEngineStatus;
  endpointSettings: EndpointSettingsState;
  endpointLoaded: boolean;
  startingLocal: boolean;
  stoppingLocal: boolean;
  endpointSaving: boolean;
  showReadyFlash: boolean;
  elapsedSec: number;
  refreshEngine: (manual?: boolean) => Promise<boolean>;
  refreshLocalStatus: () => Promise<void>;
  startLocalEngine: () => Promise<ActionResult>;
  useLocalEngine: () => Promise<ActionResult>;
  stopLocalEngine: () => Promise<ActionResult>;
}

export const DEFAULT_LOCAL_URL = "http://127.0.0.1:7860";

export function isLocalEndpointUrl(url?: string) {
  return Boolean(url && /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/.test(url));
}

const EngineStatusContext = createContext<EngineStatusContextValue | null>(null);

export function EngineStatusProvider({ children }: { children: ReactNode }) {
  const [providerHealth, setProviderHealth] = useState<ProviderHealth>();
  const [providerHealthLoading, setProviderHealthLoading] = useState(true);
  const [localStatus, setLocalStatus] = useState<LocalEngineStatus>({
    configured: true,
    running: false,
    reachable: false
  });
  const [endpointSettings, setEndpointSettings] = useState<EndpointSettingsState>({
    baseUrl: DEFAULT_LOCAL_URL,
    mode: "local"
  });
  const [endpointLoaded, setEndpointLoaded] = useState(false);
  const [startingLocal, setStartingLocal] = useState(false);
  const [stoppingLocal, setStoppingLocal] = useState(false);
  const [endpointSaving] = useState(false);
  const [engineStatus, setEngineStatus] = useState<EngineUiStatus>({
    phase: "checking",
    backend: "local",
    label: "Checking Local Engine...",
    detail: "Connecting to local VoxCPM2 server."
  });
  const [showReadyFlash, setShowReadyFlash] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const prevPhaseRef = useRef<EnginePhase>("checking");
  const loadStartRef = useRef<number | null>(Date.now());
  const readyFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshLocalStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/voxcpm-local", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<LocalEngineStatus>;
      setLocalStatus({
        configured: data.configured !== false,
        running: Boolean(data.running),
        reachable: Boolean(data.reachable)
      });
    } catch {
      // Ignore transient poll errors while server is starting
    }
  }, []);

  const refreshEngine = useCallback(async (manual = false): Promise<boolean> => {
    if (manual) {
      setProviderHealthLoading(true);
    }
    try {
      const [healthRes, localRes] = await Promise.all([
        fetch("/api/providers/voxcpm2/health", { cache: "no-store" }),
        fetch("/api/voxcpm-local", { cache: "no-store" }).catch(() => null)
      ]);

      let nextLocal: LocalEngineStatus = { configured: true, running: false, reachable: false };
      if (localRes && localRes.ok) {
        const lData = (await localRes.json()) as Partial<LocalEngineStatus>;
        nextLocal = {
          configured: lData.configured !== false,
          running: Boolean(lData.running),
          reachable: Boolean(lData.reachable)
        };
        setLocalStatus(nextLocal);
      }

      if (healthRes.ok || healthRes.status === 503) {
        const health = (await healthRes.json()) as ProviderHealth;
        const normalized: ProviderHealth = {
          ...health,
          backend: "local"
        };
        setProviderHealth(normalized);
        if (health.baseUrl) {
          setEndpointSettings({ baseUrl: health.baseUrl, mode: "local" });
        }
        setEndpointLoaded(true);

        if (normalized.ok) {
          setEngineStatus({
            phase: "ready",
            backend: "local",
            label: "Local Engine Ready",
            detail: normalized.message || "Local VoxCPM2 server is ready."
          });
          setProviderHealthLoading(false);
          return true;
        }

        const isLoading =
          nextLocal.running ||
          /loading|starting|initializing|warming/i.test(normalized.message || "");
        setEngineStatus({
          phase: isLoading ? "loading" : "offline",
          backend: "local",
          label: isLoading ? "Loading Local Model..." : "Local Engine Standby",
          detail:
            normalized.message ||
            (isLoading
              ? "Loading VoxCPM2 weights into memory..."
              : "Click Start Local Engine to load VoxCPM2.")
        });
        setProviderHealthLoading(false);
        return false;
      }

      setProviderHealth({
        ok: false,
        status: "unavailable",
        backend: "local",
        message: "Local VoxCPM2 server is not reachable."
      });
      setEngineStatus({
        phase: "offline",
        backend: "local",
        label: "Local Engine Standby",
        detail: "Local VoxCPM2 server is not reachable."
      });
      setEndpointLoaded(true);
      setProviderHealthLoading(false);
      return false;
    } catch {
      setProviderHealth({
        ok: false,
        status: "unavailable",
        backend: "local",
        message: "Could not reach local VoxCPM2 server."
      });
      setEngineStatus({
        phase: "offline",
        backend: "local",
        label: "Local Engine Standby",
        detail: "Could not reach local VoxCPM2 server."
      });
      setEndpointLoaded(true);
      setProviderHealthLoading(false);
      return false;
    }
  }, []);

  useEffect(() => {
    void refreshEngine(true);
  }, [refreshEngine]);

  // Adaptive background polling: fast while loading weights, calm when ready
  useEffect(() => {
    const intervalMs =
      engineStatus.phase === "loading" || engineStatus.phase === "checking"
        ? 2500
        : engineStatus.phase === "ready"
          ? 20000
          : 8000;
    const id = setInterval(() => {
      void refreshEngine(false);
    }, intervalMs);
    return () => clearInterval(id);
  }, [engineStatus.phase, refreshEngine]);

  // Track elapsed time while checking/loading and briefly flash Ready banner
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = engineStatus.phase;

    if (engineStatus.phase === "loading" || engineStatus.phase === "checking") {
      if (loadStartRef.current === null) {
        loadStartRef.current = Date.now();
        setElapsedSec(0);
      }
      const tick = setInterval(() => {
        if (loadStartRef.current !== null) {
          setElapsedSec(Math.max(0, Math.floor((Date.now() - loadStartRef.current) / 1000)));
        }
      }, 1000);
      return () => clearInterval(tick);
    }

    loadStartRef.current = null;
    if (engineStatus.phase === "ready" && (prev === "loading" || prev === "checking")) {
      setShowReadyFlash(true);
      if (readyFlashTimerRef.current) clearTimeout(readyFlashTimerRef.current);
      readyFlashTimerRef.current = setTimeout(() => setShowReadyFlash(false), 2600);
    }
    return undefined;
  }, [engineStatus.phase]);

  useEffect(() => {
    return () => {
      if (readyFlashTimerRef.current) clearTimeout(readyFlashTimerRef.current);
    };
  }, []);

  const startLocalEngine = useCallback(async (): Promise<ActionResult> => {
    setStartingLocal(true);
    setEngineStatus({
      phase: "loading",
      backend: "local",
      label: "Loading Local Model...",
      detail: "Starting local VoxCPM2 engine..."
    });
    try {
      const res = await fetch("/api/voxcpm-local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start" })
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      await refreshEngine(false);
      if (!res.ok || data.ok === false) {
        return { ok: false, message: data.error || data.message || "Failed to start local engine." };
      }
      return { ok: true, message: data.message || "Local VoxCPM2 engine started." };
    } catch {
      return { ok: false, message: "Could not contact local engine controller." };
    } finally {
      setStartingLocal(false);
    }
  }, [refreshEngine]);

  const stopLocalEngine = useCallback(async (): Promise<ActionResult> => {
    setStoppingLocal(true);
    try {
      const res = await fetch("/api/voxcpm-local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" })
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      await refreshEngine(false);
      if (!res.ok || data.ok === false) {
        return { ok: false, message: data.error || data.message || "Failed to stop local engine." };
      }
      return { ok: true, message: data.message || "Local engine stopped and VRAM released." };
    } catch {
      return { ok: false, message: "Could not contact local engine controller." };
    } finally {
      setStoppingLocal(false);
    }
  }, [refreshEngine]);

  const value = useMemo<EngineStatusContextValue>(
    () => ({
      providerHealth,
      providerHealthLoading,
      engineStatus,
      localStatus,
      endpointSettings,
      endpointLoaded,
      startingLocal,
      stoppingLocal,
      endpointSaving,
      showReadyFlash,
      elapsedSec,
      refreshEngine,
      refreshLocalStatus,
      startLocalEngine,
      useLocalEngine: startLocalEngine,
      stopLocalEngine
    }),
    [
      providerHealth,
      providerHealthLoading,
      engineStatus,
      localStatus,
      endpointSettings,
      endpointLoaded,
      startingLocal,
      stoppingLocal,
      endpointSaving,
      showReadyFlash,
      elapsedSec,
      refreshEngine,
      refreshLocalStatus,
      startLocalEngine,
      stopLocalEngine
    ]
  );

  return <EngineStatusContext.Provider value={value}>{children}</EngineStatusContext.Provider>;
}

export function useEngineStatus() {
  const ctx = useContext(EngineStatusContext);
  if (!ctx) {
    throw new Error("useEngineStatus must be used inside EngineStatusProvider.");
  }
  return ctx;
}
