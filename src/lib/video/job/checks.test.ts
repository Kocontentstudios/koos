import { describe, expect, it } from "vitest";
import { VIDEO_LIMITS } from "@/lib/video/contract";
import {
  FIDELITY_SAMPLE_TIMES_S,
  fidelityFrom,
  fidelitySampleTimes,
  isVideoKeyFor,
  pickVideoAdapter,
  probeProblems,
  subjectInClip,
  videoObjectKey,
} from "./checks";
import { BRAND_ID, fakeAdapter, probe, VIDEO_ID } from "./testing";

describe("pickVideoAdapter", () => {
  const veo = fakeAdapter({ id: "google" });
  const sora = fakeAdapter({ id: "openai", durations: [4, 8, 12] });

  it("takes the first configured adapter that can film the clip", () => {
    expect(
      pickVideoAdapter([veo, sora], {
        aspect: "9:16",
        durationS: 8,
        withImage: true,
      })?.id,
    ).toBe("google");
  });

  it("asks for 1:1 at its native 9:16", () => {
    const portraitOnly = fakeAdapter({ aspects: ["9:16"] });
    expect(
      pickVideoAdapter([portraitOnly], {
        aspect: "1:1",
        durationS: 8,
        withImage: false,
      }),
    ).toBe(portraitOnly);
  });

  it("passes over an adapter that cannot take the owner's photo", () => {
    const textOnly = fakeAdapter({ id: "google", supportsImageInput: false });
    expect(
      pickVideoAdapter([textOnly, sora], {
        aspect: "9:16",
        durationS: 8,
        withImage: true,
      })?.id,
    ).toBe("openai");
    expect(
      pickVideoAdapter([textOnly], {
        aspect: "9:16",
        durationS: 8,
        withImage: false,
      }),
    ).toBe(textOnly);
  });

  it("answers null when nothing fits", () => {
    expect(
      pickVideoAdapter([veo], {
        aspect: "16:9",
        durationS: 12,
        withImage: false,
      }),
    ).toBeNull();
    expect(
      pickVideoAdapter([], { aspect: "9:16", durationS: 8, withImage: false }),
    ).toBeNull();
  });
});

describe("video object keys", () => {
  it("lays objects out under videos/{brand}/{video}/", () => {
    expect(videoObjectKey(BRAND_ID, VIDEO_ID, "raw")).toBe(
      `videos/${BRAND_ID}/${VIDEO_ID}/raw.mp4`,
    );
    expect(videoObjectKey(BRAND_ID, VIDEO_ID, "poster")).toBe(
      `videos/${BRAND_ID}/${VIDEO_ID}/poster.jpg`,
    );
  });

  it("refuses ids that could carry a path", () => {
    expect(() => videoObjectKey("../x", VIDEO_ID, "raw")).toThrow();
    expect(() => videoObjectKey(BRAND_ID, "a/b", "video")).toThrow();
  });

  it("accepts only the exact keys minted for this brand and video", () => {
    const key = videoObjectKey(BRAND_ID, VIDEO_ID, "video");
    expect(isVideoKeyFor(key, BRAND_ID, VIDEO_ID)).toBe(true);
    expect(isVideoKeyFor(key, VIDEO_ID, BRAND_ID)).toBe(false);
    expect(
      isVideoKeyFor(
        `videos/${BRAND_ID}/${VIDEO_ID}/../x.mp4`,
        BRAND_ID,
        VIDEO_ID,
      ),
    ).toBe(false);
    expect(
      isVideoKeyFor(`generated/${BRAND_ID}/x.png`, BRAND_ID, VIDEO_ID),
    ).toBe(false);
    expect(isVideoKeyFor(null, BRAND_ID, VIDEO_ID)).toBe(false);
  });
});

describe("probeProblems (rubric H4/H5)", () => {
  const want = { aspect: "9:16" as const, durationS: 8, sourceHasAudio: true };

  it("passes a 1080x1920 H.264 yuv420p AAC faststart 8s file", () => {
    expect(probeProblems(probe("9:16"), want)).toEqual([]);
  });

  it("holds every dimension to the aspect", () => {
    expect(probeProblems(probe("1:1"), { ...want, aspect: "1:1" })).toEqual([]);
    expect(probeProblems(probe("16:9"), { ...want, aspect: "16:9" })).toEqual(
      [],
    );
    expect(probeProblems(probe("16:9"), want)).toHaveLength(1);
  });

  it("allows the stated duration tolerance and no more", () => {
    const tol = VIDEO_LIMITS.durationToleranceS;
    expect(
      probeProblems(
        probe("9:16", { durationS: 8 + tol, audioDurationS: 8 + tol }),
        want,
      ),
    ).toEqual([]);
    expect(
      probeProblems(
        probe("9:16", { durationS: 8 + tol + 0.01, audioDurationS: 8 + tol }),
        want,
      ),
    ).toEqual([`runs ${8 + tol + 0.01}s, not 8s`]);
  });

  it("refuses codecs, pixel formats and a moov at the end", () => {
    expect(
      probeProblems(
        probe("9:16", {
          videoCodec: "hevc",
          pixFmt: "yuv444p",
          faststart: false,
        }),
        want,
      ),
    ).toEqual(["video is hevc", "pixels are yuv444p", "is not faststart"]);
  });

  it("refuses an output that dropped the model's audio", () => {
    expect(
      probeProblems(
        probe("9:16", {
          hasAudio: false,
          audioCodec: null,
          audioDurationS: null,
        }),
        want,
      ),
    ).toEqual(["lost the clip's audio"]);
  });

  it("accepts a silent output of a silent clip, never a broken audio stream", () => {
    const silent = { ...want, sourceHasAudio: false };
    expect(
      probeProblems(
        probe("9:16", {
          hasAudio: false,
          audioCodec: null,
          audioDurationS: null,
        }),
        silent,
      ),
    ).toEqual([]);
    expect(
      probeProblems(
        probe("9:16", { audioCodec: "mp3", audioDurationS: 3 }),
        silent,
      ),
    ).toEqual(["audio is mp3", "audio runs 3s against 8s of video"]);
  });

  it("does not hold a slideshow to a fixed length", () => {
    expect(
      probeProblems(
        probe("4:5", {
          durationS: 13.4,
          hasAudio: false,
          audioCodec: null,
          audioDurationS: null,
        }),
        { aspect: "4:5", durationS: null, sourceHasAudio: false },
      ),
    ).toEqual([]);
  });
});

describe("fidelityFrom (rubric H7)", () => {
  it("passes only when every sampled frame shows the product", () => {
    expect(fidelityFrom([true, true, true, true, true])).toBe("pass");
  });

  it("labels one miss or one unanswered frame for a re-roll", () => {
    expect(fidelityFrom([true, false, true, true, true])).toBe("suspect");
    expect(fidelityFrom([true, null, true, true, true])).toBe("suspect");
    expect(fidelityFrom([null, null, null, null, null])).toBe("suspect");
  });

  it("refuses two or more misses", () => {
    expect(fidelityFrom([false, true, false, true, true])).toBe("refuse");
    expect(fidelityFrom([false, false, false, false, false])).toBe("refuse");
  });

  it("never passes a clip it could not sample", () => {
    expect(fidelityFrom([])).toBe("suspect");
  });

  it("samples the rubric's frames, inside a shorter clip", () => {
    expect(FIDELITY_SAMPLE_TIMES_S).toEqual([0.5, 2, 4, 6, 7.5]);
    expect(fidelitySampleTimes(8)).toEqual([0.5, 2, 4, 6, 7.5]);
    expect(fidelitySampleTimes(4)).toEqual([0.5, 2, 3.75, 3.75, 3.75]);
  });
});

describe("subjectInClip", () => {
  it("keeps a box where it is when the photo is the clip's shape", () => {
    const box = { x: 0.2, y: 0.3, w: 0.4, h: 0.5 };
    const mapped = subjectInClip(
      box,
      { width: 1080, height: 1920 },
      { width: 720, height: 1280 },
    );
    expect(mapped?.x).toBeCloseTo(0.2, 9);
    expect(mapped?.y).toBeCloseTo(0.3, 9);
    expect(mapped?.w).toBeCloseTo(0.4, 9);
    expect(mapped?.h).toBeCloseTo(0.5, 9);
  });

  it("moves and widens a square photo's box when it covers a 9:16 frame", () => {
    const mapped = subjectInClip(
      { x: 0.4, y: 0.1, w: 0.2, h: 0.8 },
      { width: 1000, height: 1000 },
      { width: 720, height: 1280 },
    );
    /* Scaled 1.28 to cover 1280 tall: 1280 wide, 280px cut each side. */
    expect(mapped?.x).toBeCloseTo((0.4 * 1280 - 280) / 720, 9);
    expect(mapped?.w).toBeCloseTo((0.2 * 1280) / 720, 9);
    expect(mapped?.y).toBeCloseTo(0.1, 9);
    expect(mapped?.h).toBeCloseTo(0.8, 9);
  });

  it("clips a box the cover cut, and drops one wholly outside", () => {
    const edge = subjectInClip(
      { x: 0, y: 0.4, w: 0.3, h: 0.2 },
      { width: 1000, height: 1000 },
      { width: 720, height: 1280 },
    );
    expect(edge?.x).toBe(0);
    expect(
      subjectInClip(
        { x: 0, y: 0.4, w: 0.1, h: 0.2 },
        { width: 1000, height: 1000 },
        { width: 720, height: 1280 },
      ),
    ).toBeNull();
    expect(
      subjectInClip(null, { width: 1, height: 1 }, { width: 1, height: 1 }),
    ).toBeNull();
  });
});
