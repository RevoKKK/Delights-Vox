import { NextResponse } from "next/server";
import {
  EMOTION_PRESETS,
  INLINE_TAG_REGEX,
  PAUSE_PRESETS,
  stripInlineEmotionTags,
  VOCALIZATION_PRESETS
} from "@/lib/emotion-tags";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script-limits";
import { DEFAULT_AUTO_TAG_MODEL, isValidGeminiModelId } from "@/lib/script-rewrite";
import { getGeminiApiKey } from "@/lib/storage/env-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getGeminiRequestTimeout() {
  const parsed = Number(process.env.GEMINI_REQUEST_TIMEOUT || 60000);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 60000;
}

function normalizeForComparison(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim();
}

function stripUnsupportedBrackets(text: string): string {
  return text.replace(/\[[^\]]+\]/g, (token) => {
    INLINE_TAG_REGEX.lastIndex = 0;
    const match = INLINE_TAG_REGEX.exec(token);
    return match && match[0] === token ? token.toLowerCase() : "";
  });
}

function enforceOriginalTextIntegrity(originalPlain: string, candidate: string): string {
  const cleaned = stripUnsupportedBrackets(candidate)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (normalizeForComparison(stripInlineEmotionTags(cleaned)) === normalizeForComparison(originalPlain)) {
    return cleaned;
  }

  // Content-aligned fallback: match non-empty lines sequentially so blank-line shifts never misattach tags
  const origLines = originalPlain.replace(/\r\n/g, "\n").split("\n");
  const candNonEmpty = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({
      raw: line,
      plain: normalizeForComparison(stripInlineEmotionTags(line))
    }));

  let candCursor = 0;

  const rebuilt = origLines.map((origLine) => {
    const origNorm = normalizeForComparison(origLine);
    if (!origNorm) return origLine;

    let matched: { raw: string; plain: string } | undefined;

    // 1. Exact content match searching forward from cursor
    for (let i = candCursor; i < candNonEmpty.length; i += 1) {
      if (candNonEmpty[i].plain === origNorm) {
        matched = candNonEmpty[i];
        candCursor = i + 1;
        return matched.raw;
      }
    }

    // 2. Fallback to current aligned non-empty candidate line — only extract safe boundary tags
    const fallbackCand = candNonEmpty[candCursor];
    if (!fallbackCand) return origLine;
    candCursor += 1;

    const leadingMatch = fallbackCand.raw.match(/^(\s*(?:\[[^\]]+\]\s*)+)/);
    const trailingMatch = fallbackCand.raw.match(/((?:\s*\[[^\]]+\])+)\s*$/);
    const leadingTags = leadingMatch?.[1]?.match(INLINE_TAG_REGEX)?.join(" ") ?? "";
    const trailingTags = trailingMatch?.[1]?.match(INLINE_TAG_REGEX)?.join(" ") ?? "";

    let result = origLine;
    if (leadingTags) result = `${leadingTags} ${result}`;
    if (trailingTags && trailingTags !== leadingTags) result = `${result} ${trailingTags}`;
    return result;
  });

  return rebuilt.join("\n");
}

function buildAutoTagPrompt(plainScript: string): string {
  const emotionTags = EMOTION_PRESETS.filter((item) => item.category === "emotion")
    .map((item) => item.tag)
    .join(", ");
  const deliveryTags = EMOTION_PRESETS.filter((item) => item.category === "delivery")
    .map((item) => item.tag)
    .join(", ");
  const vocalizationTags = VOCALIZATION_PRESETS.map((item) => item.tag).join(", ");
  const pauseTags = PAUSE_PRESETS.map((item) => item.tag).join(", ");

  return [
    "You are a voice-over director preparing a Burmese or English narration script for TTS voice cloning.",
    "TASK: Insert inline voice tags into the script below to give natural pacing, pauses, and subtle emotional delivery.",
    "",
    "STRICT RULES (MUST FOLLOW 100%):",
    "1. DO NOT change, add, delete, translate, correct, or rewrite ANY word, number, punctuation, or line break of the original text.",
    "2. ONLY insert tags from the allowed list below.",
    "3. Place [emotion] and [delivery] tags ONLY at the start of a sentence or paragraph — NEVER in the middle of a sentence. Keep 2–4 consecutive sentences sharing the same emotion, never repeat the same emotion tag back-to-back, and use [pause] tags sparingly only at major dramatic beats (not after every sentence).",
    "4. Output ONLY the tagged script text. Do not include markdown code fences, explanations, or quotes.",
    "",
    "ALLOWED TAGS ONLY:",
    `- Emotions: ${emotionTags}`,
    `- Delivery: ${deliveryTags}`,
    `- Vocalizations: ${vocalizationTags}`,
    `- Pauses: ${pauseTags}`,
    "",
    "ORIGINAL SCRIPT:",
    plainScript
  ].join("\n");
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { script?: string; model?: string };
    const rawScript = typeof body.script === "string" ? body.script : "";
    const plainScript = stripInlineEmotionTags(rawScript).trim();
    const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
    const model =
      requestedModel && isValidGeminiModelId(requestedModel) ? requestedModel : DEFAULT_AUTO_TAG_MODEL;

    if (!plainScript || plainScript.length < 10) {
      return NextResponse.json(
        { ok: false, error: "Please enter at least 10 characters of script before using Auto Add." },
        { status: 400 }
      );
    }

    if (rawScript.length > MAX_SCRIPT_CHARACTERS) {
      return NextResponse.json(
        { ok: false, error: `Script must be ${MAX_SCRIPT_CHARACTERS.toLocaleString()} characters or fewer.` },
        { status: 400 }
      );
    }

    const apiKey = await getGeminiApiKey();
    if (!apiKey) {
      return NextResponse.json(
        { ok: false, code: "MISSING_API_KEY", error: "Gemini API key is not configured yet." },
        { status: 400 }
      );
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), getGeminiRequestTimeout());

    let geminiResponse: Response;
    try {
      geminiResponse = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [{ text: buildAutoTagPrompt(plainScript) }]
            }
          ],
          generationConfig: {
            temperature: 0.2
          }
        }),
        signal: controller.signal
      });
    } catch (caught) {
      if (caught instanceof Error && caught.name === "AbortError") {
        return NextResponse.json(
          { ok: false, error: "Gemini Auto Add timed out. Try a faster model or shorter script." },
          { status: 504 }
        );
      }
      throw caught;
    } finally {
      clearTimeout(timeout);
    }

    const payload = (await geminiResponse.json().catch(() => ({}))) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      error?: { message?: string };
    };

    if (!geminiResponse.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: payload.error?.message || "Gemini API request failed. Please check your API key or model."
        },
        { status: geminiResponse.status >= 400 && geminiResponse.status < 500 ? 400 : 502 }
      );
    }

    const rawText =
      payload.candidates?.[0]?.content?.parts
        ?.map((part) => part.text ?? "")
        .join("")
        .trim() || "";

    if (!rawText) {
      return NextResponse.json(
        { ok: false, error: "Gemini returned an empty response. Please try again." },
        { status: 502 }
      );
    }

    const unwrapped = rawText.replace(/^```[\w-]*\n?/, "").replace(/\n?```$/, "").trim();
    const safeTaggedScript = enforceOriginalTextIntegrity(plainScript, unwrapped);
    const matches = safeTaggedScript.match(INLINE_TAG_REGEX);
    const tagCount = matches ? matches.length : 0;

    return NextResponse.json({
      ok: true,
      model,
      taggedScript: safeTaggedScript,
      tagCount
    });
  } catch (caught) {
    return NextResponse.json(
      { ok: false, error: caught instanceof Error ? caught.message : "Could not auto-add voice tags." },
      { status: 500 }
    );
  }
}