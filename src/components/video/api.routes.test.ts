// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* The UI's client (api.ts) against V3's real route handlers, so a change on
   either side of the contract's bodies fails here rather than in a browser.
   Only what lies under the routes (auth, database, bucket, rate limiter,
   the job) is stubbed. */

const getAuthUser = vi.fn();
const checkBrandAccess = vi.fn();
const createVideoJob = vi.fn();
const countVideoUnitsForWorkspace = vi.fn();
const listVideoGenerationsForBrand = vi.fn();
const checkRateLimit = vi.fn();
const resolveConfiguredVideoAdapters = vi.fn();

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/auth/get-user", () => ({ getAuthUser: () => getAuthUser() }));
vi.mock("@/lib/db/queries", () => ({
  checkBrandAccess: (...a: unknown[]) => checkBrandAccess(...a),
}));
vi.mock("@/lib/db/queries/video", () => ({
  createVideoJob: (...a: unknown[]) => createVideoJob(...a),
  countVideoUnitsForWorkspace: (...a: unknown[]) =>
    countVideoUnitsForWorkspace(...a),
  listVideoGenerationsForBrand: (...a: unknown[]) =>
    listVideoGenerationsForBrand(...a),
  inFlightVideoJobIds: async () => new Map(),
}));
vi.mock("@/lib/design/context", () => ({
  DesignContextError: class extends Error {},
  resolveDesignContext: vi.fn(async () => ({})),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
}));
vi.mock("@/lib/storage", async () => ({
  ...(await import("@/lib/storage-keys")),
  isStorageConfigured: () => true,
  getSignedReadUrl: async (key: string) => `https://signed.example/${key}`,
}));
vi.mock("@/lib/video/job/wiring", () => ({
  resolveConfiguredVideoAdapters: () => resolveConfiguredVideoAdapters(),
  slideshowSourceFor: vi.fn(),
  productionVideoJobDeps: () => ({}),
}));
vi.mock("@/lib/video/plan/end-card-fit", () => ({
  endCardFitsFor: async () => ({
    cta: async () => true,
    contact: async (text: string) => text.length <= 30,
  }),
}));
vi.mock("@/lib/video/job/run", () => ({
  runVideoJobSlice: vi.fn(),
  sweepAbandonedVideoJobs: vi.fn(async () => 0),
  sweepVideoGallery: vi.fn(async () => 0),
}));

import { GET as brandContactsGET } from "@/app/api/video/brand-contacts/route";
import { POST as generatePOST } from "@/app/api/video/generate/route";
import { GET as generationsGET } from "@/app/api/video/generations/route";
import {
  BRAND_ID,
  fakeAdapter,
  IMAGE_KEY,
  VIDEO_ID,
  videoRow,
} from "@/lib/video/job/testing";
import { fetchBrandContacts, listVideos, startVideo } from "./api";

/** Hands each client request to the route the URL names. */
const routes: typeof fetch = async (input, init) => {
  const url = new URL(String(input), "http://koos.test");
  const req = new Request(url, init);
  if (url.pathname === "/api/video/generate") return generatePOST(req);
  if (url.pathname === "/api/video/brand-contacts")
    return brandContactsGET(req);
  if (url.pathname === "/api/video/generations") return generationsGET(req);
  throw new Error(`no route for ${url.pathname}`);
};

const product = {
  brandId: BRAND_ID,
  kind: "product" as const,
  aspect: "9:16" as const,
  imageKey: IMAGE_KEY,
};

beforeEach(() => {
  vi.stubEnv("FEATURE_KO_VIDEO", "1");
  vi.stubEnv("VIDEO_GENERATION_MONTHLY_QUOTA", "20");
  getAuthUser.mockResolvedValue({
    dbUser: { id: "u1", emailVerifiedAt: new Date() },
  });
  checkBrandAccess.mockResolvedValue({
    ok: true,
    brand: {
      id: BRAND_ID,
      workspaceId: "ws1",
      name: "Zobo Republic",
      brandFontUrl: null,
      bodyFontUrl: null,
      websiteUrl: "https://www.zoborepublic.ng",
      helpfulLinks: "https://instagram.com/zoborepublic",
    },
  });
  resolveConfiguredVideoAdapters.mockReturnValue([fakeAdapter()]);
  countVideoUnitsForWorkspace.mockResolvedValue(0);
  checkRateLimit.mockResolvedValue({ ok: true, retryAfterSeconds: 0 });
  createVideoJob.mockImplementation(async ({ row }) => ({
    ok: true,
    videoId: row.id,
    jobId: "job-1",
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("startVideo against POST /api/video/generate", () => {
  it("reads the 202 as a started job", async () => {
    const outcome = await startVideo(
      { ...product, endCardContact: "WhatsApp 0809 111 2222" },
      routes,
    );
    expect(outcome).toMatchObject({ ok: true, jobId: "job-1" });
    const [{ job }] = createVideoJob.mock.calls[0];
    expect(job.input.video.endCardContact).toBe("WhatsApp 0809 111 2222");
  });

  it("shows the route's contact refusal beside the field", async () => {
    const outcome = await startVideo(
      { ...product, endCardContact: "Call us any time on weekdays" },
      routes,
    );
    expect(outcome).toMatchObject({ ok: false, reason: "contact" });
    expect((outcome as { message: string }).message).toMatch(
      /^Contact on the end card/,
    );
  });

  it("reads a used-up quota with what is left and when it resets", async () => {
    countVideoUnitsForWorkspace.mockResolvedValue(20);
    createVideoJob.mockResolvedValue({ ok: false, used: 20 });
    const outcome = await startVideo(product, routes);
    expect(outcome).toMatchObject({
      ok: false,
      reason: "quota",
      limit: 20,
      remaining: 0,
    });
    expect(
      Number.isNaN(Date.parse((outcome as { resetsAt: string }).resetsAt)),
    ).toBe(false);
  });

  it("reads a rate limit with its wait", async () => {
    checkRateLimit.mockResolvedValue({ ok: false, retryAfterSeconds: 42 });
    expect(await startVideo(product, routes)).toEqual({
      ok: false,
      reason: "rate_limited",
      kind: "product",
      retryAfterSeconds: 42,
    });
  });

  it("reads no configured provider as not_configured", async () => {
    resolveConfiguredVideoAdapters.mockReturnValue([]);
    expect(await startVideo(product, routes)).toEqual({
      ok: false,
      reason: "not_configured",
    });
  });
});

describe("fetchBrandContacts against GET /api/video/brand-contacts", () => {
  it("gets the profile's website and social link for the prefill", async () => {
    const outcome = await fetchBrandContacts(BRAND_ID, routes);
    expect(outcome.ok).toBe(true);
    const values = (outcome as { contacts: { value: string }[] }).contacts.map(
      (c) => c.value,
    );
    expect(values.length).toBeGreaterThan(0);
    expect(values.join(" ")).toMatch(/zoborepublic/);
  });
});

describe("listVideos against GET /api/video/generations", () => {
  it("gets the brand's videos with player and download URLs", async () => {
    listVideoGenerationsForBrand.mockResolvedValue([
      videoRow({
        status: "succeeded",
        videoKey: `videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`,
        posterKey: `videos/${BRAND_ID}/${VIDEO_ID}/poster.jpg`,
      }),
    ]);
    const outcome = await listVideos(BRAND_ID, routes);
    expect(outcome.ok).toBe(true);
    const [video] = (outcome as { videos: { id: string }[] }).videos;
    expect(video).toMatchObject({
      id: VIDEO_ID,
      status: "succeeded",
      downloadUrl: `/api/video/generations/${VIDEO_ID}/download`,
    });
  });
});
