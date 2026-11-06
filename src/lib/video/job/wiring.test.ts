import { beforeEach, describe, expect, it, vi } from "vitest";

const getDesignSet = vi.fn();
const listSetFrames = vi.fn();
const loadDesignImage = vi.fn();

vi.mock("@/lib/db/queries", () => ({
  getDesignSet: (...a: unknown[]) => getDesignSet(...a),
  listSetFrames: (...a: unknown[]) => listSetFrames(...a),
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
vi.mock("@/lib/design/quality/plate-check", () => ({
  lookAtPhoto: vi.fn(),
}));
vi.mock("@/lib/storage", async () => ({
  ...(await import("@/lib/storage-keys")),
  getObjectBytes: vi.fn(),
  getSignedReadUrl: vi.fn(),
  uploadObject: vi.fn(),
}));
vi.mock("@/lib/uploads/design-image", async () => {
  class DesignImageError extends Error {
    constructor(readonly fault: string) {
      super(`Image not usable: ${fault}`);
    }
  }
  return {
    DesignImageError,
    loadDesignImage: (...a: unknown[]) => loadDesignImage(...a),
  };
});
vi.mock("@/lib/video/plan/plan", () => ({ planVideo: vi.fn() }));

import { DesignImageError } from "@/lib/uploads/design-image";
import { VideoJobFailure } from "./failure";
import { MAX_CLIP_BYTES } from "./run";
import {
  clipLedgerFromEnv,
  fetchProviderClip,
  loadVideoComposer,
  productionVideoJobDeps,
  resolveConfiguredVideoAdapters,
  slideshowSourceFor,
} from "./wiring";

beforeEach(() => vi.clearAllMocks());

describe("the integration seam", () => {
  it("offers V1's configured adapters in AI_VIDEO_PROVIDERS order", () => {
    expect(resolveConfiguredVideoAdapters({})).toEqual([]);
    expect(
      resolveConfiguredVideoAdapters({ GOOGLE_GENERATIVE_AI_API_KEY: "k" }).map(
        (a) => a.id,
      ),
    ).toEqual(["google"]);
    expect(
      resolveConfiguredVideoAdapters({
        GOOGLE_GENERATIVE_AI_API_KEY: "k",
        OPENAI_API_KEY: "k",
        AI_VIDEO_PROVIDERS: "openai,google",
      }).map((a) => a.id),
    ).toEqual(["openai", "google"]);
  });

  it("an empty OpenAI key leaves Sora out rather than failing on submit", () => {
    expect(
      resolveConfiguredVideoAdapters({
        GOOGLE_GENERATIVE_AI_API_KEY: "k",
        OPENAI_API_KEY: "",
      }).map((a) => a.id),
    ).toEqual(["google"]);
  });

  it("hands the job V2's real composer, every function the job calls", async () => {
    const compose = await import("@/lib/video/compose");
    const composer = await loadVideoComposer();
    expect(composer).toEqual({
      squareCrop: compose.squareCrop,
      composeVideo: compose.composeVideo,
      composeSlideshow: compose.composeSlideshow,
      renderVideoOverlay: compose.renderVideoOverlay,
      probeVideo: compose.probeVideo,
      extractFrames: compose.extractFrames,
    });
    for (const fn of Object.values(composer)) expect(fn).toBeTypeOf("function");
  });
});

describe("fetchProviderClip", () => {
  const ok = (bytes: number, headers: Record<string, string> = {}) =>
    vi.fn(
      async () => new Response(new Uint8Array(bytes), { status: 200, headers }),
    );

  it("fetches an https clip", async () => {
    const fetchImpl = ok(3);
    const bytes = await fetchProviderClip(
      "https://cdn.example/c.mp4",
      fetchImpl as never,
    );
    expect(bytes.byteLength).toBe(3);
  });

  it("refuses a URL that is not https", async () => {
    await expect(
      fetchProviderClip("http://cdn.example/c.mp4", ok(1) as never),
    ).rejects.toThrow("https");
    await expect(
      fetchProviderClip("file:///etc/passwd", ok(1) as never),
    ).rejects.toThrow();
  });

  it("refuses an error status and an oversized clip", async () => {
    const notFound = vi.fn(async () => new Response("", { status: 404 }));
    await expect(
      fetchProviderClip("https://x/c", notFound as never),
    ).rejects.toThrow("404");
    const huge = ok(1, { "content-length": String(MAX_CLIP_BYTES + 1) });
    await expect(
      fetchProviderClip("https://x/c", huge as never),
    ).rejects.toThrow("bytes");
  });
});

describe("slideshowSourceFor", () => {
  const row = (over: Record<string, unknown>) => ({
    id: "g",
    setId: "s",
    frameIndex: 0,
    frameCount: 3,
    supersededBy: null,
    status: "succeeded",
    imageKey: "generated/b/0.png",
    rationale: { role: "body", title: "" },
    createdAt: new Date(0),
    ...over,
  });

  it("returns a set's live finished frames in order with their roles", async () => {
    getDesignSet.mockResolvedValue({ kind: "carousel" });
    listSetFrames.mockResolvedValue([
      row({ id: "g0", frameIndex: 0, rationale: { role: "hook" } }),
      row({ id: "old1", frameIndex: 1, supersededBy: "g1" }),
      row({ id: "g1", frameIndex: 1, imageKey: "generated/b/1.png" }),
      row({
        id: "g2",
        frameIndex: 2,
        rationale: { role: "cta" },
        status: "failed",
      }),
      row({
        id: "g3",
        frameIndex: 2,
        rationale: { role: "cta" },
        imageKey: "deliverables/x.png",
      }),
    ]);
    expect(await slideshowSourceFor("b", "s")).toEqual({
      kind: "carousel",
      frames: [
        { generationId: "g0", imageKey: "generated/b/0.png", role: "hook" },
        { generationId: "g1", imageKey: "generated/b/1.png", role: "body" },
      ],
    });
  });

  it("answers null for a set the brand does not have", async () => {
    getDesignSet.mockResolvedValue(null);
    listSetFrames.mockResolvedValue([]);
    expect(await slideshowSourceFor("b", "s")).toBeNull();
  });
});

describe("productionVideoJobDeps.loadPhoto", () => {
  it("makes an unusable photo the owner's to change", async () => {
    loadDesignImage.mockRejectedValue(new DesignImageError("blank" as never));
    const err = await productionVideoJobDeps()
      .loadPhoto("k", "b")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VideoJobFailure);
    expect((err as VideoJobFailure).code).toBe("invalid");
  });

  it("keeps a bucket failure ours", async () => {
    loadDesignImage.mockRejectedValue(new Error("R2 503"));
    const err = await productionVideoJobDeps()
      .loadPhoto("k", "b")
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(VideoJobFailure);
  });
});

/* Integration round 1 M4: the app's submit wrote no ledger line. */
describe("clipLedgerFromEnv", () => {
  it("keeps no ledger unless VIDEO_CLIP_LEDGER names one", () => {
    expect(clipLedgerFromEnv({})).toBeNull();
    expect(clipLedgerFromEnv({ VIDEO_CLIP_LEDGER: " " })).toBeNull();
  });

  it("reserves and settles lines in the named file, and refuses at the budget", async () => {
    const { mkdtemp, readFile, rm, writeFile } = await import(
      "node:fs/promises"
    );
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "koos-ledger-"));
    try {
      const path = join(dir, "clip-ledger.jsonl");
      const ledger = clipLedgerFromEnv({ VIDEO_CLIP_LEDGER: path });
      if (!ledger) throw new Error("no ledger");
      const details = {
        provider: "google",
        model: "gemini-omni-1.1-flash",
        aspect: "9:16",
        seconds: 8,
        purpose: "app job j1",
      };
      const first = ledger.reserve(details);
      expect(first.ok).toBe(true);
      if (first.ok) ledger.settle(first.id, "operations/abc");
      const lines = (await readFile(path, "utf8"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      expect(lines).toMatchObject([
        { type: "reserve", agent: "koos-app", ...details },
        { type: "settle", operationId: "operations/abc" },
      ]);
      await writeFile(
        path,
        Array.from({ length: 25 }, (_, i) =>
          JSON.stringify({ type: "reserve", id: `x${i}` }),
        ).join("\n"),
      );
      expect(ledger.reserve(details)).toEqual({
        ok: false,
        used: 25,
        budget: 25,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
