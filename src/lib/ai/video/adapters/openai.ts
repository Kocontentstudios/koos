import {
  type FetchLike,
  failure,
  foldNegativePrompt,
  guardPoll,
  guardSubmit,
  httpFailure,
  REQUEST_TIMEOUT_MS,
  reasonFromText,
  timedFetch,
  toBase64,
} from "../http";
import { cleanStill, downloadClip, stillFailure } from "../media";
import type {
  NativeVideoAspect,
  VideoAdapter,
  VideoEnv,
  VideoImageInput,
  VideoOperation,
  VideoPollResult,
  VideoPricing,
  VideoSubmitInput,
  VideoSubmitResult,
} from "../types";
import { VIDEO_ENV } from "../types";

/**
 * OpenAI shut the Sora 2 models and the Videos API down on 2026-09-24 with
 * no replacement (developers.openai.com/api/docs/guides/video-generation).
 * The adapter stays so a key that still reaches the API, or a successor on
 * the same shape, is one env change away; it is proven against mocked HTTP
 * only.
 */
export const OPENAI_VIDEO_DEFAULT_MODEL = "sora-2";
const OPENAI_API_HOST = "api.openai.com";
const OPENAI_API_BASE = `https://${OPENAI_API_HOST}/v1`;

export const SORA_SIZES: Record<NativeVideoAspect, string> = {
  "9:16": "720x1280",
  "16:9": "1280x720",
};

interface SoraVideo {
  id?: string;
  status?: string;
  progress?: number;
  error?: { code?: string; message?: string } | null;
}

export function isOpenAiVideoConfigured(env: VideoEnv): boolean {
  return Boolean(env.OPENAI_API_KEY?.trim());
}

export function soraPricing(model: string): VideoPricing {
  const rate = model.startsWith("sora-2-pro") ? 0.3 : 0.1;
  return { perSecondUsd: rate, perSecondWithAudioUsd: rate };
}

/** Sora rejects an input_reference whose pixel size differs from `size`.
 *  The attention strategy keeps the most salient region, the product, when
 *  the photo's shape does not match the clip's. The photo is cleaned at
 *  twice the clip's long edge so the cover crop never has to upscale. */
export async function fitReferenceImage(
  image: VideoImageInput,
  size: string,
): Promise<VideoImageInput> {
  const [width, height] = size.split("x").map(Number);
  const { bytes: clean, sharp } = await cleanStill(
    image,
    2 * Math.max(width, height),
  );
  const bytes = await sharp(clean)
    .resize(width, height, { fit: "cover", position: sharp.strategy.attention })
    // JPEG has no alpha: a transparent cutout would otherwise sit on black.
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { bytes: new Uint8Array(bytes), contentType: "image/jpeg" };
}

function errorText(video: SoraVideo): string {
  return `${video.error?.code ?? ""} ${video.error?.message ?? ""}`.trim();
}

export interface OpenAiVideoAdapterOptions {
  env: VideoEnv;
  fetch?: FetchLike;
}

export function createOpenAiVideoAdapter({
  env,
  fetch: fetchImpl = globalThis.fetch,
}: OpenAiVideoAdapterOptions): VideoAdapter {
  const model =
    env[VIDEO_ENV.openaiModel]?.trim() || OPENAI_VIDEO_DEFAULT_MODEL;
  const durations: readonly number[] = [4, 8, 12, 16, 20];
  const apiKey = (): string => env.OPENAI_API_KEY?.trim() ?? "";
  const auth = (): Record<string, string> => ({
    Authorization: `Bearer ${apiKey()}`,
  });

  async function submit(input: VideoSubmitInput): Promise<VideoSubmitResult> {
    if (!durations.includes(input.durationS)) {
      return {
        ok: false,
        ...failure("transient", `${model} does not take ${input.durationS}s`),
      };
    }
    if (!apiKey()) {
      return {
        ok: false,
        ...failure("transient", "OPENAI_API_KEY is not set"),
      };
    }
    const size = SORA_SIZES[input.aspect];
    let reference: VideoImageInput | undefined;
    if (input.image) {
      try {
        reference = await fitReferenceImage(input.image, size);
      } catch (error) {
        return { ok: false, ...stillFailure(error) };
      }
    }
    const body = {
      model,
      prompt: foldNegativePrompt(input.prompt, input.negativePrompt),
      seconds: String(input.durationS),
      size,
      ...(reference
        ? {
            input_reference: {
              image_url: `data:${reference.contentType};base64,${toBase64(reference.bytes)}`,
            },
          }
        : {}),
    };
    const res = await timedFetch(
      fetchImpl,
      `${OPENAI_API_BASE}/videos`,
      {
        method: "POST",
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      REQUEST_TIMEOUT_MS.submit,
    );
    if (!res.ok) return { ok: false, ...(await httpFailure(res)) };
    const video = (await res.json()) as SoraVideo;
    if (video.status === "failed") {
      const text = errorText(video);
      return { ok: false, ...failure(reasonFromText(text), text) };
    }
    if (!video.id) {
      return { ok: false, ...failure("transient", "Video created without id") };
    }
    return {
      ok: true,
      operation: {
        operationId: video.id,
        provider: "openai",
        model,
        submittedAt: new Date().toISOString(),
      },
    };
  }

  function download(id: string): Promise<VideoPollResult> {
    return downloadClip(fetchImpl, {
      url: `${OPENAI_API_BASE}/videos/${encodeURIComponent(id)}/content`,
      trustedHost: OPENAI_API_HOST,
      credentials: auth(),
    });
  }

  async function poll(operation: VideoOperation): Promise<VideoPollResult> {
    const id = encodeURIComponent(operation.operationId);
    const res = await timedFetch(
      fetchImpl,
      `${OPENAI_API_BASE}/videos/${id}`,
      { headers: auth() },
      REQUEST_TIMEOUT_MS.poll,
    );
    if (!res.ok) return { status: "failed", ...(await httpFailure(res)) };
    const video = (await res.json()) as SoraVideo;
    switch (video.status) {
      case "completed":
        return download(operation.operationId);
      case "failed": {
        const text = errorText(video) || "status failed";
        return { status: "failed", ...failure(reasonFromText(text), text) };
      }
      case "expired":
        return {
          status: "failed",
          ...failure("transient", "Video expired before download"),
        };
      case "queued":
      case "in_progress":
        return typeof video.progress === "number"
          ? {
              status: "pending",
              progress: Math.min(1, Math.max(0, video.progress / 100)),
            }
          : { status: "pending" };
      default:
        // An undocumented status cannot be trusted to finish; as pending it
        // would burn the whole provider ceiling and read as a timeout.
        return {
          status: "failed",
          ...failure(
            "transient",
            `Video status ${video.status ?? "missing"}: ${errorText(video)}`,
          ),
        };
    }
  }

  return {
    id: "openai",
    label: model.startsWith("sora-2-pro") ? "Sora 2 Pro" : "Sora 2",
    model,
    aspects: ["9:16", "16:9"],
    durations,
    supportsAudio: true,
    supportsImageInput: true,
    watermark: "C2PA content credentials",
    pricing: soraPricing(model),
    submit: (input) => guardSubmit(() => submit(input)),
    poll: (operation) => guardPoll(() => poll(operation)),
  };
}
