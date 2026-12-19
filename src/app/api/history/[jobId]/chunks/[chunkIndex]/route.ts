import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import {
  clampChunkSpeed,
  MAX_CHUNK_SPEED,
  MIN_CHUNK_SPEED,
  timeStretchPcm24WavBuffer
} from "@/lib/audio/audio-utils";
import { RemoteProviderError } from "@/lib/providers/hf-utils";
import { switchJobChunkTake, updateJobChunkPause, updateJobChunkSpeed } from "@/lib/providers/voxcpm2-provider";
import { readJobChunkManifest, resolveJobChunkWavPath } from "@/lib/storage/job-chunk-store";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string; chunkIndex: string }> }
) {
  const { jobId, chunkIndex } = await context.params;
  const index = Number(chunkIndex);
  if (!Number.isInteger(index) || index < 0) {
    return NextResponse.json({ error: "Invalid chunk index." }, { status: 400 });
  }

  const manifest = await readJobChunkManifest(jobId);
  const entry = manifest?.chunks[index];
  if (!manifest || !entry) {
    return NextResponse.json({ error: "Chunk audio not found." }, { status: 404 });
  }

  const searchParams = new URL(request.url).searchParams;
  const takeIdParam = searchParams.get("takeId");
  const speedParam = searchParams.get("speed");
  let targetFile = entry.file;
  let effectiveSpeed = clampChunkSpeed(entry.speed);

  if (takeIdParam !== null && takeIdParam.trim() !== "") {
    const requestedTakeId = Number(takeIdParam);
    if (!Number.isInteger(requestedTakeId) || requestedTakeId <= 0) {
      return NextResponse.json({ error: "Invalid takeId." }, { status: 400 });
    }
    const matchedTake = entry.takeHistory.find((item) => item.id === requestedTakeId);
    if (!matchedTake) {
      return NextResponse.json({ error: `Take #${requestedTakeId} not found.` }, { status: 404 });
    }
    targetFile = matchedTake.file;
    // Play raw take untouched for A/B comparison unless a preview speed is explicitly requested.
    effectiveSpeed = 1;
  }

  if (speedParam !== null && speedParam.trim() !== "") {
    const requestedSpeed = Number(speedParam);
    if (!Number.isFinite(requestedSpeed)) {
      return NextResponse.json({ error: "Invalid speed value." }, { status: 400 });
    }
    effectiveSpeed = clampChunkSpeed(requestedSpeed);
  }

  try {
    const filePath = resolveJobChunkWavPath(jobId, targetFile);
    let bytes: Buffer = await fs.readFile(filePath);
    if (Math.abs(effectiveSpeed - 1) >= 0.005) {
      bytes = timeStretchPcm24WavBuffer(bytes, effectiveSpeed);
    }

    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "audio/wav",
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store"
      }
    });
  } catch {
    return NextResponse.json({ error: "Chunk WAV file missing." }, { status: 404 });
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ jobId: string; chunkIndex: string }> }
) {
  const { jobId, chunkIndex } = await context.params;
  const index = Number(chunkIndex);
  if (!Number.isInteger(index) || index < 0) {
    return NextResponse.json({ ok: false, error: "Invalid chunk index." }, { status: 400 });
  }

  let body: { takeId?: unknown; speed?: unknown; pauseAfterMs?: unknown };
  try {
    body = (await request.json()) as { takeId?: unknown; speed?: unknown; pauseAfterMs?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON request body." }, { status: 400 });
  }

  if (body.pauseAfterMs !== undefined) {
    let pauseMs: number | null = null;
    if (body.pauseAfterMs !== null && body.pauseAfterMs !== "") {
      const parsed = Number(body.pauseAfterMs);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5000) {
        return NextResponse.json(
          { ok: false, error: "Pause must be between 0.1s and 5.0s (or Auto)." },
          { status: 400 }
        );
      }
      pauseMs = parsed > 0 ? Math.round(parsed) : null;
    }

    try {
      const result = await updateJobChunkPause(jobId, index, pauseMs);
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
            : "Could not update segment pause.";
      return NextResponse.json({ ok: false, error: message }, { status: 500 });
    }
  }

  if (body.speed !== undefined) {
    const speed = Number(body.speed);
    if (!Number.isFinite(speed) || speed < MIN_CHUNK_SPEED || speed > MAX_CHUNK_SPEED) {
      return NextResponse.json(
        {
          ok: false,
          error: `Speed must be between ${MIN_CHUNK_SPEED.toFixed(2)}x and ${MAX_CHUNK_SPEED.toFixed(2)}x.`
        },
        { status: 400 }
      );
    }

    try {
      const result = await updateJobChunkSpeed(jobId, index, speed);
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
            : "Could not update chunk speed.";
      return NextResponse.json({ ok: false, error: message }, { status: 500 });
    }
  }

  const takeId = Number(body.takeId);
  if (!Number.isInteger(takeId) || takeId <= 0) {
    return NextResponse.json({ ok: false, error: "A valid takeId or speed is required." }, { status: 400 });
  }

  try {
    const result = await switchJobChunkTake(jobId, index, takeId);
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
          : "Could not switch chunk take.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}