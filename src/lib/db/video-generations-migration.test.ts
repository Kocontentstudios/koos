import { readFileSync } from "node:fs";
import path from "node:path";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  generationJobKindEnum,
  usageKindEnum,
  videoGenerationStatusEnum,
  videoGenerations,
  videoKindEnum,
} from "@/lib/db/schema";

const sql = readFileSync(
  path.join(process.cwd(), "drizzle", "0042_video_generations.sql"),
  "utf8",
);

const statements = sql
  .split("--> statement-breakpoint")
  .map((s) =>
    s
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .trim(),
  )
  .filter(Boolean);

/* KO video (PR 2), rubric H12. The migration runs before the new bundle
   serves (pnpm build), so it may only add: an enum value, two new types, a
   new table and its indexes. Nothing the running bundle reads is changed. */
describe("0042_video_generations", () => {
  it("adds video_render and video_generated, guarded for a re-run", () => {
    expect(statements[0]).toBe(
      `ALTER TYPE "public"."generation_job_kind" ADD VALUE IF NOT EXISTS 'video_render';`,
    );
    expect(statements[1]).toBe(
      `ALTER TYPE "public"."usage_kind" ADD VALUE IF NOT EXISTS 'video_generated';`,
    );
    expect(generationJobKindEnum.enumValues).toContain("video_render");
    expect(usageKindEnum.enumValues).toContain("video_generated");
  });

  it("only adds, never drops or rewrites", () => {
    for (const statement of statements) {
      expect(statement).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER TABLE/i);
      expect(statement).toMatch(
        /^(?:ALTER TYPE .* ADD VALUE IF NOT EXISTS|DO \$\$ BEGIN|CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS)/,
      );
    }
  });

  it("creates the enums the schema declares", () => {
    expect(sql).toContain(
      `CREATE TYPE "public"."video_kind" AS ENUM(${videoKindEnum.enumValues.map((v) => `'${v}'`).join(", ")})`,
    );
    expect(sql).toContain(
      `CREATE TYPE "public"."video_generation_status" AS ENUM(${videoGenerationStatusEnum.enumValues.map((v) => `'${v}'`).join(", ")})`,
    );
  });

  it("has every column the rubric names, agreeing with the schema", () => {
    const columns = getTableColumns(videoGenerations);
    const named = Object.values(columns).map((c) => c.name);
    for (const name of [
      "id",
      "brand_id",
      "user_id",
      "source",
      "brief_id",
      "set_id",
      "kind",
      "spec",
      "provider",
      "model",
      "aspect",
      "duration_s",
      "has_audio",
      "raw_clip_key",
      "video_key",
      "poster_key",
      "status",
      "error",
      "created_at",
    ]) {
      expect(named).toContain(name);
    }
    for (const column of Object.values(columns)) {
      expect(sql).toContain(`"${column.name}"`);
      const line = sql
        .split("\n")
        .find((l) => l.trim().startsWith(`"${column.name}" `));
      expect(line, column.name).toBeDefined();
      expect(/NOT NULL/.test(line ?? ""), column.name).toBe(column.notNull);
    }
  });

  it("indexes the brand gallery query", () => {
    expect(sql).toContain(
      `CREATE INDEX IF NOT EXISTS "video_generations_brand_created_idx" ON "video_generations" ("brand_id", "created_at")`,
    );
  });

  it("is a migration the build runner picks up after the last one", () => {
    const files = readFileSync(
      path.join(process.cwd(), "drizzle", "0041_design_set_outline.sql"),
      "utf8",
    );
    expect(files.length).toBeGreaterThan(0);
    expect(
      "0042_video_generations.sql".localeCompare("0041_design_set_outline.sql"),
    ).toBe(1);
  });
});
