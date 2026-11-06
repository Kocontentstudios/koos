// @vitest-environment node
import { describe, expect, it } from "vitest";
import { clipContentType, looksLikeMp4, mp4HasAudioTrack } from "./media";
import { mp4Bytes } from "./test-fetch";

function withLargeSizeMdat(clip: Uint8Array): Uint8Array {
  const mdat = new Uint8Array(28);
  const view = new DataView(mdat.buffer);
  view.setUint32(0, 1);
  mdat.set(new TextEncoder().encode("mdat"), 4);
  view.setBigUint64(8, BigInt(28));
  mdat.set(new TextEncoder().encode("hdlrxxxxsoun"), 16);
  const ftypEnd = new DataView(clip.buffer).getUint32(0);
  return Uint8Array.from([
    ...clip.subarray(0, ftypEnd),
    ...mdat,
    ...clip.subarray(ftypEnd),
  ]);
}

describe("mp4 audio sniff", () => {
  it("finds a sound track", () => {
    expect(mp4HasAudioTrack(mp4Bytes())).toBe(true);
  });

  it("reports a video-only clip as silent", () => {
    expect(mp4HasAudioTrack(mp4Bytes({ audio: false }))).toBe(false);
  });

  it("walks past a 64-bit mdat and ignores look-alike bytes inside it", () => {
    expect(
      mp4HasAudioTrack(withLargeSizeMdat(mp4Bytes({ audio: false }))),
    ).toBe(false);
    expect(mp4HasAudioTrack(withLargeSizeMdat(mp4Bytes()))).toBe(true);
  });

  it("never throws on garbage or truncated input", () => {
    expect(mp4HasAudioTrack(new Uint8Array([0, 1, 2]))).toBe(false);
    expect(mp4HasAudioTrack(mp4Bytes().subarray(0, 30))).toBe(false);
    expect(mp4HasAudioTrack(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      false,
    );
  });
});

describe("clip content type", () => {
  it("accepts video types and an octet-stream that is an mp4", () => {
    expect(clipContentType("video/mp4; codecs=avc1", new Uint8Array())).toBe(
      "video/mp4",
    );
    expect(clipContentType("application/octet-stream", mp4Bytes())).toBe(
      "video/mp4",
    );
    expect(clipContentType(undefined, mp4Bytes())).toBe("video/mp4");
    expect(looksLikeMp4(mp4Bytes())).toBe(true);
  });

  it("rejects JSON, HTML and an untyped non-mp4 body", () => {
    expect(clipContentType("application/json", mp4Bytes())).toBeNull();
    expect(clipContentType("text/html", new Uint8Array([60]))).toBeNull();
    expect(clipContentType(null, new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
