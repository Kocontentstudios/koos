import { getVideoGenerationById } from "@/lib/db/queries/video";
import { isUuid } from "@/lib/validation/uuid";
import type { VideoJobResult } from "@/lib/video/contract";
import { failVideoJobWith, runVideoJobSlice } from "./run";
import { serializeVideo } from "./serialize";
import { productionVideoJobDeps } from "./wiring";

/* What /api/jobs/[id] loads on demand for a video job, in one module so the
   route's dynamic import pulls the video pipeline only for video polls. */
export { failVideoJobWith, productionVideoJobDeps, runVideoJobSlice };

/** A succeeded video job's result with its URLs signed for this request,
 *  or null when the row cannot be read (the stored result then stands). */
export async function freshVideoJobResult(
  result: unknown,
  brandId: string,
): Promise<VideoJobResult | null> {
  const videoId = (result as Partial<VideoJobResult> | null)?.videoId;
  if (!isUuid(videoId)) return null;
  const row = await getVideoGenerationById(videoId);
  if (!row || row.brandId !== brandId) return null;
  return {
    kind: "video",
    videoId: row.id,
    video: await serializeVideo(row, productionVideoJobDeps().sign),
  };
}
