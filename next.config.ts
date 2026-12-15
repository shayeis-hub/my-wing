import type { NextConfig } from "next";

const nextConfig: NextConfig = {

  env: {
    NEXT_PUBLIC_CLIENT_BUILD: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || process.env.VERCEL_DEPLOYMENT_ID || "dev",
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "firebasestorage.googleapis.com" },
    ],
  },
  // Only the Derech Keva portal (and, in development, localhost) may show Wingpact inside a frame.
  async headers() {
    const ancestors = `frame-ancestors 'self' https://club.wingpact.app${process.env.NODE_ENV === "production" ? "" : " http://localhost:* http://127.0.0.1:*"}`;
    return [{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: ancestors }] }];
  },
  experimental: {
    serverActions: { bodySizeLimit: "10mb" },
  },
};

export default nextConfig;
