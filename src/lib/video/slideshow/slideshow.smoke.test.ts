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
 * aspect, no audio, the length the holds add up to, and fades that are
 * eased rather than linear.
 */

let dir: string;
const frames: string[] = [];
const RED = [230, 20, 20];
const GREEN = [20, 200, 20];
const BLUE = [20, 20, 230];

async function solidPng(
  path: string,
  rgb: number[],
  width = 1080,
  height = 1350,
) {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([...rgb, 255], i);
  await writeFile(path, encodePngRgba({ width, height, pixels }));
  return path;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "koos-slideshow-"));
  for (const [i, rgb] of [RED, GREEN, BLUE].entries())
    frames.push(await solidPng(join(dir, `f${i}.png`), rgb));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const near = (p: number[], rgb: number[], by = 24) =>
  rgb.every((c, i) => Math.abs(p[i] - c) <= by);

describe("composeSlideshow on three PNGs", () => {
  /* Holds 1s each, 0.4s fades: frame 1 alone 0-1, fade 1-1.4, frame 2
     alone 1.4-2.4, fade 2.4-2.8, frame 3 alone 2.8-3.8. */
  const holds = [1, 1, 1];

  it("is a 4:5 H.264 mp4 of the holds plus fades, with no audio", async () => {
    const workDir = await mkdtemp(join(dir, "a-"));
    const result = await composeSlideshow({
      frames: frames.map((path, i) => ({ path, holdS: holds[i] })),
      crossfadeS: 0.4,
      aspect: "4:5",
      workDir,
    });
    expect(result.probe).toMatchObject({
      width: 1080,
      height: 1350,
      videoCodec: "h264",
      pixFmt: "yuv420p",
      hasAudio: false,
      faststart: true,
    });
    expect(result.probe.durationS).toBeCloseTo(3.8, 1);

    const at = async (t: number) =>
      pixel(await frameAt(result.videoPath, t, workDir), 540, 675);
    expect(near(await at(0.5), RED)).toBe(true);
    expect(near(await at(1.9), GREEN)).toBe(true);
    expect(near(await at(3.3), BLUE)).toBe(true);

    /* A quarter of the way into the first fade a linear dissolve is 25%
       green; smoothstep is 16%. The eased curve sits well under linear. */
    const quarter = await at(1.1);
    const greenShare = (quarter[1] - RED[1]) / (GREEN[1] - RED[1]);
    expect(greenShare).toBeGreaterThan(0.05);
    expect(greenShare).toBeLessThan(0.22);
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
    expect(near(pixel(mid, 540, 20), [0, 0, 0])).toBe(true);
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
