import { describe, expect, it } from "vitest";
import {
  estimatedCostUsd,
  isVideoAdapterId,
  isVideoAspect,
  NATIVE_VIDEO_ASPECTS,
  nativeAspectFor,
  needsSquareCrop,
  VIDEO_ASPECTS,
} from "@/lib/ai/video/types";
import { STORAGE_PREFIXES } from "@/lib/storage-keys";
import {
  OVERLAY_ROLES,
  OVERLAY_TIMINGS,
  VIDEO_ASPECT_LABELS,
  VIDEO_DIMENSIONS,
  VIDEO_FAILURE_COPY,
  VIDEO_LIMITS,
  VIDEO_PROGRESS_COPY,
} from "./contract";

describe("native aspect mapping", () => {
  it("generates 1:1 at 9:16 and crops it", () => {
    expect(nativeAspectFor("1:1")).toBe("9:16");
    expect(needsSquareCrop("1:1")).toBe(true);
  });

  it.each(["9:16", "16:9"] as const)("generates %s as asked", (aspect) => {
    expect(nativeAspectFor(aspect)).toBe(aspect);
    expect(needsSquareCrop(aspect)).toBe(false);
  });

  it("only ever maps to a native aspect", () => {
    for (const aspect of VIDEO_ASPECTS) {
      expect(NATIVE_VIDEO_ASPECTS).toContain(nativeAspectFor(aspect));
    }
  });

  it("guards ids and aspects", () => {
    expect(isVideoAspect("4:5")).toBe(false);
    expect(isVideoAspect("1:1")).toBe(true);
    expect(isVideoAdapterId("google")).toBe(true);
    expect(isVideoAdapterId("bedrock-stability")).toBe(false);
  });
});

describe("output dimensions", () => {
  it("are even and match their aspect", () => {
    for (const [aspect, { width, height }] of Object.entries(
      VIDEO_DIMENSIONS,
    )) {
      expect(width % 2).toBe(0);
      expect(height % 2).toBe(0);
      const [w, h] = aspect.split(":").map(Number);
      expect(width * h).toBe(height * w);
    }
  });

  it("are one of the sizes rubric H4 accepts for product aspects", () => {
    expect(VIDEO_DIMENSIONS["9:16"]).toEqual({ width: 1080, height: 1920 });
    expect(VIDEO_DIMENSIONS["16:9"]).toEqual({ width: 1920, height: 1080 });
    expect(VIDEO_DIMENSIONS["1:1"]).toEqual({ width: 1080, height: 1080 });
    expect(VIDEO_DIMENSIONS["4:5"]).toEqual({ width: 1080, height: 1350 });
  });
});

describe("overlay timings", () => {
  it("fit inside the product clip with their fades", () => {
    for (const role of OVERLAY_ROLES) {
      const w = OVERLAY_TIMINGS[role];
      expect(w.startS).toBeGreaterThanOrEqual(0);
      expect(w.endS).toBeLessThanOrEqual(VIDEO_LIMITS.productDurationS);
      expect(w.fadeInS + w.fadeOutS).toBeLessThanOrEqual(w.endS - w.startS);
    }
  });

  it("hold the rubric H6 windows", () => {
    expect(OVERLAY_TIMINGS.headline).toMatchObject({ startS: 0, endS: 2.5 });
    expect(OVERLAY_TIMINGS["end-card"]).toMatchObject({ startS: 6, endS: 8 });
  });

  it("put the poster inside the headline window", () => {
    expect(VIDEO_LIMITS.posterAtS).toBeLessThan(OVERLAY_TIMINGS.headline.endS);
  });
});

describe("owner-facing copy", () => {
  it("labels the aspects in plain words", () => {
    expect(VIDEO_ASPECT_LABELS).toEqual({
      "9:16": "Reels/TikTok",
      "1:1": "Feed",
      "16:9": "YouTube/landscape",
    });
  });

  it("uses the rubric's progress lines", () => {
    expect(VIDEO_PROGRESS_COPY.product.submitted).toBe("Filming your product…");
    expect(VIDEO_PROGRESS_COPY.product.composing).toBe("Adding your brand…");
  });

  it("never blames the owner for our side", () => {
    for (const code of ["transient", "timeout", "compose"] as const) {
      expect(VIDEO_FAILURE_COPY[code]).toMatch(/our side|We could not/);
      expect(VIDEO_FAILURE_COPY[code]).not.toMatch(/photo|brief/i);
    }
  });

  it("says nothing was charged on every failure a clip can end in", () => {
    for (const [code, copy] of Object.entries(VIDEO_FAILURE_COPY)) {
      if (code === "access") continue;
      expect(copy).toContain("Nothing was charged");
    }
  });
});

describe("estimatedCostUsd", () => {
  const pricing = { perSecondUsd: 0.2, perSecondWithAudioUsd: 0.4 };

  it("prices by second and audio", () => {
    expect(estimatedCostUsd(pricing, 8, false)).toBe(1.6);
    expect(estimatedCostUsd(pricing, 8, true)).toBe(3.2);
    expect(estimatedCostUsd(pricing, 0, true)).toBe(0);
  });
});

describe("storage", () => {
  it("has a prefix of its own for videos", () => {
    expect(STORAGE_PREFIXES.videos).toBe("videos");
  });
});
