import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        studio: {
          ink: "rgb(var(--studio-ink) / <alpha-value>)",
          panel: "rgb(var(--studio-panel) / <alpha-value>)",
          panelSoft: "rgb(var(--studio-panel-soft) / <alpha-value>)",
          border: "rgb(var(--studio-border) / <alpha-value>)",
          text: "rgb(var(--studio-text) / <alpha-value>)",
          muted: "rgb(var(--studio-muted) / <alpha-value>)",
          accent: "rgb(var(--studio-accent) / <alpha-value>)",
          accentHover: "rgb(var(--studio-accent-hover) / <alpha-value>)",
          amber: "rgb(var(--studio-amber) / <alpha-value>)"
        }
      }
    }
  },
  plugins: []
};

export default config;