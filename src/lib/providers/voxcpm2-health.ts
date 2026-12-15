import net from "node:net";
import { readEnvKey } from "../storage/env-store";
import { fetchWithTimeout, getHFRequestTimeout, readJsonResponse, TimeoutError } from "./hf-utils";

export type VoxCPM2HealthStatus = "connected" | "timeout" | "rate_limited" | "unavailable" | "invalid_response";

export interface VoxCPM2Health {
  provider: "voxcpm2";
  backend: "local" | "huggingface-space";
  ok: boolean;
  status: VoxCPM2HealthStatus;
  baseUrl: string;
  endpoint: string;
  latencyMs: number;
  timeoutMs: number;
  message: string;
  checkedAt: string;
}

export const DEFAULT_LOCAL_VOXCPM2_URL = "http://localhost:7860";
export const DEFAULT_HF_VOXCPM2_URL = "https://openbmb-voxcpm-demo.hf.space";
const LEGACY_INVALID_HF_URL = "https://openbmb-voxcpm2.hf.space";

export function isLocalVoxCPM2Url(baseUrl: string) {
  try {
    const hostname = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "0.0.0.0" || hostname === "::1";
  } catch {
    return false;
  }
}

/**
 * Only allow forwarding HF_TOKEN to official Hugging Face hosts so tokens never leak to third-party URLs.
 */
export function isHuggingFaceHost(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "huggingface.co" || host.endsWith(".huggingface.co") || host.endsWith(".hf.space");
  } catch {
    return false;
  }
}

/**
 * Converts localhost to 127.0.0.1 on local calls to avoid Windows IPv6 (::1) connect fallback delays.
 */
export function toFastLocalBaseUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.hostname === "localhost" || parsed.hostname === "::1" || parsed.hostname === "[::1]") {
      parsed.hostname = "127.0.0.1";
      return parsed.toString().replace(/\/+$/, "");
    }
  } catch {
    // Keep original URL
  }
  return baseUrl;
}

function isLocalPortOpen(baseUrl: string, timeoutMs = 200): Promise<boolean> {
  let port = 7860;
  try {
    const parsed = new URL(baseUrl);
    port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  } catch {
    return Promise.resolve(false);
  }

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
    socket.connect(port, "127.0.0.1");
  });
}

export async function getVoxCPM2BaseUrl() {
  const stored = await readEnvKey("HF_VOXCPM2_URL");
  const resolved = (stored || process.env.HF_VOXCPM2_URL || DEFAULT_LOCAL_VOXCPM2_URL).replace(/\/+$/, "");
  if (resolved === LEGACY_INVALID_HF_URL) {
    return DEFAULT_HF_VOXCPM2_URL;
  }
  return resolved;
}

export async function getVoxCPM2OnlineUrl() {
  const storedOnline = await readEnvKey("HF_VOXCPM2_ONLINE_URL");
  if (storedOnline && !isLocalVoxCPM2Url(storedOnline)) {
    const cleaned = storedOnline.replace(/\/+$/, "");
    if (cleaned !== LEGACY_INVALID_HF_URL) {
      return cleaned;
    }
  }

  const active = await getVoxCPM2BaseUrl();
  if (!isLocalVoxCPM2Url(active) && active !== LEGACY_INVALID_HF_URL) {
    return active;
  }

  return DEFAULT_HF_VOXCPM2_URL;
}

export async function getHFToken() {
  const stored = await readEnvKey("HF_TOKEN");
  if (stored !== undefined) {
    return stored.trim();
  }
  return (process.env.HF_TOKEN || "").trim();
}

export async function isLocalVoxCPM2Endpoint() {
  const baseUrl = await getVoxCPM2BaseUrl();
  return isLocalVoxCPM2Url(baseUrl);
}

export async function supportsLocalDirectApi(baseUrl: string): Promise<boolean> {
  if (!isLocalVoxCPM2Url(baseUrl)) return false;
  if (!(await isLocalPortOpen(baseUrl))) return false;
  try {
    const probeBase = toFastLocalBaseUrl(baseUrl);
    const response = await fetchWithTimeout(
      `${probeBase}/api/health`,
      { method: "GET", headers: { Accept: "application/json" }, cache: "no-store" },
      2500
    );
    if (!response.ok) return false;
    const json = (await response.json()) as Record<string, unknown>;
    return Boolean(json?.ok && json?.direct_api);
  } catch {
    return false;
  }
}

function makeHealth(
  status: VoxCPM2HealthStatus,
  options: {
    baseUrl: string;
    endpoint: string;
    latencyMs: number;
    message: string;
  }
): VoxCPM2Health {
  return {
    provider: "voxcpm2",
    backend: isLocalVoxCPM2Url(options.baseUrl) ? "local" : "huggingface-space",
    ok: status === "connected",
    status,
    baseUrl: options.baseUrl,
    endpoint: options.endpoint,
    latencyMs: options.latencyMs,
    timeoutMs: getHFRequestTimeout(),
    message: options.message,
    checkedAt: new Date().toISOString()
  };
}

function hasDirectApiHealth(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.ok === true && record.direct_api === true;
}

function hasNamedGenerateEndpoint(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const namedEndpoints = record.named_endpoints;
  if (!namedEndpoints || typeof namedEndpoints !== "object") return false;
  return "/generate" in namedEndpoints;
}

function hasConfigGenerateEndpoint(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const dependencies = (value as Record<string, unknown>).dependencies;
  if (!Array.isArray(dependencies)) return false;

  return dependencies.some((dependency) => {
    if (!dependency || typeof dependency !== "object") return false;
    return (dependency as Record<string, unknown>).api_name === "generate";
  });
}

function endpointName(baseUrl: string) {
  return isLocalVoxCPM2Url(baseUrl) ? "Local Delights Voice server" : "Hugging Face Space";
}

async function probeJson(baseUrl: string, endpoint: string, hfToken?: string) {
  const startedAt = Date.now();
  const isLocal = isLocalVoxCPM2Url(baseUrl);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (!isLocal && hfToken && isHuggingFaceHost(baseUrl)) {
    headers.Authorization = `Bearer ${hfToken}`;
  }

  const probeBase = isLocal ? toFastLocalBaseUrl(baseUrl) : baseUrl;
  const response = await fetchWithTimeout(`${probeBase}${endpoint}`, {
    method: "GET",
    headers,
    cache: "no-store"
  });
  const latencyMs = Date.now() - startedAt;

  if (response.status === 401 || response.status === 403) {
    return makeHealth("unavailable", {
      baseUrl,
      endpoint,
      latencyMs,
      message: `${endpointName(baseUrl)} requires a valid HF Token (HTTP ${response.status}).`
    });
  }

  if (response.status === 429) {
    return makeHealth("rate_limited", {
      baseUrl,
      endpoint,
      latencyMs,
      message: `${endpointName(baseUrl)} is rate limited.`
    });
  }

  if (response.status === 503) {
    return makeHealth("unavailable", {
      baseUrl,
      endpoint,
      latencyMs,
      message: `${endpointName(baseUrl)} is sleeping or currently unavailable.`
    });
  }

  if (!response.ok) {
    return makeHealth("unavailable", {
      baseUrl,
      endpoint,
      latencyMs,
      message: `${endpointName(baseUrl)} returned HTTP ${response.status}.`
    });
  }

  try {
    const json = await readJsonResponse<unknown>(response, `Invalid response from ${endpointName(baseUrl)}.`);
    return { json, latencyMs };
  } catch {
    return makeHealth("invalid_response", {
      baseUrl,
      endpoint,
      latencyMs,
      message: `Invalid response from ${endpointName(baseUrl)}.`
    });
  }
}

export async function checkVoxCPM2Health(): Promise<VoxCPM2Health> {
  const baseUrl = await getVoxCPM2BaseUrl();
  const isLocal = isLocalVoxCPM2Url(baseUrl);

  if (isLocal && !(await isLocalPortOpen(baseUrl))) {
    return makeHealth("unavailable", {
      baseUrl,
      endpoint: "/api/health",
      latencyMs: 0,
      message: "Local Delights Voice server is stopped. Click Start to connect."
    });
  }

  const hfToken = !isLocal && isHuggingFaceHost(baseUrl) ? await getHFToken() : undefined;

  try {
    if (isLocal) {
      const direct = await probeJson(baseUrl, "/api/health");
      if (!("status" in direct) && hasDirectApiHealth(direct.json)) {
        return makeHealth("connected", {
          baseUrl,
          endpoint: "/api/health",
          latencyMs: direct.latencyMs,
          message: `${endpointName(baseUrl)} is connected (Direct API).`
        });
      }
    }

    const info = await probeJson(baseUrl, "/gradio_api/info", hfToken);
    if ("status" in info) return info;
    if (hasNamedGenerateEndpoint(info.json)) {
      return makeHealth("connected", {
        baseUrl,
        endpoint: "/gradio_api/info",
        latencyMs: info.latencyMs,
        message: `${endpointName(baseUrl)} is connected and exposes /generate.`
      });
    }

    const config = await probeJson(baseUrl, "/config", hfToken);
    if ("status" in config) return config;
    if (hasConfigGenerateEndpoint(config.json)) {
      return makeHealth("connected", {
        baseUrl,
        endpoint: "/config",
        latencyMs: config.latencyMs,
        message: `${endpointName(baseUrl)} is connected and exposes generate.`
      });
    }

    return makeHealth("invalid_response", {
      baseUrl,
      endpoint: "/gradio_api/info",
      latencyMs: info.latencyMs,
      message: `Invalid response from ${endpointName(baseUrl)}.`
    });
  } catch (error) {
    if (error instanceof TimeoutError) {
      return makeHealth("timeout", {
        baseUrl,
        endpoint: isLocal ? "/api/health" : "/gradio_api/info",
        latencyMs: getHFRequestTimeout(),
        message: `${endpointName(baseUrl)} timed out.`
      });
    }

    return makeHealth("unavailable", {
      baseUrl,
      endpoint: isLocal ? "/api/health" : "/gradio_api/info",
      latencyMs: 0,
      message: `${endpointName(baseUrl)} is currently unavailable.`
    });
  }
}