import { describe, expect, it } from "vitest";
import type { DesignContext } from "@/lib/design/context";
import { directionsContext } from "@/lib/jobs/directions/fixtures";
import {
  OVERLAY_TIMINGS,
  VIDEO_LIMITS,
  type VideoPlan,
} from "@/lib/video/contract";
import {
  actionsIn,
  asksForDrawnText,
  inventedContacts,
  normalizeVideoPlan,
  overlayWindowsFor,
  VIDEO_NEGATIVE_BASE,
  validateVideoPlan,
  videoPlanRules,
  withNegativeBase,
} from "./validate";

const BRIEF =
  "Our chilled zobo is back for the dry season. ₦1,500 a bottle. Order on WhatsApp 0803 555 0142. Audience: students in Yaba and Surulere.";

function context(over: Record<string, unknown> = {}): DesignContext {
  return directionsContext({
    brand: { id: "b", name: "Zobo Republic", logoUrl: null },
    brandSummary: {
      name: "Zobo Republic",
      overview: "Hibiscus drinks made in Yaba, Lagos",
      primaryGoal: "Grow weekday sales across Yaba",
    },
    title: "Zobo is back",
    briefText: BRIEF,
    ...over,
  }) as DesignContext;
}

function plan(over: Partial<VideoPlan> = {}): VideoPlan {
  return {
    motionPrompt:
      "A slow push-in on a chilled glass bottle of deep red hibiscus drink on a sunlit wooden table, condensation running down the glass, with no text anywhere in the frame.",
    negativePrompt: VIDEO_NEGATIVE_BASE,
    headline: "Chilled zobo is back",
    cta: "Order now",
    overlays: OVERLAY_TIMINGS,
    ...over,
  };
}

const rules = (over: Record<string, unknown> = {}) =>
  videoPlanRules(context(over), VIDEO_LIMITS.productDurationS, "9:16");

const rulesBroken = (p: VideoPlan, over: Record<string, unknown> = {}) =>
  validateVideoPlan(p, rules(over)).map((problem) => problem.rule);

describe("validateVideoPlan", () => {
  it("passes a plan that keeps every rule", () => {
    expect(validateVideoPlan(plan(), rules())).toEqual([]);
  });

  it("refuses an empty line", () => {
    expect(rulesBroken(plan({ headline: " ", cta: "" }))).toEqual([
      "empty",
      "empty",
    ]);
  });

  describe("copy-length", () => {
    it("holds the headline to the lower-third's characters and words", () => {
      expect(
        rulesBroken(plan({ headline: "Chilled zobo is back for the season" })),
      ).toEqual(["copy-length"]);
      expect(
        rulesBroken(
          plan({
            headline: "Zobo".padEnd(VIDEO_LIMITS.headlineChars + 1, "o"),
          }),
        ),
      ).toEqual(["copy-length"]);
    });

    it("holds the CTA and both prompts to their limits", () => {
      expect(
        rulesBroken(plan({ cta: "Order yours from us today, ok" })),
      ).toEqual(["copy-length"]);
      expect(
        rulesBroken(
          plan({
            motionPrompt: `${plan().motionPrompt} ${"slow orbit ".repeat(120)}`,
          }),
        ),
      ).toContain("copy-length");
    });
  });

  describe("timing", () => {
    it("refuses a window past the clip's end", () => {
      expect(
        rulesBroken(
          plan({
            overlays: {
              ...OVERLAY_TIMINGS,
              "end-card": { startS: 6, endS: 9, fadeInS: 0.5, fadeOutS: 0 },
            },
          }),
        ),
      ).toContain("timing");
    });

    it("refuses fades longer than their window", () => {
      expect(
        rulesBroken(
          plan({
            overlays: {
              ...OVERLAY_TIMINGS,
              headline: { startS: 0, endS: 1, fadeInS: 0.6, fadeOutS: 0.6 },
            },
          }),
        ),
      ).toEqual(["timing"]);
    });

    it("refuses a headline still up when the end card arrives", () => {
      expect(
        rulesBroken(
          plan({
            overlays: {
              ...OVERLAY_TIMINGS,
              headline: { startS: 0, endS: 6.5, fadeInS: 0.3, fadeOutS: 0.4 },
            },
          }),
        ),
      ).toEqual(["timing"]);
    });

    it("refuses an end card that stops before the last frame", () => {
      expect(
        rulesBroken(
          plan({
            overlays: {
              ...OVERLAY_TIMINGS,
              "end-card": { startS: 5, endS: 7, fadeInS: 0.5, fadeOutS: 0 },
            },
          }),
        ),
      ).toEqual(["timing"]);
    });

    it("refuses a window that is not a number", () => {
      expect(
        rulesBroken(
          plan({
            overlays: {
              ...OVERLAY_TIMINGS,
              logo: { startS: Number.NaN, endS: 6, fadeInS: 0, fadeOutS: 0 },
            },
          }),
        ),
      ).toEqual(["timing"]);
    });
  });

  describe("cta-action", () => {
    it("requires the action the brief asks for", () => {
      expect(rulesBroken(plan({ cta: "Shop now" }))).toEqual(["cta-action"]);
      expect(rulesBroken(plan({ cta: "Order yours today" }))).toEqual([]);
      expect(rulesBroken(plan({ cta: "Pre-order yours" }))).toEqual([]);
    });

    it("never asks the CTA to name a channel action the model may not write", () => {
      const whatsappOnly = {
        briefText: "Chilled zobo is back. WhatsApp 0803 555 0142.",
      };
      expect(rulesBroken(plan({ cta: "Shop now" }), whatsappOnly)).toEqual([]);
      expect(rulesBroken(plan({ cta: "Zobo for you" }), whatsappOnly)).toEqual([
        "cta-action",
      ]);
    });

    it("still needs the brief's own verb when it names one beside a channel", () => {
      expect(rulesBroken(plan({ cta: "Message us" }))).toEqual(["cta-action"]);
    });

    it("allows a plain invitation when the brief asks for no action", () => {
      const none = { briefText: "Chilled zobo is back.", title: null };
      expect(rulesBroken(plan({ cta: "Shop now" }), none)).toEqual([]);
      expect(rulesBroken(plan({ cta: "Ask about stock" }), none)).toEqual([
        "cta-action",
      ]);
    });
  });

  describe("invented-fact", () => {
    it("refuses a price the brief never states", () => {
      expect(rulesBroken(plan({ headline: "Zobo now ₦999" }))).toContain(
        "invented-fact",
      );
    });

    it("lets the brief's own price through", () => {
      expect(rulesBroken(plan({ headline: "Chilled zobo, ₦1,500" }))).toEqual(
        [],
      );
    });

    it("refuses a date and a discount nobody offered", () => {
      expect(
        rulesBroken(plan({ headline: "Zobo is back 15 November" })),
      ).toContain("invented-fact");
      expect(rulesBroken(plan({ headline: "20% off chilled zobo" }))).toContain(
        "invented-fact",
      );
    });

    describe("the model writes no contact (round-1 B2, now by rule)", () => {
      it.each([
        ["cta", "WhatsApp 0809 111 2222"],
        ["headline", "Call 0809 111 2222"],
        ["cta", "Order: 0809 111 2222"],
        ["cta", "Order at zoborepublic.ng"],
        ["cta", "Order at www.zoborepublic.com/shop"],
        ["cta", "Order @zoborepublic"],
        ["headline", "DM @zobo.republic today"],
      ] as const)("refuses the invented %s %s", (field, line) => {
        const problems = validateVideoPlan(plan({ [field]: line }), rules());
        expect(problems).toContainEqual(
          expect.objectContaining({ field, rule: "invented-fact" }),
        );
      });

      it.each([
        "WhatsApp 0803 555 0142",
        "WhatsApp 08035550142",
        "WhatsApp +234 803 555 0142",
        "WhatsApp (0803) 555-0142",
        "Order on WhatsApp",
      ])("refuses even the brief's own contact written as %s", (cta) => {
        const problems = validateVideoPlan(plan({ cta }), rules());
        expect(problems).toContainEqual(
          expect.objectContaining({ field: "cta", rule: "invented-fact" }),
        );
        expect(problems.map((p) => p.detail).join(" ")).toMatch(
          /The end card adds the owner's own contact/,
        );
      });

      it("never takes the brief's own number for the end card (Addendum F)", () => {
        expect(rules().contact).toBeNull();
      });

      it("refuses the brand's own website and handle written by the model", () => {
        const own = {
          brandSummary: {
            name: "Zobo Republic",
            overview: "Hibiscus drinks. Instagram: zoborepublic",
            websiteUrl: "https://www.zoborepublic.ng",
          },
        };
        expect(
          rulesBroken(plan({ cta: "Order at zoborepublic.ng" }), own),
        ).toContain("invented-fact");
        expect(
          rulesBroken(plan({ cta: "Order @zoborepublic" }), own),
        ).toContain("invented-fact");
      });

      it("does not read a price, a time or a short count as a contact", () => {
        expect(
          rulesBroken(plan({ headline: "Zobo, ₦1,500 a bottle" })),
        ).toEqual([]);
      });

      it("refuses an invented number on a brief with no contact at all", () => {
        expect(
          rulesBroken(plan({ cta: "Call 0803 555 0142" }), {
            briefText: "Our chilled zobo is back.",
            title: "Zobo",
          }),
        ).toContain("invented-fact");
      });
    });

    it("refuses a commercial term the brief never gives", () => {
      expect(
        rulesBroken(plan({ cta: "Order on WhatsApp, free delivery" })),
      ).toEqual(expect.arrayContaining(["invented-fact"]));
    });
  });

  describe("owner-note", () => {
    it("refuses a line opening on a note to the designer", () => {
      expect(
        rulesBroken(plan({ headline: "Audience: Yaba students" })),
      ).toEqual(["owner-note"]);
    });

    it("refuses a line that repeats the brief's note to the designer", () => {
      expect(
        rulesBroken(plan({ headline: "Students in Yaba and Surulere" })),
      ).toEqual(["owner-note"]);
    });

    it("refuses copy addressed to the owner", () => {
      expect(
        rulesBroken(plan({ headline: "Your customers will love it" })),
      ).toEqual(["owner-note"]);
    });

    it.each([
      "Use brand colours here",
      "Place the logo top left",
      "Add a product photo",
    ])("refuses the layout instruction %s (round-1 L1)", (headline) => {
      expect(rulesBroken(plan({ headline }))).toContain("owner-note");
    });

    it.each([
      "Add your logo here",
      "Use a warm colour palette",
      "Please use brand colours",
    ])("refuses the layout instruction %s (round-2)", (headline) => {
      expect(rulesBroken(plan({ headline }))).toContain("owner-note");
    });

    it.each([
      "Keep cool, order today",
      "Make every sip count",
      /* Round-2 M2: buyer copy that opens on a layout verb. */
      "Add colour to your day",
      "Add a splash of colour",
      "Make it a zobo day",
      "Keep it cold, keep it zobo",
    ])("lets buyer copy %s through", (headline) => {
      expect(rulesBroken(plan({ headline }))).not.toContain("owner-note");
    });

    it("refuses the brand's own goal as copy", () => {
      expect(rulesBroken(plan({ headline: "Grow weekday sales" }))).toContain(
        "owner-note",
      );
    });
  });

  describe("drawn-text", () => {
    it("refuses a motion prompt that asks the model to draw words", () => {
      expect(
        rulesBroken(
          plan({
            motionPrompt:
              "Slow push-in on the bottle as the words ZOBO IS BACK appear beside it.",
          }),
        ),
      ).toEqual(["drawn-text"]);
    });

    it("names the failing field so the repair knows what to change", () => {
      const [problem] = validateVideoPlan(
        plan({
          motionPrompt: "Orbit the bottle, add the brand logo at the end.",
        }),
        rules(),
      );
      expect(problem).toMatchObject({
        field: "motionPrompt",
        rule: "drawn-text",
      });
    });
  });
});

describe("asksForDrawnText", () => {
  it.each([
    "Show the text 'Order now' over the bottle",
    "A caption reading Fresh Zobo appears",
    'The bottle with "ZOBO" written on the wall',
    "Reveal the logo at the end",
    "Add on-screen subtitles",
    "Bold typography sweeps across the frame",
    /* Round-1 critic probes (probe-plan.log). */
    "A neon sign spelling GLOW flickers behind the bottle",
    "The words 'Fresh Daily' float above the bottle",
    "A banner unfurls reading SALE behind the product",
    "Chalkboard behind shows the menu prices",
    "Bold letters spell ZOBO across the screen",
    "End on a title card with the brand name",
    "A logo appears in the top corner",
    "Place the brand logo in the corner of the frame",
    /* Round-2 critic probes (V3-r2/probes.log). */
    "A hand writes zobo in the condensation on the glass",
    "The words Fresh Daily appear without delay",
    "A poster on the wall behind the bottle",
    "The logo appears without warning",
    "A chalkboard leans against the wall",
    "The bottle's logo appears in the corner",
    "End on the logo",
    "The clip ends with the brand logo",
  ])("catches %s", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(true);
  });

  it.each([
    "Slow push-in with no text anywhere in the frame",
    "Keep the bottle's printed label exactly as in the photo",
    "Orbit the jar, never show a logo or watermark",
    "Gentle steam rises from the plate in warm light",
    /* The product's own print, filmed as it is (round-1 M1: these were
       refused, then blamed on the owner's brief). */
    "The camera reveals the logo printed on the bottle",
    "Keep the bottle's own label sharp and unchanged",
    "Condensation runs past the label as the bottle turns",
    "Slow orbit showing the jar's label from the side",
    "No text, no captions; slow orbit around the bottle",
    /* Round-2 critic probes: the product's own print, filmed. */
    "The bottle's own label reads ZOBO, kept sharp",
    "The camera ends on the bottle's logo, held steady",
    "Slow orbit; the label faces the camera at the end",
    "Its label catches the light at the end",
    "Never let any text appear over the shot",
    "A clean, writing-free frame around the jar",
    "Slow push-in on the bottle on a wooden table",
    "Condensation drips down the bottle as light sweeps across",
  ])("lets %s through", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(false);
  });
});

describe("actionsIn", () => {
  it("reads the actions a brief asks for", () => {
    expect(actionsIn("Order on WhatsApp 0803 555 0142")).toEqual([
      "order",
      "whatsapp",
    ]);
    expect(actionsIn("Book your table, or call us")).toEqual(["book", "call"]);
    expect(actionsIn("Sign up at the door")).toEqual(["register"]);
    expect(actionsIn("Chilled zobo is back")).toEqual([]);
  });

  it("does not read an action inside another word", () => {
    expect(actionsIn("A bookshelf, a recall notice")).toEqual([]);
  });
});

describe("normalizeVideoPlan", () => {
  it("tidies whitespace, drops a full stop and sets the windows in code", () => {
    const normalized = normalizeVideoPlan(
      {
        motionPrompt: "  slow   push-in \n on the jar ",
        negativePrompt: "blur",
        headline: "Shea butter, whipped.",
        cta: "Order on WhatsApp.",
      },
      8,
    );
    expect(normalized.motionPrompt).toBe("slow push-in on the jar");
    expect(normalized.headline).toBe("Shea butter, whipped");
    expect(normalized.cta).toBe("Order on WhatsApp");
    expect(normalized.overlays).toEqual(OVERLAY_TIMINGS);
    expect(normalized.negativePrompt.startsWith(VIDEO_NEGATIVE_BASE)).toBe(
      true,
    );
    expect(normalized.negativePrompt.endsWith("blur")).toBe(true);
  });
});

describe("withNegativeBase", () => {
  it("always names text, logos and watermarks, whatever the model wrote", () => {
    for (const negative of ["", "blur, grain", "logos, LOGOS, text"]) {
      const out = withNegativeBase(negative);
      expect(out).toContain("on-screen text");
      expect(out).toContain("logos");
      expect(out).toContain("watermarks");
      expect(out.length).toBeLessThanOrEqual(VIDEO_LIMITS.negativePromptChars);
    }
  });

  it("drops repeats and cuts at a comma to fit", () => {
    const long = withNegativeBase(
      Array.from({ length: 80 }, (_, i) => `thing ${i}`).join(", "),
    );
    expect(long.length).toBeLessThanOrEqual(VIDEO_LIMITS.negativePromptChars);
    expect(long.endsWith(",")).toBe(false);
    expect(withNegativeBase("watermarks").match(/watermarks/g)).toHaveLength(1);
  });
});

describe("overlayWindowsFor", () => {
  it("is the contract's timings for the 8-second clip", () => {
    expect(overlayWindowsFor(8)).toBe(OVERLAY_TIMINGS);
  });

  it("holds the end card to the last two seconds of another length", () => {
    const windows = overlayWindowsFor(6);
    expect(windows["end-card"]).toMatchObject({ startS: 4, endS: 6 });
    expect(windows.logo.endS).toBe(4);
    expect(
      validateVideoPlan(
        plan({ overlays: windows }),
        videoPlanRules(context(), 6),
      ),
    ).toEqual([]);
  });
});

describe("inventedContacts (round-2 B2-residual)", () => {
  const SOURCE =
    "Our chilled zobo is back. Order on WhatsApp +234 803 555 0142. Instagram instagram.com/zoborepublic. Email zobo.orders@gmail.com";

  it.each([
    ["DM @zobo", "a handle that is only a word of the brief"],
    ["DM @chilled", "another word of the brief"],
    ["Email sales@gmail.com", "another mailbox on the brief's mail host"],
    ["Email hello@zoborepublic.ng", "a mailbox the brief never gives"],
    ["Follow instagram.com/otherbrand", "another account on a social host"],
    ["Follow tiktok.com/@zoborepublic", "a platform the brief never names"],
    ["Call 0809 111 2222", "an invented number"],
    ["Chat on wa.me/2348091112222", "an invented number as a link"],
    ["Order at zobo-republic.com", "an invented domain"],
    ["Order at gmail.com", "the mail host as a web address"],
  ])("flags %s (%s)", (line) => {
    expect(inventedContacts(line, SOURCE)).not.toEqual([]);
  });

  it.each([
    ["WhatsApp 0803 555 0142", "the brief's number, national form"],
    ["WhatsApp 08035550142", "the brief's number, no spaces"],
    ["Chat on wa.me/2348035550142", "the brief's number as a link"],
    ["Email zobo.orders@gmail.com", "the brief's own email"],
    ["Order @zoborepublic", "the handle in the brief's Instagram link"],
    ["Follow instagram.com/zoborepublic", "the brief's own link"],
    ["Zobo, ₦1,500 a bottle", "a price"],
    ["Open 9am to 5pm", "hours"],
    ["Fresh.Cold.Yours.", "a punctuated slogan"],
    ["Hot.Cold.Go", "a title-case slogan on a country code"],
    ["Back for 2026", "a year"],
  ])("allows %s (%s)", (line) => {
    expect(inventedContacts(line, SOURCE)).toEqual([]);
  });

  it("takes a bare handle only where the source labels it", () => {
    const labelled = "Hibiscus drinks. IG: zoborepublic. TikTok - zobo.ng";
    expect(inventedContacts("DM @zoborepublic", labelled)).toEqual([]);
    expect(inventedContacts("Follow @zobo.ng", labelled)).toEqual([]);
    expect(
      inventedContacts("Follow instagram.com/zoborepublic", labelled),
    ).toEqual([]);
    expect(inventedContacts("DM @hibiscus", labelled)).toEqual(["@hibiscus"]);
  });

  it("keeps the brand's own site, paths included", () => {
    const site = "Order online at https://www.zoborepublic.ng";
    expect(inventedContacts("Order at zoborepublic.ng/shop", site)).toEqual([]);
    expect(inventedContacts("Order at Zoborepublic.ng", site)).toEqual([]);
  });
});

describe("inventedContacts (round-3 B4, B5, M6, L4, L5)", () => {
  const SOURCE =
    "Our chilled zobo is back. Order on WhatsApp +234 803 555 0142. Instagram instagram.com/zoborepublic. Email zobo.orders@gmail.com";
  const SITE =
    "Our chilled zobo is back. Order on WhatsApp +234 803 555 0142. Instagram @zoborepublic. Site https://www.zoborepublic.ng";

  it.each([
    ["ORDER AT ZOBOLAGOS.COM", SOURCE, "an invented domain in capitals (B4)"],
    ["Visit Zobo.Com", SOURCE, "an invented domain in title case (B4)"],
    ["Shop ZOBOREPUBLIC.NG", SOURCE, "a .ng site the sources never give (B4)"],
    ["ORDER AT ZOBOLAGOS.NET", SITE, "capitals on another generic ending"],
    ["Shop at Zobo.Shop", SITE, "title case on a shop ending"],
    ["Visit WWW.ZOBO.IN", SITE, "a www on an English-word ending"],
    ["zobo.in/shop", SITE, "a path on an English-word ending"],
    ["HTTPS://ZOBO.GO", SITE, "a scheme on an English-word ending"],
    [
      "Order at https://zobo.sale",
      SOURCE,
      "a scheme on an uncommon ending (M6)",
    ],
    ["Order at zobo.bar", SOURCE, "an uncommon ending, bare (M6)"],
    ["Order at shop.zobolagos.com", SITE, "a subdomain of an invented site"],
    ["IG: zobolagos", SOURCE, "a labelled handle the sources never give (B5)"],
    [
      "Instagram zobo_official",
      SOURCE,
      "a labelled handle ending the line (B5)",
    ],
    [
      "Follow us on TikTok: zobolagos",
      SOURCE,
      "a labelled handle on TikTok (B5)",
    ],
    ["INSTAGRAM: ZOBOLAGOS", SITE, "a labelled handle in capitals"],
    ["IG @zobolagos", SITE, "a labelled @handle"],
    ["Snapchat: zobo_ng", SITE, "a labelled handle on Snapchat"],
    ["X: zobolagos", SITE, "a labelled handle on X"],
    ["Snap: zobolagos", SITE, "an everyday platform word with a colon"],
    ["TikTok - zobolagos", SITE, "a handle after a spaced dash"],
    [
      "Follow us on TikTok @zoborepublic",
      SOURCE,
      "the Instagram handle on TikTok (L5)",
    ],
    ["Twitter: zoborepublic", SITE, "the Instagram handle on X"],
    ["Email ZOBO.SALES@GMAIL.COM", SOURCE, "an invented email in capitals"],
    ["Follow instagram.com/zoborepublic2", SOURCE, "a near-miss account"],
    ["Follow instagram.com/zoborepubli", SOURCE, "a prefix of the account"],
    ["DM @zoborepublic_ng", SOURCE, "a near-miss handle"],
    ["Call 0803 555 0143", SOURCE, "a number one digit off"],
    ["Call 0803-555-0199", SITE, "an invented number with hyphens"],
    ["CALL +234 (0)803 555 0199", SITE, "an invented number, international"],
    ["facebook.com/otherbrand", SITE, "another Facebook page"],
  ])("flags %s (%s)", (line, source) => {
    expect(inventedContacts(line, source)).not.toEqual([]);
  });

  it.each([
    [
      "ORDER AT ZOBOREPUBLIC.NG",
      "Order at zoborepublic.ng",
      "the site in capitals",
    ],
    [
      "Order at zoborepublic.ng",
      "ORDER AT ZOBOREPUBLIC.NG today",
      "the site the brief writes in capitals (B4)",
    ],
    ["ORDER AT ZOBOREPUBLIC.NG", SITE, "the brand site in capitals"],
    ["Shop.zoborepublic.ng", SITE, "a subdomain of the brand site"],
    ["Instagram @ZOBOREPUBLIC", SITE, "the handle in capitals"],
    ["IG: zoborepublic", SITE, "the handle, labelled"],
    [
      "Instagram @zoborepublic",
      "IG: zoborepublic",
      "the labelled handle with its @",
    ],
    [
      "Find us on Instagram @zoborepublic",
      SOURCE,
      "the handle from the Instagram link",
    ],
    ["DM @zoborepublic", SITE, "the handle, bare"],
    ["Email ZOBO.ORDERS@GMAIL.COM", SOURCE, "the email in capitals"],
    ["Hot.Cold.Go", SITE, "a slogan on an English-word ending"],
    ["Dive.In", SITE, "another"],
    ["Fresh.Cold.Yours.", SITE, "a punctuated slogan"],
    ["Cold.Fresh.Zobo.", SOURCE, "another"],
    ["Sizes 500 - 1000 ml", SOURCE, "a size range (L4)"],
    ["Open 8.00 - 22.00 daily", SOURCE, "hours with dots (L4)"],
    ["₦1,500 - ₦2,000", SITE, "a price range"],
    ["Ends 31.12", SOURCE, "a short date"],
    ["2 for ₦3,000", SOURCE, "a price"],
    ["Snap it, sip it", SITE, "a platform word used as a verb"],
    ["Find us on Instagram", SITE, "a platform with no handle"],
    [
      "Follow us on Instagram today",
      SITE,
      "a platform followed by a plain word",
    ],
    ["Snap pics.", SITE, "snap as a verb"],
    ["Threads of hibiscus", SITE, "threads as a noun"],
    ["Insta-ready zobo", SITE, "a hyphenated platform word"],
    ["Instagram worthy.", SITE, "a platform word and an adjective"],
  ])("allows %s (%s)", (line, source) => {
    expect(inventedContacts(line, source)).toEqual([]);
  });

  it("takes no handle from a platform word followed by more words (L5)", () => {
    const source =
      "Make an IG zobo promo for our hibiscus drink. Instagram @zoborepublic";
    expect(inventedContacts("DM @zobo", source)).toEqual(["@zobo"]);
    expect(inventedContacts("Make an IG zobo promo", SITE)).toEqual([]);
  });

  it("takes the account after a path prefix, not the prefix (L5)", () => {
    const youtube = "Watch us: youtube.com/c/zoborepublic";
    expect(inventedContacts("youtube.com/c/otherbrand", youtube)).not.toEqual(
      [],
    );
    expect(inventedContacts("youtube.com/@zoborepublic", youtube)).toEqual([]);
    const linkedin = "linkedin.com/company/zoborepublic";
    expect(
      inventedContacts("linkedin.com/company/otherco", linkedin),
    ).not.toEqual([]);
    expect(
      inventedContacts("linkedin.com/company/zoborepublic", linkedin),
    ).toEqual([]);
    const facebook = "facebook.com/profile.php?id=1001";
    expect(
      inventedContacts("facebook.com/profile.php?id=2002", facebook),
    ).not.toEqual([]);
    expect(
      inventedContacts("facebook.com/profile.php?id=1001", facebook),
    ).toEqual([]);
  });

  it("keeps a wa.me chat link the sources give, and no other (L5)", () => {
    const chat = "Chat with us: wa.me/message/ABC123";
    expect(inventedContacts("wa.me/message/ABC123", chat)).toEqual([]);
    expect(inventedContacts("wa.me/message/XYZ", chat)).not.toEqual([]);
  });

  it("lets a bare handle stand on a platform the sources name", () => {
    const source = "DM @zoborepublic to order. We post daily on Instagram.";
    expect(inventedContacts("Instagram @zoborepublic", source)).toEqual([]);
    expect(inventedContacts("TikTok @zoborepublic", source)).not.toEqual([]);
  });
});

describe("validateVideoPlan end to end (round 3)", () => {
  const zobo = {
    briefText:
      "Our chilled zobo is back. Order on WhatsApp 0803 555 0142. Instagram @zoborepublic",
    brandSummary: {
      name: "Zobo Republic",
      overview: "Hibiscus drinks",
      primaryGoal: "Grow sales",
      websiteUrl: "https://www.zoborepublic.ng",
    },
  };

  it.each([
    "ORDER AT ZOBOLAGOS.COM",
    "Order on IG: zobolagos",
    "Order: DM @zobo",
  ])("refuses the CTA %s as invented", (cta) => {
    expect(rulesBroken(plan({ cta }), zobo)).toContain("invented-fact");
  });

  it.each(["ORDER AT ZOBOREPUBLIC.NG", "Order at zoborepublic.ng/shop"])(
    "refuses the brand's own site written by the model as %s",
    (cta) => {
      expect(rulesBroken(plan({ cta }), zobo)).toContain("invented-fact");
    },
  );

  const tint = {
    briefText: "New lip tint in 6 shades. Order on WhatsApp 0803 555 0142.",
    brandSummary: {
      name: "Zobo Republic",
      overview: "Lip and cheek tints",
      primaryGoal: "Grow sales",
    },
  };

  it.each([
    "Add colour",
    "Add some colour",
    "Keep the colour",
    "Use our new palette",
    "Make the colour yours",
    "Keep the colour on the lips",
    "Add your photo to every order",
  ])("lets the cosmetics headline %s through (M2-residual)", (headline) => {
    expect(rulesBroken(plan({ headline }), tint)).not.toContain("owner-note");
  });

  it.each([
    "Use a photo of the product",
    "Make the logo bigger",
    "Replace with brand photo",
    "Add brand colours",
    "Put the logo top left",
    "Use colours here",
  ])("refuses the designer note %s (M2-residual)", (headline) => {
    expect(rulesBroken(plan({ headline }), tint)).toContain("owner-note");
  });
});

describe("asksForDrawnText (round-3 M1-residual)", () => {
  it.each([
    "Without a pause the word SALE appears beside the bottle",
    "With no cut, the words Fresh Daily float up",
    "With no camera shake the words Fresh Daily float up",
    "The bottle's label now says 50% OFF",
    "Its label reads NEW FLAVOUR in bold",
    "Big glowing letters spell zobo above the bottle",
    "A sticker saying SALE slaps onto the bottle",
    "The words fresh daily shimmer beside the bottle",
    "A handwritten note beside the jar says thank you",
    "Text: Fresh Daily",
    "Caption: Order now",
    "Without hesitation the letters ZOBO appear",
    "No shake; the title SUMMER SALE pops up",
    "The label now reads ZOBO",
    "The jar's label changes to NEW",
    "A sticky note on the jar reads hi",
    "The logo is drawn in the corner",
    "End with the logo in the centre",
    "Logo in the bottom right corner",
  ])("catches %s", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(true);
  });

  it.each([
    "The label is sharp at the end",
    "The camera settles with the logo in the centre of the frame",
    "The logo stays crisp in the corner of the label",
    "Hold on the label at the end of the shot",
    "The jar's label is never blurred",
    "Sunlight sweeps across the label",
    "The bottle turns until its logo faces us, then holds",
    "A slow dolly in, ending on the product",
    "Light reads across the glass as the bottle turns",
    "No text, no logos, no captions anywhere",
    "Without any lettering on screen",
    "The label stays in focus as the camera pushes in",
    "Camera holds on the logo printed on the jar",
    "The bottle stands in the centre of the frame",
    "Its label is turned toward the lens at the end",
    "Notes of hibiscus in the steam",
    "Keep the label sharp, avoid showing any text",
    "The lid sits in the corner of the frame",
    "Slow orbit until the logo faces the camera",
  ])("lets %s through", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(false);
  });
});
