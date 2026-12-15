import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  EMOTION_PRESETS,
  INLINE_TAG_REGEX,
  PAUSE_PRESETS,
  stripInlineEmotionTags,
  VOCALIZATION_PRESETS
} from "@/lib/emotion-tags";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveGeminiApiKey(): Promise<string> {
  try {
    const envPath = path.join(process.cwd(), ".env.local");
    const content = await readFile(envPath, "utf8");
    const match = content.match(/^\s*GEMINI_API_KEY\s*=\s*(.+)\s*$/m);
    if (match?.[1]) {
      const cleaned = match[1].trim().replace(/^["']|["']$/g, "");
      if (cleaned) return cleaned;
    }
  } catch {
    // Fallback to process.env below
  }

  return (process.env.GEMINI_API_KEY || "").trim();
}

function normalizeForComparison(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim();
}

function stripUnsupportedBrackets(text: string): string {
  return text.replace(/\[[^\]]+\]/g, (token) => {
    const valid = token.match(INLINE_TAG_REGEX);
    return valid && valid[0] === token ? token : "";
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

  // Paragraph-level safety fallback: never allow even a single original word to change
  const origLines = originalPlain.replace(/\r\n/g, "\n").split("\n");
  const candLines = cleaned.split("\n");

  const rebuilt = origLines.map((origLine, index) => {
    const trimmedOrig = origLine.trim();
    if (!trimmedOrig) return origLine;

    const candLine = candLines[index] ?? "";
    if (normalizeForComparison(stripInlineEmotionTags(candLine)) === normalizeForComparison(origLine)) {
      return candLine;
    }

    // Preserve only valid leading/trailing tags from the candidate line onto the untouched original line
    const leadingMatch = candLine.match(/^(\s*(?:\[[^\]]+\]\s*)+)/);
    const trailingMatch = candLine.match(/((?:\s*\[[^\]]+\])+)\s*$/);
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
    "3. Keep tags tasteful and natural — do not over-tag every sentence. Use 1 emotion/delivery tag when tone shifts, and natural pause tags between key beats.",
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
    const body = (await request.json()) as { script?: string };
    const rawScript = typeof body.script === "string" ? body.script : "";
    const plainScript = stripInlineEmotionTags(rawScript).trim();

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

    const apiKey = await resolveGeminiApiKey();
    if (!apiKey) {
      return NextResponse.json(
        { ok: false, code: "MISSING_API_KEY", error: "Gemini API key is not configured yet." },
        { status: 400 }
      );
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const geminiResponse = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
      })
    });

    const payload = (await geminiResponse.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      error?: { message?: string };
    };

    if (!geminiResponse.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: payload.error?.message || "Gemini API request failed. Please check your API key."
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