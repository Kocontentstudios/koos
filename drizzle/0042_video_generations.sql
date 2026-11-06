-- KO video (PR 2). A video job is a generation_jobs row of kind video_render;
-- the clip it makes is one video_generations row, created pending with the job
-- so a clip in flight holds its quota unit, and settled once when the job
-- ends. Postgres 12+ allows ADD VALUE inside the runner's transaction as long
-- as nothing in the same file uses the new value, and nothing here does.
ALTER TYPE "public"."generation_job_kind" ADD VALUE IF NOT EXISTS 'video_render';
--> statement-breakpoint
ALTER TYPE "public"."usage_kind" ADD VALUE IF NOT EXISTS 'video_generated';
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."video_kind" AS ENUM('product', 'slideshow');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."video_generation_status" AS ENUM('pending', 'succeeded', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "video_generations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "source" text NOT NULL CHECK ("source" IN ('photo', 'brief', 'prompt', 'set')),
  "brief_id" uuid REFERENCES "design_briefs"("id") ON DELETE SET NULL,
  "set_id" uuid,
  "kind" "video_kind" NOT NULL,
  "spec" jsonb NOT NULL,
  "provider" text NOT NULL,
  "model" text NOT NULL,
  "aspect" text NOT NULL,
  "width" integer,
  "height" integer,
  "duration_s" double precision,
  "has_audio" boolean DEFAULT false NOT NULL,
  "source_image_key" text,
  "raw_clip_key" text,
  "video_key" text,
  "poster_key" text,
  "watermark" text,
  "status" "video_generation_status" DEFAULT 'pending' NOT NULL,
  "error" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  -- A slideshow is always of a set, and a product clip never is.
  CONSTRAINT "video_generations_kind_set_check" CHECK (
    ("kind" = 'slideshow' AND "set_id" IS NOT NULL)
    OR ("kind" = 'product' AND "set_id" IS NULL)
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "video_generations_brand_created_idx" ON "video_generations" ("brand_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "video_generations_set_id_idx" ON "video_generations" ("set_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "video_generations_brief_id_idx" ON "video_generations" ("brief_id");
