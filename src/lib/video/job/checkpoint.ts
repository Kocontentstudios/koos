import { isVideoAspect, type VideoPricing } from "@/lib/ai/video/types";
import type { SubjectBox } from "@/lib/design/document/subject";
import { isUuid } from "@/lib/validation/uuid";
import {
  VIDEO_JOB_STAGES,
  VIDEO_LIMITS,
  VIDEO_PROGRESS_COPY,
  type VideoJobCheckpoint,
  type VideoJobInput,
  type VideoJobStage,
  type VideoKind,
  type VideoProgress,
} from "@/lib/video/contract";

/** What the photo look found, kept so a later slice crops and checks the
 *  clip without looking at the photo again. */
export interface PhotoFacts {
  width: number;
  height: number;
  subject: SubjectBox | null;
  /** What the product is, in a few words: what each sampled frame must
   *  still show (rubric H7). */
  product: string;
}

/** The contract's checkpoint plus what this job keeps between slices. */
export interface StoredVideoCheckpoint extends VideoJobCheckpoint {
  photo?: PhotoFacts | null;
  /** What the provider claimed of its finished clip. */
  clip?: { hasAudio: boolean; contentType: string };
  /** The submitted adapter's list price, kept so the usage row's cost does
   *  not depend on the adapter still being configured when the clip lands. */
  pricing?: VideoPricing;
  /** Whether the submit asked the model for its soundtrack. */
  audioRequested?: boolean;
  /** When the provider first said the clip was done. From then on the
   *  provider ceiling no longer applies to this job: the paid clip exists,
   *  so only the poll-failure budget may give up on keeping it. */
  providerDoneAt?: string;
  /** Planning calls that threw, so a transient one is retried once. */
  planAttempts?: number;
  /** Bucket and database errors after the submit, each retried on the next
   *  poll so a blip never throws away a paid clip (VIDEO_LIMITS.maxPollFailures). */
  storeFailures?: number;
  /** A success settle threw and its outcome could not be read back: if the
   *  row turns out settled, its trace was never written, and the slice that
   *  finds it writes it. */
  settleUnconfirmed?: boolean;
}

export function progressFor(
  kind: VideoKind,
  stage: VideoJobStage,
): VideoProgress {
  return { stage, message: VIDEO_PROGRESS_COPY[kind][stage] };
}

export function initialCheckpoint(kind: VideoKind): StoredVideoCheckpoint {
  /* A slideshow needs no plan and no provider: it starts composing. */
  const stage: VideoJobStage = kind === "slideshow" ? "composing" : "planning";
  return {
    stage,
    attempts: 0,
    pollFailures: 0,
    progress: progressFor(kind, stage),
  };
}

/** The checkpoint parked in generation_jobs.result, or a fresh one when the
 *  column holds nothing a video job wrote. */
export function readCheckpoint(
  result: unknown,
  kind: VideoKind,
): StoredVideoCheckpoint {
  if (!result || typeof result !== "object") return initialCheckpoint(kind);
  const r = result as Partial<StoredVideoCheckpoint>;
  if (!(VIDEO_JOB_STAGES as readonly unknown[]).includes(r.stage)) {
    return initialCheckpoint(kind);
  }
  const stage = r.stage as VideoJobStage;
  return {
    ...(r as StoredVideoCheckpoint),
    stage,
    attempts: Number.isFinite(r.attempts) ? Number(r.attempts) : 0,
    pollFailures: Number.isFinite(r.pollFailures) ? Number(r.pollFailures) : 0,
    progress: progressFor(kind, stage),
  };
}

/** Whether a submitted job is due a provider status check: the client polls
 *  every few seconds, the provider is asked at most once per interval. */
export function providerPollDue(
  checkpoint: Pick<VideoJobCheckpoint, "stage" | "lastPolledAt">,
  now: number,
): boolean {
  if (checkpoint.stage !== "submitted") return true;
  if (!checkpoint.lastPolledAt) return true;
  const last = Date.parse(checkpoint.lastPolledAt);
  if (!Number.isFinite(last)) return true;
  return now - last >= VIDEO_LIMITS.providerPollIntervalMs;
}

/** For the poll route: true when claiming this paused video job now would
 *  only park it again, so the route answers from the row instead. */
export function videoClaimIsEarly(result: unknown, now: number): boolean {
  if (!result || typeof result !== "object") return false;
  const r = result as Partial<VideoJobCheckpoint>;
  return (
    r.stage === "submitted" && !providerPollDue(r as VideoJobCheckpoint, now)
  );
}

/** The job input, held to its shape: a row written by any other code is
 *  refused rather than guessed at. */
export function readVideoJobInput(input: unknown): VideoJobInput | null {
  if (!input || typeof input !== "object") return null;
  const video = (input as { video?: unknown }).video as
    | Record<string, unknown>
    | undefined;
  if (!video || typeof video !== "object" || !isUuid(video.videoId)) {
    return null;
  }
  if (video.kind === "slideshow") {
    return isUuid(video.setId)
      ? {
          video: {
            kind: "slideshow",
            videoId: video.videoId,
            setId: video.setId,
          },
        }
      : null;
  }
  if (video.kind !== "product" || !isVideoAspect(video.aspect)) return null;
  const optional = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    video: {
      kind: "product",
      videoId: video.videoId,
      aspect: video.aspect,
      durationS:
        typeof video.durationS === "number" && video.durationS > 0
          ? video.durationS
          : VIDEO_LIMITS.productDurationS,
      audio: video.audio !== false,
      imageKey: optional(video.imageKey),
      briefId: optional(video.briefId),
      prompt: optional(video.prompt),
      endCardContact: optional(video.endCardContact),
    },
  };
}
