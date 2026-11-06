/**
 * The video routes as the client calls them. Every response is read into a
 * closed union here, so no component branches on a status code or shows a
 * body it did not expect.
 */
import type {
  GenerateVideoAccepted,
  GenerateVideoBody,
  SerializedVideo,
  VideoBrandContact,
  VideoErrorBody,
  VideoJobResult,
  VideoKind,
  VideoProgress,
  VideoQuotaExceededBody,
  VideoRateLimitedBody,
} from "@/lib/video/contract";
import { VIDEO_JOB_STAGES } from "@/lib/video/contract";
import { ownerSafeFailure, type StartFailureReason } from "./copy";
import { brandContactsFrom, isContactRefusal } from "./end-card-contact";

export type StartVideoOutcome =
  | { ok: true; jobId: string; videoId: string }
  | {
      ok: false;
      reason: "quota";
      limit: number;
      remaining: number;
      resetsAt: string;
    }
  | {
      ok: false;
      reason: "rate_limited";
      kind: VideoKind;
      retryAfterSeconds: number;
    }
  /** The route refused "Contact on the end card": `message` is its own
   *  sentence naming the field, shown beside it. */
  | { ok: false; reason: "contact"; message: string }
  | { ok: false; reason: StartFailureReason };

/* The header wins over the body: it is what a proxy in front of the route
   would set too. 60s when neither says, so the owner is never told "now". */
function retryAfterOf(
  res: Response,
  body: { retryAfterSeconds?: unknown },
): number {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return header;
  const fromBody = Number(body.retryAfterSeconds);
  return Number.isFinite(fromBody) && fromBody > 0 ? fromBody : 60;
}

function failureFor(
  status: number,
  code: string | undefined,
): StartFailureReason {
  switch (code) {
    case "not_configured":
    case "storage":
    case "invalid":
    case "not_found":
    case "forbidden":
      return code;
  }
  if (status === 400) return "invalid";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  return "unknown";
}

export async function startVideo(
  body: GenerateVideoBody,
  fetchImpl: typeof fetch = fetch,
): Promise<StartVideoOutcome> {
  let res: Response;
  try {
    res = await fetchImpl("/api/video/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, reason: "network" };
  }
  /* Read loosely: the bodies' `code` literals conflict, so no one type
     covers every answer; each branch below checks what it reads. */
  const json = (await res.json().catch(() => ({}))) as Partial<
    GenerateVideoAccepted &
      Omit<VideoQuotaExceededBody, "code"> &
      Omit<VideoRateLimitedBody, "code">
  > & { code?: VideoErrorBody["code"]; error?: unknown };
  if (res.ok && json.jobId && json.videoId) {
    return { ok: true, jobId: json.jobId, videoId: json.videoId };
  }
  if (res.status === 429 && json.code === "quota") {
    return {
      ok: false,
      reason: "quota",
      limit: Number(json.limit) || 0,
      remaining: Math.max(0, Number(json.remaining) || 0),
      resetsAt: typeof json.resetsAt === "string" ? json.resetsAt : "",
    };
  }
  if (res.status === 429) {
    return {
      ok: false,
      reason: "rate_limited",
      kind: body.kind,
      retryAfterSeconds: retryAfterOf(res, json),
    };
  }
  if (
    res.status === 400 &&
    json.code === "invalid" &&
    isContactRefusal(json.error)
  ) {
    return { ok: false, reason: "contact", message: json.error };
  }
  return { ok: false, reason: failureFor(res.status, json.code) };
}

export type BrandContactsOutcome =
  | { ok: true; contacts: VideoBrandContact[] }
  | { ok: false };

/** The brand profile's contacts, for the end card's prefill (Addendum F). */
export async function fetchBrandContacts(
  brandId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<BrandContactsOutcome> {
  try {
    const res = await fetchImpl(
      `/api/video/brand-contacts?brandId=${encodeURIComponent(brandId)}`,
    );
    if (!res.ok) return { ok: false };
    const contacts = brandContactsFrom(await res.json());
    return contacts ? { ok: true, contacts } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export type VideoJobCheck =
  | { state: "running"; progress: VideoProgress | null }
  | { state: "succeeded"; video: SerializedVideo }
  | { state: "failed"; error: string }
  /** The job is not ours or no longer exists: stop watching it. */
  | { state: "gone" }
  /** A blip on our side of the poll: ask again next tick. */
  | { state: "unreachable" };

function progressOf(value: unknown): VideoProgress | null {
  if (!value || typeof value !== "object") return null;
  const { stage, message } = value as Record<string, unknown>;
  return (VIDEO_JOB_STAGES as readonly unknown[]).includes(stage)
    ? {
        stage: stage as VideoProgress["stage"],
        message: typeof message === "string" ? message : "",
      }
    : null;
}

function videoOf(result: unknown): SerializedVideo | null {
  if (!result || typeof result !== "object") return null;
  const { kind, video } = result as Partial<VideoJobResult>;
  if (kind !== "video" || !video || typeof video.id !== "string") return null;
  return video;
}

/** One poll of /api/jobs/[id]. The poll is also what moves the job on (the
 *  route claims and resumes it), so this is called on a timer while the
 *  job is open, never in a waiting loop. */
export async function checkVideoJob(
  jobId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VideoJobCheck> {
  let res: Response;
  try {
    res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}`);
  } catch {
    return { state: "unreachable" };
  }
  /* A 401 is a lapsed session, not a lost job: keep it to resume after the
     owner signs back in. */
  if (res.status >= 500 || res.status === 401) return { state: "unreachable" };
  if (!res.ok) return { state: "gone" };
  const json = (await res.json().catch(() => null)) as {
    status?: string;
    result?: unknown;
    error?: string | null;
    progress?: unknown;
  } | null;
  if (!json) return { state: "unreachable" };
  if (json.status === "succeeded") {
    const video = videoOf(json.result);
    return video
      ? { state: "succeeded", video }
      : { state: "failed", error: ownerSafeFailure(null) };
  }
  if (json.status === "failed") {
    return { state: "failed", error: ownerSafeFailure(json.error) };
  }
  return { state: "running", progress: progressOf(json.progress) };
}

export type VideoListOutcome =
  | { ok: true; videos: SerializedVideo[] }
  | { ok: false };

export interface VideoListQuery {
  /** Only the slideshows made from this set. */
  setId?: string;
  limit?: number;
}

/* The brand's videos for the gallery. The route is V3's
   (GET /api/video/generations?brandId=), answering { videos } newest first
   with URLs minted for this request. */
export async function listVideos(
  brandId: string,
  fetchImpl: typeof fetch = fetch,
  query: VideoListQuery = {},
): Promise<VideoListOutcome> {
  const params = [
    ["brandId", brandId],
    ...(query.setId ? [["setId", query.setId]] : []),
    ...(query.limit ? [["limit", String(query.limit)]] : []),
  ]
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");
  try {
    const res = await fetchImpl(`/api/video/generations?${params}`);
    if (!res.ok) return { ok: false };
    const json = (await res.json()) as { videos?: unknown };
    if (!Array.isArray(json.videos)) return { ok: false };
    return {
      ok: true,
      videos: json.videos.filter(
        (v): v is SerializedVideo =>
          !!v &&
          typeof v === "object" &&
          typeof (v as SerializedVideo).id === "string",
      ),
    };
  } catch {
    return { ok: false };
  }
}
