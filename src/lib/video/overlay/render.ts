import {
  logoBackingFor,
  type MarkInk,
  MIN_LOGO_CONTRAST,
  weakestRatio,
} from "@/lib/design/logo-contrast";
import {
  ensureReadablePair,
  type ResolvedPalette,
  relativeLuminance,
  resolvePalette,
} from "@/lib/design/palette";
import { type LoadedLogo, loadBestLogo } from "@/lib/design/render/logo";
import { createBrandRasterizer } from "@/lib/design/render/rasterize";
import {
  type OverlayLayer,
  type OverlayRenderInput,
  type OverlaySpec,
  VIDEO_DIMENSIONS,
} from "@/lib/video/contract";
import {
  endCardLayer,
  headlineLayer,
  logoBugLayer,
  type MarkArt,
} from "./layers";
import {
  endCardLayout,
  headlineLayout,
  logoBugLayout,
  panelAlphaFor,
  panelGroundRange,
  rgba,
} from "./layout";

/**
 * The KO brand layers for a product clip (rubric H6, W2): the headline
 * lower-third, the logo bug and the CTA end card, each a transparent PNG
 * at the output size, drawn through the same satori pool and brand-font
 * fallback as every design (rasterize.ts).
 *
 * Palette: resolvePalette with no model answer, so the brand's own colours
 * with the 4.5:1 pair guarantee. Logo: loadBestLogo over the brand's
 * candidates, and FEAT-033's backing rule (logoBackingFor), fed the honest
 * ground: on a moving clip that is anything from black to white.
 */

export interface OverlayDeps {
  /** The brand's best mark for a ground, or null. Tests pass a fixture. */
  loadLogo?: (urls: string[], background: string) => Promise<LoadedLogo | null>;
}

async function defaultLoadLogo(urls: string[], background: string) {
  const { logo, fault } = await loadBestLogo({ urls, background });
  if (fault) console.warn("video overlay: brand logo not used:", fault);
  return logo;
}

const ANY_CLIP: MarkInk = { darkest: 0, lightest: 1 };

function dataUri(logo: LoadedLogo): string {
  return `data:${logo.contentType};base64,${Buffer.from(logo.bytes).toString("base64")}`;
}

/** The plate behind a mark: the brand's own colours first, when the mark
 *  clears FEAT-033's 3:1 on them, else the derived optimum. */
export function plateFor(
  logo: LoadedLogo,
  ground: MarkInk,
  brandGrounds: string[],
): string | null {
  const ink = { darkest: logo.darkest, lightest: logo.lightest };
  const asIs = logoBackingFor({ ink, ground });
  if (!asIs.backing && asIs.legible) return null;
  for (const colour of brandGrounds) {
    const l = relativeLuminance(colour);
    if (weakestRatio(ink, { darkest: l, lightest: l }) >= MIN_LOGO_CONTRAST)
      return colour;
  }
  return asIs.backing;
}

export interface OverlayColours {
  palette: ResolvedPalette;
  headlineAlpha: number;
  endAlpha: number;
  ctaFill: string;
  ctaText: string;
}

/* The end card covers the clip, so it starts more opaque than the
   lower-third: it is a card, not a caption. */
const END_CARD_MIN_ALPHA = 0.92;

/** Every colour the layers use, each text pair held at AA over any clip. */
export function overlayColours(palette: ResolvedPalette): OverlayColours {
  /* A CTA pill in the panel's own colour would vanish into the card, so a
     brand whose accent is its background gets a foreground pill. */
  const fill =
    palette.accent.toUpperCase() === palette.background.toUpperCase()
      ? palette.foreground
      : palette.accent;
  const cta = ensureReadablePair("#FFFFFF", fill);
  return {
    palette,
    headlineAlpha: panelAlphaFor(palette.foreground, palette.background),
    endAlpha: panelAlphaFor(
      palette.foreground,
      palette.background,
      END_CARD_MIN_ALPHA,
    ),
    ctaFill: cta.background,
    ctaText: cta.foreground,
  };
}

export async function renderVideoOverlay(
  { context, plan, aspect, endCardContact }: OverlayRenderInput,
  { loadLogo = defaultLoadLogo }: OverlayDeps = {},
): Promise<OverlaySpec> {
  const canvas = VIDEO_DIMENSIONS[aspect];
  const { brand } = context;
  const palette = resolvePalette(null, brand);
  const colours = overlayColours(palette);
  const logo = await loadLogo(context.logoCandidates, palette.background);
  const rasterizer = await createBrandRasterizer(canvas, {
    heading: brand.brandFontUrl,
    body: brand.bodyFontUrl,
  });

  const brandGrounds = [palette.background, palette.foreground];
  const layers: OverlayLayer[] = [];

  const headline = plan.headline.trim();
  if (headline) {
    layers.push({
      role: "headline",
      window: plan.overlays.headline,
      png: await rasterizer.draw(
        headlineLayer({
          aspect,
          layout: headlineLayout(aspect, headline),
          headline,
          panel: rgba(palette.background, colours.headlineAlpha),
          text: palette.foreground,
          accent: palette.accent,
        }),
      ),
    });
  }

  if (logo) {
    layers.push({
      role: "logo",
      window: plan.overlays.logo,
      png: await rasterizer.draw(
        logoBugLayer({
          aspect,
          layout: logoBugLayout(aspect, logo.aspect),
          mark: {
            uri: dataUri(logo),
            plate: plateFor(logo, ANY_CLIP, brandGrounds),
          },
        }),
      ),
    });
  }

  layers.push({
    role: "end-card",
    window: plan.overlays["end-card"],
    png: await rasterizer.draw(
      endCardLayer({
        aspect,
        layout: endCardLayout(aspect, logo?.aspect ?? null),
        panel: rgba(palette.background, colours.endAlpha),
        text: palette.foreground,
        cta: plan.cta.trim(),
        ctaFill: colours.ctaFill,
        ctaText: colours.ctaText,
        mark: logo ? endCardMark(logo, palette, colours.endAlpha) : null,
        brandName: brand.name,
        /* The owner's own contact, verbatim, or no line at all. Never the
           brand's website on code's own choice (Addendum F, B12). */
        contact: endCardContact?.trim() || null,
      }),
    ),
  });

  return { width: canvas.width, height: canvas.height, layers };
}

function endCardMark(
  logo: LoadedLogo,
  palette: ResolvedPalette,
  alpha: number,
): MarkArt {
  return {
    uri: dataUri(logo),
    plate: plateFor(logo, panelGroundRange(palette.background, alpha), [
      palette.foreground,
    ]),
  };
}
