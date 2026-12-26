import type { SpeakerConfig } from "@/lib/types";

export interface SpeakerColorStyle {
  id: string;
  dot: string;
  badge: string;
  border: string;
}

export const SPEAKER_COLOR_PALETTE: SpeakerColorStyle[] = [
  {
    id: "cobalt",
    dot: "bg-blue-500",
    badge: "border-blue-500/35 bg-blue-500/12 text-blue-600 dark:text-blue-300",
    border: "border-l-blue-500"
  },
  {
    id: "violet",
    dot: "bg-violet-500",
    badge: "border-violet-500/35 bg-violet-500/12 text-violet-600 dark:text-violet-300",
    border: "border-l-violet-500"
  },
  {
    id: "emerald",
    dot: "bg-emerald-500",
    badge: "border-emerald-500/35 bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
    border: "border-l-emerald-500"
  },
  {
    id: "amber",
    dot: "bg-amber-500",
    badge: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
    border: "border-l-amber-500"
  },
  {
    id: "rose",
    dot: "bg-rose-500",
    badge: "border-rose-500/35 bg-rose-500/12 text-rose-600 dark:text-rose-300",
    border: "border-l-rose-500"
  },
  {
    id: "cyan",
    dot: "bg-cyan-500",
    badge: "border-cyan-500/35 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300",
    border: "border-l-cyan-500"
  },
  {
    id: "indigo",
    dot: "bg-indigo-500",
    badge: "border-indigo-500/35 bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
    border: "border-l-indigo-500"
  },
  {
    id: "orange",
    dot: "bg-orange-500",
    badge: "border-orange-500/35 bg-orange-500/12 text-orange-600 dark:text-orange-300",
    border: "border-l-orange-500"
  }
];

export function getSpeakerColorStyle(colorId?: string | null, fallbackIndex = 0): SpeakerColorStyle {
  if (colorId) {
    const found = SPEAKER_COLOR_PALETTE.find((item) => item.id === colorId);
    if (found) return found;
  }
  const safeIndex = ((fallbackIndex % SPEAKER_COLOR_PALETTE.length) + SPEAKER_COLOR_PALETTE.length) % SPEAKER_COLOR_PALETTE.length;
  return SPEAKER_COLOR_PALETTE[safeIndex];
}

export function normalizeSpeakerKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function makeSpeakerId(name: string, index: number): string {
  const slug = normalizeSpeakerKey(name)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 20);
  if (slug) return `spk_${slug}_${index + 1}`;
  const hex = Array.from(normalizeSpeakerKey(name).slice(0, 5))
    .map((ch) => ch.charCodeAt(0).toString(16))
    .join("");
  return `spk_${hex || "voice"}_${index + 1}`;
}

export function createSpeakerConfig(index: number, name?: string, voiceProfileId?: string): SpeakerConfig {
  const defaultName = name?.trim() || (index === 0 ? "Host" : index === 1 ? "Guest" : `Speaker ${index + 1}`);
  const defaultPan = index === 0 ? -0.18 : index === 1 ? 0.18 : index % 2 === 0 ? -0.14 : 0.14;
  return {
    id: makeSpeakerId(defaultName, index),
    name: defaultName,
    color: SPEAKER_COLOR_PALETTE[index % SPEAKER_COLOR_PALETTE.length].id,
    voiceMode: "clone",
    voiceProfileId: voiceProfileId || "",
    voiceDescription: "",
    referenceText: "",
    speed: 1,
    emotion: "neutral",
    cloneStrength: 2.0,
    pan: defaultPan
  };
}

const SPEAKER_LINE_RE = /^\s*([^\n:\[\]：]{1,36}?)\s*[:：](.*)$/;
const ONLY_DIGITS_OR_PUNCT_RE = /^[\d\u1040-\u1049\s.,\-_/#()+]+$/;
const NON_SPEAKER_LABELS = new Set([
  "http",
  "https",
  "ftp",
  "mailto",
  "note",
  "notes",
  "tip",
  "tips",
  "example",
  "warning",
  "summary",
  "title",
  "chapter",
  "scene",
  "မှတ်ချက်",
  "ဥပမာ",
  "သတိပြုရန်",
  "အကျဉ်းချုပ်"
]);

export interface DetectedSpeaker {
  name: string;
  key: string;
  turns: number;
}

export function detectSpeakersInScript(script: string, knownNames: string[] = []): DetectedSpeaker[] {
  const normalized = (script || "").replace(/\r\n/g, "\n");
  const knownKeys = new Set(knownNames.map(normalizeSpeakerKey).filter(Boolean));
  const map = new Map<string, DetectedSpeaker>();

  for (const line of normalized.split("\n")) {
    const m = SPEAKER_LINE_RE.exec(line);
    if (!m) continue;
    const label = m[1].trim().replace(/\s+/g, " ");
    const rest = m[2] || "";
    if (!label) continue;
    if (rest.startsWith("//")) continue;
    if (ONLY_DIGITS_OR_PUNCT_RE.test(label)) continue;
    if (/^\d/.test(rest) && label.length <= 4) continue;

    const key = normalizeSpeakerKey(label);
    if (!knownKeys.has(key)) {
      if (NON_SPEAKER_LABELS.has(key)) continue;
      if (label.split(/\s+/).length > 4) continue;
      if (/[။၊?!"'()]/.test(label)) continue;
    }

    const existing = map.get(key);
    if (existing) {
      existing.turns += 1;
    } else {
      map.set(key, { name: label, key, turns: 1 });
    }
  }

  return Array.from(map.values());
}

export const SAMPLE_PODCAST_SCRIPT = `Host: [warm] မင်္ဂလာပါဗျာ။ ဒီနေ့ podcast မှာ ကျွန်တော်တို့ အတူတူ ဆွေးနွေးသွားမယ့် အကြောင်းအရာကတော့ စိတ်ဝင်စားဖို့ အရမ်းကောင်းပါတယ်။
Guest: [cheerful] ဟုတ်ကဲ့ ဖိတ်ခေါ်ပေးလို့ ကျေးဇူးတင်ပါတယ်။ [chuckle] ဒီနေ့တော့ လက်တွေ့အသုံးဝင်မယ့် အချက်လေးတွေကို အေးအေးဆေးဆေး ပြောပြပေးသွားပါမယ်။
Host: [curious] အဲဒါဆို ပထမဆုံး မေးခွန်းလေးနဲ့ စလိုက်ကြရအောင်။`;
