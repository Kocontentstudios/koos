"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SerializedVideo } from "@/lib/video/contract";
import { listVideos } from "./api";
import {
  type FailedVideo,
  type LiveVideoJob,
  useVideoJobs,
} from "./jobs-context";

export type BrandVideosState =
  | { status: "loading" }
  | { status: "error"; retrying: boolean }
  | { status: "ready"; videos: SerializedVideo[] };

export interface BrandVideos {
  state: BrandVideosState;
  /** This brand's jobs still running, oldest first. */
  live: LiveVideoJob[];
  failed: FailedVideo[];
  retry: () => void;
}

/* A job that finished here has its fresh row, with URLs just minted; the
   list read earlier may still hold it as pending. */
function withFinished(
  listed: SerializedVideo[],
  finished: SerializedVideo[],
): SerializedVideo[] {
  const fresh = new Map(finished.map((v) => [v.id, v]));
  const rest = listed.filter((v) => !fresh.has(v.id));
  return [...finished, ...rest];
}

/**
 * The brand's videos for a gallery: the list route's read, the videos this
 * tab watched finish since, and the jobs still running. Loading, error and
 * ready are distinct states; an empty ready list is the only "none yet".
 */
export function useBrandVideos(brandId: string): BrandVideos {
  const jobs = useVideoJobs();
  const [state, setState] = useState<BrandVideosState>({ status: "loading" });
  const attempt = useRef(0);
  const { enabled, watchBrand } = jobs;

  const load = useCallback(async () => {
    const current = ++attempt.current;
    const outcome = await listVideos(brandId);
    if (current !== attempt.current) return;
    setState(
      outcome.ok
        ? { status: "ready", videos: outcome.videos }
        : { status: "error", retrying: false },
    );
  }, [brandId]);

  useEffect(() => {
    if (!enabled) return;
    setState({ status: "loading" });
    void load();
  }, [enabled, load]);

  useEffect(
    () => (enabled ? watchBrand(brandId) : undefined),
    [enabled, watchBrand, brandId],
  );

  const retry = useCallback(() => {
    setState((s) => (s.status === "error" ? { ...s, retrying: true } : s));
    void load();
  }, [load]);

  const finished = useMemo(
    () =>
      jobs.finished.filter((f) => f.brandId === brandId).map((f) => f.video),
    [jobs.finished, brandId],
  );
  const live = useMemo(
    () => jobs.live.filter((job) => job.brandId === brandId),
    [jobs.live, brandId],
  );
  const failed = useMemo(
    () => jobs.failed.filter((job) => job.brandId === brandId),
    [jobs.failed, brandId],
  );

  /* A pending row this tab is not polling (started on another device, by a
     teammate, or in a tab since closed) is picked up here: its job moves on
     only while something polls it (integration round 1 B2). */
  const { adopt } = jobs;
  const finishedHere = useMemo(
    () =>
      new Set([...finished.map((v) => v.id), ...failed.map((f) => f.videoId)]),
    [finished, failed],
  );
  useEffect(() => {
    if (!enabled || state.status !== "ready") return;
    for (const video of state.videos) {
      if (
        video.status === "pending" &&
        video.jobId &&
        !finishedHere.has(video.id)
      )
        adopt(brandId, video);
    }
  }, [enabled, state, finishedHere, adopt, brandId]);

  const merged = useMemo<BrandVideosState>(() => {
    if (state.status !== "ready") return state;
    const liveIds = new Set(live.map((job) => job.videoId));
    const failedIds = new Set(failed.map((job) => job.videoId));
    /* A row the list read as pending is shown by its job's card while that
       job runs here, and by its failure card once it fails. One pending with
       no in-flight job is settled by the list route's sweep and keeps a
       plain card until then.
       A failed row from an earlier visit was never charged and has nothing
       to show, so the gallery leaves it out. */
    const videos = withFinished(state.videos, finished).filter(
      (v) =>
        !liveIds.has(v.id) && !failedIds.has(v.id) && v.status !== "failed",
    );
    return { status: "ready", videos };
  }, [state, finished, live, failed]);

  return { state: merged, live, failed, retry };
}
