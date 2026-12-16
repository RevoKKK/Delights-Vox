import { splitScriptIntoChunks } from "./script-chunker";

export const VOICE_EMOTIONS = [
  // Emotions (16)
  "neutral",
  "calm",
  "warm",
  "cheerful",
  "excited",
  "hopeful",
  "curious",
  "serious",
  "confident",
  "dramatic",
  "suspenseful",
  "sad",
  "tender",
  "angry",
  "fearful",
  "sarcastic",
  // Delivery Styles (6)
  "whisper",
  "soft",
  "shouting",
  "storytelling",
  "rushed",
  "slow"
] as const;

export type VoiceEmotion = (typeof VOICE_EMOTIONS)[number];

export const VOICE_VOCALIZATIONS = [
  "laughs",
  "chuckles",
  "giggles",
  "sighs",
  "gasp",
  "clears throat",
  "coughs",
  "snorts",
  "crying",
  "yawn",
  "exhales",
  "deep breath"
] as const;

export type VoiceVocalization = (typeof VOICE_VOCALIZATIONS)[number];

export const STYLE_INTENSITIES = ["subtle", "balanced", "expressive"] as const;
export type StyleIntensity = (typeof STYLE_INTENSITIES)[number];

export interface EmotionPresetMeta {
  id: VoiceEmotion;
  category: "emotion" | "delivery";
  label: string;
  tag: string;
  hint: string;
}

export interface VocalizationPresetMeta {
  id: VoiceVocalization;
  label: string;
  tag: string;
  hint: string;
}

export const EMOTION_PRESETS: EmotionPresetMeta[] = [
  // Emotions
  { id: "neutral", category: "emotion", label: "Neutral", tag: "[neutral]", hint: "Pure reference voice (most consistent)" },
  { id: "calm", category: "emotion", label: "Calm", tag: "[calm]", hint: "Gentle, soothing, steady" },
  { id: "warm", category: "emotion", label: "Warm", tag: "[warm]", hint: "Friendly, welcoming, conversational" },
  { id: "cheerful", category: "emotion", label: "Cheerful", tag: "[cheerful]", hint: "Happy, bright, smiling voice" },
  { id: "excited", category: "emotion", label: "Excited", tag: "[excited]", hint: "Upbeat, energetic, enthusiastic" },
  { id: "hopeful", category: "emotion", label: "Hopeful", tag: "[hopeful]", hint: "Optimistic, uplifting, encouraging" },
  { id: "curious", category: "emotion", label: "Curious", tag: "[curious]", hint: "Inquisitive, intrigued, wondering" },
  { id: "serious", category: "emotion", label: "Serious", tag: "[serious]", hint: "Grounded, solemn, documentary" },
  { id: "confident", category: "emotion", label: "Confident", tag: "[confident]", hint: "Firm, clear, authoritative" },
  { id: "dramatic", category: "emotion", label: "Dramatic", tag: "[dramatic]", hint: "Intense, expressive storytelling" },
  { id: "suspenseful", category: "emotion", label: "Suspenseful", tag: "[suspenseful]", hint: "Tense, mysterious build-up" },
  { id: "sad", category: "emotion", label: "Sad", tag: "[sad]", hint: "Soft, reflective, melancholic" },
  { id: "tender", category: "emotion", label: "Tender", tag: "[tender]", hint: "Caring, empathetic, comforting" },
  { id: "angry", category: "emotion", label: "Angry", tag: "[angry]", hint: "Sharp, frustrated, firm intensity" },
  { id: "fearful", category: "emotion", label: "Fearful", tag: "[fearful]", hint: "Anxious, nervous, uneasy" },
  { id: "sarcastic", category: "emotion", label: "Sarcastic", tag: "[sarcastic]", hint: "Dry, witty, ironic undertone" },
  // Delivery Styles
  { id: "whisper", category: "delivery", label: "Whisper", tag: "[whisper]", hint: "Quiet, hushed, close-mic" },
  { id: "soft", category: "delivery", label: "Soft", tag: "[soft]", hint: "Low-volume, gentle speaking" },
  { id: "shouting", category: "delivery", label: "Shouting", tag: "[shouting]", hint: "Loud, projected, urgent call" },
  { id: "storytelling", category: "delivery", label: "Storytelling", tag: "[storytelling]", hint: "Engaging narrator cadence" },
  { id: "rushed", category: "delivery", label: "Rushed", tag: "[rushed]", hint: "Urgent, brisk, hurried pacing" },
  { id: "slow", category: "delivery", label: "Slow", tag: "[slow]", hint: "Deliberate, unhurried pacing" }
];

export const VOCALIZATION_PRESETS: VocalizationPresetMeta[] = [
  { id: "laughs", label: "Laughs", tag: "[laughs]", hint: "Warm natural laughter before line" },
  { id: "chuckles", label: "Chuckles", tag: "[chuckles]", hint: "Light amused chuckle" },
  { id: "giggles", label: "Giggles", tag: "[giggles]", hint: "Playful light giggle" },
  { id: "sighs", label: "Sighs", tag: "[sighs]", hint: "Soft weary or relieved sigh" },
  { id: "gasp", label: "Gasp", tag: "[gasp]", hint: "Sudden surprised intake of breath" },
  { id: "clears throat", label: "Clears Throat", tag: "[clears throat]", hint: "Brief throat clear before speaking" },
  { id: "coughs", label: "Coughs", tag: "[coughs]", hint: "Short light cough" },
  { id: "snorts", label: "Snorts", tag: "[snorts]", hint: "Short amused or dismissive snort" },
  { id: "crying", label: "Crying", tag: "[crying]", hint: "Tearful, choked-up voice" },
  { id: "yawn", label: "Yawn", tag: "[yawn]", hint: "Sleepy, tired yawn" },
  { id: "exhales", label: "Exhales", tag: "[exhales]", hint: "Audible slow exhale" },
  { id: "deep breath", label: "Deep Breath", tag: "[deep breath]", hint: "Steady deep inhale before line" }
];

export const PAUSE_PRESETS = [
  { label: "Pause 0.3s", tag: "[pause 0.3s]" },
  { label: "Pause 0.6s", tag: "[pause 0.6s]" },
  { label: "Pause 1.0s", tag: "[pause 1.0s]" },
  { label: "Pause 1.5s", tag: "[pause 1.5s]" }
] as const;

const EMOTION_ALIASES: Record<string, VoiceEmotion> = {
  energetic: "excited",
  happy: "cheerful",
  empathetic: "tender",
  nervous: "fearful",
  scared: "fearful",
  whispers: "whisper",
  whispering: "whisper",
  shout: "shouting",
  shouts: "shouting",
  yelling: "shouting"
};

const VOCALIZATION_ALIASES: Record<string, VoiceVocalization> = {
  laugh: "laughs",
  laughing: "laughs",
  chuckle: "chuckles",
  chuckling: "chuckles",
  giggle: "giggles",
  giggling: "giggles",
  sigh: "sighs",
  sighing: "sighs",
  gasps: "gasp",
  gasping: "gasp",
  cough: "coughs",
  coughing: "coughs",
  snort: "snorts",
  cry: "crying",
  sobs: "crying",
  sobbing: "crying",
  yawns: "yawn",
  yawning: "yawn",
  exhale: "exhales",
  inhales: "deep breath",
  breath: "deep breath"
};

export const INLINE_TAG_REGEX =
  /\[(neutral|calm|warm|cheerful|happy|excited|energetic|hopeful|curious|serious|confident|dramatic|suspenseful|sad|tender|empathetic|angry|fearful|nervous|scared|sarcastic|whisper|whispers|whispering|soft|shouting|shout|shouts|yelling|storytelling|rushed|slow|laughs|laugh|laughing|chuckles|chuckle|chuckling|giggles|giggle|giggling|sighs|sigh|sighing|gasp|gasps|gasping|clears\s+throat|coughs|cough|coughing|snorts|snort|crying|cry|sobs|sobbing|yawn|yawns|yawning|exhales|exhale|deep\s+breath|inhales|breath|short\s+pause|long\s+pause|pause(?:\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?)\]/gi;

export interface TaggedScriptChunk {
  text: string;
  emotion: VoiceEmotion;
  hasExplicitEmotion: boolean;
  vocalizations?: VoiceVocalization[];
  trailingVocalizations?: VoiceVocalization[];
  pauseAfterMs?: number;
}

export function normalizeVoiceEmotion(value: string | undefined): VoiceEmotion {
  const lowered = (value || "neutral").trim().toLowerCase().replace(/\s+/g, " ");
  if (lowered in EMOTION_ALIASES) return EMOTION_ALIASES[lowered];
  if ((VOICE_EMOTIONS as readonly string[]).includes(lowered)) {
    return lowered as VoiceEmotion;
  }
  return "neutral";
}

export function parseVoiceVocalization(value: string | undefined): VoiceVocalization | null {
  const lowered = (value || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (lowered in VOCALIZATION_ALIASES) return VOCALIZATION_ALIASES[lowered];
  if ((VOICE_VOCALIZATIONS as readonly string[]).includes(lowered)) {
    return lowered as VoiceVocalization;
  }
  return null;
}

export function normalizeStyleIntensity(value: string | undefined): StyleIntensity {
  const lowered = (value || "balanced").trim().toLowerCase();
  if ((STYLE_INTENSITIES as readonly string[]).includes(lowered)) {
    return lowered as StyleIntensity;
  }
  return "balanced";
}

function parsePauseTagMs(tagName: string, amountStr?: string, unit?: string): number {
  if (tagName === "short pause") return 350;
  if (tagName === "long pause") return 1200;
  const numeric = amountStr ? Number(amountStr) : 0.8;
  if (!Number.isFinite(numeric) || numeric <= 0) return 800;
  const ms = unit?.toLowerCase() === "ms" ? numeric : numeric * 1000;
  return Math.max(150, Math.min(4000, Math.round(ms)));
}

const EMOTION_PROMPTS: Record<Exclude<VoiceEmotion, "neutral">, Record<StyleIntensity, string>> = {
  calm: {
    subtle: "slightly calm and steady tone",
    balanced: "calm, gentle, and steady narration",
    expressive: "deeply calm, soothing, unhurried narration"
  },
  warm: {
    subtle: "slightly warm and friendly tone",
    balanced: "warm, friendly, conversational tone",
    expressive: "very warm, welcoming, heartfelt tone"
  },
  cheerful: {
    subtle: "lightly smiling, pleasant tone",
    balanced: "cheerful, bright, smiling delivery",
    expressive: "very cheerful, joyful, upbeat delivery"
  },
  excited: {
    subtle: "slightly upbeat, speaker-consistent tone",
    balanced: "energetic, enthusiastic, speaker-consistent delivery",
    expressive: "lively, excited, bright delivery while keeping speaker identity"
  },
  hopeful: {
    subtle: "gently optimistic tone",
    balanced: "hopeful, uplifting, encouraging tone",
    expressive: "deeply hopeful, inspiring, warm uplifting delivery"
  },
  curious: {
    subtle: "slightly inquisitive tone",
    balanced: "curious, intrigued, wondering tone",
    expressive: "very curious, eager, questioning delivery"
  },
  serious: {
    subtle: "slightly serious, measured tone",
    balanced: "serious, grounded, authoritative documentary tone",
    expressive: "deeply serious, solemn, focused delivery"
  },
  confident: {
    subtle: "steady, self-assured tone",
    balanced: "confident, clear, firm authoritative delivery",
    expressive: "bold, commanding, strongly confident delivery"
  },
  dramatic: {
    subtle: "slightly dramatic emphasis, speaker-consistent",
    balanced: "dramatic, expressive storytelling delivery",
    expressive: "intense, dramatic, cinematic storytelling delivery"
  },
  suspenseful: {
    subtle: "slightly tense, intriguing tone",
    balanced: "suspenseful, mysterious, hushed build-up",
    expressive: "deeply suspenseful, tense, eerie hushed delivery"
  },
  sad: {
    subtle: "slightly soft and reflective tone",
    balanced: "soft, empathetic, slightly melancholic tone",
    expressive: "gentle, sorrowful, deeply emotional delivery"
  },
  tender: {
    subtle: "gentle, reassuring tone",
    balanced: "tender, caring, comforting tone",
    expressive: "deeply tender, affectionate, heartfelt delivery"
  },
  angry: {
    subtle: "firm, slightly irritated tone",
    balanced: "frustrated, stern, intense angry tone",
    expressive: "strongly angry, sharp, forceful delivery"
  },
  fearful: {
    subtle: "slightly uneasy, hesitant tone",
    balanced: "anxious, nervous, uneasy delivery",
    expressive: "fearful, trembling, tense worried delivery"
  },
  sarcastic: {
    subtle: "mildly dry, playful undertone",
    balanced: "sarcastic, dry, witty ironic tone",
    expressive: "sharply sarcastic, deadpan ironic delivery"
  },
  whisper: {
    subtle: "quiet, soft-spoken intimate tone",
    balanced: "soft, intimate, hushed whisper-like delivery",
    expressive: "very quiet, breathy, close-mic whisper delivery"
  },
  soft: {
    subtle: "gently lowered volume",
    balanced: "soft-spoken, gentle, low-volume delivery",
    expressive: "very soft, delicate, quiet voice"
  },
  shouting: {
    subtle: "raised, emphatic calling voice",
    balanced: "loud, urgent, projected calling voice",
    expressive: "intense shouting, forceful high-energy call"
  },
  storytelling: {
    subtle: "natural narrative cadence",
    balanced: "engaging, expressive storyteller cadence",
    expressive: "vivid, captivating theatrical narrator cadence"
  },
  rushed: {
    subtle: "slightly brisk, lively pace",
    balanced: "hurried, urgent, fast-paced delivery",
    expressive: "very fast, breathless, urgent delivery"
  },
  slow: {
    subtle: "slightly unhurried, measured pace",
    balanced: "slow, deliberate, thoughtful pacing",
    expressive: "very slow, weighty, dramatic deliberate pacing"
  }
};

const VOCALIZATION_LEAD_PROMPTS: Record<VoiceVocalization, Record<StyleIntensity, string>> = {
  laughs: {
    subtle: "with a brief light laugh",
    balanced: "beginning with a warm natural laugh",
    expressive: "laughing warmly while speaking"
  },
  chuckles: {
    subtle: "with a subtle amused chuckle",
    balanced: "beginning with a light soft chuckle",
    expressive: "chuckling warmly with amusement"
  },
  giggles: {
    subtle: "with a slight playful giggle",
    balanced: "beginning with a light playful giggle",
    expressive: "giggling playfully while speaking"
  },
  sighs: {
    subtle: "with a subtle soft sigh",
    balanced: "beginning with a soft natural sigh",
    expressive: "with a deep audible weary sigh"
  },
  gasp: {
    subtle: "with a slight surprised breath",
    balanced: "beginning with a short surprised gasp",
    expressive: "with a sharp audible gasp of shock"
  },
  "clears throat": {
    subtle: "clearing throat lightly before speaking",
    balanced: "clearing throat briefly before speaking",
    expressive: "audible throat clearing before speaking clearly"
  },
  coughs: {
    subtle: "with a very brief light cough before speaking",
    balanced: "beginning with a short light cough",
    expressive: "with an audible brief cough before speaking"
  },
  snorts: {
    subtle: "with a slight amused breath",
    balanced: "beginning with a short amused snort",
    expressive: "with a sharp amused snort before speaking"
  },
  crying: {
    subtle: "with a slightly choked-up tearful voice",
    balanced: "tearful, trembling, holding back tears",
    expressive: "crying softly with sobbing emotional breaks"
  },
  yawn: {
    subtle: "with a slightly sleepy drowsy tone",
    balanced: "beginning with a soft sleepy yawn",
    expressive: "yawning sleepily while speaking"
  },
  exhales: {
    subtle: "with a gentle breath out",
    balanced: "beginning with a slow audible exhale",
    expressive: "with a long relieved exhale before speaking"
  },
  "deep breath": {
    subtle: "taking a steady breath before speaking",
    balanced: "taking a calm deep breath before speaking",
    expressive: "taking an audible deep inhale before speaking"
  }
};

const VOCALIZATION_TAIL_PROMPTS: Record<VoiceVocalization, string> = {
  laughs: "ending with a warm light laugh",
  chuckles: "ending with a soft chuckle",
  giggles: "ending with a light giggle",
  sighs: "ending with a soft sigh",
  gasp: "ending with a brief gasp",
  "clears throat": "ending with a brief throat clear",
  coughs: "ending with a brief cough",
  snorts: "ending with a short amused snort",
  crying: "trailing off tearfully",
  yawn: "ending with a sleepy yawn",
  exhales: "ending with a slow exhale",
  "deep breath": "ending with a steady breath"
};

export function speedGuidanceText(speed: number): string {
  if (speed <= 0.85) return "slow, deliberate pacing";
  if (speed <= 0.95) return "slightly slower pacing";
  if (speed >= 1.15) return "brisk pacing";
  if (speed >= 1.05) return "slightly faster pacing";
  return "";
}

export function buildEmotionControlPrompt(
  emotion: VoiceEmotion,
  speed: number,
  intensity: StyleIntensity = "balanced",
  vocalizations: VoiceVocalization[] = [],
  trailingVocalizations: VoiceVocalization[] = []
): string {
  const normalizedEmotion = normalizeVoiceEmotion(emotion);
  const normalizedIntensity = normalizeStyleIntensity(intensity);
  const parts: string[] = [];

  for (const cue of vocalizations) {
    parts.push(VOCALIZATION_LEAD_PROMPTS[cue][normalizedIntensity]);
  }

  if (normalizedEmotion !== "neutral") {
    parts.push(EMOTION_PROMPTS[normalizedEmotion][normalizedIntensity]);
  }

  const pace = speedGuidanceText(speed);
  if (pace) parts.push(pace);

  for (const cue of trailingVocalizations) {
    parts.push(VOCALIZATION_TAIL_PROMPTS[cue]);
  }

  return parts.join(", ");
}

export function stripInlineEmotionTags(script: string): string {
  return script.replace(INLINE_TAG_REGEX, " ").replace(/[ \t]{2,}/g, " ").trim();
}

export function hasInlineEmotionTags(script: string): boolean {
  INLINE_TAG_REGEX.lastIndex = 0;
  return INLINE_TAG_REGEX.test(script);
}

/**
 * Splits a script containing optional [emotion], [delivery], [vocalization], and [pause Xs]
 * tags into chunks.
 * - Emotion/Delivery tags persist until changed (reset with [neutral]).
 * - Identical consecutive emotion tags do not create redundant chunk splits.
 * - Vocalization tags are one-shot cues attached to the immediately following chunk
 *   (or to the preceding chunk as a trailing cue if placed at the very end).
 */
export function splitTaggedScriptIntoChunks(
  script: string,
  maxCharacters: number,
  defaultEmotion: VoiceEmotion = "neutral",
  hardMaxCharacters?: number
): TaggedScriptChunk[] {
  const normalized = script.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const result: TaggedScriptChunk[] = [];
  let activeEmotion = normalizeVoiceEmotion(defaultEmotion);
  let activeExplicit = activeEmotion !== "neutral";
  let pendingVocalizations: VoiceVocalization[] = [];
  let pendingSpan = "";
  let lastIndex = 0;

  const flushPendingSpan = () => {
    const cleaned = pendingSpan.trim();
    pendingSpan = "";
    if (!cleaned) return;
    const pieces = splitScriptIntoChunks(cleaned, maxCharacters, hardMaxCharacters);
    for (let i = 0; i < pieces.length; i += 1) {
      const piece = pieces[i].trim();
      if (!piece) continue;
      const attachedVocalizations = i === 0 && pendingVocalizations.length > 0 ? [...pendingVocalizations] : undefined;
      if (i === 0) pendingVocalizations = [];
      result.push({
        text: piece,
        emotion: activeEmotion,
        hasExplicitEmotion: activeExplicit || Boolean(attachedVocalizations?.length),
        vocalizations: attachedVocalizations
      });
    }
  };

  INLINE_TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_TAG_REGEX.exec(normalized)) !== null) {
    pendingSpan += normalized.slice(lastIndex, match.index);

    const fullInner = match[1].trim().toLowerCase().replace(/\s+/g, " ");
    if (fullInner.startsWith("pause") || fullInner === "short pause" || fullInner === "long pause") {
      flushPendingSpan();
      const pauseMs = parsePauseTagMs(fullInner, match[2], match[3]);
      if (result.length > 0) {
        const last = result[result.length - 1];
        last.pauseAfterMs = Math.min(4000, (last.pauseAfterMs ?? 0) + pauseMs);
      }
    } else {
      const vocalization = parseVoiceVocalization(fullInner);
      if (vocalization) {
        flushPendingSpan();
        pendingVocalizations.push(vocalization);
      } else {
        const nextEmotion = normalizeVoiceEmotion(fullInner);
        if (nextEmotion !== activeEmotion) {
          flushPendingSpan();
          activeEmotion = nextEmotion;
          activeExplicit = activeEmotion !== "neutral";
        } else if (pendingSpan.length > 0 && !/\s$/.test(pendingSpan)) {
          pendingSpan += " ";
        }
      }
    }

    lastIndex = match.index + match[0].length;
  }

  pendingSpan += normalized.slice(lastIndex);
  flushPendingSpan();

  if (pendingVocalizations.length > 0 && result.length > 0) {
    const last = result[result.length - 1];
    last.trailingVocalizations = [...(last.trailingVocalizations ?? []), ...pendingVocalizations];
    last.hasExplicitEmotion = true;
  }

  return result;
}