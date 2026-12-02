import type {
  VideoAdapter,
  VideoAspect,
  VideoImageInput,
} from "@/lib/ai/video/types";
import { nativeAspectFor } from "@/lib/ai/video/types";
import type { SubjectBox } from "@/lib/design/document/subject";
import { STORAGE_PREFIXES } from "@/lib/storage-keys";
import { isUuid } from "@/lib/validation/uuid";
import {
  VIDEO_DIMENSIONS,
  VIDEO_LIMITS,
  VIDEO_OBJECT_NAMES,
  type VideoFidelity,
  type VideoOutputAspect,
  type VideoProbe,
} from "@/lib/video/contract";

/* ------------------------------------------------------------ adapter */

/**
 * The first configured adapter (AI_VIDEO_PROVIDERS order) that can film
 * this clip: the native aspect, the length, and the owner's photo when
 * there is one. A provider that cannot take the photo is passed over rather
 * than sent the brief alone, since the clip would then not be of the
 * owner's product.
 */
export function pickVideoAdapter(
  adapters: readonly VideoAdapter[],
  want: { aspect: VideoAspect; durationS: number; withImage: boolean },
): VideoAdapter | null {
  const native = nativeAspectFor(want.aspect);
  return (
    adapters.find(
      (a) =>
        a.aspects.includes(native) &&
        a.durations.includes(want.durationS) &&
        (!want.withImage || a.supportsImageInput),
    ) ?? null
  );
}

/* --------------------------------------------------------------- keys */

export type VideoObjectName = keyof typeof VIDEO_OBJECT_NAMES;

/** videos/{brandId}/{videoId}/{raw.mp4|video.mp4|poster.jpg}. */
export function videoObjectKey(
  brandId: string,
  videoId: string,
  name: VideoObjectName,
): string {
  if (!isUuid(brandId) || !isUuid(videoId)) {
    throw new Error("A video key needs a brand id and a video id");
  }
  return `${STORAGE_PREFIXES.videos}/${brandId}/${videoId}/${VIDEO_OBJECT_NAMES[name]}`;
}

/** True only for a key this job minted for this brand and video. */
export function isVideoKeyFor(
  key: string | null | undefined,
  brandId: string,
  videoId: string,
): key is string {
  if (!key || !isUuid(brandId) || !isUuid(videoId)) return false;
  return Object.keys(VIDEO_OBJECT_NAMES).some(
    (name) => key === videoObjectKey(brandId, videoId, name as VideoObjectName),
  );
}

/* -------------------------------------------------------------- probe */

/**
 * What a finished file breaks of rubric H4/H5, as plain sentences for the
 * log; empty when it may ship. compose checks its own output too; this is
 * the job's own gate, so a composer that slips is still never shipped.
 * `durationS` is null for a slideshow, whose length the composer sets.
 */
export function probeProblems(
  probe: VideoProbe,
  want: {
    aspect: VideoOutputAspect;
    durationS: number | null;
    /** The provider's clip had an audio stream: the output must keep it. */
    sourceHasAudio: boolean;
  },
): string[] {
  const problems: string[] = [];
  const size = VIDEO_DIMENSIONS[want.aspect];
  if (probe.width !== size.width || probe.height !== size.height) {
    problems.push(
      `is ${probe.width}x${probe.height}, not ${size.width}x${size.height}`,
    );
  }
  if (probe.videoCodec !== "h264")
    problems.push(`video is ${probe.videoCodec}`);
  if (probe.pixFmt !== "yuv420p") problems.push(`pixels are ${probe.pixFmt}`);
  if (!probe.faststart) problems.push("is not faststart");
  if (
    want.durationS !== null &&
    Math.abs(probe.durationS - want.durationS) > VIDEO_LIMITS.durationToleranceS
  ) {
    problems.push(`runs ${probe.durationS}s, not ${want.durationS}s`);
  }
  if (want.sourceHasAudio && !probe.hasAudio) {
    problems.push("lost the clip's audio");
  }
  if (probe.hasAudio) {
    if (probe.audioCodec !== "aac") {
      problems.push(`audio is ${probe.audioCodec}`);
    }
    if (
      probe.audioDurationS === null ||
      Math.abs(probe.audioDurationS - probe.durationS) >
        VIDEO_LIMITS.durationToleranceS
    ) {
      problems.push(
        `audio runs ${probe.audioDurationS}s against ${probe.durationS}s of video`,
      );
    }
  }
  return problems;
}

/* ----------------------------------------------------------- fidelity */

/** Where the clip is sampled for the product check: the rubric's own
 *  frames (H7), clamped inside a clip of another length. */
export const FIDELITY_SAMPLE_TIMES_S = [0.5, 2, 4, 6, 7.5] as const;

export function fidelitySampleTimes(durationS: number): number[] {
  return FIDELITY_SAMPLE_TIMES_S.map((t) =>
    Math.min(t, Math.max(0, durationS - 0.25)),
  );
}

/** Two frames that no longer show the product is a product that changed. */
export const FIDELITY_MISSES_TO_REFUSE = 2;

export type FidelityVerdict = Exclude<VideoFidelity, "unchecked"> | "refuse";

/**
 * The clip's fidelity from its sampled frames (rubric H7). Two or more
 * frames without the product refuse the clip; one miss, or a frame the
 * judge could not answer for, ships it only labelled "suspect" for a
 * re-roll; every frame showing it is a pass. No frames at all is never a
 * pass.
 */
export function fidelityFrom(
  verdicts: readonly (boolean | null)[],
): FidelityVerdict {
  if (verdicts.length === 0) return "suspect";
  const misses = verdicts.filter((v) => v === false).length;
  if (misses >= FIDELITY_MISSES_TO_REFUSE) return "refuse";
  if (misses > 0 || verdicts.some((v) => v === null)) return "suspect";
  return "pass";
}

/* ------------------------------------------------------------ subject */

/**
 * The photo's subject box in the clip's frame. The models fill their frame
 * from the photo the way CSS object-fit: cover does (scaled to cover,
 * centred), so a square photo's product moves when it becomes 9:16. Null
 * when the product falls wholly outside the frame; a box the cover cut is
 * clipped to what the clip can still show.
 */
export function subjectInClip(
  subject: SubjectBox | null,
  photo: { width: number; height: number },
  clip: { width: number; height: number },
): SubjectBox | null {
  if (!subject || photo.width <= 0 || photo.height <= 0) return null;
  const scale = Math.max(clip.width / photo.width, clip.height / photo.height);
  const offsetX = (clip.width - photo.width * scale) / 2;
  const offsetY = (clip.height - photo.height * scale) / 2;
  const toX = (share: number) =>
    (share * photo.width * scale + offsetX) / clip.width;
  const toY = (share: number) =>
    (share * photo.height * scale + offsetY) / clip.height;
  const x = Math.max(0, toX(subject.x));
  const y = Math.max(0, toY(subject.y));
  const w = Math.min(1, toX(subject.x + subject.w)) - x;
  const h = Math.min(1, toY(subject.y + subject.h)) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** The image the adapter is sent, or none for a brief-only clip. */
export function adapterImage(
  photo: VideoImageInput | null,
  adapter: VideoAdapter,
): VideoImageInput | undefined {
  return photo && adapter.supportsImageInput
    ? { bytes: photo.bytes, contentType: photo.contentType }
    : undefined;
}
