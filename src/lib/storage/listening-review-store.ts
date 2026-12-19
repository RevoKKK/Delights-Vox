import fs from "node:fs/promises";
import { atomicWriteFile, ensureDataDirs, localIsoString } from "../file-utils";
import type { ListeningReview } from "../types";
import { findProjectDirSync, getProjectReviewFile, JOB_ID_REGEX } from "./project-store";

function requireReviewPath(jobId: string) {
  if (!JOB_ID_REGEX.test(jobId)) throw new Error("Invalid job id");
  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) {
    const err = new Error("History item not found") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }
  return getProjectReviewFile(projectDir);
}

export async function saveListeningReview(input: Omit<ListeningReview, "overallScore" | "updatedAt">) {
  await ensureDataDirs();
  const overallScore = Math.round(
    ((input.speakerSimilarity + input.burmesePronunciation + input.naturalness + input.noise) / 4) * 20
  );
  const review: ListeningReview = {
    ...input,
    notes: input.notes?.trim() || "",
    overallScore,
    updatedAt: localIsoString()
  };
  await atomicWriteFile(requireReviewPath(input.jobId), `${JSON.stringify(review, null, 2)}\n`);
  return review;
}

export async function readListeningReview(jobId: string): Promise<ListeningReview | undefined> {
  if (!JOB_ID_REGEX.test(jobId)) return undefined;
  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) return undefined;

  try {
    const raw = await fs.readFile(getProjectReviewFile(projectDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<ListeningReview>;
    return {
      jobId,
      speakerSimilarity: Number(parsed.speakerSimilarity || 0),
      burmesePronunciation: Number(parsed.burmesePronunciation || 0),
      naturalness: Number(parsed.naturalness || 0),
      noise: Number(parsed.noise || 0),
      overallScore: Number(parsed.overallScore || 0),
      approval: parsed.approval === "approved" ? "approved" : "review_needed",
      notes: typeof parsed.notes === "string" ? parsed.notes : "",
      updatedAt: parsed.updatedAt || ""
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function deleteListeningReview(jobId: string) {
  if (!JOB_ID_REGEX.test(jobId)) return;
  const projectDir = findProjectDirSync(jobId);
  if (!projectDir) return;
  await fs.rm(getProjectReviewFile(projectDir), { force: true }).catch(() => undefined);
}
