import { getAuthUser } from "@/lib/auth/get-user";
import { checkBrandAccess } from "@/lib/db/queries";
import { getVideoGenerationById } from "@/lib/db/queries/video";
import { getSignedReadUrl } from "@/lib/storage";
import { isUuid } from "@/lib/validation/uuid";
import type { VideoErrorBody } from "@/lib/video/contract";
import { koVideoEnabled } from "@/lib/video/flag";
import { isVideoKeyFor } from "@/lib/video/job/checks";
import { videoFileName } from "@/lib/video/job/file-name";

/** The signed link lives just long enough for the redirect to be followed. */
const DOWNLOAD_TTL_S = 300;

const notFound = () =>
  Response.json(
    { error: "Not found.", code: "not_found" } satisfies VideoErrorBody,
    { status: 404 },
  );

/**
 * Save a finished video as an mp4, the design download's way: same-origin
 * and authorized, then a 302 to a short-lived signed R2 URL so the bytes
 * never pass through the function and R2 sets the file name.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!koVideoEnabled()) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const { dbUser } = await getAuthUser();
  if (!dbUser) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const video = await getVideoGenerationById(id);
  if (!video) return notFound();

  /* One body for "no such video" and "another workspace's video", so the
     id cannot be used as an existence oracle. */
  const access = await checkBrandAccess(
    dbUser.id,
    video.brandId,
    "manage_content",
  );
  if (!access.ok) return notFound();

  if (video.status !== "succeeded") {
    return Response.json(
      {
        error: "This video is not ready to download yet.",
        code: "not_found",
      } satisfies VideoErrorBody,
      { status: 404 },
    );
  }
  /* The key is the job's, never the user's, but a stored key is only
     signed when it is exactly the one this video's job minted. */
  if (!isVideoKeyFor(video.videoKey, video.brandId, video.id)) {
    console.error(`video ${video.id} has a video key outside its own path`);
    return notFound();
  }
  try {
    const url = await getSignedReadUrl(video.videoKey, DOWNLOAD_TTL_S, {
      disposition: "attachment",
      fileName: videoFileName({
        brandName: access.brand.name,
        kind: video.kind,
        aspect: video.aspect,
        id: video.id,
      }),
    });
    return Response.redirect(url, 302);
  } catch (err) {
    console.error("video download link failed", err);
    return Response.json({ error: "Could not generate link" }, { status: 502 });
  }
}
