import { NextResponse } from "next/server";
import { preprocessReferenceAudioBuffer } from "@/lib/audio/audio-utils";
import { getVoiceProfile } from "@/lib/storage/voice-profile-store";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { dataUrl?: string; profileId?: string };
    let dataUrl = typeof body.dataUrl === "string" && body.dataUrl.startsWith("data:audio/")
      ? body.dataUrl
      : undefined;

    if (!dataUrl && typeof body.profileId === "string" && /^profile_[a-zA-Z0-9_-]+$/.test(body.profileId)) {
      const stored = await getVoiceProfile(body.profileId);
      if (stored?.referenceAudio?.dataUrl?.startsWith("data:audio/")) {
        dataUrl = stored.referenceAudio.dataUrl;
      }
    }

    if (!dataUrl) {
      return NextResponse.json({ error: "No reference audio available for preview." }, { status: 400 });
    }

    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx <= 0) {
      return NextResponse.json({ error: "Invalid reference audio data." }, { status: 400 });
    }

    const rawBytes = Buffer.from(dataUrl.slice(commaIdx + 1), "base64");
    const result = await preprocessReferenceAudioBuffer(rawBytes);
    return new NextResponse(new Uint8Array(result.wav), {
      status: 200,
      headers: {
        "Content-Type": result.cleaned ? "audio/wav" : "application/octet-stream",
        "X-Delights-Cleaned": result.cleaned ? "1" : "0",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to preview cleaned reference audio." },
      { status: 500 }
    );
  }
}
