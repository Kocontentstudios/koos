import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveVideoProviders } from "@/lib/ai/video";
import { CLIP_BUDGET, reserveClip, settleClip } from "@/lib/ai/video/ledger";
import type { VideoAdapter, VideoEnv } from "@/lib/ai/video/types";
import {
  getDesignSet,
  listSetFrames,
  touchGenerationJob,
  updateGenerationJob,
} from "@/lib/db/queries";
import {
  failAbandonedVideoJobs,
  getVideoGenerationById,
  settleOrphanedVideoGenerations,
  settleVideoGeneration,
  updatePendingVideoGeneration,
} from "@/lib/db/queries/video";
import { resolveDesignContext } from "@/lib/design/context";
import { lookAtPhoto } from "@/lib/design/quality/plate-check";
import { liveFrames, serializedFrameOf } from "@/lib/design/sequence/frames";
import {
  getObjectBytes,
  getSignedReadUrl,
  STORAGE_PREFIXES,
  uploadObject,
} from "@/lib/storage";
import { DesignImageError, loadDesignImage } from "@/lib/uploads/design-image";
import { koVideoEnabled } from "@/lib/video/flag";
import { endCardFitsFor } from "@/lib/video/plan/end-card-fit";
import { planVideo } from "@/lib/video/plan/plan";
import type {
  ClipLedger,
  SlideshowSource,
  VideoComposer,
  VideoJobDeps,
} from "./deps";
import { VideoJobFailure } from "./failure";
import { judgeFrameAgainstPhoto } from "./fidelity-judge";
import { MAX_CLIP_BYTES } from "./run";

/** V1's registry: configured adapters in AI_VIDEO_PROVIDERS order. */
export function resolveConfiguredVideoAdapters(
  env: VideoEnv = process.env,
): VideoAdapter[] {
  return resolveVideoProviders(env);
}

/* Imported on first use, not at module load: the gallery route bundles this
   file for its sweep and never composes, so it need not load the ffmpeg
   runner or the overlay renderer to answer. */
export async function loadVideoComposer(): Promise<VideoComposer> {
  const compose = await import("@/lib/video/compose");
  return {
    squareCrop: compose.squareCrop,
    composeVideo: compose.composeVideo,
    composeSlideshow: compose.composeSlideshow,
    renderVideoOverlay: compose.renderVideoOverlay,
    probeVideo: compose.probeVideo,
    extractFrames: compose.extractFrames,
  };
}

const CLIP_FETCH_TIMEOUT_MS = 60_000;

/** A provider clip handed back as a URL. https only, size-capped, and
 *  never sent our credentials (the adapter keeps those). */
export async function fetchProviderClip(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  if (!/^https:\/\//i.test(url)) {
    throw new Error("a provider clip URL must be https");
  }
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(CLIP_FETCH_TIMEOUT_MS),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`clip download answered ${res.status}`);
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_CLIP_BYTES) {
    throw new Error(`clip download is ${length} bytes`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_CLIP_BYTES) {
    throw new Error(`clip download is ${bytes.byteLength} bytes`);
  }
  return bytes;
}

/** A finished set's live frames, in order, as the slideshow draws them. */
export async function slideshowSourceFor(
  brandId: string,
  setId: string,
): Promise<SlideshowSource | null> {
  const [set, rows] = await Promise.all([
    getDesignSet(brandId, setId),
    listSetFrames(brandId, setId),
  ]);
  if (!set) return null;
  const frames = liveFrames(rows).flatMap((row) => {
    const frame = serializedFrameOf(row);
    return row.status === "succeeded" &&
      row.imageKey?.startsWith(`${STORAGE_PREFIXES.generated}/`) &&
      frame
      ? [{ generationId: row.id, imageKey: row.imageKey, role: frame.role }]
      : [];
  });
  return { kind: set.kind, frames };
}

/* A design-images object is at most a 4096px JPEG or PNG; this is room for
   that, never a reason to buffer an arbitrary object. */
const MAX_STORED_BYTES = MAX_CLIP_BYTES;

/* Kept only where VIDEO_CLIP_LEDGER names one: a builder's or critic's run
   against live providers, where a submit missing from the ledger is a
   blocking finding. Production keeps none. */
export function clipLedgerFromEnv(
  env: Record<string, string | undefined> = process.env,
): ClipLedger | null {
  const path = env.VIDEO_CLIP_LEDGER?.trim();
  if (!path) return null;
  return {
    reserve: (details) => {
      const reserved = reserveClip(
        { ...details, at: new Date().toISOString(), agent: "koos-app" },
        { path },
      );
      return reserved.ok
        ? { ok: true, id: reserved.reservation.id }
        : { ok: false, used: reserved.used, budget: CLIP_BUDGET };
    },
    settle: (id, operationId) => settleClip({ id }, operationId, { path }),
  };
}

export function productionVideoJobDeps(): VideoJobDeps {
  return {
    now: Date.now,
    enabled: () => koVideoEnabled(),
    adapters: () => resolveConfiguredVideoAdapters(),
    clipLedger: clipLedgerFromEnv(),
    composer: loadVideoComposer,
    db: {
      updateJob: async (id, patch) => {
        await updateGenerationJob(id, patch);
      },
      touchJob: touchGenerationJob,
      getVideo: getVideoGenerationById,
      updatePendingVideo: updatePendingVideoGeneration,
      settleVideo: settleVideoGeneration,
      slideshowSource: slideshowSourceFor,
      failAbandonedJobs: failAbandonedVideoJobs,
      settleOrphanedVideos: settleOrphanedVideoGenerations,
    },
    sign: (key, ttlS) => getSignedReadUrl(key, ttlS),
    storage: {
      upload: (key, body, contentType) =>
        uploadObject({ key, body, contentType }),
      read: async (key) =>
        new Uint8Array(
          await getObjectBytes(key, { maxBytes: MAX_STORED_BYTES }),
        ),
    },
    context: ({ brandId, briefId, freeform }) =>
      resolveDesignContext({ brandId, briefId, freeform }),
    loadPhoto: async (key, brandId) => {
      try {
        const image = await loadDesignImage(key, brandId);
        return {
          bytes: new Uint8Array(image.bytes),
          contentType: image.contentType,
          width: image.width,
          height: image.height,
        };
      } catch (err) {
        /* The photo itself cannot be used: the owner's to change. Any other
           error (the bucket, the network) stays ours. */
        if (err instanceof DesignImageError) {
          throw new VideoJobFailure("invalid", `${err.fault}: ${err.message}`);
        }
        throw err;
      }
    },
    lookAtPhoto: (bytes) => lookAtPhoto(bytes),
    judgeFrame: (frame, reference) => judgeFrameAgainstPhoto(frame, reference),
    endCardFits: (aspect, context) =>
      endCardFitsFor(aspect, {
        heading: context.brand.brandFontUrl,
        body: context.brand.bodyFontUrl,
      }),
    plan: (input, fit) => planVideo(input, { fit }),
    fetchClip: (url) => fetchProviderClip(url),
    makeWorkDir: () => mkdtemp(join(tmpdir(), "ko-video-")),
    removeWorkDir: (dir) => rm(dir, { recursive: true, force: true }),
    writeFile: (path, bytes) => writeFile(path, bytes),
    readFile: async (path) => new Uint8Array(await readFile(path)),
    log: (line) => console.log(line),
    logError: (message, detail) =>
      detail === undefined
        ? console.error(message)
        : console.error(message, detail),
  };
}
