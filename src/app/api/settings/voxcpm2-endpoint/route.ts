import { NextResponse } from "next/server";
import { z } from "zod";
import { writeEnvKey } from "@/lib/storage/env-store";
import {
  DEFAULT_LOCAL_VOXCPM2_URL,
  getHFToken,
  getVoxCPM2BaseUrl,
  getVoxCPM2OnlineUrl,
  isLocalVoxCPM2Url
} from "@/lib/providers/voxcpm2-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function normalizeEndpointUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const hfPageMatch = trimmed.match(/^https:\/\/huggingface\.co\/spaces\/([^/]+)\/([^/?#]+)/i);
  if (hfPageMatch) {
    const owner = hfPageMatch[1].toLowerCase().replace(/[^a-z0-9-]/g, "-");
    const space = hfPageMatch[2].toLowerCase().replace(/[^a-z0-9-]/g, "-");
    return `https://${owner}-${space}.hf.space`;
  }
  return trimmed;
}

function isPrivateOrBlockedRemoteHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();

  // Block local/internal domains and numeric/hex IP obfuscations
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host)
  ) {
    return true;
  }

  // Block private / link-local / loopback / CGNAT IPv4 ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  // Block private / link-local / loopback IPv6 addresses
  if (host.includes(":")) {
    if (host === "::" || host === "::1") return true;
    if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80") || host.startsWith("::ffff:")) {
      return true;
    }
  }

  return false;
}

function isAllowedEndpointUrl(value: string): boolean {
  try {
    const parsed = new URL(normalizeEndpointUrl(value));
    if (isLocalVoxCPM2Url(parsed.toString())) {
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    }
    if (parsed.protocol !== "https:") return false;
    return !isPrivateOrBlockedRemoteHost(parsed.hostname);
  } catch {
    return false;
  }
}

function maskToken(token: string): string {
  if (!token) return "";
  if (token.length <= 8) return "••••";
  return `${token.slice(0, 5)}…${token.slice(-4)}`;
}

const requestSchema = z.object({
  baseUrl: z
    .string()
    .trim()
    .min(1, "Enter a valid endpoint URL")
    .max(300)
    .refine(
      isAllowedEndpointUrl,
      "Enter a local http://localhost URL or a public https:// Hugging Face Space URL"
    ),
  mode: z.enum(["local", "online"]).optional(),
  onlineUrl: z
    .string()
    .trim()
    .max(300)
    .optional()
    .refine(
      (value) => !value || (isAllowedEndpointUrl(value) && !isLocalVoxCPM2Url(normalizeEndpointUrl(value))),
      "Online Space URL must be a valid public https:// URL"
    ),
  hfToken: z.string().trim().max(300).optional(),
  clearHfToken: z.boolean().optional()
});

async function buildSettingsPayload() {
  const [baseUrl, onlineUrl, hfToken] = await Promise.all([
    getVoxCPM2BaseUrl(),
    getVoxCPM2OnlineUrl(),
    getHFToken()
  ]);

  const mode: "local" | "online" = isLocalVoxCPM2Url(baseUrl) ? "local" : "online";

  return {
    baseUrl,
    mode,
    localUrl: DEFAULT_LOCAL_VOXCPM2_URL,
    onlineUrl,
    hfTokenConfigured: Boolean(hfToken),
    maskedHfToken: maskToken(hfToken)
  };
}

export async function GET() {
  return NextResponse.json(await buildSettingsPayload());
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues.map((issue) => issue.message).join(". ") },
      { status: 400 }
    );
  }

  const normalizedBaseUrl = normalizeEndpointUrl(parsed.data.baseUrl);
  const isLocal = isLocalVoxCPM2Url(normalizedBaseUrl);

  if (parsed.data.mode === "online" && isLocal) {
    return NextResponse.json(
      { ok: false, error: "Enter a public https:// Hugging Face Space URL for Online mode." },
      { status: 400 }
    );
  }

  await writeEnvKey("HF_VOXCPM2_URL", normalizedBaseUrl);

  if (!isLocal) {
    await writeEnvKey("HF_VOXCPM2_ONLINE_URL", normalizedBaseUrl);
  } else if (parsed.data.onlineUrl) {
    await writeEnvKey("HF_VOXCPM2_ONLINE_URL", normalizeEndpointUrl(parsed.data.onlineUrl));
  }

  if (parsed.data.clearHfToken) {
    await writeEnvKey("HF_TOKEN", "");
  } else if (parsed.data.hfToken) {
    await writeEnvKey("HF_TOKEN", parsed.data.hfToken);
  }

  return NextResponse.json({
    ok: true,
    ...(await buildSettingsPayload())
  });
}