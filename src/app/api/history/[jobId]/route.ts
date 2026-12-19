import { NextResponse } from "next/server";
import { readJobChunkManifest, readJobReferenceDataUrl } from "@/lib/storage/job-chunk-store";
import { deleteJob, getJob, renameJob } from "@/lib/storage/job-store";
import { findProjectDirSync, readProjectOriginalScript } from "@/lib/storage/project-store";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;
  const job = await getJob(jobId);
  if (!job) {
    return NextResponse.json({ error: "History item not found" }, { status: 404 });
  }

  const projectDir = findProjectDirSync(job.id);
  const [originalScript, manifest] = await Promise.all([
    projectDir ? readProjectOriginalScript(projectDir) : Promise.resolve(""),
    readJobChunkManifest(job.id)
  ]);

  let referenceAudio:
    | { dataUrl: string; filename: string; mimeType: string; size: number }
    | undefined;
  if (!job.voiceProfileId && manifest?.referenceFile) {
    const dataUrl = await readJobReferenceDataUrl(manifest);
    if (dataUrl) {
      const base64Part = dataUrl.split(",")[1] || "";
      referenceAudio = {
        dataUrl,
        filename: manifest.referenceFilename || manifest.referenceFile,
        mimeType: manifest.referenceMimeType || "audio/wav",
        size: Math.floor((base64Part.length * 3) / 4)
      };
    }
  }

  return NextResponse.json({
    jobId: job.id,
    title: job.title,
    projectFolder: job.projectFolder,
    originalScript,
    status: job.status,
    completedChunks: job.completedChunks ?? 0,
    totalChunks: job.totalChunks ?? 0,
    progressMessage: job.progressMessage ?? "",
    audioFile: job.audioFile,
    audioUrl: job.audioFile
      ? `/api/audio/${encodeURIComponent(job.audioFile)}?jobId=${encodeURIComponent(job.id)}`
      : undefined,
    speed: job.speed ?? manifest?.speed ?? 1,
    emotion: job.emotion ?? manifest?.emotion ?? "neutral",
    styleIntensity: job.styleIntensity ?? manifest?.styleIntensity ?? "subtle",
    cloneMode: job.cloneMode ?? manifest?.cloneMode ?? "high_fidelity",
    cloneStrength: job.cloneStrength ?? manifest?.cloneStrength ?? 2.0,
    inferenceTimesteps: job.inferenceTimesteps ?? manifest?.inferenceTimesteps ?? 20,
    denoiseReference: job.denoiseReference ?? manifest?.denoiseReference ?? false,
    normalizeText: job.normalizeText ?? manifest?.normalizeText ?? true,
    voiceProfileId: job.voiceProfileId ?? "",
    voiceDescription: job.voiceDescription ?? manifest?.voiceDescription ?? "",
    referenceAudio,
    loudnessTarget: job.loudnessTarget ?? manifest?.loudnessTarget ?? "youtube",
    error: job.error,
    provider: job.provider,
    createdAt: job.createdAt
  });
}

export async function PATCH(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;

  let body: { title?: unknown };
  try {
    body = (await request.json()) as { title?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  if (typeof body.title !== "string" || !body.title.trim()) {
    return NextResponse.json({ ok: false, error: "Title is required" }, { status: 400 });
  }

  try {
    const updated = await renameJob(jobId, body.title);
    return NextResponse.json({ ok: true, job: updated });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return NextResponse.json({ ok: false, error: "History item not found" }, { status: 404 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Could not rename history item" },
      { status: 400 }
    );
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;

  try {
    const deleted = await deleteJob(jobId);
    return NextResponse.json({
      ok: true,
      deleted
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return NextResponse.json({ ok: false, error: "History item not found" }, { status: 404 });
    }

    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Could not delete history item" },
      { status: 400 }
    );
  }
}
