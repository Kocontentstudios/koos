import { after } from "next/server";
import { getAuthUser } from "@/lib/auth/get-user";
import {
  checkBrandAccess,
  claimPausedGenerationJob,
  claimStaleGenerationJob,
  getGenerationJobById,
  updateGenerationJob,
} from "@/lib/db/queries";
import { resumeCalendarJob } from "@/lib/jobs/run-generation";
import {
  isPausedForResume,
  isRegenerateFrameJobInput,
  isResumableJob,
  isSequenceJobInput,
  isVideoJobInput,
  resolveStaleAction,
  resumeCountFrom,
  staleMsFor,
} from "@/lib/jobs/stale";
import { isUuid } from "@/lib/validation/uuid";
import {
  VIDEO_FAILURE_COPY as VIDEO_COPY,
  type VideoJobFailureCode,
} from "@/lib/video/contract";
import { koVideoEnabled } from "@/lib/video/flag";
import { videoClaimIsEarly } from "@/lib/video/job/checkpoint";

// Headroom for a resumed calendar or design-set slice kicked off via after().
export const maxDuration = 300;

const STALLED_ERROR = "Generation stalled. Please try again.";
const RESUME_ERROR = "Generation could not be resumed. Please try again.";

type ClaimedJob = NonNullable<
  Awaited<ReturnType<typeof claimPausedGenerationJob>>
>;
type PolledJob = NonNullable<Awaited<ReturnType<typeof getGenerationJobById>>>;

/**
 * Fails a job for good. What a design job that bills frames left behind is
 * settled too (KOOS-AI-002 H7): a set's frames on show are billed and the
 * ones never drawn are marked failed, and a frame regenerate's new row is
 * marked failed, since nothing will come back to them.
 */
async function failJob(
  job: PolledJob | ClaimedJob,
  error: string,
  videoCode: VideoJobFailureCode = "transient",
) {
  /* A video job is failed in its own words (VIDEO_FAILURE_COPY) and its
     row settled, so the clip stops holding its quota unit (KO video H2). */
  if (job.kind === "video_render") {
    const { failVideoJobWith, productionVideoJobDeps } = await import(
      "@/lib/video/job/route-glue"
    );
    await failVideoJobWith(job, videoCode, error, productionVideoJobDeps());
    return;
  }
  await updateGenerationJob(job.id, { status: "failed", error });
  if (
    job.kind === "design_render" &&
    (isSequenceJobInput(job.input) || isRegenerateFrameJobInput(job.input))
  ) {
    const { settleFrameJobOnFailure } = await import(
      "@/lib/jobs/run-design-sequence"
    );
    await settleFrameJobOnFailure(job, error);
  }
}

/* The poll checked access before claiming, but a revoke can land between that
   check and this callback; checking again here, after the claim and right
   before the spend, closes that window. */
async function resumeIfStillAllowed(claimed: ClaimedJob, userId: string) {
  const access = await checkBrandAccess(
    userId,
    claimed.brandId,
    "manage_content",
  );
  if (!access.ok) {
    await failJob(claimed, access.error, "access");
    return;
  }
  await resumeClaimedJob(claimed);
}

/** Continues a claimed job with the work its kind and input name. */
async function resumeClaimedJob(claimed: ClaimedJob) {
  if (claimed.kind === "calendar") {
    await resumeCalendarJob(claimed);
    return;
  }
  if (claimed.kind === "design_render" && isSequenceJobInput(claimed.input)) {
    /* Loaded only here: the render pipeline is heavy, and every other poll
       of this route never needs it. */
    const { resumeDesignSequenceJob } = await import(
      "@/lib/jobs/run-design-sequence"
    );
    await resumeDesignSequenceJob(claimed);
    return;
  }
  if (claimed.kind === "video_render" && isVideoJobInput(claimed.input)) {
    /* Loaded only here, like the set pipeline: ffmpeg and the overlay
       renderer are needed by a video poll alone. */
    const { runVideoJobSlice, productionVideoJobDeps } = await import(
      "@/lib/video/job/route-glue"
    );
    await runVideoJobSlice(claimed, productionVideoJobDeps());
    return;
  }
  await updateGenerationJob(claimed.id, {
    status: "failed",
    error: RESUME_ERROR,
  });
}

/** What the poller is told a failed job's error is: a video job's owner
 *  copy (VIDEO_FAILURE_COPY), never the raw access or stall text. */
function failedError(
  job: PolledJob,
  error: string,
  videoCode: VideoJobFailureCode,
): string {
  if (job.kind !== "video_render") return error;
  return VIDEO_COPY[videoCode];
}

/* A video's player URLs are signed per request (SerializedVideo.url), so a
   finished video job is answered from its row rather than the URLs signed
   when it finished, which expire. */
async function succeededResult(job: PolledJob): Promise<unknown> {
  if (job.kind !== "video_render") return job.result;
  const { freshVideoJobResult } = await import("@/lib/video/job/route-glue");
  return (await freshVideoJobResult(job.result, job.brandId)) ?? job.result;
}

/**
 * Who may read (and so drive) a job. Its starter, always. A video job also
 * any member who can manage the brand: it moves on only while something
 * polls it, and a teammate's gallery or the starter's other device must be
 * able to carry a clip the starter's tab stopped polling, or a finished
 * paid clip is thrown away at the abandoned-job sweep (integration round 1
 * B2). With FEATURE_KO_VIDEO off a video job is not there at all.
 */
async function mayPoll(job: PolledJob, userId: string): Promise<boolean> {
  if (job.kind === "video_render" && !koVideoEnabled()) return false;
  if (job.userId === userId) return true;
  if (job.kind !== "video_render") return false;
  const access = await checkBrandAccess(userId, job.brandId, "manage_content");
  return access.ok;
}

/** In-flight progress parked in the result column by executeGenerationJob. */
function progressFrom(result: unknown): unknown {
  if (result && typeof result === "object" && "progress" in result) {
    return (result as { progress: unknown }).progress;
  }
  return null;
}

/**
 * Poll a generation job's status. Owned jobs only; 404 for anything else so
 * job ids don't leak existence. The `result` payload is included once the
 * job succeeds; while the job runs, `progress` carries the worker's last
 * reported step.
 *
 * This route is also the resume driver for checkpointed jobs (calendars, and
 * carousels or presentations built as sets of frames): when
 * the worker's heartbeat goes silent (serverless 300s kill, deploy), the
 * poll atomically claims the job and relaunches the remaining work from its
 * checkpoint via after() — bounded by MAX_RESUMES, after which the job
 * fails for real. Non-resumable kinds keep the original stale→fail window.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { dbUser } = await getAuthUser();
  if (!dbUser) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { id } = await params;
  if (!isUuid(id)) {
    return Response.json({ error: "Job not found" }, { status: 404 });
  }
  const job = await getGenerationJobById(id);
  if (!job || !(await mayPoll(job, dbUser.id))) {
    return Response.json({ error: "Job not found" }, { status: 404 });
  }

  const resumable = isResumableJob(job);
  const action = resolveStaleAction(
    {
      kind: job.kind,
      status: job.status,
      updatedAt: job.updatedAt,
      resumeCount: resumeCountFrom(job.result),
      resumable,
    },
    Date.now(),
  );

  /* Resuming spends model credit and a finished job hands over its output,
     so both re-check access: a workspace revoked (or a member removed)
     mid-job must neither keep paying for the slices still to come nor
     collect the result. A poll of a job still running stays cheap. */
  const resumes = isPausedForResume(job.result) || action === "resume";
  if (resumes || job.status === "succeeded") {
    const access = await checkBrandAccess(
      dbUser.id,
      job.brandId,
      "manage_content",
    );
    if (!access.ok && !resumes) {
      return Response.json({ error: access.error }, { status: access.status });
    }
    if (!access.ok) {
      await failJob(job, access.error, "access");
      return Response.json({
        status: "failed",
        kind: job.kind,
        result: null,
        error: failedError(job, access.error, "access"),
      });
    }
  }

  /* A video job between provider checks is paused but not yet due one
     (VIDEO_LIMITS.providerPollIntervalMs): claiming it would only park it
     again, so the client's frequent polls cost one read each. */
  if (
    job.kind === "video_render" &&
    isPausedForResume(job.result) &&
    videoClaimIsEarly(job.result, Date.now())
  ) {
    return Response.json({
      status: job.status,
      kind: job.kind,
      result: null,
      error: null,
      progress: progressFrom(job.result),
    });
  }

  // A deliberately paused job is ready now — resume without waiting for it
  // to look dead. Checked before the stale branch so a pause that also went
  // silent still takes the cheap path and keeps its resume budget.
  if (isPausedForResume(job.result)) {
    const claimed = await claimPausedGenerationJob(job.id);
    if (claimed) {
      console.log(`continuing paused generation job ${job.id}`);
      after(() =>
        resumeIfStillAllowed(claimed, dbUser.id).catch((err) => {
          console.error(
            `continuation of generation job ${job.id} crashed`,
            err,
          );
        }),
      );
    }
    return Response.json({
      status: job.status,
      kind: job.kind,
      result: null,
      error: null,
      progress: progressFrom(job.result),
    });
  }

  if (action === "fail") {
    await failJob(job, STALLED_ERROR);
    return Response.json({
      status: "failed",
      kind: job.kind,
      result: null,
      error: failedError(job, STALLED_ERROR, "transient"),
    });
  }

  if (action === "resume") {
    // The staleness condition inside the UPDATE makes concurrent pollers
    // race safely: only the winner gets a row back and relaunches.
    const claimed = await claimStaleGenerationJob(
      job.id,
      staleMsFor(job.kind, resumable),
    );
    if (claimed) {
      console.log(
        `resuming generation job ${job.id} (attempt ${resumeCountFrom(claimed.result)})`,
      );
      after(() =>
        resumeIfStillAllowed(claimed, dbUser.id).catch((err) => {
          // A crash here would otherwise be silent: the job stays "running"
          // and burns a resume attempt with no trace in the logs.
          console.error(`resume of generation job ${job.id} crashed`, err);
        }),
      );
    }
  }

  const running = job.status === "pending" || job.status === "running";
  return Response.json({
    status: job.status,
    kind: job.kind,
    result: job.status === "succeeded" ? await succeededResult(job) : null,
    error: job.status === "failed" ? job.error : null,
    progress: running ? progressFrom(job.result) : null,
  });
}
