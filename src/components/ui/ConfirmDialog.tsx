"use client";

import { AlertTriangle, Trash2, X } from "lucide-react";
import { useEffect } from "react";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "accent";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  detail,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "danger",
  busy = false,
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const isDanger = tone === "danger";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-studio-ink/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="studio-card-bg w-full max-w-md rounded-2xl border p-5 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-3.5">
          <div
            className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${
              isDanger
                ? "border-red-500/35 bg-red-500/12 text-red-500 dark:text-red-400"
                : "border-studio-accent/35 bg-studio-accent/15 text-studio-accent"
            }`}
          >
            {isDanger ? <Trash2 size={18} /> : <AlertTriangle size={18} />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="confirm-dialog-title" className="text-base font-bold text-studio-text">
              {title}
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-studio-muted">{description}</p>
            {detail && (
              <p className="studio-control-bg selectable mt-2.5 truncate rounded-lg border px-2.5 py-1.5 font-mono text-xs text-studio-text">
                {detail}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close dialog"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-studio-muted transition hover:bg-studio-panelSoft hover:text-studio-text disabled:opacity-50"
          >
            <X size={15} />
          </button>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="studio-soft-chip-bg rounded-xl border px-4 py-2 text-sm font-semibold text-studio-text transition hover:border-studio-accent/60 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`rounded-xl px-4 py-2 text-sm font-semibold shadow-sm transition disabled:opacity-60 ${
              isDanger
                ? "bg-red-600 text-white hover:bg-red-500"
                : "bg-studio-accent text-studio-accentContrast hover:bg-studio-accentHover"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
