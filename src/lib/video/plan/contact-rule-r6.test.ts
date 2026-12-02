import { describe, expect, it } from "vitest";
import type { DesignContext } from "@/lib/design/context";
import { directionsContext } from "@/lib/jobs/directions/fixtures";
import {
  OVERLAY_TIMINGS,
  type VideoAspect,
  type VideoPlan,
} from "@/lib/video/contract";
import { contactHitsIn, foldWord, stripContacts } from "./copy-guard";
import { planVideo, type VideoPlanAsk } from "./plan";
import type { VideoPlanAnswer } from "./prompt";
import { fitByChars } from "./testing";
import {
  asksForDrawnText,
  finalizeVideoPlan,
  VIDEO_NEGATIVE_BASE,
  videoPlanRules,
} from "./validate";

/*
 * Round 6: the round-5 critic's guard probes (M10, M11, L9, L10) as
 * regression tests. B7 and B8 (the brief's contact chosen by code, and its
 * fit on V2-a's end card) are gone with Addendum F: the end card's contact
 * is the owner's, tested in owner-contact.test.ts.
 */

const ZOBO_BRIEF =
  "Our chilled zobo is back. Order on WhatsApp 0803 555 0142. Instagram @zoborepublic";

function context(over: Record<string, unknown> = {}): DesignContext {
  return directionsContext({
    brand: { id: "b", name: "Zobo Republic", logoUrl: null },
    brandSummary: {
      name: "Zobo Republic",
      overview: "Hibiscus drinks",
      primaryGoal: "Grow sales",
      websiteUrl: "https://www.zoborepublic.ng",
    },
    title: null,
    briefText: ZOBO_BRIEF,
    ...over,
  }) as DesignContext;
}

function plan(over: Partial<VideoPlan> = {}): VideoPlan {
  return {
    motionPrompt:
      "A slow push-in on a chilled bottle of deep red hibiscus drink on a sunlit table.",
    negativePrompt: VIDEO_NEGATIVE_BASE,
    headline: "Chilled zobo is back",
    cta: "Order now",
    overlays: OVERLAY_TIMINGS,
    ...over,
  };
}

function answer(over: Partial<VideoPlanAnswer> = {}): VideoPlanAnswer {
  return {
    offering: { kind: "product", phrase: "chilled zobo" },
    facts: [],
    motionPrompt:
      "A slow push-in on a chilled bottle of deep red hibiscus drink on a sunlit table.",
    negativePrompt: "",
    headline: "Chilled zobo is back",
    cta: "Order now",
    ...over,
  };
}

/* A model that writes the same answer on both calls: the worst case, where
   the repair changes nothing. */
async function planWith(
  over: Partial<VideoPlanAnswer>,
  {
    aspect = "9:16",
    ctx = {},
  }: { aspect?: VideoAspect; ctx?: Record<string, unknown> } = {},
) {
  const ask: VideoPlanAsk = async () => answer(over);
  return planVideo(
    {
      context: context(ctx),
      aspect,
      durationS: 8,
      image: null,
      endCardContact: "WhatsApp 0803 555 0142",
    },
    { ask, fit: fitByChars() },
  );
}

/* ----------------------------------------------------------------- M10 */

/* Contact-like copy the round-5 guard let through, and its neighbours. */
const M10_LINES: [string, string][] = [
  ["X: zobolagos", "r4 B5 X label"],
  ["Snap: zobolagos", "r4 B5 Snap label"],
  ["Follow zobolagos on Snap", "r4 B6 order, snap"],
  ["Find zobolagos on X", "r4 B6 order, X"],
  ["Find zobolagos on Messenger", "messenger"],
  ["Message us on Messenger", "messenger"],
  ["Order: zobolagos on Signal", "signal"],
  ["Shop zobolagos on Jumia", "jumia"],
  ["Shop us on Konga", "konga"],
  ["Order zobolagos on Chowdeck", "chowdeck"],
  ["Order on Glovo: zobolagos", "glovo"],
  ["Order on Selar: zobolagos", "selar"],
  ["Find zobolagos on Pinterest", "pinterest"],
  ["Find zobolagos on Etsy", "etsy"],
  ["Shop zobolagos on Amazon", "amazon"],
  ["Search zobolagos on Google", "google"],
  ["Find us on Google Maps", "google maps"],
  ["Order ٠٨٠٩١١١٢٢٢٢", "Arabic-Indic digits"],
  ["Order ۰۸۰۳۵۵۵۰۱۴۲", "Extended Arabic-Indic digits"],
  ["Order ०८०९१११२२२२", "Devanagari digits"],
  ["Order: O8O9 111 2222", "letter O for zero"],
  ["Call l8OO 555 0142", "l and O"],
  ["Chilled zobo: link in our bio", "link in our bio"],
  ["Link in the bio", "link in the bio"],
  ["Order on Watsapp", "a common spelling"],
  ["Order on Whatsap", "another"],
  ["Order on Whatapp", "another"],
  ["Order at zobo[.]ng", "bracketed literal dot"],
  ["Order at zobo(.)ng", "bracketed literal dot"],
  ["Chilled zobo at zobo，ng", "fullwidth comma"],
  ["Order at zobolagos dot in", "spelled dot, English ending, line end"],
  ["Order at zobo.c0m", "leet ending"],
  ["zobolagos at gmail", "a mailbox host"],
  ["zobolagos at yahoo", "a mailbox host by context"],
  ["Email zobolagos", "email by itself"],
  ["E-mail zobo sales", "e-mail by itself"],
  ["Find zobolagos on ɪnstagram", "Latin small capital I"],
  ["Follow ꜱnapchat", "small capital S"],
  ["Order on whats+app", "plus joiner"],
  ["Order on whats‐app", "U+2010 hyphen"],
  ["Order on whats‑app", "U+2011 hyphen"],
  ["Order on whats~app", "tilde joiner"],
  ["Order on whats|app", "bar joiner"],
  ["Follow inst\u{E0020}agram", "a tag character inside"],
  ["Order: zobolagos 🅘🅖", "negative circled letters"],
  ["Follow zobolagos 🅸🅶", "negative squared letters"],
  ["Follow zobolagos on T.T", "spelled initials"],
  ["Watch on YT", "yt"],
  ["Join us on TG", "tg"],
  ["Order on W.A", "W.A initials"],
  ["Order on wa.me", "wa.me"],
  ["Ring us today", "ring us"],
  ["Give us a call", "a call at the end"],
  ["Follow us on іnstagram", "Cyrillic і (r5 brief)"],
  ["Follow instagrаm", "Cyrillic а"],
  ["Like us on facebооk", "Cyrillic о"],
  ["Insta‍gram zobolagos", "zero-width joiner"],
  ["Order at zobo dot ng", "zobo dot ng"],
  ["zero eight zero three five five five zero one four two", "spelled digits"],
];

describe("contactHitsIn closes the round-5 recall tail (r5 M10)", () => {
  it.each(M10_LINES)("catches %s (%s)", (line) => {
    expect(contactHitsIn(line)).not.toEqual([]);
  });

  it("folds every script's digits", () => {
    expect(foldWord("٠٨٠٩")).toBe("0809");
    expect(foldWord("०८०९")).toBe("0809");
    expect(foldWord("۰۸۰۳")).toBe("0803");
    expect(foldWord("𝟎𝟖𝟎𝟑")).toBe("0803");
  });

  it("folds small capitals and enclosed letters", () => {
    expect(foldWord("ɪɴsᴛᴀɢʀᴀᴍ")).toBe("instagram");
    expect(foldWord("🅘🅖")).toBe("ig");
    expect(foldWord("🅸🅶")).toBe("ig");
  });

  it.each(M10_LINES)(
    "ships %s, as the CTA, stripped and never refused",
    async (bad) => {
      const r = await planWith({ cta: bad });
      expect(r.problems).toEqual([]);
      expect(contactHitsIn(r.plan.cta)).toEqual([]);
      expect(r.plan.cta.toLowerCase()).not.toMatch(/zobolagos|0809|2222/);
    },
  );

  it.each(M10_LINES)(
    "ships %s, as the headline, stripped and never refused",
    async (bad) => {
      const r = await planWith({ headline: bad });
      expect(r.problems).toEqual([]);
      expect(contactHitsIn(r.plan.headline)).toEqual([]);
      expect(r.plan.headline.toLowerCase()).not.toMatch(/zobolagos|0809|2222/);
    },
  );
});

/* ----------------------------------------------------------------- M11 */

/* Buyer copy round 5 stripped. Garments and phone accessories are H20 eval
   categories. */
const M11_LINES = [
  "Fine threads, fair price",
  "Threads of gold",
  "Threads by Amaka",
  "Last call for zobo",
  "Call it a treat",
  "Insta-ready glow",
  "Insta-worthy jollof",
  "20000mAh in your pocket",
  "10000mAh, all day",
  "Two 20000 mAh packs",
  "Back Dec 25 2026",
  "Ẹ wá ra zobo",
  "E wa ra zobo tutu",
  "Big flavour on X-mas day",
  "Snap it, sip it",
  "Messenger bags for Lagos",
  "Gold ring, made to last",
  "Ring light for creators",
  "Phone cases for every model",
  "Signal red lip tint",
  "Polka dot in red",
  "Open 8.00 - 22.00 daily",
  "Calling all zobo lovers",
  "Salt and pepper chips",
  "Oil for every hair type",
];

describe("the guard leaves buyer copy alone (r5 M11)", () => {
  it.each(M11_LINES)("passes %s", (line) => {
    expect(contactHitsIn(line)).toEqual([]);
  });

  it.each(M11_LINES)("ships %s as the headline unchanged", async (line) => {
    const r = await planWith({ headline: line });
    expect(r.plan.headline).toBe(line);
  });
});

/* ----------------------------------------------------------------- L10 */

describe("a contact only the second check sees is stripped (r5 L10)", () => {
  it("strips the model's copy instead of refusing with the owner's copy", () => {
    const rules = videoPlanRules(context(), 8, "9:16");
    const final = finalizeVideoPlan(
      plan({ headline: "Follow zobolagos on TikTok", cta: "IG: zobolagos" }),
      rules,
      { offering: "chilled zobo", brandName: "Zobo Republic" },
    );
    expect(final.problems).toEqual([]);
    expect(final.plan.headline).toBe("chilled zobo");
    expect(final.plan.cta).toBe("Order now");
  });
});

describe("stripContacts keeps the action beside a cut handle", () => {
  it.each([
    ["Order: IG | zobolagos", "Order"],
    ["Order now (zobolagos on IG)", "Order now"],
    ["Order now or zobolagos.ng", "Order now"],
    ["Find zobolagos on Messenger", ""],
  ])("%s", (line, kept) => {
    expect(stripContacts(line)).toBe(kept);
  });
});

/* ------------------------------------------------------------------ L9 */

describe("asksForDrawnText reads a negated list to its end (r5 L9)", () => {
  it.each([
    "Keep the frame clear of text, captions and watermarks while the camera orbits",
    "No text, captions or logos while the light sweeps the bottle",
    "Avoid text, captions and watermarks as the camera pushes in",
  ])("lets %s through", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(false);
  });

  it.each([
    "No text, captions or logos while a caption reading SALE appears",
    "Keep the frame clear of text, captions and watermarks, then add the words FRESH ZOBO",
  ])("still catches the request after the list in %s", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(true);
  });
});
