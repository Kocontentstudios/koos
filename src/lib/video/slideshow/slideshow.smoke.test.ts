// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodePngRgba } from "@/lib/images/png-pixels";
import { ComposeError } from "@/lib/video/compose/run";
import { frameAt, pixel } from "@/lib/video/compose/test-fixtures";
import { composeSlideshow } from "./slideshow";

/**
 * A real slideshow on three PNGs (rubric H11, W4): frame order, the set's
 * aspect, no audio, the length the holds add up to, and transitions that
 * dip through the set's background, eased, with never two frames' copy on
 * screen at once (integration round 1 B3).
 */

let dir: string;
const frames: string[] = [];
const CREAM = [243, 239, 230];
const RED = [230, 20, 20];
const GREEN = [20, 200, 20];
const BLUE = [20, 20, 230];
/* Where each frame's "headline" sits: the same spot on every frame, as a
   carousel's headlines do, which is where a dissolve stacks them. */
const HEADLINE = { x0: 140, x1: 940, y0: 560, y1: 790 };

async function solidPng(
  path: string,
  rgb: number[],
  width = 1080,
  height = 1350,
  headline: number[] | null = null,
) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const inHeadline =
        headline &&
        x >= HEADLINE.x0 &&
        x < HEADLINE.x1 &&
        y >= HEADLINE.y0 &&
        y < HEADLINE.y1;
      pixels.set([...(inHeadline ? headline : rgb), 255], (y * width + x) * 4);
    }
  await writeFile(path, encodePngRgba({ width, height, pixels }));
  return path;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "koos-slideshow-"));
  for (const [i, rgb] of [RED, GREEN, BLUE].entries())
    frames.push(await solidPng(join(dir, `f${i}.png`), CREAM, 1080, 1350, rgb));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const near = (p: number[], rgb: number[], by = 24) =>
  rgb.every((c, i) => Math.abs(p[i] - c) <= by);

/** How far `p` is from the fade between `from` and `to`, and how far along
 *  it sits (0 at `from`, 1 at `to`). A pixel off every such line is a mix
 *  of two frames' copy. */
function onFade(p: number[], from: number[], to: number[]) {
  const d = to.map((c, i) => c - from[i]);
  const len2 = d.reduce((sum, c) => sum + c * c, 0);
  const t = Math.max(
    0,
    Math.min(1, d.reduce((sum, c, i) => sum + c * (p[i] - from[i]), 0) / len2),
  );
  const off = Math.hypot(...from.map((c, i) => p[i] - (c + t * d[i])));
  return { off, t };
}

describe("composeSlideshow on three PNGs", () => {
  /* Holds 1s each, a 0.4s transition: frame 1 alone 0-1, down into the
     background 1-1.2, frame 2 up 1.2-1.4, alone 1.4-2.4, down 2.4-2.6,
     frame 3 up 2.6-2.8, alone 2.8-3.8. */
  const holds = [1, 1, 1];
  let video: string;
  let workDir: string;

  beforeAll(async () => {
    workDir = await mkdtemp(join(dir, "a-"));
    const result = await composeSlideshow({
      frames: frames.map((path, i) => ({ path, holdS: holds[i] })),
      crossfadeS: 0.4,
      aspect: "4:5",
      workDir,
    });
    video = result.videoPath;
    expect(result.probe).toMatchObject({
      width: 1080,
      height: 1350,
      videoCodec: "h264",
      pixFmt: "yuv420p",
      hasAudio: false,
      faststart: true,
    });
    expect(result.probe.durationS).toBeCloseTo(3.8, 1);
  }, 60_000);

  const headlineAt = async (t: number) =>
    pixel(await frameAt(video, t, workDir), 540, 675);

  it("is a 4:5 H.264 mp4 of the holds plus transitions, in order", async () => {
    expect(near(await headlineAt(0.5), RED)).toBe(true);
    expect(near(await headlineAt(1.9), GREEN)).toBe(true);
    expect(near(await headlineAt(3.3), BLUE)).toBe(true);
    expect(near(pixel(await frameAt(video, 1.9, workDir), 20, 20), CREAM)).toBe(
      true,
    );
  }, 60_000);

  it("never shows two frames' copy at once: every transition frame is one headline over the background", async () => {
    for (const [from, to, startS] of [
      [RED, GREEN, 1],
      [GREEN, BLUE, 2.4],
    ] as const) {
      let sawBackground = false;
      for (let k = 0; k < 12; k += 1) {
        const t = startS + k / 30 + 1 / 60;
        const p = await headlineAt(t);
        const out = onFade(p, CREAM, from);
        const into = onFade(p, CREAM, to);
        /* A 50/50 dissolve of red and green sits ~120 off both lines. */
        expect(
          Math.min(out.off, into.off),
          `t=${t.toFixed(3)} ${p.slice(0, 3)} mixes two frames`,
        ).toBeLessThan(14);
        if (out.t < 0.08 && into.t < 0.08) sawBackground = true;
      }
      expect(sawBackground).toBe(true);
    }
  }, 60_000);

  it("eases each half: a third of the way down it is still mostly there", async () => {
    /* Frame 32 (1.067s) is a third of the way into the 0.2s fade down.
       Linear leaves 67% of the headline there; smoothstep leaves 74%. */
    const share = onFade(await headlineAt(32 / 30), CREAM, RED).t;
    expect(share).toBeGreaterThan(0.71);
    expect(share).toBeLessThan(0.78);
  }, 60_000);

  it("fits a frame of another shape whole, keeping the set's size", async () => {
    const workDir = await mkdtemp(join(dir, "b-"));
    const square = await solidPng(join(dir, "sq.png"), GREEN, 1080, 1080);
    const result = await composeSlideshow({
      frames: [
        { path: frames[0], holdS: 1 },
        { path: square, holdS: 1 },
      ],
      crossfadeS: 0.4,
      aspect: "4:5",
      workDir,
    });
    expect(result.probe).toMatchObject({ width: 1080, height: 1350 });
    const mid = await frameAt(result.videoPath, 1.9, workDir);
    expect(near(pixel(mid, 540, 675), GREEN)).toBe(true);
    /* Letterboxed in the set's background (the hook's edge), not black. */
    expect(near(pixel(mid, 540, 20), CREAM)).toBe(true);
  }, 60_000);

  it("refuses an empty set and a zero hold", async () => {
    await expect(
      composeSlideshow({
        frames: [],
        crossfadeS: 0.6,
        aspect: "4:5",
        workDir: dir,
      }),
    ).rejects.toThrow(ComposeError);
    await expect(
      composeSlideshow({
        frames: [{ path: frames[0], holdS: 0 }],
        crossfadeS: 0.6,
        aspect: "4:5",
        workDir: dir,
      }),
    ).rejects.toThrow(ComposeError);
  });
});
