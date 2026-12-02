/**
 * KO video (PR 2) contract: a product clip or a carousel slideshow, from the
 * owner's request to the mp4 the client plays.
 *
 * Four units build against these types in parallel (CONTRACT.md has the
 * ownership map): adapters (src/lib/ai/video), compose (ffmpeg and the
 * satori overlay layers), the job (plan, quota, routes, resume) and the UI.
 * Changing a type or constant here is a contract change: update every side
 * in the same commit.
 */
import type { AspectRatio } from "@/lib/ai/image/types";
import type {
  NativeVideoAspect,
  VideoAdapterId,
  VideoAspect,
  VideoFailureReason,
  VideoImageInput,
  VideoOperation,
} from "@/lib/ai/video/types";
import type { DesignContext } from "@/lib/design/context";
import type { SubjectBox } from "@/lib/design/document/subject";
import type { FrameRole } from "@/lib/design/sequence/contract";
import type { BriefFact } from "@/lib/jobs/directions/brief-facts";

export type { NativeVideoAspect, VideoAspect, VideoOperation };

export const VIDEO_KINDS = ["product", "slideshow"] as const;
export type VideoKind = (typeof VIDEO_KINDS)[number];

/** A slideshow follows its set's aspect (a 4:5 carousel stays 4:5), so the
 *  output aspect is wider than what an owner can pick for a product clip. */
export type VideoOutputAspect = VideoAspect | AspectRatio;

export interface VideoDimensions {
  width: number;
  height: number;
}

/* 1080-class everywhere: Veo's 720p output is scaled up once in compose
   rather than shipping two sizes, and the satori overlays are drawn at the
   output size so their type stays sharp. All even, as yuv420p requires. */
export const VIDEO_DIMENSIONS: Record<VideoOutputAspect, VideoDimensions> = {
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "16:9": { width: 1920, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

/** The owner-facing names for the aspect choice (rubric H16). */
export const VIDEO_ASPECT_LABELS: Record<VideoAspect, string> = {
  "9:16": "Reels/TikTok",
  "1:1": "Feed",
  "16:9": "YouTube/landscape",
};

/** When an overlay layer shows, in seconds from the start of the clip. */
export interface OverlayWindow {
  startS: number;
  endS: number;
  fadeInS: number;
  fadeOutS: number;
}

export const OVERLAY_ROLES = ["headline", "logo", "end-card"] as const;
export type OverlayRole = (typeof OVERLAY_ROLES)[number];

/* The lower-third reads over the opening move and is gone before the
   product's hero beat; the end card holds the last two seconds so the CTA is
   on screen long enough to read twice. The logo bug steps aside when the end
   card, which carries its own logo, arrives. */
export const OVERLAY_TIMINGS: Record<OverlayRole, OverlayWindow> = {
  headline: { startS: 0, endS: 2.5, fadeInS: 0.3, fadeOutS: 0.4 },
  logo: { startS: 0, endS: 6, fadeInS: 0.3, fadeOutS: 0.4 },
  "end-card": { startS: 6, endS: 8, fadeInS: 0.5, fadeOutS: 0 },
};

/** Shares of the frame height kept clear of key copy on 9:16, where the
 *  platforms draw their own UI (rubric W2). Applies to every aspect as a
 *  floor; on 1:1 and 16:9 the renderer may use less. */
export const VIDEO_SAFE_AREA = { top: 0.14, bottom: 0.2, side: 0.06 } as const;

export const VIDEO_LIMITS = {
  /** The product clip's length. The only one the owner gets in PR 2. */
  productDurationS: 8,
  /** ffprobe's duration must land within this of the request (H4). */
  durationToleranceS: 0.25,
  /** Six words on a phone lower-third (formats.ts motion headlineWords). */
  headlineChars: 42,
  headlineWords: 6,
  ctaChars: 28,
  /** The owner's end-card contact: one phone number, handle, email or web
   *  address, with an optional channel label ("WhatsApp 0809 111 2222"). */
  endCardContactChars: 40,
  motionPromptChars: 1200,
  negativePromptChars: 400,
  /** A clip still pending this long after VideoOperation.submittedAt is
   *  failed as "timeout". Veo's documented worst case is 6 minutes. */
  providerCeilingMs: 10 * 60 * 1000,
  /** Least gap between two provider status checks for one job, however
   *  often the client polls. */
  providerPollIntervalMs: 8_000,
  /** How often the client polls /api/jobs/[id] while a video renders. */
  clientPollIntervalMs: 4_000,
  /** Submits per job, the first included, when a submit fails transient. */
  maxSubmitAttempts: 2,
  /** Consecutive transient poll failures before the job fails as ours. */
  maxPollFailures: 3,
  /** A frame of the slideshow, the hook and CTA held longer (rubric W4). */
  slideshowHoldS: { hook: 3, body: 2.5, cta: 3 } satisfies Record<
    FrameRole,
    number
  >,
  slideshowCrossfadeS: 0.6,
  /** Matches FRAME_BOUNDS.presentation.max: no set is longer. */
  slideshowMaxFrames: 12,
  /** Where the poster JPG is taken from: inside the headline window, so
   *  the poster shows the product and its line. */
  posterAtS: 1.2,
} as const;

/* A product clip is one model call; one an hour more than that is a loop.
   A slideshow is ffmpeg only, so it gets more room, but it still costs a
   function's CPU. */
export const VIDEO_RATE_LIMITS: Record<
  VideoKind,
  { limit: number; windowSeconds: number }
> = {
  product: { limit: 6, windowSeconds: 3600 },
  slideshow: { limit: 12, windowSeconds: 3600 },
};

export const DEFAULT_VIDEO_MONTHLY_QUOTA = 20;
export const VIDEO_QUOTA_ENV = "VIDEO_GENERATION_MONTHLY_QUOTA";

/* ---------------------------------------------------------------- plan */

/** What planVideo writes (one model call through getModel()) and
 *  validateVideoPlan holds to the rules. */
export interface VideoPlan {
  /** Camera and product motion only. Never asks for text, a logo or a
   *  watermark: the overlay is ours (rubric H8). */
  motionPrompt: string;
  negativePrompt: string;
  /** The lower-third, at most VIDEO_LIMITS.headlineChars. */
  headline: string;
  /** The end card's action, named in the brief's own words. */
  cta: string;
  overlays: Record<OverlayRole, OverlayWindow>;
}

export type VideoPlanRule =
  | "empty"
  | "copy-length"
  | "timing"
  | "cta-action"
  /** A price, date or claim the brief does not state (brief-facts). */
  | "invented-fact"
  /** Copy addressed to the owner or a designer (designer-note.ts). */
  | "owner-note"
  /** The motion prompt asks the model to draw text, a logo or a mark. */
  | "drawn-text";

export interface VideoPlanProblem {
  field: keyof VideoPlan | null;
  rule: VideoPlanRule;
  detail: string;
}

export interface PlanVideoInput {
  context: DesignContext;
  aspect: VideoAspect;
  durationS: number;
  /** The product photo, so the planner writes motion for what is there. */
  image: VideoImageInput | null;
  /** The owner's contact for the end card (Addendum F), already held to
   *  checkEndCardContact. Printed verbatim on the end card's second line,
   *  never in plan.cta; the planner only tells the model it is there. Null
   *  or absent prints none. Never read from the brief. */
  endCardContact?: string | null;
}

export interface PlanVideoResult {
  plan: VideoPlan;
  facts: BriefFact[];
  /** What the brief offers, in its words; the CTA must name its action. */
  offering: string | null;
  /** Problems left after the one repair; non-empty means refused. */
  problems: VideoPlanProblem[];
  modelCalls: number;
  repaired: boolean;
}

/* ------------------------------------------------------------- compose */

/** One transparent PNG at the full output size, drawn by the satori brand
 *  renderer, placed at 0,0. Full-frame layers keep compose free of any
 *  layout: every position decision is the renderer's. */
export interface OverlayLayer {
  role: OverlayRole;
  png: Uint8Array;
  window: OverlayWindow;
}

/** What compose needs from the overlay renderer. width and height are the
 *  output's, from VIDEO_DIMENSIONS; every layer is exactly that size. */
export interface OverlaySpec {
  width: number;
  height: number;
  layers: OverlayLayer[];
}

/** What the overlay renderer is given. The brand (palette, fonts, logo
 *  and its FEAT-033 rules) comes from the context, the words and windows
 *  from the validated plan; the output size is VIDEO_DIMENSIONS[aspect]. */
export interface OverlayRenderInput {
  context: DesignContext;
  plan: VideoPlan;
  aspect: VideoAspect;
  /** The end card's second line, under the CTA pill (V2-b's `domain` slot,
   *  urlSize 38 per 1080, weight 400, safeBox wide): the owner's contact,
   *  verbatim, already held to that line by the route and the job. Null
   *  draws no second line. The renderer never fills it from the brand
   *  (no brand.websiteUrl): Addendum F, round 1 B12. */
  endCardContact: string | null;
}

/** A crop of the source clip, in its pixels. Even values throughout. */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The pure crop function's input (rubric H9): the subject box comes from
 *  the product photo, which the clip starts from, so it locates the product
 *  in the clip's frame. */
export interface SquareCropInput {
  sourceWidth: number;
  sourceHeight: number;
  subject: SubjectBox | null;
}

export interface ComposeInput {
  /** The provider's clip on local disk. */
  clipPath: string;
  /** Where compose writes its outputs and scratch files. The caller makes
   *  it and removes it. */
  workDir: string;
  aspect: VideoAspect;
  durationS: number;
  /** Null unless needsSquareCrop(aspect). Applied before scaling. */
  crop: CropRect | null;
  overlay: OverlaySpec;
}

/** What ffprobe reports on a finished file. compose refuses its own output
 *  when these do not meet rubric H4/H5. */
export interface VideoProbe {
  durationS: number;
  width: number;
  height: number;
  /** "h264". */
  videoCodec: string;
  /** "yuv420p". */
  pixFmt: string;
  hasAudio: boolean;
  /** "aac" when hasAudio; null otherwise. */
  audioCodec: string | null;
  audioDurationS: number | null;
  /** The moov atom precedes mdat (+faststart). */
  faststart: boolean;
}

export interface ComposeResult {
  videoPath: string;
  posterPath: string;
  probe: VideoProbe;
  ms: number;
}

export interface SlideshowFrame {
  /** A rendered frame PNG on local disk, at the set's size. */
  path: string;
  holdS: number;
}

export interface SlideshowInput {
  /** In frame order. */
  frames: SlideshowFrame[];
  crossfadeS: number;
  aspect: VideoOutputAspect;
  workDir: string;
}

/** A slideshow has no audio stream: hasAudio is false on its probe. */
export type SlideshowResult = ComposeResult;

/* ----------------------------------------------------------------- job */

export interface ProductVideoJobInput {
  kind: "product";
  /** The video_generations row the route created, status pending. */
  videoId: string;
  aspect: VideoAspect;
  durationS: number;
  audio: boolean;
  /** A design-images key already pinned to this brand by the route. */
  imageKey: string | null;
  briefId: string | null;
  /** Free-form words when there is no brief. */
  prompt: string | null;
  /** The owner's contact for the end card, as typed (Addendum F). Absent
   *  on jobs created before it existed; null or absent prints none. */
  endCardContact?: string | null;
}

export interface SlideshowVideoJobInput {
  kind: "slideshow";
  videoId: string;
  setId: string;
}

/** generation_jobs.input for kind video_render. The `video` key is what
 *  stale.ts tells a video job by, as `sequence` marks a set. */
export interface VideoJobInput {
  video: ProductVideoJobInput | SlideshowVideoJobInput;
}

/** planning: writing the plan and submitting. submitted: the provider is
 *  generating; each claim polls it once. composing: the clip is in hand,
 *  overlays and ffmpeg run. A slideshow goes straight to composing. */
export const VIDEO_JOB_STAGES = ["planning", "submitted", "composing"] as const;
export type VideoJobStage = (typeof VIDEO_JOB_STAGES)[number];

/** The progress line the client shows in its role=status region. */
export interface VideoProgress {
  stage: VideoJobStage;
  message: string;
}

export const VIDEO_PROGRESS_COPY: Record<
  VideoKind,
  Record<VideoJobStage, string>
> = {
  product: {
    planning: "Planning your video…",
    submitted: "Filming your product…",
    composing: "Adding your brand…",
  },
  slideshow: {
    planning: "Lining up your slides…",
    submitted: "Lining up your slides…",
    composing: "Putting your slides in motion…",
  },
};

/** generation_jobs.result while the job runs. `paused: true` after every
 *  slice that hands back to the poller (claimPausedGenerationJob), and
 *  `resumeCount` is stale.ts's, so the existing resume driver runs it. */
export interface VideoJobCheckpoint {
  stage: VideoJobStage;
  plan?: VideoPlan;
  /** Set once a submit succeeds; cleared never. */
  operation?: VideoOperation;
  /** Submits made, the first included (VIDEO_LIMITS.maxSubmitAttempts). */
  attempts: number;
  /** Consecutive transient poll failures (VIDEO_LIMITS.maxPollFailures). */
  pollFailures: number;
  /** ISO 8601 of the last provider status check, for the poll interval. */
  lastPolledAt?: string;
  progress: VideoProgress;
  paused?: true;
  resumeCount?: number;
}

/** What a video job can end in, for the owner. Provider reasons pass
 *  through; the rest are ours. */
export type VideoJobFailureCode =
  | VideoFailureReason
  /** validateVideoPlan still failed after its one repair. */
  | "plan"
  /** The clip changed the product (rubric H7) and was refused. */
  | "fidelity"
  /** ffmpeg, ffprobe or the overlay render failed: ours. */
  | "compose"
  /** Access revoked mid-job. */
  | "access"
  /** The owner's end-card contact no longer fits (the brand's font changed
   *  after the route checked it). */
  | "contact";

/** Plain words for every failure (rubric H3). A transient or compose
 *  failure says so and never points at the owner's photo or words. Every
 *  one says nothing was charged, since a failed clip never is (H13). */
export const VIDEO_FAILURE_COPY: Record<VideoJobFailureCode, string> = {
  transient:
    "The video service had a problem on our side. Nothing was charged. Please try again.",
  timeout:
    "The video took too long to film on our side. Nothing was charged. Please try again.",
  compose:
    "We could not finish adding your brand to the video. Nothing was charged. Please try again.",
  refused:
    "The video service would not film this. Try a photo of the product on its own, without people or other brands, and keep the brief to the product. Nothing was charged.",
  invalid:
    "This photo could not be used for a video. Try a clear, larger JPG or PNG of the product. Nothing was charged.",
  plan: "We could not write a video plan that sticks to your brief. Add what you are selling and the action you want, then try again. Nothing was charged.",
  fidelity:
    "The video changed how your product looks, so we did not keep it. Nothing was charged. Please try again, or use a photo with the product clearly in view.",
  access: "You no longer have access to this workspace.",
  contact:
    "The contact on the end card cannot be printed on one line. Shorten it or leave it out, then try again. Nothing was charged.",
};

/** The trace every finished job logs once (rubric: measurable outcomes). */
export const VIDEO_TRACE_EVENT = "video.render.completed";

export interface VideoRenderTrace {
  videoId: string;
  kind: VideoKind;
  /** "ffmpeg" for a slideshow. */
  provider: VideoAdapterId | "ffmpeg";
  model: string;
  aspect: VideoOutputAspect;
  durationS: number;
  hasAudio: boolean;
  /** Wall clock from job creation to the final status. */
  ms: number;
  outcome: "succeeded" | VideoJobFailureCode;
}

/* -------------------------------------------------------- stored rows */

export type VideoGenerationStatus = "pending" | "succeeded" | "failed";

/** Whether the clip was checked against the photo (rubric H7). "suspect"
 *  ships only labelled for re-roll; "unchecked" is a brief-only clip or a
 *  slideshow, which has no photo to hold it to. */
export type VideoFidelity = "pass" | "suspect" | "unchecked";

/** video_generations.spec. */
export interface VideoGenerationSpec {
  kind: VideoKind;
  plan: VideoPlan | null;
  crop: CropRect | null;
  fidelity: VideoFidelity;
  /** Slideshow only: the frames used, in order, with their holds. */
  frames?: { generationId: string; holdS: number }[];
}

/** Bucket layout under STORAGE_PREFIXES.videos:
 *  videos/{brandId}/{videoId}/{raw.mp4|video.mp4|poster.jpg}. */
export const VIDEO_OBJECT_NAMES = {
  raw: "raw.mp4",
  video: "video.mp4",
  poster: "poster.jpg",
} as const;

/** generation_jobs.result once the job succeeds. */
export interface VideoJobResult {
  kind: "video";
  videoId: string;
  video: SerializedVideo;
}

/** What the client sees of a video_generations row. */
export interface SerializedVideo {
  id: string;
  kind: VideoKind;
  status: VideoGenerationStatus;
  aspect: VideoOutputAspect;
  width: number | null;
  height: number | null;
  durationS: number | null;
  hasAudio: boolean;
  /** Signed or public URL, minted per request. Null until succeeded. */
  url: string | null;
  posterUrl: string | null;
  /** Same-origin, authorized: GET /api/video/generations/[id]/download. */
  downloadUrl: string | null;
  headline: string | null;
  fidelity: VideoFidelity;
  /** The provider's watermark, disclosed next to the player (H8). */
  watermark: string | null;
  briefId: string | null;
  setId: string | null;
  /** VIDEO_FAILURE_COPY text only, never provider words. */
  error: string | null;
  /** The in-flight job carrying a pending row; null once it has settled.
   *  A job moves on only while something polls it, so any gallery showing
   *  the row polls this, not only the browser that started it. */
  jobId: string | null;
  createdAt: string;
}

/* -------------------------------------------------------------- routes */

/** POST /api/video/generate. A product clip from a photo, a brief, or
 *  both: at least one of imageKey, briefId, prompt. */
export interface GenerateProductVideoBody {
  brandId: string;
  kind: "product";
  aspect: VideoAspect;
  imageKey?: string;
  briefId?: string;
  prompt?: string;
  /** "Contact on the end card", typed or confirmed by the owner (Addendum
   *  F): one phone number, @handle (or a platform label and handle), email,
   *  web address or wa.me link, optionally after a channel label, at most
   *  VIDEO_LIMITS.endCardContactChars and one line of the end card's
   *  contact line (under the CTA pill). Printed verbatim there. Absent or empty means no contact. */
  endCardContact?: string;
}

/** POST /api/video/generate. A finished set as a slideshow. */
export interface GenerateSlideshowBody {
  brandId: string;
  kind: "slideshow";
  setId: string;
}

export type GenerateVideoBody =
  | GenerateProductVideoBody
  | GenerateSlideshowBody;

/** One contact the brand profile gives, for the form to prefill the end
 *  card's contact from. `value` is what the end card would print. */
export interface VideoBrandContact {
  channel:
    | "whatsapp"
    | "phone"
    | "email"
    | "web"
    | "handle"
    | "instagram"
    | "tiktok"
    | "x"
    | "facebook"
    | "threads"
    | "snapchat"
    | "telegram"
    | "youtube"
    | "linkedin";
  value: string;
}

/** GET /api/video/brand-contacts?brandId=. The brand profile's own
 *  contacts (its website and the social and WhatsApp links among its
 *  helpful links), best first. Empty when the profile gives none. */
export interface VideoBrandContactsBody {
  contacts: VideoBrandContact[];
}

/** 202. The client polls /api/jobs/[jobId]. */
export interface GenerateVideoAccepted {
  jobId: string;
  videoId: string;
}

/** Every error a video route answers with. Flag off is a bare 404
 *  { error: "Not found" } with no code, so the feature's existence does not
 *  leak. */
export type VideoErrorCode =
  | "invalid"
  | "not_found"
  | "forbidden"
  | "not_configured"
  | "storage"
  | "quota"
  | "rate_limited";

export interface VideoErrorBody {
  error: string;
  code: VideoErrorCode;
}

/** 429 when the month's videos are used up (rubric H13). */
export interface VideoQuotaExceededBody extends VideoErrorBody {
  code: "quota";
  used: number;
  limit: number;
  remaining: number;
  /** ISO 8601, the first instant of next month (UTC). */
  resetsAt: string;
}

/** 429 from the hourly rate limit, with a Retry-After header. */
export interface VideoRateLimitedBody extends VideoErrorBody {
  code: "rate_limited";
  retryAfterSeconds: number;
}

/** Same shape as design/quota.ts's QuotaVerdict. One unit per product
 *  clip; slideshows are never counted. `used` is this month's succeeded
 *  product rows plus pending ones still in flight, so two tabs cannot
 *  overspend; failed rows are never counted. */
export interface VideoQuotaVerdict {
  ok: boolean;
  used: number;
  limit: number;
  remaining: number;
  resetsAt: Date;
}

/** usage_events.metadata for kind "video_generated", written once per
 *  succeeded video. A slideshow writes provider "ffmpeg", providerSeconds 0
 *  and estimatedCostUsd 0. */
export interface VideoUsageMetadata {
  videoId: string;
  videoKind: VideoKind;
  provider: VideoAdapterId | "ffmpeg";
  model: string;
  aspect: VideoOutputAspect;
  /** Seconds the provider generated and billed. */
  providerSeconds: number;
  /** estimatedCostUsd(adapter.pricing, providerSeconds, hasAudio). */
  estimatedCostUsd: number;
  hasAudio: boolean;
  ms: number;
}
