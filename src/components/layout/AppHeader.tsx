"use client";

import {
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  FilePenLine,
  FolderOpen,
  Mic,
  Moon,
  RefreshCw,
  Sun
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import packageJson from "../../../package.json";
import { useEngineStatus } from "@/components/layout/EngineStatusProvider";
import { StorageDataModal } from "@/components/layout/StorageDataModal";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { StatusDot, type StatusTone } from "@/components/ui/StatusDot";

type ActiveTab = "script" | "voiceover" | "history";

const APP_VERSION = `v${packageJson.version}`;
const THEME_STORAGE_KEY = "delights-vox-theme";
const SIDEBAR_STORAGE_KEY = "delights-vox-sidebar-collapsed";

const navItems = [
  { key: "voiceover" as const, href: "/", label: "Voice Over", shortcut: "1", icon: Mic },
  { key: "script" as const, href: "/script", label: "Script", shortcut: "2", icon: FilePenLine },
  { key: "history" as const, href: "/history", label: "Projects", shortcut: "3", icon: FolderKanban }
];

function resolveActiveTab(pathname: string): ActiveTab {
  if (pathname.startsWith("/script")) return "script";
  if (pathname.startsWith("/history")) return "history";
  return "voiceover";
}

function getEngineDotTone(phase: "checking" | "loading" | "ready" | "offline", backend: "local" | "huggingface-space"): {
  tone: StatusTone;
  pulse: boolean;
} {
  if (phase === "ready") return { tone: "success", pulse: false };
  if (phase === "loading" || phase === "checking") return { tone: "warning", pulse: true };
  if (backend === "huggingface-space") return { tone: "danger", pulse: false };
  return { tone: "idle", pulse: false };
}

export function AppHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const { engineStatus, providerHealthLoading, refreshEngine } = useEngineStatus();
  const activeTab = resolveActiveTab(pathname || "/");

  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [collapsed, setCollapsed] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);

  useEffect(() => {
    const isLight = document.documentElement.classList.contains("dark") === false;
    document.documentElement.classList.toggle("light", isLight);
    document.documentElement.dataset.theme = isLight ? "light" : "dark";
    setTheme(isLight ? "light" : "dark");
    try {
      if (localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1") {
        setCollapsed(true);
      }
    } catch {
      // Ignore storage restrictions
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      const isDark = next === "dark";
      document.documentElement.classList.toggle("dark", isDark);
      document.documentElement.classList.toggle("light", !isDark);
      document.documentElement.dataset.theme = next;
      document.documentElement.style.colorScheme = next;
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  }, []);

  // Context menu guard, keyboard shortcuts, and browser-only beforeunload fallback
  useEffect(() => {
    const isNativeHost = Boolean(
      (window as Window & { chrome?: { webview?: unknown } }).chrome?.webview
    );

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    const handleContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const isEditable =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable ||
        Boolean(target.closest("input, textarea, [contenteditable='true'], .selectable"));
      if (!isEditable) {
        event.preventDefault();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === "b") {
        event.preventDefault();
        toggleCollapsed();
        return;
      }
      const matched = navItems.find((item) => item.shortcut === key);
      if (matched) {
        event.preventDefault();
        router.push(matched.href);
      }
    };

    if (!isNativeHost) {
      window.addEventListener("beforeunload", handleBeforeUnload);
    }
    window.addEventListener("contextmenu", handleContextMenu);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      if (!isNativeHost) {
        window.removeEventListener("beforeunload", handleBeforeUnload);
      }
      window.removeEventListener("contextmenu", handleContextMenu);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [router, toggleCollapsed]);

  const dot = getEngineDotTone(engineStatus.phase, engineStatus.backend);

  return (
    <>
      {/* Mobile / Compact Top Bar */}
      <header className="studio-topbar-bg sticky top-0 z-40 flex items-center justify-between gap-3 px-4 py-3 lg:hidden">
        <button
          type="button"
          onClick={() => router.push("/")}
          className="flex min-w-0 items-center gap-2.5 text-left"
        >
          <BrandLogo size={32} className="shrink-0" />
          <div className="min-w-0">
            <p className="truncate text-sm font-bold tracking-tight text-studio-text">Delights Vox</p>
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-studio-muted">
              <StatusDot tone={dot.tone} pulse={dot.pulse} />
              <span className="truncate">{engineStatus.label}</span>
            </p>
          </div>
        </button>

        <div className="flex items-center gap-1.5">
          <nav aria-label="Primary" className="flex items-center gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => router.push(item.href)}
                  title={`${item.label} (Ctrl+${item.shortcut})`}
                  className={`grid h-9 w-9 place-items-center rounded-xl transition ${
                    isActive
                      ? "bg-studio-accent/15 text-studio-accent ring-1 ring-inset ring-studio-accent/30"
                      : "text-studio-muted hover:bg-studio-panelSoft hover:text-studio-text"
                  }`}
                >
                  <Icon size={17} />
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => setStorageOpen(true)}
            aria-label="Storage and local folders"
            title="Storage & Local Data"
            className="studio-soft-chip-bg grid h-9 w-9 place-items-center rounded-xl border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-accent"
          >
            <FolderOpen size={16} />
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            className="studio-soft-chip-bg grid h-9 w-9 place-items-center rounded-xl border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-text"
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </header>

      {/* Desktop Persistent Left Sidebar */}
      <aside
        className={`group/sidebar studio-sidebar-bg sticky top-0 z-30 hidden h-screen shrink-0 flex-col transition-[width] duration-200 lg:flex ${
          collapsed ? "w-[74px]" : "w-[236px]"
        }`}
      >
        {/* Subtle Edge Collapse / Expand Toggle */}
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            toggleCollapsed();
            event.currentTarget.blur();
          }}
          title={collapsed ? "Expand sidebar (Ctrl+B)" : "Collapse sidebar (Ctrl+B)"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="studio-card-bg absolute -right-3 top-7 z-40 grid h-6 w-6 place-items-center rounded-full border text-studio-muted opacity-0 shadow-md transition duration-150 hover:border-studio-accent hover:text-studio-accent focus:outline-none focus-visible:outline-none group-hover/sidebar:opacity-100"
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
        </button>

        {/* Brand Header */}
        <div className="studio-sidebar-divider flex h-[74px] items-center border-b px-4">
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              router.push("/");
              event.currentTarget.blur();
            }}
            className={`flex min-w-0 items-center text-left transition-opacity hover:opacity-90 focus:outline-none focus-visible:outline-none ${
              collapsed ? "mx-auto justify-center" : "gap-3"
            }`}
          >
            <BrandLogo size={34} className="shrink-0" />
            {!collapsed && (
              <div className="min-w-0">
                <p className="truncate text-[15px] font-bold leading-tight tracking-tight text-studio-text">
                  Delights Vox
                </p>
                <p className="mt-0.5 truncate text-[10px] font-semibold uppercase tracking-[0.14em] text-studio-accent">
                  AI Voice Lab
                </p>
              </div>
            )}
          </button>
        </div>

        {/* Navigation Section */}
        <div className="flex-1 overflow-y-auto px-3 py-4">
          {!collapsed && (
            <p className="mb-2 px-2.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-studio-muted/70">
              Workspace
            </p>
          )}
          <nav aria-label="Main navigation" className="grid gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => router.push(item.href)}
                  title={`${item.label} (Ctrl+${item.shortcut})`}
                  className={`group relative flex h-10 items-center rounded-xl text-[13.5px] font-medium transition ${
                    collapsed ? "justify-center px-0" : "gap-3 px-3"
                  } ${
                    isActive
                      ? "bg-studio-accent/12 font-semibold text-studio-accent ring-1 ring-inset ring-studio-accent/25"
                      : "text-studio-muted hover:bg-studio-panelSoft/75 hover:text-studio-text"
                  }`}
                >
                  {isActive && !collapsed && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-2 left-0 top-2 w-[3px] rounded-r-full bg-studio-accent"
                    />
                  )}
                  <Icon
                    size={17}
                    className={`shrink-0 transition ${
                      isActive ? "text-studio-accent" : "text-studio-muted/85 group-hover:text-studio-text"
                    }`}
                  />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                  {!collapsed && (
                    <kbd
                      className={`ml-auto rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition ${
                        isActive
                          ? "bg-studio-accent/15 text-studio-accent"
                          : "text-studio-muted/55 opacity-0 group-hover:opacity-100"
                      }`}
                    >
                      Ctrl+{item.shortcut}
                    </kbd>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Compact Bottom Engine Status + Utility Strip */}
        <div className="studio-sidebar-divider mt-auto grid gap-2.5 border-t p-3">
          <div
            title={`${engineStatus.label} — ${engineStatus.detail}`}
            className={`studio-control-bg flex items-center rounded-xl border ${
              collapsed ? "justify-center px-0 py-2.5" : "justify-between gap-2 px-3 py-2"
            }`}
          >
            <div className={`flex min-w-0 items-center ${collapsed ? "justify-center" : "gap-2.5"}`}>
              <StatusDot tone={dot.tone} pulse={dot.pulse} />
              {!collapsed && (
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold leading-tight text-studio-text">
                    {engineStatus.label}
                  </p>
                  <p className="mt-0.5 truncate text-[10px] text-studio-muted">
                    {engineStatus.backend === "huggingface-space" ? "Online HF" : "Local GPU"}
                  </p>
                </div>
              )}
            </div>

            {!collapsed && (
              <button
                type="button"
                disabled={providerHealthLoading}
                onClick={() => void refreshEngine(true)}
                aria-label="Refresh engine status"
                title="Refresh engine status"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-studio-muted transition hover:bg-studio-panelSoft hover:text-studio-accent disabled:opacity-50"
              >
                <RefreshCw size={13} className={providerHealthLoading ? "animate-spin" : ""} />
              </button>
            )}
          </div>

          {/* Unified Version + Storage + Theme Strip */}
          <div
            className={`flex items-center ${
              collapsed ? "flex-col gap-1.5" : "justify-between px-1"
            }`}
          >
            {!collapsed && (
              <span className="text-[11px] font-medium tabular-nums text-studio-muted/75">
                {APP_VERSION}
              </span>
            )}
            <div className={`flex items-center gap-1.5 ${collapsed ? "flex-col" : ""}`}>
              <button
                type="button"
                onClick={() => setStorageOpen(true)}
                aria-label="Storage and local folders"
                title="Storage & Local Data"
                className="studio-soft-chip-bg grid h-8 w-8 place-items-center rounded-lg border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-accent"
              >
                <FolderOpen size={15} />
              </button>
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
                className="studio-soft-chip-bg grid h-8 w-8 place-items-center rounded-lg border text-studio-muted transition hover:border-studio-accent/60 hover:text-studio-accent"
              >
                {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
              </button>
            </div>
            {collapsed && (
              <span className="text-[10px] font-medium tabular-nums text-studio-muted/70">
                {APP_VERSION}
              </span>
            )}
          </div>
        </div>
      </aside>

      <StorageDataModal open={storageOpen} onClose={() => setStorageOpen(false)} />
    </>
  );
}
