import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAuthUser = vi.fn();
const checkBrandAccess = vi.fn();
const getVideoGenerationById = vi.fn();
const getSignedReadUrl = vi.fn();

vi.mock("@/lib/auth/get-user", () => ({ getAuthUser: () => getAuthUser() }));
vi.mock("@/lib/db/queries", () => ({
  checkBrandAccess: (...a: unknown[]) => checkBrandAccess(...a),
}));
vi.mock("@/lib/db/queries/video", () => ({
  getVideoGenerationById: (...a: unknown[]) => getVideoGenerationById(...a),
}));
vi.mock("@/lib/storage", async () => ({
  ...(await import("@/lib/storage-keys")),
  getSignedReadUrl: (...a: unknown[]) => getSignedReadUrl(...a),
}));

import { BRAND_ID, VIDEO_ID, videoRow } from "@/lib/video/job/testing";
import { GET } from "./route";

const VIDEO_KEY = `videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`;

const download = (id = VIDEO_ID) =>
  GET(new Request("http://x"), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.stubEnv("FEATURE_KO_VIDEO", "yes");
  getAuthUser.mockResolvedValue({ dbUser: { id: "u1" } });
  getVideoGenerationById.mockResolvedValue(
    videoRow({ status: "succeeded", videoKey: VIDEO_KEY }),
  );
  checkBrandAccess.mockResolvedValue({
    ok: true,
    brand: { id: BRAND_ID, name: "Zobo Republic" },
  });
  getSignedReadUrl.mockResolvedValue("https://r2.example/signed");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("GET /api/video/generations/[id]/download", () => {
  it("is a bare 404 with the flag off", async () => {
    vi.stubEnv("FEATURE_KO_VIDEO", "");
    const res = await download();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(getVideoGenerationById).not.toHaveBeenCalled();
  });

  it("redirects to a 300-second signed URL that saves the mp4", async () => {
    const res = await download();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://r2.example/signed");
    expect(getSignedReadUrl).toHaveBeenCalledWith(VIDEO_KEY, 300, {
      disposition: "attachment",
      fileName: `zobo-republic-video-9x16-${VIDEO_ID.slice(0, 8)}.mp4`,
    });
  });

  it("checks brand access the design download's way", async () => {
    await download();
    expect(checkBrandAccess).toHaveBeenCalledWith(
      "u1",
      BRAND_ID,
      "manage_content",
    );
  });

  it("answers one 404 for a missing video and another workspace's", async () => {
    getVideoGenerationById.mockResolvedValueOnce(null);
    const missing = await download();
    checkBrandAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: "x",
    });
    const foreign = await download();
    expect(missing.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(await missing.json()).toEqual(await foreign.json());
    expect(getSignedReadUrl).not.toHaveBeenCalled();
  });

  it("answers 404 for a bad id without a lookup", async () => {
    expect((await download("../x")).status).toBe(404);
    expect(getVideoGenerationById).not.toHaveBeenCalled();
  });

  it("has nothing to send until the video succeeds", async () => {
    getVideoGenerationById.mockResolvedValueOnce(
      videoRow({ status: "pending" }),
    );
    const res = await download();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/not ready/);
  });

  it("never signs a key outside the video's own path", async () => {
    getVideoGenerationById.mockResolvedValueOnce(
      videoRow({
        status: "succeeded",
        videoKey: "deliverables/other/secret.mp4",
      }),
    );
    expect((await download()).status).toBe(404);
    expect(getSignedReadUrl).not.toHaveBeenCalled();
  });

  it("answers 502 when the link cannot be signed", async () => {
    getSignedReadUrl.mockRejectedValueOnce(new Error("R2 down"));
    expect((await download()).status).toBe(502);
  });

  it("needs a signed-in user", async () => {
    getAuthUser.mockResolvedValueOnce({ dbUser: null });
    expect((await download()).status).toBe(401);
  });
});
