import {
  fitText,
  lineBox,
  type TextLook,
  type TextMeasurer,
} from "@/lib/design/document/fit";
import { createRendererMeasurer } from "@/lib/design/document/measure";
import { type BrandFontUrls, loadBrandFonts } from "@/lib/design/render/fonts";
import { VIDEO_LIMITS, type VideoAspect } from "@/lib/video/contract";
import { endCardLayout } from "@/lib/video/overlay/layout";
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
 * The measure is the design renderer's own: fitText (design/document/fit.ts)
 * over a satori-backed TextMeasurer, so the judgement is satori's layout of
 * the brand's real face, not a per-character estimate. The boxes are read
 * from V2's own endCardLayout and safeBox, so the check and the drawing
 * cannot drift; end-card-fit.test.ts pins the numbers so a V2 layout change
 * shows up here too.
 */

/* layers.tsx draws the pill at 600 and the contact line at 400. */
const CTA_WEIGHT = 600;
const CONTACT_WEIGHT = 400;
const LINE_HEIGHT = 1.2;

export interface EndCardLine {
  fontSize: number;
  fontWeight: typeof CTA_WEIGHT | typeof CONTACT_WEIGHT;
  /** The width the line's text may take before it wraps, in pixels. */
  textWidth: number;
}

/** The CTA pill: the model's action, nothing else. */
export function endCardPill(aspect: VideoAspect): EndCardLine {
  const layout = endCardLayout(aspect, null);
  return {
    fontSize: layout.ctaSize,
    fontWeight: CTA_WEIGHT,
    textWidth: layout.content.width - 2 * layout.ctaPadX,
  };
}

/** The line under the pill: the owner's contact, or nothing. */
export function endCardContactLine(aspect: VideoAspect): EndCardLine {
  const layout = endCardLayout(aspect, null);
  return {
    fontSize: layout.urlSize,
    fontWeight: CONTACT_WEIGHT,
    textWidth: layout.content.width,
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
