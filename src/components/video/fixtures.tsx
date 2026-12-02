import type { SerializedVideo } from "@/lib/video/contract";
import { KoVideoProvider } from "./flag-context";
import { VideoJobsProvider } from "./jobs-context";

export const BRAND = "3aac081f-cae5-446c-af3a-eaa2dfc3f916";

/* A poster that is a real image, so a static render paints a frame. */
export const POSTER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b3b5c"/><stop offset="1" stop-color="#e98b2a"/></linearGradient></defs><rect width="1080" height="1920" fill="url(#g)"/><rect x="390" y="420" width="300" height="680" rx="60" fill="#f4c24d"/><rect x="450" y="320" width="180" height="120" rx="24" fill="#2d6a4f"/><rect x="0" y="1180" width="1080" height="240" fill="rgba(0,0,0,0.45)"/><text x="80" y="1320" font-family="sans-serif" font-size="80" font-weight="700" fill="#fff">Cold-pressed mango</text></svg>',
  );

export function videoRow(
  overrides: Partial<SerializedVideo> = {},
): SerializedVideo {
  const id = overrides.id ?? "v1";
  return {
    id,
    kind: "product",
    status: "succeeded",
    aspect: "9:16",
    width: 1080,
    height: 1920,
    durationS: 8,
    hasAudio: true,
    url: `https://cdn.example/${id}.mp4`,
    posterUrl: POSTER,
    downloadUrl: `/api/video/generations/${id}/download`,
    headline: "Cold-pressed mango",
    fidelity: "pass",
    watermark: null,
    briefId: null,
    setId: null,
    error: null,
    jobId: null,
    createdAt: "2026-11-04T10:00:00.000Z",
    ...overrides,
  };
}

export function VideoOn({
  children,
  enabled = true,
  monthlyLimit = 20,
}: {
  children: React.ReactNode;
  enabled?: boolean;
  monthlyLimit?: number;
}) {
  return (
    <KoVideoProvider enabled={enabled} monthlyLimit={monthlyLimit}>
      <VideoJobsProvider>{children}</VideoJobsProvider>
    </KoVideoProvider>
  );
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    ...init,
  });
}
