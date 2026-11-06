import {
  fitText,
  lineBox,
  type TextLook,
  type TextMeasurer,
} from "@/lib/design/document/fit";
import { createRendererMeasurer } from "@/lib/design/document/measure";
import { type BrandFontUrls, loadBrandFonts } from "@/lib/design/render/fonts";
import {
  VIDEO_DIMENSIONS,
  VIDEO_LIMITS,
  VIDEO_SAFE_AREA,
  type VideoAspect,
} from "@/lib/video/contract";
import type { EndCardFit } from "./owner-contact";

/**
 * Whether a line stays on one line of the end card: the CTA pill, or the
 * owner's contact on the line under it.
 *
 * The end card is V2-b's (the V2 tournament winner). overlay/render.ts
 * draws plan.cta as one pill in the brand's Body face at weight 600, sized
 * by overlay/layout.ts endCardLayout (ctaSize 60 and ctaPadX 68 per 1080 of
 * the short side) inside safeBox, and under it one line at urlSize 38,
 * weight 400, as wide as safeBox. That second line holds the owner's
 * endCardContact and nothing else (Addendum F, round 1 B11 and B12): a
 * phone number beside the CTA in the 60px pill pushed the brief's action
 * off the card on 9:16 and 1:1. Neither line shrinks its type, so a line
 * wider than its box wraps, and a phone number wrapped over two lines is
 * not one a buyer can read off a video.
 *
 * The measure is the design renderer's own: fitText (design/document/fit.ts,
 * the same module on video/V2-b) over a satori-backed TextMeasurer, so the
 * judgement is satori's layout of the brand's real face, not a per-character
 * estimate. The boxes are V2-b's layout numbers below, pinned by
 * end-card-fit.test.ts; when V2-b lands on feat/ko-video this reads its
 * endCardLayout and safeBox instead.
 */

/* V2-b overlay/layout.ts SAFE_AREAS[aspect].side. */
const SAFE_SIDE: Record<VideoAspect, number> = {
  "9:16": VIDEO_SAFE_AREA.side,
  "1:1": VIDEO_SAFE_AREA.side,
  "16:9": 0.05,
};
const CTA_SIZE = 60;
const CTA_PAD_X = 68;
const CONTACT_SIZE = 38;
const LINE_HEIGHT = 1.2;

export interface EndCardLine {
  fontSize: number;
  fontWeight: 400 | 600;
  /** The width the line's text may take before it wraps, in pixels. */
  textWidth: number;
}

function endCardUnit(aspect: VideoAspect) {
  const { width, height } = VIDEO_DIMENSIONS[aspect];
  return {
    u: Math.min(width, height) / 1080,
    safeWidth: width - 2 * Math.round(SAFE_SIDE[aspect] * width),
  };
}

/** The CTA pill: the model's action, nothing else. */
export function endCardPill(aspect: VideoAspect): EndCardLine {
  const { u, safeWidth } = endCardUnit(aspect);
  return {
    fontSize: Math.round(CTA_SIZE * u),
    fontWeight: 600,
    textWidth: safeWidth - 2 * Math.round(CTA_PAD_X * u),
  };
}

/** The line under the pill: the owner's contact, or nothing. */
export function endCardContactLine(aspect: VideoAspect): EndCardLine {
  const { u, safeWidth } = endCardUnit(aspect);
  return {
    fontSize: Math.round(CONTACT_SIZE * u),
    fontWeight: 400,
    textWidth: safeWidth,
  };
}

const lookOf =
  (fontWeight: EndCardLine["fontWeight"]) =>
  (fontSize: number): TextLook => ({
    font: "body",
    fontSize,
    fontWeight,
    lineHeight: LINE_HEIGHT,
    letterSpacing: 0,
    align: "center",
    italic: false,
  });

export type { EndCardFit };

function oneLineFit(box: EndCardLine, measurer: TextMeasurer): EndCardFit {
  const look = lookOf(box.fontWeight);
  return async (text) => {
    const line = text.trim();
    if (!line) return true;
    const fitted = await fitText(measurer, {
      text: line,
      look,
      width: box.textWidth,
      maxHeight: lineBox(look(box.fontSize)),
      sizes: [box.fontSize],
      floor: box.fontSize,
      maxLines: 1,
    });
    return fitted.fits && fitted.lines === 1 && !fitted.breaksWords;
  };
}

/** One line of the CTA pill (the model's CTA). */
export function endCardFit(
  aspect: VideoAspect,
  measurer: TextMeasurer,
): EndCardFit {
  return oneLineFit(endCardPill(aspect), measurer);
}

/** One line under the pill (the owner's contact). */
export function endCardContactFit(
  aspect: VideoAspect,
  measurer: TextMeasurer,
): EndCardFit {
  return oneLineFit(endCardContactLine(aspect), measurer);
}

export interface EndCardFits {
  cta: EndCardFit;
  contact: EndCardFit;
}

/** Both lines measured with the faces the overlay draws the brand in,
 *  loaded once. */
export async function endCardFitsFor(
  aspect: VideoAspect,
  fonts: BrandFontUrls,
): Promise<EndCardFits> {
  const loaded = await loadBrandFonts(fonts);
  const measurer = createRendererMeasurer({ fonts: loaded });
  return {
    cta: endCardFit(aspect, measurer),
    contact: endCardContactFit(aspect, measurer),
  };
}

/* Montserrat SemiBold's mean advance, for the one place a number of
   characters is needed: the limit the plan prompt names to the model. The
   check itself is always fitText. */
const BODY_SEMIBOLD_CHAR_EM = 0.62;

/** About how many characters the model's CTA can have on `aspect`: what the
 *  prompt names as its limit. Never more than the contract's ctaChars. */
export function endCardCtaChars(aspect?: VideoAspect): number {
  const aspects: VideoAspect[] = aspect ? [aspect] : ["9:16", "1:1", "16:9"];
  const most = Math.min(
    ...aspects.map((a) => {
      const pill = endCardPill(a);
      return Math.floor(
        pill.textWidth / (pill.fontSize * BODY_SEMIBOLD_CHAR_EM),
      );
    }),
  );
  return Math.min(most, VIDEO_LIMITS.ctaChars);
}
