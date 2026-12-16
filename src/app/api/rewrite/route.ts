import { NextResponse } from "next/server";
import { z } from "zod";
import {
  INLINE_TAG_REGEX,
  VOICE_EMOTIONS,
  VOICE_VOCALIZATIONS
} from "@/lib/emotion-tags";
import {
  DEFAULT_REWRITE_MODEL,
  isValidGeminiModelId
} from "@/lib/script-rewrite";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script-limits";
import { getGeminiApiKey } from "@/lib/storage/env-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  title: z.string().trim().max(100).optional().or(z.literal("")),
  script: z
    .string()
    .trim()
    .min(10, "Script must be at least 10 characters")
    .max(MAX_SCRIPT_CHARACTERS, `Script must be ${MAX_SCRIPT_CHARACTERS.toLocaleString()} characters or fewer`),
  model: z
    .string()
    .trim()
    .default(DEFAULT_REWRITE_MODEL)
    .refine(isValidGeminiModelId, "Invalid Gemini model ID"),
  keepBurmese: z.boolean().optional(),
  autoEmotionTags: z.boolean().optional()
});

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: {
    message?: string;
  };
}

class GeminiTimeoutError extends Error {
  constructor() {
    super("Gemini request timed out.");
    this.name = "GeminiTimeoutError";
  }
}

function getGeminiRequestTimeout() {
  const parsed = Number(process.env.GEMINI_REQUEST_TIMEOUT || 60000);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 60000;
}

async function fetchGeminiWithTimeout(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), getGeminiRequestTimeout());

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new GeminiTimeoutError();
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function isSupportedInlineTag(bracketToken: string): boolean {
  INLINE_TAG_REGEX.lastIndex = 0;
  const match = INLINE_TAG_REGEX.exec(bracketToken);
  return Boolean(match && match[0] === bracketToken);
}

/**
 * Strips any unsupported bracketed directions (e.g. [music plays], [SFX]) so the TTS engine
 * never speaks stage cues aloud, while preserving all supported Delights inline tags.
 */
function sanitizeUnsupportedBracketTags(text: string): { cleaned: string; tagCount: number } {
  let tagCount = 0;
  const cleaned = text
    .replace(/\[[^\]]+\]/g, (token) => {
      if (isSupportedInlineTag(token)) {
        tagCount += 1;
        return token.toLowerCase();
      }
      return "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { cleaned, tagCount };
}

function buildPrompt(input: z.infer<typeof requestSchema>) {
  const languageInstruction = input.keepBurmese ?? true
    ? "Keep the rewritten script in Burmese/Myanmar language. Do not translate it into English."
    : "Keep the original language unless the text clearly asks for another language.";

  const tagInstructions = input.autoEmotionTags
    ? [
        "Insert expressive inline voice tags ONLY from this exact allowlist so the voice engine shifts tone naturally:",
        `- Emotions & Delivery (persist until changed; reset with [neutral]): ${VOICE_EMOTIONS.map((e) => `[${e}]`).join(", ")}`,
        `- One-shot Vocalizations (use sparingly, only when genuinely fitting): ${VOICE_VOCALIZATIONS.map((v) => `[${v}]`).join(", ")}`,
        "- Pauses: [pause 0.3s], [pause 0.6s], [pause 1.0s], [pause 1.5s]",
        "Tagging rules for natural, high-consistency voice cloning:",
        "- Keep tagging balanced and restrained (roughly 1 emotion shift per 2–4 sentences or paragraph transition; do NOT tag every single sentence).",
        "- Start normal informative sections with [neutral] or leave them untagged so the cloned voice stays steady, and return to [neutral] after intense moments.",
        "- Place [emotion] and [delivery] tags ONLY at the start of a sentence or paragraph — NEVER in the middle of a sentence.",
        "- Do NOT insert [pause] tags after every sentence; only use them for deliberate dramatic beats or major topic transitions, and never repeat the same emotion tag back-to-back.",
        "- NEVER invent custom bracketed tags outside the allowlist (no [music], [SFX], [narrator], [scene], etc.).",
        "- Do not add headings, markdown, bullet points, or explanations."
      ].join("\n")
    : "Do not add headings, markdown, bullet points, explanations, scene labels, speaker labels, or bracketed directions that a TTS engine might read aloud.";

  return [
    "You are a senior narration script editor for a professional voice-over studio.",
    "Convert the user's original script into a narration-ready reading script.",
    languageInstruction,
    "Do not change the story, category, facts, names, numbers, claims, message, or intent.",
    "Do not add documentary, warm story, brand, social, or any other separate style category.",
    tagInstructions,
    "Polish it for spoken delivery: add natural pauses using punctuation, short sentence breaks, smoother breath points, and clearer emphasis through wording and rhythm.",
    "Keep the output clean enough to paste directly into a TTS voice-over generator.",
    "Avoid making it much longer than the original. Output only the final narration-ready script.",
    input.title ? `Title context: ${input.title}` : "",
    "Original script:",
    input.script
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function callGemini(input: z.infer<typeof requestSchema>) {
  const apiKey = await getGeminiApiKey();
  if (!apiKey) {
    return NextResponse.json(
      {
        status: "failed",
        error: "Gemini API key is not configured.",
        message: "Add GEMINI_API_KEY in Gemini API Settings first."
      },
      { status: 503 }
    );
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:generateContent`;
  const response = await fetchGeminiWithTimeout(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: buildPrompt(input) }]
        }
      ],
      generationConfig: {
        temperature: 0.45,
        topP: 0.9,
        maxOutputTokens: 16384
      }
    })
  });

  let json: GeminiResponse;
  try {
    json = (await response.json()) as GeminiResponse;
  } catch {
    return NextResponse.json(
      { status: "failed", error: "Invalid Gemini response.", message: "Gemini returned a response the app could not parse." },
      { status: 502 }
    );
  }

  if (!response.ok) {
    return NextResponse.json(
      {
        status: "failed",
        error: "Gemini script rewrite failed.",
        message: json.error?.message || "Gemini returned an error."
      },
      { status: response.status }
    );
  }

  const rawRewritten = json.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
  if (!rawRewritten) {
    return NextResponse.json(
      {
        status: "failed",
        error: "Gemini returned an empty rewrite.",
        message: "Try a different model or shorten the script."
      },
      { status: 502 }
    );
  }

  let rewrittenScript = rawRewritten;
  let tagCount = 0;

  if (input.autoEmotionTags) {
    const sanitized = sanitizeUnsupportedBracketTags(rawRewritten);
    rewrittenScript = sanitized.cleaned;
    tagCount = sanitized.tagCount;
  }

  return NextResponse.json({
    status: "completed",
    title: input.title || "Narration Rewrite",
    originalCharacterCount: input.script.length,
    rewrittenCharacterCount: rewrittenScript.length,
    model: input.model,
    autoEmotionTags: Boolean(input.autoEmotionTags),
    tagCount,
    rewrittenScript
  });
}

export async function POST(request: Request) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ status: "failed", error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { status: "failed", error: parsed.error.issues.map((issue) => issue.message).join(". ") },
      { status: 400 }
    );
  }

  try {
    return await callGemini(parsed.data);
  } catch (error) {
    if (error instanceof GeminiTimeoutError) {
      return NextResponse.json(
        {
          status: "failed",
          error: "Gemini script rewrite timed out.",
          message: "Gemini took too long to respond. Try a shorter script or increase GEMINI_REQUEST_TIMEOUT."
        },
        { status: 504 }
      );
    }

    return NextResponse.json(
      {
        status: "failed",
        error: "Gemini script rewrite failed.",
        message: error instanceof Error ? error.message : "Could not rewrite the script."
      },
      { status: 500 }
    );
  }
}