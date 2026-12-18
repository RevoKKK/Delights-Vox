import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        studio: {
          ink: "rgb(var(--dl-bg-rgb) / <alpha-value>)",
          panel: "rgb(var(--dl-surface-rgb) / <alpha-value>)",
          panelSoft: "rgb(var(--dl-surface-2-rgb) / <alpha-value>)",
          border: "rgb(var(--dl-border-rgb) / <alpha-value>)",
          text: "rgb(var(--dl-text-rgb) / <alpha-value>)",
          muted: "rgb(var(--dl-muted-rgb) / <alpha-value>)",
          accent: "rgb(var(--dl-accent-rgb) / <alpha-value>)",
          accentHover: "rgb(var(--dl-accent-hover-rgb) / <alpha-value>)",
          accentContrast: "rgb(var(--dl-accent-contrast-rgb) / <alpha-value>)",
          secondary: "rgb(var(--dl-secondary-rgb) / <alpha-value>)",
          success: "rgb(var(--dl-success-rgb) / <alpha-value>)",
          amber: "rgb(var(--dl-warning-rgb) / <alpha-value>)",
          danger: "rgb(var(--dl-danger-rgb) / <alpha-value>)"
        }
      },
      fontFamily: {
        sans: ["var(--dl-font-sans)"],
        mono: ["var(--dl-font-mono)"]
      }
    }
  },
  plugins: []
};

export default config;
