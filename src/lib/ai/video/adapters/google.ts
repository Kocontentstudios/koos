import { type FetchLike, failure, guardPoll, guardSubmit } from "../http";
import type {
  VideoAdapter,
  VideoEnv,
  VideoPricing,
  VideoSubmitInput,
} from "../types";
import { VIDEO_ENV } from "../types";
import { pollOmni, submitOmni } from "./google-omni";
import { pollVeo, submitVeo, veoHasAudio } from "./google-veo";

/**
 * Every Veo model on the Gemini API reached its shutdown date by 2026-10-22
 * (aistudio.google.com/docs/deprecations) and the project key lists none,
 * so the default is the documented replacement, Gemini Omni Flash, driven
 * through the Interactions API in background mode. A veo-* id in
 * AI_VIDEO_GOOGLE_MODEL still selects the predictLongRunning protocol, for a
 * key or a future GA model that serves it.
 */
export const GOOGLE_VIDEO_DEFAULT_MODEL = "gemini-omni-1.1-flash";

export function isGoogleVideoConfigured(env: VideoEnv): boolean {
  return Boolean(env.GOOGLE_GENERATIVE_AI_API_KEY?.trim());
}

export function isVeoModel(model: string): boolean {
  return model.startsWith("veo-");
}

/** List prices at 720p, the resolution this adapter asks for. */
export function googleVideoPricing(model: string): VideoPricing {
  if (!isVeoModel(model)) {
    return { perSecondUsd: 0.1, perSecondWithAudioUsd: 0.1 };
  }
  if (model.startsWith("veo-2")) {
    return { perSecondUsd: 0.35, perSecondWithAudioUsd: 0.35 };
  }
  if (model.includes("fast")) {
    return { perSecondUsd: 0.15, perSecondWithAudioUsd: 0.15 };
  }
  return { perSecondUsd: 0.4, perSecondWithAudioUsd: 0.4 };
}

export interface GoogleVideoAdapterOptions {
  env: VideoEnv;
  fetch?: FetchLike;
}

export function createGoogleVideoAdapter({
  env,
  fetch: fetchImpl = globalThis.fetch,
}: GoogleVideoAdapterOptions): VideoAdapter {
  const model =
    env[VIDEO_ENV.googleModel]?.trim() || GOOGLE_VIDEO_DEFAULT_MODEL;
  const veo = isVeoModel(model);
  const durations: readonly number[] = veo ? [4, 6, 8] : [4, 6, 8, 10];
  const apiKey = (): string => env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ?? "";

  function unsupported(input: VideoSubmitInput): string | null {
    if (!durations.includes(input.durationS)) {
      return `${model} does not take ${input.durationS}s`;
    }
    if (!apiKey()) return "GOOGLE_GENERATIVE_AI_API_KEY is not set";
    return null;
  }

  return {
    id: "google",
    label: veo ? "Veo" : "Gemini Omni Flash",
    model,
    aspects: ["9:16", "16:9"],
    durations,
    supportsAudio: veo ? veoHasAudio(model) : true,
    supportsImageInput: true,
    watermark: "SynthID (invisible)",
    pricing: googleVideoPricing(model),
    submit: (input) =>
      guardSubmit(async () => {
        const problem = unsupported(input);
        if (problem) return { ok: false, ...failure("transient", problem) };
        return veo
          ? submitVeo(fetchImpl, apiKey(), model, input)
          : submitOmni(fetchImpl, apiKey(), model, input);
      }),
    poll: (operation) =>
      guardPoll(async () =>
        isVeoModel(operation.model)
          ? pollVeo(fetchImpl, apiKey(), operation)
          : pollOmni(fetchImpl, apiKey(), operation),
      ),
  };
}
