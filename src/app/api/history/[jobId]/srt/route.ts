import { NextResponse } from "next/server";
import { buildContentDisposition } from "@/lib/file-utils";
import { buildSrtFromManifest, type SrtPreset } from "@/lib/audio/srt-utils";
import { readJobChunkManifest, validateJobId } from "@/lib/storage/job-chunk-store";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await context.params;
  if (!validateJobId(jobId)) {
    return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
  }

  const manifest = await readJobChunkManifest(jobId);
  if (!manifest || manifest.chunks.length === 0) {
    return NextResponse.json(
      { error: "Subtitle timing data is not available for this job." },
      { status: 404 }
    );
  }

  const url = new URL(request.url);
  const rawPreset = url.searchParams.get("preset")?.toLowerCase();
  const preset: SrtPreset = rawPreset === "tiktok" ? "tiktok" : "youtube";

  const srt = buildSrtFromManifest(manifest, preset);
  const stem = (manifest.audioFile || jobId).replace(/\.[^.]+$/, "");

  return new NextResponse(srt, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": buildContentDisposition("attachment", `${stem}_${preset}.srt`),
      "Cache-Control": "no-store"
    }
  });
}
