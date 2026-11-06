import { afterEach, describe, expect, it, vi } from "vitest";

/* quota.ts reads the video queries, which build the db client at import
   time and throw without DATABASE_URL; design/quota.ts (monthEnd) reads the
   queries barrel the same way. */
vi.mock("@/lib/db/queries/video", () => ({
  countVideoUnitsForWorkspace: vi.fn(),
}));
vi.mock("@/lib/db/queries", () => ({
  countDesignGenerationsForWorkspace: vi.fn(),
  countReservedDesignUnitsForWorkspace: vi.fn(),
}));

import { countVideoUnitsForWorkspace } from "@/lib/db/queries/video";
import {
  DEFAULT_VIDEO_MONTHLY_QUOTA,
  type VideoQuotaExceededBody,
} from "@/lib/video/contract";
import {
  checkVideoQuota,
  resolveVideoMonthlyQuota,
  videoQuotaExceeded,
  videoQuotaVerdict,
} from "./quota";

const NOW = new Date("2026-11-14T09:30:00Z");

afterEach(() => vi.mocked(countVideoUnitsForWorkspace).mockReset());

describe("resolveVideoMonthlyQuota", () => {
  it("defaults to 20 a month", () => {
    expect(DEFAULT_VIDEO_MONTHLY_QUOTA).toBe(20);
    expect(resolveVideoMonthlyQuota({})).toBe(20);
  });

  it("reads VIDEO_GENERATION_MONTHLY_QUOTA", () => {
    expect(
      resolveVideoMonthlyQuota({ VIDEO_GENERATION_MONTHLY_QUOTA: "5" }),
    ).toBe(5);
    expect(
      resolveVideoMonthlyQuota({ VIDEO_GENERATION_MONTHLY_QUOTA: "7.9" }),
    ).toBe(7);
  });

  it("ignores a value that would switch the guard off", () => {
    for (const bad of ["0", "-1", "lots", ""]) {
      expect(
        resolveVideoMonthlyQuota({ VIDEO_GENERATION_MONTHLY_QUOTA: bad }),
      ).toBe(20);
    }
  });
});

describe("videoQuotaVerdict", () => {
  it("allows the last unit and refuses the one after", () => {
    expect(videoQuotaVerdict(19, 20, NOW)).toMatchObject({
      ok: true,
      remaining: 1,
    });
    expect(videoQuotaVerdict(20, 20, NOW)).toMatchObject({
      ok: false,
      remaining: 0,
    });
    expect(videoQuotaVerdict(25, 20, NOW).remaining).toBe(0);
  });

  it("resets on the first instant of next month, UTC", () => {
    expect(videoQuotaVerdict(0, 20, NOW).resetsAt.toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });
});

describe("checkVideoQuota", () => {
  it("counts this month's units for the workspace", async () => {
    vi.mocked(countVideoUnitsForWorkspace).mockResolvedValue(3);
    const verdict = await checkVideoQuota("ws1", NOW, {
      VIDEO_GENERATION_MONTHLY_QUOTA: "4",
    });
    expect(countVideoUnitsForWorkspace).toHaveBeenCalledWith(
      "ws1",
      new Date("2026-11-01T00:00:00Z"),
    );
    expect(verdict).toMatchObject({
      ok: true,
      used: 3,
      limit: 4,
      remaining: 1,
    });
  });
});

describe("videoQuotaExceeded", () => {
  it("answers 429 with how many are left and when they reset (H13)", async () => {
    const res = videoQuotaExceeded(videoQuotaVerdict(20, 20, NOW));
    expect(res.status).toBe(429);
    const body = (await res.json()) as VideoQuotaExceededBody;
    expect(body).toEqual({
      error:
        "This workspace has used all 20 videos for this month, so none are left. The allowance resets on 2026-12-01.",
      code: "quota",
      used: 20,
      limit: 20,
      remaining: 0,
      resetsAt: "2026-12-01T00:00:00.000Z",
    });
  });
});
