import type { VideoAspect } from "@/lib/ai/video/types";
import { logoMarkBox } from "@/lib/design/logo-placement";
import {
  contrastRatio,
  hexChannels,
  MIN_CONTRAST_RATIO,
  mixToward,
  relativeLuminance,
} from "@/lib/design/palette";
import { estimateLines } from "@/lib/design/render/copy-fit";
import { VIDEO_DIMENSIONS, VIDEO_SAFE_AREA } from "@/lib/video/contract";

/**
 * Where every overlay element goes and how opaque its ground must be, as
 * pure functions, so the safe areas and the AA guarantee are tested as
 * numbers rather than eyeballed in a frame.
 *
 * The ground under a video overlay is unknown when it is drawn: it is
 * whatever the model filmed, and it moves. So contrast is never measured
 * against it. Every piece of copy sits on a panel, and the panel's alpha is
 * the least that keeps the copy at WCAG AA over the worst case: the clip
 * pure black or pure white behind it.
 */

export interface SafeArea {
  top: number;
  bottom: number;
  side: number;
}

/* 9:16 is where TikTok, Reels and Shorts draw their own UI over the video
   (rubric W2: top 14%, bottom 20%). Feed and landscape players draw
   nothing over the frame, so they keep an ordinary title-safe margin. */
const SAFE_AREAS: Record<VideoAspect, SafeArea> = {
  "9:16": { ...VIDEO_SAFE_AREA },
  "1:1": { top: 0.07, bottom: 0.08, side: VIDEO_SAFE_AREA.side },
  "16:9": { top: 0.08, bottom: 0.1, side: 0.05 },
};

export function safeAreaFor(aspect: VideoAspect): SafeArea {
  return SAFE_AREAS[aspect];
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The rectangle key copy must stay inside, in pixels. */
export function safeBox(aspect: VideoAspect): Box {
  const { width, height } = VIDEO_DIMENSIONS[aspect];
  const safe = safeAreaFor(aspect);
  const left = Math.round(safe.side * width);
  const top = Math.round(safe.top * height);
  return {
    left,
    top,
    width: width - 2 * left,
    height: Math.round((1 - safe.bottom) * height) - top,
  };
}

/** One unit of the overlay's type and spacing scale: 1px on a 1080 short
 *  side, so 9:16, 1:1 and 16:9 share proportions. */
export function unitFor(aspect: VideoAspect): number {
  const { width, height } = VIDEO_DIMENSIONS[aspect];
  return Math.min(width, height) / 1080;
}

/* ---------------------------------------------------------- contrast */

/** `panel` at `alpha` over `ground`, as the hex the eye sees. */
export function overGround(panel: string, alpha: number, ground: string) {
  return mixToward(ground, panel, alpha);
}

/** The worst contrast `text` has on `panel` at `alpha` over any clip. */
export function worstCaseContrast(
  text: string,
  panel: string,
  alpha: number,
): number {
  return Math.min(
    contrastRatio(text, overGround(panel, alpha, "#000000")),
    contrastRatio(text, overGround(panel, alpha, "#FFFFFF")),
  );
}

/* Below this the panel stops reading as a surface and starts reading as a
   tint; above it a little of the clip still moves through. */
export const MIN_PANEL_ALPHA = 0.86;

/** The least alpha at or above `floor` that holds `text` at AA on `panel`
 *  over any clip; 1 when nothing short of opaque does. */
export function panelAlphaFor(
  text: string,
  panel: string,
  floor: number = MIN_PANEL_ALPHA,
): number {
  for (let alpha = floor; alpha < 1; alpha += 0.02) {
    const rounded = Math.round(alpha * 100) / 100;
    if (worstCaseContrast(text, panel, rounded) >= MIN_CONTRAST_RATIO)
      return rounded;
  }
  return 1;
}

/** The luminance range a panel at `alpha` can show over any clip, for the
 *  logo's FEAT-033 backing decision. */
export function panelGroundRange(panel: string, alpha: number) {
  const a = relativeLuminance(overGround(panel, alpha, "#000000"));
  const b = relativeLuminance(overGround(panel, alpha, "#FFFFFF"));
  return { darkest: Math.min(a, b), lightest: Math.max(a, b) };
}

/** rgba() for satori from a hex and an alpha. */
export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexChannels(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/* ---------------------------------------------------------- headline */

const DISPLAY_CHAR_WIDTH = 0.6;
const HEADLINE_SIZES = [92, 84, 76, 68, 60, 54, 48];
export const HEADLINE_MAX_LINES = 3;
/* A lower-third, not a banner: on the wider frames a full-width panel would
   sit across the product the clip is about. */
const HEADLINE_WIDTH_SHARE: Record<VideoAspect, number> = {
  "9:16": 1,
  "1:1": 0.8,
  "16:9": 0.6,
};

export interface HeadlineLayout {
  /** The panel's outer box at its estimated height, in pixels. The panel
   *  is drawn anchored on its bottom edge and sized by its own text, so
   *  this is its tallest: a shorter wrap only lowers its top. */
  panel: Box;
  /** Pixels from the frame's bottom edge to the panel's. */
  bottom: number;
  fontSize: number;
  lines: number;
  padX: number;
  padY: number;
  barHeight: number;
  barGap: number;
  lineHeight: number;
  radius: number;
}

/**
 * The lower-third: bottom-left, its bottom edge on the safe area's bottom,
 * the largest type that keeps the headline to three lines.
 *
 * The panel height is computed rather than left to satori so the layer can
 * be checked for copy inside the safe area without decoding the type.
 */
export function headlineLayout(
  aspect: VideoAspect,
  headline: string,
): HeadlineLayout {
  const u = unitFor(aspect);
  const safe = safeBox(aspect);
  const maxWidth = Math.round(safe.width * HEADLINE_WIDTH_SHARE[aspect]);
  const padX = Math.round(40 * u);
  const padY = Math.round(34 * u);
  const barHeight = Math.round(8 * u);
  const barGap = Math.round(22 * u);
  const textWidth = maxWidth - 2 * padX;

  let fontSize = HEADLINE_SIZES[HEADLINE_SIZES.length - 1] * u;
  let lines = estimateLines(headline, fontSize, textWidth, DISPLAY_CHAR_WIDTH);
  for (const size of HEADLINE_SIZES) {
    const px = size * u;
    const count = estimateLines(headline, px, textWidth, DISPLAY_CHAR_WIDTH);
    if (count <= HEADLINE_MAX_LINES) {
      fontSize = px;
      lines = count;
      break;
    }
  }
  fontSize = Math.round(fontSize);
  const lineHeight = Math.round(fontSize * 1.08);
  const height = 2 * padY + barHeight + barGap + lines * lineHeight;
  return {
    panel: {
      left: safe.left,
      top: safe.top + safe.height - height,
      width: maxWidth,
      height,
    },
    bottom: VIDEO_DIMENSIONS[aspect].height - (safe.top + safe.height),
    fontSize,
    lines,
    padX,
    padY,
    barHeight,
    barGap,
    lineHeight,
    radius: Math.round(26 * u),
  };
}

/* -------------------------------------------------------------- logo */

export interface LogoBugLayout {
  /** The mark itself. */
  mark: Box;
  /** The plate behind it, the mark plus padding. */
  plate: Box;
  radius: number;
}

/* The bug is a signature, not a headline: a fifth of the short side at most,
   and no taller than a line of the lower-third's type. */
const LOGO_BUG_SLOT = { width: 0.2, height: 0.075 };

/** Top-right, just inside the safe area, so 9:16 keeps it under the
 *  platform's top bar. */
export function logoBugLayout(
  aspect: VideoAspect,
  markAspect: number,
): LogoBugLayout {
  const u = unitFor(aspect);
  const reference = 1080 * u;
  const safe = safeBox(aspect);
  const share = logoMarkBox(markAspect, LOGO_BUG_SLOT);
  const width = Math.round(share.width * reference);
  const height = Math.round(share.height * reference);
  const pad = Math.round(16 * u);
  const plate = {
    left: safe.left + safe.width - width - 2 * pad,
    top: safe.top,
    width: width + 2 * pad,
    height: height + 2 * pad,
  };
  return {
    mark: { left: plate.left + pad, top: plate.top + pad, width, height },
    plate,
    radius: Math.round(16 * u),
  };
}

/* ---------------------------------------------------------- end card */

export interface EndCardLayout {
  /** The block that holds logo, CTA and URL, centred in the safe box. */
  content: Box;
  logo: { width: number; height: number } | null;
  brandNameSize: number;
  ctaSize: number;
  ctaPadX: number;
  ctaPadY: number;
  urlSize: number;
  gap: number;
}

const END_LOGO_SLOT = { width: 0.5, height: 0.22 };

export function endCardLayout(
  aspect: VideoAspect,
  markAspect: number | null,
): EndCardLayout {
  const u = unitFor(aspect);
  const reference = 1080 * u;
  const safe = safeBox(aspect);
  const logo =
    markAspect === null
      ? null
      : (() => {
          const share = logoMarkBox(markAspect, END_LOGO_SLOT);
          return {
            width: Math.round(share.width * reference),
            height: Math.round(share.height * reference),
          };
        })();
  return {
    content: safe,
    logo,
    brandNameSize: Math.round(104 * u),
    ctaSize: Math.round(60 * u),
    ctaPadX: Math.round(68 * u),
    ctaPadY: Math.round(34 * u),
    urlSize: Math.round(38 * u),
    gap: Math.round(56 * u),
  };
}

/** A brand's website as an end card shows it: no scheme, no www, no
 *  trailing slash. Null for anything that is not a web address. */
export function displayDomain(url: string | null | undefined): string | null {
  const raw = url?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!parsed.hostname.includes(".")) return null;
    const host = parsed.hostname.replace(/^www\./i, "");
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${host}${path}`.slice(0, 40);
  } catch {
    return null;
  }
}
