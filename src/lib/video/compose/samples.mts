/**
 * Critic samples for the compose unit: a branded clip at each aspect and a
 * carousel slideshow, with frames pulled at the times the critic samples.
 *
 *   pnpm tsx src/lib/video/compose/samples.mts <out-dir> [product-png]
 *
 * No provider is called. The "clip" is the product cut-out on a warm ground
 * with a slow push-in and a tone, shaped like a Veo 720x1280 24fps return,
 * so the overlay, crop and audio paths run exactly as they will on a real
 * clip.
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createElement } from "react";
import type { VideoAspect } from "@/lib/ai/video/types";
import type { DesignContext } from "@/lib/design/context";
import { relativeLuminance } from "@/lib/design/palette";
import { loadBrandFonts } from "@/lib/design/render/fonts";
import { logoPng } from "@/lib/design/render/logo-fixtures";
import { closeRenderPool, renderPng } from "@/lib/design/render/satori-pool";
import { composeVideo } from "@/lib/video/compose/compose";
import { squareCrop } from "@/lib/video/compose/crop";
import { runBinary } from "@/lib/video/compose/run";
import {
  OVERLAY_TIMINGS,
  VIDEO_LIMITS,
  type VideoPlan,
} from "@/lib/video/contract";
import { renderVideoOverlay } from "@/lib/video/overlay/render";
import { holdsForRoles } from "@/lib/video/slideshow/args";
import { composeSlideshow } from "@/lib/video/slideshow/slideshow";

const out = resolve(process.argv[2] ?? "/tmp/feat-video/critique/v2-samples-b");
const productPng = process.argv[3];
await mkdir(out, { recursive: true });

const CREAM: [number, number, number, number] = [244, 233, 221, 255];
const logoBytes = logoPng({
  width: 384,
  height: 128,
  shape: "discs",
  color: CREAM,
});
const creamLum = relativeLuminance("#F4E9DD");
const logo = {
  bytes: logoBytes,
  contentType: "image/png",
  darkest: creamLum,
  lightest: creamLum,
  aspect: 3,
};

const context = {
  brand: {
    name: "Mille Patisserie",
    primaryColor: "#3B1F2B",
    secondaryColor: "#F4E9DD",
    additionalColors: ["#C8553D"],
    brandFontUrl: null,
    bodyFontUrl: null,
    websiteUrl: "https://www.millepatisserie.co/",
  },
  logoCandidates: ["fixture"],
} as unknown as DesignContext;

const plan: VideoPlan = {
  motionPrompt: "slow push-in",
  negativePrompt: "text, logos, watermarks",
  headline: "Fresh mille-feuille, every morning",
  cta: "Order for pickup",
  overlays: OVERLAY_TIMINGS,
};

/* The clip is 720x1280 like Veo's; the product sits where the subject box
   says, so the 1:1 crop can be judged against it. */
const CLIP = { width: 720, height: 1280 };
const PRODUCT = { left: 60, top: 380, size: 600 };
const subject = {
  x: (PRODUCT.left + 0.15 * PRODUCT.size) / CLIP.width,
  y: (PRODUCT.top + 0.28 * PRODUCT.size) / CLIP.height,
  w: (0.72 * PRODUCT.size) / CLIP.width,
  h: (0.45 * PRODUCT.size) / CLIP.height,
};

async function fakeClip(path: string) {
  const inputs = productPng
    ? ["-loop", "1", "-framerate", "24", "-t", "8", "-i", productPng]
    : ["-f", "lavfi", "-i", "testsrc2=size=600x600:rate=24:duration=8"];
  await runBinary("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `gradients=size=${CLIP.width}x${CLIP.height}:rate=24:duration=8:c0=0xE9D3BF:c1=0x8A5A44:speed=0.004`,
    ...inputs,
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=330:sample_rate=48000:duration=8",
    "-filter_complex",
    `[1:v]scale=${PRODUCT.size}:${PRODUCT.size},format=rgba[p];[0:v][p]overlay=${PRODUCT.left}:${PRODUCT.top},scale=w='${CLIP.width}*(1+0.04*t/8)':h=-2:eval=frame,crop=${CLIP.width}:${CLIP.height},setsar=1,format=yuv420p[v]`,
    "-map",
    "[v]",
    "-map",
    "2:a",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-t",
    "8",
    path,
  ]);
}

async function frames(video: string, name: string, times: number[]) {
  for (const t of times) {
    await runBinary("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      String(t),
      "-i",
      video,
      "-frames:v",
      "1",
      "-update",
      "1",
      join(out, `${name}-${t}s.png`),
    ]);
  }
}

const clip = join(out, "source-clip.mp4");
await fakeClip(clip);
const report: Record<string, unknown> = {};
const SAMPLE_TIMES = [0.5, 1.2, 1.9, 2, 4, 6, 6.5, 7.5];

for (const aspect of ["9:16", "1:1", "16:9"] as VideoAspect[]) {
  const workDir = join(out, `work-${aspect.replace(":", "x")}`);
  await mkdir(workDir, { recursive: true });
  const overlay = await renderVideoOverlay(
    { context, plan, aspect, endCardContact: "WhatsApp 0809 111 2222" },
    { loadLogo: async () => logo },
  );
  for (const layer of overlay.layers)
    await writeFile(join(workDir, `layer-${layer.role}.png`), layer.png);
  const crop =
    aspect === "1:1"
      ? squareCrop({ sourceWidth: 720, sourceHeight: 1280, subject })
      : null;
  const clipForAspect =
    aspect === "16:9" ? join(out, "source-clip-16x9.mp4") : clip;
  if (aspect === "16:9") {
    await runBinary("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      clip,
      "-filter_complex",
      "[0:v]split[a][b];[a]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,gblur=sigma=20[bg];[b]scale=-2:720[fg];[bg][fg]overlay=(W-w)/2:0,setsar=1[v]",
      "-map",
      "[v]",
      "-map",
      "0:a",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "copy",
      clipForAspect,
    ]);
  }
  const result = await composeVideo({
    clipPath: clipForAspect,
    workDir,
    aspect,
    durationS: VIDEO_LIMITS.productDurationS,
    crop,
    overlay,
  });
  const name = `product-${aspect.replace(":", "x")}`;
  /* Copied byte for byte, not re-muxed: a `-c copy` without +faststart
     moved moov after mdat, so the handed-over file was not the file the
     report's probe described (V2 tournament probe 5). */
  await copyFile(result.videoPath, join(out, `${name}.mp4`));
  await writeFile(
    join(out, `${name}-poster.jpg`),
    await readFile(result.posterPath),
  );
  await frames(result.videoPath, name, SAMPLE_TIMES);
  report[name] = { probe: result.probe, ms: result.ms, crop };
}

/* Slideshow: five set frames at 4:5, hook and CTA held longer, drawn
   through the same satori pool as a real set. */
const slideDir = join(out, "work-slideshow");
await mkdir(slideDir, { recursive: true });
const roles = ["hook", "body", "body", "body", "cta"] as const;
const FIXTURES = "/home/dokimazo-tech/koos-critique/feat-033/fixtures";
const slides = [
  { photo: "cutout.png", line: "Five pastries worth the early alarm" },
  { photo: "busy-cafe-espresso.jpg", line: "Laminated by hand at 5am" },
  { photo: "sky-over-stone.jpg", line: "Butter from one farm, all year" },
  { photo: "photo-b.jpg", line: "Baked in small trays, never held" },
  { photo: null, line: "Order for pickup" },
];
const fonts = await loadBrandFonts(null);
const slidePaths: string[] = [];
for (const [i, slide] of slides.entries()) {
  let uri: string | null = null;
  if (slide.photo) {
    const jpg = join(slideDir, `photo-${i + 1}.jpg`);
    await runBinary("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      join(FIXTURES, slide.photo),
      "-vf",
      "scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350",
      "-frames:v",
      "1",
      "-update",
      "1",
      jpg,
    ]);
    uri = `data:image/jpeg;base64,${(await readFile(jpg)).toString("base64")}`;
  }
  const element = createElement(
    "div",
    {
      style: {
        display: "flex",
        position: "relative",
        width: 1080,
        height: 1350,
        backgroundColor: "#3B1F2B",
      },
    },
    uri
      ? createElement("img", {
          src: uri,
          width: 1080,
          height: 1350,
          style: { position: "absolute", left: 0, top: 0 },
        })
      : null,
    createElement("div", {
      style: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: 700,
        display: "flex",
        backgroundImage: uri
          ? "linear-gradient(to bottom, rgba(59,31,43,0), rgba(59,31,43,0.92))"
          : "linear-gradient(to bottom, #3B1F2B, #3B1F2B)",
      },
    }),
    createElement(
      "div",
      {
        style: {
          position: "absolute",
          left: 90,
          right: 90,
          bottom: uri ? 120 : 560,
          display: "flex",
          flexDirection: "column",
          alignItems: uri ? "flex-start" : "center",
        },
      },
      createElement(
        "div",
        {
          style: {
            display: "flex",
            fontFamily: "Body",
            fontWeight: 600,
            fontSize: 30,
            color: "#F4E9DD",
            marginBottom: 24,
          },
        },
        `${i + 1} / ${slides.length}`,
      ),
      createElement(
        "div",
        {
          style: {
            display: "flex",
            fontFamily: "Display",
            fontWeight: 700,
            fontSize: uri ? 84 : 110,
            lineHeight: 1.05,
            color: "#F4E9DD",
            textAlign: uri ? "left" : "center",
          },
        },
        slide.line,
      ),
      uri
        ? null
        : createElement(
            "div",
            {
              style: {
                display: "flex",
                marginTop: 48,
                fontFamily: "Body",
                fontSize: 40,
                color: "#F4E9DD",
              },
            },
            "millepatisserie.co",
          ),
    ),
  );
  const path = join(slideDir, `frame-${i + 1}.png`);
  await writeFile(
    path,
    await renderPng(element, { width: 1080, height: 1350 }, fonts),
  );
  slidePaths.push(path);
}
const holds = holdsForRoles(roles);
const slideshow = await composeSlideshow({
  frames: slidePaths.map((path, i) => ({ path, holdS: holds[i] })),
  crossfadeS: VIDEO_LIMITS.slideshowCrossfadeS,
  aspect: "4:5",
  workDir: slideDir,
});
await copyFile(slideshow.videoPath, join(out, "slideshow-4x5.mp4"));
await frames(
  slideshow.videoPath,
  "slideshow-4x5",
  [0.5, 1.2, 1.9, 3.1, 3.3, 3.5, 15],
);
report["slideshow-4x5"] = { probe: slideshow.probe, ms: slideshow.ms, holds };

await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await closeRenderPool();
