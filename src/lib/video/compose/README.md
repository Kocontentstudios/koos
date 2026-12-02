# KO video compose (PR 2, unit V2)

Turns the provider's clip into the branded mp4 and poster the owner downloads, and turns a finished carousel into a slideshow. There is no model call here and no network call: ffmpeg and ffprobe run as child processes on local files.

Contract: `src/lib/video/contract.ts` and `src/lib/video/CONTRACT.md`. This unit exports:

| Export | File | What it does |
| --- | --- | --- |
| `squareCrop(input)` | `compose/crop.ts` | Pure. The 1:1 crop of a 9:16 clip that holds the whole subject box. |
| `composeVideo(input)` | `compose/compose.ts` | Clip + overlay layers to `video.mp4` and `poster.jpg`, probed and checked. |
| `composeSlideshow(input)` | `slideshow/slideshow.ts` | Frame PNGs to an mp4 that dips through the set's background between frames, eased, set aspect kept, no audio. |
| `renderVideoOverlay(input)` | `overlay/render.ts` | Headline lower-third, logo bug and CTA end card as transparent PNGs. |

Helpers the job (V3) may also want: `subjectInClipFrame` (photo subject box into the clip's frame, assuming a cover fit), `cropHoldsSubject`, `holdsForRoles` (slideshow holds from frame roles) and `ComposeError` (`code: "compose"`, map it to `VIDEO_FAILURE_COPY.compose`; its `detail` is ffmpeg's stderr, for logs only).

## Binary packages: the pick

Searched npm and GitHub on 2026-11-04. The candidates and their numbers:

| Package | Stars | Last release | Binary | Install | Licence |
| --- | --- | --- | --- | --- | --- |
| **ffmpeg-static** 5.3.0 | 1,409 | 2025-11-14 (repo pushed 2026-03) | ffmpeg 7.0.2 static (johnvansickle), libx264, AAC, `xfade` | postinstall downloads the host's binary from GitHub releases | GPL-3.0-or-later |
| @ffmpeg-installer/ffmpeg 1.1.0 | 463 | 2022-06 (linux-x64 4.1.0) | ffmpeg 4.1 (2018) | platform optionalDependencies, no script | LGPL wrapper, GPL binary |
| **@ffprobe-installer/linux-x64** 5.2.0 (+ darwin, linux-arm64) | 74 | 2023-08 (repo pushed 2025-01) | ffprobe build 2023-07-21 (johnvansickle) | platform package, `chmod u+x` postinstall | GPL-3.0 |
| ffprobe-static 3.1.0 | 59 | 2022-06 | ffprobe 4.0.1 | one package with every platform: 351 MB unpacked | MIT wrapper |
| ffmpeg-ffprobe-static 6.1.2-rc.1 | 33 | 2024-10 (release candidate) | both | postinstall download | GPL-3.0 |

**ffmpeg: `ffmpeg-static`.** It has the most users, the newest release and the newest ffmpeg, and it is the package the Vercel and Next.js write-ups use with `outputFileTracingIncludes`. `@ffmpeg-installer` was rejected because its ffmpeg 4.1 predates `xfade` and its last binary is from 2018. Second choice: `ffmpeg-ffprobe-static`. It has both binaries, but it is a release candidate with 33 stars.

**ffprobe: the `@ffprobe-installer/<platform>` packages, listed directly as `optionalDependencies`.** pnpm installs only the host's package and links it at the top of `node_modules`, so the run-time path is fixed: `node_modules/@ffprobe-installer/<platform>-<arch>/ffprobe`. The wrapper package `@ffprobe-installer/ffprobe` would hide the platform package under `.pnpm`, where no fixed path reaches it. `ffprobe-static` was rejected: 351 MB in every install for a 2018 binary.

Both postinstall scripts must run, so `pnpm-workspace.yaml` `allowBuilds` lists `ffmpeg-static` and every `@ffprobe-installer` platform package in `FFPROBE_PLATFORMS` (`binaries.test.ts` holds the two lists together). If they are skipped, the files are absent and `scripts/check-env.mjs` fails the build.

The GPL binaries are spawned as separate programs. They are never linked into our code.

## How the binaries reach production

- `compose/binaries.mjs` joins each path from `process.cwd()`. It never imports `ffmpeg-static`: that module computes its path from `__dirname`, which points into a chunk folder once bundled. `FFMPEG_BIN` and `FFPROBE_BIN` override the paths.
- If the file lacks its execute bit (`chmod u+x` only, or a deploy that drops modes), it is copied into the temp dir and made executable.
- `next.config.ts` traces both files into `/api/jobs/[id]` and `/api/video/generate`. The route keys are escaped with `routeKey()`: under Turbopack 16.4.1 a key such as `"/api/jobs/[id]"` reads `[id]` as a character class, matches nothing, and every include for that route is dropped without a warning. That was already true of the design render files on the jobs and regenerate-frame routes: `next/og.js` was missing from their traces before this change.
- `scripts/check-build-output.mjs` (runs after `next build`) fails the build when:
  - a compose route's `route.js.nft.json` does not list both binaries
  - the binaries are missing from `node_modules`
  - a chunk holds ffmpeg-static's module code, meaning someone imported it
- `scripts/check-env.mjs` (runs before `next build`) runs `ffmpeg -version` and `ffprobe -version`, and fails the deploy when either does not run. `SKIP_VIDEO_CHECK=1` skips this.

**Size.** On a real build, the jobs route traces 188.6 MB, of which the two binaries are about 159 MB. Vercel's unzipped function limit is 250 MB.

## The compose filter graph

`compose/args.ts` builds the command lines as pure functions. Snapshots are in `compose/__snapshots__`.

1. **Base.**
   - 1:1 only: crop to `squareCrop`'s rect.
   - Cover-scale to `VIDEO_DIMENSIONS[aspect]` with lanczos.
   - `tpad` clones the last frame, so a short clip still meets ±0.25s.
   - If the product is taller than the frame is wide, `squareCrop` grows the square past the frame. The overhang is then filled with a blurred copy of the clip instead of cutting the product.
2. **Layers.**
   - Each layer is a full-frame transparent PNG, looped for the clip's length.
   - `fade` runs on its alpha at the plan's window times.
   - It is overlaid at 0,0 only `between(t, start, end)`.
3. **Audio.** The model's track is kept, run through `aresample=48000,apad`, and cut by `-t`, so the AAC stream is exactly the clip's length. A clip with no audio gets `-an` and no stream at all.
4. **Encode.** `libx264 -preset veryfast -crf 19 -profile:v high -level:v 4.1 -pix_fmt yuv420p -movflags +faststart`.

The output is then probed (`compose/probe.ts`) and refused on any H4/H5 problem:
- codec, pixel format, size
- duration ±0.25s
- audio present, AAC and the clip's length (or absent for a silent clip)
- moov before mdat, read from the file's own top-level boxes

The poster is one frame of the finished video at `VIDEO_LIMITS.posterAtS`, so it carries the headline.

## Slideshow

- Every frame is on screen alone for its full hold, and the transitions sit between holds. With `holdsForRoles`, the hook and the CTA get their 3s holds in full.
- A transition is a dip, not a dissolve. The outgoing frame fades down into the set's background over half of `slideshowCrossfadeS`, then the next fades up out of it over the other half. No two frames are ever on screen together.
  - Why: a cross-dissolve stacked the outgoing headline over the incoming one in the same spot at every transition, which reads as a PowerPoint export (integration round 1 B3).
  - The background is the hook frame's edge colour (`dipColour`, a per-channel median of the border, so a logo touching one edge does not tint it). Black when the hook cannot be read.
  - `slideshow.smoke.test.ts` holds it: every frame of each transition is one headline over the background, never a mix of two.
- Both halves are eased with smoothstep. Each frame's linear alpha fade goes through a 256-entry lookup table (`lut=a=...`) that bends it into the eased curve.
- `xfade`'s custom expression would ease too, but it took 45s of CPU for three frames. The LUT took 13s, and most of that is x264.
- A frame of another shape is fitted whole, never cropped, because carousel frames carry copy to their margins. It is letterboxed in the set's background.

## Overlay

`overlay/layout.ts` is pure and tested as numbers. `overlay/layers.tsx` holds the satori trees, and `overlay/render.ts` draws them through `createBrandRasterizer`. That is the satori pool, with the same brand-font fallback as every design.

- **Safe areas.**
  - 9:16 keeps the top 14% and bottom 20% clear (`VIDEO_SAFE_AREA`), where TikTok, Reels and Shorts draw their UI.
  - 1:1 and 16:9 keep ordinary title-safe margins.
- **AA over a moving clip.** The ground under an overlay is unknown, so contrast is never measured against it. Every piece of copy sits on a brand-colour panel. `panelAlphaFor` picks the least alpha that keeps the text at 4.5:1 over a pure black and a pure white frame, the worst cases.
- **Logo.**
  - The mark is `loadBestLogo` over the brand's candidates.
  - Its plate follows FEAT-033's `logoBackingFor`, fed the honest ground: black to white for the bug, and the end card's range for the end card.
  - The brand's own colours are preferred for the plate when the mark clears 3:1 on them.
- **Timing.** Windows come from the validated plan (`OVERLAY_TIMINGS` by default): the headline from 0 to 2.5s, the logo bug from 0 to 6s, and the end card from 6 to 8s.
- **End card.** It shows the logo (or the brand name when there is no usable mark), the CTA as a pill, and the brand's website domain when it has one.

## Tests

The gate tests never call a provider. Each file:

- `compose/crop.test.ts`: crop maths, including 2,000 generated boxes on both Veo sizes. Every box is held, and every crop is square and even.
- `compose/args.test.ts`, `slideshow/args.test.ts`: argument snapshots and the flags the rubric depends on.
- `compose/probe.test.ts`: the ffprobe JSON reader, every H4/H5 refusal, and the faststart box reader.
- `compose/binaries.test.ts`: the paths, the overrides, and the copy fallback when the execute bit is missing.
- `compose/compose.smoke.test.ts`: a **real** compose on a 2s lavfi `testsrc2` + sine clip at 720x1280 with real satori layers. It asserts duration, size, codec, pix_fmt, audio and faststart through ffprobe, then checks frame pixels: the lower-third is present early, the end card late. It also covers:
  - a silent clip
  - 1:1 crops, including the blurred-fill path
  - refusals
- `slideshow/slideshow.smoke.test.ts`: a **real** slideshow on 3 PNGs. It checks frame order, the 4:5 size, no audio, the total length, and that the fade is eased: 16% in at a quarter of the fade, where a linear fade would be 25%.
- `overlay/render.smoke.test.ts`, `overlay/layout.test.ts`:
  - layer sizes and windows
  - no ink in 9:16's top 14% and bottom 20%
  - the end card's copy inside the safe box
  - AA across ten brand colours, including the mid-luminance band

The script tests live in `scripts/check-build-output.test.mjs` and `scripts/check-env.test.mjs`.

## Critic samples

```
pnpm tsx src/lib/video/compose/samples.mts /tmp/feat-video/critique/v2-samples-b <product.png>
```

This writes branded clips at 9:16, 1:1 and 16:9 and a 4:5 slideshow, with frames at the critic's sample times. The source "clip" is the product cut-out on a warm ground with a slow push-in and a tone, shaped like Veo's 720x1280 24fps return. No provider is called.
