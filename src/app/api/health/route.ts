import { NextResponse } from "next/server";
import { getActiveGenerationJobIds } from "@/lib/services/generation-service";

export const runtime = "nodejs";

export async function GET() {
  const activeJobs = getActiveGenerationJobIds();
  return NextResponse.json({
    ok: true,
    service: "delights-vox",
    storage: "markdown-local",
    runtime: "nextjs-node",
    generating: activeJobs.length > 0,
    activeJobs
  });
}
