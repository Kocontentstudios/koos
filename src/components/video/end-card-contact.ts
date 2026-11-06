/**
 * "Contact on the end card" (rubric Addendum F): the one contact the owner
 * puts on the video's last frame. The server holds it to one contact's shape
 * and one line of the end card; this side only picks the prefill, says how
 * it will read, and decides which server refusals are about the field.
 */
import {
  VIDEO_LIMITS,
  type VideoBrandContact,
  type VideoBrandContactsBody,
} from "@/lib/video/contract";

export const CONTACT_FIELD = "Contact on the end card";

/* A buyer who sees an ad on a phone acts fastest on a number, then on the
   account the ad came from, then on a site. Email last: it is the slowest
   reply and the longest line. */
const SOCIAL: ReadonlySet<VideoBrandContact["channel"]> = new Set([
  "handle",
  "instagram",
  "tiktok",
  "x",
  "facebook",
  "threads",
  "snapchat",
  "telegram",
  "youtube",
  "linkedin",
]);

function rank(channel: VideoBrandContact["channel"]): number {
  if (channel === "whatsapp") return 0;
  if (channel === "phone") return 1;
  if (SOCIAL.has(channel)) return 2;
  if (channel === "web") return 3;
  return 4;
}

/** The profile's contacts, best first, each value once. Stable within a
 *  rank, so the server's own order breaks ties. */
export function rankContacts(
  contacts: readonly VideoBrandContact[],
): VideoBrandContact[] {
  const seen = new Set<string>();
  return contacts
    .map((contact, index) => ({ contact, index }))
    .filter(({ contact }) => {
      const key = contact.value.trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        rank(a.contact.channel) - rank(b.contact.channel) || a.index - b.index,
    )
    .map(({ contact }) => ({ ...contact, value: contact.value.trim() }));
}

const CHANNELS: ReadonlySet<string> = new Set([
  "whatsapp",
  "phone",
  "email",
  "web",
  ...SOCIAL,
]);

/** The route's body read strictly: anything that is not a known channel
 *  with a printable one-line value is dropped, never shown. */
export function brandContactsFrom(body: unknown): VideoBrandContact[] | null {
  if (!body || typeof body !== "object") return null;
  const { contacts } = body as Partial<VideoBrandContactsBody>;
  if (!Array.isArray(contacts)) return null;
  return contacts.filter(
    (c): c is VideoBrandContact =>
      !!c &&
      typeof c === "object" &&
      CHANNELS.has((c as VideoBrandContact).channel) &&
      typeof (c as VideoBrandContact).value === "string" &&
      (c as VideoBrandContact).value.trim().length > 0 &&
      (c as VideoBrandContact).value.length <=
        VIDEO_LIMITS.endCardContactChars &&
      !/[\r\n]/.test((c as VideoBrandContact).value),
  );
}

/* The server's refusal names the field first ("Contact on the end card
   must be...", "...is too long for one line..."). Only that sentence is
   shown beside the field; any other 400 text stays house copy (H3). */
const MAX_REFUSAL_CHARS = 320;

export function isContactRefusal(message: unknown): message is string {
  return (
    typeof message === "string" &&
    message.startsWith(CONTACT_FIELD) &&
    message.length <= MAX_REFUSAL_CHARS &&
    !/[\r\n<>]/.test(message)
  );
}

/* Stands in for the model's call to action, which is not written until the
   video is planned. */
export const SAMPLE_CTA = "Order now";

export interface EndCardPreview {
  /** The pill: the model's call to action, never the contact. */
  cta: string;
  /** The line under the pill: the owner's contact verbatim, or nothing. */
  contact: string | null;
}

/** The end card's two lines with this contact (ownerContact round 2, B11
 *  and B12): the call to action keeps the pill on every format, and the
 *  owner's contact, or nothing, sits on the line under it. */
export function endCardPreview(
  contact: string,
  noContact: boolean,
): EndCardPreview {
  return { cta: SAMPLE_CTA, contact: endCardContactFor(contact, noContact) };
}

/** What is sent: the owner's text, ends trimmed, or nothing. */
export function endCardContactFor(
  contact: string,
  noContact: boolean,
): string | null {
  if (noContact) return null;
  const text = contact.trim();
  return text ? text : null;
}
