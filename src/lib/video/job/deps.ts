import type { VideoAdapter, VideoImageInput } from "@/lib/ai/video/types";
import type {
  NewVideoGeneration,
  VideoGenerationRow,
} from "@/lib/db/queries/video";
import type { DesignContext } from "@/lib/design/context";
import type { PhotoLook } from "@/lib/design/quality/plate-check";
import type { FrameRole } from "@/lib/design/sequence/contract";
import type {
  ComposeInput,
  ComposeResult,
  CropRect,
  OverlayRenderInput,
  OverlaySpec,
  PlanVideoInput,
  PlanVideoResult,
  SlideshowInput,
  SlideshowResult,
  SquareCropInput,
  VideoAspect,
  VideoProbe,
  VideoUsageMetadata,
} from "@/lib/video/contract";
import type { EndCardFit, EndCardFits } from "@/lib/video/plan/end-card-fit";
import type { FidelityReference } from "./fidelity-judge";
import type { SignRead } from "./serialize";

/**
 * What the video job needs from the rest of the system, injected so every
 * transition is tested without a database, a bucket, a model, a provider or
 * ffmpeg. The compose side (V2) and the adapters (V1) are reached only
 * through these signatures, which are the contract's.
 */

/** V2's entry points (CONTRACT.md), plus the two read-only ffmpeg helpers
 *  the job needs: a probe of the provider's clip, so the 1:1 crop is
 *  computed for the clip's real size and never another's, and frames
 *  sampled from it for the product fidelity check (rubric H7). */
export interface VideoComposer {
  squareCrop(input: SquareCropInput): CropRect;
  composeVideo(input: ComposeInput): Promise<ComposeResult>;
  composeSlideshow(input: SlideshowInput): Promise<SlideshowResult>;
  renderVideoOverlay(input: OverlayRenderInput): Promise<OverlaySpec>;
  probeVideo(path: string): Promise<VideoProbe>;
  /** One still per time, in order, as JPEG or PNG bytes. */
  extractFrames(
    clipPath: string,
    timesS: readonly number[],
    workDir: string,
  ): Promise<Uint8Array[]>;
}

export interface LoadedPhoto extends VideoImageInput {
  width: number;
  height: number;
}

/** One live frame of a set, as the slideshow uses it. */
export interface SlideshowSourceFrame {
  generationId: string;
  imageKey: string;
  role: FrameRole;
}

export interface SlideshowSource {
  kind: "carousel" | "presentation";
  frames: SlideshowSourceFrame[];
}

export interface VideoUsage {
  userId: string;
  brandId: string;
  metadata: VideoUsageMetadata;
}

/** The PR 2 clip budget (rubric "Clip budget"): every live submit is
 *  reserved here before it leaves the process, and settled with its
 *  operation id after. Null where no ledger is kept (production). */
export interface ClipLedger {
  reserve(details: {
    provider: string;
    model: string;
    aspect: string;
    seconds: number;
    purpose: string;
  }): { ok: true; id: string } | { ok: false; used: number; budget: number };
  settle(id: string, operationId: string): void;
}

export interface VideoJobDeps {
  now(): number;
  enabled(): boolean;
  adapters(): VideoAdapter[];
  clipLedger: ClipLedger | null;
  /** Null means no composer could be loaded: composing fails as ours ("compose"). */
  composer(): Promise<VideoComposer | null>;
  db: {
    updateJob(
      id: string,
      patch: {
        status?: "running" | "succeeded" | "failed";
        result?: unknown;
        error?: string | null;
      },
    ): Promise<void>;
    touchJob(id: string): Promise<void>;
    getVideo(id: string): Promise<VideoGenerationRow | null>;
    updatePendingVideo(
      id: string,
      patch: Partial<NewVideoGeneration>,
    ): Promise<void>;
    /** A succeeded settle writes `usage` in the same commit. */
    settleVideo(
      id: string,
      patch: Partial<NewVideoGeneration> & { status: "succeeded" | "failed" },
      usage?: VideoUsage | null,
    ): Promise<VideoGenerationRow | null>;
    slideshowSource(
      brandId: string,
      setId: string,
    ): Promise<SlideshowSource | null>;
    /** Fails a brand's pending rows no in-flight job carries, and returns
     *  the ones this caller settled. */
    settleOrphanedVideos(
      brandId: string,
      error: string,
    ): Promise<VideoGenerationRow[]>;
    /** Fails a workspace's video jobs silent since `silentBefore`, and
     *  returns the ones this caller failed. */
    failAbandonedJobs(
      workspaceId: string,
      silentBefore: Date,
      error: string,
    ): Promise<{ id: string; input: unknown; createdAt: Date }[]>;
  };
  sign: SignRead;
  storage: {
    upload(key: string, body: Uint8Array, contentType: string): Promise<void>;
    read(key: string): Promise<Uint8Array>;
  };
  context(args: {
    brandId: string;
    briefId: string | null;
    freeform: string | null;
  }): Promise<DesignContext>;
  loadPhoto(key: string, brandId: string): Promise<LoadedPhoto>;
  lookAtPhoto(bytes: Uint8Array): Promise<PhotoLook | null>;
  /** Whether a frame still shows the owner's product unchanged, judged
   *  against their photo; null when no comparison was made. */
  judgeFrame(
    frame: Uint8Array,
    reference: FidelityReference,
  ): Promise<boolean | null>;
  /** One line of the end card's CTA pill and of the contact line under it
   *  for this aspect, measured with the brand's own faces (end-card-fit.ts). */
  endCardFits(
    aspect: VideoAspect,
    context: DesignContext,
  ): Promise<EndCardFits>;
  plan(input: PlanVideoInput, fit: EndCardFit): Promise<PlanVideoResult>;
  /** A provider clip handed back as a URL, fetched with no credentials. */
  fetchClip(url: string): Promise<Uint8Array>;
  makeWorkDir(): Promise<string>;
  removeWorkDir(dir: string): Promise<void>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  readFile(path: string): Promise<Uint8Array>;
  log(line: string): void;
  logError(message: string, detail?: unknown): void;
}
