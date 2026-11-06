/**
 * Every owner-facing line the video UI writes itself. Pure, so each one is
 * pinned by a test rather than drifting inside a component.
 */
import {
  VIDEO_FAILURE_COPY,
  VIDEO_LIMITS,
  VIDEO_PROGRESS_COPY,
  type VideoJobFailureCode,
  type VideoJobStage,
  type VideoKind,
} from "@/lib/video/contract";

const KNOWN_FAILURES: ReadonlySet<string> = new Set(
  Object.values(VIDEO_FAILURE_COPY),
);

/* The job route can only fail a video with VIDEO_FAILURE_COPY text, its own
   stalled/resume lines, or an access error. Anything else reaching the
   client is a leak (provider or bundler words, rubric H3), so it is shown as
   our own transient failure rather than passed through. */
export function ownerSafeFailure(error: string | null | undefined): string {
  if (error && KNOWN_FAILURES.has(error)) return error;
  return VIDEO_FAILURE_COPY.transient;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Stated before submit (rubric H16). `remaining` is null when the page has
 *  not been told yet; the limit alone still says what the click costs. */
export function costLine(limit: number, remaining: number | null): string {
  const base = `Uses 1 of your ${plural(limit, "video")} this month.`;
  if (remaining === null) return base;
  return `${base} ${remaining} left.`;
}

const RESET_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

/** The quota resets at the first instant of a UTC month, so the day is read
 *  in UTC: a viewer west of Greenwich would otherwise see the last day of
 *  the month the quota is still used up in. */
export function resetDay(resetsAt: string): string | null {
  const at = new Date(resetsAt);
  return Number.isNaN(at.getTime()) ? null : RESET_FORMAT.format(at);
}

export function quotaExceededLine(limit: number, resetsAt: string): string {
  const day = resetDay(resetsAt);
  const used = `You have made all ${plural(limit, "video")} for this month.`;
  return day ? `${used} You can make more from ${day}.` : used;
}

/** Minutes, rounded up: "about 0 minutes" would read as "now". */
export function waitPhrase(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 60) return "in about a minute";
  return `in about ${plural(Math.ceil(seconds / 60), "minute")}`;
}

export function rateLimitReason(kind: VideoKind): string {
  return kind === "product"
    ? "You have made several videos in the last hour."
    : "You have turned several sets into videos in the last hour.";
}

export function rateLimitWhen(retryAfterSeconds: number): string {
  return `Try again ${waitPhrase(retryAfterSeconds)}.`;
}

export function rateLimitLine(
  kind: VideoKind,
  retryAfterSeconds: number,
): string {
  return `${rateLimitReason(kind)} ${rateLimitWhen(retryAfterSeconds)}`;
}

const FAILURE_CODE_BY_COPY = new Map(
  (Object.entries(VIDEO_FAILURE_COPY) as [VideoJobFailureCode, string][]).map(
    ([code, copy]) => [copy, code],
  ),
);

export type FailureRemedy =
  /** Ours: the same request may well work now. */
  | "same"
  /** The photo, words or brief need to change first. */
  | "change"
  /** The end card's contact needs to change first. */
  | "contact"
  /** Nothing the owner can retry. */
  | "none";

/** What "try again" should mean after a failure, read from the owner copy
 *  (the only failure text the client keeps). Unknown text is ours. */
export function failureRemedy(error: string): FailureRemedy {
  switch (FAILURE_CODE_BY_COPY.get(error)) {
    case "refused":
    case "invalid":
    case "plan":
      return "change";
    case "contact":
      return "contact";
    case "access":
      return "none";
    default:
      return "same";
  }
}

export type StartFailureReason =
  | "not_configured"
  | "storage"
  | "invalid"
  | "not_found"
  | "forbidden"
  | "network"
  | "unknown";

/* None of these blame the photo or the words: a route that refuses before
   the job exists has charged nothing and, apart from "invalid", is ours. */
const START_FAILURE_COPY: Record<StartFailureReason, string> = {
  not_configured:
    "Video making is not available right now, on our side. Nothing was charged. Please try again later.",
  storage:
    "We could not save videos right now, on our side. Nothing was charged. Please try again in a few minutes.",
  invalid: "Add a product photo or a few words about what you are selling.",
  not_found: "This is no longer available. Refresh the page and try again.",
  forbidden: "You do not have permission to make videos for this brand.",
  network:
    "We could not reach KO OS. Check your connection and try again. Nothing was charged.",
  unknown:
    "Something went wrong on our side. Nothing was charged. Please try again.",
};

export function startFailureLine(reason: StartFailureReason): string {
  return START_FAILURE_COPY[reason];
}

/** The progress line, by stage. Read from the stage rather than the
 *  message the job sent, so the region only ever says our own words. */
export function progressLine(
  kind: VideoKind,
  stage: VideoJobStage | null,
): string {
  return VIDEO_PROGRESS_COPY[kind][stage ?? "planning"];
}

/** The steps a product clip moves through, for the step strip. A slideshow
 *  has no filming step. */
export function progressSteps(
  kind: VideoKind,
): { stage: VideoJobStage; label: string }[] {
  return kind === "product"
    ? [
        { stage: "planning", label: "Plan" },
        { stage: "submitted", label: "Film" },
        { stage: "composing", label: "Brand" },
      ]
    : [
        { stage: "planning", label: "Line up" },
        { stage: "composing", label: "Animate" },
      ];
}

/** What the wait is expected to take, said once, outside the live region. */
export function expectedWait(kind: VideoKind): string {
  return kind === "product"
    ? "Usually 1 to 3 minutes."
    : "Usually under a minute.";
}

export function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

/** Whole seconds down, as the browser's own player counts them, so the card
 *  and the controls never disagree (a 12.8s slideshow is 0:12 on both). The
 *  small allowance keeps an 8s clip that probes at 7.98s at 0:08. */
export function durationLabel(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  return elapsedLabel(Math.floor(seconds + 0.05) * 1000);
}

/** A slideshow's length before it is made: each frame's hold, plus one
 *  transition between each pair (rubric W4's holds, from the contract). */
export function slideshowSeconds(
  roles: readonly ("hook" | "body" | "cta")[],
): number {
  if (roles.length === 0) return 0;
  const holds = roles.reduce(
    (sum, role) => sum + VIDEO_LIMITS.slideshowHoldS[role],
    0,
  );
  return holds + VIDEO_LIMITS.slideshowCrossfadeS * (roles.length - 1);
}

/* VIDEO_FAILURE_COPY.compose talks about adding the brand to a filmed clip.
   A slideshow has no clip: its compose failure is the slides not joining up
   (integration round 1 L7). Every other line reads true of both. */
export const SLIDESHOW_COMPOSE_FAILURE =
  "We could not put your slides together into a video. This is on our side. Nothing was charged. Please try again.";

export function failureLineFor(kind: VideoKind, error: string): string {
  return kind === "slideshow" && error === VIDEO_FAILURE_COPY.compose
    ? SLIDESHOW_COMPOSE_FAILURE
    : error;
}
