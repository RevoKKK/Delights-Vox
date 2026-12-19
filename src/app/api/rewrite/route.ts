import { NextResponse } from "next/server";
import { z } from "zod";
import {
  EMOTION_PRESETS,
  INLINE_TAG_REGEX,
  PAUSE_PRESETS,
  parseVoiceVocalization,
  stripInlineEmotionTags,
  VOCALIZATION_PRESETS,
  VOXCPM2_VOCALIZATION_TAGS
} from "@/lib/script/emotion-tags";
import {
  DEFAULT_REWRITE_MODEL,
  isValidGeminiModelId
} from "@/lib/script/script-rewrite";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script/script-limits";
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
  rewriteText: z.boolean().optional(),
  includeEmotion: z.boolean().optional(),
  includePause: z.boolean().optional(),
  includeVocalization: z.boolean().optional(),
  autoEmotionTags: z.boolean().optional()
});

interface RewriteOptions {
  keepBurmese: boolean;
  rewriteText: boolean;
  includeEmotion: boolean;
  includePause: boolean;
  includeVocalization: boolean;
}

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

function resolveOptions(input: z.infer<typeof requestSchema>): RewriteOptions {
  const legacyTags = input.autoEmotionTags;
  return {
    keepBurmese: input.keepBurmese ?? true,
    rewriteText: input.rewriteText ?? true,
    includeEmotion: input.includeEmotion ?? (legacyTags ?? true),
    includePause: input.includePause ?? (legacyTags ?? true),
    includeVocalization: input.includeVocalization ?? (legacyTags ?? true)
  };
}

function normalizeForComparison(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim();
}

function canonicalizeAllowedTag(token: string, options: RewriteOptions): string {
  INLINE_TAG_REGEX.lastIndex = 0;
  const match = INLINE_TAG_REGEX.exec(token);
  if (!match || match[0] !== token) return "";

  const inner = match[1].trim().toLowerCase().replace(/\s+/g, " ");
  if (inner.startsWith("pause") || inner === "short pause" || inner === "long pause") {
    return options.includePause ? token.toLowerCase() : "";
  }

  if (/^question-(ah|ei|en|oh)$/.test(inner)) {
    return options.includeVocalization ? `[Question-${inner.slice("question-".length)}]` : "";
  }
  if (inner === "surprise-yo") {
    return options.includeVocalization ? "[Surprise-yo]" : "";
  }

  const vocalization = parseVoiceVocalization(inner);
  if (vocalization) {
    return options.includeVocalization ? VOXCPM2_VOCALIZATION_TAGS[vocalization] : "";
  }

  return options.includeEmotion ? token.toLowerCase() : "";
}

function sanitizeBracketTags(text: string, options: RewriteOptions): { cleaned: string; tagCount: number } {
  let tagCount = 0;
  const cleaned = text
    .replace(/\[[^\]]+\]/g, (token) => {
      const kept = canonicalizeAllowedTag(token, options);
      if (kept) tagCount += 1;
      return kept;
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { cleaned, tagCount };
}

function enforceOriginalTextIntegrity(originalPlain: string, candidate: string, options: RewriteOptions): string {
  const cleaned = candidate
    .replace(/\[[^\]]+\]/g, (token) => canonicalizeAllowedTag(token, options))
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (normalizeForComparison(stripInlineEmotionTags(cleaned)) === normalizeForComparison(originalPlain)) {
    return cleaned;
  }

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

    for (let i = candCursor; i < candNonEmpty.length; i += 1) {
      if (candNonEmpty[i].plain === origNorm) {
        candCursor = i + 1;
        return candNonEmpty[i].raw;
      }
    }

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

function buildTagGuidance(options: RewriteOptions): string {
  const hasAnyTag = options.includeEmotion || options.includePause || options.includeVocalization;
  if (!hasAnyTag) {
    return "Do not add headings, markdown, bullet points, explanations, scene labels, speaker labels, or any square-bracket [...] tags or directions.";
  }

  const emotionTags = EMOTION_PRESETS.filter((item) => item.category === "emotion")
    .map((item) => item.tag)
    .join(", ");
  const deliveryTags = EMOTION_PRESETS.filter((item) => item.category === "delivery")
    .map((item) => item.tag)
    .join(", ");
  const vocalizationTags = VOCALIZATION_PRESETS.map((item) => item.tag).join(", ");
  const pauseTags = PAUSE_PRESETS.map((item) => item.tag).join(", ");

  const allowlist: string[] = [];
  const rules: string[] = [];

  if (options.includeEmotion) {
    allowlist.push(`- Emotions (persistent until changed; reset with [neutral]): ${emotionTags}`);
    allowlist.push(`- Delivery Styles (persistent until changed; reset with [neutral]): ${deliveryTags}`);
    rules.push(
      "- Place [emotion] and [delivery] tags ONLY at the start of a sentence or paragraph — NEVER in the middle of a sentence. Keep 2–4 consecutive sentences sharing the same tone, reset to [neutral] after emotional peaks, and never repeat the same emotion tag back-to-back."
    );
  } else {
    rules.push("- DO NOT insert any [emotion] or [delivery] tags.");
  }

  if (options.includeVocalization) {
    allowlist.push(`- Native VoxCPM2 Vocalizations (inline, do not split chunks): ${vocalizationTags}`);
    rules.push(
      "- Use native vocalizations sparingly only where genuinely fitting (1–2 in short scripts, 2–4 in long scripts), using exact spelling and capitalization. They may be placed at a sentence start or naturally inline."
    );
  } else {
    rules.push("- DO NOT insert any vocalization tags such as [sigh], [laughing], or [Uhm].");
  }

  if (options.includePause) {
    allowlist.push(`- Pauses: ${pauseTags}`);
    rules.push(
      "- Do NOT insert [pause] tags after every sentence; use them selectively only for deliberate dramatic beats, reveals, or major topic transitions (never before the first word)."
    );
  } else {
    rules.push("- DO NOT insert any [pause ...] tags.");
  }

  return [
    "Insert inline voice tags ONLY from this exact allowlist:",
    ...allowlist,
    "Tagging rules:",
    ...rules,
    "- NEVER invent custom bracketed tags outside the allowlist (no [music], [SFX], [narrator], [scene], [deep breath], [clears throat], etc.).",
    "- Do not add headings, markdown, bullet points, or explanations."
  ].join("\n");
}

function buildPrompt(input: z.infer<typeof requestSchema>, options: RewriteOptions, sourceScript: string) {
  const tagInstructions = buildTagGuidance(options);

  if (!options.rewriteText) {
    return [
      "You are a voice-over director preparing a Burmese or English narration script for VoxCPM2 TTS voice cloning.",
      "TASK: Insert ONLY the allowed inline voice tags into the script below WITHOUT rewriting or changing a single word.",
      "STRICT INTEGRITY RULE: DO NOT change, add, delete, translate, correct, or rewrite ANY word, number, punctuation, or line break of the original text.",
      tagInstructions,
      "Output ONLY the tagged script text. Do not include markdown code fences, explanations, or quotes.",
      input.title ? `Title context: ${input.title}` : "",
      "Original script:",
      sourceScript
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  const languageInstruction = options.keepBurmese
    ? "Keep the rewritten script in Burmese/Myanmar language. Do not translate it into English."
    : "Keep the original language unless the text clearly asks for another language.";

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
    sourceScript
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function callGemini(input: z.infer<typeof requestSchema>) {
  const options = resolveOptions(input);
  const hasAnyTag = options.includeEmotion || options.includePause || options.includeVocalization;

  if (!options.rewriteText && !hasAnyTag) {
    return NextResponse.json(
      {
        status: "failed",
        error: "Enable at least one option (Rewrite, Emotion, Pause, or Vocalization)."
      },
      { status: 400 }
    );
  }

  const plainSource = stripInlineEmotionTags(input.script).trim();
  if (!options.rewriteText && plainSource.length < 10) {
    return NextResponse.json(
      {
        status: "failed",
        error: "Please enter at least 10 characters of spoken text before adding tags."
      },
      { status: 400 }
    );
  }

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

  const sourceScript = options.rewriteText ? input.script : plainSource;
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
          parts: [{ text: buildPrompt(input, options, sourceScript) }]
        }
      ],
      generationConfig: {
        temperature: options.rewriteText ? 0.45 : 0.2,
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
        error: options.rewriteText ? "Gemini script rewrite failed." : "Gemini auto-tag failed.",
        message: json.error?.message || "Gemini returned an error."
      },
      { status: response.status }
    );
  }

  const rawOutput = json.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
  if (!rawOutput) {
    return NextResponse.json(
      {
        status: "failed",
        error: "Gemini returned an empty response.",
        message: "Try a different model or shorten the script."
      },
      { status: 502 }
    );
  }

  const unwrapped = rawOutput.replace(/^```[\w-]*\n?/, "").replace(/\n?```$/, "").trim();
  let rewrittenScript: string;
  let tagCount = 0;

  if (!options.rewriteText) {
    rewrittenScript = enforceOriginalTextIntegrity(plainSource, unwrapped, options);
    const matches = rewrittenScript.match(INLINE_TAG_REGEX);
    tagCount = matches ? matches.length : 0;
  } else {
    const sanitized = sanitizeBracketTags(unwrapped, options);
    rewrittenScript = sanitized.cleaned;
    tagCount = sanitized.tagCount;
  }

  return NextResponse.json({
    status: "completed",
    title: input.title || (options.rewriteText ? "Narration Rewrite" : "Tagged Script"),
    originalCharacterCount: input.script.length,
    rewrittenCharacterCount: rewrittenScript.length,
    model: input.model,
    rewriteText: options.rewriteText,
    autoEmotionTags: hasAnyTag,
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
          error: "Gemini request timed out.",
          message: "Try a faster model or split a very long script."
        },
        { status: 504 }
      );
    }

    return NextResponse.json(
      {
        status: "failed",
        error: "Could not process script.",
        message: error instanceof Error ? error.message : "Unknown error"
      },
      { status: 500 }
    );
  }
}
