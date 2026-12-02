import type {
  CropRect,
  OverlayWindow,
  VideoDimensions,
} from "@/lib/video/contract";
import { cropFitsSource } from "./crop";

/**
 * The ffmpeg command lines, as pure functions of what compose knows.
 *
 * Kept apart from running them so every flag the rubric depends on (H.264
 * in yuv420p, +faststart, AAC only when there is audio, the overlay windows)
 * is asserted on the exact argument list, and a real run only has to prove
 * the binary agrees.
 */

export interface PlacedLayer {
  /** A full-frame transparent PNG on disk, at the output size. */
  path: string;
  window: OverlayWindow;
}

export interface ComposeArgsInput {
  clipPath: string;
  /** The clip's own frame, from ffprobe. */
  source: VideoDimensions;
  crop: CropRect | null;
  output: VideoDimensions;
  durationS: number;
  /** True when the clip carries sound; it is kept, never replaced. */
  sourceHasAudio: boolean;
  layers: PlacedLayer[];
  outPath: string;
}

/* The rate the still layers are fed at. The overlay filter takes the
   clip's own timing and reads the latest layer frame at each, so this only
   has to be at least the clip's rate (Veo returns 24). */
export const LAYER_FPS = 30;

/* veryfast keeps an 8s 1080x1920 encode to a few seconds of a function's
   CPU; CRF 19 holds overlay type edges without visible ringing. */
export const H264_FLAGS = [
  "-c:v",
  "libx264",
  "-preset",
  "veryfast",
  "-crf",
  "19",
  "-profile:v",
  "high",
  "-level:v",
  "4.1",
  "-pix_fmt",
  "yuv420p",
  "-movflags",
  "+faststart",
];

export const AAC_FLAGS = ["-c:a", "aac", "-b:a", "160k", "-ar", "48000"];

const BASE_FLAGS = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y"];

/** Numbers as ffmpeg reads them: no exponent, no float noise. */
export function num(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/** The filter that turns the clip into the output frame: the 1:1 crop
 *  when there is one, then a cover scale to the exact output size. */
export function baseVideoFilter({
  source,
  crop,
  output,
  durationS,
}: Pick<
  ComposeArgsInput,
  "source" | "crop" | "output" | "durationS"
>): string[] {
  const fit = `scale=${output.width}:${output.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${output.width}:${output.height},setsar=1`;
  /* A clip a little short of the asked length holds its last frame rather
     than ending early, so the file still meets H4's ±0.25s. */
  const hold = `tpad=stop_mode=clone:stop_duration=${num(durationS)}`;
  if (!crop) return [`[0:v]${fit},${hold}[base]`];
  if (cropFitsSource(crop, source)) {
    return [
      `[0:v]crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},${fit},${hold}[base]`,
    ];
  }
  /* The product is taller than the frame is wide (squareCrop grew the
     square past the frame), so the overhang is filled with a blurred copy
     of the clip, the way a phone shows a portrait video in a square post,
     rather than cutting the product off. */
  const side = crop.width;
  const ix = Math.max(0, crop.x);
  const iy = Math.max(0, crop.y);
  const iw = Math.min(source.width, crop.x + crop.width) - ix;
  const ih = Math.min(source.height, crop.y + crop.height) - iy;
  const small = Math.max(2, Math.round(side / 8 / 2) * 2);
  return [
    "[0:v]split=2[cropbg][cropfg]",
    `[cropbg]scale=${side}:${side}:force_original_aspect_ratio=increase,crop=${side}:${side},scale=${small}:${small},gblur=sigma=6,scale=${side}:${side}[cropblur]`,
    `[cropfg]crop=${iw}:${ih}:${ix}:${iy}[cropin]`,
    `[cropblur][cropin]overlay=${ix - crop.x}:${iy - crop.y}[cropsq]`,
    `[cropsq]${fit},${hold}[base]`,
  ];
}

/** One layer's alpha ramp: fade in from its start, out to its end. A zero
 *  fade is a cut, which the overlay's enable window already makes. */
export function layerFilter(inputIndex: number, window: OverlayWindow): string {
  const steps = ["format=rgba"];
  if (window.fadeInS > 0)
    steps.push(
      `fade=t=in:st=${num(window.startS)}:d=${num(window.fadeInS)}:alpha=1`,
    );
  if (window.fadeOutS > 0)
    steps.push(
      `fade=t=out:st=${num(window.endS - window.fadeOutS)}:d=${num(window.fadeOutS)}:alpha=1`,
    );
  return `[${inputIndex}:v]${steps.join(",")}[layer${inputIndex}]`;
}

export function buildComposeArgs(input: ComposeArgsInput): string[] {
  const { layers, durationS } = input;
  const args = [...BASE_FLAGS, "-i", input.clipPath];
  for (const layer of layers) {
    args.push(
      "-loop",
      "1",
      "-framerate",
      String(LAYER_FPS),
      "-t",
      num(durationS),
      "-i",
      layer.path,
    );
  }

  const graph = baseVideoFilter(input);
  let previous = "base";
  layers.forEach((layer, i) => {
    const index = i + 1;
    graph.push(layerFilter(index, layer.window));
    const next = `over${index}`;
    graph.push(
      `[${previous}][layer${index}]overlay=0:0:eof_action=pass:enable='between(t,${num(layer.window.startS)},${num(layer.window.endS)})'[${next}]`,
    );
    previous = next;
  });
  graph.push(`[${previous}]format=yuv420p[vout]`);
  /* apad then -t: the audio is exactly the clip's length even when the
     model's track stops early, so the player never shows a short stream. */
  if (input.sourceHasAudio) graph.push("[0:a]aresample=48000,apad[aout]");

  args.push("-filter_complex", graph.join(";"), "-map", "[vout]");
  if (input.sourceHasAudio) args.push("-map", "[aout]", ...AAC_FLAGS);
  else args.push("-an");
  args.push("-t", num(durationS), ...H264_FLAGS, input.outPath);
  return args;
}

/** The poster: one frame of the finished video, so it carries the
 *  headline the owner will see first. */
export function buildPosterArgs({
  videoPath,
  atS,
  outPath,
}: {
  videoPath: string;
  atS: number;
  outPath: string;
}): string[] {
  return [
    ...BASE_FLAGS,
    "-ss",
    num(atS),
    "-i",
    videoPath,
    "-frames:v",
    "1",
    "-q:v",
    "2",
    "-update",
    "1",
    outPath,
  ];
}
