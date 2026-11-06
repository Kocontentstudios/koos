import type {
  VideoAdapter,
  VideoPollResult,
  VideoSubmitInput,
  VideoSubmitResult,
} from "@/lib/ai/video/types";
import type {
  NewVideoGeneration,
  VideoGenerationRow,
} from "@/lib/db/queries/video";
import type { DesignContext } from "@/lib/design/context";
import {
  OVERLAY_TIMINGS,
  type PlanVideoInput,
  type PlanVideoResult,
  VIDEO_DIMENSIONS,
  type VideoAspect,
  type VideoOutputAspect,
  type VideoPlan,
  type VideoProbe,
} from "@/lib/video/contract";
import type { VideoComposer, VideoJobDeps } from "./deps";
import type { FidelityReference } from "./fidelity-judge";

/* Test doubles for the video job: an in-memory row, job, bucket and
   provider, so every transition runs without a database, R2, a model,
   a provider or ffmpeg (rubric H19: gate tests never call a provider). */

export const BRAND_ID = "6c1b1f7e-2f0a-4d8e-9f3a-1b2c3d4e5f60";
export const USER_ID = "0b7c9d2e-1f3a-4b5c-8d6e-7f8091a2b3c4";
export const VIDEO_ID = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
export const JOB_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
export const SET_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
export const IMAGE_KEY = `design-images/${BRAND_ID}/7e1c0a52-3b4d-4c5e-8f60-718293a4b5c6.jpg`;
export const T0 = Date.parse("2026-11-04T10:00:00Z");

export const PLAN: VideoPlan = {
  motionPrompt:
    "A slow push-in on the glass bottle of hibiscus drink on a sunlit wooden table, condensation running down the glass.",
  negativePrompt: "on-screen text, letters, logos, watermarks",
  headline: "Chilled zobo, made fresh",
  cta: "Order now",
  overlays: OVERLAY_TIMINGS,
};

export function planResult(
  overrides: Partial<PlanVideoResult> = {},
): PlanVideoResult {
  return {
    plan: PLAN,
    facts: [],
    offering: "zobo",
    problems: [],
    modelCalls: 1,
    repaired: false,
    ...overrides,
  };
}

export function videoRow(
  overrides: Partial<VideoGenerationRow> = {},
): VideoGenerationRow {
  return {
    id: VIDEO_ID,
    brandId: BRAND_ID,
    userId: USER_ID,
    source: "photo",
    briefId: null,
    setId: null,
    kind: "product",
    spec: { kind: "product", plan: null, crop: null, fidelity: "unchecked" },
    provider: "google",
    model: "veo-test",
    aspect: "9:16",
    width: 1080,
    height: 1920,
    durationS: 8,
    hasAudio: false,
    sourceImageKey: IMAGE_KEY,
    rawClipKey: null,
    videoKey: null,
    posterKey: null,
    watermark: "SynthID",
    status: "pending",
    error: null,
    createdAt: new Date(T0),
    ...overrides,
  };
}

export function probe(
  aspect: VideoOutputAspect,
  overrides: Partial<VideoProbe> = {},
): VideoProbe {
  return {
    durationS: 8,
    ...VIDEO_DIMENSIONS[aspect],
    videoCodec: "h264",
    pixFmt: "yuv420p",
    hasAudio: true,
    audioCodec: "aac",
    audioDurationS: 8,
    faststart: true,
    ...overrides,
  };
}

export interface FakeAdapter extends VideoAdapter {
  submits: VideoSubmitInput[];
  polls: number;
  submitResults: (VideoSubmitResult | Error)[];
  pollResults: (VideoPollResult | Error)[];
}

export function fakeAdapter(
  overrides: Partial<VideoAdapter> = {},
): FakeAdapter {
  const adapter: FakeAdapter = {
    id: "google",
    label: "Test Veo",
    model: "veo-test",
    aspects: ["9:16", "16:9"],
    durations: [8],
    supportsAudio: true,
    supportsImageInput: true,
    watermark: "SynthID",
    pricing: { perSecondUsd: 0.5, perSecondWithAudioUsd: 0.75 },
    submits: [],
    polls: 0,
    submitResults: [],
    pollResults: [],
    async submit(input) {
      adapter.submits.push(input);
      const next = adapter.submitResults.shift() ?? {
        ok: true,
        operation: {
          operationId: "operations/abc",
          provider: adapter.id,
          model: adapter.model,
          submittedAt: new Date(T0).toISOString(),
        },
      };
      if (next instanceof Error) throw next;
      return next;
    },
    async poll() {
      adapter.polls += 1;
      const next = adapter.pollResults.shift() ?? { status: "pending" };
      if (next instanceof Error) throw next;
      return next;
    },
    ...overrides,
  };
  return adapter;
}

export interface FakeComposer extends VideoComposer {
  calls: string[];
  lastCompose?: Parameters<VideoComposer["composeVideo"]>[0];
  lastOverlay?: Parameters<VideoComposer["renderVideoOverlay"]>[0];
  sourceProbe: VideoProbe;
  outputProbe?: VideoProbe;
  frames: Uint8Array[];
}

export function fakeComposer(aspect: VideoAspect = "9:16"): FakeComposer {
  const composer: FakeComposer = {
    calls: [],
    sourceProbe: probe("9:16", { width: 720, height: 1280 }),
    frames: [1, 2, 3, 4, 5].map((n) => new Uint8Array([n])),
    squareCrop(input) {
      composer.calls.push(`crop:${input.sourceWidth}x${input.sourceHeight}`);
      return { x: 0, y: 280, width: 720, height: 720 };
    },
    async composeVideo(input) {
      composer.calls.push("compose");
      composer.lastCompose = input;
      return {
        videoPath: `${input.workDir}/video.mp4`,
        posterPath: `${input.workDir}/poster.jpg`,
        probe: composer.outputProbe ?? probe(aspect),
        ms: 10,
      };
    },
    async composeSlideshow(input) {
      composer.calls.push(`slideshow:${input.frames.length}`);
      return {
        videoPath: `${input.workDir}/video.mp4`,
        posterPath: `${input.workDir}/poster.jpg`,
        probe:
          composer.outputProbe ??
          probe(input.aspect, {
            durationS: 12,
            hasAudio: false,
            audioCodec: null,
            audioDurationS: null,
          }),
        ms: 10,
      };
    },
    async renderVideoOverlay(input) {
      composer.calls.push("overlay");
      composer.lastOverlay = input;
      const size = VIDEO_DIMENSIONS[input.aspect];
      return { ...size, layers: [] };
    },
    async probeVideo() {
      composer.calls.push("probe");
      return composer.sourceProbe;
    },
    async extractFrames(_path, times) {
      composer.calls.push(`frames:${times.join(",")}`);
      return composer.frames.slice(0, times.length);
    },
  };
  return composer;
}

export interface FakeWorld {
  deps: VideoJobDeps;
  row: VideoGenerationRow;
  job: { status?: string; result?: unknown; error?: string | null };
  jobWrites: { status?: string; result?: unknown; error?: string | null }[];
  bucket: Map<string, Uint8Array>;
  usage: unknown[];
  logs: string[];
  errors: string[];
  clock: { now: number };
  adapter: FakeAdapter;
  composer: FakeComposer | null;
  judge: (boolean | null)[];
  /** The references each judged frame was compared with. */
  judged: { frame: Uint8Array; reference: FidelityReference }[];
  /** Every input the job handed the planner. */
  planInputs: PlanVideoInput[];
  /** What the end card's CTA pill fit answers, by text; true otherwise. */
  fits: (text: string) => boolean;
  /** What the contact line's fit answers, by text; true otherwise. */
  contactFits: (text: string) => boolean;
  enabled: boolean;
  /** Whether the row's job is still pending or running. */
  jobInFlight(): boolean;
}

const CONTEXT = {
  brand: {
    id: BRAND_ID,
    name: "Zobo Republic",
    websiteUrl: "https://www.zoborepublic.ng",
  },
  brandSummary: {
    name: "Zobo Republic",
    websiteUrl: "https://www.zoborepublic.ng",
  },
  briefText: "Chilled zobo. Order on WhatsApp 0803 555 0142.",
  title: null,
} as unknown as DesignContext;

export function fakeWorld({
  row = videoRow(),
  adapter = fakeAdapter(),
  composer = fakeComposer(),
  plan = planResult(),
}: {
  row?: VideoGenerationRow;
  adapter?: FakeAdapter;
  composer?: FakeComposer | null;
  plan?: PlanVideoResult;
} = {}): FakeWorld {
  const world: FakeWorld = {
    row: { ...row },
    job: {},
    jobWrites: [],
    bucket: new Map(),
    usage: [],
    logs: [],
    errors: [],
    clock: { now: T0 },
    adapter,
    composer,
    judge: [true, true, true, true, true],
    judged: [],
    planInputs: [],
    fits: () => true,
    contactFits: () => true,
    enabled: true,
    jobInFlight: () =>
      world.job.status === undefined ||
      world.job.status === "pending" ||
      world.job.status === "running",
    deps: undefined as unknown as VideoJobDeps,
  };
  const files = new Map<string, Uint8Array>();
  world.deps = {
    now: () => world.clock.now,
    enabled: () => world.enabled,
    adapters: () => [world.adapter],
    clipLedger: null,
    composer: async () => world.composer,
    db: {
      async updateJob(_id, patch) {
        world.jobWrites.push(patch);
        Object.assign(world.job, patch);
      },
      async touchJob() {},
      async getVideo(id) {
        return id === world.row.id ? { ...world.row } : null;
      },
      async updatePendingVideo(_id, patch) {
        if (world.row.status === "pending") {
          Object.assign(world.row, patch as Partial<NewVideoGeneration>);
        }
      },
      async settleVideo(_id, patch, usage) {
        if (world.row.status !== "pending") return null;
        Object.assign(world.row, patch);
        if (usage && patch.status === "succeeded") world.usage.push(usage);
        return { ...world.row };
      },
      async slideshowSource() {
        return {
          kind: "carousel",
          frames: [
            { generationId: "g0", imageKey: "generated/a/0.png", role: "hook" },
            { generationId: "g1", imageKey: "generated/a/1.png", role: "body" },
            { generationId: "g2", imageKey: "generated/a/2.png", role: "cta" },
          ],
        };
      },
      async failAbandonedJobs() {
        return [];
      },
      async settleOrphanedVideos(_brandId, error) {
        if (world.row.status !== "pending" || world.jobInFlight()) return [];
        Object.assign(world.row, { status: "failed", error });
        return [{ ...world.row }];
      },
    },
    sign: async (key) => `https://signed.example/${key}`,
    storage: {
      async upload(key, body) {
        world.bucket.set(key, body);
      },
      async read(key) {
        const bytes = world.bucket.get(key);
        if (!bytes) throw new Error(`no object ${key}`);
        return bytes;
      },
    },
    context: async () => CONTEXT,
    loadPhoto: async () => ({
      bytes: new Uint8Array([0xff, 0xd8, 0xff]),
      contentType: "image/jpeg",
      width: 1000,
      height: 1000,
    }),
    lookAtPhoto: async () => ({
      description: "glass bottle of red drink, table",
      subject: { x: 0.3, y: 0.2, w: 0.4, h: 0.6 },
      face: null,
      heads: [],
      items: [],
      peopleVisible: false,
      headsAskedAgain: false,
    }),
    judgeFrame: async (frame, reference) => {
      world.judged.push({ frame, reference });
      return world.judge.shift() ?? null;
    },
    endCardFits: async () => ({
      cta: async (text) => world.fits(text),
      contact: async (text) => world.contactFits(text),
    }),
    plan: async (input) => {
      world.planInputs.push(input);
      return plan;
    },
    fetchClip: async () => new Uint8Array([9, 9, 9]),
    makeWorkDir: async () => "/work",
    removeWorkDir: async () => {},
    writeFile: async (path, bytes) => {
      files.set(path, bytes);
    },
    readFile: async (path) => files.get(path) ?? new Uint8Array([7]),
    log: (line) => world.logs.push(line),
    logError: (message) => world.errors.push(message),
  };
  return world;
}

export function productJob(
  world: FakeWorld,
  video: Record<string, unknown> = {},
) {
  return {
    id: JOB_ID,
    userId: USER_ID,
    brandId: BRAND_ID,
    createdAt: new Date(T0),
    input: {
      video: {
        kind: "product",
        videoId: VIDEO_ID,
        aspect: "9:16",
        durationS: 8,
        audio: true,
        imageKey: IMAGE_KEY,
        briefId: null,
        prompt: null,
        ...video,
      },
    },
    result: world.job.result ?? null,
  };
}
