import { VIDEO_LIMITS } from "@/lib/video/contract";

/**
 * The end card's contact is the owner's (Addendum F): typed or confirmed in
 * the "Contact on the end card" field and printed verbatim. Code never
 * picks one out of the brief, so the only checks are these two: that it is
 * shaped like one contact, and that it fits one line of the end card.
 *
 * Shape is held tight on purpose. The value is printed on a public ad as
 * typed, so a sentence ("Order on WhatsApp today"), two contacts, or a line
 * break is refused with a plain reason rather than printed.
 */

export const END_CARD_CONTACT_FIELD = "Contact on the end card";

export type OwnerContactKind = "phone" | "email" | "web" | "handle";

export interface OwnerContact {
  /** Exactly what the end card prints: the owner's text, ends trimmed. */
  text: string;
  kind: OwnerContactKind;
}

/** True when the text stays on one line of the end card. Declared
 *  here, not in end-card-fit.ts, so a caller that only checks shape (the
 *  brand-contacts read) never pulls the renderer into its route. */
export type EndCardFit = (text: string) => Promise<boolean>;

export type OwnerContactCheck =
  | { ok: true; contact: OwnerContact | null }
  | { ok: false; error: string };

const CHANNEL_NAME =
  "whats\\s?app|wa|call|phone|tel|mobile|text|sms|instagram|insta|ig|tiktok|tik\\s?tok|x|twitter|facebook|fb|snapchat|snap|telegram|youtube|threads|linkedin|e-?mail|mail|web|website|site|online|dm";
/* Channel names a bare handle may follow: "Instagram zoborepublic". */
const PLATFORM_NAME =
  /^(?:instagram|insta|ig|tiktok|tik\s?tok|x|twitter|facebook|fb|snapchat|snap|telegram|youtube|threads|linkedin)$/i;
/* "WhatsApp", "Call/WhatsApp", "Call or WhatsApp", then a colon, a dash or
   a space before the contact. */
const LABELLED = new RegExp(
  `^((?:${CHANNEL_NAME})(?:\\s*(?:/|&|,|\\bor\\b)\\s*(?:${CHANNEL_NAME}))*)(?:\\s*[:–—-]\\s*|\\s+)(.+)$`,
  "i",
);

const PHONE = /^\+?\(?\d[\d\s().-]*\d$/;
/* A dialled number starts with its trunk 0 or a +: "2026 2027 2028" is
   years, not a phone (owner-contact round 1, L12). */
const PHONE_START = /^(?:\+|\(?0)/;
const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15;
const EMAIL =
  /^[a-z0-9][a-z0-9._%+-]*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
/* A path segment may open with @, as a profile link does on TikTok, Medium
   and Threads ("tiktok.com/@zobofresh"); the prefill offers such links, so
   the field must take them (integration round 1 L1). Nowhere else: an @
   after a path character is how an address is made to look like another. */
const WEB =
  /^(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/@?[\w\-.~%?=&#+]*)*$/i;
/* Any two-letter ending is a country's; longer ones only where a business
   is likely to be. "Order.now" and "Thanks.bye" are words with a dot. */
const GENERIC_TLDS = new Set([
  "com",
  "net",
  "org",
  "biz",
  "info",
  "shop",
  "store",
  "online",
  "site",
  "website",
  "africa",
  "app",
  "dev",
  "page",
  "link",
  "xyz",
  "art",
  "design",
  "studio",
  "fashion",
  "beauty",
  "boutique",
  "clothing",
  "food",
  "cafe",
  "restaurant",
  "pizza",
  "bar",
  "kitchen",
  "farm",
  "health",
  "fitness",
  "salon",
  "spa",
  "events",
  "media",
  "agency",
  "photography",
  "music",
  "blog",
  "news",
  "live",
  "life",
  "world",
  "global",
  "group",
  "company",
  "business",
  "services",
  "solutions",
  "tech",
  "edu",
  "gov",
]);
const AT_HANDLE = /^@[a-z0-9_](?:[a-z0-9_.]*[a-z0-9_])?$/i;
const BARE_HANDLE = /^[a-z0-9_](?:[a-z0-9_.]*[a-z0-9_])?$/i;
const MAX_HANDLE_CHARS = 31;
/* A bare handle after a platform's name is read only when it is long
   enough not to be a word ("Instagram lol", "Instagram scam"). */
const MIN_BARE_HANDLE_CHARS = 5;
/* "X" is also a letter and a word ("x marks"): after it, only an @handle. */
const AMBIGUOUS_PLATFORM = /^x$/i;
const CONTROL = /\p{Cc}|[\u2028\u2029]/u;

/* A host whose ending is a country's or a known business ending, and with
   no punycode label: an xn-- label is how a look-alike domain is typed. */
function knownHost(host: string): boolean {
  const labels = host.toLowerCase().split(".");
  if (labels.some((l) => l.startsWith("xn--"))) return false;
  const tld = labels[labels.length - 1];
  return tld.length === 2 || GENERIC_TLDS.has(tld);
}

function isWebAddress(value: string): boolean {
  const rest = value.replace(/^https?:\/\//i, "");
  const slash = rest.indexOf("/");
  const host = slash < 0 ? rest : rest.slice(0, slash);
  const path = slash < 0 ? "" : rest.slice(slash);
  return knownHost(host) && !path.split(/[/?#]/).includes("..");
}

/** The kind of one bare contact, or null when `value` is not one. A bare
 *  handle with no @ counts only after a platform's name. */
function kindOf(
  value: string,
  afterPlatform: boolean,
): OwnerContactKind | null {
  if (PHONE.test(value)) {
    const digits = value.replace(/\D/g, "").length;
    return digits >= MIN_PHONE_DIGITS &&
      digits <= MAX_PHONE_DIGITS &&
      PHONE_START.test(value)
      ? "phone"
      : null;
  }
  if (EMAIL.test(value)) return knownHost(value.split("@")[1]) ? "email" : null;
  if (value.length <= MAX_HANDLE_CHARS && AT_HANDLE.test(value)) {
    return "handle";
  }
  if (WEB.test(value) && /[a-z]/i.test(value)) {
    return isWebAddress(value) ? "web" : null;
  }
  if (
    afterPlatform &&
    value.length >= MIN_BARE_HANDLE_CHARS &&
    value.length < MAX_HANDLE_CHARS &&
    BARE_HANDLE.test(value) &&
    /[a-z]/i.test(value)
  ) {
    return "handle";
  }
  return null;
}

const SHAPE_ERROR = `${END_CARD_CONTACT_FIELD} must be one phone number, @handle, email or web address, for example "0809 111 2222", "WhatsApp 0809 111 2222", "@zoborepublic" or "zoborepublic.ng".`;

/** `raw` held to the shape of one contact. Absent or blank is no contact. */
export function parseOwnerContact(raw: unknown): OwnerContactCheck {
  if (raw === undefined || raw === null) return { ok: true, contact: null };
  if (typeof raw !== "string") {
    return { ok: false, error: `${END_CARD_CONTACT_FIELD} must be text.` };
  }
  const text = raw.trim();
  if (!text.replace(/\p{Cf}/gu, "").trim()) return { ok: true, contact: null };
  if (CONTROL.test(text)) {
    return {
      ok: false,
      error: `${END_CARD_CONTACT_FIELD} must be on one line.`,
    };
  }
  if (text.length > VIDEO_LIMITS.endCardContactChars) {
    return {
      ok: false,
      error: `${END_CARD_CONTACT_FIELD} is ${text.length} characters; keep it to ${VIDEO_LIMITS.endCardContactChars}.`,
    };
  }
  const bare = kindOf(text, false);
  if (bare) return { ok: true, contact: { text, kind: bare } };
  const labelled = LABELLED.exec(text);
  if (labelled) {
    const [, label, value] = labelled;
    const names = label.split(/\s*(?:\/|&|,|\bor\b)\s*/i);
    const platforms = names.filter((n) => PLATFORM_NAME.test(n.trim()));
    const kind = kindOf(
      value.trim(),
      platforms.some((n) => !AMBIGUOUS_PLATFORM.test(n.trim())),
    );
    if (kind) return { ok: true, contact: { text, kind } };
  }
  return { ok: false, error: SHAPE_ERROR };
}

/**
 * The owner's contact as the route and the job accept it: contact-shaped
 * (parseOwnerContact) and on one line of the end card's contact line (the
 * line under the CTA pill) for this aspect, as `fit` (endCardFitsFor's
 * `contact`) measures it with the brand's body face.
 */
export async function checkEndCardContact(
  raw: unknown,
  fit: EndCardFit,
): Promise<OwnerContactCheck> {
  const shaped = parseOwnerContact(raw);
  if (!shaped.ok || !shaped.contact) return shaped;
  if (!(await fit(shaped.contact.text))) {
    return {
      ok: false,
      error: `${END_CARD_CONTACT_FIELD} "${shaped.contact.text}" is too long for one line of the end card in this format. Shorten it, for example to the number or handle alone.`,
    };
  }
  return shaped;
}
