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
  backend?: "local" | "huggingface-space";
  message: string;
  baseUrl?: string;
  latencyMs?: number;
  checkedAt?: string;
}

export interface EngineUiStatus {
  phase: EnginePhase;
  backend: "local" | "huggingface-space";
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
  mode: "local" | "online";
  onlineUrl: string;
  hfTokenConfigured: boolean;
  maskedHfToken: string;
}

interface EndpointSettingsResponse {
  ok?: boolean;
  baseUrl?: string;
  mode?: "local" | "online";
  localUrl?: string;
  onlineUrl?: string;
  hfTokenConfigured?: boolean;
  maskedHfToken?: string;
  error?: string;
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
  connectOnlineEngine: (options: {
    baseUrl: string;
    hfToken?: string;
  }) => Promise<ActionResult>;
  clearSavedHfToken: (onlineUrl?: string) => Promise<ActionResult>;
}

export const DEFAULT_LOCAL_URL = "http://localhost:7860";
export const DEFAULT_HF_SPACE_URL = "https://openbmb-voxcpm-demo.hf.space";

export function isLocalEndpointUrl(url?: string) {
  return Boolean(url && /localhost|127\.0\.0\.1|0\.0\.0\.0|[::1]/.test(url));
}

const EngineStatusContext = createContext<EngineStatusContextValue | null>(null);

export function EngineStatusProvider({ children }: { children: ReactNode }) {
  const [providerHealth, setProviderHealth] = useState<ProviderHealth | undefined>();
  const [providerHealthLoading, setProviderHealthLoading] = useState(false);
  const [localStatus, setLocalStatus] = useState<LocalEngineStatus>({
    configured: true,
    running: false,
    reachable: false
  });
  const [endpointSettings, setEndpointSettings] = useState<EndpointSettingsState>({
    baseUrl: DEFAULT_LOCAL_URL,
    mode: "local",
    onlineUrl: DEFAULT_HF_SPACE_URL,
    hfTokenConfigured: false,
    maskedHfToken: ""
  });
  const [endpointLoaded, setEndpointLoaded] = useState(false);
  const [engineStatus, setEngineStatus] = useState<EngineUiStatus>({
    phase: "checking",
    backend: "local",
    label: "Checking engine...",
    detail: "Checking voice engine status..."
  });
  const [startingLocal, setStartingLocal] = useState(false);
  const [stoppingLocal, setStoppingLocal] = useState(false);
  const [endpointSaving, setEndpointSaving] = useState(false);
  const [showReadyFlash, setShowReadyFlash] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const initializedRef = useRef(false);
  const hadNonReadyRef = useRef(false);
  const readyFlashTimerRef = useRef<number | null>(null);
  const activeModeRef = useRef<"local" | "online">("local");

  useEffect(() => {
    activeModeRef.current = endpointSettings.mode;
  }, [endpointSettings.mode]);

  useEffect(() => {
    return () => {
      if (readyFlashTimerRef.current) window.clearTimeout(readyFlashTimerRef.current);
    };
  }, []);

  const refreshEndpointSettings = useCallback(async () => {
    try {
      const response = await fetch("/api/settings/voxcpm2-endpoint", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as EndpointSettingsResponse;
      const currentUrl = data.baseUrl || DEFAULT_LOCAL_URL;
      const mode: "local" | "online" = data.mode || (isLocalEndpointUrl(currentUrl) ? "local" : "online");
      activeModeRef.current = mode;
      setEndpointSettings((prev) => ({
        baseUrl: currentUrl,
        mode,
        onlineUrl:
          data.onlineUrl ||
          (!isLocalEndpointUrl(currentUrl) ? currentUrl : prev.onlineUrl || DEFAULT_HF_SPACE_URL),
        hfTokenConfigured: Boolean(data.hfTokenConfigured),
        maskedHfToken: data.maskedHfToken || ""
      }));
    } catch {
      // Ignore transient settings read failure
    } finally {
      setEndpointLoaded(true);
    }
  }, []);

  const refreshLocalStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/voxcpm-local", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as Partial<LocalEngineStatus>;
      setLocalStatus((prev) => ({
        configured: typeof data.configured === "boolean" ? data.configured : prev.configured,
        running: typeof data.running === "boolean" ? data.running : prev.running,
        reachable: typeof data.reachable === "boolean" ? data.reachable : prev.reachable
      }));
    } catch {
      // Ignore transient local status errors
    }
  }, []);

  const refreshEngine = useCallback(async (manual = false): Promise<boolean> => {
    const isInitial = !initializedRef.current;
    if (manual || isInitial) {
      setProviderHealthLoading(true);
    }

    try {
      const [healthRes, localRes] = await Promise.all([
        fetch("/api/providers/voxcpm2/health", { cache: "no-store" }).catch(() => null),
        fetch("/api/voxcpm-local", { cache: "no-store" }).catch(() => null)
      ]);

      const health: ProviderHealth | null = healthRes
        ? ((await healthRes.json().catch(() => null)) as ProviderHealth | null)
        : null;
      const local: Partial<LocalEngineStatus> | null = localRes
        ? ((await localRes.json().catch(() => null)) as Partial<LocalEngineStatus> | null)
        : null;

      initializedRef.current = true;

      if (local) {
        setLocalStatus((prev) => ({
          configured: typeof local.configured === "boolean" ? local.configured : prev.configured,
          running: typeof local.running === "boolean" ? local.running : prev.running,
          reachable: typeof local.reachable === "boolean" ? local.reachable : prev.reachable
        }));
      }

      if (health) {
        setProviderHealth(health);
        const backend: "local" | "huggingface-space" =
          health.backend === "huggingface-space" || (health.baseUrl && !isLocalEndpointUrl(health.baseUrl))
            ? "huggingface-space"
            : "local";
        const mode: "local" | "online" = backend === "huggingface-space" ? "online" : "local";
        activeModeRef.current = mode;

        if (health.baseUrl) {
          setEndpointSettings((prev) => ({
            ...prev,
            baseUrl: health.baseUrl!,
            mode,
            onlineUrl: mode === "online" ? health.baseUrl! : prev.onlineUrl
          }));
        }

        if (health.ok) {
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
          return true;
        }

        hadNonReadyRef.current = true;

        if (backend === "local" && local?.running && !local?.reachable) {
          setEngineStatus({
            phase: "loading",
            backend: "local",
            label: "Loading VoxCPM2...",
            detail: "Starting local VoxCPM2 server and loading GPU model weights..."
          });
          return false;
        }

        if (backend === "huggingface-space") {
          setEngineStatus({
            phase: "offline",
            backend: "huggingface-space",
            label: "Online Unavailable",
            detail: health.message || "Could not connect to the Hugging Face VoxCPM2 endpoint."
          });
          return false;
        }

        setEngineStatus({
          phase: "offline",
          backend: "local",
          label: "Local Engine Standby",
          detail: "Local GPU engine is stopped to save VRAM. Click Start Local Engine when ready to generate."
        });
        return false;
      }

      hadNonReadyRef.current = true;
      setProviderHealth({
        ok: false,
        status: "unavailable",
        backend: activeModeRef.current === "online" ? "huggingface-space" : "local",
        message: "Could not reach the Delights Voice server health route.",
        checkedAt: new Date().toISOString()
      });
      setEngineStatus({
        phase: "offline",
        backend: activeModeRef.current === "online" ? "huggingface-space" : "local",
        label: activeModeRef.current === "online" ? "Online Unavailable" : "Local Engine Standby",
        detail: "Could not reach voice engine status route."
      });
      return false;
    } finally {
      if (manual || isInitial) {
        setProviderHealthLoading(false);
      }
    }
  }, []);

  // Run once on application boot — never resets on route navigation
  useEffect(() => {
    void (async () => {
      await refreshEndpointSettings();
      await refreshEngine(false);
    })();
  }, [refreshEndpointSettings, refreshEngine]);

  // Adaptive background polling: fast only while loading local weights, gentle when Online HF is ready
  useEffect(() => {
    const intervalMs =
      engineStatus.phase === "loading" || engineStatus.phase === "checking"
        ? 2500
        : engineStatus.phase === "ready"
          ? engineStatus.backend === "huggingface-space"
            ? 60000
            : 20000
          : engineStatus.backend === "local" && !localStatus.running
            ? 30000
            : 15000;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshEngine(false);
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [engineStatus.phase, engineStatus.backend, localStatus.running, refreshEngine]);

  // Elapsed timer while loading local GPU model weights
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

  const applyEndpointSettingsResponse = useCallback((data: EndpointSettingsResponse) => {
    if (!data.baseUrl) return;
    const mode: "local" | "online" = data.mode || (isLocalEndpointUrl(data.baseUrl) ? "local" : "online");
    activeModeRef.current = mode;
    setEndpointSettings((prev) => ({
      baseUrl: data.baseUrl!,
      mode,
      onlineUrl: data.onlineUrl || (mode === "online" ? data.baseUrl! : prev.onlineUrl),
      hfTokenConfigured:
        typeof data.hfTokenConfigured === "boolean" ? data.hfTokenConfigured : prev.hfTokenConfigured,
      maskedHfToken: data.maskedHfToken !== undefined ? data.maskedHfToken : prev.maskedHfToken
    }));
  }, []);

  const persistEndpoint = useCallback(
    async (payload: {
      baseUrl: string;
      mode: "local" | "online";
      onlineUrl?: string;
      hfToken?: string;
      clearHfToken?: boolean;
    }): Promise<ActionResult> => {
      setEndpointSaving(true);
      try {
        const response = await fetch("/api/settings/voxcpm2-endpoint", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = (await response.json()) as EndpointSettingsResponse;
        if (!response.ok) {
          return { ok: false, message: data.error || "Could not save endpoint settings." };
        }
        applyEndpointSettingsResponse(data);
        return { ok: true, message: data.baseUrl || payload.baseUrl };
      } catch {
        return { ok: false, message: "Network error while saving endpoint settings." };
      } finally {
        setEndpointSaving(false);
      }
    },
    [applyEndpointSettingsResponse]
  );

  const startLocalEngine = useCallback(async (): Promise<ActionResult> => {
    if (startingLocal || stoppingLocal) {
      return { ok: false, message: "Local engine action is already in progress." };
    }
    setStartingLocal(true);
    hadNonReadyRef.current = true;
    setShowReadyFlash(false);
    setLocalStatus((prev) => ({ ...prev, running: true }));
    setEngineStatus({
      phase: "loading",
      backend: "local",
      label: "Loading VoxCPM2...",
      detail: "Launching local VoxCPM2 server silently and loading GPU model weights..."
    });

    try {
      const response = await fetch("/api/voxcpm-local", { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as {
        alreadyRunning?: boolean;
        loading?: boolean;
        error?: string;
      };

      if (!response.ok) {
        setLocalStatus((prev) => ({ ...prev, running: false, reachable: false }));
        await refreshEngine(false);
        return { ok: false, message: data.error || "Could not start the local Delights Voice server." };
      }

      // Switch active endpoint to Local GPU only once Start succeeds (never before)
      if (activeModeRef.current !== "local") {
        const saved = await persistEndpoint({ baseUrl: DEFAULT_LOCAL_URL, mode: "local" });
        if (!saved.ok) {
          return saved;
        }
      }

      await refreshEngine(false);
      return {
        ok: true,
        message:
          data.alreadyRunning && !data.loading
            ? "Local Delights Voice engine is connected."
            : "Loading local VoxCPM2 model into GPU. First load can take a moment."
      };
    } catch {
      setLocalStatus((prev) => ({ ...prev, running: false, reachable: false }));
      await refreshEngine(false);
      return { ok: false, message: "Could not start the local Delights Voice server." };
    } finally {
      setStartingLocal(false);
    }
  }, [startingLocal, stoppingLocal, persistEndpoint, refreshEngine]);

  const useLocalEngine = useCallback(async (): Promise<ActionResult> => {
    const saved = await persistEndpoint({ baseUrl: DEFAULT_LOCAL_URL, mode: "local" });
    if (!saved.ok) return saved;
    await refreshEngine(true);
    return { ok: true, message: `Switched active engine to Local GPU (${DEFAULT_LOCAL_URL}).` };
  }, [persistEndpoint, refreshEngine]);

  const stopLocalEngine = useCallback(async (): Promise<ActionResult> => {
    if (stoppingLocal) {
      return { ok: false, message: "Local engine is already stopping." };
    }
    setStoppingLocal(true);
    setLocalStatus((prev) => ({ ...prev, running: false, reachable: false }));

    const wasLocalActive = activeModeRef.current === "local";
    if (wasLocalActive) {
      hadNonReadyRef.current = true;
      setShowReadyFlash(false);
      setEngineStatus({
        phase: "offline",
        backend: "local",
        label: "Local Engine Standby",
        detail: "Local GPU engine stopped and VRAM released. Click Start Local Engine when ready."
      });
    }

    try {
      await fetch("/api/voxcpm-local", { method: "DELETE" });
      await refreshEngine(false);
      return { ok: true, message: "Local Delights Voice server stopped and GPU VRAM released." };
    } catch {
      await refreshEngine(false);
      return { ok: false, message: "Could not confirm local server stop. Click Refresh to verify." };
    } finally {
      setStoppingLocal(false);
    }
  }, [stoppingLocal, refreshEngine]);

  const connectOnlineEngine = useCallback(
    async ({ baseUrl, hfToken }: { baseUrl: string; hfToken?: string }): Promise<ActionResult> => {
      const trimmed = baseUrl.trim();
      if (!trimmed) {
        return { ok: false, message: `Enter a Hugging Face Space URL (e.g. ${DEFAULT_HF_SPACE_URL}).` };
      }

      const saved = await persistEndpoint({
        baseUrl: trimmed,
        mode: "online",
        onlineUrl: trimmed,
        hfToken: hfToken?.trim() || undefined
      });
      if (!saved.ok) return saved;

      hadNonReadyRef.current = true;
      setShowReadyFlash(false);
      setEngineStatus({
        phase: "checking",
        backend: "huggingface-space",
        label: "Connecting Online HF...",
        detail: `Checking ${saved.message}...`
      });

      const ok = await refreshEngine(true);
      return {
        ok,
        message: ok
          ? `Connected to Online Hugging Face Space (${saved.message}).`
          : `Saved Online URL (${saved.message}), but the Space is currently unreachable.`
      };
    },
    [persistEndpoint, refreshEngine]
  );

  const clearSavedHfToken = useCallback(
    async (onlineUrl?: string): Promise<ActionResult> => {
      const saved = await persistEndpoint({
        baseUrl: endpointSettings.baseUrl,
        mode: endpointSettings.mode,
        onlineUrl: onlineUrl?.trim() || endpointSettings.onlineUrl,
        clearHfToken: true
      });
      if (!saved.ok) return saved;
      if (endpointSettings.mode === "online") {
        await refreshEngine(true);
      }
      return { ok: true, message: "Removed saved Hugging Face token." };
    },
    [endpointSettings.baseUrl, endpointSettings.mode, endpointSettings.onlineUrl, persistEndpoint, refreshEngine]
  );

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
      useLocalEngine,
      stopLocalEngine,
      connectOnlineEngine,
      clearSavedHfToken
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
      useLocalEngine,
      stopLocalEngine,
      connectOnlineEngine,
      clearSavedHfToken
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