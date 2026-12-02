import {
  createGoogleVideoAdapter,
  isGoogleVideoConfigured,
} from "./adapters/google";
import {
  createOpenAiVideoAdapter,
  isOpenAiVideoConfigured,
} from "./adapters/openai";
import type { FetchLike } from "./http";
import {
  DEFAULT_VIDEO_PROVIDER_ORDER,
  isVideoAdapterId,
  VIDEO_ENV,
  type VideoAdapter,
  type VideoAdapterId,
  type VideoEnv,
} from "./types";

export * from "./types";

interface Registration {
  isConfigured: (env: VideoEnv) => boolean;
  create: (env: VideoEnv, fetchImpl?: FetchLike) => VideoAdapter;
}

const REGISTRY: Record<VideoAdapterId, Registration> = {
  google: {
    isConfigured: isGoogleVideoConfigured,
    create: (env, fetch) => createGoogleVideoAdapter({ env, fetch }),
  },
  openai: {
    isConfigured: isOpenAiVideoConfigured,
    create: (env, fetch) => createOpenAiVideoAdapter({ env, fetch }),
  },
};

/** An unset or blank AI_VIDEO_PROVIDERS means the default order. A value
 *  naming only unknown ids yields none: a typo must read as "not
 *  configured", not quietly turn on a provider nobody chose. */
export function videoProviderOrder(env: VideoEnv): VideoAdapterId[] {
  const raw = env[VIDEO_ENV.providers]?.trim();
  if (!raw) return [...DEFAULT_VIDEO_PROVIDER_ORDER];
  const ids = raw
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter(isVideoAdapterId);
  return [...new Set(ids)];
}

/** Configured adapters in AI_VIDEO_PROVIDERS order. One without
 *  credentials is left out, so a missing key degrades to "not configured"
 *  instead of a submit that fails on click. */
export function resolveVideoProviders(
  env: VideoEnv = process.env,
  fetchImpl?: FetchLike,
): VideoAdapter[] {
  return videoProviderOrder(env)
    .filter((id) => REGISTRY[id].isConfigured(env))
    .map((id) => REGISTRY[id].create(env, fetchImpl));
}
