import { describe, expect, it } from "vitest";
import { VIDEO_DIMENSIONS, VIDEO_LIMITS } from "@/lib/video/contract";
import {
  buildSlideshowArgs,
  dipColour,
  EASE_ALPHA,
  holdsForRoles,
  slideshowTimeline,
} from "./args";

describe("slideshowTimeline", () => {
  it("gives every frame its whole hold, with a transition between", () => {
    expect(slideshowTimeline([3, 2.5, 3], 0.6)).toEqual({
      startsS: [0, 3.3, 6.4],
      spansS: [3.3, 3.1, 3.3],
      dipS: 0.3,
      totalS: 9.7,
    });
  });

  /* Integration round 1 B3: a cross-dissolve laid the outgoing headline
     over the incoming one. Each frame now ends exactly where the next
     begins, so no two are ever on screen together. */
  it("never overlaps two frames", () => {
    const holds = [3, 2.5, 2.5, 2.5, 3];
    const { startsS, spansS } = slideshowTimeline(holds, 0.6);
    for (let i = 0; i < holds.length - 1; i += 1) {
      expect(startsS[i] + spansS[i]).toBeCloseTo(startsS[i + 1], 9);
    }
  });

  it("is one hold for a single frame", () => {
    expect(slideshowTimeline([3], 0.6)).toEqual({
      startsS: [0],
      spansS: [3],
      dipS: 0.3,
      totalS: 3,
    });
  });
});

describe("dipColour", () => {
  const image = (
    width: number,
    height: number,
    at: (x: number, y: number) => number[],
  ) => {
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1)
        pixels.set([...at(x, y), 255], (y * width + x) * 4);
    return { width, height, pixels };
  };

  it("is the frame's background, read off its edge", () => {
    expect(dipColour(image(40, 50, () => [0x3b, 0x1f, 0x2b]))).toBe("0x3b1f2b");
  });

  it("is not tinted by a logo or photo touching one edge", () => {
    const framed = image(200, 250, (x, y) =>
      y < 20 && x > 60 && x < 140 ? [255, 255, 255] : [0xf3, 0xef, 0xe6],
    );
    expect(dipColour(framed)).toBe("0xf3efe6");
  });

  it("falls back to black for an empty image", () => {
    expect(dipColour({ width: 0, height: 0, pixels: new Uint8Array() })).toBe(
      "0x000000",
    );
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
    background: "0xf3efe6",
  });
  const graph = args[args.indexOf("-filter_complex") + 1];

  it("matches the 4:5 command line", () => {
    expect(args).toMatchSnapshot();
  });

  it("keeps the set's 4:5 size, fits frames whole, and dips through the set's background", () => {
    expect(args).toContain(
      "color=c=0xf3efe6:size=1080x1350:rate=30:duration=9.7",
    );
    expect(graph).toContain("force_original_aspect_ratio=decrease");
    expect(graph).not.toContain("force_original_aspect_ratio=increase");
    expect(graph).toContain("color=0xf3efe6,setsar=1");
  });

  it("fades each frame down before the next fades up, eased, the hook fully in", () => {
    expect(graph.split(EASE_ALPHA)).toHaveLength(4);
    expect(graph).toMatch(
      /\[1:v\][^;]*fade=t=out:st=3:d=0\.3:alpha=1[^;]*setpts=PTS-STARTPTS\+0\/TB\[frame1\]/,
    );
    expect(graph).not.toMatch(/\[1:v\][^;]*fade=t=in/);
    expect(graph).toMatch(
      /\[2:v\][^;]*fade=t=in:st=0:d=0\.3:alpha=1,fade=t=out:st=2\.8:d=0\.3:alpha=1[^;]*setpts=PTS-STARTPTS\+3\.3\/TB\[frame2\]/,
    );
    expect(graph).not.toMatch(/\[3:v\][^;]*fade=t=out/);
    expect(graph).toContain("setpts=PTS-STARTPTS+6.4/TB[frame3]");
    expect(graph).not.toContain("xfade");
  });

  it("is a plain cut with no transition", () => {
    const cut = buildSlideshowArgs({
      frames,
      crossfadeS: 0,
      output: VIDEO_DIMENSIONS["4:5"],
      outPath: "/w/video.mp4",
    });
    const g = cut[cut.indexOf("-filter_complex") + 1];
    expect(g).not.toContain("fade=");
    expect(cut).toContain(
      "color=c=0x000000:size=1080x1350:rate=30:duration=8.5",
    );
  });

  it("writes H.264 yuv420p with no audio stream", () => {
    expect(args).toContain("-an");
    expect(args[args.indexOf("-pix_fmt") + 1]).toBe("yuv420p");
    expect(args[args.lastIndexOf("-t") + 1]).toBe("9.7");
  });
});
