import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { getAuthUser } from "@/lib/auth/get-user";
import { requireVerifiedEmail } from "@/lib/auth/require-verified-email";
import { checkBrandAccess } from "@/lib/db/queries";
import { createVideoJob } from "@/lib/db/queries/video";
import { DesignContextError, resolveDesignContext } from "@/lib/design/context";
import { monthStart } from "@/lib/design/quota";
import { checkRateLimit } from "@/lib/rate-limit";
import { isStorageConfigured } from "@/lib/storage";
import { isDesignImageKeyFor } from "@/lib/uploads/design-image";
import {
  type GenerateVideoAccepted,
  type ProductVideoJobInput,
  type SlideshowVideoJobInput,
  VIDEO_DIMENSIONS,
  VIDEO_LIMITS,
  VIDEO_RATE_LIMITS,
  type VideoErrorBody,
  type VideoErrorCode,
  type VideoGenerationSpec,
  type VideoJobInput,
  type VideoRateLimitedBody,
} from "@/lib/video/contract";
import { koVideoEnabled } from "@/lib/video/flag";
import { pickVideoAdapter } from "@/lib/video/job/checks";
import { runVideoJobSlice, sweepAbandonedVideoJobs } from "@/lib/video/job/run";
import {
  productionVideoJobDeps,
  resolveConfiguredVideoAdapters,
  slideshowSourceFor,
} from "@/lib/video/job/wiring";
import { endCardFitsFor } from "@/lib/video/plan/end-card-fit";
import { checkEndCardContact } from "@/lib/video/plan/owner-contact";
import {
  checkVideoQuota,
  resolveVideoMonthlyQuota,
  videoQuotaExceeded,
  videoQuotaVerdict,
} from "@/lib/video/quota";
import { parseGenerateVideoBody } from "./parse-body";

/* The first slice (plan and submit, or a whole slideshow) runs after the
   response; a product clip's plan and submit take well under a minute, a
   12-frame slideshow a few. */
export const maxDuration = 300;

function videoError(
  code: VideoErrorCode,
  error: string,
  status: number,
): Response {
  const body: VideoErrorBody = { error, code };
  return Response.json(body, { status });
}

/**
 * Starts a product clip or a carousel slideshow as a video_render job:
 * 202 {jobId, videoId}, then the client polls /api/jobs/[jobId].
 *
 * Checks run in CONTRACT.md's order (flag, auth, body, brand access,
 * provider, storage, quota, rate limit, job), so a request that can only
 * fail is refused before it spends a rate-limit hit or creates a row.
 */
/* "Wait a moment" was untrue of an hourly limit that can lift in 50
   minutes (integration round 1 L7): say when. */
function rateLimitedMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many videos started this hour. You can start another in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

export async function POST(req: Request) {
  if (!koVideoEnabled()) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const { dbUser } = await getAuthUser();
  if (!dbUser) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }
  const unverified = requireVerifiedEmail(dbUser);
  if (unverified) return unverified;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return videoError("invalid", "Invalid request body.", 400);
  }
  const parsed = parseGenerateVideoBody(raw);
  if (!parsed.ok) return videoError("invalid", parsed.error, 400);
  const body = parsed.body;

  const access = await checkBrandAccess(
    dbUser.id,
    body.brandId,
    "manage_content",
  );
  if (!access.ok) {
    /* "Yours, but not allowed" says so; anything else reads as missing, so
       a brand id cannot be probed for. */
    return access.status === 403
      ? videoError("forbidden", access.error, 403)
      : videoError("not_found", "Not found.", 404);
  }
  const brand = access.brand;

  let videoInput: ProductVideoJobInput | SlideshowVideoJobInput;
  let row: Parameters<typeof createVideoJob>[0]["row"];
  const videoId = randomUUID();

  if (body.kind === "product") {
    /* Pinned to the brand row, never the request string: a key under
       another brand's prefix, or one this app never minted, is refused
       here so the job never reads it. */
    if (body.imageKey && !isDesignImageKeyFor(body.imageKey, brand.id)) {
      return videoError(
        "invalid",
        "This photo cannot be used. Upload it again.",
        400,
      );
    }
    if (body.briefId) {
      try {
        await resolveDesignContext({
          brandId: brand.id,
          briefId: body.briefId,
        });
      } catch (err) {
        if (err instanceof DesignContextError) {
          return videoError("not_found", "Not found.", 404);
        }
        throw err;
      }
    }
    /* The owner's contact is printed verbatim on one line of the end card
       (Addendum F), so one that would wrap in the brand's own face is
       refused here, with the field named, before anything is spent. */
    if (body.endCardContact) {
      const fits = await endCardFitsFor(body.aspect, {
        heading: brand.brandFontUrl,
        body: brand.bodyFontUrl,
      });
      const contact = await checkEndCardContact(
        body.endCardContact,
        fits.contact,
      );
      if (!contact.ok) return videoError("invalid", contact.error, 400);
    }
    const adapter = pickVideoAdapter(resolveConfiguredVideoAdapters(), {
      aspect: body.aspect,
      durationS: VIDEO_LIMITS.productDurationS,
      withImage: Boolean(body.imageKey),
    });
    if (!adapter) {
      return videoError(
        "not_configured",
        "Video generation is not configured.",
        503,
      );
    }
    if (!isStorageConfigured()) {
      return videoError("storage", "File storage is not configured.", 503);
    }
    /* A job nobody will come back to is settled first, so it stops holding
       a unit this request is counted against. */
    await sweepAbandonedVideoJobs(brand.workspaceId, productionVideoJobDeps());
    const quota = await checkVideoQuota(brand.workspaceId);
    if (!quota.ok) return videoQuotaExceeded(quota);

    videoInput = {
      kind: "product",
      videoId,
      aspect: body.aspect,
      durationS: VIDEO_LIMITS.productDurationS,
      audio: adapter.supportsAudio,
      imageKey: body.imageKey ?? null,
      briefId: body.briefId ?? null,
      prompt: body.prompt ?? null,
      endCardContact: body.endCardContact ?? null,
    };
    const spec: VideoGenerationSpec = {
      kind: "product",
      plan: null,
      crop: null,
      fidelity: "unchecked",
    };
    row = {
      id: videoId,
      brandId: brand.id,
      userId: dbUser.id,
      source: body.imageKey ? "photo" : body.briefId ? "brief" : "prompt",
      briefId: body.briefId ?? null,
      kind: "product",
      spec,
      provider: adapter.id,
      model: adapter.model,
      aspect: body.aspect,
      width: VIDEO_DIMENSIONS[body.aspect].width,
      height: VIDEO_DIMENSIONS[body.aspect].height,
      durationS: VIDEO_LIMITS.productDurationS,
      sourceImageKey: body.imageKey ?? null,
      watermark: adapter.watermark,
    };
  } else {
    const source = await slideshowSourceFor(brand.id, body.setId);
    if (!source) return videoError("not_found", "Not found.", 404);
    if (source.frames.length < 2) {
      return videoError(
        "invalid",
        "This set needs at least two finished frames to become a video.",
        400,
      );
    }
    if (!isStorageConfigured()) {
      return videoError("storage", "File storage is not configured.", 503);
    }
    const aspect = source.kind === "presentation" ? "16:9" : "4:5";
    videoInput = { kind: "slideshow", videoId, setId: body.setId };
    const spec: VideoGenerationSpec = {
      kind: "slideshow",
      plan: null,
      crop: null,
      fidelity: "unchecked",
    };
    row = {
      id: videoId,
      brandId: brand.id,
      userId: dbUser.id,
      source: "set",
      setId: body.setId,
      kind: "slideshow",
      spec,
      provider: "ffmpeg",
      model: "slideshow",
      aspect,
      width: VIDEO_DIMENSIONS[aspect].width,
      height: VIDEO_DIMENSIONS[aspect].height,
      hasAudio: false,
    };
  }

  const limit = VIDEO_RATE_LIMITS[body.kind];
  const rate = await checkRateLimit({
    key: `video-generate:${body.kind}:${dbUser.id}`,
    ...limit,
  });
  if (!rate.ok) {
    const limited: VideoRateLimitedBody = {
      error: rateLimitedMessage(rate.retryAfterSeconds),
      code: "rate_limited",
      retryAfterSeconds: rate.retryAfterSeconds,
    };
    return Response.json(limited, {
      status: 429,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  const input: VideoJobInput = { video: videoInput };
  const now = new Date();
  const created = await createVideoJob({
    row,
    job: { userId: dbUser.id, brandId: brand.id, input },
    quota:
      body.kind === "product"
        ? {
            workspaceId: brand.workspaceId,
            since: monthStart(now),
            limit: resolveVideoMonthlyQuota(),
          }
        : null,
  });
  if (!created.ok) {
    return videoQuotaExceeded(
      videoQuotaVerdict(created.used, resolveVideoMonthlyQuota(), now),
    );
  }

  const deps = productionVideoJobDeps();
  after(() =>
    runVideoJobSlice(
      {
        id: created.jobId,
        userId: dbUser.id,
        brandId: brand.id,
        input,
        result: null,
        createdAt: now,
      },
      deps,
    ).catch((err) => {
      console.error(`video job ${created.jobId} first slice crashed`, err);
    }),
  );
  const accepted: GenerateVideoAccepted = {
    jobId: created.jobId,
    videoId: created.videoId,
  };
  return Response.json(accepted, { status: 202 });
}
