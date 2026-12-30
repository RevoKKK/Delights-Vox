"use client";

import {
  ChevronDown,
  ChevronUp,
  Headphones,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  Users,
  Wand2,
  X
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { EMOTION_PRESETS } from "@/lib/script/emotion-tags";
import {
  detectSpeakersInScript,
  getSpeakerColorStyle,
  normalizeSpeakerKey
} from "@/lib/script/dialogue-utils";
import type {
  LoudnessTarget,
  SpeakerConfig,
  StyleIntensity,
  UnlabeledSpeakerMode,
  VoiceEmotion,
  VoiceProfileSummary
} from "@/lib/types";

interface CastPanelProps {
  script: string;
  speakers: SpeakerConfig[];
  profiles: VoiceProfileSummary[];
  unlabeledMode: UnlabeledSpeakerMode;
  stereoPan: boolean;
  speakerSwitchPauseMs: number;
  loudnessTarget: LoudnessTarget;
  styleIntensity: StyleIntensity;
  inferenceTimesteps: number;
  denoiseReference: boolean;
  normalizeText: boolean;
  error?: string;
  onAddSpeaker: (name?: string) => void;
  onUpdateSpeaker: (id: string, patch: Partial<SpeakerConfig>) => void;
  onRemoveSpeaker: (id: string) => void;
  onUploadSpeakerAudio: (id: string, file: File | null) => void;
  onUnlabeledModeChange: (mode: UnlabeledSpeakerMode) => void;
  onStereoPanChange: (value: boolean) => void;
  onSpeakerSwitchPauseChange: (ms: number) => void;
  onLoudnessTargetChange: (target: LoudnessTarget) => void;
  onStyleIntensityChange: (intensity: StyleIntensity) => void;
  onInferenceTimestepsChange: (steps: number) => void;
  onDenoiseReferenceChange: (value: boolean) => void;
  onNormalizeTextChange: (value: boolean) => void;
}

const emotionOptions = EMOTION_PRESETS.filter((item) => item.category === "emotion");
const deliveryOptions = EMOTION_PRESETS.filter((item) => item.category === "delivery");

const SWITCH_PAUSE_OPTIONS = [
  { ms: 180, label: "Tight", sub: "0.18s" },
  { ms: 260, label: "Natural", sub: "0.26s" },
  { ms: 400, label: "Calm", sub: "0.40s" }
];

const PAN_PRESETS = [
  { value: -0.2, label: "Left" },
  { value: 0, label: "Center" },
  { value: 0.2, label: "Right" }
];

export function CastPanel({
  script,
  speakers,
  profiles,
  unlabeledMode,
  stereoPan,
  speakerSwitchPauseMs,
  loudnessTarget,
  styleIntensity,
  inferenceTimesteps,
  denoiseReference,
  normalizeText,
  error,
  onAddSpeaker,
  onUpdateSpeaker,
  onRemoveSpeaker,
  onUploadSpeakerAudio,
  onUnlabeledModeChange,
  onStereoPanChange,
  onSpeakerSwitchPauseChange,
  onLoudnessTargetChange,
  onStyleIntensityChange,
  onInferenceTimestepsChange,
  onDenoiseReferenceChange,
  onNormalizeTextChange
}: CastPanelProps) {
  const [mixOpen, setMixOpen] = useState(false);
  const [expandedSpeakerId, setExpandedSpeakerId] = useState<string | null>(null);
  const fileInputsRef = useRef<Record<string, HTMLInputElement | null>>({});

  const knownNames = useMemo(() => speakers.map((s) => s.name), [speakers]);
  const detected = useMemo(() => detectSpeakersInScript(script, knownNames), [script, knownNames]);

  const turnsByKey = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of detected) m.set(d.key, d.turns);
    return m;
  }, [detected]);

  const unmappedFromScript = useMemo(() => {
    const existingKeys = new Set(speakers.map((s) => normalizeSpeakerKey(s.name)));
    return detected.filter((d) => !existingKeys.has(d.key));
  }, [detected, speakers]);

  return (
    <section className="studio-card-bg min-w-0 rounded-2xl border p-5 shadow-sm">
      {/* Header matching VoiceSettings & AudioPreview */}
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <Users size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-studio-text sm:text-lg">
              Cast Voices
            </h2>
            <p className="text-xs text-studio-muted tabular-nums">
              {speakers.length} {speakers.length === 1 ? "speaker" : "speakers"} configured
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onAddSpeaker()}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl border border-studio-accent/45 bg-studio-accent/12 px-2.5 text-xs font-semibold text-studio-accent transition hover:bg-studio-accent hover:text-studio-accentContrast"
        >
          <Plus size={13} />
          Add
        </button>
      </div>

      {/* Auto-detected speakers from script */}
      {unmappedFromScript.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <Sparkles size={13} className="shrink-0" />
          <span className="font-medium">Found in script:</span>
          {unmappedFromScript.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onAddSpeaker(item.name)}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold transition hover:bg-amber-500/25"
            >
              <Plus size={11} />
              {item.name}
            </button>
          ))}
        </div>
      )}

      {/* Speaker List — natural flow for 1-4 speakers, scrolls cleanly beyond 4 */}
      <div className={`grid gap-3.5 ${speakers.length > 4 ? "max-h-[540px] overflow-y-auto pr-1" : ""}`}>
        {speakers.map((speaker, idx) => {
          const color = getSpeakerColorStyle(speaker.color, idx);
          const turns = turnsByKey.get(normalizeSpeakerKey(speaker.name)) || 0;
          const isDesign = speaker.voiceMode === "design";
          const isExpanded = expandedSpeakerId === speaker.id;
          const hasVoice = isDesign
            ? Boolean(speaker.voiceDescription?.trim())
            : Boolean(speaker.voiceProfileId || speaker.referenceAudio);

          return (
            <div
              key={speaker.id}
              className={`studio-nested-card-bg min-w-0 space-y-2.5 rounded-xl border border-l-[3px] p-3.5 ${color.border}`}
            >
              {/* Row 1: Speaker Name + Tune/Remove Icon Actions */}
              <div className="flex items-center gap-2">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${color.dot}`} />
                <input
                  type="text"
                  value={speaker.name}
                  onChange={(e) => onUpdateSpeaker(speaker.id, { name: e.target.value })}
                  placeholder={`Speaker ${idx + 1}`}
                  aria-label={`Speaker ${idx + 1} name`}
                  className="studio-control-bg h-8 min-w-0 flex-1 rounded-lg border px-2.5 text-sm font-semibold text-studio-text outline-none focus:border-studio-accent"
                />
                <button
                  type="button"
                  onClick={() => setExpandedSpeakerId(isExpanded ? null : speaker.id)}
                  title="Per-speaker speed, emotion, and stereo pan"
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition ${
                    isExpanded
                      ? "border-studio-accent/50 bg-studio-accent/15 text-studio-accent"
                      : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
                  }`}
                >
                  {isExpanded ? <ChevronUp size={14} /> : <SlidersHorizontal size={13} />}
                </button>
                {speakers.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onRemoveSpeaker(speaker.id)}
                    title={`Remove ${speaker.name || "speaker"}`}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-500 transition hover:bg-red-500/20"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>

              {/* Compact Status Row (only shown when needed) */}
              {(turns > 0 || !hasVoice) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {turns > 0 && (
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${color.badge}`}>
                      {turns} {turns === 1 ? "line in script" : "lines in script"}
                    </span>
                  )}
                  {!hasVoice && (
                    <span className="rounded-full border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                      Choose a voice below
                    </span>
                  )}
                </div>
              )}

              {/* Row 2: Clean Full-Width Clone / Voice Design Switch */}
              <div className="studio-soft-chip-bg grid grid-cols-2 gap-1 rounded-lg border p-0.5">
                <button
                  type="button"
                  onClick={() => onUpdateSpeaker(speaker.id, { voiceMode: "clone" })}
                  className={`rounded-md py-1 text-[11px] font-semibold transition ${
                    !isDesign
                      ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                      : "text-studio-muted hover:text-studio-text"
                  }`}
                >
                  Clone Voice
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateSpeaker(speaker.id, { voiceMode: "design" })}
                  className={`inline-flex items-center justify-center gap-1 rounded-md py-1 text-[11px] font-semibold transition ${
                    isDesign
                      ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                      : "text-studio-muted hover:text-studio-text"
                  }`}
                >
                  <Wand2 size={11} />
                  Voice Design
                </button>
              </div>

              {/* Row 3: Voice Picker or Design Prompt */}
              {!isDesign ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <select
                      value={speaker.voiceProfileId || ""}
                      onChange={(e) =>
                        onUpdateSpeaker(speaker.id, {
                          voiceProfileId: e.target.value,
                          referenceAudio: e.target.value ? undefined : speaker.referenceAudio
                        })
                      }
                      aria-label={`Voice profile for ${speaker.name}`}
                      className="studio-control-bg h-9 min-w-0 flex-1 rounded-lg border px-2.5 text-xs text-studio-text outline-none focus:border-studio-accent"
                    >
                      <option value="">
                        {speaker.referenceAudio ? "Using uploaded clip" : "Select saved voice profile..."}
                      </option>
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>

                    <input
                      ref={(el) => {
                        fileInputsRef.current[speaker.id] = el;
                      }}
                      type="file"
                      accept="audio/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0] ?? null;
                        onUploadSpeakerAudio(speaker.id, file);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputsRef.current[speaker.id]?.click()}
                      title="Upload a custom voice clip for this speaker"
                      className="studio-soft-chip-bg inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-accent"
                    >
                      <UploadCloud size={13} />
                      Clip
                    </button>
                  </div>

                  {speaker.referenceAudio && (
                    <div className="studio-control-bg flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]">
                      <span className="min-w-0 truncate font-medium text-studio-text" title={speaker.referenceAudio.filename}>
                        {speaker.referenceAudio.filename}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUploadSpeakerAudio(speaker.id, null)}
                        title="Remove custom clip"
                        className="shrink-0 text-studio-muted transition hover:text-red-500"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <input
                  type="text"
                  value={speaker.voiceDescription || ""}
                  onChange={(e) => onUpdateSpeaker(speaker.id, { voiceDescription: e.target.value })}
                  placeholder="e.g. calm female podcast host, warm tone"
                  aria-label={`Voice design description for ${speaker.name}`}
                  className="studio-control-bg h-9 w-full rounded-lg border px-3 text-xs text-studio-text outline-none focus:border-studio-accent"
                />
              )}

              {/* Per-Speaker Tuning Drawer */}
              {isExpanded && (
                <div className="space-y-3 border-t border-studio-border/60 pt-3 text-xs">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-studio-muted">Speaking Speed</span>
                      <span className="text-xs font-semibold tabular-nums text-studio-text">
                        {speaker.speed.toFixed(2)}x
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.85}
                      max={1.2}
                      step={0.05}
                      value={speaker.speed}
                      onChange={(e) => onUpdateSpeaker(speaker.id, { speed: Number(e.target.value) })}
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-medium text-studio-muted">Default Emotion</label>
                    <select
                      value={speaker.emotion}
                      onChange={(e) => onUpdateSpeaker(speaker.id, { emotion: e.target.value as VoiceEmotion })}
                      className="studio-control-bg h-9 w-full rounded-lg border px-2.5 text-xs text-studio-text outline-none focus:border-studio-accent"
                    >
                      <optgroup label="Emotions">
                        {emotionOptions.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Delivery">
                        {deliveryOptions.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-studio-muted">
                      Stereo Pan {!stereoPan && "· enable Stereo below"}
                    </span>
                    <div className="studio-soft-chip-bg grid grid-cols-3 gap-1 rounded-lg border p-0.5">
                      {PAN_PRESETS.map((preset) => {
                        const active = Math.abs((speaker.pan || 0) - preset.value) < 0.06;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => onUpdateSpeaker(speaker.id, { pan: preset.value })}
                            className={`rounded-md py-1 text-[11px] font-semibold transition ${
                              active
                                ? "bg-studio-accent text-studio-accentContrast"
                                : "text-studio-muted hover:text-studio-text"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {error && (
        <p className="mt-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300">
          {error}
        </p>
      )}

      {/* Podcast Mix & Turn Pacing — spacious stacked rows */}
      <div className="mt-4 space-y-3.5 border-t border-studio-border/70 pt-4 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium text-studio-text">
            <Headphones size={14} className="text-studio-accent" />
            Stereo Soundstage (L/R)
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={stereoPan}
            onClick={() => onStereoPanChange(!stereoPan)}
            className={`shrink-0 rounded-lg border px-3 py-1 text-[11px] font-semibold transition ${
              stereoPan
                ? "border-studio-accent/50 bg-studio-accent/15 text-studio-accent"
                : "studio-soft-chip-bg text-studio-muted hover:text-studio-text"
            }`}
          >
            {stereoPan ? "Stereo ON" : "Mono"}
          </button>
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium text-studio-muted">Turn Switch Pause</span>
          <div className="studio-soft-chip-bg grid grid-cols-3 gap-1 rounded-lg border p-0.5">
            {SWITCH_PAUSE_OPTIONS.map((opt) => (
              <button
                key={opt.ms}
                type="button"
                onClick={() => onSpeakerSwitchPauseChange(opt.ms)}
                className={`rounded-md py-1.5 text-center transition ${
                  speakerSwitchPauseMs === opt.ms
                    ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                    : "text-studio-muted hover:text-studio-text"
                }`}
              >
                <span className="block text-[11px] font-semibold leading-tight">{opt.label}</span>
                <span className="block text-[10px] opacity-80 tabular-nums">{opt.sub}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium text-studio-muted">Unlabeled Lines</span>
          <div className="studio-soft-chip-bg grid grid-cols-2 gap-1 rounded-lg border p-0.5">
            <button
              type="button"
              onClick={() => onUnlabeledModeChange("continue")}
              className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition ${
                unlabeledMode === "continue"
                  ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                  : "text-studio-muted hover:text-studio-text"
              }`}
            >
              Continue Previous
            </button>
            <button
              type="button"
              onClick={() => onUnlabeledModeChange("main")}
              className={`truncate rounded-md px-2 py-1.5 text-[11px] font-semibold transition ${
                unlabeledMode === "main"
                  ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                  : "text-studio-muted hover:text-studio-text"
              }`}
            >
              Default: {speakers[0]?.name || "Host"}
            </button>
          </div>
        </div>

        {/* Collapsible Shared Mastering & Engine Quality */}
        <div className="border-t border-studio-border/60 pt-2">
          <button
            type="button"
            onClick={() => setMixOpen((v) => !v)}
            className="flex w-full items-center justify-between rounded-lg py-1 text-xs font-semibold text-studio-muted transition hover:text-studio-text"
          >
            <span>Mastering &amp; Engine Quality</span>
            {mixOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>

          {mixOpen && (
            <div className="studio-nested-card-bg mt-2.5 space-y-3 rounded-xl border p-3.5 text-xs">
              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium text-studio-muted">Loudness Target</span>
                <div className="studio-soft-chip-bg grid grid-cols-3 gap-1 rounded-lg border p-0.5">
                  {(
                    [
                      { id: "podcast", label: "Podcast -16" },
                      { id: "youtube", label: "YouTube -14" },
                      { id: "raw", label: "Raw" }
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onLoudnessTargetChange(item.id)}
                      className={`rounded-md py-1 text-[11px] font-semibold transition ${
                        loudnessTarget === item.id
                          ? "bg-studio-accent text-studio-accentContrast"
                          : "text-studio-muted hover:text-studio-text"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium text-studio-muted">Expression</span>
                <div className="studio-soft-chip-bg grid grid-cols-3 gap-1 rounded-lg border p-0.5">
                  {(["subtle", "balanced", "expressive"] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => onStyleIntensityChange(lvl)}
                      className={`rounded-md py-1 text-[11px] font-semibold capitalize transition ${
                        styleIntensity === lvl
                          ? "bg-studio-accent text-studio-accentContrast"
                          : "text-studio-muted hover:text-studio-text"
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-studio-muted">Quality Steps</span>
                  <span className="font-semibold tabular-nums text-studio-text">{inferenceTimesteps}</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={30}
                  step={2}
                  value={inferenceTimesteps}
                  onChange={(e) => onInferenceTimestepsChange(Number(e.target.value))}
                  className="w-full"
                />
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-studio-muted">
                  <input
                    type="checkbox"
                    checked={denoiseReference}
                    onChange={(e) => onDenoiseReferenceChange(e.target.checked)}
                  />
                  Denoise Ref
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-studio-muted">
                  <input
                    type="checkbox"
                    checked={normalizeText}
                    onChange={(e) => onNormalizeTextChange(e.target.checked)}
                  />
                  Auto Normalize
                </label>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
