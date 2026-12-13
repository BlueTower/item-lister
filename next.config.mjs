import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const projectRoot = dirname(fileURLToPath(import.meta.url));

// Stamped into the bundle at build time, so it reflects the last deploy.
function gitSha() {
  if (process.env.VERCEL_GIT_COMMIT_SHA)
    return process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7);
  try {
    return execSync("git rev-parse --short HEAD", {
      cwd: projectRoot,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "";
  }
}
const appVersion = JSON.parse(
  readFileSync(join(projectRoot, "package.json"), "utf8"),
).version;

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: {
    NEXT_PUBLIC_APP_VERSION: appVersion,
    NEXT_PUBLIC_BUILD_SHA: gitSha(),
    NEXT_PUBLIC_BUILD_TIME: new Date().toISOString(),
  },
  // Pin the workspace root to this project (a stray lockfile elsewhere on the
  // machine would otherwise confuse Next's root detection).
  outputFileTracingRoot: projectRoot,
  // The analyze API receives base64 photos in the request body.
  // Photos are resized in the browser first, but allow generous headroom.
  experimental: {
    serverActions: {
      bodySizeLimit: "12mb",
    },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // Keep this private deployment out of search results. Remove if you
          // ever want the live instance publicly discoverable.
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          // The quick-capture screen uses this site's own camera view; nothing
          // embedded or third-party may.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
          // Content-Security-Policy is set per-request by middleware.ts using a
          // random nonce, so it cannot be a static header here.
        ],
      },
    ];
  },
};

export default nextConfig;
