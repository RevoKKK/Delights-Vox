export interface GeminiModelOption {
  id: string;
  label: string;
  tier?: "free" | "paid";
  note?: string;
}

export const DEFAULT_REWRITE_MODEL = "gemini-3.8-flash";
export const DEFAULT_AUTO_TAG_MODEL = "gemini-3.5-flash-lite";

export const GEMINI_REWRITE_MODELS: readonly GeminiModelOption[] = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Recommended)", tier: "free" },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Fast & Sharp)", tier: "free" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Fastest)", tier: "free" },
  { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash", tier: "free" },
  { id: "gemini-4-neon", label: "Gemini 4 Neon (High Nuance · Paid)", tier: "paid" },
  { id: "gemini-4-argon", label: "Gemini 4 Argon (Frontier · Paid)", tier: "paid" },
  { id: "gemini-4-carbon", label: "Gemini 4 Carbon (Deep Reasoning · Paid)", tier: "paid" },
  { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro Preview (Paid)", tier: "paid" }
] as const;

export type GeminiRewriteModel = string;

const GEMINI_MODEL_ID_REGEX = /^gemini-[a-z0-9][a-z0-9._-]{1,80}$/i;

export function isValidGeminiModelId(value: string): boolean {
  return GEMINI_MODEL_ID_REGEX.test(value.trim());
}