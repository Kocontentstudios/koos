import { describe, expect, it } from "vitest";
import { OVERLAY_TIMINGS, VIDEO_DIMENSIONS } from "@/lib/video/contract";
import {
  baseVideoFilter,
  buildComposeArgs,
  buildPosterArgs,
  layerFilter,
  num,
} from "./args";
import { squareCrop } from "./crop";

const LAYERS = [
  { path: "/w/headline.png", window: OVERLAY_TIMINGS.headline },
  { path: "/w/logo.png", window: OVERLAY_TIMINGS.logo },
  { path: "/w/end.png", window: OVERLAY_TIMINGS["end-card"] },
];

const productArgs = (sourceHasAudio: boolean) =>
  buildComposeArgs({
    clipPath: "/w/raw.mp4",
    source: { width: 720, height: 1280 },
    crop: null,
    output: VIDEO_DIMENSIONS["9:16"],
    durationS: 8,
    sourceHasAudio,
    layers: LAYERS,
    outPath: "/w/video.mp4",
  });

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

describe("buildComposeArgs", () => {
  it("matches the 9:16 product command line", () => {
    expect(productArgs(true)).toMatchSnapshot();
  });

  it("matches the 1:1 command line, cropped around the product", () => {
    expect(
      buildComposeArgs({
        clipPath: "/w/raw.mp4",
        source: { width: 720, height: 1280 },
        crop: squareCrop({
          sourceWidth: 720,
          sourceHeight: 1280,
          subject: { x: 0.2, y: 0.4, w: 0.6, h: 0.3 },
        }),
        output: VIDEO_DIMENSIONS["1:1"],
        durationS: 8,
        sourceHasAudio: false,
        layers: LAYERS,
        outPath: "/w/video.mp4",
      }),
    ).toMatchSnapshot();
  });

  it("encodes H.264 high in yuv420p with the moov atom first", () => {
    const args = productArgs(true);
    expect(flag(args, "-c:v")).toBe("libx264");
    expect(flag(args, "-pix_fmt")).toBe("yuv420p");
    expect(flag(args, "-profile:v")).toBe("high");
    expect(flag(args, "-movflags")).toBe("+faststart");
    expect(flag(args, "-t")).toBe("8");
    expect(args.at(-1)).toBe("/w/video.mp4");
  });

  it("keeps the model's audio as AAC, padded to the clip's length", () => {
    const args = productArgs(true);
    expect(flag(args, "-c:a")).toBe("aac");
    expect(args).toContain("[aout]");
    expect(flag(args, "-filter_complex")).toContain(
      "[0:a]aresample=48000,apad[aout]",
    );
    expect(args).not.toContain("-an");
  });

  it("writes no audio stream at all for a silent clip", () => {
    const args = productArgs(false);
    expect(args).toContain("-an");
    expect(args).not.toContain("-c:a");
    expect(flag(args, "-filter_complex")).not.toContain("[0:a]");
  });

  it("overlays each layer only inside its window, in order", () => {
    const graph = flag(productArgs(true), "-filter_complex") ?? "";
    expect(graph).toContain(
      "[base][layer1]overlay=0:0:eof_action=pass:enable='between(t,0,2.5)'[over1]",
    );
    expect(graph).toContain("enable='between(t,0,6)'[over2]");
    expect(graph).toContain("enable='between(t,6,8)'[over3]");
    expect(graph).toContain(";[over3]format=yuv420p[vout]");
  });

  it("feeds each layer as a looped still for the clip's length", () => {
    const args = productArgs(true);
    const inputs = args.flatMap((arg, i) =>
      arg === "-i" ? [args[i + 1]] : [],
    );
    expect(inputs).toEqual([
      "/w/raw.mp4",
      "/w/headline.png",
      "/w/logo.png",
      "/w/end.png",
    ]);
    expect(args.filter((arg) => arg === "-loop")).toHaveLength(3);
  });
});

describe("layerFilter", () => {
  it("fades in from the start and out to the end", () => {
    expect(layerFilter(1, OVERLAY_TIMINGS.headline)).toBe(
      "[1:v]format=rgba,fade=t=in:st=0:d=0.3:alpha=1,fade=t=out:st=2.1:d=0.4:alpha=1[layer1]",
    );
  });

  it("drops a zero fade rather than asking ffmpeg for a 0s ramp", () => {
    expect(layerFilter(3, OVERLAY_TIMINGS["end-card"])).toBe(
      "[3:v]format=rgba,fade=t=in:st=6:d=0.5:alpha=1[layer3]",
    );
  });
});

describe("baseVideoFilter", () => {
  const source = { width: 720, height: 1280 };
  const output = VIDEO_DIMENSIONS["1:1"];

  it("crops inside the frame with a plain crop", () => {
    const [filter] = baseVideoFilter({
      source,
      crop: { x: 0, y: 280, width: 720, height: 720 },
      output,
      durationS: 8,
    });
    expect(filter).toMatch(/^\[0:v\]crop=720:720:0:280,scale=1080:1080/);
  });

  it("fills a square wider than the frame with a blurred copy, never cutting", () => {
    const filters = baseVideoFilter({
      source,
      crop: { x: -100, y: 200, width: 920, height: 920 },
      output,
      durationS: 8,
    });
    expect(filters[0]).toBe("[0:v]split=2[cropbg][cropfg]");
    expect(filters[2]).toBe("[cropfg]crop=720:920:0:200[cropin]");
    expect(filters[3]).toBe("[cropblur][cropin]overlay=100:0[cropsq]");
  });

  it("covers the output exactly when the clip's shape is a little off", () => {
    const [filter] = baseVideoFilter({
      source: { width: 704, height: 1280 },
      crop: null,
      output: VIDEO_DIMENSIONS["9:16"],
      durationS: 8,
    });
    expect(filter).toContain(
      "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920",
    );
    expect(filter).toContain("tpad=stop_mode=clone:stop_duration=8");
  });
});

describe("buildPosterArgs", () => {
  it("takes one frame of the finished video", () => {
    expect(
      buildPosterArgs({ videoPath: "/w/v.mp4", atS: 1.2, outPath: "/w/p.jpg" }),
    ).toMatchSnapshot();
  });
});

describe("num", () => {
  it("never writes float noise or an exponent into a filter", () => {
    expect(num(0.1 + 0.2)).toBe("0.3");
    expect(num(2.5 - 0.4)).toBe("2.1");
    expect(num(1e-7)).toBe("0");
  });
});
