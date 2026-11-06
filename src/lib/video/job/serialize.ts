import type { VideoGenerationRow } from "@/lib/db/queries/video";
import {
  type SerializedVideo,
  VIDEO_FAILURE_COPY,
  type VideoFidelity,
  type VideoGenerationSpec,
  type VideoOutputAspect,
} from "@/lib/video/contract";
import { isVideoKeyFor } from "./checks";

/** How long a player URL lives. Minted per request, never stored, so a
 *  gallery left open past this asks again rather than showing a dead link. */
export const VIDEO_URL_TTL_S = 3600;

export type SignRead = (key: string, ttlS: number) => Promise<string>;

const OWNER_COPY = new Set(Object.values(VIDEO_FAILURE_COPY));

/* Only the contract's own sentences reach the client: anything else in the
   column (a row written by hand, an older build) is replaced, never shown. */
function ownerError(row: VideoGenerationRow): string | null {
  if (row.status !== "failed") return null;
  return row.error && OWNER_COPY.has(row.error)
    ? row.error
    : VIDEO_FAILURE_COPY.transient;
}

function specOf(row: VideoGenerationRow): Partial<VideoGenerationSpec> {
  return row.spec && typeof row.spec === "object"
    ? (row.spec as Partial<VideoGenerationSpec>)
    : {};
}

/** What the client sees of a row (SerializedVideo). URLs are signed for
 *  this request, and only for keys this job minted for this row. */
export async function serializeVideo(
  row: VideoGenerationRow,
  sign: SignRead,
  inFlightJobId: string | null = null,
): Promise<SerializedVideo> {
  const spec = specOf(row);
  const ready = row.status === "succeeded";
  const signed = async (key: string | null) => {
    if (!ready || !isVideoKeyFor(key, row.brandId, row.id)) return null;
    try {
      return await sign(key, VIDEO_URL_TTL_S);
    } catch {
      return null;
    }
  };
  const [url, posterUrl] = await Promise.all([
    signed(row.videoKey),
    signed(row.posterKey),
  ]);
  const fidelity: VideoFidelity =
    spec.fidelity === "pass" || spec.fidelity === "suspect"
      ? spec.fidelity
      : "unchecked";
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    aspect: row.aspect as VideoOutputAspect,
    width: row.width,
    height: row.height,
    durationS: row.durationS,
    hasAudio: row.hasAudio,
    url,
    posterUrl,
    downloadUrl: url ? `/api/video/generations/${row.id}/download` : null,
    headline: spec.plan?.headline ?? null,
    fidelity,
    watermark: row.watermark,
    briefId: row.briefId,
    setId: row.setId,
    error: ownerError(row),
    jobId: row.status === "pending" ? inFlightJobId : null,
    createdAt: row.createdAt.toISOString(),
  };
}
