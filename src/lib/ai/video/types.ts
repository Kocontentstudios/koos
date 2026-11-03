/**
 * KO video (PR 2) adapter contract: one provider-agnostic shape every
 * image-to-video model is driven through.
 *
 * Generation takes one to six minutes, longer than any one invocation should
 * wait, so an adapter never blocks on it: submit() returns the provider's
 * operation, the job parks it in its checkpoint, and each /api/jobs/[id]
 * poll calls poll() once. Adding a provider is one adapter file plus one
 * registry line in resolveVideoProviders(env) (src/lib/ai/video/index.ts),
 * ordered by AI_VIDEO_PROVIDERS.
 *
 * Changing a type here is a contract change: update every side in the same
 * commit (src/lib/video/CONTRACT.md).
 */

export const VIDEO_ADAPTER_IDS = ["google", "openai"] as const;
export type VideoAdapterId = (typeof VIDEO_ADAPTER_IDS)[number];

export function isVideoAdapterId(value: unknown): value is VideoAdapterId {
  return (VIDEO_ADAPTER_IDS as readonly unknown[]).includes(value);
}

/** The order resolveVideoProviders uses when AI_VIDEO_PROVIDERS is unset.
 *  AI_VIDEO_PROVIDERS is a comma list of VideoAdapterId; unknown ids are
 *  ignored, and an id without credentials is skipped, never offered. */
export const DEFAULT_VIDEO_PROVIDER_ORDER: readonly VideoAdapterId[] = [
  "google",
  "openai",
];

/** The env names the adapters read. Credentials are the image adapters'
 *  own (src/lib/ai/google-transport.ts, OPENAI_API_KEY); only the model and
 *  the order are video-specific. */
export const VIDEO_ENV = {
  providers: "AI_VIDEO_PROVIDERS",
  googleModel: "AI_VIDEO_GOOGLE_MODEL",
  openaiModel: "AI_VIDEO_OPENAI_MODEL",
} as const;

/** Loose env shape so callers and tests pass a plain object. */
export type VideoEnv = Record<string, string | undefined>;

/** What the owner can ask for. */
export const VIDEO_ASPECTS = ["9:16", "1:1", "16:9"] as const;
export type VideoAspect = (typeof VIDEO_ASPECTS)[number];

export function isVideoAspect(value: unknown): value is VideoAspect {
  return (VIDEO_ASPECTS as readonly unknown[]).includes(value);
}

/** What the models generate. Veo and Sora have no square output. */
export const NATIVE_VIDEO_ASPECTS = ["9:16", "16:9"] as const;
export type NativeVideoAspect = (typeof NATIVE_VIDEO_ASPECTS)[number];

/** The aspect a clip is generated at for the aspect the owner asked for.
 *  1:1 is generated at 9:16 and cropped to a square around the product's
 *  subject box (src/lib/design/document/subject.ts): portrait keeps more of
 *  a standing product than landscape, and the crop is ours, so it can
 *  follow the product where a provider's centre crop cannot. */
export function nativeAspectFor(aspect: VideoAspect): NativeVideoAspect {
  return aspect === "1:1" ? "9:16" : aspect;
}

/** True when the generated clip must be cropped to reach `aspect`. */
export function needsSquareCrop(aspect: VideoAspect): boolean {
  return aspect === "1:1";
}

export interface VideoImageInput {
  bytes: Uint8Array;
  contentType: string;
}

export interface VideoSubmitInput {
  prompt: string;
  /** What the clip must not show. The plan always names drawn text, logos
   *  and watermarks here (rubric H8); an adapter whose model has no negative
   *  prompt folds it into the prompt instead of dropping it. */
  negativePrompt: string;
  /** Always a native aspect: the job maps the owner's aspect through
   *  nativeAspectFor before submitting, so no adapter is asked for 1:1. */
  aspect: NativeVideoAspect;
  /** One of the adapter's `durations`. */
  durationS: number;
  /** The product photo the clip starts from. Absent for a brief-only video.
   *  Only sent to an adapter whose supportsImageInput is true. */
  image?: VideoImageInput;
  /** Ask the model for its own soundtrack. Ignored by an adapter whose
   *  supportsAudio is false; the clip then comes back silent. */
  audio: boolean;
}

/** The provider job a submit started, parked in the video job checkpoint
 *  (generation_jobs.result). Plain JSON: it is stored as jsonb. */
export interface VideoOperation {
  /** The provider's own id or operation name, opaque to everything but the
   *  adapter that minted it. */
  operationId: string;
  provider: VideoAdapterId;
  model: string;
  /** ISO 8601. The poll ceiling (VIDEO_LIMITS.providerCeilingMs) is
   *  measured from here. */
  submittedAt: string;
}

/**
 * Why a provider call did not produce a clip.
 *  - transient: a 5xx, a timeout, a rate limit, a dropped connection, or a
 *    request our own code built wrong. Always our side: retried, then
 *    reported without blaming the owner's photo or words.
 *  - refused: the provider's safety filter declined the prompt or photo.
 *  - invalid: the owner's input cannot be used as given (a photo the
 *    provider cannot read, too small, an unsupported format).
 *  - timeout: the provider never finished inside the poll ceiling.
 */
export const VIDEO_FAILURE_REASONS = [
  "transient",
  "refused",
  "invalid",
  "timeout",
] as const;
export type VideoFailureReason = (typeof VIDEO_FAILURE_REASONS)[number];

export interface VideoFailure {
  reason: VideoFailureReason;
  /** The provider's own words and status, for logs only. Never sent to the
   *  client: raw provider text never reaches the UI (rubric H3). */
  detail: string;
}

export type VideoSubmitResult =
  | { ok: true; operation: VideoOperation }
  | ({ ok: false } & VideoFailure);

/** A finished clip. Exactly one of bytes or url. A url is only returned
 *  when it can be fetched with no credentials; an adapter whose download
 *  needs its API key fetches the bytes itself, so the key never leaves the
 *  adapter. */
export type VideoClip =
  | { bytes: Uint8Array; url?: never }
  | { url: string; bytes?: never };

export type VideoPollResult =
  | {
      status: "pending";
      /** 0..1 when the provider reports it; absent otherwise. */
      progress?: number;
    }
  | ({
      status: "done";
      contentType: string;
      /** Whether the clip carries an audio stream. compose re-probes the
       *  file and trusts the probe; this is what the provider claimed. */
      hasAudio: boolean;
    } & VideoClip)
  | ({ status: "failed" } & VideoFailure);

export interface VideoPricing {
  /** USD per generated second, silent. */
  perSecondUsd: number;
  /** USD per generated second with the model's audio. Equal to
   *  perSecondUsd for a model that prices audio the same or has none. */
  perSecondWithAudioUsd: number;
}

export interface VideoAdapter {
  id: VideoAdapterId;
  /** Shown to admins and in the eval report, never to owners. */
  label: string;
  model: string;
  aspects: readonly NativeVideoAspect[];
  /** Clip lengths the model accepts, in seconds. */
  durations: readonly number[];
  supportsAudio: boolean;
  supportsImageInput: boolean;
  /** What the provider marks on its output, disclosed in the UI (rubric
   *  H8). Null when it marks nothing. */
  watermark: string | null;
  /** The provider's list price, for usage_events.estimatedCostUsd. */
  pricing: VideoPricing;
  /** Starts generation and returns at once. Never waits on the clip. */
  submit(input: VideoSubmitInput): Promise<VideoSubmitResult>;
  /** One status check: one request (plus the download once done), never a
   *  wait. A thrown error is treated by the job as transient. */
  poll(operation: VideoOperation): Promise<VideoPollResult>;
}

export function estimatedCostUsd(
  pricing: VideoPricing,
  seconds: number,
  withAudio: boolean,
): number {
  const rate = withAudio ? pricing.perSecondWithAudioUsd : pricing.perSecondUsd;
  return Math.round(rate * seconds * 10_000) / 10_000;
}
