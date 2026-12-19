import type { BurmeseNormalizationChange } from "../types";

const MAX_LOGGED_NUMBER_CHANGES = 80;

const EN_DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"] as const;
const EN_TEENS = [
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen"
] as const;
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const;
const EN_SCALES = ["", "thousand", "million", "billion", "trillion"] as const;

const MM_DIGITS = ["သုည", "တစ်", "နှစ်", "သုံး", "လေး", "ငါး", "ခြောက်", "ခုနစ်", "ရှစ်", "ကိုး"] as const;

// Classifiers and units where standalone Burmese "၁၀" is pronounced "ဆယ်" instead of "တစ်ဆယ်"
const BURMESE_TEN_UNITS = [
  "ရာခိုင်နှုန်း",
  "ကီလိုမီတာ",
  "စင်တီမီတာ",
  "မီလီမီတာ",
  "ကီလိုဂရမ်",
  "မီလီဂရမ်",
  "မီလီလီတာ",
  "ကျပ်သား",
  "ပန်းကန်",
  "ပုလင်း",
  "ဘီလီယံ",
  "မီလီယံ",
  "စက္ကန့်",
  "ချောင်း",
  "ဒေါ်လာ",
  "ကီလို",
  "ဒီဂရီ",
  "ယောက်",
  "ကောင်",
  "စောင်",
  "ဆောင်",
  "ပွင့်",
  "နေရာ",
  "ခေါက်",
  "သောင်း",
  "မိနစ်",
  "နာရီ",
  "ရာစု",
  "လက်မ",
  "မီတာ",
  "ပိဿာ",
  "လီတာ",
  "ဂါလံ",
  "ဂါလန်",
  "ယူရို",
  "ကုဋေ",
  "ဂရမ်",
  "မျိုး",
  "ကြိမ်",
  "ပိုင်း",
  "ချက်",
  "ချပ်",
  "ပြား",
  "လွှာ",
  "ရွက်",
  "ခွက်",
  "ဇွန်း",
  "ထုပ်",
  "ထည်",
  "ကွက်",
  "တန်း",
  "မှတ်",
  "နှစ်",
  "ကျပ်",
  "ပေါင်",
  "သိန်း",
  "သန်း",
  "ကိုက်",
  "မိုင်",
  "လုံး",
  "အုပ်",
  "ပုဒ်",
  "စင်း",
  "ခန်း",
  "ထပ်",
  "ဘူး",
  "ဗူး",
  "ဖွဲ့",
  "ပတ်",
  "ရက်",
  "ဘတ်",
  "ယွမ်",
  "ယန်း",
  "သား",
  "ဧက",
  "တန်",
  "ဝပ်",
  "ဗို့",
  "ပါး",
  "စီး",
  "ပင်",
  "စုံ",
  "တွဲ",
  "ဦး",
  "ခု",
  "ရံ",
  "စု",
  "ခါ",
  "ဆ",
  "လ",
  "ပေ"
] as const;

const BURMESE_TEN_BEFORE_UNIT_REGEX = new RegExp(
  `(?<![၀-၉.])၁၀([ \t]*)(?=(?:${BURMESE_TEN_UNITS.join("|")})(?![\p{M}]|[\u1000-\u1021]\u103A))`,
  "gu"
);

const MYANMAR_ZERO_CODE = 0x1040;
const MYANMAR_NINE_CODE = 0x1049;

function burmeseDigitsToAscii(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code >= MYANMAR_ZERO_CODE && code <= MYANMAR_NINE_CODE) {
      out += String(code - MYANMAR_ZERO_CODE);
    } else {
      out += ch;
    }
  }
  return out;
}

function isLatinWordChar(ch: string): boolean {
  return Boolean(ch && /[A-Za-z_]/.test(ch));
}

function isMyanmarChar(ch: string): boolean {
  return Boolean(ch && /[\u1000-\u103F\u104A-\u109F]/.test(ch));
}

function isEmbeddedAsciiToken(full: string, start: number, length: number): boolean {
  const before = start > 0 ? full[start - 1] : "";
  const before2 = start > 1 ? full[start - 2] : "";
  const after = full[start + length] ?? "";
  const after2 = full[start + length + 1] ?? "";

  // Skip alphanumeric identifiers like VoxCPM2, MP3, v1.0, COVID-19
  if (isLatinWordChar(before) || isLatinWordChar(after)) return true;
  if (before === "-" && isLatinWordChar(before2)) return true;

  // Skip multi-dot version numbers like 1.0.1
  if (before === "." && /\d/.test(before2)) return true;
  if (after === "." && /\d/.test(after2)) return true;

  return false;
}

function padForNeighbor(spoken: string, full: string, start: number, length: number): string {
  const before = start > 0 ? full[start - 1] : "";
  const after = full[start + length] ?? "";
  const lead = isMyanmarChar(before) ? " " : "";
  const trail = isMyanmarChar(after) ? " " : "";
  return `${lead}${spoken}${trail}`;
}

// --- English Spoken Helpers ---

function englishUnder100(n: number): string {
  if (n < 10) return EN_DIGITS[n];
  if (n < 20) return EN_TEENS[n - 10];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return ones === 0 ? EN_TENS[tens] : `${EN_TENS[tens]}-${EN_DIGITS[ones]}`;
}

function englishUnder1000(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (hundreds > 0) parts.push(`${EN_DIGITS[hundreds]} hundred`);
  if (rem > 0) parts.push(englishUnder100(rem));
  return parts.join(" ");
}

export function integerToEnglishWords(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Math.trunc(value);
  if (rounded === 0) return EN_DIGITS[0];
  if (rounded < 0) return `minus ${integerToEnglishWords(Math.abs(rounded))}`;

  const chunks: string[] = [];
  let remaining = rounded;
  let scaleIdx = 0;

  while (remaining > 0 && scaleIdx < EN_SCALES.length) {
    const group = remaining % 1000;
    if (group > 0) {
      const words = englishUnder1000(group);
      const scale = EN_SCALES[scaleIdx];
      chunks.unshift(scale ? `${words} ${scale}` : words);
    }
    remaining = Math.floor(remaining / 1000);
    scaleIdx += 1;
  }

  return chunks.join(" ");
}

function englishYearWords(year: number): string {
  if (year === 2000) return "two thousand";
  if (year > 2000 && year < 2010) return `two thousand ${EN_DIGITS[year - 2000]}`;
  const century = Math.floor(year / 100);
  const tail = year % 100;
  if (tail === 0) return `${englishUnder100(century)} hundred`;
  if (tail < 10) return `${englishUnder100(century)} oh ${EN_DIGITS[tail]}`;
  return `${englishUnder100(century)} ${englishUnder100(tail)}`;
}

function englishDigitsByChar(raw: string): string {
  const tokens: string[] = [];
  for (const ch of raw) {
    if (ch === "+") tokens.push("plus");
    else if (ch >= "0" && ch <= "9") tokens.push(EN_DIGITS[Number(ch)]);
  }
  return tokens.join(" ");
}

function englishDecimalWords(intStr: string, fracStr: string): string {
  const intVal = Number(intStr.replace(/,/g, ""));
  if (!Number.isSafeInteger(intVal)) return `${intStr}.${fracStr}`;
  const fracWords = fracStr
    .split("")
    .map((d) => EN_DIGITS[Number(d)])
    .join(" ");
  return `${integerToEnglishWords(intVal)} point ${fracWords}`;
}

// --- Burmese Spoken Helpers ---

function burmeseUnder100(n: number, omitOneInTeens = true): string {
  if (n < 10) return MM_DIGITS[n];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  if (tens === 1 && ones > 0 && omitOneInTeens) {
    return `ဆယ့်${MM_DIGITS[ones]}`;
  }
  return ones === 0 ? `${MM_DIGITS[tens]}ဆယ်` : `${MM_DIGITS[tens]}ဆယ့်${MM_DIGITS[ones]}`;
}

function burmeseUnder1000(n: number): string {
  if (n < 100) return burmeseUnder100(n, true);
  const hundreds = Math.floor(n / 100);
  const rem = n % 100;
  return rem === 0 ? `${MM_DIGITS[hundreds]}ရာ` : `${MM_DIGITS[hundreds]}ရာ့${burmeseUnder100(rem, false)}`;
}

export function integerToBurmeseWords(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Math.trunc(value);
  if (rounded === 0) return MM_DIGITS[0];
  if (rounded < 0) return `အနုတ် ${integerToBurmeseWords(Math.abs(rounded))}`;

  const parts: string[] = [];
  let rem = rounded;

  const crore = Math.floor(rem / 10_000_000);
  if (crore > 0) {
    parts.push(`${integerToBurmeseWords(crore)} ကုဋေ`);
    rem %= 10_000_000;
  }

  const million = Math.floor(rem / 1_000_000);
  if (million > 0) {
    parts.push(`${MM_DIGITS[million]}သန်း`);
    rem %= 1_000_000;
  }

  const lakh = Math.floor(rem / 100_000);
  if (lakh > 0) {
    parts.push(`${MM_DIGITS[lakh]}သိန်း`);
    rem %= 100_000;
  }

  const tenThousand = Math.floor(rem / 10_000);
  if (tenThousand > 0) {
    parts.push(`${MM_DIGITS[tenThousand]}သောင်း`);
    rem %= 10_000;
  }

  const thousand = Math.floor(rem / 1_000);
  if (thousand > 0) {
    const rest = rem % 1_000;
    parts.push(rest > 0 ? `${MM_DIGITS[thousand]}ထောင့်` : `${MM_DIGITS[thousand]}ထောင်`);
    rem = rest;
  }

  if (rem > 0) {
    parts.push(burmeseUnder1000(rem));
  }

  return parts.join(" ");
}

function burmeseYearWords(year: number): string {
  if (year === 2000) return "နှစ်ထောင်";
  if (year > 2000 && year < 2010) return `နှစ်ထောင့် ${MM_DIGITS[year - 2000]}`;
  if (year >= 2011 && year <= 2019) return `နှစ်ထောင့်${burmeseUnder100(year - 2000, true)}`;
  if (year >= 2010 && year <= 2099) return `နှစ်ထောင့် ${burmeseUnder100(year - 2000, true)}`;
  // 1900–1999: e.g. 1998 -> တစ်ထောင့် ကိုးရာ ကိုးဆယ့်ရှစ်, 1918 -> တစ်ထောင့် ကိုးရာ တစ်ဆယ့်ရှစ်
  const hundreds = Math.floor((year % 1000) / 100);
  const tail = year % 100;
  const segments = ["တစ်ထောင့်", `${MM_DIGITS[hundreds]}ရာ`];
  if (tail > 0) segments.push(burmeseUnder100(tail, false));
  return segments.join(" ");
}

function burmeseDigitsByChar(raw: string): string {
  const ascii = burmeseDigitsToAscii(raw);
  const tokens: string[] = [];
  for (const ch of ascii) {
    if (ch === "+") tokens.push("အပေါင်း");
    else if (ch >= "0" && ch <= "9") tokens.push(MM_DIGITS[Number(ch)]);
  }
  return tokens.join(" ");
}

function burmeseDecimalWords(intStr: string, fracStr: string): string {
  const intVal = Number(burmeseDigitsToAscii(intStr).replace(/,/g, ""));
  if (!Number.isSafeInteger(intVal)) return `${intStr}.${fracStr}`;
  const fracWords = burmeseDigitsToAscii(fracStr)
    .split("")
    .map((d) => MM_DIGITS[Number(d)])
    .join(" ");
  return `${integerToBurmeseWords(intVal)} ဒသမ ${fracWords}`;
}

// --- Main Entry Point ---

export function convertSpokenNumbers(text: string): {
  text: string;
  changes: BurmeseNormalizationChange[];
} {
  const changes: BurmeseNormalizationChange[] = [];
  const loggedKeys = new Set<string>();

  const record = (source: string, spoken: string, reason: string) => {
    const cleanSpoken = spoken.trim();
    if (!cleanSpoken || source === cleanSpoken) return;
    const key = `${source}=>${cleanSpoken}`;
    if (loggedKeys.has(key) || changes.length >= MAX_LOGGED_NUMBER_CHANGES) return;
    loggedKeys.add(key);
    changes.push({ source, spoken: cleanSpoken, reason });
  };

  let out = text;

  // 1. Myanmar Phone Numbers (English & Burmese digits -> digit-by-digit)
  out = out.replace(
    /(?:\+95\s*[- ]?\s*9|09)(?:[\s-]?\d){7,9}/g,
    (match, offset: number, full: string) => {
      if (isEmbeddedAsciiToken(full, offset, match.length)) return match;
      const spoken = englishDigitsByChar(match);
      record(match, spoken, "Phone number (English digits)");
      return padForNeighbor(spoken, full, offset, match.length);
    }
  );

  out = out.replace(
    /(?:\+၉၅\s*[- ]?\s*၉|၀၉)(?:[\s-]?[၀-၉]){7,9}/g,
    (match, offset: number, full: string) => {
      const spoken = burmeseDigitsByChar(match);
      record(match, spoken, "Phone number (Burmese digits)");
      return padForNeighbor(spoken, full, offset, match.length);
    }
  );

  // 2. USD Currency ($50, $1, $12.50, $5,000)
  out = out.replace(
    /\$(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g,
    (match, dollarsRaw: string, centsRaw: string | undefined, offset: number, full: string) => {
      const after = full[offset + match.length] ?? "";
      if (isLatinWordChar(after) || (after === "." && /\d/.test(full[offset + match.length + 1] ?? ""))) {
        return match;
      }
      const dollars = Number(dollarsRaw.replace(/,/g, ""));
      if (!Number.isSafeInteger(dollars)) return match;

      const cents = centsRaw ? Number(centsRaw.padEnd(2, "0")) : 0;
      const parts: string[] = [];
      if (dollars > 0 || cents === 0) {
        parts.push(`${integerToEnglishWords(dollars)} ${dollars === 1 ? "dollar" : "dollars"}`);
      }
      if (cents > 0) {
        parts.push(`${integerToEnglishWords(cents)} ${cents === 1 ? "cent" : "cents"}`);
      }
      const spoken = parts.join(" ");
      record(match, spoken, "Currency (USD)");
      return padForNeighbor(spoken, full, offset, match.length);
    }
  );

  // 3. Percentages (English & Burmese)
  out = out.replace(
    /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?%/g,
    (match, intPart: string, fracPart: string | undefined, offset: number, full: string) => {
      if (isEmbeddedAsciiToken(full, offset, match.length)) return match;
      const numWords = fracPart
        ? englishDecimalWords(intPart, fracPart)
        : integerToEnglishWords(Number(intPart.replace(/,/g, "")));
      const spoken = `${numWords} percent`;
      record(match, spoken, "Percentage (English)");
      return padForNeighbor(spoken, full, offset, match.length);
    }
  );

  out = out.replace(
    /([၀-၉]{1,3}(?:,[၀-၉]{3})+|[၀-၉]+)(?:\.([၀-၉]+))?%/g,
    (match, intPart: string, fracPart: string | undefined, offset: number, full: string) => {
      const numeric = Number(burmeseDigitsToAscii(intPart).replace(/,/g, ""));
      const isTen = !fracPart && numeric === 10;
      const numWords = fracPart
        ? burmeseDecimalWords(intPart, fracPart)
        : isTen
          ? "ဆယ်"
          : integerToBurmeseWords(numeric);
      const spoken = isTen ? "ဆယ်ရာခိုင်နှုန်း" : `${numWords} ရာခိုင်နှုန်း`;
      record(match, spoken, "Percentage (Burmese)");
      return padForNeighbor(spoken, full, offset, match.length);
    }
  );

  // 4. ASCII Numbers (Decimals, Years 1900–2099 without commas, Cardinals)
  out = out.replace(
    /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/g,
    (match, intPart: string, fracPart: string | undefined, offset: number, full: string) => {
      if (isEmbeddedAsciiToken(full, offset, match.length)) return match;

      if (fracPart !== undefined) {
        const spoken = englishDecimalWords(intPart, fracPart);
        record(match, spoken, "Decimal number (English)");
        return padForNeighbor(spoken, full, offset, match.length);
      }

      // Leading-zero codes (e.g. 007, 012) read digit-by-digit
      if (intPart.length > 1 && intPart.startsWith("0") && !intPart.includes(",")) {
        const spoken = englishDigitsByChar(intPart);
        record(match, spoken, "Digit sequence (English)");
        return padForNeighbor(spoken, full, offset, match.length);
      }

      const numeric = Number(intPart.replace(/,/g, ""));
      if (!Number.isSafeInteger(numeric) || numeric > 999_999_999_999) return match;

      if (!intPart.includes(",") && intPart.length === 4 && numeric >= 1900 && numeric <= 2099) {
        const spoken = englishYearWords(numeric);
        record(match, spoken, "Year (English)");
        return padForNeighbor(spoken, full, offset, match.length);
      }

      const spoken = integerToEnglishWords(numeric);
      record(match, spoken, "Number (English)");
      return padForNeighbor(spoken, full, offset, match.length);
    }
  );

  // 4.5. Standalone Burmese "၁၀" before a classifier/unit -> "ဆယ်" + unit (e.g. "၁၀ ခု" -> "ဆယ်ခု")
  out = out.replace(
    BURMESE_TEN_BEFORE_UNIT_REGEX,
    (_match, _space: string, offset: number, full: string) => {
      const before = offset > 0 ? full[offset - 1] : "";
      const lead = isMyanmarChar(before) ? " " : "";
      record("၁၀", "ဆယ်", "Number before unit (Burmese)");
      return `${lead}ဆယ်`;
    }
  );

  // 5. Burmese Numbers (Decimals, Years ၁၉၀၀–၂၀၉၉ without commas, Cardinals)
  out = out.replace(
    /([၀-၉]{1,3}(?:,[၀-၉]{3})+|[၀-၉]+)(?:\.([၀-၉]+))?/g,
    (match, intPart: string, fracPart: string | undefined, offset: number, full: string) => {
      const before = offset > 0 ? full[offset - 1] : "";
      const before2 = offset > 1 ? full[offset - 2] : "";
      const after = full[offset + match.length] ?? "";
      const after2 = full[offset + match.length + 1] ?? "";
      if ((before === "." && /[၀-၉]/.test(before2)) || (after === "." && /[၀-၉]/.test(after2))) {
        return match;
      }

      if (fracPart !== undefined) {
        const spoken = burmeseDecimalWords(intPart, fracPart);
        record(match, spoken, "Decimal number (Burmese)");
        return padForNeighbor(spoken, full, offset, match.length);
      }

      const asciiInt = burmeseDigitsToAscii(intPart);
      if (asciiInt.length > 1 && asciiInt.startsWith("0") && !asciiInt.includes(",")) {
        const spoken = burmeseDigitsByChar(intPart);
        record(match, spoken, "Digit sequence (Burmese)");
        return padForNeighbor(spoken, full, offset, match.length);
      }

      const numeric = Number(asciiInt.replace(/,/g, ""));
      if (!Number.isSafeInteger(numeric) || numeric > 999_999_999_999) return match;

      if (!intPart.includes(",") && asciiInt.length === 4 && numeric >= 1900 && numeric <= 2099) {
        const spoken = burmeseYearWords(numeric);
        record(match, spoken, "Year (Burmese)");
        return padForNeighbor(spoken, full, offset, match.length);
      }

      const spoken = integerToBurmeseWords(numeric);
      record(match, spoken, "Number (Burmese)");
      return padForNeighbor(spoken, full, offset, match.length);
    }
  );

  return { text: out, changes };
}