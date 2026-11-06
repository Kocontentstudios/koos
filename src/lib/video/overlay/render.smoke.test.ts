// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest";
import { VIDEO_ASPECTS } from "@/lib/ai/video/types";
import { readPngDimensions } from "@/lib/design/png-dimensions";
import { closeRenderPool } from "@/lib/design/render/satori-pool";
import { type DecodedPng, decodePngRgba } from "@/lib/images/png-pixels";
import {
  fixtureContext,
  fixtureLogo,
  twoSecondPlan,
} from "@/lib/video/compose/test-fixtures";
import {
  OVERLAY_TIMINGS,
  type OverlaySpec,
  VIDEO_DIMENSIONS,
  type VideoAspect,
} from "@/lib/video/contract";
import { safeBox } from "./layout";
import { renderVideoOverlay } from "./render";

/**
 * The brand layers drawn for real through the satori pool: size, alpha,
 * and where the ink lands against the platform safe areas (rubric H6, W2).
 */

afterAll(closeRenderPool);

const plan = { ...twoSecondPlan(), overlays: OVERLAY_TIMINGS };

async function render(
  aspect: VideoAspect,
  withLogo = true,
  endCardContact: string | null = null,
) {
  return renderVideoOverlay(
    { context: fixtureContext(), plan, aspect, endCardContact },
    { loadLogo: async () => (withLogo ? fixtureLogo() : null) },
  );
}

function layer(spec: OverlaySpec, role: string): DecodedPng {
  const found = spec.layers.find((l) => l.role === role);
  if (!found) throw new Error(`no ${role} layer`);
  const decoded = decodePngRgba(found.png);
  if (!decoded) throw new Error(`${role} is not a PNG`);
  return decoded;
}

/** Rows [from, to) with any pixel whose alpha is above `min`. */
function inkRows(image: DecodedPng, from: number, to: number, min = 0) {
  let rows = 0;
  for (let y = from; y < to; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (image.pixels[(y * image.width + x) * 4 + 3] > min) {
        rows += 1;
        break;
      }
    }
  }
  return rows;
}

describe("renderVideoOverlay", () => {
  it.each(VIDEO_ASPECTS)(
    "draws three full-frame layers at %s with the plan's windows",
    async (aspect) => {
      const spec = await render(aspect);
      const { width, height } = VIDEO_DIMENSIONS[aspect];
      expect(spec).toMatchObject({ width, height });
      expect(spec.layers.map((l) => l.role)).toEqual([
        "headline",
        "logo",
        "end-card",
      ]);
      for (const l of spec.layers) {
        expect(readPngDimensions(l.png)).toEqual({ width, height });
        expect(l.window).toEqual(OVERLAY_TIMINGS[l.role]);
      }
    },
    30_000,
  );

  it("keeps the lower-third and logo out of 9:16's top 14% and bottom 20%", async () => {
    const spec = await render("9:16");
    const { height } = VIDEO_DIMENSIONS["9:16"];
    const top = Math.round(0.14 * height);
    const bottom = Math.round(0.8 * height);
    for (const role of ["headline", "logo"]) {
      const image = layer(spec, role);
      expect(inkRows(image, 0, top)).toBe(0);
      expect(inkRows(image, bottom, height)).toBe(0);
      expect(inkRows(image, top, bottom)).toBeGreaterThan(20);
    }
  }, 30_000);

  it("leaves the clip visible: the lower-third covers only its panel", async () => {
    const image = layer(await render("9:16"), "headline");
    let clear = 0;
    for (let i = 3; i < image.pixels.length; i += 4)
      if (image.pixels[i] === 0) clear += 1;
    expect(clear / (image.width * image.height)).toBeGreaterThan(0.75);
  }, 30_000);

  it("draws the end card's copy inside the safe box, over a near-opaque card", async () => {
    const image = layer(await render("9:16"), "end-card");
    const safe = safeBox("9:16");
    const ground = Array.from(image.pixels.subarray(0, 4));
    expect(ground[3]).toBeGreaterThan(0.9 * 255);
    const differs = (x: number, y: number) => {
      const at = (y * image.width + x) * 4;
      return ground.some((c, i) => Math.abs(image.pixels[at + i] - c) > 8);
    };
    let outside = 0;
    let inside = 0;
    for (let y = 0; y < image.height; y += 2) {
      for (let x = 0; x < image.width; x += 2) {
        if (!differs(x, y)) continue;
        const within =
          x >= safe.left &&
          x < safe.left + safe.width &&
          y >= safe.top &&
          y < safe.top + safe.height;
        if (within) inside += 1;
        else outside += 1;
      }
    }
    expect(outside).toBe(0);
    expect(inside).toBeGreaterThan(1000);
  }, 30_000);

  it("drops the logo bug, and names the brand on the end card, without a usable mark", async () => {
    const spec = await render("9:16", false);
    expect(spec.layers.map((l) => l.role)).toEqual(["headline", "end-card"]);
  }, 30_000);

  it("leaves out an empty headline rather than drawing an empty panel", async () => {
    const spec = await renderVideoOverlay(
      {
        context: fixtureContext(),
        plan: { ...plan, headline: "  " },
        aspect: "9:16",
        endCardContact: null,
      },
      { loadLogo: async () => null },
    );
    expect(spec.layers.map((l) => l.role)).toEqual(["end-card"]);
  }, 30_000);

  /* Addendum F: the line under the pill is the owner's contact, verbatim,
     or nothing. The fixture brand has a website, which must never fill the
     line on code's own choice (owner-contact round 1 B12). */
  describe("the end card's contact line", () => {
    const endCard = async (
      endCardContact: string | null,
      websiteUrl?: string | null,
    ) => {
      const context =
        websiteUrl === undefined
          ? fixtureContext()
          : fixtureContext({ websiteUrl });
      const spec = await renderVideoOverlay(
        { context, plan, aspect: "9:16", endCardContact },
        { loadLogo: async () => fixtureLogo() },
      );
      return layer(spec, "end-card");
    };
    const differingPixels = (a: DecodedPng, b: DecodedPng) => {
      let n = 0;
      for (let i = 0; i < a.pixels.length; i += 4)
        if (Math.abs(a.pixels[i] - b.pixels[i]) > 8) n += 1;
      return n;
    };

    it("draws the owner's contact under the pill", async () => {
      const none = await endCard(null);
      const withContact = await endCard("WhatsApp 0809 111 2222");
      expect(differingPixels(none, withContact)).toBeGreaterThan(500);
    }, 30_000);

    it("never prints the brand's website when the owner chose none", async () => {
      const none = await endCard(null, "https://www.millepatisserie.co/");
      const noWebsite = await endCard(null, null);
      const blank = await endCard("   ", "https://www.millepatisserie.co/");
      expect(differingPixels(none, noWebsite)).toBe(0);
      expect(differingPixels(blank, noWebsite)).toBe(0);
    }, 30_000);

    it("prints a web address only when it is the owner's contact", async () => {
      const none = await endCard(null);
      const site = await endCard("millepatisserie.co");
      expect(differingPixels(none, site)).toBeGreaterThan(200);
    }, 30_000);
  });
});
