import { and, count, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  brands,
  generationJobs,
  usageEvents,
  videoGenerations,
} from "@/lib/db/schema";

/**
 * KO video (PR 2) rows: the clip, its quota unit and its job.
 *
 * A product clip's quota unit is its video_generations row: succeeded rows
 * this month, plus pending ones whose job is still in flight. Counting the
 * job beside the row means a row whose job failed by any path (a crash, the
 * stale sweep, an access revoke) stops holding a unit even before anything
 * settles the row.
 */

export type VideoGenerationRow = typeof videoGenerations.$inferSelect;
export type NewVideoGeneration = typeof videoGenerations.$inferInsert;

const IN_FLIGHT = ["pending", "running"] as const;

/* The job that carries a row, matched on the id parked in its input. */
const jobOfRow = sql`${generationJobs.input}->'video'->>'videoId' = ${videoGenerations.id}::text`;

function unitsUsedWhere(workspaceId: string, since: Date) {
  return and(
    eq(brands.workspaceId, workspaceId),
    eq(videoGenerations.kind, "product"),
    gte(videoGenerations.createdAt, since),
    or(
      eq(videoGenerations.status, "succeeded"),
      and(
        eq(videoGenerations.status, "pending"),
        sql`exists (select 1 from ${generationJobs} where ${jobOfRow} and ${inArray(generationJobs.status, [...IN_FLIGHT])})`,
      ),
    ),
  );
}

/** Product clips charged or reserved in a workspace since `since`.
 *  Slideshows are never counted (rubric H13). */
export async function countVideoUnitsForWorkspace(
  workspaceId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(videoGenerations)
    .innerJoin(brands, eq(videoGenerations.brandId, brands.id))
    .where(unitsUsedWhere(workspaceId, since));
  return Number(row?.count ?? 0);
}

export type CreateVideoJobOutcome =
  | { ok: true; videoId: string; jobId: string }
  | { ok: false; used: number };

/**
 * Creates the pending row and its job together, under a per-workspace lock
 * that re-counts the quota first, so two tabs racing past the route's check
 * cannot both take the last unit. `quota` is null for a slideshow, which
 * holds no unit and needs no lock.
 */
export async function createVideoJob({
  row,
  job,
  quota,
  database = db,
}: {
  row: NewVideoGeneration & { id: string };
  job: { userId: string; brandId: string; input: unknown };
  quota: { workspaceId: string; since: Date; limit: number } | null;
  /** A second connection in the integration test, to prove the lock holds
   *  across instances. */
  database?: typeof db;
}): Promise<CreateVideoJobOutcome> {
  return database.transaction(async (tx) => {
    if (quota) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`video-quota:${quota.workspaceId}`}, 0))`,
      );
      const [used] = await tx
        .select({ count: count() })
        .from(videoGenerations)
        .innerJoin(brands, eq(videoGenerations.brandId, brands.id))
        .where(unitsUsedWhere(quota.workspaceId, quota.since));
      const n = Number(used?.count ?? 0);
      if (n >= quota.limit) return { ok: false as const, used: n };
    }
    await tx.insert(videoGenerations).values(row);
    const [created] = await tx
      .insert(generationJobs)
      .values({ kind: "video_render", ...job })
      .returning({ id: generationJobs.id });
    return { ok: true as const, videoId: row.id, jobId: created.id };
  });
}

export async function getVideoGenerationById(id: string) {
  const [row] = await db
    .select()
    .from(videoGenerations)
    .where(eq(videoGenerations.id, id))
    .limit(1);
  return row ?? null;
}

/** Fields the job fills in as it goes, on a row still pending. */
export async function updatePendingVideoGeneration(
  id: string,
  patch: Partial<
    Pick<
      NewVideoGeneration,
      | "provider"
      | "model"
      | "rawClipKey"
      | "hasAudio"
      | "watermark"
      | "spec"
      | "width"
      | "height"
    >
  >,
) {
  await db
    .update(videoGenerations)
    .set(patch)
    .where(
      and(eq(videoGenerations.id, id), eq(videoGenerations.status, "pending")),
    );
}

/** The usage_events row a succeeded clip writes: its cost line. */
export interface VideoUsageInsert {
  userId: string;
  brandId: string;
  metadata: unknown;
}

/**
 * Moves a pending row to its final status. Only the caller that settles it
 * gets the row back, so the trace and the usage row are written once even
 * when a poll and a sweep end the same job together. A succeeded clip's
 * usage row commits with the settle: a slice that dies right after it can
 * never leave a made clip off the cost report.
 */
export async function settleVideoGeneration(
  id: string,
  patch: Partial<NewVideoGeneration> & { status: "succeeded" | "failed" },
  usage: VideoUsageInsert | null = null,
): Promise<VideoGenerationRow | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(videoGenerations)
      .set(patch)
      .where(
        and(
          eq(videoGenerations.id, id),
          eq(videoGenerations.status, "pending"),
        ),
      )
      .returning();
    if (!row) return null;
    if (usage && patch.status === "succeeded") {
      await tx.insert(usageEvents).values({
        userId: usage.userId,
        brandId: usage.brandId,
        kind: "video_generated",
        metadata: usage.metadata,
      });
    }
    return row;
  });
}

/** A brand's videos for the gallery, newest first. `ids` addresses exact
 *  rows; the brand filter still applies, so another brand's id reads
 *  nothing. */
export async function listVideoGenerationsForBrand(
  brandId: string,
  opts: { limit?: number; ids?: string[]; setId?: string } = {},
) {
  const filters = [eq(videoGenerations.brandId, brandId)];
  if (opts.ids?.length) filters.push(inArray(videoGenerations.id, opts.ids));
  if (opts.setId) filters.push(eq(videoGenerations.setId, opts.setId));
  return db
    .select()
    .from(videoGenerations)
    .where(and(...filters))
    .orderBy(desc(videoGenerations.createdAt))
    .limit(opts.limit ?? 24);
}

/**
 * The in-flight job carrying each of a brand's pending rows, by row id.
 * Brand-scoped, so another brand's row id reads nothing.
 */
export async function inFlightVideoJobIds(
  brandId: string,
  videoIds: string[],
): Promise<Map<string, string>> {
  if (videoIds.length === 0) return new Map();
  const found = await db
    .select({ videoId: videoGenerations.id, jobId: generationJobs.id })
    .from(videoGenerations)
    .innerJoin(generationJobs, jobOfRow)
    .where(
      and(
        eq(videoGenerations.brandId, brandId),
        eq(generationJobs.brandId, brandId),
        inArray(videoGenerations.id, videoIds),
        eq(videoGenerations.status, "pending"),
        eq(generationJobs.kind, "video_render"),
        inArray(generationJobs.status, [...IN_FLIGHT]),
      ),
    );
  return new Map(found.map((r) => [r.videoId, r.jobId]));
}

/**
 * Fails, atomically, a workspace's video jobs silent since `silentBefore`:
 * nobody polled them on, so nothing will move them forward. Only the caller
 * that fails a job gets it back, so its row is settled once.
 */
export async function failAbandonedVideoJobs(
  workspaceId: string,
  silentBefore: Date,
  error: string,
) {
  return db
    .update(generationJobs)
    .set({ status: "failed", error, updatedAt: new Date() })
    .where(
      and(
        eq(generationJobs.kind, "video_render"),
        inArray(generationJobs.status, [...IN_FLIGHT]),
        lt(generationJobs.updatedAt, silentBefore),
        inArray(
          generationJobs.brandId,
          db
            .select({ id: brands.id })
            .from(brands)
            .where(eq(brands.workspaceId, workspaceId)),
        ),
      ),
    )
    .returning();
}

/**
 * Fails a brand's pending rows that no in-flight job carries any more: the
 * job ended by a path that could not settle its row (a crash between the
 * two writes, a sweep, a deleted job). Without this the gallery shows such
 * a row as "pending" for good. Returns the rows this caller settled.
 */
export async function settleOrphanedVideoGenerations(
  brandId: string,
  error: string,
) {
  return db
    .update(videoGenerations)
    .set({ status: "failed", error })
    .where(
      and(
        eq(videoGenerations.brandId, brandId),
        eq(videoGenerations.status, "pending"),
        sql`not exists (select 1 from ${generationJobs} where ${jobOfRow} and ${eq(generationJobs.kind, "video_render")} and ${inArray(generationJobs.status, [...IN_FLIGHT])})`,
      ),
    )
    .returning();
}
