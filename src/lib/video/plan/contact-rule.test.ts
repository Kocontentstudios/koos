import { describe, expect, it } from "vitest";
import type { DesignContext } from "@/lib/design/context";
import { directionsContext } from "@/lib/jobs/directions/fixtures";
import {
  OVERLAY_TIMINGS,
  VIDEO_LIMITS,
  type VideoPlan,
} from "@/lib/video/contract";
import { inventedContacts } from "./contacts";
import { contactHitsIn, foldWord, stripContacts } from "./copy-guard";
import { planVideo, type VideoPlanAsk } from "./plan";
import type { VideoPlanAnswer } from "./prompt";
import { fitByChars } from "./testing";
import {
  asksForDrawnText,
  fallbackCta,
  finalizeVideoPlan,
  stripContactCopy,
  VIDEO_NEGATIVE_BASE,
  validateVideoPlan,
  videoPlanRules,
} from "./validate";

/*
 * The round-5 contact rule: the model never writes a contact. Every probe
 * the critics ran in rounds 1-4 is here, plus the spellings the old
 * read-the-contact-out approach could never have caught.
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
      "A slow push-in on a chilled bottle of deep red hibiscus drink on a sunlit table, condensation running down the glass.",
    negativePrompt: VIDEO_NEGATIVE_BASE,
    headline: "Chilled zobo is back",
    cta: "Order now",
    overlays: OVERLAY_TIMINGS,
    ...over,
  };
}

const rules = (over: Record<string, unknown> = {}) =>
  videoPlanRules(context(over), VIDEO_LIMITS.productDurationS, "9:16");

/* Every contact-like line a critic or this suite has thrown at the copy.
   The model may write none of them, in the headline or the CTA. */
const CONTACT_LINES: [string, string][] = [
  ["WhatsApp 0809 111 2222", "r1 B2: an invented number"],
  ["Call 0809 111 2222", "r1 B2: an invented number, call"],
  ["Order at zoborepublic.ng", "r1 B2: a domain"],
  ["Order @zoborepublic", "r1 B2: a handle"],
  ["DM @zobo", "r2 B2-residual: a short handle from the product name"],
  ["DM @chilled", "r2: another word of the brief"],
  ["Email sales@gmail.com", "r2: another mailbox on a known host"],
  ["Follow instagram.com/otherbrand", "r2: another account"],
  ["ORDER AT ZOBOLAGOS.COM", "r3 B4: a domain in capitals"],
  ["Visit Zobo.Com", "r3 B4: title case"],
  ["Shop ZOBOREPUBLIC.NG", "r3 B4: capitals on .ng"],
  ["IG: zobolagos", "r3 B5: a labelled handle"],
  ["Instagram zobo_official", "r3 B5"],
  ["Follow us on TikTok: zobolagos", "r3 B5"],
  ["Order on IG: zobolagos", "r3 B5 end to end"],
  ["Order at https://zobo.sale", "r3 M6: a scheme"],
  ["Order at zobo.bar", "r3 M6: an uncommon ending"],
  ["Follow us on TikTok @zoborepublic", "r3 L5"],
  ["youtube.com/c/otherbrand", "r3 L5: a path prefix"],
  ["linkedin.com/company/otherco", "r3 L5"],
  ["Order via zobolagos on IG", "r4 B6"],
  ["Find zobolagos on Instagram", "r4 B6"],
  ["Follow zobolagos on TikTok", "r4 B6"],
  ["Order: IG | zobolagos", "r4 B6: a bar"],
  ["Find us on Instagram at zobolagos", "r4 B6"],
  ["Search zobolagos on TikTok", "r4 B6"],
  ["IG • zobolagos", "r4 B6: a bullet"],
  ["Order at zobo.in", "r4 M9"],
  ["Order at zobolagos.us", "r4 M9"],
  ["Shop zobolagos.it", "r4 M9"],
  ["Visit zobo.to", "r4 M9"],
  ["Call 0809 - 111 - 2222", "r4 L7: spaced dashes"],
  ["WhatsApp 0809 - 111 - 2222", "r4 L7"],
  ["Order on WhatsApp", "the brief's own channel, by name"],
  ["WhatsApp 0803 555 0142", "the brief's own number"],
  ["Follow us on іnstagram", "a Cyrillic і"],
  ["Find us on Іnstаgrаm", "Cyrillic І and а"],
  ["Order on WhatsАpp", "a Cyrillic А"],
  ["Like us on facebооk", "Cyrillic о in facebook"],
  ["Order at zоbо.ng", "Cyrillic о in a host"],
  ["Follow us on TikTоk", "Cyrillic о in TikTok"],
  ["Find us on ιnstagram", "a Greek iota"],
  ["Insta\u200Dgram zobolagos", "a zero-width joiner"],
  ["What\u200Bs\u200CApp us", "zero-width space and non-joiner"],
  ["Order at zobo\u200B.ng", "a zero-width space in a host"],
  ["@\u2060zobolagos", "a word joiner after the @"],
  ["Order at zobo dot ng", "a spelled-out dot"],
  ["Shop zobo dot com", "a spelled-out dot on .com"],
  ["zobo (dot) ng", "a bracketed dot"],
  ["zobo [dot] com", "a square-bracketed dot"],
  ["Order at zobo . ng", "a spaced dot"],
  ["Order at zobo .ng", "a dot spaced before"],
  ["zobo at gmail dot com", "an email spelled out"],
  ["zobo (at) gmail.com", "an email with (at)"],
  [
    "zero eight zero three five five five zero one four two",
    "spelled-out digits",
  ],
  ["Call oh eight oh three double five", "oh and double"],
  ["0803 five five five 0142", "digits and words mixed"],
  ["i n s t a g r a m", "spaced letters"],
  ["W h a t s A p p us", "spaced letters in mixed case"],
  ["Find us on insta gram", "a split platform name"],
  ["Order on whats app", "a split platform name"],
  ["Follow on tik tok", "TikTok split"],
  ["Order on Whats-App", "a hyphenated platform name"],
  ["Order on What's App", "an apostrophe inside it"],
  ["Order via I.G.", "dotted initials"],
  ["D M us to order", "spaced initials"],
  ["Order on ＷｈａｔｓＡｐｐ", "fullwidth letters"],
  ["Follow 𝐈𝐧𝐬𝐭𝐚𝐠𝐫𝐚𝐦", "mathematical bold"],
  ["Follow ⓘⓝⓢⓣⓐⓖⓡⓐⓜ", "circled letters"],
  ["Follow 1nstagram", "leet"],
  ["Order on wh4tsapp", "leet"],
  ["Like us on f4cebook", "leet"],
  ["Follow zobolagos ＠ Instagram", "a fullwidth @"],
  ["Order on wa.me/2348091112222", "a WhatsApp link"],
  ["Follow x.com/zobolagos", "an X link"],
  ["Follow us on X", "X by name"],
  ["Link in bio", "link in bio"],
  ["Text us to order", "text us"],
  ["Email us to order", "email us"],
  ["E-mail us to order", "e-mail us"],
  ["Inbox us to order", "inbox us"],
  ["Call us today", "call"],
  ["DM us today", "dm"],
  ["Visit our website", "website"],
  ["Order on Telegram", "telegram"],
  ["Watch us on YouTube", "youtube"],
  ["Find us on Threads", "threads"],
  ["Snapchat zobolagos", "snapchat"],
  ["Order via FB", "fb"],
  ["Find us on LinkedIn", "linkedin"],
  ["Follow us on Twitter", "twitter"],
  ["Visit www zobo ng", "www alone"],
  ["https zobolagos", "a scheme word"],
  ["Order on 08035550142", "a run with no spaces"],
  ["Call (0803) 555-0142", "brackets and a dash"],
  ["Call 0803.555.0142", "dots"],
  ["Call +234 803 555 0199", "international"],
  ["Order at shop.zobolagos.com", "a subdomain"],
  ["Email ZOBO.SALES@GMAIL.COM", "an email in capitals"],
  ["Hot.Cold.Go", "a dotted slogan on a two-letter ending"],
];

/* Copy a buyer reads: none of it is a contact, so the guard lets it all
   through. The H20 eval's product categories are all here. */
const CLEAN_LINES = [
  "Chilled zobo is back",
  "Order now",
  "Order yours today",
  "Book your table",
  "Shop now",
  "Get yours",
  "Message us",
  "Whipped shea, made in Abuja",
  "Lip tint in 6 shades",
  "Crisp plantain chips",
  "Sneakers built for Lagos",
  "Gold hoops for every day",
  "Fast charge, no fuss",
  "Jollof for the whole table",
  "Linen shirts for hot days",
  "₦1,500 a bottle",
  "2 for ₦3,000",
  "₦15000 a crate",
  "N25000 a set",
  "Open 9am to 5pm",
  "Sizes 500 - 1000 ml",
  "Open 8.00 - 22.00 daily",
  "Ends 31.12",
  "Ends 31.12.2026",
  "Back for 2026",
  "Fresh.Cold.Yours",
  "Polka dot dress",
  "Cold zobo. In stock",
  "Open 9 a.m. daily",
  "Instant glow",
  "Admire the shine",
  "Recall the taste",
  "Calling all zobo lovers",
  "Snap it, sip it",
  "Big flavour, small price",
  "Dig in",
  "Thread count you can feel",
  "Night-time glow",
  "Make the colour yours",
  "Café-style zobo",
  "Buy one 2026 edition",
  "Two 1000mAh packs",
];

describe("contactHitsIn: the guard on model copy", () => {
  it.each(CONTACT_LINES)("catches %s (%s)", (line) => {
    expect(contactHitsIn(line)).not.toEqual([]);
  });

  it.each(CLEAN_LINES)("lets %s through", (line) => {
    expect(contactHitsIn(line)).toEqual([]);
  });

  it("names the words that carry the contact, as written", () => {
    expect(contactHitsIn("Order on WhatsАpp now")).toEqual([
      { kind: "word", text: "WhatsАpp", words: [2] },
    ]);
    expect(contactHitsIn("Call 0803 555 0142")).toEqual(
      expect.arrayContaining([
        { kind: "digits", text: "0803 555 0142", words: [1, 2, 3] },
      ]),
    );
  });

  it("folds look-alikes, invisible characters and accents", () => {
    expect(foldWord("Іnst\u200Dаgrám")).toBe("instagram");
    expect(foldWord("ＷｈａｔｓＡｐｐ")).toBe("whatsapp");
  });
});

describe("stripContacts", () => {
  it.each([
    ["Chilled zobo, on Instagram", "Chilled zobo"],
    ["Order now | IG zobolagos", "Order now"],
    ["Order now · WhatsApp 0809 111 2222", "Order now"],
    ["Fresh zobo - DM us", "Fresh zobo"],
    ["Order: IG | zobolagos", "Order"],
    ["Order now (zobolagos on IG)", "Order now"],
    ["Order now or zobolagos.ng", "Order now"],
  ])("cuts the contact clause from %s", (line, kept) => {
    expect(stripContacts(line)).toBe(kept);
  });

  it.each([
    "Order on WhatsApp",
    "Follow zobolagos on TikTok",
    "Order via zobolagos on IG",
    "IG • zobolagos",
    "Find us on Instagram at zobolagos",
  ])("leaves nothing of %s, the invented handle included", (line) => {
    expect(stripContacts(line)).toBe("");
  });

  it("keeps a line with no contact as it is", () => {
    expect(stripContacts("Chilled zobo, made fresh")).toBe(
      "Chilled zobo, made fresh",
    );
  });
});

describe("validateVideoPlan refuses every contact the model writes", () => {
  it.each(CONTACT_LINES)("as the CTA %s (%s)", (cta) => {
    expect(validateVideoPlan(plan({ cta }), rules())).toContainEqual(
      expect.objectContaining({ field: "cta", rule: "invented-fact" }),
    );
  });

  it.each(CONTACT_LINES)("as the headline %s (%s)", (headline) => {
    expect(validateVideoPlan(plan({ headline }), rules())).toContainEqual(
      expect.objectContaining({ field: "headline", rule: "invented-fact" }),
    );
  });

  it("tells the repair what to drop and that the end card adds the contact", () => {
    const [problem] = validateVideoPlan(
      plan({ cta: "Order on IG: zobolagos" }),
      rules(),
    );
    expect(problem.detail).toContain('"IG:"');
    expect(problem.detail).toContain(
      "The end card adds the owner's own contact",
    );
  });
});

describe("finalizeVideoPlan", () => {
  it("leaves clean model copy as it is and adds no contact itself", () => {
    const final = finalizeVideoPlan(plan(), rules());
    expect(final.plan.cta).toBe("Order now");
    expect(final.problems).toEqual([]);
  });

  it("strips a contact only the second check sees, never blaming the owner (r5 L10)", () => {
    const final = finalizeVideoPlan(
      plan({ cta: "Order at zobolagos.com" }),
      rules(),
    );
    expect(final.plan.cta).toBe("Order now");
    expect(final.problems).toEqual([]);
  });

  it("never reads the owner's contact: it is a stated fact (Addendum F)", () => {
    const owned = videoPlanRules(
      context(),
      VIDEO_LIMITS.productDurationS,
      "9:16",
      "WhatsApp 0809 111 2222",
    );
    const final = finalizeVideoPlan(plan(), owned);
    expect(final.plan.cta).toBe("Order now");
    expect(final.problems).toEqual([]);
  });
});

describe("stripContactCopy and fallbackCta", () => {
  const strip = (over: Partial<VideoPlan>) =>
    stripContactCopy(plan(over), rules(), {
      offering: "chilled zobo",
      brandName: "Zobo Republic",
    });

  it("keeps what is left of a line once its contact clause goes", () => {
    expect(strip({ headline: "Chilled zobo, on Instagram" }).headline).toBe(
      "Chilled zobo",
    );
  });

  it("puts the brief's own name for the offering in for an emptied headline", () => {
    expect(strip({ headline: "Find zobolagos on Instagram" }).headline).toBe(
      "chilled zobo",
    );
  });

  it("puts a plain invitation with the brief's verb in for an emptied CTA", () => {
    expect(strip({ cta: "Order on WhatsApp" }).cta).toBe("Order now");
    expect(strip({ cta: "Message us on IG" }).cta).toBe("Order now");
  });

  it("invites a message when the brief's only action is a channel", () => {
    expect(fallbackCta(["whatsapp"])).toBe("Message us");
    expect(fallbackCta([])).toBe("Shop now");
  });
});

function answer(over: Partial<VideoPlanAnswer> = {}): VideoPlanAnswer {
  return {
    offering: { kind: "product", phrase: "chilled zobo" },
    facts: [{ kind: "contact", text: "0803 555 0142" }],
    motionPrompt: plan().motionPrompt,
    negativePrompt: "blur",
    headline: "Chilled zobo is back",
    cta: "Order now",
    ...over,
  };
}

function scripted(...answers: (VideoPlanAnswer | Error)[]) {
  const calls: Parameters<VideoPlanAsk>[0][] = [];
  const ask: VideoPlanAsk = async (call) => {
    calls.push(call);
    const next = answers.shift();
    if (!next) throw new Error("no more scripted answers");
    if (next instanceof Error) throw next;
    return next;
  };
  return { ask, calls };
}

const OWNER_CONTACT = "WhatsApp 0803 555 0142";

const run = (
  ask: VideoPlanAsk,
  over: Record<string, unknown> = {},
  endCardContact: string | null = OWNER_CONTACT,
) =>
  planVideo(
    {
      context: context(over),
      aspect: "9:16",
      durationS: 8,
      image: null,
      endCardContact,
    },
    { ask, fit: fitByChars() },
  );

describe("planVideo under the contact rule", () => {
  it("tells the model to write no contact and what the end card adds", async () => {
    const { ask, calls } = scripted(answer());
    await run(ask);
    expect(calls[0].system).toMatch(/never carries a contact/);
    expect(calls[0].prompt).toContain(
      'The end card prints "WhatsApp 0803 555 0142" on its own line under your CTA',
    );
  });

  it("ships a clean plan whose CTA is the model's alone: the contact has its own line", async () => {
    const { ask } = scripted(answer());
    const result = await run(ask);
    expect(result.problems).toEqual([]);
    expect(result.modelCalls).toBe(1);
    expect(result.plan.cta).toBe("Order now");
  });

  it("repairs a contact once, then ships the repair", async () => {
    const { ask, calls } = scripted(
      answer({ cta: "Order on WhatsApp 0809 111 2222" }),
      answer({ cta: "Order yours" }),
    );
    const result = await run(ask);
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain("carries a contact");
    expect(result.problems).toEqual([]);
    expect(result.plan.cta).toBe("Order yours");
  });

  it("strips a contact the repair still writes instead of refusing", async () => {
    const { ask } = scripted(
      answer({ cta: "Order via zobolagos on IG" }),
      answer({
        cta: "Order: IG | zobolagos",
        headline: "Chilled zobo, on Instagram",
      }),
    );
    const result = await run(ask);
    expect(result.problems).toEqual([]);
    expect(result.modelCalls).toBe(2);
    expect(result.plan.headline).toBe("Chilled zobo");
    expect(result.plan.cta).toBe("Order");
    expect(`${result.plan.headline} ${result.plan.cta}`).not.toMatch(
      /zobolagos|IG/,
    );
  });

  it("strips the first plan when the repair call itself fails", async () => {
    const { ask } = scripted(
      answer({ headline: "Find zobolagos on Instagram" }),
      new Error("529 overloaded"),
    );
    const result = await run(ask);
    expect(result.problems).toEqual([]);
    expect(result.plan.headline).toBe("chilled zobo");
  });

  it("still refuses a plan whose other rules fail after the strip", async () => {
    const { ask } = scripted(
      answer({ cta: "WhatsApp 0809 111 2222", headline: "Zobo now ₦999" }),
      answer({ cta: "WhatsApp 0809 111 2222", headline: "Zobo now ₦999" }),
    );
    const result = await run(ask);
    expect(result.problems.length).toBeGreaterThan(0);
    expect(
      result.problems.every(
        (p) => p.rule === "invented-fact" && p.field === "headline",
      ),
    ).toBe(true);
    expect(result.problems[0].detail).toContain("₦999");
    expect(result.plan.cta).not.toContain("0809");
  });

  it("adds nothing when the owner gives no contact, whatever the brief gives", async () => {
    const { ask, calls } = scripted(answer({ cta: "Order now" }));
    const result = await run(ask, {}, null);
    expect(result.problems).toEqual([]);
    expect(result.plan.cta).toBe("Order now");
    expect(calls[0].prompt).not.toContain("The end card prints");
  });
});

describe("inventedContacts, the second line of defence (r4 M9, L7)", () => {
  const SOURCE =
    "Our chilled zobo is back. Order on WhatsApp +234 803 555 0142. Instagram @zoborepublic";

  it.each([
    "Order at zobo.in",
    "Order at zobolagos.us",
    "Shop zobolagos.it",
    "Visit zobo.to",
    "Visit ZOBO.IN",
  ])("reads the lowercase or all-caps %s as an address (M9)", (line) => {
    expect(inventedContacts(line, SOURCE)).not.toEqual([]);
  });

  it.each(["Hot.Cold.Go", "Dive.In"])(
    "still reads the title-case %s as a slogan",
    (line) => {
      expect(inventedContacts(line, SOURCE)).toEqual([]);
    },
  );

  it("keeps a number written with spaced dashes whole (L7)", () => {
    expect(inventedContacts("Call 0809 - 111 - 2222", SOURCE)).toEqual([
      "0809 - 111 - 2222",
    ]);
    expect(
      inventedContacts("WhatsApp 0803 555 0142", "WhatsApp 0803 - 555 - 0142"),
    ).toEqual([]);
    expect(inventedContacts("Sizes 500 - 1000 ml", SOURCE)).toEqual([]);
  });
});

describe("asksForDrawnText on a negated list (r4 M8)", () => {
  it.each([
    "A slow push-in on the bottle with no text, logos or watermarks anywhere",
    "no text, captions or logos in frame",
    "Avoid text, logos, captions and watermarks",
    "free of text, logos, captions or watermarks",
    "without any text, captions, watermarks or added logos",
    "Keep the frame clear of text, captions and watermarks",
    "do not add text, captions or watermarks",
    "with no on-screen text, subtitles or watermarks",
  ])("lets %s through", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(false);
  });

  it.each([
    "with no shake, captions pop up beside the bottle",
    "with no text, logos in the corner",
    "No blur, then the words FRESH DAILY appear",
  ])("still catches a request after the list ends: %s", (prompt) => {
    expect(asksForDrawnText(prompt)).toBe(true);
  });
});
