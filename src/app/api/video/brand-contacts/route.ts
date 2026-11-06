import { getAuthUser } from "@/lib/auth/get-user";
import { checkBrandAccess } from "@/lib/db/queries";
import { isUuid } from "@/lib/validation/uuid";
import type { VideoErrorBody } from "@/lib/video/contract";
import { koVideoEnabled } from "@/lib/video/flag";
import { brandContactsOf } from "@/lib/video/plan/brand-contacts";

/**
 * The brand profile's own contacts, so the Make-a-video form can prefill
 * "Contact on the end card" (Addendum F). Only the contact fields are
 * serialised, behind the same access check as starting a video.
 */
export async function GET(req: Request) {
  if (!koVideoEnabled()) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const { dbUser } = await getAuthUser();
  if (!dbUser) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }
  const brandId = new URL(req.url).searchParams.get("brandId");
  if (!isUuid(brandId)) {
    return Response.json(
      {
        error: "Missing or invalid brandId.",
        code: "invalid",
      } satisfies VideoErrorBody,
      { status: 400 },
    );
  }
  const access = await checkBrandAccess(dbUser.id, brandId, "manage_content");
  if (!access.ok) {
    return Response.json(
      { error: "Not found.", code: "not_found" } satisfies VideoErrorBody,
      { status: 404 },
    );
  }
  return Response.json(brandContactsOf(access.brand));
}
