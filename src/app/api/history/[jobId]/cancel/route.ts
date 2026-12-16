import { NextResponse } from "next/server";
import { cancelGenerationJob } from "@/lib/services/generation-service";
import { validateJobId } from "@/lib/storage/job-chunk-store";

export const runtime = "nodejs";

export async function POST(
  _request: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await context.params;
  if (!validateJobId(jobId)) {
    return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
  }

  const cancelled = cancelGenerationJob(jobId);
  if (!cancelled) {
    return NextResponse.json(
      { ok: false, cancelled: false, message: "No active generation job found for this id." },
      { status: 404 }
    );
  }

  return NextResponse.json({
    ok: true,
    cancelled: true,
    message: "Stopping cleanly after the current segment. Completed segments remain cached for resume."
  });
}
