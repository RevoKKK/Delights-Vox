"use client";

import { useEffect, useState } from "react";

interface WebView2Host {
  postMessage: (message: unknown) => void;
  addEventListener: (type: "message", listener: (event: { data: unknown }) => void) => void;
  removeEventListener: (type: "message", listener: (event: { data: unknown }) => void) => void;
}

interface NativeWindow extends Window {
  chrome?: {
    webview?: WebView2Host;
  };
}

function getWebView(): WebView2Host | null {
  if (typeof window === "undefined") return null;
  return (window as NativeWindow).chrome?.webview ?? null;
}

export function NativeAppBridge() {
  const [exitOpen, setExitOpen] = useState(false);
  const [isClosing, setIsClosing] = useState(false);

  // 1. Prevent accidental file drag-drop outside dropzones from hijacking the app window
  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types?.includes("Files")) {
        event.preventDefault();
      }
    };
    const onDrop = (event: DragEvent) => {
      if (!event.defaultPrevented && event.dataTransfer?.types?.includes("Files")) {
        event.preventDefault();
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  // 2. WebView2 native bridge: theme title-bar sync + custom exit confirmation
  useEffect(() => {
    const webview = getWebView();
    if (!webview) return;

    const sendTheme = () => {
      const isDark = document.documentElement.classList.contains("dark");
      webview.postMessage({ type: "theme", theme: isDark ? "dark" : "light" });
    };

    webview.postMessage({ type: "bridge-ready" });
    sendTheme();

    const observer = new MutationObserver(() => sendTheme());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"]
    });

    const onMessage = (event: { data: unknown }) => {
      let payload: { type?: string } | null = null;
      if (typeof event.data === "string") {
        try {
          payload = JSON.parse(event.data) as { type?: string };
        } catch {
          return;
        }
      } else if (event.data && typeof event.data === "object") {
        payload = event.data as { type?: string };
      }

      if (payload?.type === "request-exit") {
        webview.postMessage({ type: "exit-prompt-opened" });
        setIsClosing(false);
        setExitOpen(true);
      }
    };

    webview.addEventListener("message", onMessage);
    return () => {
      observer.disconnect();
      webview.removeEventListener("message", onMessage);
    };
  }, []);

  // 3. Escape key cancels exit modal
  useEffect(() => {
    if (!exitOpen || isClosing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setExitOpen(false);
        getWebView()?.postMessage({ type: "cancel-exit" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exitOpen, isClosing]);

  if (!exitOpen) return null;

  const handleCancel = () => {
    if (isClosing) return;
    setExitOpen(false);
    getWebView()?.postMessage({ type: "cancel-exit" });
  };

  const handleConfirmExit = () => {
    if (isClosing) return;
    setIsClosing(true);
    getWebView()?.postMessage({ type: "confirm-exit" });
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="native-exit-title"
      onClick={handleCancel}
    >
      <div
        className="studio-card-bg w-full max-w-md rounded-2xl border p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-500">
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v9m6.364-5.364a9 9 0 11-12.728 0" />
            </svg>
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="native-exit-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Exit Delights Voice Clone?
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              {isClosing
                ? "Stopping local studio server and releasing GPU VRAM..."
                : "Local studio server and GPU engine will stop cleanly and release VRAM automatically."}
            </p>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={isClosing}
            onClick={handleCancel}
            className="studio-control-bg rounded-xl border px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-800/80"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isClosing}
            onClick={handleConfirmExit}
            className="rounded-xl bg-[#00AEB7] px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[#06B6D4] disabled:opacity-60"
          >
            {isClosing ? "Closing..." : "Exit Studio"}
          </button>
        </div>
      </div>
    </div>
  );
}