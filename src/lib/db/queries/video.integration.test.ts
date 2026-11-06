// @vitest-environment node
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * The SQL that keeps the video quota honest (KO video H12/H13), against a
 * real Postgres: what holds a unit, the per-workspace lock that stops two
 * tabs taking the last one, the settle-once update and the abandoned sweep.
 * Mocked tests cannot see a jsonb path, a cast or a lock go wrong; this can.
 *
 * Opt-in like the set billing test: it runs only when
 * KOOS_INTEGRATION_DATABASE_URL names a local database with migration 0042
 * applied, and skips otherwise unless KOOS_INTEGRATION_REQUIRED=1.
 *
 *   KOOS_INTEGRATION_DATABASE_URL=postgres://koos:koos@127.0.0.1:55437/koos \
 *     pnpm vitest run src/lib/db/queries/video.integration.test.ts
 */

const LOCAL_DB = process.env.KOOS_INTEGRATION_DATABASE_URL ?? "";
const isLocal =
  /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(LOCAL_DB);

const previousUrl = process.env.DATABASE_URL;
if (isLocal) process.env.DATABASE_URL = LOCAL_DB;

async function localDatabaseReady(): Promise<boolean> {
  if (!isLocal) return false;
  const probe = postgres(LOCAL_DB, { max: 1, connect_timeout: 2 });
  try {
    const rows = await probe`
      select 1 from information_schema.tables
      where table_name = 'video_generations'`;
    return rows.length === 1;
  } catch {
    return false;
  } finally {
    await probe.end({ timeout: 1 }).catch(() => {});
  }
}

const ready = await localDatabaseReady();
if (!ready && process.env.KOOS_INTEGRATION_REQUIRED === "1") {
  throw new Error(
    "KOOS_INTEGRATION_REQUIRED=1, but KOOS_INTEGRATION_DATABASE_URL is not a migrated local database",
  );
}

describe.runIf(ready)("video queries against the local database", () => {
  const sql = postgres(LOCAL_DB, { max: 1 });
  const userId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const brandId = randomUUID();
  const otherBrandId = randomUUID();
  let q: typeof import("./video");
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

  function row(over: Record<string, unknown> = {}) {
    return {
      id: randomUUID(),
      brandId,
      userId,
      source: "photo" as const,
      kind: "product" as const,
      spec: { kind: "product", plan: null, crop: null, fidelity: "unchecked" },
      provider: "google",
      model: "veo-test",
      aspect: "9:16",
      ...over,
    };
  }

  async function create(over: Record<string, unknown> = {}, limit = 3) {
    const r = row(over);
    const outcome = await q.createVideoJob({
      row: r,
      job: {
        userId,
        brandId: r.brandId,
        input: { video: { kind: "product", videoId: r.id, aspect: "9:16" } },
      },
      quota: { workspaceId, since, limit },
    });
    return { r, outcome };
  }

  beforeAll(async () => {
    q = await import("./video");
    await sql`insert into users (id, first_name, last_name, email, email_verified_at)
              values (${userId}, 'Video', 'Test', ${`video-${userId}@qa.test`}, now())`;
    for (const [ws, brand] of [
      [workspaceId, brandId],
      [otherWorkspaceId, otherBrandId],
    ]) {
      await sql`insert into workspaces (id, name, owner_id, access_status)
                values (${ws}, 'Video test', ${userId}, 'approved')`;
      await sql`insert into brands (id, user_id, workspace_id, name)
                values (${brand}, ${userId}, ${ws}, 'Zobo Republic')`;
    }
  });

  beforeEach(async () => {
    await sql`delete from generation_jobs where user_id = ${userId}`;
    await sql`delete from video_generations where user_id = ${userId}`;
  });

  afterAll(async () => {
    await sql`delete from usage_events where user_id = ${userId}`;
    await sql`delete from users where id = ${userId}`;
    await sql.end({ timeout: 2 });
    process.env.DATABASE_URL = previousUrl;
  });

  it("creates the pending row and its job in one go", async () => {
    const { r, outcome } = await create();
    expect(outcome.ok).toBe(true);
    const [job] =
      await sql`select kind, status, input from generation_jobs where user_id = ${userId}`;
    expect(job.kind).toBe("video_render");
    expect(job.status).toBe("pending");
    expect(job.input.video.videoId).toBe(r.id);
    const [video] =
      await sql`select status from video_generations where id = ${r.id}`;
    expect(video.status).toBe("pending");
  });

  it("holds a unit for pending rows in flight and succeeded rows, never failed ones", async () => {
    const a = await create();
    const b = await create();
    expect(await q.countVideoUnitsForWorkspace(workspaceId, since)).toBe(2);

    await q.settleVideoGeneration(a.r.id, { status: "succeeded" });
    expect(await q.countVideoUnitsForWorkspace(workspaceId, since)).toBe(2);

    await q.settleVideoGeneration(b.r.id, { status: "failed", error: "x" });
    expect(await q.countVideoUnitsForWorkspace(workspaceId, since)).toBe(1);
  });

  it("frees a pending row's unit as soon as its job fails by any path", async () => {
    await create();
    await sql`update generation_jobs set status = 'failed' where user_id = ${userId}`;
    expect(await q.countVideoUnitsForWorkspace(workspaceId, since)).toBe(0);
  });

  it("never counts a slideshow or another workspace's clip", async () => {
    await q.createVideoJob({
      row: row({
        kind: "slideshow",
        source: "set",
        setId: randomUUID(),
        provider: "ffmpeg",
      }),
      job: { userId, brandId, input: { video: { kind: "slideshow" } } },
      quota: null,
    });
    await q.createVideoJob({
      row: row({ brandId: otherBrandId }),
      job: { userId, brandId: otherBrandId, input: {} },
      quota: null,
    });
    expect(await q.countVideoUnitsForWorkspace(workspaceId, since)).toBe(0);
  });

  it("refuses the unit past the limit under the lock", async () => {
    await create({}, 2);
    await create({}, 2);
    const third = await create({}, 2);
    expect(third.outcome).toEqual({ ok: false, used: 2 });
    const [{ n }] =
      await sql`select count(*)::int as n from video_generations where user_id = ${userId}`;
    expect(n).toBe(2);
  });

  it("lets only one of two racing requests take the last unit", async () => {
    const { db } = await import("@/lib/db/client");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const schema = await import("@/lib/db/schema");
    const second = postgres(LOCAL_DB, { max: 1 });
    try {
      const otherDb = drizzle(second, { schema }) as unknown as typeof db;
      const make = (database: typeof db) => {
        const r = row();
        return q.createVideoJob({
          row: r,
          job: { userId, brandId, input: { video: { videoId: r.id } } },
          quota: { workspaceId, since, limit: 1 },
          database,
        });
      };
      const outcomes = await Promise.all([make(db), make(otherDb)]);
      expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    } finally {
      await second.end({ timeout: 1 });
    }
  });

  it("settles a row once: the second caller gets nothing back", async () => {
    const { r } = await create();
    expect(
      (await q.settleVideoGeneration(r.id, { status: "failed", error: "a" }))
        ?.id,
    ).toBe(r.id);
    expect(
      await q.settleVideoGeneration(r.id, { status: "succeeded" }),
    ).toBeNull();
    await q.updatePendingVideoGeneration(r.id, { provider: "openai" });
    const [video] =
      await sql`select status, error, provider from video_generations where id = ${r.id}`;
    expect(video).toEqual({ status: "failed", error: "a", provider: "google" });
  });

  it("writes a succeeded clip's usage row in the settle's own commit, once", async () => {
    const { r } = await create();
    const usage = { userId, brandId, metadata: { videoId: r.id } };
    expect(
      (await q.settleVideoGeneration(r.id, { status: "succeeded" }, usage))?.id,
    ).toBe(r.id);
    expect(
      await q.settleVideoGeneration(r.id, { status: "succeeded" }, usage),
    ).toBeNull();
    const events =
      await sql`select kind, metadata from usage_events where user_id = ${userId} and metadata->>'videoId' = ${r.id}`;
    expect(events).toEqual([
      { kind: "video_generated", metadata: { videoId: r.id } },
    ]);
  });

  it("never charges a failed settle", async () => {
    const { r } = await create();
    const usage = { userId, brandId, metadata: { videoId: r.id } };
    await q.settleVideoGeneration(
      r.id,
      { status: "failed", error: "x" },
      usage,
    );
    const events =
      await sql`select 1 from usage_events where metadata->>'videoId' = ${r.id}`;
    expect(events).toHaveLength(0);
  });

  it("sweeps only this workspace's silent video jobs, once", async () => {
    await create();
    await create();
    await q.createVideoJob({
      row: row({ brandId: otherBrandId }),
      job: { userId, brandId: otherBrandId, input: {} },
      quota: null,
    });
    await sql`update generation_jobs set updated_at = ${minutesAgo(30)} where user_id = ${userId}`;
    await sql`update generation_jobs set updated_at = now()
              where id = (select id from generation_jobs where brand_id = ${brandId} limit 1)`;
    const swept = await q.failAbandonedVideoJobs(
      workspaceId,
      minutesAgo(15),
      "gone",
    );
    expect(swept).toHaveLength(1);
    expect(
      await q.failAbandonedVideoJobs(workspaceId, minutesAgo(15), "gone"),
    ).toHaveLength(0);
    const [{ n }] =
      await sql`select count(*)::int as n from generation_jobs where brand_id = ${otherBrandId} and status = 'pending'`;
    expect(n).toBe(1);
  });

  it("settles only this brand's pending rows that no in-flight job carries", async () => {
    const orphan = await create();
    const live = await create();
    const done = await create();
    await q.settleVideoGeneration(done.r.id, { status: "succeeded" });
    await sql`update generation_jobs set status = 'failed'
              where input->'video'->>'videoId' = ${orphan.r.id}`;
    const other = row({ brandId: otherBrandId });
    await q.createVideoJob({
      row: other,
      job: { userId, brandId: otherBrandId, input: {} },
      quota: null,
    });

    const settled = await q.settleOrphanedVideoGenerations(brandId, "ours");
    expect(settled.map((v) => v.id)).toEqual([orphan.r.id]);
    expect(
      await q.settleOrphanedVideoGenerations(brandId, "ours"),
    ).toHaveLength(0);
    const statuses = await sql`select id, status, error from video_generations
                               where id in ${sql([orphan.r.id, live.r.id, done.r.id, other.id])}`;
    const byId = Object.fromEntries(statuses.map((v) => [v.id, v]));
    expect(byId[orphan.r.id]).toMatchObject({
      status: "failed",
      error: "ours",
    });
    expect(byId[live.r.id].status).toBe("pending");
    expect(byId[done.r.id].status).toBe("succeeded");
    expect(byId[other.id].status).toBe("pending");
  });

  /* Integration round 1 B2: the gallery hands each pending row its job so
     any viewer can poll it forward. */
  it("names the in-flight job of each pending row, scoped to the brand", async () => {
    const live = await create();
    const ended = await create();
    const done = await create();
    await sql`update generation_jobs set status = 'failed'
              where input->'video'->>'videoId' = ${ended.r.id}`;
    await q.settleVideoGeneration(done.r.id, { status: "succeeded" });
    const outcome = live.outcome as { ok: true; jobId: string };
    const found = await q.inFlightVideoJobIds(brandId, [
      live.r.id,
      ended.r.id,
      done.r.id,
    ]);
    expect([...found.entries()]).toEqual([[live.r.id, outcome.jobId]]);
    expect(await q.inFlightVideoJobIds(otherBrandId, [live.r.id])).toEqual(
      new Map(),
    );
    expect(await q.inFlightVideoJobIds(brandId, [])).toEqual(new Map());
  });

  it("lists a brand's videos newest first, scoped to the brand", async () => {
    const older = await create();
    await sql`update video_generations set created_at = ${minutesAgo(5)} where id = ${older.r.id}`;
    const newer = await create();
    const rows = await q.listVideoGenerationsForBrand(brandId);
    expect(rows.map((v) => v.id)).toEqual([newer.r.id, older.r.id]);
    expect(
      await q.listVideoGenerationsForBrand(otherBrandId, { ids: [newer.r.id] }),
    ).toEqual([]);
  });

  it("refuses a slideshow without a set and a product clip with one", async () => {
    await expect(
      q.createVideoJob({
        row: row({ kind: "slideshow", source: "set" }),
        job: { userId, brandId, input: {} },
        quota: null,
      }),
    ).rejects.toThrow();
    await expect(
      q.createVideoJob({
        row: row({ setId: randomUUID() }),
        job: { userId, brandId, input: {} },
        quota: null,
      }),
    ).rejects.toThrow();
  });
});
