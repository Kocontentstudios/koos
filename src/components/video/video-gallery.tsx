"use client";

import { Clapperboard, RotateCw, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { SerializedVideo } from "@/lib/video/contract";
import { useKoVideo } from "./flag-context";
import {
  type FailedVideo,
  type LiveVideoJob,
  useVideoJobs,
} from "./jobs-context";
import { type BrandVideosState, useBrandVideos } from "./use-brand-videos";
import { VideoBuildingCard, VideoCard, VideoFailedCard } from "./video-card";
import { VideoPlayerDialog } from "./video-player-dialog";

/* items-start: a button centres its content, so a short 16:9 card stretched
   to a tall row's height would float to the middle of its cell. */
export const VIDEO_GRID_CLASS =
  "grid grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-4";

export interface VideoGalleryViewProps {
  state: BrandVideosState;
  live: LiveVideoJob[];
  failed: FailedVideo[];
  /** Absent where a gallery only shows (the brand page). */
  onMakeVideo?: () => void;
  onOpenVideo: (video: SerializedVideo) => void;
  onOpenJob?: (job: LiveVideoJob) => void;
  onTryAgain?: (failure: FailedVideo) => void;
  onDismiss: (failure: FailedVideo) => void;
  onRetryList: () => void;
  /** The brand page hides the section until there is something in it. */
  hideWhenEmpty?: boolean;
  heading?: string;
  /** Beside the heading, e.g. a link to where videos are made. */
  action?: React.ReactNode;
  className?: string;
}

function LoadingGrid() {
  return (
    <div role="status" className={VIDEO_GRID_CLASS}>
      <span className="sr-only">Loading your videos…</span>
      {[0, 1].map((i) => (
        <Skeleton key={i} className="aspect-[9/16] w-full rounded-lg" />
      ))}
    </div>
  );
}

/**
 * The brand's videos, drawn from state alone. Loading, error, empty and the
 * grid are four different screens: an empty state while the list is still
 * on its way would tell the owner their videos are gone.
 */
export function VideoGalleryView({
  state,
  live,
  failed,
  onMakeVideo,
  onOpenVideo,
  onOpenJob,
  onTryAgain,
  onDismiss,
  onRetryList,
  hideWhenEmpty = false,
  heading = "Your videos",
  action,
  className,
}: VideoGalleryViewProps) {
  const headingId = useId();
  const videos = state.status === "ready" ? state.videos : [];
  const hasCards = live.length > 0 || failed.length > 0 || videos.length > 0;
  if (hideWhenEmpty && !hasCards && state.status !== "error") return null;

  const errorBanner =
    state.status === "error" ? (
      <div
        className="flex flex-col items-start gap-3 rounded-lg border-l-[3px] bg-[var(--status-error-bg)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        style={{ borderLeftColor: "var(--status-error-fg)" }}
        data-gallery-error
      >
        <p
          role="alert"
          className="flex items-start gap-1.5 text-[13px] text-foreground"
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-[var(--status-error-fg)]"
          />
          We could not load your videos. They are safe; this is on our side.
        </p>
        <Button
          type="button"
          variant="secondary"
          onClick={onRetryList}
          loading={state.retrying}
          loadingText="Loading…"
          className="max-sm:h-11 max-sm:w-full"
        >
          <RotateCw aria-hidden="true" />
          Try again
        </Button>
      </div>
    ) : null;

  let body: React.ReactNode = null;
  if (hasCards) {
    body = (
      <div className={VIDEO_GRID_CLASS}>
        {live.map((job) => (
          <VideoBuildingCard key={job.jobId} job={job} onOpen={onOpenJob} />
        ))}
        {failed.map((failure) => (
          <VideoFailedCard
            key={failure.videoId}
            failure={failure}
            onTryAgain={failure.kind === "product" ? onTryAgain : undefined}
            onDismiss={onDismiss}
          />
        ))}
        {videos.map((video) => (
          <VideoCard key={video.id} video={video} onOpen={onOpenVideo} />
        ))}
      </div>
    );
  } else if (state.status === "loading") {
    body = <LoadingGrid />;
  } else if (state.status === "ready") {
    body = (
      <div
        className="flex flex-col items-start gap-3 rounded-lg border border-dashed px-4 py-5 sm:flex-row sm:items-center sm:justify-between"
        style={{ borderColor: "var(--border-control)" }}
        data-gallery-empty
      >
        <p className="text-[14px] text-[var(--text-secondary)]">
          No videos yet. Make one from a product photo, or turn a finished
          carousel into one.
        </p>
        {onMakeVideo ? (
          <Button
            type="button"
            variant="secondary"
            onClick={onMakeVideo}
            className="max-sm:h-11 max-sm:w-full"
          >
            <Clapperboard aria-hidden="true" />
            Make a video
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      data-video-gallery
      className={className}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2
          id={headingId}
          className="font-display text-[18px] font-bold text-foreground"
        >
          {heading}
        </h2>
        {action}
      </div>
      <div className="flex flex-col gap-3">
        {errorBanner}
        {body}
      </div>
    </section>
  );
}

/**
 * The gallery wired to the routes and the dashboard-wide job poller.
 * Renders nothing with FEATURE_KO_VIDEO off.
 */
export function VideoGallery({
  brandId,
  onMakeVideo,
  onFollow,
  onTryAgain,
  hideWhenEmpty,
  heading,
  action,
  className,
}: {
  brandId: string;
  action?: React.ReactNode;
  className?: string;
  onMakeVideo?: () => void;
  /** Opens the wait for a job still running. */
  onFollow?: (videoId: string) => void;
  onTryAgain?: () => void;
  hideWhenEmpty?: boolean;
  heading?: string;
}) {
  const { enabled } = useKoVideo();
  const jobs = useVideoJobs();
  const videos = useBrandVideos(brandId);
  const [playing, setPlaying] = useState<SerializedVideo | null>(null);
  if (!enabled || !jobs.enabled) return null;

  return (
    <>
      <VideoGalleryView
        state={videos.state}
        live={videos.live}
        failed={videos.failed}
        onMakeVideo={onMakeVideo}
        onOpenVideo={setPlaying}
        onOpenJob={onFollow ? (job) => onFollow(job.videoId) : undefined}
        onTryAgain={
          onTryAgain
            ? (failure) => {
                jobs.dismissFailure(failure.videoId);
                onTryAgain();
              }
            : undefined
        }
        onDismiss={(failure) => jobs.dismissFailure(failure.videoId)}
        onRetryList={videos.retry}
        hideWhenEmpty={hideWhenEmpty}
        heading={heading}
        action={action}
        className={className}
      />
      <VideoPlayerDialog video={playing} onClose={() => setPlaying(null)} />
    </>
  );
}
