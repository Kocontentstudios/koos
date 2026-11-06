import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* KO video (PR 2): the poll route is the video job's resume driver (rubric
   H2). Calendar and set behaviour are pinned in their own files; this one
   covers the video dispatch, the poll-interval short cut, the endings the
   route itself writes, and fresh URLs on a finished job. */

const getAuthUser = vi.fn();
const getGenerationJobById = vi.fn();
const checkBrandAccess = vi.fn();
const claimPausedGenerationJob = vi.fn();
const claimStaleGenerationJob = vi.fn();
const updateGenerationJob = vi.fn();
const runVideoJobSlice = vi.fn();
const failVideoJobWith = vi.fn();
const freshVideoJobResult = vi.fn();
const after = vi.fn();

vi.mock("next/server", () => ({ after: (fn: () => void) => after(fn) }));
vi.mock("@/lib/auth/get-user", () => ({ getAuthUser: () => getAuthUser() }));
vi.mock("@/lib/db/queries", () => ({
  getGenerationJobById: (id: string) => getGenerationJobById(id),
  checkBrandAccess: (...a: unknown[]) => checkBrandAccess(...a),
  claimPausedGenerationJob: (id: string) => claimPausedGenerationJob(id),
  claimStaleGenerationJob: (...a: unknown[]) => claimStaleGenerationJob(...a),
  updateGenerationJob: (...a: unknown[]) => updateGenerationJob(...a),
}));
vi.mock("@/lib/jobs/run-generation", () => ({ resumeCalendarJob: vi.fn() }));
vi.mock("@/lib/jobs/run-design-sequence", () => ({
  resumeDesignSequenceJob: vi.fn(),
  settleFrameJobOnFailure: vi.fn(),
}));
vi.mock("@/lib/video/job/route-glue", () => ({
  runVideoJobSlice: (...a: unknown[]) => runVideoJobSlice(...a),
  failVideoJobWith: (...a: unknown[]) => failVideoJobWith(...a),
  freshVideoJobResult: (...a: unknown[]) => freshVideoJobResult(...a),
  productionVideoJobDeps: () => ({ deps: true }),
}));

import { CALENDAR_STALE_MS, MAX_RESUMES } from "@/lib/jobs/stale";
import { VIDEO_FAILURE_COPY, VIDEO_LIMITS } from "@/lib/video/contract";
import { GET } from "./route";

const JOB_ID = "3aac081f-cae5-446c-af3a-eaa2dfc3f916";
const VIDEO_ID = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const params = { params: Promise.resolve({ id: JOB_ID }) };
const req = new Request("http://x");
const INPUT = { video: { kind: "product", videoId: VIDEO_ID, aspect: "9:16" } };
const PROGRESS = { stage: "submitted", message: "Filming your product…" };

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: JOB_ID,
    kind: "video_render",
    userId: "u1",
    brandId: "b1",
    status: "running",
    input: INPUT,
    result: {
      stage: "submitted",
      paused: true,
      lastPolledAt: new Date(Date.now() - 60_000).toISOString(),
      progress: PROGRESS,
    },
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

async function pollAndRunDeferred() {
  const res = await GET(req, params);
  for (const [deferred] of after.mock.calls) {
    await (deferred as () => Promise<void>)();
  }
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("FEATURE_KO_VIDEO", "1");
  getAuthUser.mockResolvedValue({ dbUser: { id: "u1" } });
  checkBrandAccess.mockResolvedValue({ ok: true, brand: { id: "b1" } });
  claimPausedGenerationJob.mockImplementation(async () => job());
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/* Integration round 1 B2 and L3: who may poll a video job forward. */
describe("who may poll a video job", () => {
  it("lets a teammate who manages the brand drive it on", async () => {
    getAuthUser.mockResolvedValue({ dbUser: { id: "teammate" } });
    getGenerationJobById.mockResolvedValue(job());
    const res = await pollAndRunDeferred();
    expect(res.status).toBe(200);
    expect(checkBrandAccess).toHaveBeenCalledWith(
      "teammate",
      "b1",
      "manage_content",
    );
    expect(runVideoJobSlice).toHaveBeenCalledTimes(1);
  });

  it("is a 404 to someone who cannot manage the brand, and nothing runs", async () => {
    getAuthUser.mockResolvedValue({ dbUser: { id: "stranger" } });
    checkBrandAccess.mockResolvedValue({
      ok: false,
      error: "Brand not found",
      status: 404,
    });
    getGenerationJobById.mockResolvedValue(job());
    const res = await pollAndRunDeferred();
    expect(res.status).toBe(404);
    expect(claimPausedGenerationJob).not.toHaveBeenCalled();
    expect(failVideoJobWith).not.toHaveBeenCalled();
  });

  it("keeps every other kind to its starter", async () => {
    getAuthUser.mockResolvedValue({ dbUser: { id: "teammate" } });
    getGenerationJobById.mockResolvedValue(
      job({ kind: "calendar", input: {}, result: null }),
    );
    const res = await GET(req, params);
    expect(res.status).toBe(404);
    expect(checkBrandAccess).not.toHaveBeenCalled();
  });

  it("is a 404 with the flag off, so no freshly signed URL leaves", async () => {
    vi.stubEnv("FEATURE_KO_VIDEO", "off");
    getGenerationJobById.mockResolvedValue(
      job({
        status: "succeeded",
        result: { kind: "video", videoId: VIDEO_ID },
      }),
    );
    const res = await GET(req, params);
    expect(res.status).toBe(404);
    expect(freshVideoJobResult).not.toHaveBeenCalled();
  });
});

describe("polling a video job", () => {
  it("claims a paused job due a provider check and runs one slice", async () => {
    getGenerationJobById.mockResolvedValue(job());
    const res = await pollAndRunDeferred();
    expect(claimPausedGenerationJob).toHaveBeenCalledWith(JOB_ID);
    expect(runVideoJobSlice).toHaveBeenCalledWith(
      expect.objectContaining({ id: JOB_ID }),
      { deps: true },
    );
    expect(await res.json()).toMatchObject({
      status: "running",
      kind: "video_render",
      progress: PROGRESS,
    });
  });

  it("answers from the row without claiming inside the provider interval", async () => {
    getGenerationJobById.mockResolvedValue(
      job({
        result: {
          stage: "submitted",
          paused: true,
          lastPolledAt: new Date(Date.now() - 1000).toISOString(),
          progress: PROGRESS,
        },
      }),
    );
    const res = await pollAndRunDeferred();
    expect(claimPausedGenerationJob).not.toHaveBeenCalled();
    expect(runVideoJobSlice).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({
      status: "running",
      kind: "video_render",
      result: null,
      error: null,
      progress: PROGRESS,
    });
  });

  it("claims a composing job at once: only the provider is rationed", async () => {
    getGenerationJobById.mockResolvedValue(
      job({ result: { stage: "composing", paused: true, progress: PROGRESS } }),
    );
    await pollAndRunDeferred();
    expect(claimPausedGenerationJob).toHaveBeenCalled();
  });

  it("re-checks access after the claim, and fails a revoked job in its own words", async () => {
    getGenerationJobById.mockResolvedValue(job());
    checkBrandAccess
      .mockResolvedValueOnce({ ok: true, brand: { id: "b1" } })
      .mockResolvedValueOnce({ ok: false, status: 403, error: "Removed" });
    await pollAndRunDeferred();
    expect(runVideoJobSlice).not.toHaveBeenCalled();
    expect(failVideoJobWith).toHaveBeenCalledWith(
      expect.objectContaining({ id: JOB_ID }),
      "access",
      "Removed",
      { deps: true },
    );
    expect(updateGenerationJob).not.toHaveBeenCalled();
  });

  it("fails a job whose access was revoked before the poll, with the access copy", async () => {
    getGenerationJobById.mockResolvedValue(job());
    checkBrandAccess.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Removed",
    });
    const res = await pollAndRunDeferred();
    expect(failVideoJobWith).toHaveBeenCalledWith(
      expect.anything(),
      "access",
      "Removed",
      { deps: true },
    );
    expect(await res.json()).toMatchObject({
      status: "failed",
      error: VIDEO_FAILURE_COPY.access,
    });
  });

  it("resumes a slice that died, within the resumable stale window", async () => {
    getGenerationJobById.mockResolvedValue(
      job({
        result: { stage: "composing", progress: PROGRESS },
        updatedAt: new Date(Date.now() - CALENDAR_STALE_MS - 1000),
      }),
    );
    claimStaleGenerationJob.mockResolvedValue(job());
    await pollAndRunDeferred();
    expect(claimStaleGenerationJob).toHaveBeenCalledWith(
      JOB_ID,
      CALENDAR_STALE_MS,
    );
    expect(runVideoJobSlice).toHaveBeenCalled();
  });

  it("fails a job out of resumes as ours, settling its row", async () => {
    getGenerationJobById.mockResolvedValue(
      job({
        result: { stage: "composing", resumeCount: MAX_RESUMES },
        updatedAt: new Date(Date.now() - CALENDAR_STALE_MS - 1000),
      }),
    );
    const res = await pollAndRunDeferred();
    expect(failVideoJobWith).toHaveBeenCalledWith(
      expect.anything(),
      "transient",
      expect.any(String),
      { deps: true },
    );
    expect(await res.json()).toMatchObject({
      status: "failed",
      error: VIDEO_FAILURE_COPY.transient,
    });
  });

  it("answers a finished job with URLs signed for this poll", async () => {
    const stored = { kind: "video", videoId: VIDEO_ID, video: { url: "old" } };
    const fresh = { kind: "video", videoId: VIDEO_ID, video: { url: "new" } };
    getGenerationJobById.mockResolvedValue(
      job({ status: "succeeded", result: stored }),
    );
    freshVideoJobResult.mockResolvedValue(fresh);
    const res = await pollAndRunDeferred();
    expect(freshVideoJobResult).toHaveBeenCalledWith(stored, "b1");
    expect((await res.json()).result).toEqual(fresh);
  });

  it("keeps the stored result when the row cannot be read", async () => {
    const stored = { kind: "video", videoId: VIDEO_ID, video: { url: "old" } };
    getGenerationJobById.mockResolvedValue(
      job({ status: "succeeded", result: stored }),
    );
    freshVideoJobResult.mockResolvedValue(null);
    expect((await (await pollAndRunDeferred()).json()).result).toEqual(stored);
  });

  it("passes a failed job's owner copy through", async () => {
    getGenerationJobById.mockResolvedValue(
      job({
        status: "failed",
        result: null,
        error: VIDEO_FAILURE_COPY.refused,
      }),
    );
    expect((await (await pollAndRunDeferred()).json()).error).toBe(
      VIDEO_FAILURE_COPY.refused,
    );
  });

  it("asks the provider at most once per interval however often it is polled", () => {
    expect(VIDEO_LIMITS.providerPollIntervalMs).toBeGreaterThan(
      VIDEO_LIMITS.clientPollIntervalMs,
    );
  });
});
