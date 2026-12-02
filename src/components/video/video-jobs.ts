/**
 * The video jobs this browser started and has not seen end. A video job
 * moves on only while something polls it, so this list is what lets a wait
 * pick up again after the owner leaves the page or reloads it.
 */
import {
  VIDEO_KINDS,
  VIDEO_LIMITS,
  type VideoKind,
  type VideoOutputAspect,
} from "@/lib/video/contract";

export interface StoredVideoJob {
  jobId: string;
  videoId: string;
  brandId: string;
  kind: VideoKind;
  aspect: VideoOutputAspect | null;
  /** Slideshow only: the set it was made from, so its button shows busy. */
  setId?: string;
  /** ms since epoch. */
  startedAt: number;
}

const KEY = "koos.video.jobs.v1";

/* Past the provider's ceiling the server has failed the job. Three times
   it leaves room for a slow compose after a late finish; past that a poll
   only gets the job's end or its 404. */
export const VIDEO_JOB_TTL_MS = VIDEO_LIMITS.providerCeilingMs * 3;

export const VIDEO_JOBS_EVENT = "koos:video-jobs";

function isStoredVideoJob(value: unknown): value is StoredVideoJob {
  if (!value || typeof value !== "object") return false;
  const job = value as Record<string, unknown>;
  return (
    typeof job.jobId === "string" &&
    typeof job.videoId === "string" &&
    typeof job.brandId === "string" &&
    (VIDEO_KINDS as readonly unknown[]).includes(job.kind) &&
    (job.aspect === null || typeof job.aspect === "string") &&
    (job.setId === undefined || typeof job.setId === "string") &&
    typeof job.startedAt === "number"
  );
}

/* Storage can be missing or throw (private mode, blocked site data). The
   job still runs while this tab polls it; it just will not be picked up
   again after a reload. */
export function readVideoJobs(now = Date.now()): StoredVideoJob[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed
          .filter(isStoredVideoJob)
          .filter((job) => now - job.startedAt < VIDEO_JOB_TTL_MS)
      : [];
  } catch {
    return [];
  }
}

function writeVideoJobs(jobs: StoredVideoJob[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(jobs));
  } catch {
    /* See readVideoJobs. */
  }
  try {
    window.dispatchEvent(new Event(VIDEO_JOBS_EVENT));
  } catch {
    /* No window events in this environment. */
  }
}

/** `startedAt` is when the job began, if earlier than now: a job picked up
 *  from the gallery keeps its real age, so its wait and its TTL are true. */
export function rememberVideoJob(
  job: Omit<StoredVideoJob, "startedAt">,
  now = Date.now(),
  startedAt = now,
): StoredVideoJob {
  const stored = { ...job, startedAt };
  writeVideoJobs([
    ...readVideoJobs(now).filter((j) => j.jobId !== job.jobId),
    stored,
  ]);
  return stored;
}

export function forgetVideoJob(jobId: string, now = Date.now()) {
  const jobs = readVideoJobs(now);
  if (jobs.some((j) => j.jobId === jobId)) {
    writeVideoJobs(jobs.filter((j) => j.jobId !== jobId));
  }
}

export function isVideoJobsKey(key: string | null): boolean {
  return key === KEY;
}
