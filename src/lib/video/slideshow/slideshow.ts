import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { decodePngRgba } from "@/lib/images/png-pixels";
import { buildPosterArgs } from "@/lib/video/compose/args";
import { probeProblems, probeVideo } from "@/lib/video/compose/probe";
import { ComposeError, runBinary } from "@/lib/video/compose/run";
import {
  type SlideshowInput,
  type SlideshowResult,
  VIDEO_DIMENSIONS,
  VIDEO_LIMITS,
  VIDEO_OBJECT_NAMES,
} from "@/lib/video/contract";
import {
  buildSlideshowArgs,
  DEFAULT_DIP,
  dipColour,
  type FfmpegColour,
  slideshowTimeline,
} from "./args";

/* A frame that cannot be read here still renders (ffmpeg reads it); the
   dip just goes through black. */
async function setBackground(hookPath: string): Promise<FfmpegColour> {
  try {
    const decoded = decodePngRgba(new Uint8Array(await readFile(hookPath)));
    return decoded ? dipColour(decoded) : DEFAULT_DIP;
  } catch {
    return DEFAULT_DIP;
  }
}

/** A finished set as an mp4 that dips through the set's background between
 *  frames, no model call (rubric H11). The set's aspect is kept: a 4:5
 *  carousel stays 1080x1350. */
export async function composeSlideshow(
  input: SlideshowInput,
): Promise<SlideshowResult> {
  const started = performance.now();
  const { frames } = input;
  if (frames.length === 0) throw new ComposeError("a slideshow needs frames");
  if (frames.length > VIDEO_LIMITS.slideshowMaxFrames)
    throw new ComposeError(
      `a slideshow takes at most ${VIDEO_LIMITS.slideshowMaxFrames} frames, not ${frames.length}`,
    );
  if (frames.some((frame) => !(frame.holdS > 0)))
    throw new ComposeError("every slideshow frame needs a hold above 0s");
  const crossfadeS = Math.max(
    0,
    Math.min(input.crossfadeS, ...frames.map((frame) => frame.holdS)),
  );

  const output = VIDEO_DIMENSIONS[input.aspect];
  const videoPath = join(input.workDir, VIDEO_OBJECT_NAMES.video);
  const posterPath = join(input.workDir, VIDEO_OBJECT_NAMES.poster);
  const background = await setBackground(frames[0].path);
  await runBinary(
    "ffmpeg",
    buildSlideshowArgs({
      frames,
      crossfadeS,
      output,
      outPath: videoPath,
      background,
    }),
  );

  const { totalS } = slideshowTimeline(
    frames.map((frame) => frame.holdS),
    crossfadeS,
  );
  const probe = await probeVideo(videoPath);
  const problems = probeProblems(probe, {
    ...output,
    durationS: totalS,
    audio: false,
  });
  if (problems.length > 0)
    throw new ComposeError(
      `the slideshow failed its check: ${problems.join("; ")}`,
    );

  /* The poster is the hook, fully in, before any transition starts. */
  await runBinary(
    "ffmpeg",
    buildPosterArgs({
      videoPath,
      atS: Math.min(VIDEO_LIMITS.posterAtS, frames[0].holdS / 2),
      outPath: posterPath,
    }),
  );

  return {
    videoPath,
    posterPath,
    probe,
    ms: Math.round(performance.now() - started),
  };
}
