// @vitest-environment node
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normaliseStillImage,
  stillFailure,
  UnusablePhotoError,
  withNormalisedStill,
} from "./media";
import type { VideoSubmitInput } from "./types";

/* SVG and the decoder-panic files are proven in a child process
   (still-hostile.test.ts); everything here is safe to run in this worker. */

const BASE: Omit<VideoSubmitInput, "image"> = {
  prompt: "Slow push-in.",
  negativePrompt: "",
  aspect: "9:16",
  durationS: 8,
  audio: true,
};

const solid = (channels: 3 | 4, alpha = 1) =>
  sharp({
    create: {
      width: 64,
      height: 64,
      channels,
      background: { r: 200, g: 40, b: 40, alpha },
    },
  });

afterEach(() => {
  vi.doUnmock("@/lib/images/reencode");
  vi.resetModules();
});

describe("still preparation", () => {
  it("refuses WebP before any decoder sees it, as the photo's fault", async () => {
    const webp = new Uint8Array(await solid(3).webp().toBuffer());
    const result = await withNormalisedStill({
      ...BASE,
      image: { bytes: webp, contentType: "image/png" },
    });
    expect(result).toMatchObject({ ok: false, reason: "invalid" });
    expect(!result.ok && result.detail).toMatch(/webp/);
  });

  it("refuses a photo with nothing in it", async () => {
    const clear = new Uint8Array(await solid(4, 0).png().toBuffer());
    await expect(
      normaliseStillImage({ bytes: clear, contentType: "image/png" }),
    ).rejects.toThrow(UnusablePhotoError);
  });

  it("strips the photo's metadata and orientation into fresh JPEG pixels", async () => {
    const tagged = await solid(3)
      .resize(80, 40)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const out = await normaliseStillImage({
      bytes: new Uint8Array(tagged),
      contentType: "image/jpeg",
    });
    const meta = await sharp(out.bytes).metadata();
    expect([meta.format, meta.width, meta.height, meta.orientation]).toEqual([
      "jpeg",
      40,
      80,
      undefined,
    ]);
  });

  it("[L3] blames our side, not the photo, when the image pipeline will not load", async () => {
    vi.resetModules();
    vi.doMock("@/lib/images/reencode", () => {
      throw new Error(
        "Could not load the sharp module using the linux-x64 runtime",
      );
    });
    const media = await import("./media");
    const png = new Uint8Array(await solid(3).png().toBuffer());
    const result = await media.withNormalisedStill({
      ...BASE,
      image: { bytes: png, contentType: "image/png" },
    });
    expect(result).toMatchObject({ ok: false, reason: "transient" });
  });

  it("maps only UnusablePhotoError to invalid", () => {
    expect(stillFailure(new UnusablePhotoError("bad")).reason).toBe("invalid");
    expect(stillFailure(new Error("vips: out of memory")).reason).toBe(
      "transient",
    );
    expect(stillFailure("thrown string").reason).toBe("transient");
  });
});
