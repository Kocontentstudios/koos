import { describe, expect, it } from "vitest";
import { VIDEO_FAILURE_COPY } from "@/lib/video/contract";
import { videoFileName } from "./file-name";
import { serializeVideo, VIDEO_URL_TTL_S } from "./serialize";
import { BRAND_ID, PLAN, VIDEO_ID, videoRow } from "./testing";

const sign = async (key: string, ttl: number) =>
  `https://signed.example/${key}?ttl=${ttl}`;

describe("serializeVideo", () => {
  it("signs a finished video's own keys for this request", async () => {
    const video = await serializeVideo(
      videoRow({
        status: "succeeded",
        videoKey: `videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`,
        posterKey: `videos/${BRAND_ID}/${VIDEO_ID}/poster.jpg`,
        hasAudio: true,
        spec: { kind: "product", plan: PLAN, crop: null, fidelity: "pass" },
      }),
      sign,
    );
    expect(video.url).toBe(
      `https://signed.example/videos/${BRAND_ID}/${VIDEO_ID}/video.mp4?ttl=${VIDEO_URL_TTL_S}`,
    );
    expect(video.posterUrl).toContain("poster.jpg");
    expect(video.downloadUrl).toBe(
      `/api/video/generations/${VIDEO_ID}/download`,
    );
    expect(video.headline).toBe(PLAN.headline);
    expect(video.fidelity).toBe("pass");
    expect(video.watermark).toBe("SynthID");
    expect(video.error).toBeNull();
  });

  it("names the job only while the row is pending", async () => {
    const job = "00000000-0000-4000-8000-0000000000aa";
    const pending = await serializeVideo(
      videoRow({ status: "pending" }),
      sign,
      job,
    );
    expect(pending.jobId).toBe(job);
    const done = await serializeVideo(
      videoRow({ status: "succeeded" }),
      sign,
      job,
    );
    expect(done.jobId).toBeNull();
    expect(
      (await serializeVideo(videoRow({ status: "pending" }), sign)).jobId,
    ).toBeNull();
  });

  it("signs nothing until the video succeeds", async () => {
    const video = await serializeVideo(
      videoRow({ videoKey: `videos/${BRAND_ID}/${VIDEO_ID}/video.mp4` }),
      sign,
    );
    expect(video.url).toBeNull();
    expect(video.downloadUrl).toBeNull();
  });

  it("never signs a key another video or brand owns", async () => {
    const video = await serializeVideo(
      videoRow({
        status: "succeeded",
        videoKey: `videos/${BRAND_ID}/00000000-0000-4000-8000-000000000000/video.mp4`,
      }),
      sign,
    );
    expect(video.url).toBeNull();
  });

  it("shows only the contract's failure copy", async () => {
    const own = await serializeVideo(
      videoRow({ status: "failed", error: VIDEO_FAILURE_COPY.refused }),
      sign,
    );
    expect(own.error).toBe(VIDEO_FAILURE_COPY.refused);
    const raw = await serializeVideo(
      videoRow({ status: "failed", error: "Error 400: INVALID_ARGUMENT" }),
      sign,
    );
    expect(raw.error).toBe(VIDEO_FAILURE_COPY.transient);
  });

  it("answers a URL it cannot sign with null, not an error", async () => {
    const video = await serializeVideo(
      videoRow({
        status: "succeeded",
        videoKey: `videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`,
      }),
      async () => {
        throw new Error("R2 down");
      },
    );
    expect(video.url).toBeNull();
  });
});

describe("videoFileName", () => {
  it("names the brand, the kind, the shape and the id", () => {
    expect(
      videoFileName({
        brandName: "Zobo Republic",
        kind: "product",
        aspect: "9:16",
        id: VIDEO_ID,
      }),
    ).toBe(`zobo-republic-video-9x16-${VIDEO_ID.slice(0, 8)}.mp4`);
    expect(
      videoFileName({
        brandName: "Café Ñandú!",
        kind: "slideshow",
        aspect: "4:5",
        id: VIDEO_ID,
      }),
    ).toBe(`cafe-nandu-slideshow-4x5-${VIDEO_ID.slice(0, 8)}.mp4`);
    expect(
      videoFileName({
        brandName: "日本",
        kind: "product",
        aspect: "1:1",
        id: VIDEO_ID,
      }),
    ).toMatch(/^ko-video-1x1-/);
  });
});
