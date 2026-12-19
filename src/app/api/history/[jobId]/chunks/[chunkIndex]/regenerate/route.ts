import { NextResponse } from "next/server";
import { z } from "zod";
import {
  normalizeVoiceEmotion,
  VOICE_EMOTIONS,
  parseVoiceVocalization,
  type VoiceVocalization,
  type VoiceEmotion
} from "@/lib/script/emotion-tags";
import { RemoteProviderError } from "@/lib/providers/hf-utils";
import { regenerateSingleJobChunk } from "@/lib/providers/voxcpm2-provider";

export const runtime = "nodejs";

const emotionOverrideSchema = z
  .union([z.enum(VOICE_EMOTIONS), z.literal("energetic")])
  .transform((value): VoiceEmotion => normalizeVoiceEmotion(value));

const regenerateBodySchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Segment text cannot be empty")
    .max(1000, "Segment text must be 1,000 characters or fewer")
    .optional(),
  emotion: emotionOverrideSchema.optional(),
  vocalizations: z
    .array(z.string())
    .max(3, "Select at most 3 vocalization cues")
    .transform((items) =>
      items
        .map((item) => parseVoiceVocalization(item))
        .filter((item): item is VoiceVocalization => item !== null)
    )
    .optional(),
  seedOffset: z.number().int().min(1).max(100).optional()
});

export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string; chunkIndex: string }> }
) {
  const { jobId, chunkIndex } = await context.params;
  const index = Number(chunkIndex);
  if (!Number.isInteger(index) || index < 0) {
    return NextResponse.json({ ok: false, error: "Invalid chunk index." }, { status: 400 });
  }

  let rawBody: unknown = {};
  try {
    const textBody = await request.text();
    if (textBody.trim()) {
      rawBody = JSON.parse(textBody);
    }
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON request body." }, { status: 400 });
  }

  const parsed = regenerateBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(". ");
    return NextResponse.json({ ok: false, error: message || "Invalid regenerate options." }, { status: 400 });
  }

  try {
    const result = await regenerateSingleJobChunk(jobId, index, {
      text: parsed.data.text,
      emotion: parsed.data.emotion,
      vocalizations: parsed.data.vocalizations,
      seedOffset: parsed.data.seedOffset ?? 1
    });

    return NextResponse.json({
      ok: true,
      jobId,
      audioFile: result.manifest.audioFile,
      updatedAt: result.manifest.updatedAt,
      chunk: result.updatedChunk,
      chunks: result.manifest.chunks
    });
  } catch (error) {
    const message =
      error instanceof RemoteProviderError
        ? error.publicMessage
        : error instanceof Error
          ? error.message
          : "Could not regenerate segment.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}