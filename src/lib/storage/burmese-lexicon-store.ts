import fs from "node:fs/promises";
import { burmeseLexiconFile, ensureDataDirs, idStamp } from "../file-utils";
import type { BurmeseLexiconEntry } from "../types";

export interface BurmeseLexiconFile {
  revision: string;
  entries: BurmeseLexiconEntry[];
}

export const BURMESE_LEXICON_STARTER_PRESET: BurmeseLexiconEntry[] = [
  { source: "AI", spoken: "အေအိုင်", note: "Abbreviation" },
  { source: "CEO", spoken: "စီအီးအို", note: "Abbreviation" },
  { source: "UI", spoken: "ယူအိုင်", note: "Abbreviation" },
  { source: "UX", spoken: "ယူအိတ်စ်", note: "Abbreviation" },
  { source: "PDF", spoken: "ပီဒီအက်ဖ်", note: "File format" },
  { source: "FAQ", spoken: "အက်ဖ်အေကျူ", note: "Abbreviation" },
  { source: "IQ", spoken: "အိုင်ကျူ", note: "Abbreviation" },
  { source: "EQ", spoken: "အီးကျူ", note: "Abbreviation" },
  { source: "ADHD", spoken: "အေဒီအိပ်ချ်ဒီ", note: "Psychology term" },
  { source: "DNA", spoken: "ဒီအန်အေ", note: "Science term" },
  { source: "MMK", spoken: "ကျပ်", note: "Currency" },
  { source: "USD", spoken: "အမေရိကန် ဒေါ်လာ", note: "Currency" },
  { source: "YouTube", spoken: "ယူကျု", note: "Platform" },
  { source: "Facebook", spoken: "ဖေ့စ်ဘွတ်ခ်", note: "Platform" },
  { source: "TikTok", spoken: "တစ်တော့ခ်", note: "Platform" },
  { source: "Messenger", spoken: "မက်ဆင်ဂျာ", note: "Platform" },
  { source: "Viber", spoken: "ဗိုက်ဘာ", note: "Platform" },
  { source: "Google", spoken: "ဂူဂဲလ်", note: "Brand" },
  { source: "Wi-Fi", spoken: "ဝိုင်ဖိုင်", note: "Tech term" },
  { source: "Email", spoken: "အီးမေးလ်", note: "Tech term" },
  { source: "Online", spoken: "အွန်လိုင်း", note: "Common loanword" },
  { source: "Podcast", spoken: "ပေါ့ဒ်ကတ်စ်", note: "Media term" },
  { source: "Placebo", spoken: "ပလာစီဘို", note: "Science term" },
  { source: "Phonics", spoken: "ဖိုးနစ်", note: "Education term" }
];

const emptyLexicon: BurmeseLexiconFile = { revision: "builtin", entries: [] };

export async function readBurmeseLexicon(): Promise<BurmeseLexiconFile> {
  await ensureDataDirs();
  try {
    const raw = await fs.readFile(burmeseLexiconFile, "utf8");
    if (!raw.trim()) return emptyLexicon;
    const parsed = JSON.parse(raw) as BurmeseLexiconFile;
    return {
      revision: parsed.revision || "builtin",
      entries: Array.isArray(parsed.entries) ? parsed.entries : []
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return emptyLexicon;
    throw error;
  }
}

export async function writeBurmeseLexicon(entries: BurmeseLexiconEntry[]): Promise<BurmeseLexiconFile> {
  await ensureDataDirs();
  const cleanedEntries = entries.map((entry) => ({
    source: entry.source.trim(),
    spoken: entry.spoken.trim(),
    ...(entry.note?.trim() ? { note: entry.note.trim() } : {})
  }));
  const lexicon: BurmeseLexiconFile = { revision: `lexicon_${idStamp()}`, entries: cleanedEntries };
  const temporaryPath = `${burmeseLexiconFile}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(lexicon, null, 2)}\n`, "utf8");
    await fs.rename(temporaryPath, burmeseLexiconFile);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return lexicon;
}

export async function mergeStarterBurmeseLexicon(): Promise<BurmeseLexiconFile & { addedCount: number }> {
  const current = await readBurmeseLexicon();
  const existingKeys = new Set(
    current.entries.map((entry) => entry.source.trim().toLocaleLowerCase())
  );

  const additions = BURMESE_LEXICON_STARTER_PRESET.filter(
    (preset) => !existingKeys.has(preset.source.trim().toLocaleLowerCase())
  );

  if (additions.length === 0) {
    return { ...current, addedCount: 0 };
  }

  const saved = await writeBurmeseLexicon([...current.entries, ...additions]);
  return { ...saved, addedCount: additions.length };
}
