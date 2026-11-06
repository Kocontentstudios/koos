"use client";

import { Film, Play, RotateCw, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { SerializedVideo, VideoOutputAspect } from "@/lib/video/contract";
import { VIDEO_DIMENSIONS } from "@/lib/video/contract";
import { durationLabel, failureLineFor, progressLine } from "./copy";
import type { FailedVideo, LiveVideoJob } from "./jobs-context";
import { aspectLabel, videoSize } from "./video-player";

const BADGE =
  "absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-semibold text-white";

function boxStyle(size: { width: number; height: number }, hovered = false) {
  return {
    borderColor: hovered ? "var(--border-accent)" : "var(--border)",
    aspectRatio: `${size.width} / ${size.height}`,
  };
}

function sizeFor(aspect: VideoOutputAspect | null) {
  return VIDEO_DIMENSIONS[aspect ?? "9:16"];
}

/**
 * A finished video in a gallery: its poster in the clip's shape, with a play
 * mark and its length, so it reads as a video beside the designs. Opens the
 * player; it never plays in the grid.
 */
export function VideoCard({
  video,
  onOpen,
}: {
  video: SerializedVideo;
  onOpen: (video: SerializedVideo) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [posterShown, setPosterShown] = useState(false);
  const size = videoSize(video);
  const length = durationLabel(video.durationS);
  const what = video.kind === "slideshow" ? "slideshow" : "video";
  const name = video.headline
    ? `Play ${what}: ${video.headline}`
    : `Play ${what}`;
  const pending = video.status === "pending";

  if (pending) {
    return (
      <div role="status" data-video-card={video.id} className="block">
        <span
          className="relative block overflow-hidden rounded-lg border"
          style={boxStyle(size)}
        >
          <Skeleton className="absolute inset-0 rounded-none" />
          <span className="absolute inset-x-2 bottom-2 rounded-full bg-[var(--status-progress-bg)] px-2 py-1 text-center text-[11px] font-semibold text-[var(--status-progress-fg)]">
            Still being made
          </span>
        </span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpen(video)}
      aria-label={`${name}, ${aspectLabel(video)}${length ? `, ${length}` : ""}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      data-video-card={video.id}
      className="block rounded-lg text-left outline-none focus-visible:focus-outline"
    >
      <span
        className="relative block overflow-hidden rounded-lg border bg-[var(--surface-container-lowest)] transition-colors"
        style={boxStyle(size, hovered)}
      >
        {video.posterUrl ? (
          <>
            {posterShown ? null : (
              <Skeleton className="absolute inset-0 rounded-none" />
            )}
            {/* A plain img: the poster is a signed R2 URL minted per request,
                which next/image's optimiser would cache past its expiry. */}
            <img
              src={video.posterUrl}
              alt=""
              width={size.width}
              height={size.height}
              onLoad={() => setPosterShown(true)}
              onError={() => setPosterShown(true)}
              className="relative block h-full w-full object-cover"
            />
          </>
        ) : (
          <span className="absolute inset-0 flex items-center justify-center bg-[var(--surface-container-low)]">
            <Film
              aria-hidden="true"
              className="size-6 text-[var(--text-muted)]"
            />
          </span>
        )}
        <span
          aria-hidden="true"
          className="absolute top-1/2 left-1/2 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white"
        >
          <Play className="ml-0.5 size-5 fill-current" />
        </span>
        <span className={BADGE}>
          <Film aria-hidden="true" className="size-3" />
          {video.kind === "slideshow" ? "Slideshow" : "Video"}
          {length ? ` · ${length}` : null}
        </span>
      </span>
    </button>
  );
}

/**
 * A video of ours still being made: the clip's shape, a skeleton, and where
 * the job is, in its own status region so each row speaks for itself.
 * Opens the wait it belongs to.
 */
export function VideoBuildingCard({
  job,
  onOpen,
}: {
  job: LiveVideoJob;
  onOpen?: (job: LiveVideoJob) => void;
}) {
  const line = progressLine(job.kind, job.progress?.stage ?? null);
  const face = (
    <span
      className="relative block overflow-hidden rounded-lg border"
      style={boxStyle(sizeFor(job.aspect))}
    >
      <Skeleton className="absolute inset-0 rounded-none" />
      <span className="absolute inset-x-2 bottom-2 rounded-full bg-[var(--status-progress-bg)] px-2 py-1 text-center text-[11px] font-semibold text-[var(--status-progress-fg)]">
        <span role="status">{line}</span>
      </span>
    </span>
  );
  if (!onOpen) {
    return (
      <div data-video-building={job.videoId} className="block">
        {face}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(job)}
      aria-label={`See progress: ${line}`}
      data-video-building={job.videoId}
      className="block rounded-lg text-left outline-none focus-visible:focus-outline"
    >
      {face}
    </button>
  );
}

/**
 * A video that failed while this tab watched it. Says why in the owner's
 * terms (never the provider's), and that nothing was charged, which the
 * failure copy always carries.
 */
export function VideoFailedCard({
  failure,
  onTryAgain,
  onDismiss,
}: {
  failure: FailedVideo;
  onTryAgain?: (failure: FailedVideo) => void;
  onDismiss: (failure: FailedVideo) => void;
}) {
  return (
    <div
      data-video-failed={failure.videoId}
      className="relative flex flex-col overflow-hidden rounded-lg border bg-[var(--surface-container-low)]"
      style={{ borderColor: "var(--border)" }}
    >
      <div className="flex flex-1 flex-col gap-2 p-3">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--status-error-fg)]">
          <TriangleAlert aria-hidden="true" className="size-3.5" />
          {failure.kind === "slideshow"
            ? "Slideshow not made"
            : "Video not made"}
        </span>
        <p className="text-[12px] leading-snug text-foreground">
          {failureLineFor(failure.kind, failure.error)}
        </p>
      </div>
      <div className="flex flex-wrap gap-1 border-t p-2">
        {onTryAgain ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onTryAgain(failure)}
            className="max-sm:h-11"
          >
            <RotateCw aria-hidden="true" />
            Try again
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onDismiss(failure)}
          className="max-sm:h-11"
          aria-label="Dismiss"
        >
          <X aria-hidden="true" />
          Dismiss
        </Button>
      </div>
    </div>
  );
}
