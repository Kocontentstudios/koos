import {
  DEFAULT_VIDEO_MONTHLY_QUOTA,
  VIDEO_QUOTA_ENV,
} from "@/lib/video/contract";

/** The monthly allowance the cost line names. The route's quota check is
 *  the authority; a 429 from it corrects this number on the spot. */
export function monthlyVideoLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[VIDEO_QUOTA_ENV]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_VIDEO_MONTHLY_QUOTA;
  const parsed = Number(raw);
  return parsed > 0 ? parsed : DEFAULT_VIDEO_MONTHLY_QUOTA;
}
