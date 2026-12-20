import type { NextConfig } from "next";

// Pure static export: no server routes, no backend, no secrets.
const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  transpilePackages: ["@azhar/sdk"],
  trailingSlash: true,
};

export default nextConfig;
