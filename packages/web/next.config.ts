import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@dtw/db", "@dtw/pipeline"],
  webpack: (config) => {
    // Workspace packages use NodeNext-style explicit ".js" import
    // extensions (correct for native Node/tsx execution in the CLI), but
    // webpack won't resolve those against ".ts" source files without this.
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
};

export default nextConfig;
