import { join } from "node:path";
import {
  estimatedCostUsd,
  nativeAspectFor,
  needsSquareCrop,
  type VideoPollResult,
} from "@/lib/ai/video/types";
import type { VideoGenerationRow } from "@/lib/db/queries/video";
import {
  type PlanVideoResult,
  type ProductVideoJobInput,
  type SlideshowVideoJobInput,
  VIDEO_LIMITS,
  VIDEO_TRACE_EVENT,
  type VideoFidelity,
  type VideoGenerationSpec,
  type VideoJobFailureCode,
  type VideoJobResult,
  type VideoOutputAspect,
  type VideoProbe,
  type VideoRenderTrace,
  type VideoUsageMetadata,
} from "@/lib/video/contract";
import type { EndCardFits } from "@/lib/video/plan/end-card-fit";
import {
  checkEndCardContact,
  parseOwnerContact,
} from "@/lib/video/plan/owner-contact";
import { planRefusalReason } from "@/lib/video/plan/validate";
import {
  progressFor,
  providerPollDue,
  readCheckpoint,
  readVideoJobInput,
  type StoredVideoCheckpoint,
} from "./checkpoint";
import {
  adapterImage,
  fidelityFrom,
  fidelitySampleTimes,
  isVideoKeyFor,
  pickVideoAdapter,
  probeProblems,
  subjectInClip,
  videoObjectKey,
} from "./checks";
import type { LoadedPhoto, VideoComposer, VideoJobDeps } from "./deps";
import {
  failureFrom,
  ownerCopy,
  providerFailure,
  VideoJobFailure,
} from "./failure";
import { serializeVideo } from "./serialize";

/**
 * The video_render job (CONTRACT.md "Job stages and poll transitions").
 *
 * No call here waits on the provider. A slice does one stage's work, parks
 * the checkpoint with `paused: true` and returns; the next /api/jobs/[id]
 * poll claims the job (claimPausedGenerationJob) and runs the next slice.
 * Every way a job ends goes through succeed or failVideoJob, which settle
 * the video_generations row once (so the trace and the usage row are
 * written once) and free the quota unit by leaving pending.
 */

export interface VideoJobRow {
  id: string;
  userId: string;
  brandId: string;
  input: unknown;
  result: unknown;
  createdAt: Date;
}

/** Refreshes updatedAt while a slice works, so the poll route's stale
 *  window (CALENDAR_STALE_MS, 75s) never mistakes a long compose for a dead
 *  worker. */
const HEARTBEAT_MS = 20_000;

/** A job nobody has polled for this long is abandoned: past the provider
 *  ceiling with room for a compose, so a live job is never swept. */
export const ABANDONED_VIDEO_MS =
  VIDEO_LIMITS.providerCeilingMs + 5 * 60 * 1000;

/** The most a provider clip may be. Veo's 8s 1080p clips are about 10 MB. */
export const MAX_CLIP_BYTES = 200 * 1024 * 1024;

type Outcome =
  | { type: "pause"; checkpoint: StoredVideoCheckpoint }
  | { type: "done" };

interface Slice {
  job: VideoJobRow;
  row: VideoGenerationRow;
  checkpoint: StoredVideoCheckpoint;
  deps: VideoJobDeps;
}

const pause = (checkpoint: StoredVideoCheckpoint): Outcome => ({
  type: "pause",
  checkpoint,
});

function withoutPause(
  checkpoint: StoredVideoCheckpoint,
): StoredVideoCheckpoint {
  const { paused: _paused, ...rest } = checkpoint;
  return rest;
}

/* ------------------------------------------------------------- trace */

function traceOf(
  row: VideoGenerationRow,
  job: VideoJobRow,
  outcome: VideoRenderTrace["outcome"],
  now: number,
): VideoRenderTrace {
  return {
    videoId: row.id,
    kind: row.kind,
    provider: row.provider as VideoRenderTrace["provider"],
    model: row.model,
    aspect: row.aspect as VideoOutputAspect,
    durationS: row.durationS ?? 0,
    hasAudio: row.hasAudio,
    ms: Math.max(0, now - job.createdAt.getTime()),
    outcome,
  };
}

export function traceLine(trace: VideoRenderTrace): string {
  return `${VIDEO_TRACE_EVENT} ${JSON.stringify(trace)}`;
}

/* --------------------------------------------------------- endings */

/**
 * Ends a job badly. The provider's words go to the log only; the row and
 * the job carry VIDEO_FAILURE_COPY. Nothing is charged: no usage row, and
 * the row leaves pending, so it stops holding its quota unit.
 */
export async function failVideoJob({
  job,
  videoId,
  failure,
  deps,
  untracedSuccess = false,
}: {
  job: VideoJobRow;
  videoId: string | null;
  failure: VideoJobFailure;
  deps: VideoJobDeps;
  /** The checkpoint's settleUnconfirmed: a succeeded row found here has
   *  no trace yet. */
  untracedSuccess?: boolean;
}): Promise<void> {
  deps.logError(
    `video job ${job.id} failed (${failure.code}): ${failure.detail}`,
  );
  const error = ownerCopy(failure.code);
  let settleFailed = false;
  let settled: VideoGenerationRow | null = null;
  if (videoId) {
    try {
      settled = await deps.db.settleVideo(videoId, { status: "failed", error });
    } catch (err) {
      deps.logError(`video ${videoId}: settling the failure failed`, err);
      /* A settle can commit and still throw (the reply was lost): the row
         read back says which, so its trace is written once either way. */
      const row = await deps.db.getVideo(videoId).catch(() => null);
      if (!row || row.status === "pending") settleFailed = true;
      else if (row.status === "failed" && row.error === error) settled = row;
    }
  }
  /* The row already had its ending (a slice settled it succeeded and died
     before updating the job): the job follows the row, so an owner is
     never told a clip failed that the quota counted as made. */
  if (videoId && !settled && !settleFailed) {
    const row = await deps.db.getVideo(videoId).catch(() => null);
    if (row && row.status !== "pending") {
      await reconcileSettled(job, row, deps, untracedSuccess).catch((err) => {
        deps.logError(
          `video job ${job.id}: reconciling with its row failed`,
          err,
        );
      });
      return;
    }
  }
  await deps.db
    .updateJob(job.id, { status: "failed", error, result: null })
    .catch((err) => {
      deps.logError(`video job ${job.id}: recording the failure failed`, err);
    });
  if (settled) {
    deps.log(traceLine(traceOf(settled, job, failure.code, deps.now())));
  }
}

async function succeed(
  slice: Slice,
  done: {
    videoPath: string;
    posterPath: string;
    probe: VideoProbe;
    spec: VideoGenerationSpec;
    providerSeconds: number;
    estimatedCostUsd: number;
  },
): Promise<Outcome> {
  const { job, row, deps } = slice;
  const videoKey = videoObjectKey(job.brandId, row.id, "video");
  const posterKey = videoObjectKey(job.brandId, row.id, "poster");
  const [videoBytes, posterBytes] = await Promise.all([
    deps.readFile(done.videoPath),
    deps.readFile(done.posterPath),
  ]);
  await Promise.all([
    deps.storage.upload(videoKey, videoBytes, "video/mp4"),
    deps.storage.upload(posterKey, posterBytes, "image/jpeg"),
  ]);
  const now = deps.now();
  const metadata: VideoUsageMetadata = {
    videoId: row.id,
    videoKind: row.kind,
    provider: row.provider as VideoUsageMetadata["provider"],
    model: row.model,
    aspect: row.aspect as VideoOutputAspect,
    providerSeconds: done.providerSeconds,
    estimatedCostUsd: done.estimatedCostUsd,
    hasAudio: done.probe.hasAudio,
    ms: Math.max(0, now - job.createdAt.getTime()),
  };
  if (slice.checkpoint.settleUnconfirmed) {
    slice.checkpoint.settleUnconfirmed = false;
    await saveCheckpoint(slice);
  }
  const settled = await settledOrReadBack(slice, videoKey, () =>
    deps.db.settleVideo(
      row.id,
      {
        status: "succeeded",
        error: null,
        videoKey,
        posterKey,
        width: done.probe.width,
        height: done.probe.height,
        durationS: done.probe.durationS,
        hasAudio: done.probe.hasAudio,
        spec: done.spec,
      },
      { userId: job.userId, brandId: job.brandId, metadata },
    ),
  );
  /* Someone else ended the job first (the abandoned sweep): what they
     wrote stands, and this slice charges nothing. */
  if (!settled) return { type: "done" };
  /* The trace goes out before the job update: a slice that dies between
     the two is reconciled from the row, which writes no second trace. */
  deps.log(traceLine(traceOf(settled, job, "succeeded", now)));
  await deps.db.updateJob(job.id, {
    status: "succeeded",
    result: await succeededResult(settled, deps),
    error: null,
  });
  return { type: "done" };
}

/**
 * A success settle that throws may still have committed (the reply was
 * lost). The row read back decides: settled with this clip means the slice
 * goes on to the trace and the job; still pending means the error stands
 * and the stage is tried again. When the row cannot be read either, the
 * checkpoint says so, and the slice that later finds the row settled
 * writes the trace (round-3 L6).
 */
async function settledOrReadBack(
  slice: Slice,
  videoKey: string,
  settle: () => Promise<VideoGenerationRow | null>,
): Promise<VideoGenerationRow | null> {
  try {
    return await settle();
  } catch (err) {
    const row = await slice.deps.db.getVideo(slice.row.id).catch(() => {
      slice.checkpoint.settleUnconfirmed = true;
      return undefined;
    });
    if (!row || row.status === "pending") throw err;
    return row.status === "succeeded" && row.videoKey === videoKey ? row : null;
  }
}

async function succeededResult(
  row: VideoGenerationRow,
  deps: VideoJobDeps,
): Promise<VideoJobResult> {
  return {
    kind: "video",
    videoId: row.id,
    video: await serializeVideo(row, deps.sign),
  };
}

/** A row that is no longer pending already has its ending; the job is
 *  brought in line with it rather than run again. */
async function reconcileSettled(
  job: VideoJobRow,
  row: VideoGenerationRow,
  deps: VideoJobDeps,
  untracedSuccess = false,
) {
  if (row.status === "succeeded") {
    await deps.db.updateJob(job.id, {
      status: "succeeded",
      result: await succeededResult(row, deps),
      error: null,
    });
    if (untracedSuccess) {
      deps.log(traceLine(traceOf(row, job, "succeeded", deps.now())));
    }
    return;
  }
  await deps.db.updateJob(job.id, {
    status: "failed",
    error: row.error ?? ownerCopy("transient"),
    result: null,
  });
}

/* --------------------------------------------------------- product */

async function loadProductContext(video: ProductVideoJobInput, slice: Slice) {
  return slice.deps.context({
    brandId: slice.job.brandId,
    briefId: video.briefId,
    freeform: video.prompt,
  });
}

async function loadPhoto(
  video: ProductVideoJobInput,
  slice: Slice,
): Promise<LoadedPhoto | null> {
  return video.imageKey
    ? slice.deps.loadPhoto(video.imageKey, slice.job.brandId)
    : null;
}

async function saveCheckpoint(slice: Slice) {
  await slice.deps.db.updateJob(slice.job.id, {
    status: "running",
    result: withoutPause(slice.checkpoint),
  });
}

/** A planning model call that throws (an overload, a timeout) is ours and
 *  is tried again on the next poll, as a transient submit is. */
export const MAX_PLAN_ATTEMPTS = 2;

function retryPlanning(slice: Slice, failure: VideoJobFailure): Outcome {
  const { checkpoint, deps } = slice;
  if (failure.code !== "transient") throw failure;
  checkpoint.planAttempts = (checkpoint.planAttempts ?? 0) + 1;
  if (checkpoint.planAttempts >= MAX_PLAN_ATTEMPTS) {
    throw new VideoJobFailure(
      "transient",
      `planning failed ${checkpoint.planAttempts} times: ${failure.detail}`,
    );
  }
  deps.logError(
    `video job ${slice.job.id}: planning attempt ${checkpoint.planAttempts} failed, retrying: ${failure.detail}`,
  );
  return pause(checkpoint);
}

/**
 * A plan still breaking its rules after the repair. The owner is told to
 * change their brief ("plan") only when the brief gave the planner nothing
 * to sell; with an offering in hand, rule breaks are the model's mistakes
 * and the owner is told it was our side (CONTRACT.md: never blame the
 * owner's words for ours).
 */
export function planRefusal(planned: PlanVideoResult): VideoJobFailure {
  const reason = planRefusalReason(planned.problems);
  return planned.offering?.trim()
    ? new VideoJobFailure(
        "transient",
        `the plan kept breaking rules: ${reason}`,
      )
    : new VideoJobFailure("plan", reason);
}

/** Reserves this submit in the clip ledger, when the run keeps one, before
 *  it leaves the process: a kill mid-submit may still have billed a clip.
 *  Past the budget nothing is sent and the job fails as ours. */
function reserveLedgerClip(
  slice: Slice,
  adapter: { id: string; model: string },
  video: ProductVideoJobInput,
): string | null {
  const ledger = slice.deps.clipLedger;
  if (!ledger) return null;
  const reserved = ledger.reserve({
    provider: adapter.id,
    model: adapter.model,
    aspect: nativeAspectFor(video.aspect),
    seconds: video.durationS,
    purpose: `app job ${slice.job.id}`,
  });
  if (!reserved.ok) {
    throw new VideoJobFailure(
      "transient",
      `clip budget used up: ${reserved.used} of ${reserved.budget} live clips are in the ledger`,
    );
  }
  return reserved.id;
}

/* The clip was submitted either way; a lost settle only leaves the
   reservation without its operation id, which still counts against the
   budget. It must never fail a job whose clip is already being made. */
function settleLedgerClip(
  slice: Slice,
  id: string,
  operation: { operationId: string },
): void {
  try {
    slice.deps.clipLedger?.settle(id, operation.operationId);
  } catch (err) {
    slice.deps.logError(
      `video job ${slice.job.id}: clip ledger settle failed`,
      err,
    );
  }
}

/** planning: the plan (once), then one submit. */
async function planAndSubmit(
  video: ProductVideoJobInput,
  slice: Slice,
): Promise<Outcome> {
  const { deps, checkpoint } = slice;
  const photo = await loadPhoto(video, slice);
  /* Before the plan: with no provider that can film this, the plan's model
     call would be spent on a clip that can never be made (integration
     round 1 L2). */
  const adapter = pickVideoAdapter(deps.adapters(), {
    aspect: video.aspect,
    durationS: video.durationS,
    withImage: Boolean(photo),
  });
  if (!adapter) {
    throw new VideoJobFailure(
      "transient",
      `no configured video provider films ${video.aspect} ${video.durationS}s${photo ? " from a photo" : ""}`,
    );
  }
  if (!checkpoint.plan) {
    const context = await loadProductContext(video, slice);
    let product = "";
    if (photo && checkpoint.photo === undefined) {
      const look = await deps.lookAtPhoto(photo.bytes);
      product = look?.description.split(",")[0]?.trim() ?? "";
      checkpoint.photo = {
        width: photo.width,
        height: photo.height,
        subject: look?.subject ?? null,
        product,
      };
    }
    let fits: EndCardFits;
    try {
      fits = await deps.endCardFits(video.aspect, context);
    } catch (err) {
      return retryPlanning(slice, failureFrom(err, "transient"));
    }
    /* The route checked this contact with the same fit. Checked again here
       because the brand's font may have changed since, and a contact that
       wraps is refused, never printed over two lines. */
    const owner = await checkEndCardContact(
      video.endCardContact ?? null,
      fits.contact,
    );
    if (!owner.ok) throw new VideoJobFailure("contact", owner.error);
    let planned: PlanVideoResult;
    try {
      planned = await deps.plan(
        {
          context,
          aspect: video.aspect,
          durationS: video.durationS,
          image: photo
            ? { bytes: photo.bytes, contentType: photo.contentType }
            : null,
          endCardContact: owner.contact?.text ?? null,
        },
        fits.cta,
      );
    } catch (err) {
      return retryPlanning(slice, failureFrom(err, "transient"));
    }
    if (planned.problems.length > 0) {
      throw planRefusal(planned);
    }
    checkpoint.plan = planned.plan;
    /* The brief's own name for the product is a better thing to look for in
       the frames than the look's few words, when the brief gives one. */
    if (checkpoint.photo && planned.offering) {
      checkpoint.photo.product = planned.offering;
    }
    await saveCheckpoint(slice);
  }

  if (checkpoint.attempts >= VIDEO_LIMITS.maxSubmitAttempts) {
    throw new VideoJobFailure("transient", "submit attempts used up");
  }
  /* Counted before the call: a slice killed mid-submit may have started a
     paid clip, so the resume must see the attempt was spent. */
  checkpoint.attempts += 1;
  await saveCheckpoint(slice);

  const plan = checkpoint.plan;
  const audio = video.audio && adapter.supportsAudio;
  const ledgered = reserveLedgerClip(slice, adapter, video);
  const submitted = await adapter
    .submit({
      prompt: plan.motionPrompt,
      negativePrompt: plan.negativePrompt,
      aspect: nativeAspectFor(video.aspect),
      durationS: video.durationS,
      image: adapterImage(photo, adapter),
      audio,
    })
    .catch((err: unknown) => ({
      ok: false as const,
      reason: "transient" as const,
      detail: failureFrom(err, "transient").detail,
    }));

  if (submitted.ok) {
    if (ledgered) settleLedgerClip(slice, ledgered, submitted.operation);
    checkpoint.operation = submitted.operation;
    checkpoint.stage = "submitted";
    checkpoint.progress = progressFor("product", "submitted");
    checkpoint.pollFailures = 0;
    /* The first status check waits one interval: a clip is never ready the
       instant it is submitted. */
    checkpoint.lastPolledAt = new Date(deps.now()).toISOString();
    checkpoint.pricing = adapter.pricing;
    checkpoint.audioRequested = audio;
    await deps.db.updatePendingVideo(slice.row.id, {
      provider: adapter.id,
      model: submitted.operation.model,
      watermark: adapter.watermark,
    });
    return pause(checkpoint);
  }
  if (
    submitted.reason === "transient" &&
    checkpoint.attempts < VIDEO_LIMITS.maxSubmitAttempts
  ) {
    deps.logError(
      `video job ${slice.job.id}: submit ${checkpoint.attempts} failed transient, retrying: ${submitted.detail}`,
    );
    return pause(checkpoint);
  }
  throw providerFailure(submitted.reason, submitted.detail);
}

async function clipBytes(
  done: Extract<VideoPollResult, { status: "done" }>,
  deps: VideoJobDeps,
): Promise<Uint8Array> {
  const bytes = done.bytes ?? (await deps.fetchClip(done.url as string));
  if (bytes.byteLength === 0) throw new Error("the provider's clip is empty");
  if (bytes.byteLength > MAX_CLIP_BYTES) {
    throw new Error(`the provider's clip is ${bytes.byteLength} bytes`);
  }
  return bytes;
}

/* The row names the provider that holds the clip. A submit whose row
   update was lost leaves the route's choice there, so each check writes
   the parked operation's provider, model and watermark back when they
   differ: the trace, the usage row and the watermark disclosure (H8) read
   them from the row. */
async function recordOperationProvider(
  slice: Slice,
  operation: NonNullable<StoredVideoCheckpoint["operation"]>,
  adapter: { watermark: VideoGenerationRow["watermark"] },
): Promise<void> {
  const recorded = {
    provider: operation.provider,
    model: operation.model,
    watermark: adapter.watermark ?? null,
  };
  const { row } = slice;
  if (
    row.provider === recorded.provider &&
    row.model === recorded.model &&
    (row.watermark ?? null) === recorded.watermark
  ) {
    return;
  }
  await slice.deps.db.updatePendingVideo(row.id, recorded);
  Object.assign(row, recorded);
}

/** submitted: at most one provider status check per interval. */
async function pollProvider(slice: Slice): Promise<Outcome> {
  const { deps, checkpoint } = slice;
  const operation = checkpoint.operation;
  if (!operation) {
    throw new VideoJobFailure("transient", "submitted with no operation");
  }
  const now = deps.now();
  if (!providerPollDue(checkpoint, now)) return pause(checkpoint);
  checkpoint.lastPolledAt = new Date(now).toISOString();

  const pastCeiling =
    now - Date.parse(operation.submittedAt) > VIDEO_LIMITS.providerCeilingMs;
  const transientPoll = (detail: string): Outcome => {
    checkpoint.pollFailures += 1;
    if (checkpoint.pollFailures >= VIDEO_LIMITS.maxPollFailures) {
      throw new VideoJobFailure(
        "transient",
        `${checkpoint.pollFailures} status checks failed: ${detail}`,
      );
    }
    if (pastCeiling && !checkpoint.providerDoneAt) {
      throw new VideoJobFailure("timeout", `past the ceiling: ${detail}`);
    }
    deps.logError(`video job ${slice.job.id}: status check failed: ${detail}`);
    return pause(checkpoint);
  };

  const adapter = deps.adapters().find((a) => a.id === operation.provider);
  if (!adapter) return transientPoll(`${operation.provider} is not configured`);
  try {
    await recordOperationProvider(slice, operation, adapter);
  } catch (err) {
    return transientPoll(
      `recording the provider: ${failureFrom(err, "transient").detail}`,
    );
  }

  let polled: VideoPollResult;
  try {
    polled = await adapter.poll(operation);
  } catch (err) {
    return transientPoll(failureFrom(err, "transient").detail);
  }

  if (polled.status === "pending") {
    if (checkpoint.providerDoneAt) {
      return transientPoll("the provider says pending after it said done");
    }
    checkpoint.pollFailures = 0;
    if (pastCeiling) {
      throw new VideoJobFailure(
        "timeout",
        `still pending ${Math.round((now - Date.parse(operation.submittedAt)) / 1000)}s after submit`,
      );
    }
    return pause(checkpoint);
  }
  if (polled.status === "failed") {
    if (polled.reason === "transient") return transientPoll(polled.detail);
    throw providerFailure(polled.reason, polled.detail);
  }

  checkpoint.providerDoneAt ??= new Date(now).toISOString();
  /* Download, store and record as one step: a bucket or database blip
     here counts against pollFailures like any other failed check, and the
     operation stays parked, so the next poll fetches the clip again. */
  try {
    const bytes = await clipBytes(polled, deps);
    const rawKey = videoObjectKey(slice.job.brandId, slice.row.id, "raw");
    await deps.storage.upload(rawKey, bytes, polled.contentType || "video/mp4");
    await deps.db.updatePendingVideo(slice.row.id, {
      rawClipKey: rawKey,
      hasAudio: polled.hasAudio,
    });
  } catch (err) {
    return transientPoll(
      `keeping the finished clip: ${failureFrom(err, "transient").detail}`,
    );
  }
  checkpoint.clip = {
    hasAudio: polled.hasAudio,
    contentType: polled.contentType,
  };
  checkpoint.stage = "composing";
  checkpoint.progress = progressFor("product", "composing");
  checkpoint.pollFailures = 0;
  return pause(checkpoint);
}

/**
 * ffmpeg, ffprobe and the overlay render are the compose step itself: an
 * error there fails the clip as "compose" (CONTRACT.md "Error mapping").
 * Any other error while composing is the bucket or the database, which
 * runVideoJobSlice retries instead (parkThroughBlip).
 */
async function composerStep<T>(
  what: string,
  work: () => Promise<T> | T,
): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof VideoJobFailure) throw err;
    throw new VideoJobFailure(
      "compose",
      `${what}: ${failureFrom(err, "compose").detail}`,
    );
  }
}

async function requireComposer(deps: VideoJobDeps): Promise<VideoComposer> {
  const composer = await composerStep("loading the composer", () =>
    deps.composer(),
  );
  if (!composer) {
    throw new VideoJobFailure("compose", "no video composer is wired");
  }
  return composer;
}

async function inWorkDir<T>(
  deps: VideoJobDeps,
  work: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await deps.makeWorkDir();
  try {
    return await work(dir);
  } finally {
    await deps.removeWorkDir(dir).catch(() => {});
  }
}

/**
 * Rubric H7 on the provider's clip: each sampled frame is compared with the
 * owner's photo, cut to the product. A clip with no photo was never asked
 * to keep one and stays "unchecked"; a photo that cannot be compared (it
 * will not load, the judge has no answer) makes the clip "suspect", never
 * "pass".
 */
async function checkFidelity(
  video: ProductVideoJobInput,
  slice: Slice,
  composer: VideoComposer,
  { clipPath, workDir }: { clipPath: string; workDir: string },
): Promise<VideoFidelity> {
  const { deps, checkpoint } = slice;
  if (!video.imageKey) return "unchecked";
  const facts = checkpoint.photo ?? null;
  let photo: LoadedPhoto | null;
  try {
    photo = await loadPhoto(video, slice);
  } catch (err) {
    deps.logError(
      `video job ${slice.job.id}: the photo for the product check did not load`,
      err,
    );
    return "suspect";
  }
  if (!photo) return "suspect";
  const frames = await composerStep("sampling frames", () =>
    composer.extractFrames(
      clipPath,
      fidelitySampleTimes(video.durationS),
      workDir,
    ),
  );
  const reference = {
    photo: photo.bytes,
    subject: facts?.subject ?? null,
    product: facts?.product ?? "",
  };
  const verdicts = await Promise.all(
    frames.map((frame) => deps.judgeFrame(frame, reference).catch(() => null)),
  );
  const verdict = fidelityFrom(verdicts);
  if (verdict === "refuse") {
    throw new VideoJobFailure(
      "fidelity",
      `the product changed or left the frame: ${JSON.stringify(verdicts)}`,
    );
  }
  return verdict;
}

/* The owner's contact as the end card's second line prints it, trimmed
   and nothing else. Planning held it to shape and fit; it is read from the
   job input again rather than carried in the checkpoint, so a job planned
   before this existed composes the same way. */
function endCardContactOf(video: ProductVideoJobInput): string | null {
  const owner = parseOwnerContact(video.endCardContact ?? null);
  if (!owner.ok) throw new VideoJobFailure("contact", owner.error);
  return owner.contact?.text ?? null;
}

/** composing: probe, the product check, crop, overlay, ffmpeg, our own
 *  probe gate, then R2. */
async function composeProduct(
  video: ProductVideoJobInput,
  slice: Slice,
): Promise<Outcome> {
  const { deps, checkpoint, row } = slice;
  const plan = checkpoint.plan;
  if (!plan) throw new VideoJobFailure("compose", "composing with no plan");
  if (!isVideoKeyFor(row.rawClipKey, slice.job.brandId, row.id)) {
    throw new VideoJobFailure("compose", "composing with no stored clip");
  }
  const rawKey = row.rawClipKey;
  const composer = await requireComposer(deps);
  const context = await loadProductContext(video, slice);

  return inWorkDir(deps, async (workDir) => {
    const clipPath = join(workDir, "source.mp4");
    await deps.writeFile(clipPath, await deps.storage.read(rawKey));
    const source = await composerStep("probing the clip", () =>
      composer.probeVideo(clipPath),
    );
    if (!source.width || !source.height) {
      throw new VideoJobFailure("compose", "the provider's clip has no video");
    }

    /* The product check runs on the provider's clip before any compose
       work, so a clip that changed the product costs no ffmpeg time. */
    const fidelity = await checkFidelity(video, slice, composer, {
      clipPath,
      workDir,
    });

    const photo = checkpoint.photo ?? null;
    const crop = needsSquareCrop(video.aspect)
      ? await composerStep("cropping", () =>
          composer.squareCrop({
            sourceWidth: source.width,
            sourceHeight: source.height,
            subject: photo ? subjectInClip(photo.subject, photo, source) : null,
          }),
        )
      : null;
    const overlay = await composerStep("rendering the overlay", () =>
      composer.renderVideoOverlay({
        context,
        plan,
        aspect: video.aspect,
        endCardContact: endCardContactOf(video),
      }),
    );
    const composed = await composerStep("composing", () =>
      composer.composeVideo({
        clipPath,
        workDir,
        aspect: video.aspect,
        durationS: video.durationS,
        crop,
        overlay,
      }),
    );
    const problems = probeProblems(composed.probe, {
      aspect: video.aspect,
      durationS: video.durationS,
      sourceHasAudio: source.hasAudio,
    });
    if (problems.length > 0) {
      throw new VideoJobFailure("compose", `the output ${problems.join("; ")}`);
    }
    const billedWithAudio = checkpoint.audioRequested ?? source.hasAudio;
    return succeed(slice, {
      videoPath: composed.videoPath,
      posterPath: composed.posterPath,
      probe: composed.probe,
      spec: { kind: "product", plan, crop, fidelity },
      providerSeconds: video.durationS,
      estimatedCostUsd: checkpoint.pricing
        ? estimatedCostUsd(checkpoint.pricing, video.durationS, billedWithAudio)
        : 0,
    });
  });
}

/* ------------------------------------------------------- slideshow */

async function composeSlideshowVideo(
  video: SlideshowVideoJobInput,
  slice: Slice,
): Promise<Outcome> {
  const { deps } = slice;
  const source = await deps.db.slideshowSource(slice.job.brandId, video.setId);
  if (!source || source.frames.length < 2) {
    throw new VideoJobFailure("compose", "the set has fewer than two frames");
  }
  const composer = await requireComposer(deps);
  const aspect: VideoOutputAspect =
    source.kind === "presentation" ? "16:9" : "4:5";
  const frames = source.frames.slice(0, VIDEO_LIMITS.slideshowMaxFrames);

  return inWorkDir(deps, async (workDir) => {
    const placed = await Promise.all(
      frames.map(async (frame, i) => {
        const path = join(workDir, `frame-${String(i).padStart(2, "0")}.png`);
        await deps.writeFile(path, await deps.storage.read(frame.imageKey));
        return { path, holdS: VIDEO_LIMITS.slideshowHoldS[frame.role] };
      }),
    );
    const composed = await composerStep("composing the slideshow", () =>
      composer.composeSlideshow({
        frames: placed,
        crossfadeS: VIDEO_LIMITS.slideshowCrossfadeS,
        aspect,
        workDir,
      }),
    );
    const problems = probeProblems(composed.probe, {
      aspect,
      durationS: null,
      sourceHasAudio: false,
    });
    if (composed.probe.hasAudio) problems.push("carries an audio stream");
    if (problems.length > 0) {
      throw new VideoJobFailure(
        "compose",
        `the slideshow ${problems.join("; ")}`,
      );
    }
    return succeed(slice, {
      videoPath: composed.videoPath,
      posterPath: composed.posterPath,
      probe: composed.probe,
      spec: {
        kind: "slideshow",
        plan: null,
        crop: null,
        fidelity: "unchecked",
        frames: frames.map((frame, i) => ({
          generationId: frame.generationId,
          holdS: placed[i].holdS,
        })),
      },
      providerSeconds: 0,
      estimatedCostUsd: 0,
    });
  });
}

/* ----------------------------------------------------------- driver */

async function step(
  video: ProductVideoJobInput | SlideshowVideoJobInput,
  slice: Slice,
): Promise<Outcome> {
  if (video.kind === "slideshow") return composeSlideshowVideo(video, slice);
  switch (slice.checkpoint.stage) {
    case "planning":
      return planAndSubmit(video, slice);
    case "submitted":
      return pollProvider(slice);
    case "composing":
      return composeProduct(video, slice);
  }
}

/**
 * Once a clip is submitted it is paid for. A bucket or database error from
 * then on (an R2 503, a dropped connection, a usage insert that rolled the
 * settle back) is a blip, not the clip's ending: it parks the checkpoint
 * and the next poll tries the stage again, up to VIDEO_LIMITS.maxPollFailures
 * (round-3 M7). Every error we name (VideoJobFailure: the composer, the
 * product check, the provider) still ends the job at once.
 */
async function parkThroughBlip(
  err: unknown,
  job: VideoJobRow,
  checkpoint: StoredVideoCheckpoint,
  deps: VideoJobDeps,
): Promise<boolean> {
  if (err instanceof VideoJobFailure || checkpoint.stage === "planning") {
    return false;
  }
  const failures = (checkpoint.storeFailures ?? 0) + 1;
  if (failures >= VIDEO_LIMITS.maxPollFailures) return false;
  checkpoint.storeFailures = failures;
  deps.logError(
    `video job ${job.id}: ${checkpoint.stage} hit a storage or database error (${failures} of ${VIDEO_LIMITS.maxPollFailures}), trying again on the next poll`,
    err,
  );
  try {
    await deps.db.updateJob(job.id, {
      status: "running",
      result: { ...checkpoint, paused: true },
    });
    return true;
  } catch (parkErr) {
    deps.logError(
      `video job ${job.id}: parking after the error failed`,
      parkErr,
    );
    return false;
  }
}

/**
 * Runs one slice of a video job and returns. Never throws: every failure
 * lands on the row and the job, so the polling client always reaches a
 * terminal state.
 */
export async function runVideoJobSlice(
  job: VideoJobRow,
  deps: VideoJobDeps,
): Promise<void> {
  const input = readVideoJobInput(job.input);
  if (!input) {
    await failVideoJob({
      job,
      videoId: null,
      failure: new VideoJobFailure("transient", "unreadable video job input"),
      deps,
    });
    return;
  }
  const video = input.video;
  const checkpoint = readCheckpoint(job.result, video.kind);
  const heartbeat = setInterval(() => {
    deps.db.touchJob(job.id).catch(() => {});
  }, HEARTBEAT_MS);
  try {
    const row = await deps.db.getVideo(video.videoId);
    if (!row || row.brandId !== job.brandId) {
      throw new VideoJobFailure("transient", "the video row is missing");
    }
    if (row.status !== "pending") {
      await reconcileSettled(job, row, deps, checkpoint.settleUnconfirmed);
      return;
    }
    if (!deps.enabled()) {
      throw new VideoJobFailure("transient", "FEATURE_KO_VIDEO is off");
    }
    const slice: Slice = { job, row, checkpoint, deps };
    await saveCheckpoint(slice);
    const outcome = await step(video, slice);
    if (outcome.type === "pause") {
      await deps.db.updateJob(job.id, {
        status: "running",
        result: { ...outcome.checkpoint, paused: true },
      });
    }
  } catch (err) {
    if (await parkThroughBlip(err, job, checkpoint, deps)) return;
    const failure = failureFrom(
      err,
      checkpoint.stage === "composing" ? "compose" : "transient",
    );
    await failVideoJob({
      job,
      videoId: video.videoId,
      failure,
      deps,
      untracedSuccess: checkpoint.settleUnconfirmed,
    });
  } finally {
    clearInterval(heartbeat);
  }
}

/**
 * Fails the workspace's video jobs nobody will come back to, so a stuck
 * job never keeps its quota unit (rubric H2). Run before a new clip is
 * counted against the quota.
 */
export async function sweepAbandonedVideoJobs(
  workspaceId: string,
  deps: VideoJobDeps,
): Promise<number> {
  const swept = await deps.db.failAbandonedJobs(
    workspaceId,
    new Date(deps.now() - ABANDONED_VIDEO_MS),
    ownerCopy("timeout"),
  );
  for (const job of swept) {
    const videoId = readVideoJobInput(job.input)?.video.videoId ?? null;
    if (!videoId) continue;
    const settled = await deps.db.settleVideo(videoId, {
      status: "failed",
      error: ownerCopy("timeout"),
    });
    if (!settled) {
      /* The row ended first (a slice settled it and died before the job
         write): the swept job is brought back in line with it. */
      const row = await deps.db.getVideo(videoId).catch(() => null);
      if (row && row.status !== "pending") {
        await reconcileSettled(
          { ...job, userId: row.userId, brandId: row.brandId, result: null },
          row,
          deps,
        ).catch((err) =>
          deps.logError(
            `video job ${job.id}: reconciling with its row failed`,
            err,
          ),
        );
      }
      continue;
    }
    deps.log(
      traceLine(
        traceOf(
          settled,
          {
            ...job,
            userId: settled.userId,
            brandId: settled.brandId,
            result: null,
          },
          "timeout",
          deps.now(),
        ),
      ),
    );
  }
  return swept.length;
}

/**
 * For the gallery: a brand's pending rows that nothing will move forward
 * are settled before they are shown, so a clip whose tab was closed never
 * reads "pending" for good (rubric H2). Abandoned jobs are failed first;
 * then any pending row left without an in-flight job is failed in our
 * words. Returns how many rows changed.
 */
export async function sweepVideoGallery(
  workspaceId: string,
  brandId: string,
  deps: VideoJobDeps,
): Promise<number> {
  const swept = await sweepAbandonedVideoJobs(workspaceId, deps);
  const orphans = await deps.db.settleOrphanedVideos(
    brandId,
    ownerCopy("transient"),
  );
  for (const row of orphans) {
    deps.logError(`video ${row.id}: pending with no job in flight, settled`);
    deps.log(
      traceLine(
        traceOf(
          row,
          {
            id: "",
            userId: row.userId,
            brandId: row.brandId,
            input: null,
            result: null,
            createdAt: row.createdAt,
          },
          "transient",
          deps.now(),
        ),
      ),
    );
  }
  return swept + orphans.length;
}

/** For the poll route: a video job it ends itself (access revoked, worker
 *  stalled past its resumes) is settled the same way. */
export async function failVideoJobWith(
  job: VideoJobRow,
  code: VideoJobFailureCode,
  detail: string,
  deps: VideoJobDeps,
): Promise<void> {
  await failVideoJob({
    job,
    videoId: readVideoJobInput(job.input)?.video.videoId ?? null,
    failure: new VideoJobFailure(code, detail),
    deps,
  });
}
