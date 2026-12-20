import type { NextConfig } from "next";

// Pure static export: no server routes, no backend, no secrets.
const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  transpilePackages: ["@azhar/sdk"],
  trailingSlash: true,
  // Set when hosted under a sub-path, e.g. GitHub Pages project sites (/AZHAR). Empty for a root domain.
  basePath: process.env.PAGES_BASE_PATH || undefined,
};

export default nextConfig;
