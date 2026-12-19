import { NextResponse } from "next/server";
import {
  DEFAULT_AUTO_TAG_MODEL,
  DEFAULT_REWRITE_MODEL,
  GEMINI_REWRITE_MODELS,
  isValidGeminiModelId,
  type GeminiModelOption
} from "@/lib/script/script-rewrite";
import { getGeminiApiKey } from "@/lib/storage/env-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface GoogleModelEntry {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

interface GoogleModelsListResponse {
  models?: GoogleModelEntry[];
  error?: { message?: string };
}

const EXCLUDED_MODEL_PATTERNS = [
  /embedding/i,
  /imagen/i,
  /veo/i,
  /lyria/i,
  /aqa/i,
  /tts/i,
  /native-audio/i,
  /audio/i,
  /live/i,
  /robotics/i,
  /computer-use/i,
  /deep-research/i,
  /gemini-1\./i,
  /gemini-2\.0/i,
  /gemini-2\.5/i
];

function isTextGenerationModel(entry: GoogleModelEntry): boolean {
  const methods = entry.supportedGenerationMethods || [];
  if (!methods.includes("generateContent")) return false;
  const id = (entry.name || "").replace(/^models\//, "").trim();
  if (!isValidGeminiModelId(id)) return false;
  return !EXCLUDED_MODEL_PATTERNS.some((pattern) => pattern.test(id));
}

function modelSortWeight(id: string): number {
  const curatedIndex = GEMINI_REWRITE_MODELS.findIndex((item) => item.id === id);
  if (curatedIndex !== -1) return curatedIndex;
  if (/^gemini-4/i.test(id)) return 100;
  if (/^gemini-3\.8/i.test(id)) return 110;
  if (/^gemini-3\.6/i.test(id)) return 120;
  if (/^gemini-3\.5/i.test(id)) return 130;
  if (/^gemini-3/i.test(id)) return 140;
  return 200;
}

export async function GET() {
  const curated = [...GEMINI_REWRITE_MODELS];
  const apiKey = await getGeminiApiKey();

  if (!apiKey) {
    return NextResponse.json({
      source: "curated",
      defaultRewriteModel: DEFAULT_REWRITE_MODEL,
      defaultAutoTagModel: DEFAULT_AUTO_TAG_MODEL,
      models: curated
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", {
      method: "GET",
      headers: {
        Accept: "application/json",
        "x-goog-api-key": apiKey
      },
      cache: "no-store",
      signal: controller.signal
    });

    if (!response.ok) {
      return NextResponse.json({
        source: "curated",
        defaultRewriteModel: DEFAULT_REWRITE_MODEL,
        defaultAutoTagModel: DEFAULT_AUTO_TAG_MODEL,
        models: curated,
        warning: `Google Models API returned HTTP ${response.status}. Showing built-in list.`
      });
    }

    const payload = (await response.json()) as GoogleModelsListResponse;
    const rawModels = Array.isArray(payload.models) ? payload.models : [];
    const curatedMap = new Map(curated.map((item) => [item.id, item]));
    const mergedMap = new Map<string, GeminiModelOption>();

    for (const entry of rawModels) {
      if (!isTextGenerationModel(entry)) continue;
      const id = (entry.name || "").replace(/^models\//, "").trim();
      const known = curatedMap.get(id);
      mergedMap.set(id, {
        id,
        label: known?.label || entry.displayName?.trim() || id,
        tier: known?.tier
      });
    }

    // Keep curated options available even if the regional list omits an alias
    for (const fallback of curated) {
      if (!mergedMap.has(fallback.id)) {
        mergedMap.set(fallback.id, fallback);
      }
    }

    const sorted = [...mergedMap.values()].sort((a, b) => {
      const diff = modelSortWeight(a.id) - modelSortWeight(b.id);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

    return NextResponse.json({
      source: "live",
      defaultRewriteModel: DEFAULT_REWRITE_MODEL,
      defaultAutoTagModel: DEFAULT_AUTO_TAG_MODEL,
      models: sorted.length > 0 ? sorted : curated
    });
  } catch {
    return NextResponse.json({
      source: "curated",
      defaultRewriteModel: DEFAULT_REWRITE_MODEL,
      defaultAutoTagModel: DEFAULT_AUTO_TAG_MODEL,
      models: curated,
      warning: "Could not reach Google Models API. Showing built-in list."
    });
  } finally {
    clearTimeout(timeout);
  }
}