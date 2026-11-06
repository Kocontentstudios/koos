import { describe, expect, it } from "vitest";
import type { SubjectBox } from "@/lib/design/document/subject";
import {
  cropFitsSource,
  cropHoldsSubject,
  cropProblem,
  SUBJECT_MOTION_ALLOWANCE,
  squareCrop,
  subjectInClipFrame,
} from "./crop";

const VEO = { width: 720, height: 1280 };
const FULL_HD = { width: 1080, height: 1920 };

function crop(subject: SubjectBox | null, source = VEO) {
  return squareCrop({
    sourceWidth: source.width,
    sourceHeight: source.height,
    subject,
  });
}

/* Deterministic so a failure reproduces: a small LCG over the box space. */
function* boxes(count: number): Generator<SubjectBox> {
  let seed = 42;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
  for (let i = 0; i < count; i += 1) {
    const w = 0.02 + next() * 0.98;
    const h = 0.02 + next() * 0.98;
    yield { x: next() * (1 - w), y: next() * (1 - h), w, h };
  }
}

describe("squareCrop", () => {
  it("centres a full-width square when there is no subject", () => {
    expect(crop(null)).toEqual({ x: 0, y: 280, width: 720, height: 720 });
  });

  it("keeps a product near the top in frame instead of centring", () => {
    const subject = { x: 0.3, y: 0.05, w: 0.4, h: 0.2 };
    const rect = crop(subject);
    expect(rect).toMatchObject({ x: 0, y: 0, width: 720, height: 720 });
    expect(cropHoldsSubject(rect, VEO, subject)).toBe(true);
  });

  it("follows a product low in the frame", () => {
    const subject = { x: 0.2, y: 0.7, w: 0.5, h: 0.25 };
    const rect = crop(subject);
    expect(rect.y + rect.height).toBe(1280);
    expect(cropHoldsSubject(rect, VEO, subject)).toBe(true);
  });

  it("centres on the product when the frame allows", () => {
    const subject = { x: 0.25, y: 0.4, w: 0.5, h: 0.2 };
    const rect = crop(subject);
    const centre = (subject.y + subject.h / 2) * 1280;
    expect(Math.abs(rect.y + rect.height / 2 - centre)).toBeLessThanOrEqual(2);
  });

  it("grows past the frame, never cutting, for a product taller than the frame is wide", () => {
    const bottle = { x: 0.35, y: 0.1, w: 0.3, h: 0.75 };
    const rect = crop(bottle);
    expect(rect.width).toBeGreaterThan(720);
    expect(rect.width).toBe(rect.height);
    expect(rect.x).toBeLessThan(0);
    expect(cropFitsSource(rect, VEO)).toBe(false);
    expect(cropHoldsSubject(rect, VEO, bottle)).toBe(true);
  });

  it("never exceeds the frame's long side", () => {
    const full = { x: 0, y: 0, w: 1, h: 1 };
    const rect = crop(full);
    expect(rect.height).toBe(1280);
    expect(rect.y).toBe(0);
    expect(cropHoldsSubject(rect, VEO, full)).toBe(true);
  });

  it("falls back to the centre for a box subject.ts would refuse", () => {
    expect(crop({ x: 0.9, y: 0.1, w: 0.4, h: 0.2 })).toEqual(crop(null));
    expect(crop({ x: Number.NaN, y: 0, w: 0.4, h: 0.2 })).toEqual(crop(null));
  });

  it("holds every box, square and even, on both Veo sizes (2000 boxes)", () => {
    for (const source of [VEO, FULL_HD]) {
      for (const subject of boxes(1000)) {
        const rect = crop(subject, source);
        expect(rect.width).toBe(rect.height);
        for (const value of Object.values(rect))
          expect(Math.abs(value % 2)).toBe(0);
        expect(cropHoldsSubject(rect, source, subject)).toBe(true);
        const short = Math.min(source.width, source.height);
        if (rect.width === short) {
          expect(cropFitsSource(rect, source)).toBe(true);
        } else {
          expect(rect.width).toBeLessThanOrEqual(source.height);
        }
      }
    }
  });

  /* The box is the photo, the first frame; a push-in grows the product
     about its centre (V2 tournament finding 1). */
  it("holds a 15% push-in about the product's centre in every sampled box", () => {
    const pushIn = (b: SubjectBox, scale: number): SubjectBox => {
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const x = Math.max(0, cx - (b.w * scale) / 2);
      const y = Math.max(0, cy - (b.h * scale) / 2);
      return {
        x,
        y,
        w: Math.min(1, cx + (b.w * scale) / 2) - x,
        h: Math.min(1, cy + (b.h * scale) / 2) - y,
      };
    };
    for (const source of [VEO, FULL_HD]) {
      for (const subject of boxes(1000)) {
        const rect = crop(subject, source);
        expect(cropHoldsSubject(rect, source, pushIn(subject, 1.15))).toBe(
          true,
        );
      }
    }
  });

  it("a bottle that fits the square only without motion room still keeps that room", () => {
    const bottle = { x: 0.4, y: 0.25, w: 0.2, h: 0.54 };
    const rect = crop(bottle);
    expect(rect.width).toBeGreaterThan(720);
    expect(
      cropHoldsSubject(rect, VEO, {
        x: 0.4,
        y: 0.25 - 0.54 * SUBJECT_MOTION_ALLOWANCE,
        w: 0.2,
        h: 0.54 * (1 + 2 * SUBJECT_MOTION_ALLOWANCE),
      }),
    ).toBe(true);
  });

  it("only pads when the product could not fit a square inside the frame", () => {
    for (const subject of boxes(500)) {
      const rect = crop(subject);
      const grownH =
        Math.min(1, subject.y + subject.h * (1 + SUBJECT_MOTION_ALLOWANCE)) -
        Math.max(0, subject.y - subject.h * SUBJECT_MOTION_ALLOWANCE);
      const fitsInside = grownH * 1280 + 4 <= 720;
      if (fitsInside) expect(cropFitsSource(rect, VEO)).toBe(true);
    }
  });
});

describe("cropProblem", () => {
  it("accepts every crop squareCrop gives for that clip size", () => {
    for (const source of [VEO, FULL_HD]) {
      for (const subject of [null, ...boxes(1000)]) {
        expect(cropProblem(crop(subject, source), source)).toBeNull();
      }
    }
  });

  /* V2 tournament probe 4: a crop computed for one Veo size, applied to the
     other, is silently cropped by ffmpeg and cuts the product. */
  it("refuses every crop made for the other Veo size", () => {
    for (const subject of [null, ...boxes(1000)]) {
      expect(cropProblem(crop(subject, FULL_HD), VEO)).not.toBeNull();
      expect(cropProblem(crop(subject, VEO), FULL_HD)).not.toBeNull();
    }
  });

  it("refuses an odd, non-square or out-of-frame crop", () => {
    expect(cropProblem({ x: 1, y: 0, width: 720, height: 720 }, VEO)).toMatch(
      /even/,
    );
    expect(cropProblem({ x: 0, y: 0, width: 720, height: 722 }, VEO)).toMatch(
      /square/,
    );
    expect(cropProblem({ x: 0, y: 600, width: 720, height: 720 }, VEO)).toMatch(
      /outside/,
    );
  });
});

describe("subjectInClipFrame", () => {
  it("is the identity when the photo is the clip's shape", () => {
    const box = { x: 0.2, y: 0.3, w: 0.4, h: 0.3 };
    const mapped = subjectInClipFrame(box, VEO, VEO);
    expect(mapped?.x).toBeCloseTo(0.2);
    expect(mapped?.h).toBeCloseTo(0.3);
  });

  it("maps a square photo's centred product into a 9:16 cover", () => {
    const box = { x: 0.4, y: 0.25, w: 0.2, h: 0.5 };
    const mapped = subjectInClipFrame(box, { width: 1024, height: 1024 }, VEO);
    expect(mapped?.y).toBeCloseTo(0.25);
    expect(mapped?.h).toBeCloseTo(0.5);
    /* The cover scales the photo to 1280 tall: 1280 wide, 280px off each side. */
    expect(mapped?.x).toBeCloseTo((0.4 * 1280 - 280) / 720);
  });

  it("clips a product the cover cut, and drops one it removed", () => {
    const square = { width: 1000, height: 1000 };
    const edge = subjectInClipFrame(
      { x: 0, y: 0.3, w: 0.3, h: 0.3 },
      square,
      VEO,
    );
    expect(edge?.x).toBe(0);
    expect(
      subjectInClipFrame({ x: 0, y: 0.3, w: 0.1, h: 0.3 }, square, VEO),
    ).toBe(null);
  });
});
