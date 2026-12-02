import { describe, expect, it, vi } from "vitest";
import { VIDEO_FAILURE_COPY } from "@/lib/video/contract";
import {
  checkVideoJob,
  fetchBrandContacts,
  listVideos,
  startVideo,
} from "./api";
import { json, videoRow } from "./fixtures";

const PRODUCT = {
  brandId: "b1",
  kind: "product" as const,
  aspect: "9:16" as const,
  prompt: "Mango juice",
};

function fetchOf(res: Response | Error) {
  return vi.fn(async () => {
    if (res instanceof Error) throw res;
    return res;
  }) as unknown as typeof fetch;
}

describe("startVideo", () => {
  it("posts the contract body and reads the 202", async () => {
    const fetchImpl = fetchOf(
      json({ jobId: "j1", videoId: "v1" }, { status: 202 }),
    );
    await expect(startVideo(PRODUCT, fetchImpl)).resolves.toEqual({
      ok: true,
      jobId: "j1",
      videoId: "v1",
    });
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(url).toBe("/api/video/generate");
    expect(JSON.parse(init.body)).toEqual(PRODUCT);
  });

  it("reads a quota 429 with what is left and when it resets", async () => {
    const body = {
      error: "x",
      code: "quota",
      used: 20,
      limit: 20,
      remaining: 0,
      resetsAt: "2026-12-01T00:00:00.000Z",
    };
    await expect(
      startVideo(PRODUCT, fetchOf(json(body, { status: 429 }))),
    ).resolves.toEqual({
      ok: false,
      reason: "quota",
      limit: 20,
      remaining: 0,
      resetsAt: "2026-12-01T00:00:00.000Z",
    });
  });

  it("prefers Retry-After on a rate limit", async () => {
    const res = json(
      { error: "x", code: "rate_limited", retryAfterSeconds: 10 },
      { status: 429, headers: { "retry-after": "900" } },
    );
    await expect(startVideo(PRODUCT, fetchOf(res))).resolves.toMatchObject({
      reason: "rate_limited",
      kind: "product",
      retryAfterSeconds: 900,
    });
  });

  it("falls back to the body, then 60s, for the wait", async () => {
    const body = json(
      { code: "rate_limited", retryAfterSeconds: 120 },
      { status: 429 },
    );
    await expect(startVideo(PRODUCT, fetchOf(body))).resolves.toMatchObject({
      retryAfterSeconds: 120,
    });
    const bare = json({ code: "rate_limited" }, { status: 429 });
    await expect(startVideo(PRODUCT, fetchOf(bare))).resolves.toMatchObject({
      retryAfterSeconds: 60,
    });
  });

  it.each([
    [503, "not_configured", "not_configured"],
    [503, "storage", "storage"],
    [400, "invalid", "invalid"],
    [404, "not_found", "not_found"],
    [404, undefined, "not_found"],
    [500, undefined, "unknown"],
  ])("maps %i %s to %s", async (status, code, reason) => {
    const res = json(
      { error: "raw words", ...(code ? { code } : {}) },
      { status },
    );
    await expect(startVideo(PRODUCT, fetchOf(res))).resolves.toEqual({
      ok: false,
      reason,
    });
  });

  it("calls a thrown fetch a network failure", async () => {
    await expect(
      startVideo(PRODUCT, fetchOf(new TypeError("offline"))),
    ).resolves.toEqual({
      ok: false,
      reason: "network",
    });
  });
});

describe("checkVideoJob", () => {
  it("reads progress while the job runs", async () => {
    const res = json({
      status: "running",
      progress: { stage: "submitted", message: "Filming your product…" },
    });
    await expect(checkVideoJob("j1", fetchOf(res))).resolves.toEqual({
      state: "running",
      progress: { stage: "submitted", message: "Filming your product…" },
    });
  });

  it("ignores progress that is not a video stage", async () => {
    const res = json({
      status: "running",
      progress: { done: 1, total: 3, label: "x" },
    });
    await expect(checkVideoJob("j1", fetchOf(res))).resolves.toEqual({
      state: "running",
      progress: null,
    });
  });

  it("hands over the finished video", async () => {
    const video = videoRow();
    const res = json({
      status: "succeeded",
      result: { kind: "video", videoId: "v1", video },
    });
    await expect(checkVideoJob("j1", fetchOf(res))).resolves.toEqual({
      state: "succeeded",
      video,
    });
  });

  it("never passes provider words through a failure", async () => {
    const res = json({
      status: "failed",
      error: "Veo: RESOURCE_EXHAUSTED quota",
    });
    await expect(checkVideoJob("j1", fetchOf(res))).resolves.toEqual({
      state: "failed",
      error: VIDEO_FAILURE_COPY.transient,
    });
    const ours = json({ status: "failed", error: VIDEO_FAILURE_COPY.refused });
    await expect(checkVideoJob("j1", fetchOf(ours))).resolves.toEqual({
      state: "failed",
      error: VIDEO_FAILURE_COPY.refused,
    });
  });

  it("treats a success with no video as our failure", async () => {
    const res = json({ status: "succeeded", result: { kind: "sequence" } });
    await expect(checkVideoJob("j1", fetchOf(res))).resolves.toMatchObject({
      state: "failed",
    });
  });

  it.each([
    [404, "gone"],
    [403, "gone"],
    [401, "unreachable"],
    [502, "unreachable"],
  ])("a %i is %s", async (status, state) => {
    await expect(
      checkVideoJob("j1", fetchOf(json({ error: "x" }, { status }))),
    ).resolves.toEqual({ state });
  });

  it("keeps watching through a network blip", async () => {
    await expect(
      checkVideoJob("j1", fetchOf(new TypeError("offline"))),
    ).resolves.toEqual({
      state: "unreachable",
    });
  });
});

describe("listVideos", () => {
  it("reads the brand's videos", async () => {
    const fetchImpl = fetchOf(json({ videos: [videoRow(), { nope: 1 }] }));
    await expect(listVideos("b 1", fetchImpl)).resolves.toEqual({
      ok: true,
      videos: [videoRow()],
    });
    expect(
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0],
    ).toBe("/api/video/generations?brandId=b%201");
  });

  it.each([
    ["an error status", json({ error: "x" }, { status: 500 })],
    ["a body without videos", json({})],
    ["a thrown fetch", new TypeError("offline")],
  ])("is an error on %s", async (_label, res) => {
    await expect(listVideos("b1", fetchOf(res))).resolves.toEqual({
      ok: false,
    });
  });
});

describe("startVideo: the end card's contact", () => {
  it("reads the route's contact refusal as the field's own sentence", async () => {
    const error = "Contact on the end card must be on one line.";
    await expect(
      startVideo(
        { ...PRODUCT, endCardContact: "0809\n111" },
        fetchOf(json({ error, code: "invalid" }, { status: 400 })),
      ),
    ).resolves.toEqual({ ok: false, reason: "contact", message: error });
  });

  it("any other 400 stays a closed reason with no server text", async () => {
    await expect(
      startVideo(
        PRODUCT,
        fetchOf(
          json(
            { error: "Invalid imageKey.", code: "invalid" },
            { status: 400 },
          ),
        ),
      ),
    ).resolves.toEqual({ ok: false, reason: "invalid" });
  });

  it("sends the contact in the body as given", async () => {
    const fetchImpl = fetchOf(
      json({ jobId: "j1", videoId: "v1" }, { status: 202 }),
    );
    await startVideo({ ...PRODUCT, endCardContact: "@zobo" }, fetchImpl);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(JSON.parse(init.body).endCardContact).toBe("@zobo");
  });
});

describe("fetchBrandContacts", () => {
  it("reads the profile's contacts for the brand", async () => {
    const fetchImpl = fetchOf(
      json({ contacts: [{ channel: "web", value: "zobo.ng" }] }),
    );
    await expect(fetchBrandContacts("b 1", fetchImpl)).resolves.toEqual({
      ok: true,
      contacts: [{ channel: "web", value: "zobo.ng" }],
    });
    expect(
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0],
    ).toBe("/api/video/brand-contacts?brandId=b%201");
  });

  it.each([
    ["an error status", json({ error: "x" }, { status: 404 })],
    ["a body without contacts", json({})],
    ["a thrown fetch", new TypeError("offline")],
  ])("is an error on %s", async (_label, res) => {
    await expect(fetchBrandContacts("b1", fetchOf(res))).resolves.toEqual({
      ok: false,
    });
  });
});

describe("listVideos: one set's slideshows", () => {
  it("asks for the set and a limit", async () => {
    const fetchImpl = fetchOf(json({ videos: [] }));
    await listVideos("b1", fetchImpl, { setId: "s 1", limit: 5 });
    expect(
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0],
    ).toBe("/api/video/generations?brandId=b1&setId=s%201&limit=5");
  });
});
