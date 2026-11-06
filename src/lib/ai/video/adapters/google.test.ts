// @vitest-environment node
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { STILL_LONG_EDGE_PX } from "../media";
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
  createGoogleVideoAdapter,
  GOOGLE_VIDEO_DEFAULT_MODEL,
  googleVideoPricing,
} from "./google";
import { INTERACTIONS_API_REVISION, omniPrompt } from "./google-omni";

const KEY = "test-google-key";
const BASE = "https://generativelanguage.googleapis.com/v1beta";

let INPUT: VideoSubmitInput;

/** A 4000x3000 PNG, the size of a phone photo, transparent around an
 *  opaque product, the way a cutout is. */
beforeAll(async () => {
  const product = await sharp({
    create: { width: 1600, height: 1600, channels: 4, background: "#c33" },
  })
    .png()
    .toBuffer();
  const photo = await sharp({
    create: {
      width: 4000,
      height: 3000,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: product, left: 1200, top: 700 }])
    .png()
    .toBuffer();
  INPUT = {
    prompt: "Slow push-in on the bottle as light sweeps across it.",
    negativePrompt: "text, logos, watermarks",
    aspect: "9:16",
    durationS: 8,
    image: { bytes: new Uint8Array(photo), contentType: "image/png" },
    audio: true,
  };
});

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/** Verbatim shapes of the errors Google's API front end returns. */
const GOOGLE_UNKNOWN_FIELD = {
  error: {
    code: 400,
    message:
      "Invalid JSON payload received. Unknown name \"duration\" at 'response_format': Cannot find field.",
    status: "INVALID_ARGUMENT",
    details: [
      {
        "@type": "type.googleapis.com/google.rpc.BadRequest",
        fieldViolations: [
          {
            field: "response_format",
            description:
              "Invalid JSON payload received. Unknown name \"duration\" at 'response_format': Cannot find field.",
          },
        ],
      },
    ],
  },
};

function omni(...replies: Parameters<typeof scriptedFetch>) {
  const script = scriptedFetch(...replies);
  const adapter = createGoogleVideoAdapter({
    env: { GOOGLE_GENERATIVE_AI_API_KEY: KEY },
    fetch: script.fetch,
  });
  return { adapter, calls: script.calls };
}

function veo(...replies: Parameters<typeof scriptedFetch>) {
  const script = scriptedFetch(...replies);
  const adapter = createGoogleVideoAdapter({
    env: {
      GOOGLE_GENERATIVE_AI_API_KEY: KEY,
      AI_VIDEO_GOOGLE_MODEL: "veo-3.1-generate-preview",
    },
    fetch: script.fetch,
  });
  return { adapter, calls: script.calls };
}

const OMNI_OP: VideoOperation = {
  operationId: "v1_abc",
  provider: "google",
  model: GOOGLE_VIDEO_DEFAULT_MODEL,
  submittedAt: "2026-11-03T10:00:00.000Z",
};

const VEO_OP: VideoOperation = {
  operationId: "models/veo-3.1-generate-preview/operations/op123",
  provider: "google",
  model: "veo-3.1-generate-preview",
  submittedAt: "2026-11-03T10:00:00.000Z",
};

describe("google adapter descriptor", () => {
  it("defaults to Gemini Omni Flash, the only video model the key lists", () => {
    const { adapter } = omni();
    expect(adapter.model).toBe("gemini-omni-1.1-flash");
    expect(adapter.id).toBe("google");
    expect(adapter.aspects).toEqual(["9:16", "16:9"]);
    expect(adapter.durations).toContain(8);
    expect(adapter.supportsAudio).toBe(true);
    expect(adapter.supportsImageInput).toBe(true);
    expect(adapter.watermark).toMatch(/SynthID/);
    expect(adapter.pricing.perSecondWithAudioUsd).toBe(0.1);
  });

  it("reads the model from AI_VIDEO_GOOGLE_MODEL", () => {
    const { adapter } = veo();
    expect(adapter.model).toBe("veo-3.1-generate-preview");
    expect(adapter.durations).toEqual([4, 6, 8]);
    expect(adapter.label).toBe("Veo");
  });

  it("prices Veo by family and marks Veo 2 silent", () => {
    expect(
      googleVideoPricing("veo-3.1-fast-generate-preview").perSecondUsd,
    ).toBe(0.15);
    expect(googleVideoPricing("veo-3.1-generate-preview").perSecondUsd).toBe(
      0.4,
    );
    const silent = createGoogleVideoAdapter({
      env: {
        GOOGLE_GENERATIVE_AI_API_KEY: KEY,
        AI_VIDEO_GOOGLE_MODEL: "veo-2.0-generate-001",
      },
    });
    expect(silent.supportsAudio).toBe(false);
  });
});

describe("google adapter, Omni (Interactions API)", () => {
  it("submits a background image-to-video interaction and parks its id", async () => {
    const { adapter, calls } = omni(
      json({ id: "v1_abc", status: "in_progress" }),
    );
    const result = await adapter.submit(INPUT);

    expect(result).toMatchObject({
      ok: true,
      operation: {
        operationId: "v1_abc",
        provider: "google",
        model: GOOGLE_VIDEO_DEFAULT_MODEL,
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/interactions`);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].header("x-goog-api-key")).toBe(KEY);
    expect(calls[0].header("Api-Revision")).toBe(INTERACTIONS_API_REVISION);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);

    const body = calls[0].json();
    expect(body).toMatchObject({
      model: GOOGLE_VIDEO_DEFAULT_MODEL,
      background: true,
      store: true,
      response_format: {
        type: "video",
        aspect_ratio: "9:16",
        resolution: "720p",
        duration: "8s",
        delivery: "inline",
      },
      generation_config: { video_config: { task: "image_to_video" } },
    });
    const parts = body.input as {
      type: string;
      data?: string;
      mime_type?: string;
      text?: string;
    }[];
    expect(parts[0]).toMatchObject({ type: "image", mime_type: "image/jpeg" });
    expect(parts[1].type).toBe("text");
    expect(parts[1].text).toMatch(/^<FIRST_FRAME> Slow push-in/);
  });

  it("folds the negative prompt into the prompt, since Omni has no field for it", () => {
    const text = omniPrompt(INPUT);
    expect(text).toContain("Do not show: text, logos, watermarks");
    expect(text).toContain("8-second shot");
    expect(text).not.toContain("Silent");
    expect(omniPrompt({ ...INPUT, audio: false })).toContain("Silent");
  });

  it("sends a text-only input without an image", async () => {
    const { adapter, calls } = omni(json({ id: "v1_t" }));
    await adapter.submit({ ...INPUT, image: undefined });
    const body = calls[0].json();
    expect(typeof body.input).toBe("string");
    expect(body.input).not.toContain("<FIRST_FRAME>");
    expect(body).toMatchObject({
      generation_config: { video_config: { task: "text_to_video" } },
    });
  });

  it("polls pending while the interaction is in progress", async () => {
    const { adapter, calls } = omni(
      json({ id: "v1_abc", status: "in_progress" }),
    );
    expect(await adapter.poll(OMNI_OP)).toEqual({ status: "pending" });
    expect(calls[0].url).toBe(`${BASE}/interactions/v1_abc`);
    expect(calls[0].init.method).toBeUndefined();
  });

  it("returns the inline clip bytes when done", async () => {
    const { adapter } = omni(
      json({
        id: "v1_abc",
        status: "completed",
        steps: [
          { type: "user_input", content: [{ type: "text", text: "..." }] },
          {
            type: "model_output",
            content: [
              { type: "video", mime_type: "video/mp4", data: b64(mp4Bytes()) },
            ],
          },
        ],
      }),
    );
    const result = await adapter.poll(OMNI_OP);
    expect(result).toMatchObject({
      status: "done",
      contentType: "video/mp4",
      hasAudio: true,
    });
    expect(result.status === "done" && Array.from(result.bytes ?? [])).toEqual(
      Array.from(mp4Bytes()),
    );
  });

  it("downloads a uri-delivered clip with the key, so the key never leaves the adapter", async () => {
    const uri = `${BASE}/files/abc:download?alt=media`;
    const { adapter, calls } = omni(
      json({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "video", uri }] }],
      }),
      mp4(),
    );
    const result = await adapter.poll(OMNI_OP);
    expect(result.status).toBe("done");
    expect(result.status === "done" && result.url).toBeUndefined();
    expect(calls[1].url).toBe(uri);
    expect(calls[1].header("x-goog-api-key")).toBe(KEY);
  });

  it("maps a failed interaction with a safety error to refused", async () => {
    const { adapter } = omni(
      json({
        status: "failed",
        errors: [
          {
            code: "safety",
            message: "The prompt was blocked by safety filters.",
          },
        ],
      }),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "failed",
      reason: "refused",
    });
  });

  it("maps a completed interaction with no video and a policy explanation to refused", async () => {
    const { adapter } = omni(
      json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: "I can't generate this; it violates the usage policy.",
              },
            ],
          },
        ],
      }),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "failed",
      reason: "refused",
    });
  });

  it("treats a failed interaction with an unexplained error as ours", async () => {
    const { adapter } = omni(
      json({
        status: "failed",
        errors: [{ code: "internal", message: "Something went wrong" }],
      }),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("maps an unreadable photo to invalid", async () => {
    const { adapter } = omni(
      json(
        {
          error: {
            code: "invalid_request",
            message: "Unable to process input image.",
          },
        },
        400,
      ),
    );
    expect(await adapter.submit(INPUT)).toMatchObject({
      ok: false,
      reason: "invalid",
    });
  });

  it("does not blame the owner for a 400 on a field we built wrong", async () => {
    const { adapter } = omni(
      json(
        {
          error: {
            code: "invalid_request",
            message: "Unknown field 'image_bytes' at 'input[0]'.",
          },
        },
        400,
      ),
    );
    expect(await adapter.submit(INPUT)).toMatchObject({
      ok: false,
      reason: "transient",
    });
  });

  it.each([429, 500, 503, 401, 404])(
    "maps HTTP %i on submit to transient",
    async (status) => {
      const { adapter } = omni(json({ error: { message: "nope" } }, status));
      const result = await adapter.submit(INPUT);
      expect(result).toMatchObject({ ok: false, reason: "transient" });
      expect(!result.ok && result.detail).toContain(`HTTP ${status}`);
    },
  );

  it("maps a submit timeout to transient", async () => {
    const { adapter } = omni(timeoutError());
    expect(await adapter.submit(INPUT)).toMatchObject({
      ok: false,
      reason: "transient",
    });
  });

  it("maps a poll timeout and a 503 to transient", async () => {
    const { adapter } = omni(timeoutError(), json({}, 503));
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("turns a malformed body into transient instead of throwing", async () => {
    const { adapter } = omni(
      new Response("<html>bad gateway</html>", { status: 200 }),
    );
    expect(await adapter.submit(INPUT)).toMatchObject({
      ok: false,
      reason: "transient",
    });
  });

  it("refuses an unsupported duration without calling the provider", async () => {
    const { adapter, calls } = omni();
    expect(await adapter.submit({ ...INPUT, durationS: 30 })).toMatchObject({
      ok: false,
      reason: "transient",
    });
    expect(calls).toHaveLength(0);
  });

  it("fails transient without a key and never calls out", async () => {
    const script = scriptedFetch();
    const adapter = createGoogleVideoAdapter({ env: {}, fetch: script.fetch });
    expect(await adapter.submit(INPUT)).toMatchObject({
      ok: false,
      reason: "transient",
    });
    expect(script.calls).toHaveLength(0);
  });
});

describe("google adapter, Omni round-2 regressions", () => {
  it("[H3] a verbatim Google unknown-field 400 is ours, not a refusal", async () => {
    const { adapter } = omni(json(GOOGLE_UNKNOWN_FIELD, 400));
    expect(await adapter.submit(INPUT)).toMatchObject({
      ok: false,
      reason: "transient",
    });
  });

  it("shrinks and re-encodes the owner's photo before it is sent", async () => {
    const { adapter, calls } = omni(json({ id: "v1_abc" }));
    await adapter.submit(INPUT);
    const parts = calls[0].json().input as {
      data?: string;
      mime_type?: string;
    }[];
    expect(parts[0].mime_type).toBe("image/jpeg");
    const sent = Buffer.from(parts[0].data ?? "", "base64");
    const meta = await sharp(sent).metadata();
    expect(meta.format).toBe("jpeg");
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(
      STILL_LONG_EDGE_PX,
    );
    const { data } = await sharp(sent).raw().toBuffer({
      resolveWithObject: true,
    });
    expect(data[0]).toBeGreaterThan(240);
  });

  it("reports a photo sharp cannot decode as invalid without calling out", async () => {
    const { adapter, calls } = omni();
    expect(
      await adapter.submit({
        ...INPUT,
        image: { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" },
      }),
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(calls).toHaveLength(0);
  });

  it.each([
    "requires_continuation",
    "requires_action",
    "cancelled",
    "paused",
    undefined,
  ])(
    "fails status %s at once instead of polling it to the ceiling",
    async (status) => {
      const { adapter } = omni(json({ id: "v1_abc", status }));
      expect(await adapter.poll(OMNI_OP)).toMatchObject({
        status: "failed",
        reason: "transient",
      });
    },
  );

  it("does not accept a files-metadata JSON body as the clip", async () => {
    const uri = `${BASE}/files/abc`;
    const { adapter } = omni(
      json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [{ type: "video", uri, mime_type: "video/mp4" }],
          },
        ],
      }),
      json({ name: "files/abc", state: "ACTIVE" }),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("never sends the key to a host the provider names", async () => {
    const { adapter, calls } = omni(
      json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [{ type: "video", uri: "https://evil.example/clip.mp4" }],
          },
        ],
      }),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
    expect(calls).toHaveLength(1);
  });

  it("follows Google's storage redirect without forwarding the key", async () => {
    const storage = "https://storage.googleapis.com/bucket/clip.mp4?sig=1";
    const { adapter, calls } = omni(
      json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [
              { type: "video", uri: `${BASE}/files/abc:download?alt=media` },
            ],
          },
        ],
      }),
      redirect(storage),
      mp4(),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({ status: "done" });
    expect(calls[1].header("x-goog-api-key")).toBe(KEY);
    expect(calls[2].url).toBe(storage);
    expect(calls[2].header("x-goog-api-key")).toBeUndefined();
  });

  it("refuses a redirect off https", async () => {
    const { adapter, calls } = omni(
      json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [
              { type: "video", uri: `${BASE}/files/abc:download?alt=media` },
            ],
          },
        ],
      }),
      redirect("http://storage.googleapis.com/clip.mp4"),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({ status: "failed" });
    expect(calls).toHaveLength(2);
  });

  it("reports the audio the clip actually carries, not the audio asked for", async () => {
    const { adapter } = omni(
      json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "video",
                mime_type: "video/mp4",
                data: b64(mp4Bytes({ audio: false })),
              },
            ],
          },
        ],
      }),
    );
    expect(await adapter.poll(OMNI_OP)).toMatchObject({
      status: "done",
      hasAudio: false,
    });
  });

  it("treats a whitespace-only key as missing and never calls out", async () => {
    const script = scriptedFetch();
    const adapter = createGoogleVideoAdapter({
      env: { GOOGLE_GENERATIVE_AI_API_KEY: " \t " },
      fetch: script.fetch,
    });
    expect(await adapter.submit(INPUT)).toMatchObject({
      ok: false,
      reason: "transient",
    });
    expect(script.calls).toHaveLength(0);
  });
});

describe("google adapter, Veo (predictLongRunning)", () => {
  it("submits image-to-video with the documented parameters", async () => {
    const { adapter, calls } = veo(json({ name: VEO_OP.operationId }));
    const result = await adapter.submit(INPUT);
    expect(result).toMatchObject({
      ok: true,
      operation: { operationId: VEO_OP.operationId },
    });
    expect(calls[0].url).toBe(
      `${BASE}/models/veo-3.1-generate-preview:predictLongRunning`,
    );
    expect(calls[0].header("x-goog-api-key")).toBe(KEY);
    expect(calls[0].json()).toEqual({
      instances: [
        {
          prompt: INPUT.prompt,
          image: {
            inlineData: { mimeType: "image/jpeg", data: expect.any(String) },
          },
        },
      ],
      parameters: {
        aspectRatio: "9:16",
        durationSeconds: "8",
        resolution: "720p",
        numberOfVideos: 1,
        personGeneration: "allow_adult",
        negativePrompt: "text, logos, watermarks",
      },
    });
  });

  it("polls pending until done", async () => {
    const { adapter, calls } = veo(
      json({ name: VEO_OP.operationId, done: false }),
    );
    expect(await adapter.poll(VEO_OP)).toEqual({ status: "pending" });
    expect(calls[0].url).toBe(`${BASE}/${VEO_OP.operationId}`);
  });

  it("downloads the sample with the key when done", async () => {
    const uri = `${BASE}/files/xyz:download?alt=media`;
    const { adapter, calls } = veo(
      json({
        done: true,
        response: {
          generateVideoResponse: { generatedSamples: [{ video: { uri } }] },
        },
      }),
      mp4(),
    );
    const result = await adapter.poll(VEO_OP);
    expect(result).toMatchObject({
      status: "done",
      hasAudio: true,
      contentType: "video/mp4",
    });
    expect(calls[1].url).toBe(uri);
    expect(calls[1].header("x-goog-api-key")).toBe(KEY);
    expect(calls[1].init.redirect).toBe("manual");
  });

  it("maps raiMediaFiltered to refused", async () => {
    const { adapter } = veo(
      json({
        done: true,
        response: {
          generateVideoResponse: {
            raiMediaFilteredCount: 1,
            raiMediaFilteredReasons: ["Unsafe content"],
          },
        },
      }),
    );
    expect(await adapter.poll(VEO_OP)).toMatchObject({
      status: "failed",
      reason: "refused",
    });
  });

  it("maps an operation error to its reason", async () => {
    const { adapter } = veo(
      json({
        done: true,
        error: { code: 13, status: "INTERNAL", message: "Internal error" },
      }),
    );
    expect(await adapter.poll(VEO_OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("maps a failed download to transient", async () => {
    const { adapter } = veo(
      json({
        done: true,
        response: {
          generateVideoResponse: {
            generatedSamples: [{ video: { uri: `${BASE}/files/x` } }],
          },
        },
      }),
      json({}, 502),
    );
    expect(await adapter.poll(VEO_OP)).toMatchObject({
      status: "failed",
      reason: "transient",
    });
  });

  it("refuses to splice a non-operation id into the URL", async () => {
    const { adapter, calls } = veo();
    const result = await adapter.poll({
      ...VEO_OP,
      operationId: "../../evil?x=",
    });
    expect(result).toMatchObject({ status: "failed", reason: "transient" });
    expect(calls).toHaveLength(0);
  });

  it("dispatches poll by the operation's model, not the current env", async () => {
    const { adapter, calls } = omni(json({ done: false }));
    await adapter.poll(VEO_OP);
    expect(calls[0].url).toBe(`${BASE}/${VEO_OP.operationId}`);
  });
});
