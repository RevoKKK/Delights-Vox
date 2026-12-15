import { NextResponse } from "next/server";
import { readJobChunkManifest } from "@/lib/storage/job-chunk-store";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await context.params;
  const manifest = await readJobChunkManifest(jobId);

  if (!manifest) {
    return NextResponse.json({ available: false, chunks: [] });
  }

  return NextResponse.json({
    available: true,
    jobId: manifest.jobId,
    audioFile: manifest.audioFile,
    updatedAt: manifest.updatedAt,
    chunks: manifest.chunks
  });
}