import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readPngDimensions } from "@/lib/design/png-dimensions";
import {
  type ComposeInput,
  type ComposeResult,
  VIDEO_DIMENSIONS,
  VIDEO_LIMITS,
  VIDEO_OBJECT_NAMES,
} from "@/lib/video/contract";
import { buildComposeArgs, buildPosterArgs, type PlacedLayer } from "./args";
import { cropProblem } from "./crop";
import { probeProblems, probeVideo } from "./probe";
import { ComposeError, runBinary } from "./run";

/**
 * The provider's clip plus our brand layers, as the mp4 and poster the
 * owner downloads (rubric H4-H6, H9).
 *
 * Every layer is checked to be the output size before ffmpeg runs: a layer
 * drawn at the wrong size would overlay at 0,0 and leave its copy
 * somewhere the safe-area maths never put it. The result is probed and
 * refused on any H4/H5 problem, so a bad file fails the job as ours.
 */
export async function composeVideo(
  input: ComposeInput,
): Promise<ComposeResult> {
  const started = performance.now();
  const output = VIDEO_DIMENSIONS[input.aspect];
  if (
    input.overlay.width !== output.width ||
    input.overlay.height !== output.height
  ) {
    throw new ComposeError(
      `the overlay is ${input.overlay.width}x${input.overlay.height}, the video ${output.width}x${output.height}`,
    );
  }

  const layers: PlacedLayer[] = [];
  for (const [i, layer] of input.overlay.layers.entries()) {
    const size = readPngDimensions(layer.png);
    if (!size || size.width !== output.width || size.height !== output.height)
      throw new ComposeError(
        `the ${layer.role} layer is not a ${output.width}x${output.height} PNG`,
      );
    const path = join(input.workDir, `layer-${i}-${layer.role}.png`);
    await writeFile(path, layer.png);
    layers.push({ path, window: layer.window });
  }

  const source = await probeVideo(input.clipPath);
  if (!source.width || !source.height)
    throw new ComposeError("the provider's clip has no video stream");

  if (input.crop) {
    const problem = cropProblem(input.crop, source);
    if (problem) throw new ComposeError(problem);
  }

  const videoPath = join(input.workDir, VIDEO_OBJECT_NAMES.video);
  const posterPath = join(input.workDir, VIDEO_OBJECT_NAMES.poster);
  await runBinary(
    "ffmpeg",
    buildComposeArgs({
      clipPath: input.clipPath,
      source,
      crop: input.crop,
      output,
      durationS: input.durationS,
      sourceHasAudio: source.hasAudio,
      layers,
      outPath: videoPath,
    }),
  );

  const probe = await probeVideo(videoPath);
  const problems = probeProblems(probe, {
    ...output,
    durationS: input.durationS,
    audio: source.hasAudio,
  });
  if (problems.length > 0)
    throw new ComposeError(
      `the composed video failed its check: ${problems.join("; ")}`,
    );

  await runBinary(
    "ffmpeg",
    buildPosterArgs({
      videoPath,
      atS: Math.min(VIDEO_LIMITS.posterAtS, input.durationS / 2),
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
