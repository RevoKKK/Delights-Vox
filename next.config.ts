import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  turbopack: {
    root: projectRoot
  },
  outputFileTracingExcludes: {
    "/api/voxcpm-local": [
      "./local-server/**",
      "./data/**",
      "./scripts/**",
      "./public/**",
      "./next.config.ts"
    ]
  }
};

export default nextConfig;
