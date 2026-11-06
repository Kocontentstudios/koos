import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAuthUser = vi.fn();
const checkBrandAccess = vi.fn();
const createVideoJob = vi.fn();
const countVideoUnitsForWorkspace = vi.fn();
const resolveDesignContext = vi.fn();
const checkRateLimit = vi.fn();
const isStorageConfigured = vi.fn();
const resolveConfiguredVideoAdapters = vi.fn();
const slideshowSourceFor = vi.fn();
const runVideoJobSlice = vi.fn();
const sweepAbandonedVideoJobs = vi.fn();
const after = vi.fn();
const endCardFitsFor = vi.fn();

vi.mock("next/server", () => ({ after: (fn: () => void) => after(fn) }));
vi.mock("@/lib/auth/get-user", () => ({ getAuthUser: () => getAuthUser() }));
vi.mock("@/lib/db/queries", () => ({
  checkBrandAccess: (...a: unknown[]) => checkBrandAccess(...a),
  countDesignGenerationsForWorkspace: vi.fn(),
  countReservedDesignUnitsForWorkspace: vi.fn(),
}));
vi.mock("@/lib/db/queries/video", () => ({
  createVideoJob: (...a: unknown[]) => createVideoJob(...a),
  countVideoUnitsForWorkspace: (...a: unknown[]) =>
    countVideoUnitsForWorkspace(...a),
}));
vi.mock("@/lib/design/context", () => ({
  DesignContextError: class DesignContextError extends Error {},
  resolveDesignContext: (...a: unknown[]) => resolveDesignContext(...a),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
}));
vi.mock("@/lib/storage", async () => ({
  ...(await import("@/lib/storage-keys")),
  isStorageConfigured: () => isStorageConfigured(),
}));
vi.mock("@/lib/video/job/wiring", () => ({
  resolveConfiguredVideoAdapters: () => resolveConfiguredVideoAdapters(),
  slideshowSourceFor: (...a: unknown[]) => slideshowSourceFor(...a),
  productionVideoJobDeps: () => ({ deps: true }),
}));
vi.mock("@/lib/video/plan/end-card-fit", () => ({
  endCardFitsFor: (...a: unknown[]) => endCardFitsFor(...a),
}));
vi.mock("@/lib/video/job/run", () => ({
  runVideoJobSlice: (...a: unknown[]) => runVideoJobSlice(...a),
  sweepAbandonedVideoJobs: (...a: unknown[]) => sweepAbandonedVideoJobs(...a),
}));

import { DesignContextError } from "@/lib/design/context";
import { VIDEO_FAILURE_COPY, VIDEO_RATE_LIMITS } from "@/lib/video/contract";
import { fakeAdapter } from "@/lib/video/job/testing";
import { POST } from "./route";

const BRAND_ID = "6c1b1f7e-2f0a-4d8e-9f3a-1b2c3d4e5f60";
const SET_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const IMAGE_KEY = `design-images/${BRAND_ID}/7e1c0a52-3b4d-4c5e-8f60-718293a4b5c6.jpg`;
const BRIEF_ID = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";

const post = (body: unknown) =>
  POST(
    new Request("http://x/api/video/generate", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const product = (over: Record<string, unknown> = {}) => ({
  brandId: BRAND_ID,
  kind: "product",
  aspect: "9:16",
  imageKey: IMAGE_KEY,
  ...over,
});

const order: string[] = [];

beforeEach(() => {
  vi.stubEnv("FEATURE_KO_VIDEO", "1");
  vi.stubEnv("VIDEO_GENERATION_MONTHLY_QUOTA", "20");
  order.length = 0;
  getAuthUser.mockResolvedValue({
    dbUser: { id: "u1", emailVerifiedAt: new Date() },
  });
  checkBrandAccess.mockImplementation(async () => {
    order.push("access");
    return {
      ok: true,
      brand: {
        id: BRAND_ID,
        workspaceId: "ws1",
        name: "Zobo Republic",
        brandFontUrl: null,
        bodyFontUrl: "https://fonts.example/body.ttf",
      },
    };
  });
  resolveConfiguredVideoAdapters.mockImplementation(() => {
    order.push("provider");
    return [fakeAdapter()];
  });
  isStorageConfigured.mockImplementation(() => {
    order.push("storage");
    return true;
  });
  sweepAbandonedVideoJobs.mockResolvedValue(0);
  countVideoUnitsForWorkspace.mockImplementation(async () => {
    order.push("quota");
    return 0;
  });
  checkRateLimit.mockImplementation(async () => {
    order.push("rate");
    return { ok: true, retryAfterSeconds: 0 };
  });
  createVideoJob.mockImplementation(async ({ row }) => {
    order.push("job");
    return { ok: true, videoId: row.id, jobId: "job-1" };
  });
  resolveDesignContext.mockResolvedValue({});
  slideshowSourceFor.mockResolvedValue({
    kind: "carousel",
    frames: [
      { generationId: "g0", imageKey: "generated/x/0.png", role: "hook" },
      { generationId: "g1", imageKey: "generated/x/1.png", role: "cta" },
    ],
  });
  runVideoJobSlice.mockResolvedValue(undefined);
  /* The contact line under the pill holds about 30 characters of the
     bundled body face on 9:16; end-card-fit.smoke.test.ts measures the
     real thing. The pill refuses everything, so a route that measured the
     contact against it would refuse every contact. */
  endCardFitsFor.mockImplementation(async () => {
    order.push("fit");
    return {
      cta: async () => false,
      contact: async (text: string) => text.length <= 30,
    };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("POST /api/video/generate with the flag off", () => {
  it("answers a bare 404 before anything else runs", async () => {
    vi.stubEnv("FEATURE_KO_VIDEO", "");
    const res = await post(product());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(getAuthUser).not.toHaveBeenCalled();
    expect(createVideoJob).not.toHaveBeenCalled();
  });
});

describe("POST /api/video/generate", () => {
  it("runs its checks in the contract's order and answers 202", async () => {
    const res = await post(product());
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.jobId).toBe("job-1");
    expect(body.videoId).toMatch(/^[0-9a-f-]{36}$/);
    expect(order).toEqual([
      "access",
      "provider",
      "storage",
      "quota",
      "rate",
      "job",
    ]);
    expect(after).toHaveBeenCalledOnce();
  });

  it("creates the pending row and its job together, under the quota lock", async () => {
    await post(product({ aspect: "1:1", prompt: "  our zobo  " }));
    const [{ row, job, quota }] = createVideoJob.mock.calls[0];
    expect(row).toMatchObject({
      brandId: BRAND_ID,
      userId: "u1",
      kind: "product",
      source: "photo",
      aspect: "1:1",
      width: 1080,
      height: 1080,
      provider: "google",
      model: "veo-test",
      sourceImageKey: IMAGE_KEY,
      watermark: "SynthID",
    });
    expect(job.input).toEqual({
      video: {
        kind: "product",
        videoId: row.id,
        aspect: "1:1",
        durationS: 8,
        audio: true,
        imageKey: IMAGE_KEY,
        briefId: null,
        prompt: "our zobo",
        endCardContact: null,
      },
    });
    expect(quota).toMatchObject({ workspaceId: "ws1", limit: 20 });
  });

  it("starts the first slice after the response", async () => {
    await post(product());
    const [deferred] = after.mock.calls[0];
    await deferred();
    expect(runVideoJobSlice).toHaveBeenCalledWith(
      expect.objectContaining({ id: "job-1", userId: "u1", brandId: BRAND_ID }),
      { deps: true },
    );
  });

  it("needs a signed-in, verified user", async () => {
    getAuthUser.mockResolvedValueOnce({ dbUser: null });
    expect((await post(product())).status).toBe(401);
    getAuthUser.mockResolvedValueOnce({
      dbUser: { id: "u1", emailVerifiedAt: null },
    });
    expect((await post(product())).status).toBe(403);
    expect(checkBrandAccess).not.toHaveBeenCalled();
  });

  it.each([
    ["not json", "{"],
    ["no brand", { kind: "product", aspect: "9:16", prompt: "x" }],
    ["a bad kind", product({ kind: "gif" })],
    ["a bad aspect", product({ aspect: "4:5" })],
    ["nothing to film", { brandId: BRAND_ID, kind: "product", aspect: "9:16" }],
    ["a bad brief id", product({ briefId: "nope" })],
    ["a long prompt", product({ prompt: "x".repeat(2001) })],
    ["a slideshow with no set", { brandId: BRAND_ID, kind: "slideshow" }],
  ])("refuses %s with 400 invalid", async (_name, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid");
    expect(createVideoJob).not.toHaveBeenCalled();
  });

  it("answers one 404 for a brand that is missing or not the caller's", async () => {
    checkBrandAccess.mockResolvedValueOnce({
      ok: false,
      status: 404,
      error: "Brand not found",
    });
    const res = await post(product());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "Not found.",
      code: "not_found",
    });
  });

  it("says forbidden for a brand the caller may see but not use", async () => {
    checkBrandAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: "Your workspace is waiting for approval.",
    });
    const res = await post(product());
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("forbidden");
  });

  it("refuses a photo key another brand owns", async () => {
    const res = await post(
      product({
        imageKey:
          "design-images/00000000-0000-4000-8000-000000000000/7e1c0a52-3b4d-4c5e-8f60-718293a4b5c6.jpg",
      }),
    );
    expect(res.status).toBe(400);
    expect(resolveConfiguredVideoAdapters).not.toHaveBeenCalled();
  });

  it("answers 404 for a brief that is not this brand's", async () => {
    resolveDesignContext.mockRejectedValueOnce(new DesignContextError("no"));
    const res = await post(product({ briefId: BRIEF_ID }));
    expect(res.status).toBe(404);
    expect(order).toEqual(["access"]);
  });

  it("answers 503 not_configured when no provider can film it", async () => {
    resolveConfiguredVideoAdapters.mockReturnValueOnce([]);
    const res = await post(product());
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("not_configured");
    expect(isStorageConfigured).not.toHaveBeenCalled();
  });

  it("answers 503 storage before counting the quota", async () => {
    isStorageConfigured.mockReturnValueOnce(false);
    const res = await post(product());
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("storage");
    expect(countVideoUnitsForWorkspace).not.toHaveBeenCalled();
  });

  it("sweeps abandoned jobs before counting, then answers 429 with what is left", async () => {
    countVideoUnitsForWorkspace.mockResolvedValueOnce(20);
    const res = await post(product());
    expect(sweepAbandonedVideoJobs).toHaveBeenCalledWith("ws1", { deps: true });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body).toMatchObject({
      code: "quota",
      used: 20,
      limit: 20,
      remaining: 0,
    });
    expect(body.resetsAt).toMatch(/^\d{4}-\d{2}-01T00:00:00.000Z$/);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it("answers 429 quota when another tab took the last unit under the lock", async () => {
    createVideoJob.mockResolvedValueOnce({ ok: false, used: 20 });
    const res = await post(product());
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("quota");
    expect(after).not.toHaveBeenCalled();
  });

  it("answers 429 rate_limited with Retry-After, keyed by kind", async () => {
    checkRateLimit.mockResolvedValueOnce({ ok: false, retryAfterSeconds: 120 });
    const res = await post(product());
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("120");
    expect(await res.json()).toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 120,
      error:
        "Too many videos started this hour. You can start another in about 2 minutes.",
    });
    expect(checkRateLimit).toHaveBeenCalledWith({
      key: "video-generate:product:u1",
      ...VIDEO_RATE_LIMITS.product,
    });
    expect(createVideoJob).not.toHaveBeenCalled();
  });

  /* Integration round 1 L7: "wait a moment" for a 50-minute wait. */
  it("says when an hourly limit lifts, not to wait a moment", async () => {
    checkRateLimit.mockResolvedValueOnce({
      ok: false,
      retryAfterSeconds: 3006,
    });
    const { error } = await (await post(product())).json();
    expect(error).toContain("in about 51 minutes");
    expect(error).not.toMatch(/moment/);
  });

  it("never blames the owner in a route error", () => {
    expect(VIDEO_FAILURE_COPY.transient).not.toMatch(/your photo/i);
  });
});

describe("POST /api/video/generate for a slideshow", () => {
  const slideshow = { brandId: BRAND_ID, kind: "slideshow", setId: SET_ID };

  it("needs no provider and spends no quota, but is rate limited", async () => {
    const res = await post(slideshow);
    expect(res.status).toBe(202);
    expect(order).toEqual(["access", "storage", "rate", "job"]);
    expect(resolveConfiguredVideoAdapters).not.toHaveBeenCalled();
    expect(sweepAbandonedVideoJobs).not.toHaveBeenCalled();
    expect(checkRateLimit).toHaveBeenCalledWith({
      key: "video-generate:slideshow:u1",
      ...VIDEO_RATE_LIMITS.slideshow,
    });
    const [{ row, quota, job }] = createVideoJob.mock.calls[0];
    expect(quota).toBeNull();
    expect(row).toMatchObject({
      kind: "slideshow",
      source: "set",
      setId: SET_ID,
      provider: "ffmpeg",
      aspect: "4:5",
      width: 1080,
      height: 1350,
    });
    expect(job.input.video).toEqual({
      kind: "slideshow",
      videoId: row.id,
      setId: SET_ID,
    });
  });

  it("makes a presentation's slideshow 16:9", async () => {
    slideshowSourceFor.mockResolvedValueOnce({
      kind: "presentation",
      frames: [
        { generationId: "g0", imageKey: "generated/x/0.png", role: "hook" },
        { generationId: "g1", imageKey: "generated/x/1.png", role: "cta" },
      ],
    });
    await post(slideshow);
    expect(createVideoJob.mock.calls[0][0].row).toMatchObject({
      aspect: "16:9",
      width: 1920,
      height: 1080,
    });
  });

  it("answers 404 for a set the brand does not have", async () => {
    slideshowSourceFor.mockResolvedValueOnce(null);
    expect((await post(slideshow)).status).toBe(404);
  });

  it("refuses a set with fewer than two finished frames", async () => {
    slideshowSourceFor.mockResolvedValueOnce({ kind: "carousel", frames: [] });
    const res = await post(slideshow);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid");
  });
});

describe("POST /api/video/generate: the owner's end-card contact (Addendum F)", () => {
  const jobInput = () => createVideoJob.mock.calls[0][0].job.input.video;

  it("carries the owner's contact into the job verbatim", async () => {
    const res = await post(
      product({ endCardContact: "  WhatsApp 0809 111 2222  " }),
    );
    expect(res.status).toBe(202);
    expect(jobInput().endCardContact).toBe("WhatsApp 0809 111 2222");
    expect(endCardFitsFor).toHaveBeenCalledWith("9:16", {
      heading: null,
      body: "https://fonts.example/body.ttf",
    });
    expect(order).toEqual([
      "access",
      "fit",
      "provider",
      "storage",
      "quota",
      "rate",
      "job",
    ]);
  });

  it.each([undefined, null, "", "   "])(
    "takes %j as no contact, and measures nothing",
    async (endCardContact) => {
      const res = await post(product({ endCardContact }));
      expect(res.status).toBe(202);
      expect(jobInput().endCardContact).toBeNull();
      expect(endCardFitsFor).not.toHaveBeenCalled();
    },
  );

  it.each([
    "Order on WhatsApp today",
    "0809 111 2222 or @zobo",
    "Call me",
    "12345",
    "zobo",
  ])(
    "refuses %s as not one contact, naming the field",
    async (endCardContact) => {
      const res = await post(product({ endCardContact }));
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe("invalid");
      expect(body.error).toMatch(/^Contact on the end card must be one phone/);
      expect(checkBrandAccess).not.toHaveBeenCalled();
      expect(createVideoJob).not.toHaveBeenCalled();
    },
  );

  it("refuses a contact that is not text", async () => {
    const res = await post(product({ endCardContact: 8091112222 }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "Contact on the end card must be text.",
    );
  });

  it("refuses a contact on two lines", async () => {
    const res = await post(product({ endCardContact: "0809 111\n2222" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "Contact on the end card must be on one line.",
    );
  });

  it("refuses a contact that does not fit one line of the end card, before anything is spent", async () => {
    const res = await post(
      product({ endCardContact: "Call/WhatsApp +234 809 111 2222" }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ code: "invalid" });
    expect(body.error).toMatch(
      /^Contact on the end card "Call\/WhatsApp \+234 809 111 2222" is too long for one line of the end card/,
    );
    expect(order).toEqual(["access", "fit"]);
    expect(createVideoJob).not.toHaveBeenCalled();
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it("measures the fit for the aspect asked for", async () => {
    await post(product({ aspect: "16:9", endCardContact: "@zoborepublic" }));
    expect(endCardFitsFor.mock.calls[0][0]).toBe("16:9");
  });

  it("never reads a contact for a slideshow", async () => {
    const res = await post({
      brandId: BRAND_ID,
      kind: "slideshow",
      setId: SET_ID,
      endCardContact: "not a contact at all",
    });
    expect(res.status).toBe(202);
    expect(endCardFitsFor).not.toHaveBeenCalled();
  });
});
