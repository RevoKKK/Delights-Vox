import type { Metadata } from "next";
import { EngineStatusProvider } from "@/components/layout/EngineStatusProvider";
import { NativeAppBridge } from "@/components/layout/NativeAppBridge";
import { StudioAppFrame } from "@/components/layout/StudioPageShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "Delights Voice Clone",
  description: "Local-first Burmese and English voice cloning studio"
};

const themeInitScript = `
(function() {
  try {
    var saved = localStorage.getItem("delights-voice-theme");
    var isLight = saved === "light";
    document.documentElement.classList.toggle("dark", !isLight);
    document.documentElement.style.colorScheme = isLight ? "light" : "dark";
  } catch (e) {
    document.documentElement.classList.add("dark");
  }
})();
`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="antialiased">
        <EngineStatusProvider>
          <StudioAppFrame>{children}</StudioAppFrame>
          <NativeAppBridge />
        </EngineStatusProvider>
      </body>
    </html>
  );
}