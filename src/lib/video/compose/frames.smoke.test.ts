// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readJpegDimensions } from "@/lib/design/png-dimensions";
import { extractFrames } from "./frames";
import { ComposeError } from "./run";
import { lavfiClip } from "./test-fixtures";

/* A real ffmpeg on the 2s 720x1280 lavfi fixture: the stills the fidelity
   judge sees (rubric H7). */

let dir: string;
let clip: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "koos-frames-"));
  clip = await lavfiClip(join(dir, "raw.mp4"), {});
}, 60_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("extractFrames", () => {
  it("returns one JPEG per time, in order, scaled to a 768px long side", async () => {
    const stills = await extractFrames(clip, [0.2, 1, 1.8], dir);
    expect(stills).toHaveLength(3);
    for (const still of stills) {
      expect(Array.from(still.subarray(0, 3))).toEqual([0xff, 0xd8, 0xff]);
      expect(readJpegDimensions(still)).toEqual({ width: 432, height: 768 });
    }
    expect(Buffer.from(stills[0]).equals(Buffer.from(stills[2]))).toBe(false);
  }, 60_000);

  it("fails as compose, never with a silent gap, past the clip's end", async () => {
    await expect(extractFrames(clip, [0.5, 30], dir)).rejects.toBeInstanceOf(
      ComposeError,
    );
  }, 60_000);

  it("refuses a negative or non-finite time", async () => {
    await expect(extractFrames(clip, [-1], dir)).rejects.toBeInstanceOf(
      ComposeError,
    );
    await expect(extractFrames(clip, [Number.NaN], dir)).rejects.toBeInstanceOf(
      ComposeError,
    );
  });
});
