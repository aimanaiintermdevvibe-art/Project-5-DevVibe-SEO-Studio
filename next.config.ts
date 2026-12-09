import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    serverActions: {
      // Uploads go through Server Actions (case study ZIP / HTML files, the old SEO file); the default is 1 MB.
      bodySizeLimit: "10mb",
    },
  },
};

export default nextConfig;
