import type { VideoFailureReason } from "@/lib/ai/video/types";
import {
  VIDEO_FAILURE_COPY,
  type VideoJobFailureCode,
} from "@/lib/video/contract";

/**
 * How a video job ends badly, and in whose words (CONTRACT.md "Error
 * mapping"). `detail` is for the log only: provider and ffmpeg text never
 * reaches the client or video_generations.error (rubric H3).
 */
export class VideoJobFailure extends Error {
  constructor(
    readonly code: VideoJobFailureCode,
    readonly detail: string,
  ) {
    super(`video job failed: ${code}`);
    this.name = "VideoJobFailure";
  }
}

/** Failures on our side: the owner is told to try again, never to change
 *  their photo or words. */
export const OUR_SIDE: ReadonlySet<VideoJobFailureCode> = new Set([
  "transient",
  "timeout",
  "compose",
  "fidelity",
]);

export function ownerCopy(code: VideoJobFailureCode): string {
  return VIDEO_FAILURE_COPY[code];
}

/**
 * What a thrown error means for the job. Anything not already a
 * VideoJobFailure is ours: an ffmpeg or overlay error while composing is
 * "compose", anything earlier is "transient". A provider reason passes
 * through unchanged.
 */
export function failureFrom(
  err: unknown,
  stageDefault: "transient" | "compose",
): VideoJobFailure {
  if (err instanceof VideoJobFailure) return err;
  const detail =
    err instanceof Error
      ? `${err.name}: ${err.message}${"detail" in err && typeof err.detail === "string" && err.detail ? ` | ${err.detail.slice(-800)}` : ""}`
      : String(err);
  return new VideoJobFailure(stageDefault, detail);
}

export function providerFailure(
  reason: VideoFailureReason,
  detail: string,
): VideoJobFailure {
  return new VideoJobFailure(reason, detail);
}
