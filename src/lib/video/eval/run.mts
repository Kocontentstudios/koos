import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { generateObject } from "ai";
import sharp from "sharp";
import { z } from "zod";
import { getModel } from "@/lib/ai/provider";
import { resolveVideoProviders, type VideoAdapter } from "@/lib/ai/video";
import { CLIP_BUDGET, countLedgerClips } from "@/lib/ai/video/ledger";
import { closeRenderPool } from "@/lib/design/render/satori-pool";
import { brandSummaryFrom } from "@/lib/jobs/brand-summary";
import { extractFrames } from "@/lib/video/compose";
import { fixtureContext } from "@/lib/video/compose/test-fixtures";
import { VIDEO_LIMITS, type VideoAspect } from "@/lib/video/contract";
import { runVideoJobSlice } from "@/lib/video/job/run";
import { fakeWorld, productJob, videoRow } from "@/lib/video/job/testing";
import { productionVideoJobDeps } from "@/lib/video/job/wiring";
import { VIDEO_EVAL_CASES, type VideoEvalCase } from "./cases";

const score = z.number().int().min(1).max(5);
const review = z.object({
  fidelity: score,
  legibility: score,
  paletteMatch: score,
  unwarped: z.boolean(),
  wouldPost: score,
  notes: z.string(),
});

const manifest = z.object({
  items: z.array(
    z.object({
      case: z.string(),
      file: z.string(),
      sourceUrl: z.url(),
      licence: z.string().min(1),
      real: z.boolean(),
    }),
  ),
});

const aspects: readonly VideoAspect[] = ["9:16", "1:1", "16:9"];

async function runCase(
  adapter: VideoAdapter,
  testCase: VideoEvalCase,
  photo: Awaited<ReturnType<typeof loadPhoto>>,
  aspect: VideoAspect,
  dir: string,
) {
  await mkdir(dir, { recursive: false });
  const world = fakeWorld({
    row: videoRow({
      aspect,
      id: randomUUID(),
      provider: adapter.id,
      model: adapter.model,
    }),
  });
  const real = productionVideoJobDeps();
  const jobId = randomUUID();
  const context = fixtureContext({ name: "KO OS Product Eval" });
  context.logoCandidates = [];
  context.briefText = testCase.brief;
  context.brandSummary = brandSummaryFrom(context.brand);
  const deps = {
    ...real,
    enabled: () => true,
    adapters: () => [adapter],
    db: world.deps.db,
    storage: world.deps.storage,
    sign: world.deps.sign,
    context: async () => context,
    loadPhoto: async () => photo,
  };
  const start = Date.now();
  const deadline = start + VIDEO_LIMITS.providerCeilingMs + 300_000;
  while (world.jobInFlight() && Date.now() < deadline) {
    await runVideoJobSlice(
      {
        ...productJob(world, {
          videoId: world.row.id,
          aspect,
          prompt: testCase.brief,
          endCardContact: testCase.endCardContact,
        }),
        id: jobId,
        createdAt: new Date(start),
      },
      deps,
    );
    if (world.jobInFlight())
      await setTimeout(VIDEO_LIMITS.providerPollIntervalMs);
  }
  const latencyMs = Date.now() - start;
  const clip = [...world.bucket].find(([key]) =>
    key.endsWith("/video.mp4"),
  )?.[1];
  if (world.row.status !== "succeeded" || !clip) {
    return {
      case: testCase.id,
      aspect,
      latencyMs,
      technical: false as const,
      error: world.row.error ?? "job did not complete",
    };
  }

  const video = join(dir, "video.mp4");
  await writeFile(video, clip);
  const duration = VIDEO_LIMITS.productDurationS;
  const frames = await extractFrames(
    video,
    [1, duration / 2, duration - 0.5],
    dir,
  );
  const { object } = await generateObject({
    model: getModel("strategy"),
    schema: review,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(60_000),
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `Judge a product ad. The first image is the product reference. The next three are chronological frames of the finished clip. Score fidelity to the reference, overlay legibility and contrast, match to the brand palette (${context.brand.primaryColor}, ${context.brand.secondaryColor}, ${context.brand.additionalColors?.join(", ")}), and whether an owner would post it, from 1 (poor) to 5 (excellent). Mark unwarped false for any warped, scrambled, or invented text or logo. Judge legibility where the overlays appear. Explain any deductions. Owner brief: ${testCase.brief}`,
          },
          { type: "image", image: photo.bytes, mediaType: photo.contentType },
          ...frames.map((image) => ({
            type: "image" as const,
            image,
            mediaType: "image/jpeg",
          })),
        ],
      },
    ],
  });
  return {
    case: testCase.id,
    aspect,
    latencyMs,
    technical: true as const,
    ...object,
    usage: world.usage,
  };
}

async function loadPhoto(path: string) {
  const bytes = new Uint8Array(await readFile(path));
  const { format, width, height } = await sharp(bytes).metadata();
  if (format !== "jpeg" || !width || !height)
    throw new Error(`Invalid JPEG fixture: ${path}`);
  return { bytes, width, height, contentType: "image/jpeg" };
}

async function main() {
  const [fixturePath, outputPath, mode = "--check"] = process.argv.slice(2);
  if (
    !fixturePath ||
    !outputPath ||
    !["--check", "--live"].includes(mode) ||
    process.argv.length > 5
  ) {
    throw new Error(
      "Usage: run.mts <fixture-directory> <new-output-directory> [--check|--live]",
    );
  }

  const sources = manifest.parse(
    JSON.parse(await readFile(join(fixturePath, "manifest.json"), "utf8")),
  );
  const fixtures = await Promise.all(
    VIDEO_EVAL_CASES.map(async (testCase) => {
      const source = sources.items.find(
        (item) => item.case === testCase.id && item.file === testCase.photo,
      );
      if (!source)
        throw new Error(`Missing source manifest entry for ${testCase.id}`);
      return {
        testCase,
        source,
        photo: await loadPhoto(join(fixturePath, testCase.photo)),
      };
    }),
  );
  if (fixtures.filter(({ source }) => source.real).length < 5) {
    throw new Error("The eval requires at least five real product photos");
  }

  const adapters = resolveVideoProviders();
  if (mode === "--check") {
    console.log(
      `${fixtures.length} fixture photos valid. Configured providers: ${adapters.map(({ id, model }) => `${id}:${model}`).join(", ") || "none"}.`,
    );
    return;
  }
  const ledger = process.env.VIDEO_CLIP_LEDGER?.trim();
  if (!ledger)
    throw new Error("Set VIDEO_CLIP_LEDGER to the shared PR 2 clip ledger");
  await readFile(ledger);
  if (!adapters.length) throw new Error("No video provider is configured");
  const planned = fixtures.length * adapters.length;
  if (countLedgerClips(ledger) + planned > CLIP_BUDGET) {
    throw new Error(
      `The shared ledger has fewer than ${planned} clips remaining`,
    );
  }

  const output = resolve(outputPath);
  await mkdir(output);
  for (const adapter of adapters) {
    const providerDir = join(output, adapter.id);
    await mkdir(providerDir);
    const results = [];
    for (const [index, { testCase, photo }] of fixtures.entries()) {
      const aspect = aspects[index % aspects.length];
      const dir = join(providerDir, testCase.id);
      console.log(
        `${adapter.id} ${index + 1}/${fixtures.length} ${testCase.id} ${aspect}`,
      );
      try {
        const result = await runCase(adapter, testCase, photo, aspect, dir);
        results.push(result);
      } catch {
        results.push({
          case: testCase.id,
          aspect,
          technical: false as const,
          error: "render or vision review threw",
        });
      }
      await writeFile(
        join(providerDir, "results.json"),
        JSON.stringify(
          { provider: adapter.id, model: adapter.model, results },
          null,
          2,
        ),
      );
    }
    const scored = results.filter((result) => result.technical);
    const mean = (field: "fidelity" | "legibility" | "wouldPost") =>
      scored.reduce((total, result) => total + result[field], 0) /
      scored.length;
    const passed =
      scored.length === fixtures.length &&
      scored.every(
        (result) =>
          result.fidelity >= 3 && result.legibility >= 4 && result.unwarped,
      ) &&
      mean("fidelity") >= 4 &&
      mean("legibility") >= 4.3 &&
      mean("wouldPost") >= 3.8;
    console.log(
      `${adapter.id}: ${scored.length}/${fixtures.length} scored. ${passed ? "PASS" : "FAIL"}.`,
    );
    if (!passed) process.exitCode = 1;
  }
}

try {
  await main();
} finally {
  await closeRenderPool();
}
