import type {
  VideoBrandContact,
  VideoBrandContactsBody,
} from "@/lib/video/contract";
import { type ContactChannel, contactsIn } from "./contacts";
import { parseOwnerContact } from "./owner-contact";

/**
 * The brand profile's own contacts, for the "Contact on the end card" field
 * to prefill from (Addendum F). The profile keeps no phone or handle field
 * of its own: its contacts are the website (brands.website_url) and the
 * social profile and WhatsApp links among its helpful links
 * (brands.helpful_links, "Drive folder, socials, press").
 *
 * Helpful links are free text, and the prefill is where most owners stop
 * reading, so only a link that is plainly the brand's own account is
 * offered (owner-contact round 1, M15):
 * - a profile URL on a known platform, or a wa.me link. A post, reel,
 *   share or video URL names a piece of content, not an account, so its
 *   path ("/p/", "/reel/", "/share/") is never read as a handle;
 * - never a number, @handle or email written in prose ("my personal number
 *   for the agency 0803..."): prose cannot say whose it is;
 * - never a link the owner labels as someone else's ("Competitor we like:").
 */

const ORDER: ContactChannel[] = [
  "whatsapp",
  "phone",
  "instagram",
  "tiktok",
  "x",
  "facebook",
  "snapchat",
  "threads",
  "telegram",
  "youtube",
  "linkedin",
  "handle",
  "email",
  "web",
];

type ProfileContacts = {
  websiteUrl: string | null;
  helpfulLinks: string | null;
};

type ProfileChannel = Exclude<
  VideoBrandContact["channel"],
  "whatsapp" | "phone" | "email" | "web" | "handle"
>;

/* How each platform writes an account's URL: the segments before the
   handle, and whether the handle carries its own @ ("tiktok.com/@zobo"). */
const PROFILE_HOSTS: Record<
  string,
  { channel: ProfileChannel; prefix?: string[]; at?: boolean }
> = {
  "instagram.com": { channel: "instagram" },
  "tiktok.com": { channel: "tiktok", at: true },
  "x.com": { channel: "x" },
  "twitter.com": { channel: "x" },
  "facebook.com": { channel: "facebook" },
  "fb.com": { channel: "facebook" },
  "threads.net": { channel: "threads", at: true },
  "threads.com": { channel: "threads", at: true },
  "t.me": { channel: "telegram" },
  "youtube.com": { channel: "youtube", at: true },
  "snapchat.com": { channel: "snapchat", prefix: ["add"] },
  "linkedin.com": { channel: "linkedin", prefix: ["company"] },
};

/* Path segments that name a page of the platform, not an account. */
const RESERVED_SEGMENTS = new Set([
  "about",
  "accounts",
  "c",
  "channel",
  "direct",
  "events",
  "explore",
  "gaming",
  "groups",
  "hashtag",
  "help",
  "home",
  "i",
  "intent",
  "joinchat",
  "legal",
  "live",
  "login",
  "marketplace",
  "music",
  "p",
  "pages",
  "permalink.php",
  "photo",
  "photos",
  "playlist",
  "posts",
  "privacy",
  "profile.php",
  "reel",
  "reels",
  "results",
  "s",
  "search",
  "share",
  "sharer",
  "sharer.php",
  "shorts",
  "status",
  "stories",
  "story",
  "story.php",
  "t",
  "tag",
  "tags",
  "tv",
  "user",
  "video",
  "videos",
  "watch",
]);

const HANDLE = /^[a-z0-9_](?:[a-z0-9_.]*[a-z0-9_])?$/i;
const MAX_HANDLE_CHARS = 30;
const WA_NUMBER = /^\d{7,15}$/;

/* A label that says the link is someone else's, or a reference rather
   than somewhere to send a buyer. */
const OTHERS_LABEL =
  /\b(?:competitors?|competition|rivals?|inspo|inspiration|references?|similar|mood|examples?|agency|agencies|friends?|partners?|personal|clients?|liked?|loves?|loved|admire[ds]?|not\s+ours)\b/i;

/* Items of the helpful-links text: lines, and lists on one line. */
const ITEM_SPLIT = /\n|;|\s\|\s|,\s+/;
const TOKEN_SPLIT = /\s+/;

function urlOf(token: string): URL | null {
  const raw = token.replace(/[.,!?)\]]+$/, "").replace(/^[(<[]+/, "");
  if (!/^(?:https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}\//i.test(raw)) return null;
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

/** The account a profile URL or wa.me link names, as the end card would
 *  print it; null for any other link. */
export function profileContactOf(token: string): VideoBrandContact | null {
  const url = urlOf(token);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
  const segments = url.pathname.split("/").filter(Boolean);
  if (host === "wa.me") {
    return segments.length === 1 && WA_NUMBER.test(segments[0])
      ? { channel: "whatsapp", value: `wa.me/${segments[0]}` }
      : null;
  }
  const platform = PROFILE_HOSTS[host];
  if (!platform) return null;
  const prefix = platform.prefix ?? [];
  if (
    segments.length !== prefix.length + 1 ||
    prefix.some((p, i) => segments[i].toLowerCase() !== p)
  ) {
    return null;
  }
  const segment = segments[prefix.length];
  if (platform.at && !segment.startsWith("@")) return null;
  const handle = platform.at ? segment.slice(1) : segment;
  if (
    RESERVED_SEGMENTS.has(handle.toLowerCase()) ||
    handle.length > MAX_HANDLE_CHARS ||
    !HANDLE.test(handle)
  ) {
    return null;
  }
  return { channel: platform.channel, value: `@${handle}` };
}

function helpfulLinkContacts(text: string): VideoBrandContact[] {
  return text.split(ITEM_SPLIT).flatMap((item) => {
    const tokens = item.trim().split(TOKEN_SPLIT).filter(Boolean);
    return tokens.flatMap((token, i) => {
      const contact = profileContactOf(token);
      if (!contact || OTHERS_LABEL.test(tokens.slice(0, i).join(" "))) {
        return [];
      }
      return [contact];
    });
  });
}

/* The website field is the brand's own by definition: a platform URL there
   is its account, anything else its site. */
function websiteContacts(url: string | null): VideoBrandContact[] {
  const raw = url?.trim();
  if (!raw) return [];
  const profile = profileContactOf(raw.endsWith("/") ? raw : `${raw}/`);
  if (profile) return [profile];
  const site = contactsIn(raw).find((c) => c.channel === "web");
  return site ? [{ channel: "web", value: site.value }] : [];
}

export function brandContactsOf(
  brand: ProfileContacts,
): VideoBrandContactsBody {
  const found = [
    ...websiteContacts(brand.websiteUrl),
    ...helpfulLinkContacts(brand.helpfulLinks ?? ""),
  ];
  const seen = new Set<string>();
  const contacts: VideoBrandContact[] = [];
  for (const contact of found) {
    const key = contact.value.toLowerCase();
    const shaped = parseOwnerContact(contact.value);
    if (seen.has(key) || !shaped.ok || !shaped.contact) continue;
    seen.add(key);
    contacts.push(contact);
  }
  contacts.sort((a, b) => ORDER.indexOf(a.channel) - ORDER.indexOf(b.channel));
  return { contacts };
}
