"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  type SerializedVideo,
  VIDEO_LIMITS,
  type VideoKind,
  type VideoProgress,
} from "@/lib/video/contract";
import { checkVideoJob, type VideoJobCheck } from "./api";
import { useKoVideo } from "./flag-context";
import {
  forgetVideoJob,
  isVideoJobsKey,
  readVideoJobs,
  rememberVideoJob,
  type StoredVideoJob,
  VIDEO_JOBS_EVENT,
} from "./video-jobs";

/* A hidden tab still polls, slowly: the job moves on only while something
   polls it, and this tab may be the only thing that does. */
export const VIDEO_WATCH_HIDDEN_INTERVAL_MS = 30_000;

export interface LiveVideoJob extends StoredVideoJob {
  progress: VideoProgress | null;
}

export interface FailedVideo extends StoredVideoJob {
  /** Owner-safe copy only (ownerSafeFailure). */
  error: string;
}

export interface FinishedVideo {
  brandId: string;
  /** Set only for a slideshow, so its set's button can say it is done. */
  setId?: string;
  video: SerializedVideo;
}

export interface VideoJobs {
  enabled: boolean;
  live: LiveVideoJob[];
  /** Videos whose job finished while this tab watched, newest first. */
  finished: FinishedVideo[];
  failed: FailedVideo[];
  track: (job: Omit<StoredVideoJob, "startedAt">) => void;
  /** Polls forward a pending row this tab did not start (another device, a
   *  teammate, a tab that was closed): nothing else moves its job on. */
  adopt: (brandId: string, video: SerializedVideo) => void;
  dismissFailure: (videoId: string) => void;
  /** A gallery on screen for this brand shows its own outcome, so the
   *  dashboard-wide toast stays quiet for it. Returns the release. */
  watchBrand: (brandId: string) => () => void;
  /** When each kind's hourly limit lifts (ms since epoch), as the route
   *  last said. Shared, so every button of that kind waits it out. */
  rateLimitedUntil: Partial<Record<VideoKind, number>>;
  noteRateLimit: (kind: VideoKind, retryAfterSeconds: number) => void;
}

const INERT: VideoJobs = {
  enabled: false,
  live: [],
  finished: [],
  failed: [],
  track: () => {},
  adopt: () => {},
  dismissFailure: () => {},
  watchBrand: () => () => {},
  rateLimitedUntil: {},
  noteRateLimit: () => {},
};

const VideoJobsContext = createContext<VideoJobs>(INERT);

export function useVideoJobs(): VideoJobs {
  return useContext(VideoJobsContext);
}

function isHidden(): boolean {
  return (
    typeof document !== "undefined" && document.visibilityState === "hidden"
  );
}

/** Merges the stored list into what is live, keeping progress already
 *  known: another tab or a reload adds jobs, it never resets a wait. */
function mergeStored(
  live: LiveVideoJob[],
  stored: StoredVideoJob[],
  ended: ReadonlySet<string>,
): LiveVideoJob[] {
  const byId = new Map(live.map((job) => [job.jobId, job]));
  const next = stored
    .filter((job) => !ended.has(job.jobId))
    .map((job) => byId.get(job.jobId) ?? { ...job, progress: null });
  return next.length === live.length && next.every((job, i) => job === live[i])
    ? live
    : next;
}

export function VideoJobsProvider({ children }: { children: React.ReactNode }) {
  const { enabled } = useKoVideo();
  /* Held in a ref so the poll loop never restarts (and polls at once)
     because a render handed back a new router object. */
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const [live, setLive] = useState<LiveVideoJob[]>([]);
  const [finished, setFinished] = useState<FinishedVideo[]>([]);
  const [failed, setFailed] = useState<FailedVideo[]>([]);
  const liveRef = useRef(live);
  liveRef.current = live;
  /* Jobs this tab saw end, so a stale storage read in the same tick cannot
     bring one back. */
  const ended = useRef(new Set<string>());
  const watchers = useRef(new Map<string, number>());
  const [rateLimitedUntil, setRateLimitedUntil] = useState<
    Partial<Record<VideoKind, number>>
  >({});

  const syncFromStorage = useCallback(() => {
    setLive((current) => mergeStored(current, readVideoJobs(), ended.current));
  }, []);

  useEffect(() => {
    if (!enabled) return;
    syncFromStorage();
    const onStorage = (e: StorageEvent) => {
      if (isVideoJobsKey(e.key)) syncFromStorage();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(VIDEO_JOBS_EVENT, syncFromStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(VIDEO_JOBS_EVENT, syncFromStorage);
    };
  }, [enabled, syncFromStorage]);

  const settle = useCallback((job: LiveVideoJob, check: VideoJobCheck) => {
    if (check.state === "running") {
      if (!check.progress) return;
      const progress = check.progress;
      setLive((current) =>
        current.map((j) =>
          j.jobId === job.jobId && j.progress?.stage !== progress.stage
            ? { ...j, progress }
            : j,
        ),
      );
      return;
    }
    if (check.state === "unreachable") return;
    ended.current.add(job.jobId);
    forgetVideoJob(job.jobId);
    setLive((current) => current.filter((j) => j.jobId !== job.jobId));
    const watched = (watchers.current.get(job.brandId) ?? 0) > 0;
    if (check.state === "succeeded") {
      setFinished((current) => [
        { brandId: job.brandId, setId: job.setId, video: check.video },
        ...current.filter((f) => f.video.id !== check.video.id),
      ]);
      if (!watched) {
        toast.success("Your video is ready.", {
          action: {
            label: "View",
            onClick: () => routerRef.current.push("/design-studio"),
          },
        });
      }
    } else if (check.state === "failed") {
      setFailed((current) => [
        { ...job, error: check.error },
        ...current.filter((f) => f.videoId !== job.videoId),
      ]);
      if (!watched) toast.error(check.error);
    }
  }, []);

  const hasLive = live.length > 0;
  useEffect(() => {
    if (!enabled || !hasLive) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    const tick = async () => {
      if (inFlight || stopped) return;
      inFlight = true;
      try {
        const jobs = liveRef.current;
        const checks = await Promise.all(
          jobs.map((job) => checkVideoJob(job.jobId)),
        );
        if (stopped) return;
        for (const [i, job] of jobs.entries()) settle(job, checks[i]);
      } finally {
        inFlight = false;
        schedule();
      }
    };
    const schedule = () => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(
        tick,
        isHidden()
          ? VIDEO_WATCH_HIDDEN_INTERVAL_MS
          : VIDEO_LIMITS.clientPollIntervalMs,
      );
    };
    const onVisible = () => {
      if (!isHidden()) {
        clearTimeout(timer);
        void tick();
      }
    };

    void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, hasLive, settle]);

  const track = useCallback((job: Omit<StoredVideoJob, "startedAt">) => {
    const stored = rememberVideoJob(job);
    setLive((current) => [
      ...current.filter((j) => j.jobId !== stored.jobId),
      { ...stored, progress: null },
    ]);
  }, []);

  const adopt = useCallback((brandId: string, video: SerializedVideo) => {
    const jobId = video.jobId;
    if (video.status !== "pending" || !jobId) return;
    if (ended.current.has(jobId)) return;
    if (liveRef.current.some((j) => j.jobId === jobId)) return;
    const now = Date.now();
    const created = Date.parse(video.createdAt);
    const stored = rememberVideoJob(
      {
        jobId,
        videoId: video.id,
        brandId,
        kind: video.kind,
        aspect: video.aspect,
        ...(video.setId ? { setId: video.setId } : {}),
      },
      now,
      Number.isFinite(created) ? Math.min(created, now) : now,
    );
    setLive((current) =>
      current.some((j) => j.jobId === jobId)
        ? current
        : [...current, { ...stored, progress: null }],
    );
  }, []);

  const dismissFailure = useCallback((videoId: string) => {
    setFailed((current) => current.filter((f) => f.videoId !== videoId));
  }, []);

  const watchBrand = useCallback((brandId: string) => {
    watchers.current.set(brandId, (watchers.current.get(brandId) ?? 0) + 1);
    return () => {
      const count = (watchers.current.get(brandId) ?? 1) - 1;
      if (count <= 0) watchers.current.delete(brandId);
      else watchers.current.set(brandId, count);
    };
  }, []);

  const noteRateLimit = useCallback(
    (kind: VideoKind, retryAfterSeconds: number) => {
      setRateLimitedUntil((current) => ({
        ...current,
        [kind]: Date.now() + retryAfterSeconds * 1000,
      }));
    },
    [],
  );

  const value = useMemo<VideoJobs>(
    () =>
      enabled
        ? {
            enabled,
            live,
            finished,
            failed,
            track,
            adopt,
            dismissFailure,
            watchBrand,
            rateLimitedUntil,
            noteRateLimit,
          }
        : INERT,
    [
      enabled,
      live,
      finished,
      failed,
      track,
      adopt,
      dismissFailure,
      watchBrand,
      rateLimitedUntil,
      noteRateLimit,
    ],
  );

  return (
    <VideoJobsContext.Provider value={value}>
      {children}
    </VideoJobsContext.Provider>
  );
}
