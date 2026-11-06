import type { DesignContext } from "@/lib/design/context";
import type { FrameBeat } from "@/lib/design/sequence/contract";
import {
  designerWords,
  opensOnDesignerNote,
  readerBrief,
} from "@/lib/design/sequence/designer-note";
import { inventedOn, sequenceLedger } from "@/lib/design/sequence/ledger";
import { brandFacts } from "@/lib/jobs/directions/brief";
import type { FactLedger } from "@/lib/jobs/directions/claims";
import { contentStems } from "@/lib/jobs/directions/text-overlap";
import {
  OVERLAY_ROLES,
  OVERLAY_TIMINGS,
  type OverlayRole,
  type OverlayWindow,
  VIDEO_LIMITS,
  type VideoAspect,
  type VideoPlan,
  type VideoPlanProblem,
} from "@/lib/video/contract";
import { inventedContacts } from "./contacts";
import {
  type ContactHit,
  contactHitsIn,
  statedNumbersIn,
  stripContacts,
} from "./copy-guard";
import { type EndCardFit, endCardCtaChars } from "./end-card-fit";

export { inventedContacts } from "./contacts";
export { contactHitsIn, stripContacts } from "./copy-guard";

/**
 * The rules a video plan is held to in code (rubric H10). The model writes
 * the motion prompt and the two lines of overlay copy; everything here is
 * deterministic, so the same plan is judged the same way every time and a
 * failing plan names exactly what to change for its one repair.
 */

export interface VideoPlanRules {
  durationS: number;
  /** What licenses a number, a date or a claim: the brief, its title and
   *  the brand profile (sequenceLedger, as a set is held to). */
  ledger: FactLedger;
  /** The actions the brief asks the reader to take, as the verbs it uses
   *  ("order", "whatsapp"). Empty when it names none. */
  actions: string[];
  /** The brief's words meant only for the designer (designer-note.ts). */
  designerWords: string;
  /** The brand's own goal: what the business wants, never copy. */
  goal: string | null;
  /** What the second check (inventedContacts) reads the model's copy
   *  against: the brief as its reader reads it (readerBrief), its title and
   *  the brand profile, website included. */
  contactSource: string;
  /** Bare 4 to 6 digit numbers those sources state, which the guard reads
   *  as prices, not phone digits (round 6, M13). */
  statedNumbers: ReadonlySet<string>;
  /** The format the end card is drawn for; undefined holds the CTA to the
   *  narrowest of them. */
  aspect?: VideoAspect;
  /** The owner's contact for the end card, printed verbatim after the CTA
   *  (Addendum F); null when the owner gave none. Never from the brief, and
   *  the model's copy carries no contact at all. */
  contact: string | null;
}

/* Every verb a CTA can act on, in the forms a brief writes it. Channels are
   actions too: "WhatsApp 0803..." asks the reader to message on WhatsApp. */
const ACTION_VERBS: Record<string, RegExp> = {
  order: /\b(?:pre-?)?order(?:s|ed|ing)?\b/i,
  book: /\bbook(?:s|ed|ing)?\b/i,
  buy: /\bbuy(?:s|ing)?\b|\bbought\b/i,
  shop: /\bshop(?:s|ped|ping)?\b/i,
  call: /\bcall(?:s|ed|ing)?\b/i,
  whatsapp: /\bwhats\s?app\b/i,
  dm: /\bdm\b|\bdirect message\b/i,
  message: /\bmessage(?:s|d)?\b|\btext(?:s|ed)? us\b/i,
  visit: /\bvisit(?:s|ed|ing)?\b|\bcome (?:in|by|down|to)\b|\bdrop by\b/i,
  reserve: /\breserv(?:e|es|ed|ing|ation)\b/i,
  register: /\bregist(?:er|ers|ered|ering|ration)\b|\bsign(?:s|ed|ing)? up\b/i,
  join: /\bjoin(?:s|ed|ing)?\b/i,
  try: /\btr(?:y|ies|ied|ying)\b|\btast(?:e|es|ed|ing)\b/i,
  download: /\bdownload(?:s|ed|ing)?\b|\binstall\b/i,
  subscribe: /\bsubscri(?:be|bes|bed|bing|ption)\b/i,
  claim: /\bclaim(?:s|ed|ing)?\b|\bredeem\b/i,
  enrol: /\benrol(?:l|s|ls|led|ling|ment)?\b|\bapply\b|\bapplication\b/i,
  pickup: /\bpick(?:s|ed|ing)? (?:it |yours |one )?up\b|\bcollect(?:ion)?\b/i,
  deliver: /\bdeliver(?:y|s|ed|ing)?\b/i,
  email: /\bemail(?:s|ed|ing)?\b/i,
  follow: /\bfollow(?:s|ed|ing)?\s+(?:us\b|@)/i,
};

/* What a CTA may say when the brief asks for no action: an invitation that
   promises nothing the brief has not. */
const GENERIC_CTA =
  /^(?:shop|order|discover|explore|see|learn|find out|get|try|meet|taste)\b/i;

/* An instruction to whoever lays the piece out: "Use brand colours here",
   "Make the logo bigger". A brand-qualified asset is always a layout note.
   A layout asset (logo, photo, font) as the verb's object is one too,
   unless the buyer owns it ("Add your photo" sells photo prints) and no
   placement follows. Colour on its own is what a cosmetics brand sells
   ("Add colour", "Use our new palette"), so it is a note only as design
   vocabulary ("a warm colour palette") or with a placement ("Use colours
   here"). */
const LAYOUT_VERB =
  "(?:please\\s+)?(?:use|add|place|put|insert|make|keep|position|align|centre|center|swap|replace)\\b";
const OBJECT_WORDS =
  "(?:\\s+(?!(?:of|to|for|with|in|on|into|from|at|by)\\b)[\\w'-]+){0,3}?";
const PLACEMENT =
  "\\s+(?:here|there|top|bottom|left|right|centre|center|above|below|behind|beside|next|throughout|in\\s+the|on\\s+the|at\\s+the|over\\s+the)\\b";
/* Narrower for colour: "Keep the colour on the lips" is buyer copy. */
const COLOUR_PLACEMENT =
  "\\s+(?:here|there|top|bottom|left|right|throughout|in\\s+the\\s+(?:background|corner|header|footer)|behind\\s+the\\s+(?:text|headline))\\b";
const BUYER_OWNED =
  /^\S+(?:\s+please)?\s+(?:our|your|my|their|every|each|all)\b/i;
const BRAND_ASSET = new RegExp(
  `^${LAYOUT_VERB}[^.!?]*\\bbrand(?:'s)?\\s+(?:colou?rs?|fonts?|logos?|palette|guidelines?|photos?|images?|imagery|assets?)\\b`,
  "i",
);
const LAYOUT_ASSET = new RegExp(
  `^${LAYOUT_VERB}(?:\\s+with)?${OBJECT_WORDS}\\s+(?:logos?|placeholders?|layouts?|images?|photos?|pictures?|fonts?|typefaces?|graphics?)\\b`,
  "i",
);
const PLACED_ASSET = new RegExp(
  `^${LAYOUT_VERB}${OBJECT_WORDS}\\s+(?:logos?|placeholders?|layouts?|images?|photos?|pictures?|fonts?|typefaces?|graphics?)${PLACEMENT}`,
  "i",
);
const PLACED_COLOUR = new RegExp(
  `^${LAYOUT_VERB}${OBJECT_WORDS}\\s+(?:colou?rs?|palette)${COLOUR_PLACEMENT}`,
  "i",
);
const DESIGN_COLOUR = new RegExp(
  `^${LAYOUT_VERB}${OBJECT_WORDS}\\s+colou?r\\s+(?:palette|scheme)s?\\b`,
  "i",
);
function isDesignerInstruction(text: string): boolean {
  if (BRAND_ASSET.test(text) || PLACED_COLOUR.test(text)) return true;
  if (BUYER_OWNED.test(text)) return PLACED_ASSET.test(text);
  return LAYOUT_ASSET.test(text) || DESIGN_COLOUR.test(text);
}

/* Lines addressed to the owner or a designer, never to the buyer. */
const OWNER_ADDRESS =
  /\byour\s+(?:customers?|clients?|audience|followers?|brand|business|sales|shop|store|page|feed)\b|\b(?:designer|this\s+(?:video|reel|clip|ad|post))\b|\b(?:target\s+audience|call\s+to\s+action|brand\s+awareness|engagement)\b/i;

/* A request to the video model to put lettering, a mark or a caption on
   screen. The overlay is ours (rubric H8), so the clip must carry none.
   Judged clause by clause: the product's own printed label or logo kept as
   it is ("keep the logo sharp", "the camera reveals the logo printed on
   the bottle") is not a request to draw one, and a negated clause ("with
   no text anywhere") is the opposite of one. */
const TEXT_NOUN =
  /\b(?:text|words?|letters?|lettering|captions?|titles?|headlines?|slogans?|taglines?|subtitles?|logos?|labels?|watermarks?|typography|on-screen|signage|signs?|neon|banners?|stickers?|sticky\s+notes?|note\s?cards?|gift\s+tags?|greeting\s+cards?|chalkboards?|blackboards?|billboards?|posters?|placards?|menus?|prices?|price\s+tags?|brand\s+name|kinetic\s+type)\b/i;
/* Nouns that are writing whatever the verb: a sign or a menu board in a
   scene is a sign the model will letter. */
const ALWAYS_ON_SCREEN =
  /\b(?:lettering|captions?|subtitles?|watermarks?|typography|on-screen|title\s+cards?|lower\s+thirds?|kinetic\s+type|neon\s+signs?|signage|banners?|billboards?|placards?|posters?|chalkboards?|blackboards?|menu\s+boards?|price\s+tags?|(?:the|a|an)\s+words?|in\s+(?:bold|italics?|capitals|block\s+letters|(?:big|large|gold|white|neon)\s+letters))\b/i;
/* A line of copy handed over as a label: "Text: Fresh Daily". */
const COPY_LABEL =
  /\b(?:text|captions?|titles?|headlines?|overlays?|taglines?|slogans?|subtitles?|words?)\s*:\s*\S/i;
const SHOWING_VERB =
  /\b(?:add|adds|adding|write|writes|writing|written|show|shows|showing|display|displays|displaying|overlay|overlays|overlaid|animate|animates|animated|spell|spells|spelling|spelled|spelt|type|typed|typing|render|renders|rendering|draw|draws|drawing|include|includes|including|put|puts|reveal|reveals|revealing|flash|flashes|flashing|appear|appears|appearing|pop|pops|popping|float|floats|floating|hover|hovers|hovering|glow|glows|glowing|flicker|flickers|flickering|list|lists|listing|fade\s+in|fades\s+in|slide\s+in|slides\s+in|sweep|sweeps|scroll|scrolls|read|reads|reading|say|says|saying|shimmer|shimmers|shimmering|sparkle|sparkles|sparkling|glimmer|glimmers|emerge|emerges|emerging|materiali[sz]e|materiali[sz]es)\b/i;
/* A verb that makes marks rather than films them: with one of these, even
   the product's own logo or label is being drawn anew. */
const MAKING_VERB =
  /\b(?:add|adds|adding|write|writes|writing|written|overlay|overlays|overlaid|animate|animates|animated|spell|spells|spelling|spelled|spelt|type|typed|typing|draw|draws|drawing|drawn|paint|paints|painted|flash|flashes|flashing|appear|appears|appearing|pop|pops|popping|float|floats|floating|hover|hovers|hovering|fade\s+in|fades\s+in|slide\s+in|slides\s+in|scroll|scrolls|change|changes|changing|replace|replaces|replacing)\b/i;
const PRODUCT_MARK = /\b(?:logos?|labels?)\b/gi;
/* Where only an added mark could be: a logo "in the corner" or "across the
   screen" is drawn, not filmed. */
const SCREEN_SPOT =
  /\b(?:in|into|at)\s+the\s+(?:(?:top|bottom|upper|lower)\s+)?(?:(?:left|right)\s+)?(?:corner(?!\s+of\s+(?:the|its|a)\s+(?!frame\b|screen\b|shot\b)\w)|centre|center|middle\s+of\s+the\s+(?:frame|screen))\b|\bon[\s-]screen\b|\bacross\s+the\s+(?:screen|frame)\b|\bover\s+the\s+(?:shot|footage|scene|video)\b/i;
/* A logo the clip ends on is an end card the model would draw. A label is
   on the product, so ending on one is filming it. */
const END_PLACE =
  /\bend(?:s|ing)?\s+(?:on|with)\b|\bat\s+the\s+(?:end|close|finish)\b/i;
const LOGO = /\blogos?\b/i;
/* Words a sign or a card would carry, in capitals after a showing verb:
   "spelling GLOW", "reading SALE". */
const CAPITALISED_WORD_AFTER_VERB =
  /\b(?:spell|spells|spelling|spelled|spelt|read|reads|reading|say|says|saying)\s+["'“‘]?\p{Lu}{2,}/u;
/* Quoted words, in double or single quotes; a single quote counts only as
   a pair standing apart from letters, so "the bottle's label" is not one. */
const QUOTED_WORDS =
  /["“”][^"“”]{2,}["“”]|(?:^|[\s(:])['‘][^'’\n]{2,}['’](?=[\s.,;:!?)]|$)/;
/* Writing by hand or tool, whatever it writes: "a hand writes zobo in the
   condensation" asks the model to letter the frame. */
const WRITING_VERB =
  /\b(?:hand-?written|handwriting|writes?|wrote|writing(?!-free)|scrawl(?:s|ed|ing)?|scribbl(?:e|es|ed|ing)|inscrib(?:e|es|ed|ing)|letter(?:s|ed|ing)?\s+(?:the|a|an|in|on|across))\b/i;
/* The product's own mark, possessed by the product ("the bottle's logo",
   "its label", "the logo printed on the jar") or acting as a physical thing
   ("the label faces the camera"): filmed, never drawn, unless a making verb
   adds or changes it. */
const OWN_MARK =
  /\b(?:[a-z]+'s|its|their|own)\s+(?:own\s+)?(?:printed\s+)?(?:logos?|labels?)\b|\b(?:logos?|labels?)\s+(?:printed|embossed|stamped)\s+on\b/i;
/* The mark in a state or under the camera: "the label is sharp", "hold on
   the label", "the camera settles with the logo in the centre". */
const FILMED_MARK =
  /\b(?:logos?|labels?)\s+(?:is|are|stays?|remains?|looks?|sits?|kept)\b|\bcamera\b|\b(?:hold|holds|holding|focus(?:es|ing)?|settles?|settling|lingers?|rests?|push(?:es)?\s+in|zooms?\s+in|dolly|dollies|tracks?)\s+(?:in\s+)?(?:on|to|towards?|with)\b/i;
/* The mark made to carry words it does not have: "the label now says 50%
   OFF", "its label reads NEW FLAVOUR in bold". A single word in capitals
   ("its own label reads ZOBO") is the product's own name, read as it is. */
const RELETTERED_MARK =
  /\b(?:read|reads|reading|say|says|saying|show|shows|showing|display|displays|spell|spells|spelling)\s+["'“‘]?(?:[\d₦$£€%]|\p{Lu}{2,}\s+\p{Lu}{2,})|\bnow\s+(?:reads?|says?|shows?|displays?)\b|\bin\s+(?:bold|italics?|capitals|block\s+letters)\b/u;
const PHYSICAL_MARK =
  /\b(?:logos?|labels?)\s+(?:faces?|facing|turns?|turning|rotates?|rotating|catch(?:es)?|catching|glints?|glinting|shines?|shining|gleams?|gleaming|swings?|spins?|tilts?|comes?\s+into\s+(?:view|focus))\b/i;
/* A negation counts only when what it negates is text or the showing of it:
   "with no text anywhere" exempts its clause, "without delay" does not.
   What it negates ends where the next phrase starts, so "without a pause
   the word SALE appears" negates the pause, not the word. */
const NEGATION =
  /\b(?:no|not|never|without|nothing|avoid|free\s+of|(?:keep\s+)?clear\s+of)\b((?:\s+[\w'-]+){1,4})/gi;
const LEADING_ARTICLE = /^\s*(?:(?:a|an|the|any|more|extra|other|such)\s+)+/i;
const NEXT_PHRASE =
  /\s(?:a|an|the|this|that|these|those|as|while|when|then|but|so)\b[\s\S]*$/i;
const negatedWords = (after: string) =>
  after.replace(LEADING_ARTICLE, " ").replace(NEXT_PHRASE, "");
const CLAUSE = /[.;!?\n]+|,\s+/;

function negatesText(clause: string): boolean {
  return [...clause.matchAll(NEGATION)].some(([, after]) => {
    const negated = negatedWords(after);
    return (
      TEXT_NOUN.test(negated) ||
      SHOWING_VERB.test(negated) ||
      MAKING_VERB.test(negated) ||
      /\b(?:anything|any)\b/i.test(negated) ||
      /^\s*(?:anything|any)\b/i.test(after)
    );
  });
}

function clauseAsksForText(clause: string): boolean {
  if (negatesText(clause)) return false;
  if (WRITING_VERB.test(clause) || COPY_LABEL.test(clause)) return true;
  const onlyProductMark =
    TEXT_NOUN.test(clause) && !TEXT_NOUN.test(clause.replace(PRODUCT_MARK, ""));
  /* A clause whose only text is a logo or a label is about the product's
     own print, filmed as it is, unless something makes or places a mark. */
  if (onlyProductMark) {
    if (MAKING_VERB.test(clause) || RELETTERED_MARK.test(clause)) return true;
    const filmed =
      OWN_MARK.test(clause) ||
      PHYSICAL_MARK.test(clause) ||
      FILMED_MARK.test(clause);
    const placed =
      SCREEN_SPOT.test(clause) || (LOGO.test(clause) && END_PLACE.test(clause));
    return !filmed && placed;
  }
  if (CAPITALISED_WORD_AFTER_VERB.test(clause)) return true;
  if (!TEXT_NOUN.test(clause)) return false;
  if (ALWAYS_ON_SCREEN.test(clause)) return true;
  return SHOWING_VERB.test(clause);
}

/* What a negated list carries on after its first comma: "with no text,
   logos or watermarks anywhere" splits into "with no text" and "logos or
   watermarks anywhere", and the second part is still negated. A part made
   only of text nouns and these words continues the list. */
const LIST_FILLER =
  /\b(?:or|and|nor|any|added|extra|other|on-screen|onscreen|visible|anywhere|whatsoever|at\s+all|of\s+any\s+kind|in(?:\s+the)?\s+(?:frame|shot|scene|picture|video|clip))\b/gi;
const TEXT_NOUNS = new RegExp(TEXT_NOUN.source, "gi");

/* Where the last item of a list hands over to the rest of the sentence:
   "captions and watermarks while the camera orbits". */
const LIST_END =
  /\s(?:while|when|as|then|but|so|because|until|before|after|during|throughout|whilst)\b[\s\S]*$/i;

/* The negated list's items, or null when `clause` does not continue it;
   with them, whatever the clause goes on to say after the list. */
function continuedList(clause: string): { rest: string } | null {
  const tail = LIST_END.exec(clause);
  const items = tail ? clause.slice(0, tail.index) : clause;
  const left = items.replace(TEXT_NOUNS, " ").replace(LIST_FILLER, " ");
  if (!TEXT_NOUN.test(items) || /[\p{L}\d]/u.test(left)) return null;
  return { rest: tail?.[0] ?? "" };
}

export function asksForDrawnText(motionPrompt: string): boolean {
  if (QUOTED_WORDS.test(motionPrompt)) return true;
  let negatedList = false;
  return motionPrompt.split(CLAUSE).some((clause) => {
    const list = negatedList ? continuedList(clause) : null;
    if (list) {
      negatedList = !list.rest;
      return clauseAsksForText(list.rest);
    }
    negatedList = negatesText(clause);
    return clauseAsksForText(clause);
  });
}

/* Always in the negative prompt, whatever the model wrote: the model must
   draw no text, mark or watermark of its own (rubric H8). */
export const VIDEO_NEGATIVE_BASE =
  "on-screen text, letters, captions, subtitles, logos, watermarks, signage, warped or changed product shape, changed label, changed colour, extra products, people";

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** The actions `text` asks for, as ACTION_VERBS keys. */
export function actionsIn(text: string): string[] {
  return Object.entries(ACTION_VERBS)
    .filter(([, pattern]) => pattern.test(text))
    .map(([verb]) => verb);
}

/** The overlay windows for a clip of `durationS`: the contract's timings,
 *  with the end card held to the clip's last two seconds. */
export function overlayWindowsFor(
  durationS: number,
): Record<OverlayRole, OverlayWindow> {
  if (durationS === VIDEO_LIMITS.productDurationS) return OVERLAY_TIMINGS;
  const card = OVERLAY_TIMINGS["end-card"];
  const cardLength = card.endS - card.startS;
  const cardStart = Math.max(0, durationS - cardLength);
  return {
    headline: OVERLAY_TIMINGS.headline,
    logo: { ...OVERLAY_TIMINGS.logo, endS: cardStart },
    "end-card": { ...card, startS: cardStart, endS: durationS },
  };
}

/** The model's negative prompt with the base always first, cut at a comma
 *  so it fits VIDEO_LIMITS.negativePromptChars. */
export function withNegativeBase(negative: string): string {
  const seen = new Set<string>();
  const terms = [
    ...VIDEO_NEGATIVE_BASE.split(","),
    ...flat(negative).split(","),
  ]
    .map((t) => t.trim())
    .filter((t) => {
      const key = t.toLowerCase();
      if (!t || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  let out = "";
  for (const term of terms) {
    const next = out ? `${out}, ${term}` : term;
    if (next.length > VIDEO_LIMITS.negativePromptChars) break;
    out = next;
  }
  return out;
}

/** The plan with its whitespace tidied, the base negative terms in and
 *  the overlay windows set by code: the model never chooses timings. */
export function normalizeVideoPlan(
  plan: Pick<VideoPlan, "motionPrompt" | "negativePrompt" | "headline" | "cta">,
  durationS: number,
): VideoPlan {
  return {
    motionPrompt: flat(plan.motionPrompt),
    negativePrompt: withNegativeBase(plan.negativePrompt),
    headline: flat(plan.headline).replace(/[.]$/, ""),
    cta: flat(plan.cta).replace(/[.]$/, ""),
    overlays: overlayWindowsFor(durationS),
  };
}

/* The brief as its reader reads it: designer notes out (readerBrief), the
   title in. What it asks the buyer to do is read from this, never from a
   brief with sentences blanked (round 6, B10). */
function readerSource(context: DesignContext): string {
  return [readerBrief(context.briefText ?? ""), context.title ?? ""]
    .filter(Boolean)
    .join("\n");
}

export function videoPlanRules(
  context: DesignContext,
  durationS: number,
  aspect?: VideoAspect,
  endCardContact: string | null = null,
): VideoPlanRules {
  const briefText = context.briefText ?? "";
  const reader = readerSource(context);
  const contactSource = [
    reader,
    ...brandFacts(context.brandSummary),
    context.brandSummary.websiteUrl ?? "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    durationS,
    aspect,
    ledger: sequenceLedger(context, ""),
    actions: actionsIn(reader),
    contact: endCardContact?.trim() || null,
    designerWords: designerWords(briefText),
    goal: context.brandSummary.primaryGoal?.trim() || null,
    contactSource,
    statedNumbers: statedNumbersIn(contactSource),
  };
}

function timingProblems(plan: VideoPlan, durationS: number) {
  const problems: VideoPlanProblem[] = [];
  for (const role of OVERLAY_ROLES) {
    const w = plan.overlays?.[role];
    const fits =
      w &&
      [w.startS, w.endS, w.fadeInS, w.fadeOutS].every(Number.isFinite) &&
      w.startS >= 0 &&
      w.endS <= durationS + 1e-9 &&
      w.startS < w.endS &&
      w.fadeInS >= 0 &&
      w.fadeOutS >= 0 &&
      w.fadeInS + w.fadeOutS <= w.endS - w.startS;
    if (!fits) {
      problems.push({
        field: "overlays",
        rule: "timing",
        detail: `the ${role} overlay does not fit inside the ${durationS}s clip with its fades`,
      });
    }
  }
  const headline = plan.overlays?.headline;
  const card = plan.overlays?.["end-card"];
  if (headline && card && headline.endS > card.startS) {
    problems.push({
      field: "overlays",
      rule: "timing",
      detail: "the headline is still on screen when the end card arrives",
    });
  }
  if (card && Math.abs(card.endS - durationS) > 1e-9) {
    problems.push({
      field: "overlays",
      rule: "timing",
      detail: "the end card must hold to the last frame",
    });
  }
  return problems;
}

function lengthProblems(plan: VideoPlan): VideoPlanProblem[] {
  const problems: VideoPlanProblem[] = [];
  const over = (
    field: keyof VideoPlan,
    text: string,
    chars: number,
    wordLimit?: number,
  ) => {
    if (text.length > chars || (wordLimit && words(text) > wordLimit)) {
      problems.push({
        field,
        rule: "copy-length",
        detail: `the ${field} is ${text.length} characters and ${words(text)} words; it must be at most ${chars} characters${wordLimit ? ` and ${wordLimit} words` : ""}`,
      });
    }
  };
  over(
    "headline",
    plan.headline,
    VIDEO_LIMITS.headlineChars,
    VIDEO_LIMITS.headlineWords,
  );
  over("cta", plan.cta, VIDEO_LIMITS.ctaChars);
  over("motionPrompt", plan.motionPrompt, VIDEO_LIMITS.motionPromptChars);
  over("negativePrompt", plan.negativePrompt, VIDEO_LIMITS.negativePromptChars);
  return problems;
}

/* Actions that name a channel. The model may not write them (copy-guard.ts:
   no "WhatsApp us", no "DM us"), so a CTA is never asked to name one. */
const CHANNEL_ACTIONS = new Set(["whatsapp", "dm", "call", "email", "message"]);

/* The model's CTA names the brief's action. Channel actions are left to
   the owner's contact after it: "Order on WhatsApp" still needs "Order"
   from the model, and a brief whose every action is a channel takes any
   CTA that reads as an action. */
function ctaProblems(cta: string, actions: string[]): VideoPlanProblem[] {
  if (!cta) return [];
  const required = actions.filter((verb) => !CHANNEL_ACTIONS.has(verb));
  if (
    actions.length > 0 &&
    required.length === 0 &&
    (actionsIn(cta).length > 0 || GENERIC_CTA.test(cta))
  ) {
    return [];
  }
  if (actions.length === 0) {
    return GENERIC_CTA.test(cta)
      ? []
      : [
          {
            field: "cta",
            rule: "cta-action",
            detail: `the brief asks for no action, so the CTA "${cta}" must be a plain invitation such as "Shop now" or "Order yours"`,
          },
        ];
  }
  const said = actionsIn(cta);
  if (said.some((verb) => required.includes(verb))) return [];
  return [
    {
      field: "cta",
      rule: "cta-action",
      detail: `the CTA "${cta}" does not name the action the brief asks for (${required.join(", ")})`,
    },
  ];
}

/* The set's own check (ledger.ts inventedOn), one field at a time so the
   problem names the line to change. On the CTA a "now" or "today" asks the
   reader to act and promises nothing, as on a set's button. */
function inventedProblems(
  plan: VideoPlan,
  ledger: FactLedger,
): VideoPlanProblem[] {
  return (["headline", "cta"] as const).flatMap((field) => {
    const beat = {
      role: "cta",
      title: "",
      headline: field === "headline" ? plan.headline : "",
      subheadline: "",
      cta: field === "cta" ? plan.cta : "",
      footerLines: [],
      layout: "hero-center",
      showsImage: true,
      backgroundPrompt: "",
    } satisfies FrameBeat;
    return [...new Set(inventedOn(beat, ledger))].map((found) => ({
      field,
      rule: "invented-fact" as const,
      detail: `the ${field} says "${found}", which the brief and the brand profile never state`,
    }));
  });
}

const HIT_NAMES: Record<ContactHit["kind"], string> = {
  at: "an @",
  digits: "a number long enough to be a phone number",
  host: "a web address",
  word: "a platform or contact word",
};

/** How a contact-guard problem names itself, so planVideo can tell the
 *  problems stripping fixes from the ones it cannot. */
export const CONTACT_PROBLEM_MARK = "carries a contact:";

/* The model never writes a contact (copy-guard.ts): anything contact-like
   in its headline or CTA is refused, whether or not a source gives it. */
function contactGuardProblems(
  plan: VideoPlan,
  rules: VideoPlanRules,
): VideoPlanProblem[] {
  return (["headline", "cta"] as const).flatMap((field) => {
    const hits = contactHitsIn(plan[field] ?? "", rules);
    if (hits.length === 0) return [];
    const found = [
      ...new Set(hits.map((h) => `"${h.text}" (${HIT_NAMES[h.kind]})`)),
    ];
    return [
      {
        field,
        rule: "invented-fact" as const,
        detail: `the ${field} ${CONTACT_PROBLEM_MARK} ${found.join(", ")}. Write it with no contact at all: no phone number, web address, email, @ or handle, and no platform or channel name such as WhatsApp, Instagram, DM or call. The end card adds the owner's own contact after the CTA.`,
      },
    ];
  });
}

/* A CTA code can stand behind when the model's had to be cut away: the
   brief's own action as a plain invitation. Channel actions have no verb a
   contact-free CTA may use, so they invite a message, and the owner's contact
   after it names the channel. */
const FALLBACK_CTA: Record<string, string> = {
  order: "Order now",
  book: "Book now",
  buy: "Buy now",
  shop: "Shop now",
  visit: "Visit us",
  reserve: "Reserve now",
  register: "Sign up now",
  join: "Join us",
  try: "Try it today",
  download: "Download now",
  subscribe: "Subscribe now",
  claim: "Claim yours",
  enrol: "Apply now",
  pickup: "Order for pickup",
  deliver: "Order for delivery",
  follow: "Follow us",
  message: "Message us",
  whatsapp: "Message us",
  dm: "Message us",
  call: "Get in touch",
  email: "Get in touch",
};

export function fallbackCta(actions: string[]): string {
  const action =
    actions.find(
      (a) => !["whatsapp", "dm", "call", "email", "message"].includes(a),
    ) ?? actions[0];
  return (action && FALLBACK_CTA[action]) || "Shop now";
}

type CarriesContact = (text: string) => boolean;
const guardFor =
  (rules: VideoPlanRules): CarriesContact =>
  (text) =>
    contactHitsIn(text, rules).length > 0;

/**
 * After the one repair, a headline or CTA that still carries a contact is
 * stripped rather than refused: the clauses with a contact are cut out
 * (stripContacts). A CTA left with nothing, or no longer naming the
 * brief's action, becomes fallbackCta; a headline left with nothing
 * becomes the brief's own name for the offering, or the brand's name.
 * Nothing the model wrote around a contact survives in its clause.
 * `carries` is the guard by default; finalizeVideoPlan passes the second
 * check, so a contact only that check sees is stripped the same way.
 */
export function stripContactCopy(
  plan: VideoPlan,
  rules: VideoPlanRules,
  { offering, brandName }: { offering: string | null; brandName: string },
  carries: CarriesContact = guardFor(rules),
): VideoPlan {
  const guardSees = guardFor(rules);
  const clean = (text: string) =>
    text &&
    !carries(text) &&
    !guardSees(text) &&
    text.length <= VIDEO_LIMITS.headlineChars &&
    words(text) <= VIDEO_LIMITS.headlineWords;
  let headline = plan.headline;
  if (carries(headline)) {
    headline =
      [
        stripContacts(headline, carries, rules),
        offering?.trim() ?? "",
        brandName.trim(),
      ].find(clean) ?? "";
  }
  let cta = plan.cta;
  if (carries(cta)) {
    const stripped = stripContacts(cta, carries, rules);
    cta =
      stripped && ctaProblems(stripped, rules.actions).length === 0
        ? stripped
        : fallbackCta(rules.actions);
  }
  return { ...plan, headline, cta };
}

/* inventedContacts on one line, against what the sources give. */
function secondCheck(rules: VideoPlanRules) {
  return (text: string) => [
    ...new Set(inventedContacts(text, rules.contactSource)),
  ];
}

/**
 * The second line of defence on the model's own copy, after the guard:
 * inventedContacts reads the headline and the CTA against the sources. A
 * contact only this check sees is stripped like one the guard sees (round
 * 5, L10): it is the model's fault, so the owner is never told to change
 * the brief. Problems come back only when stripping cannot clear the copy.
 * The owner's end-card contact is printed on its own line, never joined to
 * this copy, and is never read by it: it is a stated fact by definition
 * (Addendum F).
 */
export function finalizeVideoPlan(
  plan: VideoPlan,
  rules: VideoPlanRules,
  names: { offering: string | null; brandName: string } = {
    offering: null,
    brandName: "",
  },
): { plan: VideoPlan; problems: VideoPlanProblem[] } {
  const invented = secondCheck(rules);
  const carries = (text: string) => invented(text).length > 0;
  const model = (["headline", "cta"] as const).some((f) => carries(plan[f]))
    ? stripContactCopy(plan, rules, names, carries)
    : plan;
  const problems: VideoPlanProblem[] = (["headline", "cta"] as const).flatMap(
    (field) =>
      invented(model[field]).map((found) => ({
        field,
        rule: "invented-fact" as const,
        detail: `the final ${field} gives "${found}", a contact the brief and the brand profile never give`,
      })),
  );
  if (model !== plan) {
    problems.push(
      ...validateVideoPlan(model, rules).filter(
        (p) => p.field === "headline" || p.field === "cta",
      ),
    );
  }
  return { plan: model, problems };
}

/** The model's CTA against one line of the end card's pill, measured
 *  (end-card-fit.ts): a CTA that wraps is sent to the repair like any
 *  other length problem. */
export async function ctaFitProblems(
  plan: VideoPlan,
  rules: VideoPlanRules,
  fit: EndCardFit,
): Promise<VideoPlanProblem[]> {
  const cta = plan.cta.trim();
  if (!cta || cta.length > VIDEO_LIMITS.ctaChars || (await fit(cta))) {
    return [];
  }
  return [
    {
      field: "cta",
      rule: "copy-length",
      detail: `the cta "${cta}" does not fit on one line of the end card in this format; keep it to about ${endCardCtaChars(rules.aspect)} characters`,
    },
  ];
}

/* Share of a line's own words a source gives past which the line only
   repeats that source: the ownerGoals rule a set is held to. */
const SOURCE_SHARE = 0.75;

function repeats(line: string, source: string | null): boolean {
  if (!source) return false;
  const lineWords = contentStems(line);
  const sourceWords = contentStems(source);
  if (lineWords.size === 0 || sourceWords.size < 2) return false;
  const shared = [...lineWords].filter((w) => sourceWords.has(w)).length;
  return shared >= 2 && shared / lineWords.size >= SOURCE_SHARE;
}

function ownerNoteProblems(
  plan: VideoPlan,
  rules: VideoPlanRules,
): VideoPlanProblem[] {
  return (["headline", "cta"] as const).flatMap((field) => {
    const text = plan[field];
    if (!text) return [];
    const why =
      opensOnDesignerNote(text) || isDesignerInstruction(text)
        ? "opens on a note to the designer"
        : OWNER_ADDRESS.test(text)
          ? "talks to the owner, not the buyer"
          : repeats(text, rules.designerWords)
            ? "repeats the brief's note to the designer"
            : repeats(text, rules.goal)
              ? "is the brand's own goal, written to the owner"
              : null;
    return why
      ? [
          {
            field,
            rule: "owner-note" as const,
            detail: `the ${field} "${text}" ${why}; say what the buyer gets or does`,
          },
        ]
      : [];
  });
}

/** Every rule `plan` breaks, in a fixed order; empty when it may ship. */
export function validateVideoPlan(
  plan: VideoPlan,
  rules: VideoPlanRules,
): VideoPlanProblem[] {
  const empty = (["motionPrompt", "headline", "cta"] as const)
    .filter((field) => !plan[field]?.trim())
    .map((field) => ({
      field,
      rule: "empty" as const,
      detail: `the ${field} is empty`,
    }));
  const drawn: VideoPlanProblem[] = asksForDrawnText(plan.motionPrompt)
    ? [
        {
          field: "motionPrompt",
          rule: "drawn-text",
          detail:
            "the motion prompt asks the video model to show text, a logo or a caption; describe camera and product motion only",
        },
      ]
    : [];
  return [
    ...empty,
    ...lengthProblems(plan),
    ...timingProblems(plan, rules.durationS),
    ...ctaProblems(plan.cta, rules.actions),
    ...inventedProblems(plan, rules.ledger),
    ...contactGuardProblems(plan, rules),
    ...ownerNoteProblems(plan, rules),
    ...drawn,
  ];
}

/** One plain sentence for the logs and the eval, never for the owner: the
 *  owner sees VIDEO_FAILURE_COPY.plan. */
export function planRefusalReason(problems: VideoPlanProblem[]): string {
  return problems.map((p) => `${p.rule}: ${p.detail}`).join("; ");
}
