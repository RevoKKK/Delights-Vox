"use client";

import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  Cpu,
  FileText,
  FolderOpen,
  History,
  Mic2,
  Moon,
  RefreshCw,
  Sun
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./BrandLogo";

export const APP_VERSION = "v1.0.0";

export interface EngineUiStatus {
  phase: "checking" | "loading" | "ready" | "offline";
  backend: "local" | "huggingface-space";
  label: string;
  detail: string;
}

interface AppHeaderProps {
  activeTab: "script" | "voiceover" | "history" | "storage";
  engineStatus?: EngineUiStatus;
  checkingEngine?: boolean;
  onRefreshEngine?: () => void;
}

const THEME_STORAGE_KEY = "delights-voice-theme";
const SIDEBAR_STORAGE_KEY = "delights-voice-sidebar-collapsed";

const STUDIO_NAV: Array<{
  id: AppHeaderProps["activeTab"];
  href: string;
  label: string;
  shortcut: string;
  icon: typeof Mic2;
}> = [
  { id: "voiceover", href: "/", label: "Voice Over", shortcut: "1", icon: Mic2 },
  { id: "script", href: "/script", label: "Script", shortcut: "2", icon: FileText }
];

const LIBRARY_NAV: Array<{
  id: AppHeaderProps["activeTab"];
  href: string;
  label: string;
  shortcut: string;
  icon: typeof Mic2;
}> = [
  { id: "history", href: "/history", label: "History", shortcut: "3", icon: History },
  { id: "storage", href: "/storage", label: "Folders", shortcut: "4", icon: FolderOpen }
];

const ALL_NAV = [...STUDIO_NAV, ...LIBRARY_NAV];

const FALLBACK_ENGINE: EngineUiStatus = {
  phase: "checking",
  backend: "local",
  label: "Connecting...",
  detail: "Checking voice engine..."
};

export function AppHeader({
  activeTab,
  engineStatus = FALLBACK_ENGINE,
  checkingEngine = false,
  onRefreshEngine
}: AppHeaderProps) {
  const router = useRouter();
  const [isDark, setIsDark] = useState(true);
  const [mounted, setMounted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const navigateTo = useCallback(
    (href: string, tabId: AppHeaderProps["activeTab"]) => {
      if (tabId === activeTab) return;
      router.push(href);
    },
    [activeTab, router]
  );

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  }, []);

  useEffect(() => {
    setIsDark(document.documentElement.classList.contains("dark"));
    try {
      setCollapsed(localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1");
    } catch {
      // Ignore storage restrictions
    }
    setMounted(true);

    for (const item of ALL_NAV) {
      router.prefetch(item.href);
    }
  }, [router]);

  // Native desktop feel: disable browser right-click menu & accidental dragging outside text fields
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      return Boolean(target.closest('input, textarea, select, [contenteditable="true"], .selectable'));
    };

    const handleContextMenu = (event: MouseEvent) => {
      if (!isEditableTarget(event.target)) {
        event.preventDefault();
      }
    };

    const handleDragStart = (event: DragEvent) => {
      if (!isEditableTarget(event.target)) {
        event.preventDefault();
      }
    };

    document.addEventListener("contextmenu", handleContextMenu);
    document.addEventListener("dragstart", handleDragStart);
    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
      document.removeEventListener("dragstart", handleDragStart);
    };
  }, []);

  // Desktop keyboard shortcuts: Ctrl+1..4 for tabs, Ctrl+B for sidebar collapse
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();

      if (key === "b") {
        event.preventDefault();
        toggleCollapsed();
        return;
      }

      const matched = ALL_NAV.find((item) => item.shortcut === key);
      if (matched) {
        event.preventDefault();
        navigateTo(matched.href, matched.id);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [navigateTo, toggleCollapsed]);

  // Confirm before closing the app window to reduce accidental exits
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  function toggleTheme() {
    const nextDark = !isDark;
    document.documentElement.classList.toggle("dark", nextDark);
    document.documentElement.style.colorScheme = nextDark ? "dark" : "light";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextDark ? "dark" : "light");
    } catch {
      // Ignore storage restrictions
    }
    setIsDark(nextDark);
  }

  const dotClass =
    engineStatus.phase === "ready"
      ? "bg-studio-accent shadow-[0_0_8px_rgba(0,174,183,0.85)]"
      : engineStatus.phase === "loading" || engineStatus.phase === "checking"
        ? "bg-amber-400 animate-pulse"
        : "bg-slate-400 dark:bg-slate-600";

  const statusTextClass =
    engineStatus.phase === "ready"
      ? "text-studio-accent"
      : engineStatus.phase === "loading" || engineStatus.phase === "checking"
        ? "text-amber-600 dark:text-amber-300"
        : "text-studio-muted";

  const EngineIcon = engineStatus.backend === "huggingface-space" ? Cloud : Cpu;

  const renderNavButton = (item: (typeof ALL_NAV)[number]) => {
    const Icon = item.icon;
    const active = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => navigateTo(item.href, item.id)}
        title={collapsed ? `${item.label} (Ctrl+${item.shortcut})` : `Ctrl+${item.shortcut}`}
        className={`group relative flex w-full items-center rounded-xl text-left text-[13.5px] font-semibold transition ${
          collapsed ? "justify-center px-0 py-2.5" : "gap-3 px-3 py-2.5"
        } ${
          active
            ? "bg-studio-accent/14 text-studio-accent shadow-[inset_0_0_0_1px_rgba(0,174,183,0.3)]"
            : "text-studio-muted hover:bg-studio-panelSoft/90 hover:text-studio-text"
        }`}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-studio-accent shadow-[0_0_10px_rgba(0,174,183,0.9)]"
          />
        )}
        <Icon
          size={17}
          className={`shrink-0 transition ${
            active ? "text-studio-accent" : "text-studio-muted group-hover:text-studio-text"
          }`}
        />
        {!collapsed && <span className="truncate">{item.label}</span>}
      </button>
    );
  };

  return (
    <>
      {/* Desktop Left Sidebar */}
      <aside
        className={`relative hidden shrink-0 flex-col border-r border-studio-border/80 bg-studio-panel/95 shadow-[1px_0_0_rgba(255,255,255,0.02)] backdrop-blur-md transition-[width] duration-200 lg:sticky lg:top-0 lg:flex lg:h-screen ${
          collapsed ? "w-[74px]" : "w-[252px]"
        }`}
      >
        {/* Fixed Edge Collapse/Expand Handle — never shifts other buttons */}
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar (Ctrl+B)" : "Collapse sidebar (Ctrl+B)"}
          className="absolute -right-3 top-[23px] z-20 grid h-6 w-6 place-items-center rounded-full border border-studio-border bg-studio-panel text-studio-muted shadow-sm transition hover:border-studio-accent hover:text-studio-accent"
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
        </button>

        {/* Brand Header (stable in both expanded & collapsed modes) */}
        <div
          className={`flex h-[72px] items-center border-b border-studio-border/70 px-3.5 ${
            collapsed ? "justify-center" : "justify-start"
          }`}
        >
          <button
            type="button"
            onClick={() => navigateTo("/", "voiceover")}
            title="Delights Voice Clone"
            className="flex min-w-0 items-center gap-2.5 text-left"
          >
            <BrandLogo size={36} className="shrink-0 drop-shadow-sm" />
            {!collapsed && (
              <div className="min-w-0 leading-tight">
                <p className="truncate text-[14.5px] font-bold tracking-tight text-studio-text">
                  Delights Voice
                </p>
                <p className="truncate text-[11px] font-medium text-studio-muted">Voice Clone Studio</p>
              </div>
            )}
          </button>
        </div>

        {/* Grouped Navigation */}
        <nav className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-5" aria-label="Primary navigation">
          <div className="grid gap-1">
            {!collapsed && (
              <p className="mb-1 px-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-studio-muted/75">
                Studio
              </p>
            )}
            {STUDIO_NAV.map(renderNavButton)}
          </div>

          <div className="grid gap-1">
            {!collapsed && (
              <p className="mb-1 px-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-studio-muted/75">
                Library
              </p>
            )}
            {LIBRARY_NAV.map(renderNavButton)}
          </div>
        </nav>

        {/* Fixed Bottom Utility Footer: 1) Engine Status, 2) Theme Toggle, 3) Version v1.0.0 */}
        <div className="grid gap-2 border-t border-studio-border/70 p-3">
          {collapsed ? (
            <button
              type="button"
              onClick={onRefreshEngine}
              title={`${engineStatus.label} — ${engineStatus.detail} (Click to refresh)`}
              aria-label={engineStatus.label}
              className="mx-auto grid h-9 w-9 place-items-center rounded-xl border border-studio-border bg-studio-panelSoft/75 transition hover:border-studio-accent/60"
            >
              <span className={`h-2.5 w-2.5 rounded-full ${dotClass}`} />
            </button>
          ) : (
            <div className="studio-control-bg flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
                <EngineIcon size={13} className="shrink-0 text-studio-muted" />
                <span className={`truncate text-xs font-semibold ${statusTextClass}`}>
                  {engineStatus.label}
                </span>
              </div>
              {onRefreshEngine && (
                <button
                  type="button"
                  onClick={onRefreshEngine}
                  disabled={checkingEngine}
                  title="Refresh voice engine status"
                  aria-label="Refresh voice engine status"
                  className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-studio-muted transition hover:bg-studio-panelSoft hover:text-studio-text disabled:opacity-50"
                >
                  <RefreshCw size={12} className={checkingEngine ? "animate-spin" : ""} />
                </button>
              )}
            </div>
          )}

          {/* Theme Toggle stays in this exact bottom slot in both expanded & collapsed states */}
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            className={`flex items-center rounded-xl border border-studio-border/80 bg-studio-panelSoft/70 text-xs font-semibold text-studio-muted transition hover:border-studio-accent/50 hover:text-studio-text ${
              collapsed ? "mx-auto h-9 w-9 justify-center p-0" : "w-full justify-between px-3 py-2"
            }`}
          >
            {!collapsed && <span>{mounted ? (isDark ? "Dark Mode" : "Light Mode") : "Dark Mode"}</span>}
            {mounted ? (isDark ? <Sun size={14} /> : <Moon size={14} />) : <Sun size={14} />}
          </button>

          {/* Version Footer (Option A) */}
          <div className="pt-0.5 text-center">
            <span className="text-[10.5px] font-medium tracking-wide text-studio-muted/75">
              {collapsed ? APP_VERSION : `Delights Voice Clone · ${APP_VERSION}`}
            </span>
          </div>
        </div>
      </aside>

      {/* Compact Mobile / Narrow-Window Top Bar */}
      <header className="sticky top-0 z-30 border-b border-studio-border bg-studio-panel/95 px-3 py-2.5 backdrop-blur-md lg:hidden">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => navigateTo("/", "voiceover")}
            className="flex min-w-0 items-center gap-2.5 text-left"
          >
            <BrandLogo size={32} className="shrink-0" />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-bold tracking-tight text-studio-text">
                Delights Voice Clone{" "}
                <span className="ml-1 text-[10px] font-semibold text-studio-muted">{APP_VERSION}</span>
              </p>
              <p className="flex items-center gap-1.5 truncate text-[11px] font-medium text-studio-muted">
                <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
                <span>{engineStatus.label}</span>
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-studio-border bg-studio-panelSoft/80 text-studio-muted transition hover:border-studio-accent/50 hover:text-studio-text"
          >
            {mounted ? (isDark ? <Sun size={16} /> : <Moon size={16} />) : <Sun size={16} />}
          </button>
        </div>

        <nav
          className="mt-2.5 grid grid-cols-4 gap-1 rounded-xl border border-studio-border bg-studio-panelSoft/80 p-1"
          aria-label="Mobile navigation"
        >
          {ALL_NAV.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.href, item.id)}
                className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-semibold transition ${
                  active
                    ? "bg-studio-accent text-white shadow-sm"
                    : "text-studio-muted hover:text-studio-text"
                }`}
              >
                <Icon size={14} className="shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </header>
    </>
  );
}