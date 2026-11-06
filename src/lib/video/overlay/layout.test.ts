import { describe, expect, it } from "vitest";
import { VIDEO_ASPECTS } from "@/lib/ai/video/types";
import { MIN_CONTRAST_RATIO, resolvePalette } from "@/lib/design/palette";
import { VIDEO_DIMENSIONS, VIDEO_SAFE_AREA } from "@/lib/video/contract";
import {
  displayDomain,
  endCardLayout,
  HEADLINE_MAX_LINES,
  headlineLayout,
  logoBugLayout,
  MIN_PANEL_ALPHA,
  panelAlphaFor,
  safeAreaFor,
  safeBox,
  worstCaseContrast,
} from "./layout";
import { overlayColours } from "./render";

const inside = (
  box: { left: number; top: number; width: number; height: number },
  outer: { left: number; top: number; width: number; height: number },
) =>
  box.left >= outer.left &&
  box.top >= outer.top &&
  box.left + box.width <= outer.left + outer.width &&
  box.top + box.height <= outer.top + outer.height;

describe("safe areas", () => {
  it("keeps 9:16's top 14% and bottom 20% clear (rubric W2)", () => {
    expect(safeAreaFor("9:16")).toEqual(VIDEO_SAFE_AREA);
    expect(safeBox("9:16")).toEqual({
      left: 65,
      top: 269,
      width: 950,
      height: 1267,
    });
  });

  it("keeps a margin on every aspect", () => {
    for (const aspect of VIDEO_ASPECTS) {
      const safe = safeAreaFor(aspect);
      expect(safe.top).toBeGreaterThan(0.05);
      expect(safe.bottom).toBeGreaterThan(0.05);
      expect(safe.side).toBeGreaterThanOrEqual(0.05);
    }
  });
});

const LONGEST = "Handmade leather sandals, made to last years";

describe("headlineLayout", () => {
  it.each(VIDEO_ASPECTS)("sits inside the safe box on %s", (aspect) => {
    for (const text of ["New", "Fresh mille-feuille, every morning", LONGEST]) {
      const layout = headlineLayout(aspect, text);
      expect(inside(layout.panel, safeBox(aspect))).toBe(true);
      expect(layout.lines).toBeLessThanOrEqual(HEADLINE_MAX_LINES);
      const { height } = VIDEO_DIMENSIONS[aspect];
      expect(height - layout.bottom).toBe(
        layout.panel.top + layout.panel.height,
      );
    }
  });

  it("sets a short headline larger than a long one", () => {
    expect(headlineLayout("9:16", "New").fontSize).toBeGreaterThan(
      headlineLayout("9:16", LONGEST).fontSize,
    );
  });

  it("is a lower-third: in the bottom half of the frame", () => {
    for (const aspect of VIDEO_ASPECTS) {
      const { panel } = headlineLayout(aspect, LONGEST);
      expect(panel.top).toBeGreaterThan(VIDEO_DIMENSIONS[aspect].height / 2);
    }
  });
});

describe("logoBugLayout", () => {
  it.each(VIDEO_ASPECTS)(
    "keeps the bug top-right inside the safe box on %s",
    (aspect) => {
      for (const markAspect of [1, 3, 8]) {
        const layout = logoBugLayout(aspect, markAspect);
        const safe = safeBox(aspect);
        expect(inside(layout.plate, safe)).toBe(true);
        expect(inside(layout.mark, layout.plate)).toBe(true);
        expect(layout.plate.left + layout.plate.width).toBe(
          safe.left + safe.width,
        );
        expect(layout.mark.width / layout.mark.height).toBeCloseTo(
          markAspect,
          0,
        );
      }
    },
  );

  it("does not collide with the lower-third", () => {
    for (const aspect of VIDEO_ASPECTS) {
      const bug = logoBugLayout(aspect, 3).plate;
      const third = headlineLayout(aspect, LONGEST).panel;
      expect(bug.top + bug.height).toBeLessThan(third.top);
    }
  });
});

describe("endCardLayout", () => {
  it("centres its content in the safe box", () => {
    for (const aspect of VIDEO_ASPECTS) {
      const layout = endCardLayout(aspect, 2);
      expect(layout.content).toEqual(safeBox(aspect));
      expect(layout.logo?.width).toBeLessThanOrEqual(layout.content.width);
    }
  });

  it("has no logo box when the brand has no usable mark", () => {
    expect(endCardLayout("9:16", null).logo).toBeNull();
  });
});

describe("AA over any clip", () => {
  it("is measured against both a black and a white frame", () => {
    expect(worstCaseContrast("#FFFFFF", "#000000", 1)).toBeCloseTo(21);
    expect(worstCaseContrast("#FFFFFF", "#000000", 0.2)).toBeLessThan(2);
  });

  it("raises the panel only as far as AA needs", () => {
    const alpha = panelAlphaFor("#FFFFFF", "#3B1F2B");
    expect(alpha).toBeGreaterThanOrEqual(MIN_PANEL_ALPHA);
    expect(
      worstCaseContrast("#FFFFFF", "#3B1F2B", alpha),
    ).toBeGreaterThanOrEqual(MIN_CONTRAST_RATIO);
  });

  /* Brand colours across the luminance range, including the mid band where
     neither black nor white text reaches 4.5:1 on the raw colour. */
  const BRANDS = [
    "#3B1F2B",
    "#F4E9DD",
    "#777777",
    "#2563EB",
    "#E11D48",
    "#FACC15",
    "#16A34A",
    "#000000",
    "#FFFFFF",
    "#8A8A8A",
  ];

  it.each(BRANDS)("holds every overlay text at AA for brand %s", (primary) => {
    const palette = resolvePalette(null, {
      primaryColor: primary,
      secondaryColor: "#F4E9DD",
      additionalColors: ["#C8553D"],
    });
    const colours = overlayColours(palette);
    expect(
      worstCaseContrast(
        palette.foreground,
        palette.background,
        colours.headlineAlpha,
      ),
    ).toBeGreaterThanOrEqual(MIN_CONTRAST_RATIO);
    expect(
      worstCaseContrast(
        palette.foreground,
        palette.background,
        colours.endAlpha,
      ),
    ).toBeGreaterThanOrEqual(MIN_CONTRAST_RATIO);
    expect(
      worstCaseContrast(colours.ctaText, colours.ctaFill, 1),
    ).toBeGreaterThanOrEqual(MIN_CONTRAST_RATIO);
  });
});

describe("displayDomain", () => {
  it.each([
    ["https://www.millepatisserie.co/", "millepatisserie.co"],
    ["millepatisserie.co", "millepatisserie.co"],
    ["http://shop.example.com/lagos/", "shop.example.com/lagos"],
    ["not a url", null],
    ["", null],
    [null, null],
  ])("%s -> %s", (input, expected) => {
    expect(displayDomain(input)).toBe(expected);
  });
});
