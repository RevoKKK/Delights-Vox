"use client";

import { Loader2, WandSparkles } from "lucide-react";

interface GenerateButtonProps {
  disabled: boolean;
  loading: boolean;
  disabledReason?: string;
  engineLabel?: string;
  onClick: () => void;
}

export function GenerateButton({
  disabled,
  loading,
  disabledReason,
  engineLabel = "Generate Audio",
  onClick
}: GenerateButtonProps) {
  return (
    <div className="grid gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        title={disabled ? disabledReason : "Generate audio (Ctrl+Enter)"}
        className="group inline-flex w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-[#00AEB7] to-[#06B6D4] px-5 py-3.5 text-sm font-semibold text-white shadow-md shadow-[#00AEB7]/20 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-studio-border disabled:bg-none disabled:text-studio-muted disabled:shadow-none disabled:hover:brightness-100"
      >
        {loading ? <Loader2 size={17} className="animate-spin" /> : <WandSparkles size={17} />}
        <span>{loading ? "Generating..." : engineLabel}</span>
        {!loading && !disabled && (
          <kbd className="hidden rounded-md border border-white/25 bg-white/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold tracking-wide text-white/95 sm:inline-block">
            Ctrl+Enter
          </kbd>
        )}
      </button>
      {disabled && disabledReason && (
        <p className="px-1 text-xs font-medium leading-relaxed text-amber-600 dark:text-amber-300">
          {disabledReason}
        </p>
      )}
    </div>
  );
}