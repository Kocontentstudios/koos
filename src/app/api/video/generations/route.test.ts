import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAuthUser = vi.fn();
const checkBrandAccess = vi.fn();
const listVideoGenerationsForBrand = vi.fn();
const getSignedReadUrl = vi.fn();
const sweepVideoGallery = vi.fn();
const inFlightVideoJobIds = vi.fn();

vi.mock("@/lib/auth/get-user", () => ({ getAuthUser: () => getAuthUser() }));
vi.mock("@/lib/db/queries", () => ({
  checkBrandAccess: (...a: unknown[]) => checkBrandAccess(...a),
}));
vi.mock("@/lib/db/queries/video", () => ({
  listVideoGenerationsForBrand: (...a: unknown[]) =>
    listVideoGenerationsForBrand(...a),
  inFlightVideoJobIds: (...a: unknown[]) => inFlightVideoJobIds(...a),
}));
vi.mock("@/lib/storage", async () => ({
  ...(await import("@/lib/storage-keys")),
  getSignedReadUrl: (...a: unknown[]) => getSignedReadUrl(...a),
}));

vi.mock("@/lib/video/job/run", () => ({
  sweepVideoGallery: (...a: unknown[]) => sweepVideoGallery(...a),
}));
vi.mock("@/lib/video/job/wiring", () => ({
  productionVideoJobDeps: () => ({ deps: true }),
}));

import { BRAND_ID, VIDEO_ID, videoRow } from "@/lib/video/job/testing";
import { GET } from "./route";

const get = (query: string) =>
  GET(new Request(`http://x/api/video/generations?${query}`));

beforeEach(() => {
  vi.stubEnv("FEATURE_KO_VIDEO", "true");
  getAuthUser.mockResolvedValue({ dbUser: { id: "u1" } });
  checkBrandAccess.mockResolvedValue({
    ok: true,
    brand: { id: BRAND_ID, workspaceId: "ws1" },
  });
  sweepVideoGallery.mockResolvedValue(0);
  inFlightVideoJobIds.mockResolvedValue(new Map());
  listVideoGenerationsForBrand.mockResolvedValue([
    videoRow({
      status: "succeeded",
      videoKey: `videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`,
      posterKey: `videos/${BRAND_ID}/${VIDEO_ID}/poster.jpg`,
    }),
  ]);
  getSignedReadUrl.mockImplementation(
    async (key: string) => `https://r2/${key}`,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("GET /api/video/generations", () => {
  it("is a bare 404 with the flag off", async () => {
    vi.stubEnv("FEATURE_KO_VIDEO", "off");
    const res = await get(`brandId=${BRAND_ID}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(getAuthUser).not.toHaveBeenCalled();
  });

  it("lists the brand's videos with URLs signed for this request", async () => {
    const res = await get(`brandId=${BRAND_ID}`);
    expect(res.status).toBe(200);
    const { videos } = await res.json();
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({
      id: VIDEO_ID,
      status: "succeeded",
      url: `https://r2/videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`,
      posterUrl: `https://r2/videos/${BRAND_ID}/${VIDEO_ID}/poster.jpg`,
      downloadUrl: `/api/video/generations/${VIDEO_ID}/download`,
    });
    expect(listVideoGenerationsForBrand).toHaveBeenCalledWith(BRAND_ID, {
      limit: 24,
      ids: undefined,
      setId: undefined,
    });
  });

  it("asks for exact rows by id, uncut by the limit", async () => {
    await get(`brandId=${BRAND_ID}&ids=${VIDEO_ID}&limit=1`);
    expect(listVideoGenerationsForBrand).toHaveBeenCalledWith(BRAND_ID, {
      limit: 1,
      ids: [VIDEO_ID],
      setId: undefined,
    });
  });

  it("caps the page", async () => {
    await get(`brandId=${BRAND_ID}&limit=5000`);
    expect(listVideoGenerationsForBrand.mock.calls[0][1].limit).toBe(60);
  });

  it.each([
    "brandId=nope",
    `brandId=${BRAND_ID}&ids=a,b`,
    `brandId=${BRAND_ID}&setId=x`,
  ])("refuses %s with 400 invalid", async (query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid");
  });

  it("answers 404 for a brand the caller cannot reach", async () => {
    checkBrandAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: "x",
    });
    const res = await get(`brandId=${BRAND_ID}`);
    expect(res.status).toBe(404);
    expect(listVideoGenerationsForBrand).not.toHaveBeenCalled();
  });

  describe("pending rows nobody will poll again (round-1 M3)", () => {
    it("settles them before listing, then lists again", async () => {
      listVideoGenerationsForBrand
        .mockResolvedValueOnce([videoRow({ status: "pending" })])
        .mockResolvedValueOnce([
          videoRow({
            status: "failed",
            error:
              "The video service had a problem on our side. Nothing was charged. Please try again.",
          }),
        ]);
      sweepVideoGallery.mockResolvedValueOnce(1);
      const res = await get(`brandId=${BRAND_ID}`);
      expect(sweepVideoGallery).toHaveBeenCalledWith("ws1", BRAND_ID, {
        deps: true,
      });
      expect(listVideoGenerationsForBrand).toHaveBeenCalledTimes(2);
      const { videos } = await res.json();
      expect(videos[0].status).toBe("failed");
    });

    it("does not sweep a page with nothing pending", async () => {
      await get(`brandId=${BRAND_ID}`);
      expect(sweepVideoGallery).not.toHaveBeenCalled();
    });

    it("lists once when the sweep changed nothing", async () => {
      listVideoGenerationsForBrand.mockResolvedValueOnce([
        videoRow({ status: "pending" }),
      ]);
      const res = await get(`brandId=${BRAND_ID}`);
      expect(listVideoGenerationsForBrand).toHaveBeenCalledTimes(1);
      expect((await res.json()).videos[0].status).toBe("pending");
    });

    /* Integration round 1 B2: a pending row this browser did not start is
       polled forward by whoever has the gallery open, so it carries the job
       that moves it. */
    it("hands each pending row the job that carries it", async () => {
      const JOB = "00000000-0000-4000-8000-0000000000aa";
      listVideoGenerationsForBrand.mockResolvedValueOnce([
        videoRow({ status: "pending" }),
        videoRow({
          id: "00000000-0000-4000-8000-0000000000bb",
          status: "succeeded",
        }),
      ]);
      inFlightVideoJobIds.mockResolvedValueOnce(new Map([[VIDEO_ID, JOB]]));
      const { videos } = await (await get(`brandId=${BRAND_ID}`)).json();
      expect(inFlightVideoJobIds).toHaveBeenCalledWith(BRAND_ID, [VIDEO_ID]);
      expect(videos[0]).toMatchObject({ status: "pending", jobId: JOB });
      expect(videos[1].jobId).toBeNull();
    });

    it("still answers when the sweep fails", async () => {
      listVideoGenerationsForBrand.mockResolvedValueOnce([
        videoRow({ status: "pending" }),
      ]);
      sweepVideoGallery.mockRejectedValueOnce(new Error("db down"));
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await get(`brandId=${BRAND_ID}`);
      expect(res.status).toBe(200);
      spy.mockRestore();
    });
  });

  it("needs a signed-in user", async () => {
    getAuthUser.mockResolvedValueOnce({ dbUser: null });
    expect((await get(`brandId=${BRAND_ID}`)).status).toBe(401);
  });
});
