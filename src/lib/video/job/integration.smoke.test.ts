// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/* wiring.ts reaches the database and bucket modules at import; this test
   brings its own in-memory ones (testing.ts), so those are stubbed out. */
vi.mock("@/lib/db/queries", () => ({
  getDesignSet: vi.fn(),
  listSetFrames: vi.fn(),
  touchGenerationJob: vi.fn(),
  updateGenerationJob: vi.fn(),
}));
vi.mock("@/lib/db/queries/video", () => ({
  failAbandonedVideoJobs: vi.fn(),
  getVideoGenerationById: vi.fn(),
  settleOrphanedVideoGenerations: vi.fn(),
  settleVideoGeneration: vi.fn(),
  updatePendingVideoGeneration: vi.fn(),
}));
vi.mock("@/lib/design/context", () => ({ resolveDesignContext: vi.fn() }));
vi.mock("@/lib/design/quality/plate-check", () => ({ lookAtPhoto: vi.fn() }));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  getObjectBytes: vi.fn(),
  getSignedReadUrl: vi.fn(),
  uploadObject: vi.fn(),
}));
vi.mock("@/lib/uploads/design-image", () => ({
  DesignImageError: class extends Error {},
  loadDesignImage: vi.fn(),
}));
vi.mock("@/lib/video/plan/plan", () => ({ planVideo: vi.fn() }));

import { closeRenderPool } from "@/lib/design/render/satori-pool";
import { probeVideo } from "@/lib/video/compose";
import { fixtureContext, lavfiClip } from "@/lib/video/compose/test-fixtures";
import {
  type OverlayRenderInput,
  VIDEO_LIMITS,
  type VideoJobResult,
} from "@/lib/video/contract";
import type { VideoComposer } from "./deps";
import { runVideoJobSlice } from "./run";
import {
  BRAND_ID,
  type FakeWorld,
  fakeWorld,
  JOB_ID,
  productJob,
  SET_ID,
  T0,
  USER_ID,
  VIDEO_ID,
  videoRow,
} from "./testing";
import { loadVideoComposer } from "./wiring";

/**
 * The V3 job driving V2's real composer (no fakes past the job's own
 * database, bucket and provider): ffmpeg, ffprobe and satori run for real
 * on an 8s lavfi clip and on three rendered PNGs. What this holds that the
 * unit tests cannot: the job hands V2 inputs V2 accepts (a crop for the
 * probed clip's size, frames at times inside the clip, the owner's contact
 * for the end card), and V2's outputs satisfy the job's H4/H5 checks.
 */

let dir: string;
let clip: Uint8Array;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "koos-video-seam-"));
  clip = new Uint8Array(
    await readFile(
      await lavfiClip(join(dir, "provider.mp4"), {
        seconds: VIDEO_LIMITS.productDurationS,
      }),
    ),
  );
}, 120_000);

afterAll(async () => {
  await closeRenderPool();
  await rm(dir, { recursive: true, force: true });
});

interface Spied {
  composer: VideoComposer;
  overlays: OverlayRenderInput[];
}

async function realComposer(): Promise<Spied> {
  const real = await loadVideoComposer();
  const overlays: OverlayRenderInput[] = [];
  return {
    overlays,
    composer: {
      ...real,
      renderVideoOverlay: (input) => {
        overlays.push(input);
        return real.renderVideoOverlay(input);
      },
    },
  };
}

/* The fake world's work dir and files are in memory; V2 spawns ffmpeg on
   real paths, so they go to disk here. */
function onDisk(world: FakeWorld) {
  world.deps.makeWorkDir = () => mkdtemp(join(dir, "work-"));
  world.deps.removeWorkDir = (d) => rm(d, { recursive: true, force: true });
  world.deps.writeFile = (path, bytes) => writeFile(path, bytes);
  world.deps.readFile = async (path) => new Uint8Array(await readFile(path));
  world.deps.context = async () => fixtureContext();
  world.deps.loadPhoto = async () => ({
    bytes: new Uint8Array([0xff, 0xd8, 0xff]),
    contentType: "image/jpeg",
    width: 720,
    height: 1280,
  });
}

async function productToSuccess(aspect: "9:16" | "1:1") {
  const { composer, overlays } = await realComposer();
  const world = fakeWorld({
    row: videoRow({
      aspect,
      ...(aspect === "1:1" ? { width: 1080, height: 1080 } : {}),
    }),
    composer: null,
  });
  world.deps.composer = async () => composer;
  onDisk(world);
  const video = { aspect, endCardContact: "WhatsApp 0809 111 2222" };
  const slice = () => runVideoJobSlice(productJob(world, video), world.deps);

  await slice();
  world.adapter.pollResults.push({
    status: "done",
    bytes: clip,
    contentType: "video/mp4",
    hasAudio: true,
  });
  world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
  await slice();
  await slice();
  return { world, overlays };
}

async function probeStored(world: FakeWorld, name: string) {
  const bytes = world.bucket.get(`videos/${BRAND_ID}/${VIDEO_ID}/${name}`);
  if (!bytes) throw new Error(`no ${name} stored`);
  const path = join(dir, `${world.row.aspect.replace(":", "x")}-${name}`);
  await writeFile(path, bytes);
  return probeVideo(path);
}

describe("the video job on V2's real composer", () => {
  it("finishes a 9:16 product clip as an H.264/AAC faststart mp4 with the owner's contact on the end card", async () => {
    const { world, overlays } = await productToSuccess("9:16");
    expect(world.errors).toEqual([]);
    expect(world.job.status).toBe("succeeded");
    expect((world.job.result as VideoJobResult).video.status).toBe("succeeded");
    expect(overlays.map((o) => o.endCardContact)).toEqual([
      "WhatsApp 0809 111 2222",
    ]);
    expect(await probeStored(world, "video.mp4")).toMatchObject({
      width: 1080,
      height: 1920,
      videoCodec: "h264",
      pixFmt: "yuv420p",
      hasAudio: true,
      audioCodec: "aac",
      faststart: true,
    });
    expect(world.bucket.has(`videos/${BRAND_ID}/${VIDEO_ID}/poster.jpg`)).toBe(
      true,
    );
    expect(world.usage).toHaveLength(1);
  }, 180_000);

  it("crops 1:1 for the probed 720x1280 clip, which V2's crop check accepts", async () => {
    const { world } = await productToSuccess("1:1");
    expect(world.errors).toEqual([]);
    expect(world.job.status).toBe("succeeded");
    expect(world.row.spec).toMatchObject({ kind: "product" });
    const crop = (world.row.spec as { crop: { width: number } | null }).crop;
    expect(crop?.width).toBeGreaterThanOrEqual(720);
    expect(await probeStored(world, "video.mp4")).toMatchObject({
      width: 1080,
      height: 1080,
      hasAudio: true,
    });
  }, 180_000);

  it("turns three set frames into a slideshow in one slice, with no provider", async () => {
    const { composer } = await realComposer();
    const world = fakeWorld({
      row: videoRow({
        kind: "slideshow",
        source: "set",
        setId: SET_ID,
        provider: "ffmpeg",
        model: "slideshow",
        aspect: "4:5",
        width: 1080,
        height: 1350,
        durationS: null,
      }),
      composer: null,
    });
    world.deps.composer = async () => composer;
    onDisk(world);
    const ffmpegFrame = async (i: number) => {
      const path = join(dir, `frame-${i}.png`);
      const { runBinary } = await import("@/lib/video/compose/run");
      await runBinary("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=${["#3B1F2B", "#F4E9DC", "#C2573A"][i]}:s=1080x1350`,
        "-frames:v",
        "1",
        path,
      ]);
      return new Uint8Array(await readFile(path));
    };
    for (const i of [0, 1, 2])
      world.bucket.set(`generated/a/${i}.png`, await ffmpegFrame(i));

    await runVideoJobSlice(
      {
        id: JOB_ID,
        userId: USER_ID,
        brandId: BRAND_ID,
        createdAt: new Date(T0),
        input: {
          video: { kind: "slideshow", videoId: VIDEO_ID, setId: SET_ID },
        },
        result: null,
      },
      world.deps,
    );

    expect(world.errors).toEqual([]);
    expect(world.job.status).toBe("succeeded");
    expect(world.adapter.submits).toHaveLength(0);
    /* Logged for cost, at zero: the quota counts product rows only. */
    expect(world.usage).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({
          videoKind: "slideshow",
          estimatedCostUsd: 0,
        }),
      }),
    ]);
    const probe = await probeStored(world, "video.mp4");
    expect(probe).toMatchObject({
      width: 1080,
      height: 1350,
      videoCodec: "h264",
      hasAudio: false,
      faststart: true,
    });
  }, 180_000);
});
