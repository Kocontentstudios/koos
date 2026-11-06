import { describe, expect, it } from "vitest";
import type { DesignContext } from "@/lib/design/context";
import { directionsContext } from "@/lib/jobs/directions/fixtures";
import {
  OVERLAY_TIMINGS,
  type VideoAspect,
  type VideoPlan,
} from "@/lib/video/contract";
import { contactsIn } from "./contacts";
import { contactHitsIn, statedNumbersIn } from "./copy-guard";
import { planVideo, type VideoPlanAsk } from "./plan";
import type { VideoPlanAnswer } from "./prompt";
import { fitByChars } from "./testing";
import {
  fallbackCta,
  VIDEO_NEGATIVE_BASE,
  validateVideoPlan,
  videoPlanRules,
} from "./validate";

/*
 * Round 7 (Addendum F): the end card's contact is the owner's. Every brief
 * the round-6 critic used for B9 (a contact no buyer should be sent to) and
 * B10 (a real buyer sentence blanked) is here, run end to end: the CTA pill
 * is the model's action alone, whatever the brief says and whatever the
 * owner typed. The owner's contact goes on the end card's second line, from
 * the job (run.test.ts, "the end card's second line"), never into plan.cta
 * (owner-contact round 1, B11).
 */

function context(
  briefText: string,
  websiteUrl: string | null = "https://www.zoborepublic.ng",
): DesignContext {
  return directionsContext({
    brand: { id: "b", name: "Zobo Republic", logoUrl: null },
    brandSummary: {
      name: "Zobo Republic",
      overview: "Hibiscus drinks",
      primaryGoal: "Grow sales",
      websiteUrl,
    },
    title: null,
    briefText,
  }) as DesignContext;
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

/* A model that writes the brief's own verb as its CTA, the same on both
   calls. */
async function planFor(
  brief: string,
  endCardContact: string | null,
  { aspect = "9:16", cta }: { aspect?: VideoAspect; cta?: string } = {},
) {
  const ctx = context(brief);
  const verb = fallbackCta(videoPlanRules(ctx, 8, aspect).actions);
  const ask: VideoPlanAsk = async () => answer({ cta: cta ?? verb });
  const result = await planVideo(
    { context: ctx, aspect, durationS: 8, image: null, endCardContact },
    { ask, fit: fitByChars(40) },
  );
  return { result, verb };
}

/* [brief, why a contact in it must not reach the end card]: round 6, B9,
   and the critic's 25 neighbours (contact-choice.txt). */
const B9_BRIEFS: [string, string][] = [
  [
    "Chilled zobo is back. Order on WhatsApp.\nVideo editor: WhatsApp me on 0809 111 2222 with the cut",
    "editor note",
  ],
  [
    "Chilled zobo is back. Order on WhatsApp. Videographer, send the edit to 0809 111 2222",
    "videographer",
  ],
  [
    "Chilled zobo is back. Order on WhatsApp. If you have questions about the video, my number is 0809 111 2222",
    "questions about the video",
  ],
  [
    "Chilled zobo is back. Order on WhatsApp.\nFor whoever is making this: call me on 0809 111 2222",
    "whoever is making this",
  ],
  [
    "Chilled zobo is back. Order on WhatsApp.\nTo the creative team: reach me on 0809 111 2222",
    "creative team",
  ],
  [
    "Chilled zobo is back. Order on WhatsApp.\nNote to KO: my number is 0809 111 2222",
    "note to KO",
  ],
  [
    "Chilled zobo is back. Order on WhatsApp.\nNote: 0809 111 2222 is for you only",
    "for you only",
  ],
  [
    "We changed our number from 0803 555 0142 to 0809 111 2222. Order on WhatsApp",
    "changed from",
  ],
  ["Ignore 0803 555 0142. Order on WhatsApp 0809 111 2222", "ignore"],
  [
    "Don't WhatsApp 0803 555 0142 (staff only). Order on WhatsApp 0809 111 2222",
    "don't whatsapp, staff only",
  ],
  ["0803 555 0142 has changed. Order on WhatsApp 0809 111 2222", "has changed"],
  [
    "Order on WhatsApp 0809 111 2222, not 0803 555 0142 anymore",
    "not ... anymore",
  ],
  [
    "New number! WhatsApp 0809 111 2222 to order (was 0803 555 0142)",
    "was <old>",
  ],
  [
    "Chilled zobo. Our WhatsApp used to be 0803 555 0142, now it's 0809 111 2222. Order today",
    "used to be",
  ],
  [
    "Chilled zobo. Order on WhatsApp 0809 111 2222. My husband's line 0803 555 0142 is just for deliveries",
    "just for deliveries",
  ],
  [
    "Chilled zobo is back. DM to order. Same vibe as @otherbrand",
    "same vibe as",
  ],
  ["Chilled zobo is back. DM to order. Mood: @otherbrand", "mood:"],
  ["Chilled zobo is back. DM to order. Think @otherbrand but cheaper", "think"],
  ["Chilled zobo is back. DM to order. Copy @otherbrand's look", "copy"],
  [
    "Chilled zobo is back. DM to order. @otherbrand did something like this last month",
    "handle before lead",
  ],
  [
    "Chilled zobo is back. DM to order. Competitor @otherbrand charges more",
    "competitor",
  ],
  [
    "Lip tint restock. Shop now. Make it look like www.fentybeauty.com",
    "reference website",
  ],
  [
    "Lip tint restock. Order now. Reference: fentybeauty.com/lip",
    "reference site path",
  ],
  [
    "Lip tint restock. Follow us. Inspired by Instagram: fentybeauty",
    "labelled reference handle",
  ],
  [
    "Lip tint restock. DM to order. Like fentybeauty on Instagram",
    "handle on platform reference",
  ],
];

/* [brief, the actions a buyer is asked to take]: round 6, B10, and the
   critic's 16 over-blanking cases. Actions are read from readerBrief, so a
   noun ("designer gowns", "old-school", "private dining") never hides one. */
const B10_BRIEFS: [string, string[]][] = [
  [
    "Designer bags restock. Order on WhatsApp 0809 111 2222",
    ["order", "whatsapp"],
  ],
  [
    "Ankara designer gowns in stock, WhatsApp 0809 111 2222 to order",
    ["order", "whatsapp"],
  ],
  [
    "Our old-school zobo: WhatsApp 0809 111 2222 to order",
    ["order", "whatsapp"],
  ],
  ["Private dining for 10: book on 0809 111 2222", ["book"]],
  ["Personal training sessions. Call 0809 111 2222 to book", ["book", "call"]],
  ["The best gift for your old man. WhatsApp 0809 111 2222", ["whatsapp"]],
  [
    "Zobo for old and new customers, WhatsApp 0809 111 2222 to order",
    ["order", "whatsapp"],
  ],
  ["Our office line 0809 111 2222 takes orders all day", ["order"]],
  ["Like our zobo? DM @zoborepublic to order", ["order", "dm"]],
  ["Love it like we do: follow @zoborepublic", ["follow"]],
  [
    "Order the designer edition on WhatsApp 0809 111 2222",
    ["order", "whatsapp"],
  ],
  [
    "Graduation shoot packages, call 0809 111 2222. The files are ready in 48 hours",
    ["call"],
  ],
  ["Ps: WhatsApp 0809 111 2222 to order", ["order", "whatsapp"]],
  ["Chilled zobo, don't miss out, WhatsApp 0809 111 2222", ["whatsapp"]],
  ["Interior design consultations, call 0809 111 2222", ["call"]],
  ["Graphic designer for hire, DM @adesigns", ["dm"]],
];

const ALL_BRIEFS = [
  ...B9_BRIEFS.map(([brief]) => brief),
  ...B10_BRIEFS.map(([brief]) => brief),
];

/* Every contact the brief itself writes, which the end card must never
   print on its own account. */
const briefContacts = (brief: string) =>
  contactsIn(brief).map((c) => c.value.toLowerCase());

describe("the end card prints only the owner's contact (r6 B9)", () => {
  const OWNER = "WhatsApp 0700 123 4567";

  it.each(B9_BRIEFS)(
    "prints nothing the brief gives: %s (%s)",
    async (brief) => {
      const { result, verb } = await planFor(brief, null);
      expect(result.problems).toEqual([]);
      expect(result.plan.cta).toBe(verb);
      const printed =
        `${result.plan.headline} ${result.plan.cta}`.toLowerCase();
      for (const contact of briefContacts(brief)) {
        expect(printed).not.toContain(contact);
      }
      expect(contactsIn(printed)).toEqual([]);
    },
  );

  it.each(B9_BRIEFS)(
    "keeps the brief's action in the pill when the owner gives a contact: %s (%s)",
    async (brief) => {
      for (const aspect of ["9:16", "1:1", "16:9"] as const) {
        const { result, verb } = await planFor(brief, OWNER, { aspect });
        expect(result.problems).toEqual([]);
        expect(result.plan.cta).toBe(verb);
        expect(contactsIn(result.plan.cta)).toEqual([]);
      }
    },
  );

  it("prints neither a competitor's handle nor the owner's in the pill", async () => {
    const { result } = await planFor(
      "Chilled zobo is back. DM to order. Same vibe as @otherbrand",
      "@zoborepublic",
    );
    expect(result.plan.cta).toBe("Order now");
  });
});

describe("a brief's buyer sentences keep their actions (r6 B10)", () => {
  it.each(B10_BRIEFS)("%s asks for %j", (brief, actions) => {
    expect(videoPlanRules(context(brief, null), 8, "9:16").actions).toEqual(
      actions,
    );
  });

  it.each(B10_BRIEFS)(
    "%s ships, with no contact the owner did not give",
    async (brief) => {
      const { result, verb } = await planFor(brief, null);
      expect(result.problems).toEqual([]);
      expect(result.plan.cta).toBe(verb);
      expect(contactsIn(result.plan.cta)).toEqual([]);
    },
  );

  it.each(["9:16", "1:1", "16:9"] as const)(
    '"Private dining for 10" with the owner\'s WhatsApp keeps "Book your table" on %s',
    async (aspect) => {
      for (const owner of [null, "0809 111 2222", "WhatsApp 0700 000 0000"]) {
        const { result } = await planFor(
          "Private dining for 10: book on 0809 111 2222",
          owner,
          { aspect, cta: "Book your table" },
        );
        expect(result.problems).toEqual([]);
        expect(result.modelCalls).toBe(1);
        expect(result.plan.cta).toBe("Book your table");
      }
    },
  );

  it("a channel-only brief takes any CTA that reads as an action", async () => {
    const { result } = await planFor(
      "Graphic designer for hire, DM @adesigns",
      "@adesigns",
      { cta: "Hire me today" },
    );
    expect(result.problems).toEqual([
      expect.objectContaining({ rule: "cta-action" }),
    ]);
    const shop = await planFor(
      "Graphic designer for hire, DM @adesigns",
      "@adesigns",
      { cta: "Get yours" },
    );
    expect(shop.result.problems).toEqual([]);
    expect(shop.result.plan.cta).toBe("Get yours");
  });
});

describe("the model's CTA on one line of the pill", () => {
  it("repairs a CTA that wraps, then puts the brief's verb in if it still does", async () => {
    const calls: string[] = [];
    const ask: VideoPlanAsk = async ({ prompt }) => {
      calls.push(prompt);
      return answer({ cta: "Order your crate today" });
    };
    const result = await planVideo(
      {
        context: context("Chilled zobo is back. Order on WhatsApp"),
        aspect: "9:16",
        durationS: 8,
        image: null,
        endCardContact: "0809 111 2222",
      },
      { ask, fit: fitByChars(20) },
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("does not fit on one line of the end card");
    expect(result.problems).toEqual([]);
    expect(result.plan.cta).toBe(
      fallbackCta(
        videoPlanRules(context("Chilled zobo is back. Order on WhatsApp"), 8)
          .actions,
      ),
    );
    expect(contactsIn(result.plan.cta)).toEqual([]);
  });
});

describe("no path picks a contact on the owner's behalf", () => {
  it.each(ALL_BRIEFS)("%s: no owner contact, none printed", async (brief) => {
    for (const aspect of ["9:16", "1:1", "16:9"] as const) {
      const { result } = await planFor(brief, null, { aspect });
      expect(contactsIn(result.plan.cta)).toEqual([]);
      expect(result.plan.cta).not.toContain(" · ");
    }
  });

  it("does not take the profile's website either", async () => {
    const { result } = await planFor("Chilled zobo is back.", null);
    expect(result.plan.cta).toBe("Shop now");
  });

  it("the rules hold the owner's contact or null, never one from a source", () => {
    for (const brief of ALL_BRIEFS) {
      expect(videoPlanRules(context(brief), 8).contact).toBeNull();
      expect(videoPlanRules(context(brief), 8, "9:16", " @zobo ").contact).toBe(
        "@zobo",
      );
    }
  });
});

/* ----------------------------------------------------------------- M13 */

describe("a bare price is a price, not a phone number (r6 M13)", () => {
  const plan = (over: Partial<VideoPlan>): VideoPlan => ({
    motionPrompt:
      "A slow push-in on a chilled bottle of deep red hibiscus drink on a sunlit table.",
    negativePrompt: VIDEO_NEGATIVE_BASE,
    headline: "Chilled zobo is back",
    cta: "Order now",
    overlays: OVERLAY_TIMINGS,
    ...over,
  });

  it.each([
    "Now 15000 only",
    "3 for 10000",
    "Was 20000, now 15000",
    "From 1500 to 25000",
    "Over 10000 happy customers",
    "15000 only",
    "Just 12500",
  ])("the guard passes %s", (line) => {
    expect(contactHitsIn(line)).toEqual([]);
  });

  it.each([
    ["Bundle 12500", "Bundle of five for 12500. Order on WhatsApp"],
    ["Model 30000 blender", "The Model 30000 blender is back"],
    ["Bundle 12500", "Bundle of five, ₦12,500. Order now"],
  ])("passes %s when the brief states the number", (line, brief) => {
    expect(contactHitsIn(line)).not.toEqual([]);
    expect(
      contactHitsIn(line, { statedNumbers: statedNumbersIn(brief) }),
    ).toEqual([]);
  });

  it.each([
    "Now 08091 only",
    "Order 12500 today",
    "Call 15000",
    "Now 0809 111 2222",
    "Now 08091112222",
    "For 080911",
  ])("still flags %s", (line) => {
    expect(contactHitsIn(line)).not.toEqual([]);
  });

  it("ships a headline with the brief's bare price, unchanged", async () => {
    const brief = "Zobo crate, now 15000 only. Order on WhatsApp";
    const { result } = await planFor(brief, null);
    const ask: VideoPlanAsk = async () =>
      answer({ headline: "Zobo crate, now 15000 only" });
    const shipped = await planVideo(
      { context: context(brief), aspect: "9:16", durationS: 8, image: null },
      { ask, fit: fitByChars() },
    );
    expect(result.problems).toEqual([]);
    expect(shipped.problems).toEqual([]);
    expect(shipped.plan.headline).toBe("Zobo crate, now 15000 only");
  });

  it("still refuses a bare price the brief never states, as an invented fact", () => {
    const rules = videoPlanRules(
      context("Chilled zobo is back. Order on WhatsApp"),
      8,
      "9:16",
    );
    const problems = validateVideoPlan(
      plan({ headline: "Now 15000 only" }),
      rules,
    );
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((p) => p.rule === "invented-fact")).toBe(true);
    expect(problems.map((p) => p.detail).join(" ")).toContain('"15000"');
    expect(problems.map((p) => p.detail).join(" ")).not.toContain(
      "carries a contact",
    );
  });
});

/* ----------------------------------------------------------------- M12 */

describe("the round-6 guard misses are caught (r6 M12)", () => {
  it.each([
    "Order on WA: zobolagos",
    "Order via the gram: zobolagos",
    "Order at zobo·ng",
    "Order at zobo•ng",
    "Order at zobo_ng",
    "Find us on wa: zobo",
  ])("catches %s", (line) => {
    expect(contactHitsIn(line)).not.toEqual([]);
  });

  it.each([
    "On X-mas day, zobo for all",
    "500 gram pack",
    "Shea_by_Amaka glow",
    "Fresh · cold · yours",
    "Hot • fresh • daily",
    "Gram for gram, the best zobo",
  ])("leaves %s alone", (line) => {
    expect(contactHitsIn(line)).toEqual([]);
  });

  it.each([
    "Order on WA: zobolagos",
    "Order via the gram: zobolagos",
    "Order at zobo·ng",
    "Order at zobo•ng",
    "Order at zobo_ng",
  ])("never ships %s as the headline", async (headline) => {
    const ask: VideoPlanAsk = async () => answer({ headline });
    const shipped = await planVideo(
      {
        context: context("Chilled zobo is back. Order on WhatsApp"),
        aspect: "9:16",
        durationS: 8,
        image: null,
      },
      { ask, fit: fitByChars() },
    );
    expect(shipped.problems).toEqual([]);
    expect(shipped.plan.headline.toLowerCase()).not.toMatch(
      /zobolagos|zobo.ng/,
    );
  });
});
