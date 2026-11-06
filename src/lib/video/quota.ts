import { countVideoUnitsForWorkspace } from "@/lib/db/queries/video";
import { monthEnd, monthStart } from "@/lib/design/quota";
import {
  DEFAULT_VIDEO_MONTHLY_QUOTA,
  VIDEO_QUOTA_ENV,
  type VideoQuotaExceededBody,
  type VideoQuotaVerdict,
} from "@/lib/video/contract";

export function resolveVideoMonthlyQuota(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = Number(env[VIDEO_QUOTA_ENV]);
  return Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : DEFAULT_VIDEO_MONTHLY_QUOTA;
}

/** The verdict for `used` units against the month's limit. Pure, so the
 *  route's check and the job's locked re-count read the same rule. */
export function videoQuotaVerdict(
  used: number,
  limit: number,
  now = new Date(),
): VideoQuotaVerdict {
  return {
    ok: used < limit,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    resetsAt: monthEnd(now),
  };
}

/**
 * Product clips left this month for a workspace (rubric H13), the shape of
 * checkDesignQuota. One unit a clip: succeeded rows plus pending rows whose
 * job is still in flight, so a failed or refused clip is never charged and
 * a slideshow never counted (countVideoUnitsForWorkspace).
 */
export async function checkVideoQuota(
  workspaceId: string,
  now = new Date(),
  env: Record<string, string | undefined> = process.env,
): Promise<VideoQuotaVerdict> {
  const limit = resolveVideoMonthlyQuota(env);
  const used = await countVideoUnitsForWorkspace(workspaceId, monthStart(now));
  return videoQuotaVerdict(used, limit, now);
}

export function videoQuotaMessage(verdict: VideoQuotaVerdict): string {
  const resets = verdict.resetsAt.toISOString().slice(0, 10);
  return `This workspace has used all ${verdict.limit} videos for this month, so none are left. The allowance resets on ${resets}.`;
}

export function videoQuotaExceeded(verdict: VideoQuotaVerdict): Response {
  const body: VideoQuotaExceededBody = {
    error: videoQuotaMessage(verdict),
    code: "quota",
    used: verdict.used,
    limit: verdict.limit,
    remaining: verdict.remaining,
    resetsAt: verdict.resetsAt.toISOString(),
  };
  return Response.json(body, { status: 429 });
}
