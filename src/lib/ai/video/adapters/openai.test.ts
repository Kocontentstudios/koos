// @vitest-environment node
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import {
  json,
  mp4,
  mp4Bytes,
  redirect,
  scriptedFetch,
  timeoutError,
} from "../test-fetch";
import type { VideoOperation, VideoSubmitInput } from "../types";
import {
  createOpenAiVideoAdapter,
  fitReferenceImage,
  OPENAI_VIDEO_DEFAULT_MODEL,
  soraPricing,
} from "./openai";

const KEY = "sk-test";
const BASE = "https://api.openai.com/v1";

let photo: Uint8Array;

beforeAll(async () => {
  photo = new Uint8Array(
    await sharp({
      create: { width: 800, height: 600, channels: 3, background: "#c33" },
    })
      .png()
      .toBuffer(),
  );
});

function input(overrides: Partial<VideoSubmitInput> = {}): VideoSubmitInput {
  return {
    prompt: "The sneaker turns slowly on a plinth.",
    negativePrompt: "text, logos",
    aspect: "9:16",
    durationS: 8,
    image: { bytes: photo, contentType: "image/png" },
    audio: true,
    ...overrides,
  };
}

function sora(...replies: Parameters<typeof scriptedFetch>) {
  const script = scriptedFetch(...replies);
  const adapter = createOpenAiVideoAdapter({
    env: { OPENAI_API_KEY: KEY },
    fetch: script.fetch,
  });
  return { adapter, calls: script.calls };
}

const OP: VideoOperation = {
  operationId: "video_123",
  provider: "openai",
  model: OPENAI_VIDEO_DEFAULT_MODEL,
  submittedAt: "2026-11-03T10:00:00.000Z",
};

describe("openai (Sora) adapter", () => {
  it("describes the model it drives", () => {
    const { adapter } = sora();
    expect(adapter).toMatchObject({
      id: "openai",
      model: "sora-2",
      aspects: ["9:16", "16:9"],
      durations: [4, 8, 12, 16, 20],
      supportsAudio: true,
      supportsImageInput: true,
    });
    expect(soraPricing("sora-2-pro").perSecondUsd).toBe(0.3);
    const pro = createOpenAiVideoAdapter({
      env: { OPENAI_API_KEY: KEY, AI_VIDEO_OPENAI_MODEL: "sora-2-pro" },
    });
    expect(pro.model).toBe("sora-2-pro");
  });

  it("submits with the photo fitted to the clip size", async () => {
    const { adapter, calls } = sora(
      json({ id: "video_123", status: "queued" }),
    );
    const result = await adapter.submit(input());
    expect(result).toMatchObject({
      ok: true,
      operation: {
        operationId: "video_123",
        provider: "openai",
        model: "sora-2",
      },
    });
    expect(calls[0].url).toBe(`${BASE}/videos`);
    expect(calls[0].header("Authorization")).toBe(`Bearer ${KEY}`);
    const body = calls[0].json() as {
      seconds: string;
      size: string;
      prompt: string;
      input_reference: { image_url: string };
    };
    expect(body.seconds).toBe("8");
    expect(body.size).toBe("720x1280");
    expect(body.prompt).toContain("Do not show: text, logos");
    expect(body.input_reference.image_url).toMatch(/^data:image\/jpeg;base64,/);
    const sent = Buffer.from(
      body.input_reference.image_url.split(",")[1],
      "base64",
    );
    const meta = await sharp(sent).metadata();
    expect([meta.width, meta.height]).toEqual([720, 1280]);
  });

  it("fits a landscape reference to 1280x720", async () => {
    const fitted = await fitReferenceImage(
      { bytes: photo, contentType: "image/png" },
      "1280x720",
    );
    const meta = await sharp(fitted.bytes).metadata();
    expect([meta.width, meta.height]).toEqual([1280, 720]);
  });

  it("maps an undecodable photo to invalid without calling the provider", async () => {
    const { adapter, calls } = sora();
    const result = await adapter.submit(
      input({
        image: { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" },
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "invalid" });
    expect(calls).toHaveLength(0);
  });

  it("polls pending with progress", async () => {
    const { adapter, calls } = sora(
      json({ id: "video_123", status: "in_progress", progress: 40 }),
    );
    expect(await adapter.poll(OP)).toEqual({
      status: "pending",
      progress: 0.4,
    });
    expect(calls[0].url).toBe(`${BASE}/videos/video_123`);
  });

  it("downloads the content when completed", async () => {
    const { adapter, calls } = sora(
      json({ id: "video_123", status: "completed" }),
      mp4(),
    );
    const result = await adapter.poll(OP);
    expect(result).toMatchObject({
      status: "done",
      contentType: "video/mp4",
      hasAudio: true,
    });
    expect(result.status === "done" && Array.from(result.bytes ?? [])).toEqual(
      Array.from(mp4Bytes()),
    );
    expect(calls[1].url).toBe(`${BASE}/videos/video_123/content`);
    expect(calls[1].header("Authorization")).toBe(`Bearer ${KEY}`);
  });

  it("maps a moderation failure to refused", async () => {
    const { adapter } = sora(
      json({
        status: "failed",
        error: {
          code: "moderation_blocked",
          message: "Your request was blocked by our moderation system.",
        },
      }),
    );
    expect(await adapter.poll(OP)).toMatchObject({
      status: "failed",
      reason: "refused",
    });
  });

  it("maps an unexplained failure to transient", async () => {
    const { adapter } = sora(
      json({
        status: "failed",
        error: { code: "internal_error", message: "oops" },
      }),
    );
    expect(await adapter.poll(OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it.each([429, 500, 502])("maps HTTP %i to transient", async (status) => {
    const { adapter } = sora(json({ error: { message: "x" } }, status));
    expect(await adapter.submit(input({ image: undefined }))).toMatchObject({
      ok: false,
      reason: "transient",
    });
  });

  it("maps a 400 content-policy rejection on submit to refused", async () => {
    const { adapter } = sora(
      json(
        { error: { message: "This request violates our content policy." } },
        400,
      ),
    );
    expect(await adapter.submit(input({ image: undefined }))).toMatchObject({
      ok: false,
      reason: "refused",
    });
  });

  it("maps timeouts to transient", async () => {
    const { adapter } = sora(timeoutError(), timeoutError());
    expect(await adapter.submit(input({ image: undefined }))).toMatchObject({
      ok: false,
      reason: "transient",
    });
    expect(await adapter.poll(OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("fails transient without a key and never calls out", async () => {
    const script = scriptedFetch();
    const adapter = createOpenAiVideoAdapter({ env: {}, fetch: script.fetch });
    expect(await adapter.submit(input())).toMatchObject({
      ok: false,
      reason: "transient",
    });
    expect(script.calls).toHaveLength(0);
  });

  it("fails an undocumented status instead of leaving it pending to the ceiling", async () => {
    const { adapter } = sora(json({ id: "video_123", status: "paused" }));
    expect(await adapter.poll(OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("keeps queued as pending", async () => {
    const { adapter } = sora(json({ id: "video_123", status: "queued" }));
    expect(await adapter.poll(OP)).toEqual({ status: "pending" });
  });

  it("follows a CDN redirect for the content without sending the key there", async () => {
    const cdn = "https://videos.openai-cdn.example/clip.mp4";
    const { adapter, calls } = sora(
      json({ id: "video_123", status: "completed" }),
      redirect(cdn),
      mp4(mp4Bytes(), "application/octet-stream"),
    );
    expect(await adapter.poll(OP)).toMatchObject({
      status: "done",
      contentType: "video/mp4",
    });
    expect(calls[2].url).toBe(cdn);
    expect(calls[2].header("Authorization")).toBeUndefined();
  });

  it("rejects a content body that is not a video", async () => {
    const { adapter } = sora(
      json({ id: "video_123", status: "completed" }),
      json({ object: "video", id: "video_123" }),
    );
    expect(await adapter.poll(OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("maps OpenAI's verbatim moderation body to refused and a size mismatch to ours", async () => {
    const moderation = sora(
      json(
        {
          error: {
            message:
              "Your request was blocked by our moderation system. Please modify your prompt and try again.",
            type: "invalid_request_error",
            param: null,
            code: "moderation_blocked",
          },
        },
        400,
      ),
    );
    expect(await moderation.adapter.submit(input())).toMatchObject({
      ok: false,
      reason: "refused",
    });
    const size = sora(
      json(
        {
          error: {
            message: "Inpaint image must match the requested width and height",
            type: "invalid_request_error",
            param: "input_reference",
            code: null,
          },
        },
        400,
      ),
    );
    expect(await size.adapter.submit(input())).toMatchObject({
      ok: false,
      reason: "transient",
    });
  });

  it("treats a whitespace-only key as missing and never calls out", async () => {
    const script = scriptedFetch();
    const adapter = createOpenAiVideoAdapter({
      env: { OPENAI_API_KEY: "   " },
      fetch: script.fetch,
    });
    expect(await adapter.submit(input())).toMatchObject({
      ok: false,
      reason: "transient",
    });
    expect(script.calls).toHaveLength(0);
  });

  it("flattens a transparent photo onto white, not black", async () => {
    const product = await sharp({
      create: { width: 100, height: 100, channels: 4, background: "#33c" },
    })
      .png()
      .toBuffer();
    const cutout = await sharp({
      create: {
        width: 400,
        height: 400,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([{ input: product, left: 150, top: 150 }])
      .png()
      .toBuffer();
    const fitted = await fitReferenceImage(
      { bytes: new Uint8Array(cutout), contentType: "image/png" },
      "720x1280",
    );
    const { data } = await sharp(fitted.bytes).raw().toBuffer({
      resolveWithObject: true,
    });
    expect(data[0]).toBeGreaterThan(240);
  });
});
