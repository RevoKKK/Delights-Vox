import type { Metadata } from "next";
import { EngineStatusProvider } from "@/components/layout/EngineStatusProvider";
import { NativeAppBridge } from "@/components/layout/NativeAppBridge";
import { StudioAppFrame } from "@/components/layout/StudioPageShell";
import { VoiceWorkspaceProvider } from "@/components/layout/VoiceWorkspaceProvider";
import "./delights-theme.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Delights Vox",
  description: "Local-first Burmese and English voice cloning studio"
};

const themeInitScript = `
(function() {
  try {
    var saved = localStorage.getItem("delights-vox-theme");
    var isLight = saved === "light";
    var root = document.documentElement;
    root.classList.toggle("dark", !isLight);
    root.classList.toggle("light", isLight);
    root.dataset.theme = isLight ? "light" : "dark";
    root.style.colorScheme = isLight ? "light" : "dark";
  } catch (e) {
    document.documentElement.classList.add("dark");
    document.documentElement.classList.remove("light");
    document.documentElement.dataset.theme = "dark";
  }
})();
`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-app="vox" className="dark" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="antialiased">
        <EngineStatusProvider>
          <VoiceWorkspaceProvider>
            <StudioAppFrame>{children}</StudioAppFrame>
            <NativeAppBridge />
          </VoiceWorkspaceProvider>
        </EngineStatusProvider>
      </body>
    </html>
  );
}
