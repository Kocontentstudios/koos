import { getAuthUser } from "@/lib/auth/get-user";
import { checkBrandAccess } from "@/lib/db/queries";
import {
  inFlightVideoJobIds,
  listVideoGenerationsForBrand,
} from "@/lib/db/queries/video";
import { getSignedReadUrl } from "@/lib/storage";
import { isUuid } from "@/lib/validation/uuid";
import type { SerializedVideo, VideoErrorBody } from "@/lib/video/contract";
import { koVideoEnabled } from "@/lib/video/flag";
import { sweepVideoGallery } from "@/lib/video/job/run";
import { serializeVideo } from "@/lib/video/job/serialize";
import { productionVideoJobDeps } from "@/lib/video/job/wiring";

const MAX_LIMIT = 60;
const MAX_IDS = 24;

const invalid = (error: string) =>
  Response.json({ error, code: "invalid" } satisfies VideoErrorBody, {
    status: 400,
  });

/**
 * A brand's videos for the gallery, newest first, with player URLs signed
 * for this request. `ids` asks for exact rows (a run that just finished),
 * `setId` for the slideshows of one set.
 */
export async function GET(req: Request) {
  if (!koVideoEnabled()) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const { dbUser } = await getAuthUser();
  if (!dbUser) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }
  const url = new URL(req.url);
  const brandId = url.searchParams.get("brandId");
  if (!isUuid(brandId)) return invalid("Missing or invalid brandId.");
  const setId = url.searchParams.get("setId") ?? undefined;
  if (setId != null && !isUuid(setId)) return invalid("Invalid setId.");
  const idsParam = url.searchParams.get("ids");
  const ids = idsParam
    ? idsParam
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean)
    : undefined;
  if (ids && (ids.length === 0 || ids.length > MAX_IDS || !ids.every(isUuid))) {
    return invalid("Invalid ids.");
  }
  const limit = Math.min(
    Math.max(1, Number(url.searchParams.get("limit")) || 24),
    MAX_LIMIT,
  );

  const access = await checkBrandAccess(dbUser.id, brandId, "manage_content");
  if (!access.ok) {
    return Response.json(
      { error: "Not found.", code: "not_found" } satisfies VideoErrorBody,
      { status: 404 },
    );
  }
  const query = { limit: ids ? ids.length : limit, ids, setId };
  let rows = await listVideoGenerationsForBrand(brandId, query);
  /* A pending row may belong to a job nobody will poll again (the tab was
     closed): it is settled before it is shown, so the gallery never says
     "pending" for good. */
  if (rows.some((row) => row.status === "pending")) {
    const changed = await sweepVideoGallery(
      access.brand.workspaceId,
      brandId,
      productionVideoJobDeps(),
    ).catch((err) => {
      console.error("video gallery sweep failed", err);
      return 0;
    });
    if (changed > 0) rows = await listVideoGenerationsForBrand(brandId, query);
  }
  const pendingIds = rows
    .filter((r) => r.status === "pending")
    .map((r) => r.id);
  const jobIds = await inFlightVideoJobIds(brandId, pendingIds);
  const sign = (key: string, ttlS: number) => getSignedReadUrl(key, ttlS);
  const videos: SerializedVideo[] = await Promise.all(
    rows.map((row) => serializeVideo(row, sign, jobIds.get(row.id) ?? null)),
  );
  return Response.json({ videos });
}
