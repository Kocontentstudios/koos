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
 * get their longer holds in full; the crossfades sit between holds and add
 * to the length instead of eating into it. The fades are eased
 * (smoothstep) rather than linear: a linear fade reads as a PowerPoint
 * dissolve. xfade's custom expression could ease them, but it runs an
 * expression per pixel and took 45s of CPU for three frames, so each frame's
 * linear alpha fade goes through a 256-entry lookup table that bends it into
 * the eased curve. Same curve, a quarter of the cost.
 */

export const SLIDESHOW_FPS = 30;

export interface SlideshowTimeline {
  /** When each frame starts to appear, in seconds. Frame 0 is there at 0. */
  startsS: number[];
  /** How long each frame's input must run: its fade in, hold, and the
   *  fade under the next frame. */
  spansS: number[];
  totalS: number;
}

export function slideshowTimeline(
  holds: readonly number[],
  crossfadeS: number,
): SlideshowTimeline {
  const startsS: number[] = [];
  const spansS: number[] = [];
  let at = 0;
  holds.forEach((hold, i) => {
    const fadeIn = i === 0 ? 0 : crossfadeS;
    const fadeOut = i === holds.length - 1 ? 0 : crossfadeS;
    startsS.push(at);
    spansS.push(fadeIn + hold + fadeOut);
    at += fadeIn + hold;
  });
  return { startsS, spansS, totalS: at };
}

/* smoothstep over the alpha value: v^2 (3 - 2v), in 0..maxval. */
export const EASE_ALPHA = "lut=a='val*val*(3*maxval-2*val)/(maxval*maxval)'";

export interface SlideshowArgsInput {
  frames: SlideshowFrame[];
  crossfadeS: number;
  output: VideoDimensions;
  outPath: string;
}

export function buildSlideshowArgs({
  frames,
  crossfadeS,
  output,
  outPath,
}: SlideshowArgsInput): string[] {
  const timeline = slideshowTimeline(
    frames.map((frame) => frame.holdS),
    crossfadeS,
  );
  const { width, height } = output;
  const args = [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=black:size=${width}x${height}:rate=${SLIDESHOW_FPS}:duration=${num(timeline.totalS)}`,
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

  /* A frame off its set's size is fitted whole (letterboxed in black), never
     cropped: a carousel frame carries copy to its margins. */
  const fit = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
  const graph: string[] = [];
  let previous = "0:v";
  frames.forEach((_, i) => {
    const index = i + 1;
    const steps = [fit, "format=rgba"];
    if (i > 0)
      steps.push(`fade=t=in:st=0:d=${num(crossfadeS)}:alpha=1`, EASE_ALPHA);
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
