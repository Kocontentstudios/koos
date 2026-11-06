import {
  type FetchLike,
  failure,
  httpFailure,
  REQUEST_TIMEOUT_MS,
  reasonFromText,
  thrownFailure,
  timedFetch,
  toBase64,
} from "../http";
import { downloadClip, withNormalisedStill } from "../media";
import type {
  VideoOperation,
  VideoPollResult,
  VideoSubmitInput,
  VideoSubmitResult,
} from "../types";
import { GEMINI_API_BASE, GEMINI_API_HOST } from "./google-shared";

interface VeoOperation {
  name?: string;
  done?: boolean;
  error?: { code?: number; message?: string; status?: string };
  response?: {
    generateVideoResponse?: {
      generatedSamples?: { video?: { uri?: string } }[];
      raiMediaFilteredCount?: number;
      raiMediaFilteredReasons?: string[];
    };
  };
}

/** The id is spliced into the URL path unescaped (it carries slashes), so
 *  anything that is not an operation name is refused before the request. */
const VEO_OPERATION_NAME = /^models\/[\w.-]+\/operations\/[\w.-]+$/;

/** Veo 2 is silent; every Veo 3 model returns its own soundtrack. */
export function veoHasAudio(model: string): boolean {
  return !model.startsWith("veo-2");
}

export function veoRequestBody(input: VideoSubmitInput) {
  return {
    instances: [
      {
        prompt: input.prompt.trim(),
        ...(input.image
          ? {
              image: {
                inlineData: {
                  mimeType: input.image.contentType,
                  data: toBase64(input.image.bytes),
                },
              },
            }
          : {}),
      },
    ],
    parameters: {
      aspectRatio: input.aspect,
      // The Veo guide lists durationSeconds as the strings "4", "6", "8".
      durationSeconds: String(input.durationS),
      resolution: "720p",
      numberOfVideos: 1,
      // The documented person rules: allow_adult is the only value accepted
      // with an input image (and in EU/UK/CH/MENA), allow_all without one.
      personGeneration: input.image ? "allow_adult" : "allow_all",
      ...(input.negativePrompt.trim()
        ? { negativePrompt: input.negativePrompt.trim() }
        : {}),
    },
  };
}

export async function submitVeo(
  fetchImpl: FetchLike,
  apiKey: string,
  model: string,
  input: VideoSubmitInput,
): Promise<VideoSubmitResult> {
  const prepared = await withNormalisedStill(input);
  if (!prepared.ok) return prepared;
  let res: Response;
  try {
    res = await timedFetch(
      fetchImpl,
      `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:predictLongRunning`,
      {
        method: "POST",
        headers: {
          "x-goog-api-key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(veoRequestBody(prepared.input)),
      },
      REQUEST_TIMEOUT_MS.submit,
    );
  } catch (error) {
    return { ok: false, ...thrownFailure(error) };
  }
  if (!res.ok) return { ok: false, ...(await httpFailure(res)) };

  const op = (await res.json()) as VeoOperation;
  if (!op.name) {
    return {
      ok: false,
      ...failure("transient", "Operation created without a name"),
    };
  }
  return {
    ok: true,
    operation: {
      operationId: op.name,
      provider: "google",
      model,
      submittedAt: new Date().toISOString(),
    },
  };
}

export async function pollVeo(
  fetchImpl: FetchLike,
  apiKey: string,
  operation: VideoOperation,
): Promise<VideoPollResult> {
  if (!VEO_OPERATION_NAME.test(operation.operationId)) {
    return {
      status: "failed",
      ...failure("transient", `Not a Veo operation: ${operation.operationId}`),
    };
  }
  try {
    const res = await timedFetch(
      fetchImpl,
      `${GEMINI_API_BASE}/${operation.operationId}`,
      { headers: { "x-goog-api-key": apiKey } },
      REQUEST_TIMEOUT_MS.poll,
    );
    if (!res.ok) return { status: "failed", ...(await httpFailure(res)) };

    const op = (await res.json()) as VeoOperation;
    if (!op.done) return { status: "pending" };
    if (op.error) {
      const text = `${op.error.status ?? op.error.code ?? ""} ${op.error.message ?? ""}`;
      return { status: "failed", ...failure(reasonFromText(text), text) };
    }

    const result = op.response?.generateVideoResponse;
    const uri = result?.generatedSamples?.[0]?.video?.uri;
    if (uri) {
      return await downloadClip(fetchImpl, {
        url: uri,
        trustedHost: GEMINI_API_HOST,
        credentials: { "x-goog-api-key": apiKey },
      });
    }
    if ((result?.raiMediaFilteredCount ?? 0) > 0) {
      return {
        status: "failed",
        ...failure(
          "refused",
          `raiMediaFiltered: ${(result?.raiMediaFilteredReasons ?? []).join("; ")}`,
        ),
      };
    }
    return {
      status: "failed",
      ...failure("transient", "Operation done without a video sample"),
    };
  } catch (error) {
    return { status: "failed", ...thrownFailure(error) };
  }
}
