// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readJpegDimensions } from "@/lib/design/png-dimensions";
import { closeRenderPool } from "@/lib/design/render/satori-pool";
import {
  type OverlaySpec,
  VIDEO_DIMENSIONS,
  type VideoAspect,
} from "@/lib/video/contract";
import { renderVideoOverlay } from "@/lib/video/overlay/render";
import { composeVideo } from "./compose";
import { cropHoldsSubject, squareCrop } from "./crop";
import { probeVideo } from "./probe";
import { ComposeError } from "./run";
import {
  fixtureContext,
  fixtureLogo,
  frameAt,
  lavfiClip,
  pixel,
  twoSecondPlan,
} from "./test-fixtures";

/**
 * A real compose: ffmpeg-static on a 2s lavfi testsrc2 + sine clip shaped
 * like Veo's 720x1280 return, with the satori brand layers on top, then
 * ffprobe on the result (rubric H4, H5, H6, H9).
 */

let dir: string;
let withAudio: string;
let silent: string;
const overlays = new Map<VideoAspect, OverlaySpec>();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "koos-compose-"));
  withAudio = await lavfiClip(join(dir, "raw.mp4"), {});
  silent = await lavfiClip(join(dir, "raw-silent.mp4"), { audio: false });
  for (const aspect of ["9:16", "1:1"] as const) {
    overlays.set(
      aspect,
      await renderVideoOverlay(
        {
          context: fixtureContext(),
          plan: twoSecondPlan(),
          aspect,
          endCardContact: "WhatsApp 0809 111 2222",
        },
        { loadLogo: async () => fixtureLogo() },
      ),
    );
  }
}, 60_000);

afterAll(async () => {
  await closeRenderPool();
  await rm(dir, { recursive: true, force: true });
});

async function compose(
  aspect: VideoAspect,
  clipPath: string,
  name: string,
  crop: Parameters<typeof composeVideo>[0]["crop"] = null,
) {
  const workDir = await mkdtemp(join(dir, `${name}-`));
  const overlay = overlays.get(aspect);
  if (!overlay) throw new Error(`no overlay for ${aspect}`);
  return composeVideo({
    clipPath,
    workDir,
    aspect,
    durationS: 2,
    crop,
    overlay,
  });
}

describe("composeVideo on a real clip", () => {
  it("writes a 9:16 H.264/AAC mp4 at 1080x1920, keeping the audio", async () => {
    const result = await compose("9:16", withAudio, "916");
    expect(result.probe).toMatchObject({
      width: 1080,
      height: 1920,
      videoCodec: "h264",
      pixFmt: "yuv420p",
      hasAudio: true,
      audioCodec: "aac",
      faststart: true,
    });
    expect(Math.abs(result.probe.durationS - 2)).toBeLessThanOrEqual(0.25);
    expect(
      Math.abs((result.probe.audioDurationS ?? 0) - 2),
    ).toBeLessThanOrEqual(0.25);
    /* The probe compose returns is the file on disk, not a claim. */
    expect(await probeVideo(result.videoPath)).toEqual(result.probe);

    const poster = await readFile(result.posterPath);
    expect(readJpegDimensions(new Uint8Array(poster))).toEqual({
      width: 1080,
      height: 1920,
    });
  }, 60_000);

  it("shows the lower-third early, the end card late, and the clip between", async () => {
    const result = await compose("9:16", withAudio, "frames");
    const early = await frameAt(result.videoPath, 0.5, dir);
    const late = await frameAt(result.videoPath, 1.9, dir);
    const plum = [0x3b, 0x1f, 0x2b];
    const near = (p: number[], rgb: number[], by: number) =>
      p.slice(0, 3).every((c, i) => Math.abs(c - rgb[i]) <= by);

    /* Inside the lower-third's panel, left of its type: plum at the
       panel's AA alpha over the test pattern. */
    expect(near(pixel(early, 90, 1420), plum, 40)).toBe(true);
    /* The top corner is the clip itself until the end card covers it. */
    expect(near(pixel(early, 20, 20), plum, 40)).toBe(false);
    expect(near(pixel(late, 20, 20), plum, 30)).toBe(true);
  }, 60_000);

  it("writes no audio stream for a silent clip, and does not invent one", async () => {
    const result = await compose("9:16", silent, "silent");
    expect(result.probe.hasAudio).toBe(false);
    expect(result.probe.audioCodec).toBeNull();
    expect(result.probe.width).toBe(1080);
  }, 60_000);

  it("crops 1:1 around the product to 1080x1080", async () => {
    const subject = { x: 0.1, y: 0.55, w: 0.5, h: 0.3 };
    const crop = squareCrop({ sourceWidth: 720, sourceHeight: 1280, subject });
    expect(cropHoldsSubject(crop, { width: 720, height: 1280 }, subject)).toBe(
      true,
    );
    const result = await compose("1:1", withAudio, "square", crop);
    expect(result.probe).toMatchObject({
      width: 1080,
      height: 1080,
      hasAudio: true,
    });
  }, 60_000);

  it("fills, rather than cuts, a product taller than the frame is wide", async () => {
    const bottle = { x: 0.35, y: 0.05, w: 0.3, h: 0.85 };
    const crop = squareCrop({
      sourceWidth: 720,
      sourceHeight: 1280,
      subject: bottle,
    });
    expect(crop.width).toBeGreaterThan(720);
    const result = await compose("1:1", withAudio, "tall", crop);
    expect(result.probe).toMatchObject({
      width: VIDEO_DIMENSIONS["1:1"].width,
      height: VIDEO_DIMENSIONS["1:1"].height,
    });
  }, 60_000);

  it("refuses a crop worked out for another clip size instead of cutting the product", async () => {
    const subject = { x: 0.2, y: 0.4, w: 0.5, h: 0.3 };
    const forFullHd = squareCrop({
      sourceWidth: 1080,
      sourceHeight: 1920,
      subject,
    });
    const error = await compose(
      "1:1",
      withAudio,
      "wrong-crop",
      forFullHd,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ComposeError);
    expect((error as ComposeError).message).toMatch(/720x1280/);
  }, 60_000);

  it("refuses a layer drawn at the wrong size before ffmpeg runs", async () => {
    const overlay = overlays.get("9:16");
    if (!overlay) throw new Error("no overlay");
    await expect(
      composeVideo({
        clipPath: withAudio,
        workDir: dir,
        aspect: "16:9",
        durationS: 2,
        crop: null,
        overlay: { ...overlay, width: 1920, height: 1080 },
      }),
    ).rejects.toThrow(ComposeError);
  });

  it("fails as ours, never as a success, when ffmpeg cannot read the clip", async () => {
    const overlay = overlays.get("9:16");
    if (!overlay) throw new Error("no overlay");
    const error = await composeVideo({
      clipPath: join(dir, "missing.mp4"),
      workDir: dir,
      aspect: "9:16",
      durationS: 2,
      crop: null,
      overlay,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ComposeError);
    expect((error as ComposeError).code).toBe("compose");
  });
});
