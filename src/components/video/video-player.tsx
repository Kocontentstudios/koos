"use client";

import { Download, TriangleAlert, Volume2, VolumeX } from "lucide-react";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { SerializedVideo } from "@/lib/video/contract";
import { VIDEO_ASPECT_LABELS, VIDEO_DIMENSIONS } from "@/lib/video/contract";
import { durationLabel } from "./copy";

export function videoSize(
  video: Pick<SerializedVideo, "aspect" | "width" | "height">,
) {
  return video.width && video.height
    ? { width: video.width, height: video.height }
    : VIDEO_DIMENSIONS[video.aspect];
}

export function aspectLabel(
  video: Pick<SerializedVideo, "aspect" | "kind">,
): string {
  if (video.kind === "slideshow") return "Slideshow";
  return video.aspect in VIDEO_ASPECT_LABELS
    ? VIDEO_ASPECT_LABELS[video.aspect as keyof typeof VIDEO_ASPECT_LABELS]
    : video.aspect;
}

/* A tall clip at full width would push its own controls below a laptop's
   fold; the frame is capped by height and keeps its shape. */
const MAX_PLAYER_HEIGHT = "min(70vh, 640px)";

/**
 * A finished video: the player, what it is, and the mp4 (rubric H18). The
 * player never starts on its own: autoplay with sound is blocked anyway,
 * and a muted autoplay would hide the clip's own audio from the owner
 * judging it.
 */
export function VideoResult({
  video,
  onMakeAnother,
}: {
  video: SerializedVideo;
  /** Offered when the clip may have changed the product (fidelity). */
  onMakeAnother?: () => void;
}) {
  const [broken, setBroken] = useState(false);
  const size = videoSize(video);
  const length = durationLabel(video.durationS);
  const title =
    video.headline ??
    (video.kind === "slideshow" ? "Your slideshow" : "Your video");

  return (
    <div className="flex min-w-0 flex-col gap-3" data-video-result={video.id}>
      <div
        className="relative mx-auto w-full overflow-hidden rounded-lg border bg-black"
        style={{
          borderColor: "var(--border)",
          aspectRatio: `${size.width} / ${size.height}`,
          maxHeight: MAX_PLAYER_HEIGHT,
          maxWidth: `calc(${MAX_PLAYER_HEIGHT} * ${size.width} / ${size.height})`,
        }}
      >
        {/* Under the video, so it shows until the poster paints over it. */}
        <Skeleton className="absolute inset-0 rounded-none" />
        {video.url && !broken ? (
          /* biome-ignore lint/a11y/useMediaCaption: no caption track exists
             to load. The clip's words are the burned-in overlay, and its
             audio is the model's ambient sound with no speech asked for. */
          <video
            className="relative block h-full w-full object-contain"
            src={video.url}
            poster={video.posterUrl ?? undefined}
            controls
            playsInline
            preload="metadata"
            aria-label={title}
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--surface-container-low)] p-4 text-center">
            <TriangleAlert
              aria-hidden="true"
              className="size-5 text-[var(--status-error-fg)]"
            />
            <p className="text-[13px] font-semibold text-foreground">
              This video would not play here.
            </p>
            <p className="text-[12px] text-[var(--text-secondary)]">
              The download below still has it.
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-[14px] font-semibold text-foreground">
            {title}
          </p>
          <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-[var(--text-secondary)]">
            <span>{aspectLabel(video)}</span>
            {length ? <span>· {length}</span> : null}
            <span className="inline-flex items-center gap-1">
              ·
              {video.hasAudio ? (
                <>
                  <Volume2 aria-hidden="true" className="size-3.5" /> With sound
                </>
              ) : (
                <>
                  <VolumeX aria-hidden="true" className="size-3.5" /> No sound
                </>
              )}
            </span>
          </p>
        </div>
        {video.downloadUrl ? (
          <a
            href={video.downloadUrl}
            download
            className={cn(
              buttonVariants({ variant: "default" }),
              "max-sm:h-11 max-sm:w-full max-sm:px-4",
            )}
          >
            <Download aria-hidden="true" />
            Download MP4
          </a>
        ) : null}
      </div>

      {video.fidelity === "suspect" ? (
        <div
          className="flex flex-col gap-2 rounded-lg border-l-[3px] bg-[var(--status-pending-bg)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
          style={{ borderLeftColor: "var(--status-pending-fg)" }}
          data-fidelity-note
        >
          <p className="text-[13px] text-foreground">
            The video may have changed how your product looks. Check it closely
            before you post it.
          </p>
          {onMakeAnother ? (
            <Button
              type="button"
              variant="secondary"
              onClick={onMakeAnother}
              className="max-sm:h-11 max-sm:w-full"
            >
              Make another
            </Button>
          ) : null}
        </div>
      ) : null}

      {video.watermark ? (
        <p
          className="text-[12px] text-[var(--text-secondary)]"
          data-watermark-note
        >
          The video service adds its own mark to every clip: {video.watermark}.
        </p>
      ) : null}
    </div>
  );
}
