/**
 * Manual live probe for the video adapters. The gate suite (probe.test.ts)
 * runs only its refusal paths, with a fake key and fetch blocked.
 *
 *   corepack pnpm tsx --env-file=.env src/lib/ai/video/probe.mts
 *     Free: lists the video models the Google key can see and the adapters
 *     resolveVideoProviders would offer. No clip is generated.
 *
 *   corepack pnpm tsx --env-file=.env src/lib/ai/video/probe.mts \
 *     --submit <photo.jpg|png> [--provider google|openai] [--aspect 9:16|16:9]
 *     [--seconds 8] [--agent <name>] [--purpose <why>] [--out <dir>]
 *     Paid: one clip. Checks the photo, aspect and seconds first, so a typo
 *     never spends a budget line. Then, under the ledger lock, refuses when
 *     the ledger is at the budget or reserves a line, submits, appends the
 *     operation id as a settle line, polls every 10s up to the provider
 *     ceiling and saves the mp4 to --out (default /tmp/feat-video/probe).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectImageType, IMAGE_MIME } from "@/lib/images/detect";
import { VIDEO_LIMITS } from "@/lib/video/contract";
import { GEMINI_API_BASE } from "./adapters/google-shared";
import { resolveVideoProviders } from "./index";
import {
  CLIP_BUDGET,
  clipLedgerPath,
  countLedgerClips,
  reserveClip,
  settleClip,
} from "./ledger";
import { normaliseStillImage, stillFailure } from "./media";
import { isVideoAspect, type NativeVideoAspect } from "./types";

const POLL_EVERY_MS = 10_000;
/* VIDEO_CLIP_LEDGER, the same ledger the app's own submit writes; probe.test.ts
   points it at a scratch file to prove a refused run writes nothing. */
const LEDGER_PATH = clipLedgerPath();

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

async function listGoogleVideoModels(): Promise<void> {
  const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!key) {
    console.log("google: GOOGLE_GENERATIVE_AI_API_KEY is not set");
    return;
  }
  const res = await fetch(`${GEMINI_API_BASE}/models?pageSize=1000`, {
    headers: { "x-goog-api-key": key },
  });
  if (!res.ok) {
    console.log(`google: list models HTTP ${res.status}: ${await res.text()}`);
    return;
  }
  const { models = [] } = (await res.json()) as {
    models?: { name: string; supportedGenerationMethods?: string[] }[];
  };
  const video = models.filter((m) => /veo|omni|video/i.test(m.name));
  console.log(`google: ${video.length} video model(s) on this key`);
  for (const m of video) {
    console.log(
      `  ${m.name}  [${(m.supportedGenerationMethods ?? []).join(", ")}]`,
    );
  }
}

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

function readPhoto(photoPath: string): {
  bytes: Uint8Array;
  contentType: string;
} {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(photoPath));
  } catch (error) {
    fail(`Cannot read ${photoPath}: ${String(error)}`);
  }
  const type = detectImageType(bytes);
  if (type !== "png" && type !== "jpeg") {
    fail(
      `${photoPath} is ${type ?? "not an image"}; the adapters take PNG or JPEG.`,
    );
  }
  return { bytes, contentType: IMAGE_MIME[type] };
}

async function submitOne(photoPath: string): Promise<void> {
  const providerId = arg("provider") ?? "google";
  const adapter = resolveVideoProviders(process.env).find(
    (a) => a.id === providerId,
  );
  if (!adapter) fail(`No configured adapter "${providerId}".`);
  const aspectArg = arg("aspect") ?? "9:16";
  if (!isVideoAspect(aspectArg) || aspectArg === "1:1") {
    fail("--aspect must be 9:16 or 16:9 (1:1 is cropped by compose).");
  }
  const aspect: NativeVideoAspect = aspectArg;
  const seconds = Number(arg("seconds") ?? VIDEO_LIMITS.productDurationS);
  if (!adapter.durations.includes(seconds)) {
    fail(
      `--seconds must be one of ${adapter.durations.join(", ")} for ${adapter.model}.`,
    );
  }
  const image = readPhoto(photoPath);
  try {
    await normaliseStillImage(image);
  } catch (error) {
    fail(`${photoPath} would not be sent: ${stillFailure(error).detail}`);
  }

  const reserved = reserveClip(
    {
      at: new Date().toISOString(),
      agent: arg("agent") ?? "probe",
      provider: adapter.id,
      model: adapter.model,
      aspect,
      seconds,
      purpose: arg("purpose") ?? "adapter live probe",
    },
    { path: LEDGER_PATH },
  );
  if (!reserved.ok) {
    fail(
      `Refusing to submit: ${reserved.used} of ${CLIP_BUDGET} clips used (${LEDGER_PATH}).`,
      2,
    );
  }

  const result = await adapter.submit({
    prompt:
      "Slow cinematic push-in on the product on a clean studio surface, soft key light sweeping across it, shallow depth of field. The product keeps its exact shape, colour and label.",
    negativePrompt:
      "on-screen text, captions, logos, watermarks, extra products",
    aspect,
    durationS: seconds,
    image,
    audio: true,
  });

  if (result.ok) {
    settleClip(reserved.reservation, result.operation.operationId, {
      path: LEDGER_PATH,
    });
  }

  if (!result.ok) {
    console.error(`submit failed (${result.reason}): ${result.detail}`);
    process.exit(1);
  }
  console.log(`submitted ${result.operation.operationId}`);

  const started = Date.now();
  while (Date.now() - started < VIDEO_LIMITS.providerCeilingMs) {
    await new Promise((r) => setTimeout(r, POLL_EVERY_MS));
    const poll = await adapter.poll(result.operation);
    const elapsed = Math.round((Date.now() - started) / 1000);
    if (poll.status === "pending") {
      console.log(
        `  ${elapsed}s pending${poll.progress === undefined ? "" : ` ${Math.round(poll.progress * 100)}%`}`,
      );
      continue;
    }
    if (poll.status === "failed") {
      console.error(`  ${elapsed}s failed (${poll.reason}): ${poll.detail}`);
      process.exit(1);
    }
    const outDir = arg("out") ?? "/tmp/feat-video/probe";
    mkdirSync(outDir, { recursive: true });
    const file = join(
      outDir,
      `${adapter.id}-${result.operation.operationId.replace(/[^\w.-]/g, "_")}.mp4`,
    );
    const bytes =
      poll.bytes ?? new Uint8Array(await (await fetch(poll.url)).arrayBuffer());
    writeFileSync(file, bytes);
    console.log(
      `  ${elapsed}s done: ${file} (${bytes.length} bytes, audio claimed ${poll.hasAudio})`,
    );
    return;
  }
  console.error("Gave up at the provider ceiling.");
  process.exit(1);
}

const photo = arg("submit");
if (photo) {
  await submitOne(photo);
} else {
  await listGoogleVideoModels();
  const offered = resolveVideoProviders(process.env);
  console.log(
    `offered: ${offered.map((a) => `${a.id}:${a.model}`).join(", ") || "none"}`,
  );
  console.log(
    `clip ledger: ${countLedgerClips(LEDGER_PATH)} of ${CLIP_BUDGET} used`,
  );
}
