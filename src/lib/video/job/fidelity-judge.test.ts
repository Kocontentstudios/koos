import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  cropRegion,
  type FidelityAnswer,
  type FidelityAsk,
  fidelityVerdictFrom,
  judgeFrameAgainstPhoto,
} from "./fidelity-judge";

const same: FidelityAnswer = {
  productVisible: true,
  shape: "same",
  colour: "same",
  label: "same",
  logo: "not visible",
  differences: "none",
};

async function png(
  width: number,
  height: number,
  r = 200,
): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({
      create: { width, height, channels: 3, background: { r, g: 20, b: 40 } },
    })
      .png()
      .toBuffer(),
  );
}

function recordingAsk(answer: unknown) {
  const calls: Parameters<FidelityAsk>[0][] = [];
  const ask: FidelityAsk = async (call) => {
    calls.push(call);
    return answer;
  };
  return { ask, calls };
}

describe("fidelityVerdictFrom", () => {
  it("passes a frame whose every visible trait matches", () => {
    expect(fidelityVerdictFrom(same)).toBe(true);
  });

  it.each(["shape", "colour", "label", "logo"] as const)(
    "misses a frame whose %s changed (a morphed label is not a pass)",
    (trait) => {
      expect(fidelityVerdictFrom({ ...same, [trait]: "changed" })).toBe(false);
    },
  );

  it("misses a frame the product left", () => {
    expect(fidelityVerdictFrom({ ...same, productVisible: false })).toBe(false);
  });

  it("has no verdict when nothing could be compared", () => {
    expect(
      fidelityVerdictFrom({
        ...same,
        shape: "not visible",
        colour: "not visible",
        label: "not visible",
        logo: "not visible",
      }),
    ).toBeNull();
  });

  it("has no verdict for an answer off the schema", () => {
    expect(fidelityVerdictFrom({ productVisible: true })).toBeNull();
    expect(fidelityVerdictFrom(null)).toBeNull();
    expect(fidelityVerdictFrom({ ...same, label: "maybe" })).toBeNull();
  });
});

describe("cropRegion", () => {
  it("widens the subject box by a margin, in pixels", () => {
    expect(
      cropRegion(
        { x: 0.3, y: 0.2, w: 0.4, h: 0.6 },
        { width: 1000, height: 500 },
      ),
    ).toEqual({ left: 220, top: 60, width: 560, height: 380 });
  });

  it("stays inside the image at the edges", () => {
    const region = cropRegion(
      { x: 0, y: 0.9, w: 0.5, h: 0.1 },
      { width: 400, height: 400 },
    );
    expect(region).toEqual({ left: 0, top: 328, width: 232, height: 72 });
  });

  it("is null for no box or a sliver", () => {
    expect(cropRegion(null, { width: 100, height: 100 })).toBeNull();
    expect(
      cropRegion({ x: 0.5, y: 0.5, w: 0, h: 0 }, { width: 50, height: 50 }),
    ).toBeNull();
  });
});

describe("judgeFrameAgainstPhoto", () => {
  it("shows the judge the owner's photo, cut to the product, beside the frame", async () => {
    const { ask, calls } = recordingAsk(same);
    const photo = await png(1000, 1000);
    const frame = await png(720, 1280, 90);
    const verdict = await judgeFrameAgainstPhoto(
      frame,
      { photo, subject: { x: 0.3, y: 0.2, w: 0.4, h: 0.6 }, product: "zobo" },
      { ask },
    );
    expect(verdict).toBe(true);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    const ref = await sharp(call.reference.bytes).metadata();
    const still = await sharp(call.frame.bytes).metadata();
    /* 0.56 x 0.76 of the photo: the product crop, not the whole photo. */
    expect(ref.width).toBe(560);
    expect(ref.height).toBe(760);
    expect(still.width).toBe(576);
    expect(still.height).toBe(1024);
    expect(call.text).toContain("zobo");
    expect(call.text).toMatch(/shape, colours, label and logo/);
    expect(call.system).toMatch(/label/);
  });

  it("sends the whole photo when there is no subject box", async () => {
    const { ask, calls } = recordingAsk(same);
    await judgeFrameAgainstPhoto(
      await png(800, 600),
      { photo: await png(800, 600), subject: null, product: "" },
      { ask },
    );
    const ref = await sharp(calls[0].reference.bytes).metadata();
    expect([ref.width, ref.height]).toEqual([800, 600]);
    expect(calls[0].text).not.toContain("as the brief names it");
  });

  it("returns the miss when the judge says the label changed", async () => {
    const { ask } = recordingAsk({ ...same, label: "changed" });
    expect(
      await judgeFrameAgainstPhoto(
        await png(64, 64),
        { photo: await png(64, 64), subject: null, product: "zobo" },
        { ask },
      ),
    ).toBe(false);
  });

  it("has no verdict when the judge throws, so the clip is never a pass", async () => {
    const ask: FidelityAsk = async () => {
      throw new Error("529 overloaded");
    };
    expect(
      await judgeFrameAgainstPhoto(
        await png(64, 64),
        { photo: await png(64, 64), subject: null, product: "zobo" },
        { ask },
      ),
    ).toBeNull();
  });

  it("has no verdict for a frame that is not an image", async () => {
    const { ask, calls } = recordingAsk(same);
    expect(
      await judgeFrameAgainstPhoto(
        new Uint8Array([1, 2, 3]),
        { photo: await png(64, 64), subject: null, product: "zobo" },
        { ask },
      ),
    ).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
