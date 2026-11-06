import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DesignContext } from "@/lib/design/context";
import { relativeLuminance } from "@/lib/design/palette";
import type { LoadedLogo } from "@/lib/design/render/logo";
import { logoPng } from "@/lib/design/render/logo-fixtures";
import { type DecodedPng, decodePngRgba } from "@/lib/images/png-pixels";
import type { OverlayWindow, VideoPlan } from "@/lib/video/contract";
import { runBinary } from "./run";

/**
 * Test support for the compose, slideshow and overlay gate tests: a clip
 * shaped like a provider's, made by ffmpeg itself (no binary checked in,
 * no provider called), a brand, a plan and a way to read a frame back.
 */

/** A `seconds`-long clip at `width`x`height`, 24fps like Veo, with a 440Hz
 *  tone when `audio`. */
export async function lavfiClip(
  path: string,
  {
    width = 720,
    height = 1280,
    seconds = 2,
    audio = true,
  }: { width?: number; height?: number; seconds?: number; audio?: boolean },
): Promise<string> {
  await runBinary("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${width}x${height}:rate=24:duration=${seconds}`,
    ...(audio
      ? [
          "-f",
          "lavfi",
          "-i",
          `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
          "-c:a",
          "aac",
        ]
      : []),
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    path,
  ]);
  return path;
}

/** One frame of `video` at `atS`, decoded to RGBA. */
export async function frameAt(
  video: string,
  atS: number,
  dir: string,
): Promise<DecodedPng> {
  const out = join(dir, `frame-${atS}.png`);
  await runBinary("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    String(atS),
    "-i",
    video,
    "-frames:v",
    "1",
    "-pix_fmt",
    "rgba",
    "-update",
    "1",
    out,
  ]);
  const decoded = decodePngRgba(new Uint8Array(await readFile(out)));
  if (!decoded) throw new Error(`could not decode ${out}`);
  return decoded;
}

export function pixel(image: DecodedPng, x: number, y: number) {
  const at = (Math.round(y) * image.width + Math.round(x)) * 4;
  return Array.from(image.pixels.subarray(at, at + 4));
}

export const PLUM = "#3B1F2B";

export function fixtureContext(
  brand: Partial<DesignContext["brand"]> = {},
): DesignContext {
  return {
    brand: {
      name: "Mille Patisserie",
      primaryColor: PLUM,
      secondaryColor: "#F4E9DD",
      additionalColors: ["#C8553D"],
      brandFontUrl: null,
      bodyFontUrl: null,
      websiteUrl: "https://www.millepatisserie.co/",
      ...brand,
    },
    logoCandidates: ["fixture"],
  } as unknown as DesignContext;
}

/** A light wordmark, so FEAT-033's rule has to put a plate behind it. */
export function fixtureLogo(): LoadedLogo {
  const lum = relativeLuminance("#F4E9DD");
  return {
    bytes: logoPng({
      width: 384,
      height: 128,
      shape: "discs",
      color: [244, 233, 221, 255],
    }),
    contentType: "image/png",
    darkest: lum,
    lightest: lum,
    aspect: 3,
  };
}

const window = (
  startS: number,
  endS: number,
  fadeInS: number,
  fadeOutS: number,
): OverlayWindow => ({ startS, endS, fadeInS, fadeOutS });

/** The 8s timings squeezed into the 2s fixture: headline first, the end
 *  card over the last 0.8s. */
export function twoSecondPlan(): VideoPlan {
  return {
    motionPrompt: "slow push-in on the product",
    negativePrompt: "text, logos, watermarks",
    headline: "Fresh mille-feuille, every morning",
    cta: "Order for pickup",
    overlays: {
      headline: window(0, 1, 0.2, 0.2),
      logo: window(0, 1.2, 0.2, 0.2),
      "end-card": window(1.2, 2, 0.3, 0),
    },
  };
}
