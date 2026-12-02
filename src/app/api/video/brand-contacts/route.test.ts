import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAuthUser = vi.fn();
const checkBrandAccess = vi.fn();

vi.mock("@/lib/auth/get-user", () => ({ getAuthUser: () => getAuthUser() }));
vi.mock("@/lib/db/queries", () => ({
  checkBrandAccess: (...a: unknown[]) => checkBrandAccess(...a),
}));

import { GET } from "./route";

const BRAND_ID = "6c1b1f7e-2f0a-4d8e-9f3a-1b2c3d4e5f60";
const get = (query: string) =>
  GET(new Request(`http://x/api/video/brand-contacts?${query}`));

beforeEach(() => {
  vi.stubEnv("FEATURE_KO_VIDEO", "true");
  getAuthUser.mockResolvedValue({ dbUser: { id: "u1" } });
  checkBrandAccess.mockResolvedValue({
    ok: true,
    brand: {
      id: BRAND_ID,
      name: "Zobo Republic",
      overview: "Call 0803 555 0142 for the owner",
      additionalNotes: "my private line 0803 555 0142",
      websiteUrl: "https://www.zoborepublic.ng",
      helpfulLinks: "https://instagram.com/zoborepublic, drive.google.com/x",
    },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("GET /api/video/brand-contacts", () => {
  it("answers a bare 404 with the flag off", async () => {
    vi.stubEnv("FEATURE_KO_VIDEO", "");
    const res = await get(`brandId=${BRAND_ID}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(getAuthUser).not.toHaveBeenCalled();
  });

  it("needs a signed-in user", async () => {
    getAuthUser.mockResolvedValue({ dbUser: null });
    expect((await get(`brandId=${BRAND_ID}`)).status).toBe(401);
  });

  it("refuses a missing or malformed brandId", async () => {
    for (const query of ["", "brandId=nope"]) {
      const res = await get(query);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("invalid");
    }
    expect(checkBrandAccess).not.toHaveBeenCalled();
  });

  it("answers 404 without access, with the same check as starting a video", async () => {
    checkBrandAccess.mockResolvedValue({ ok: false, status: 403, error: "x" });
    const res = await get(`brandId=${BRAND_ID}`);
    expect(res.status).toBe(404);
    expect(checkBrandAccess).toHaveBeenCalledWith(
      "u1",
      BRAND_ID,
      "manage_content",
    );
  });

  it("serialises only the profile's contact fields", async () => {
    const res = await get(`brandId=${BRAND_ID}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      contacts: [
        { channel: "instagram", value: "@zoborepublic" },
        { channel: "web", value: "www.zoborepublic.ng" },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("0803");
  });
});
