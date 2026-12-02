import type { NextConfig } from "next";

// Allow remote logo images served from the configured R2 public/custom domain.
const r2Host = process.env.R2_PUBLIC_BASE_URL
  ? (() => {
      try {
        return new URL(process.env.R2_PUBLIC_BASE_URL as string).hostname;
      } catch {
        return null;
      }
    })()
  : null;

// Presigned uploads PUT straight from the browser to the R2 S3 endpoint
// (virtual-hosted bucket subdomain), so connect-src must allow that host.
const r2UploadOrigin = process.env.R2_ACCOUNT_ID
  ? `https://${process.env.R2_BUCKET ? `${process.env.R2_BUCKET}.` : ""}${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
  : null;

// CSP ships Report-Only so it observes violations without breaking Next's inline
// runtime, PostHog, or R2 images. Add a report endpoint, then flip to enforcing
// `Content-Security-Policy` once the report stream is clean.
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://us.i.posthog.com https://us-assets.i.posthog.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  /* KO video plays and downloads from signed R2 GET URLs on the same
     bucket host the uploads PUT to (or the public domain). Without its own
     media-src, <video> falls back to default-src 'self' and every player
     would break the day this policy is enforced. */
  `media-src 'self' blob:${r2UploadOrigin ? ` ${r2UploadOrigin}` : ""}${r2Host ? ` https://${r2Host}` : ""}`,
  `connect-src 'self' https://us.i.posthog.com https://us-assets.i.posthog.com${r2UploadOrigin ? ` ${r2UploadOrigin}` : ""}`,
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  },
  { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy },
];

/* The worker resolves next/og itself at run time, outside the bundle, so
   what next/og loads (its wasm and fallback faces) is traced with it. */
const RENDER_FILES = [
  "./src/lib/design/render/fonts/*.ttf",
  "./src/lib/design/render/satori-worker.cjs",
  "./node_modules/next/og.js",
  "./node_modules/next/dist/server/og/**",
  "./node_modules/next/dist/compiled/@vercel/og/**",
];

/* KO video spawns ffmpeg and ffprobe from a path (src/lib/video/compose/
   binaries.mjs), which the tracer cannot follow, so they are listed for
   every route that composes: the job poll, where clips and slideshows are
   finished, and the generate route, whose after() starts a slideshow. The
   glob takes whichever @ffprobe-installer platform package pnpm installed.
   scripts/check-build-output.mjs fails the build if either goes missing. */
const VIDEO_BINARY_FILES = [
  "./node_modules/ffmpeg-static/ffmpeg",
  "./node_modules/@ffprobe-installer/*/ffprobe",
];
const COMPOSE_FILES = [...RENDER_FILES, ...VIDEO_BINARY_FILES];

/* The keys are globs matched against the route, so a dynamic segment's
   brackets are a character class: "/api/jobs/[id]" matched no route under
   Turbopack 16.4.1 and its includes were silently dropped (next/og.js was
   missing from that route's trace). Escaped, they match the literal
   segment, as the Next docs show for [[...slug]]. */
function routeKey(route: string): string {
  return route.replace(/[[\]]/g, "\\$&");
}

const nextConfig: NextConfig = {
  serverExternalPackages: ["postgres", "@node-rs/argon2"],
  /* scripts/fetch-fonts.mjs vendors these before the build, but fonts.ts reads
     them through a runtime join of process.cwd() that the tracer cannot
     follow. Without the explicit include they never reach the function that
     renders designs, and every render silently falls back to Google Fonts —
     which is the whole defect. Keyed on every route that renders: generate,
     a set's frame regenerate, and the job poll that resumes a paused set.
     The render worker (satori-pool.ts) is started from a file path at run
     time too, so it is listed for the same reason. */
  outputFileTracingIncludes: {
    [routeKey("/api/design/generate")]: RENDER_FILES,
    [routeKey("/api/design/generations/[id]/regenerate-frame")]: RENDER_FILES,
    [routeKey("/api/jobs/[id]")]: COMPOSE_FILES,
    [routeKey("/api/video/generate")]: COMPOSE_FILES,
    /* The gallery bundles the job wiring for its sweep, which reaches the
       satori measurer the end-card contact is checked with; it never
       composes, so it carries no binaries. */
    [routeKey("/api/video/generations")]: RENDER_FILES,
  },
  images: {
    remotePatterns: r2Host ? [{ protocol: "https", hostname: r2Host }] : [],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
