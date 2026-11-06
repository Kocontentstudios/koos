import { describe, expect, it } from "vitest";
import { DESIGN_FORMATS, formatRules, resolveDesignFormat } from "./formats";
import { DESIGN_TYPE_OPTIONS } from "./tickets-ui";

/* KOOS-AI-001 §1.1. `designType` is free text at every boundary — a form
   select, an LLM's label, or whatever a legacy row holds — and reached the art
   director as one unstructured line. Nothing downstream could branch on it, so
   a YouTube thumbnail and a business card were briefed identically. This maps
   the label onto a format the pipeline can reason about, without making the
   boundary strict and breaking the rows already stored. */
describe("resolveDesignFormat", () => {
  it.each([
    ["Social Media Post", "social-post"],
    ["Carousel", "carousel"],
    ["Flyer", "flyer"],
    ["Poster", "poster"],
    ["Banner", "banner"],
    ["Video Thumbnail", "thumbnail"],
    ["Presentation", "presentation"],
    ["Logo", "logo"],
    ["Brand Identity", "logo"],
    ["Business Card", "print-collateral"],
    ["Packaging", "print-collateral"],
    ["Video Editing", "motion"],
    ["Motion Graphics", "motion"],
    ["UI/UX Design", "product-ui"],
    ["Website Design", "product-ui"],
    ["Custom Request", "other"],
  ])("maps %s to %s", (label, expected) => {
    expect(resolveDesignFormat(label)).toBe(expected);
  });

  /* The chat path invents its own labels and users type freely, so matching is
     by meaning rather than equality. */
  it.each([
    ["instagram carousel (5 slides)", "carousel"],
    ["IG Story", "social-post"],
    ["YouTube thumbnail", "thumbnail"],
    ["A4 flyer for the event", "flyer"],
    ["web banner 1200x300", "banner"],
  ])("reads %s as %s", (label, expected) => {
    expect(resolveDesignFormat(label)).toBe(expected);
  });

  /* An unknown label must not pick a wrong playbook — "other" carries the
     generic rules rather than pretending to recognise it. */
  it.each([null, undefined, "", "   ", "something nobody has thought of"])(
    "falls back to other for %s",
    (label) => {
      expect(resolveDesignFormat(label)).toBe("other");
    },
  );

  it("resolves every option the request form offers", () => {
    for (const option of DESIGN_TYPE_OPTIONS) {
      expect(DESIGN_FORMATS).toContain(resolveDesignFormat(option));
    }
  });
});

describe("formatRules", () => {
  it("gives every format a rule", () => {
    for (const format of DESIGN_FORMATS) {
      expect(formatRules(format).guidance).toBeTruthy();
    }
  });

  /* A thumbnail is read at a fraction of the size of a poster, so the copy
     budget is the thing that most needs to differ per format. */
  it("budgets less headline for a thumbnail than for a poster", () => {
    expect(formatRules("thumbnail").headlineWords).toBeLessThan(
      formatRules("poster").headlineWords,
    );
  });

  it("marks the carousel as multi-page and a flyer as single", () => {
    expect(formatRules("carousel").multiPage).toBe(true);
    expect(formatRules("flyer").multiPage).toBe(false);
  });

  /* Honest about the renderer: the composite path draws one still image, so a
     motion or packaging request cannot be generated today. The pipeline must
     be able to say so rather than silently producing a flat poster. */
  it("knows which formats the renderer cannot produce", () => {
    expect(formatRules("motion").generatable).toBe(false);
    expect(formatRules("print-collateral").generatable).toBe(false);
    expect(formatRules("social-post").generatable).toBe(true);
    expect(formatRules("flyer").generatable).toBe(true);
  });
});

/* KOOS-AI-001. The brief generator used to be told "Instagram feed posts and
   carousel slides default to 1080x1350 portrait unless the user asks
   otherwise" — a deterministic fact asked of a model on every brief. The
   default now comes from the format, and every one it offers is a canvas the
   renderer can actually produce (src/lib/design/canvas.ts). */
describe("defaultDimensions", () => {
  const CANVASES = ["1080x1080", "1080x1350", "1080x1920", "1344x756"];

  it("offers a producible canvas for every format the renderer can render", () => {
    for (const format of DESIGN_FORMATS) {
      const dimensions = formatRules(format).defaultDimensions;
      if (!formatRules(format).generatable) continue;
      expect(CANVASES).toContain(dimensions);
    }
  });

  /* A dieline, a deck master or a motion piece has no single right pixel size,
     and the default exists to give the renderer a canvas — so for a format it
     cannot render, asserting one would be inventing a specification. */
  it("offers none for a format the renderer cannot produce", () => {
    for (const format of DESIGN_FORMATS) {
      if (formatRules(format).generatable) continue;
      expect(formatRules(format).defaultDimensions).toBe("");
    }
  });

  it("puts a thumbnail and a banner in landscape and a social post in portrait", () => {
    expect(formatRules("thumbnail").defaultDimensions).toBe("1344x756");
    expect(formatRules("banner").defaultDimensions).toBe("1344x756");
    expect(formatRules("social-post").defaultDimensions).toBe("1080x1350");
  });
});

/* KOOS-AI-002: with FEATURE_MULTI_FRAME on, a deck is built as a set of 16:9
   slides; off, the format reads exactly as it always has. */
describe("presentation with sets of frames", () => {
  it("is generatable at 16:9 only with the flag on", () => {
    expect(formatRules("presentation", {}).generatable).toBe(false);
    expect(formatRules("presentation", {}).defaultDimensions).toBe("");
    const on = formatRules("presentation", { FEATURE_MULTI_FRAME: "1" });
    expect(on.generatable).toBe(true);
    expect(on.multiPage).toBe(true);
    expect(on.defaultDimensions).toBe("1344x756");
  });

  it("tells the still pipeline a still is the clip's cover, never the clip", () => {
    const on = formatRules("motion", { FEATURE_KO_VIDEO: "1" });
    expect(on.guidance).toMatch(/still design .* cover frame/);
    expect(on.guidance).toMatch(/never calls it a video or promises motion/);
  });

  it("changes no other format", () => {
    for (const format of DESIGN_FORMATS) {
      if (format === "presentation") continue;
      expect(formatRules(format, { FEATURE_MULTI_FRAME: "1" })).toEqual(
        formatRules(format, {}),
      );
    }
  });
});

/* KO video (PR 2): with FEATURE_KO_VIDEO on, a motion brief is made as a
   product clip; off, the format reads exactly as it always has. */
describe("motion with KO video", () => {
  it("is generatable only with the flag on", () => {
    expect(formatRules("motion", {}).generatable).toBe(false);
    expect(formatRules("motion", { FEATURE_KO_VIDEO: "0" }).generatable).toBe(
      false,
    );
    const on = formatRules("motion", { FEATURE_KO_VIDEO: "1" });
    expect(on.generatable).toBe(true);
    expect(on.multiPage).toBe(false);
    expect(on.defaultDimensions).toBe("1080x1920");
    expect(on.headlineWords).toBe(6);
  });

  it("tells the still pipeline a still is the clip's cover, never the clip", () => {
    const on = formatRules("motion", { FEATURE_KO_VIDEO: "1" });
    expect(on.guidance).toMatch(/still design .* cover frame/);
    expect(on.guidance).toMatch(/never calls it a video or promises motion/);
  });

  it("changes no other format", () => {
    for (const format of DESIGN_FORMATS) {
      if (format === "motion") continue;
      expect(formatRules(format, { FEATURE_KO_VIDEO: "1" })).toEqual(
        formatRules(format, {}),
      );
    }
  });
});
