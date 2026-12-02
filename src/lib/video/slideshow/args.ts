import type { FrameRole } from "@/lib/design/sequence/contract";
import { H264_FLAGS, num } from "@/lib/video/compose/args";
import {
  type SlideshowFrame,
  VIDEO_LIMITS,
  type VideoDimensions,
} from "@/lib/video/contract";

/**
 * A carousel as a motion piece (rubric H11, W4), as pure functions.
 *
 * Each frame is on screen alone for its whole hold, so the hook and the CTA
 * get their longer holds in full. Between holds the outgoing frame fades
 * down into the set's own background colour and only then does the next
 * one fade up out of it: a dip through the background, never a dissolve.
 * A cross-dissolve double-exposed the outgoing headline over the incoming
 * one in the same spot at every transition, which reads as a PowerPoint
 * export (integration round 1 B3). Here no two frames are ever on screen
 * at once.
 *
 * Both halves are eased (smoothstep) rather than linear. xfade's custom
 * expression could ease them, but it runs an expression per pixel and took
 * 45s of CPU for three frames, so each frame's linear alpha fade goes
 * through a 256-entry lookup table that bends it into the eased curve.
 */

export const SLIDESHOW_FPS = 30;

export interface SlideshowTimeline {
  /** When each frame starts to appear, in seconds. Frame 0 is there at 0. */
  startsS: number[];
  /** How long each frame's input runs: its fade up, hold, and fade down.
   *  A frame's span ends exactly where the next one's starts. */
  spansS: number[];
  /** Each half of a transition: the fade down, then the fade up. */
  dipS: number;
  totalS: number;
}

/** `transitionS` is the whole change from one frame to the next, so the
 *  length is the holds plus one transition between each pair. */
export function slideshowTimeline(
  holds: readonly number[],
  transitionS: number,
): SlideshowTimeline {
  const dipS = transitionS / 2;
  const startsS: number[] = [];
  const spansS: number[] = [];
  let at = 0;
  holds.forEach((hold, i) => {
    const fadeIn = i === 0 ? 0 : dipS;
    const fadeOut = i === holds.length - 1 ? 0 : dipS;
    const span = fadeIn + hold + fadeOut;
    startsS.push(round(at));
    spansS.push(round(span));
    at += span;
  });
  return { startsS, spansS, dipS, totalS: round(at) };
}

function round(s: number): number {
  return Math.round(s * 1e6) / 1e6;
}

/* smoothstep over the alpha value: v^2 (3 - 2v), in 0..maxval. */
export const EASE_ALPHA = "lut=a='val*val*(3*maxval-2*val)/(maxval*maxval)'";

/** ffmpeg's 0xRRGGBB. */
export type FfmpegColour = `0x${string}`;

export const DEFAULT_DIP: FfmpegColour = "0x000000";

/**
 * The set's background, read off the hook frame's outer edge: the median
 * of each channel over its border pixels. A median, so a logo or a photo
 * touching one edge does not tint the dip; a carousel's frames share the
 * brand background, so the hook's edge is the set's.
 */
export function dipColour(image: {
  width: number;
  height: number;
  pixels: Uint8Array;
}): FfmpegColour {
  const { width, height, pixels } = image;
  if (width < 1 || height < 1) return DEFAULT_DIP;
  const channels: number[][] = [[], [], []];
  const take = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    for (let c = 0; c < 3; c += 1) channels[c].push(pixels[at + c]);
  };
  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(height / 64));
  for (let x = 0; x < width; x += stepX) {
    take(x, 0);
    take(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    take(0, y);
    take(width - 1, y);
  }
  const hex = channels
    .map((values) => {
      values.sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)]
        .toString(16)
        .padStart(2, "0");
    })
    .join("");
  return `0x${hex}`;
}

export interface SlideshowArgsInput {
  frames: SlideshowFrame[];
  /** The whole change between two frames (VIDEO_LIMITS.slideshowCrossfadeS). */
  crossfadeS: number;
  output: VideoDimensions;
  outPath: string;
  /** What the dip passes through, and what a frame off the set's size is
   *  letterboxed in. */
  background?: FfmpegColour;
}

export function buildSlideshowArgs({
  frames,
  crossfadeS,
  output,
  outPath,
  background = DEFAULT_DIP,
}: SlideshowArgsInput): string[] {
  const timeline = slideshowTimeline(
    frames.map((frame) => frame.holdS),
    crossfadeS,
  );
  const { width, height } = output;
  const dip = num(timeline.dipS);
  const args = [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${background}:size=${width}x${height}:rate=${SLIDESHOW_FPS}:duration=${num(timeline.totalS)}`,
  ];
  frames.forEach((frame, i) => {
    args.push(
      "-loop",
      "1",
      "-framerate",
      String(SLIDESHOW_FPS),
      "-t",
      num(timeline.spansS[i]),
      "-i",
      frame.path,
    );
  });

  /* A frame off its set's size is fitted whole, never cropped: a carousel
     frame carries copy to its margins. */
  const fit = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${background},setsar=1`;
  const graph: string[] = [];
  let previous = "0:v";
  frames.forEach((_, i) => {
    const index = i + 1;
    const last = i === frames.length - 1;
    const steps = [fit, "format=rgba"];
    const fades = timeline.dipS > 0;
    if (fades && i > 0) steps.push(`fade=t=in:st=0:d=${dip}:alpha=1`);
    if (fades && !last)
      steps.push(
        `fade=t=out:st=${num(timeline.spansS[i] - timeline.dipS)}:d=${dip}:alpha=1`,
      );
    if (fades && frames.length > 1) steps.push(EASE_ALPHA);
    steps.push(`setpts=PTS-STARTPTS+${num(timeline.startsS[i])}/TB`);
    graph.push(`[${index}:v]${steps.join(",")}[frame${index}]`);
    graph.push(
      `[${previous}][frame${index}]overlay=0:0:eof_action=pass[show${index}]`,
    );
    previous = `show${index}`;
  });
  graph.push(`[${previous}]format=yuv420p[vout]`);

  args.push(
    "-filter_complex",
    graph.join(";"),
    "-map",
    "[vout]",
    "-an",
    "-t",
    num(timeline.totalS),
    ...H264_FLAGS,
    outPath,
  );
  return args;
}

/** The hold for each frame of a set by its role: the hook and the CTA get
 *  the longer VIDEO_LIMITS holds, the body frames the ~2.5s one. */
export function holdsForRoles(roles: readonly FrameRole[]): number[] {
  return roles.map((role) => VIDEO_LIMITS.slideshowHoldS[role]);
}
