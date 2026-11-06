import { describe, expect, it } from "vitest";
import type { VideoProbe } from "@/lib/video/contract";
import {
  moovPrecedesMdat,
  parseBoxHeader,
  probeFromFfprobe,
  probeProblems,
} from "./probe";

const GOOD: VideoProbe = {
  durationS: 8,
  width: 1080,
  height: 1920,
  videoCodec: "h264",
  pixFmt: "yuv420p",
  hasAudio: true,
  audioCodec: "aac",
  audioDurationS: 8,
  faststart: true,
};
const EXPECT = { width: 1080, height: 1920, durationS: 8, audio: true };

describe("probeFromFfprobe", () => {
  it("reads the video and audio streams", () => {
    expect(
      probeFromFfprobe(
        {
          format: { duration: "8.021333" },
          streams: [
            {
              codec_type: "video",
              codec_name: "h264",
              pix_fmt: "yuv420p",
              width: 1080,
              height: 1920,
            },
            { codec_type: "audio", codec_name: "aac", duration: "8.000000" },
          ],
        },
        true,
      ),
    ).toEqual({ ...GOOD, durationS: 8.021333 });
  });

  it("reports a silent file as having no audio, not a broken one", () => {
    const probe = probeFromFfprobe(
      {
        format: { duration: "8" },
        streams: [{ codec_type: "video", codec_name: "h264" }],
      },
      true,
    );
    expect(probe.hasAudio).toBe(false);
    expect(probe.audioCodec).toBeNull();
    expect(probe.audioDurationS).toBeNull();
  });
});

describe("probeProblems", () => {
  it("passes a file that meets H4 and H5", () => {
    expect(probeProblems(GOOD, EXPECT)).toEqual([]);
  });

  it("allows 0.25s either way and no more", () => {
    expect(probeProblems({ ...GOOD, durationS: 8.25 }, EXPECT)).toEqual([]);
    expect(probeProblems({ ...GOOD, durationS: 8.3 }, EXPECT)).toEqual([
      "duration is 8.3s, not 8s ±0.25s",
    ]);
  });

  it.each([
    [{ videoCodec: "hevc" }, /not h264/],
    [{ pixFmt: "yuv444p" }, /not yuv420p/],
    [{ width: 720, height: 1280 }, /720x1280, not 1080x1920/],
    [{ faststart: false }, /moov/],
    [
      { hasAudio: false, audioCodec: null, audioDurationS: null },
      /audio was lost/,
    ],
    [{ audioCodec: "opus" }, /not aac/],
    [{ audioDurationS: 6.1 }, /audio runs 6.1s/],
  ] as const)("refuses %o", (change, message) => {
    expect(probeProblems({ ...GOOD, ...change }, EXPECT).join("; ")).toMatch(
      message,
    );
  });

  it("refuses an audio stream on a clip that had none", () => {
    expect(probeProblems(GOOD, { ...EXPECT, audio: false })).toEqual([
      "a silent clip came out with an audio stream",
    ]);
  });
});

function box(size: number, type: string): Uint8Array {
  const bytes = new Uint8Array(16);
  new DataView(bytes.buffer).setUint32(0, size);
  bytes.set(
    [...type].map((c) => c.charCodeAt(0)),
    4,
  );
  return bytes;
}

describe("faststart", () => {
  const layout = (boxes: [number, string][]) => {
    const at = new Map<number, Uint8Array>();
    let offset = 0;
    for (const [size, type] of boxes) {
      at.set(offset, box(size, type));
      offset += size;
    }
    const read = (o: number) => {
      const bytes = at.get(o);
      return bytes ? parseBoxHeader(bytes, o, offset) : null;
    };
    return moovPrecedesMdat(read, offset);
  };

  it("is true when moov comes before mdat", () => {
    expect(
      layout([
        [32, "ftyp"],
        [5000, "moov"],
        [900000, "mdat"],
      ]),
    ).toBe(true);
  });

  it("is false for ffmpeg's default order", () => {
    expect(
      layout([
        [32, "ftyp"],
        [8, "free"],
        [900000, "mdat"],
        [5000, "moov"],
      ]),
    ).toBe(false);
  });

  it("reads a 64-bit box size", () => {
    const bytes = box(1, "mdat");
    new DataView(bytes.buffer).setBigUint64(8, BigInt(2 ** 33));
    expect(parseBoxHeader(bytes, 0, 2 ** 34)).toEqual({
      size: 2 ** 33,
      type: "mdat",
    });
  });

  it("does not loop on a zero-length box", () => {
    expect(moovPrecedesMdat(() => ({ size: 0, type: "free" }), 100)).toBe(
      false,
    );
  });
});
