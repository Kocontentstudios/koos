"use client";

import { Clapperboard, Play, TriangleAlert } from "lucide-react";
import { useState } from "react";
import {
  type DesignSet,
  frameSize,
  frameState,
  isBuilding,
  kindNoun,
} from "@/components/design/sequence/set-model";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  SerializedVideo,
  VideoJobStage,
  VideoOutputAspect,
} from "@/lib/video/contract";
import { startVideo } from "./api";
import {
  failureLineFor,
  progressLine,
  rateLimitReason,
  rateLimitWhen,
  slideshowSeconds,
  startFailureLine,
} from "./copy";
import { useKoVideo } from "./flag-context";
import { useVideoJobs } from "./jobs-context";
import { useRateLimit } from "./use-rate-limit";
import { useSetSlideshow } from "./use-set-slideshow";
import { VideoPlayerDialog } from "./video-player-dialog";

/** The slideshow follows the set's own shape (rubric H11): a 4:5 carousel
 *  stays 4:5, a deck is 16:9. */
export function slideshowAspect(set: DesignSet): VideoOutputAspect {
  const { width, height } = frameSize(set);
  if (width > height) return "16:9";
  if (width === height) return "1:1";
  return "4:5";
}

export type SlideshowReadiness =
  | { open: true; frames: number; seconds: number; note: string | null }
  | { open: false; note: string };

/** Whether the set can become a video now, and what the video would be. */
export function slideshowReadiness(set: DesignSet): SlideshowReadiness {
  if (isBuilding(set)) {
    return {
      open: false,
      note: `Turn into video opens once every frame of the ${kindNoun(set.kind)} is in.`,
    };
  }
  const ready = set.frames.filter((slot) => frameState(slot) === "ready");
  if (ready.length < 2) {
    return {
      open: false,
      note: "A video needs at least two frames that rendered.",
    };
  }
  /* Down, as the player and the card count it (durationLabel). */
  const seconds = Math.floor(
    slideshowSeconds(ready.map((slot) => slot.role)) + 0.05,
  );
  return {
    open: true,
    frames: ready.length,
    seconds,
    note:
      ready.length < set.frames.length
        ? `Uses the ${ready.length} of ${set.frames.length} frames that rendered.`
        : null,
  };
}

export interface TurnIntoVideoViewProps {
  variant: "full" | "card";
  readiness: SlideshowReadiness;
  /** The stage of this set's slideshow job; undefined when none runs. */
  liveStage: VideoJobStage | null | undefined;
  done: boolean;
  starting: boolean;
  error: string | null;
  /** Seconds until the hourly limit lifts; the button waits it out. */
  rateLimitSeconds?: number | null;
  onStart: () => void;
  onPlay: () => void;
}

/** The control drawn from state alone, so every state renders statically. */
export function TurnIntoVideoView({
  variant,
  readiness,
  liveStage,
  done,
  starting,
  error,
  rateLimitSeconds = null,
  onStart,
  onPlay,
}: TurnIntoVideoViewProps) {
  const card = variant === "card";
  const live = liveStage !== undefined;
  /* A card with a finished video offers only "Play video", which is not
     rate-limited, so the limit is said only where a start button is. */
  const startShown = !(card && done && !live);
  const rateLimited = rateLimitSeconds !== null && !live && startShown;
  /* Under a card, "Play video" already says it is ready. */
  const status = live
    ? progressLine("slideshow", liveStage)
    : done && !card
      ? "Your video is ready. It is in Your videos."
      : null;

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1.5",
        card ? "w-full" : "sm:mr-auto sm:max-w-[28rem]",
      )}
    >
      <div className={cn("flex flex-wrap gap-2", card && "w-full")}>
        {done && !live ? (
          <Button
            type="button"
            variant="secondary"
            size={card ? "sm" : "default"}
            onClick={onPlay}
            className={cn("max-sm:h-11", card ? "w-full" : "max-sm:w-full")}
          >
            <Play aria-hidden="true" />
            Play video
          </Button>
        ) : null}
        {startShown ? (
          <Button
            type="button"
            variant="secondary"
            size={card ? "sm" : "default"}
            onClick={onStart}
            loading={starting || live}
            loadingText={starting ? "Starting…" : "Making video…"}
            disabled={!readiness.open || rateLimited}
            className={cn("max-sm:h-11", card ? "w-full" : "max-sm:w-full")}
          >
            <Clapperboard aria-hidden="true" />
            {done ? "Make it again" : "Turn into video"}
          </Button>
        ) : null}
      </div>
      {status ? (
        <p role="status" className="text-[12px] text-[var(--text-secondary)]">
          {status}
        </p>
      ) : null}
      {!card && !status && !error && !rateLimited ? (
        <p
          className="text-[12px] text-[var(--text-secondary)]"
          data-slideshow-note
        >
          {readiness.open
            ? `A ${readiness.seconds}-second video of your ${readiness.frames} slides, each fading into the next.${readiness.note ? ` ${readiness.note}` : ""}`
            : readiness.note}
        </p>
      ) : null}
      {rateLimited ? (
        /* Only the reason is a live region; the countdown beside it
           changes and must not be re-announced. */
        <p
          className="flex items-start gap-1.5 text-[12px] text-[var(--status-error-fg)]"
          data-rate-limit
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-px size-3.5 shrink-0"
          />
          <span>
            <span role="alert">{rateLimitReason("slideshow")}</span>{" "}
            {rateLimitWhen(rateLimitSeconds)}
          </span>
        </p>
      ) : error ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-[12px] text-[var(--status-error-fg)]"
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-px size-3.5 shrink-0"
          />
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * "Turn into video" for one set: a crossfade slideshow made from its frames,
 * with no model call and no monthly video spent, so there is no cost line;
 * the hourly limit is said only if it is hit. Busy per set: the card and the
 * viewer of the same set both show its job, and no other set's button does.
 */
export function TurnIntoVideo({
  set,
  variant = "full",
}: {
  set: DesignSet;
  /** "card" under a gallery card: the button alone, notes on demand. */
  variant?: "full" | "card";
}) {
  const { enabled } = useKoVideo();
  const jobs = useVideoJobs();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<SerializedVideo | null>(null);
  const rateLimitSeconds = useRateLimit("slideshow");
  const stored = useSetSlideshow(
    set.brandId,
    set.setId,
    enabled && jobs.enabled,
  );
  if (!enabled || !jobs.enabled) return null;

  const live = jobs.live.find(
    (job) => job.kind === "slideshow" && job.setId === set.setId,
  );
  const doneVideo =
    jobs.finished.find((f) => f.setId === set.setId)?.video ?? stored;
  const failed = jobs.failed.find(
    (f) => f.kind === "slideshow" && f.setId === set.setId,
  );
  const readiness = slideshowReadiness(set);
  /* Under a card a disabled button would have no room for its reason; the
     card already says the set is still being made. */
  if (variant === "card" && !readiness.open && !live && !doneVideo) {
    return null;
  }

  async function start() {
    if (starting || live || !readiness.open || rateLimitSeconds !== null) {
      return;
    }
    setStarting(true);
    setError(null);
    if (failed) jobs.dismissFailure(failed.videoId);
    const outcome = await startVideo({
      brandId: set.brandId,
      kind: "slideshow",
      setId: set.setId,
    });
    setStarting(false);
    if (outcome.ok) {
      jobs.track({
        jobId: outcome.jobId,
        videoId: outcome.videoId,
        brandId: set.brandId,
        kind: "slideshow",
        aspect: slideshowAspect(set),
        setId: set.setId,
      });
      return;
    }
    /* A slideshow spends no quota, so a quota answer here is a route bug:
       ours, said as ours. */
    if (outcome.reason === "rate_limited") {
      jobs.noteRateLimit("slideshow", outcome.retryAfterSeconds);
      return;
    }
    /* A slideshow spends no quota and carries no contact, so either answer
       here is a route bug: ours, said as ours. */
    setError(
      outcome.reason === "quota" || outcome.reason === "contact"
        ? startFailureLine("unknown")
        : startFailureLine(outcome.reason),
    );
  }

  return (
    <div data-turn-into-video={set.setId} className="contents">
      <TurnIntoVideoView
        variant={variant}
        readiness={readiness}
        liveStage={live ? (live.progress?.stage ?? null) : undefined}
        done={doneVideo !== null}
        starting={starting}
        error={
          error ?? (failed ? failureLineFor("slideshow", failed.error) : null)
        }
        rateLimitSeconds={rateLimitSeconds}
        onStart={() => void start()}
        onPlay={() => setPlaying(doneVideo)}
      />
      <VideoPlayerDialog video={playing} onClose={() => setPlaying(null)} />
    </div>
  );
}
