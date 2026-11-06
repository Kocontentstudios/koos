import { describe, expect, it } from "vitest";
import { VIDEO_DIMENSIONS, VIDEO_LIMITS } from "@/lib/video/contract";
import {
  buildSlideshowArgs,
  EASE_ALPHA,
  holdsForRoles,
  slideshowTimeline,
} from "./args";

describe("slideshowTimeline", () => {
  it("gives every frame its whole hold, with fades between", () => {
    expect(slideshowTimeline([3, 2.5, 3], 0.6)).toEqual({
      startsS: [0, 3, 6.1],
      spansS: [3.6, 3.7, 3.6],
      totalS: 9.7,
    });
  });

  it("lets each frame's input outlast the fade under the next one", () => {
    const holds = [3, 2.5, 2.5, 2.5, 3];
    const { startsS, spansS } = slideshowTimeline(holds, 0.6);
    for (let i = 0; i < holds.length - 1; i += 1) {
      expect(startsS[i] + spansS[i]).toBeCloseTo(startsS[i + 1] + 0.6);
    }
  });

  it("is one hold for a single frame", () => {
    expect(slideshowTimeline([3], 0.6)).toEqual({
      startsS: [0],
      spansS: [3],
      totalS: 3,
    });
  });
});

describe("holdsForRoles", () => {
  it("holds the hook and the CTA longer than the body", () => {
    expect(holdsForRoles(["hook", "body", "body", "cta"])).toEqual([
      VIDEO_LIMITS.slideshowHoldS.hook,
      2.5,
      2.5,
      VIDEO_LIMITS.slideshowHoldS.cta,
    ]);
    expect(VIDEO_LIMITS.slideshowHoldS.hook).toBeGreaterThan(2.5);
  });
});

describe("buildSlideshowArgs", () => {
  const frames = [
    { path: "/w/1.png", holdS: 3 },
    { path: "/w/2.png", holdS: 2.5 },
    { path: "/w/3.png", holdS: 3 },
  ];
  const args = buildSlideshowArgs({
    frames,
    crossfadeS: 0.6,
    output: VIDEO_DIMENSIONS["4:5"],
    outPath: "/w/video.mp4",
  });

  it("matches the 4:5 command line", () => {
    expect(args).toMatchSnapshot();
  });

  it("keeps the set's 4:5 size and fits frames whole", () => {
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(args).toContain("color=c=black:size=1080x1350:rate=30:duration=9.7");
    expect(graph).toContain("force_original_aspect_ratio=decrease");
    expect(graph).not.toContain("force_original_aspect_ratio=increase");
  });

  it("eases every crossfade, and starts the hook fully in", () => {
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph.split(EASE_ALPHA)).toHaveLength(3);
    expect(graph).toMatch(/\[1:v\][^;]*setpts=PTS-STARTPTS\+0\/TB\[frame1\]/);
    expect(graph).not.toMatch(/\[1:v\][^;]*fade=/);
    expect(graph).toContain("setpts=PTS-STARTPTS+3/TB[frame2]");
    expect(graph).toContain("setpts=PTS-STARTPTS+6.1/TB[frame3]");
  });

  it("writes H.264 yuv420p with no audio stream", () => {
    expect(args).toContain("-an");
    expect(args[args.indexOf("-pix_fmt") + 1]).toBe("yuv420p");
    expect(args[args.lastIndexOf("-t") + 1]).toBe("9.7");
  });
});
