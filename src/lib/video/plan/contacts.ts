/**
 * Reading the contacts a source gives: phone numbers, emails, web
 * addresses and handles. Two callers use it. inventedContacts checks the
 * model's headline and CTA against the brief and the profile as a second
 * line of defence: the model never writes a contact (copy-guard.ts), so a
 * hit here means the guard has a gap. contactsIn reads the profile's own
 * contacts for the form's prefill (brand-contacts.ts). Nothing here picks
 * the end card's contact: that is the owner's (owner-contact.ts).
 *
 * Everything is compared without regard to case: an end card is often
 * written in capitals, and a brief may write its own site that way.
 */

const PHONE_RUN = /\+?\d[\d\s().-]{5,}\d/g;
/* "500 - 1000 ml" and "8.00 - 22.00" are ranges: a spaced dash between two
   groups splits them into their ends. "0809 - 111 - 2222" has three groups,
   which no range has, so it stays one number. */
const RANGE_DASH = /\s+[-–—]\s+/;
const MIN_PHONE_DIGITS = 7;
const EMAIL = /[a-z0-9][a-z0-9._%+-]*@(?:[a-z0-9-]+\.)+[a-z]{2,}/gi;
const WEB_ADDRESS =
  /\b(https?:\/\/)?(www\.)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(\/[^\s]*)?/gi;
const AT_HANDLE = /(?:^|[^\w@.])@([a-z0-9_](?:[a-z0-9_.]*[a-z0-9_])?)/gi;
const HANDLE_CHARS = "[a-z0-9_](?:[a-z0-9_.]*[a-z0-9_])?";

export type Platform =
  | "instagram"
  | "tiktok"
  | "x"
  | "facebook"
  | "threads"
  | "snapchat"
  | "telegram"
  | "youtube"
  | "linkedin";

/* How copy names each platform, as a label before a handle and anywhere
   in a source. */
const PLATFORM_NAMES: Record<Platform, string> = {
  instagram: "instagram|insta|ig",
  tiktok: "tik\\s?tok",
  x: "twitter|x(?=\\s*:)",
  facebook: "facebook|fb",
  threads: "threads",
  snapchat: "snapchat|snap",
  telegram: "telegram",
  youtube: "youtube",
  linkedin: "linkedin",
};
const PLATFORMS = Object.keys(PLATFORM_NAMES) as Platform[];
export const namesPlatform = (platform: Platform, text: string) =>
  new RegExp(`\\b(?:${PLATFORM_NAMES[platform]})\\b`, "i").test(text);

export function platformOfLabel(label: string): Platform | null {
  const word = label.replace(/\s+/g, "");
  if (/^x$/i.test(word)) return "x";
  return (
    PLATFORMS.find((p) =>
      new RegExp(`^(?:${PLATFORM_NAMES[p]})$`, "i").test(word),
    ) ?? null
  );
}

/* Platform names that are everyday words ("Snap pics.", "Threads of
   hibiscus"): a handle after one needs an explicit colon, dash or @. */
const EVERYDAY_LABEL = /^(?:snap|threads)$/i;

/* A bare word is a handle only where it is labelled as one: "Instagram:
   zoborepublic", "IG zoborepublic.", "TikTok - zobo.ng", "TikTok @zobo".
   Without a colon, a dash or an @ the word must end the clause, so "Make
   an IG zobo promo" names no handle: a word that merely follows a
   platform's name is not one, or any handle built from the product name
   would pass. */
const LABELLED_HANDLE = new RegExp(
  `\\b(${PLATFORMS.map((p) => PLATFORM_NAMES[p]).join("|")})\\b(\\s+(?:handle|page|account|username|id))?(?:\\s*([:–—])\\s*|\\s+(-)\\s+|\\s+)(@?)(${HANDLE_CHARS})(?![\\w/@]|\\.\\w)`,
  "gi",
);
/* The owner's own words in the other order: "follow zoborepublic on
   Instagram". Only after a verb that asks the reader to look an account
   up, so "fresh zobo on Instagram" names no handle. */
const HANDLE_ON_PLATFORM = new RegExp(
  `\\b(?:follow|find|search|search\\s+for|add|check\\s+out|look\\s+up)\\s+(?:us\\s+(?:at|as)\\s+)?@?(${HANDLE_CHARS})\\s+on\\s+(${PLATFORMS.map((p) => PLATFORM_NAMES[p]).join("|")})\\b`,
  "gid",
);
const ENDS_CLAUSE = /^\s*(?:$|[.,;!?)\n])/;
const NOT_A_HANDLE = new Set(
  "and or the us on at for page handle account of in is with today now it this that them me you yours here there more link bio daily too first worthy ready famous official live story stories reels post posts feed shop dm dms inbox".split(
    " ",
  ),
);

/* Hosts where the path is the account: instagram.com/zoborepublic and
   instagram.com/otherbrand are two different businesses. */
export const SOCIAL_HOSTS: Record<string, Platform | null> = {
  "instagram.com": "instagram",
  "tiktok.com": "tiktok",
  "x.com": "x",
  "twitter.com": "x",
  "facebook.com": "facebook",
  "fb.com": "facebook",
  "threads.net": "threads",
  "snapchat.com": "snapchat",
  "youtube.com": "youtube",
  "linkedin.com": "linkedin",
  "t.me": "telegram",
  "linktr.ee": null,
  "pinterest.com": null,
  "selar.co": null,
  "paystack.shop": null,
  "wa.me": null,
};
const isSocialHost = (h: string) => Object.hasOwn(SOCIAL_HOSTS, h);

/* Path segments that only say what kind of account follows:
   youtube.com/c/<name>, linkedin.com/company/<name>. */
const ACCOUNT_PREFIX: Record<string, ReadonlySet<string>> = {
  "youtube.com": new Set(["c", "channel", "user"]),
  "linkedin.com": new Set(["company", "in", "school", "showcase"]),
  "facebook.com": new Set(["pages", "groups"]),
  "fb.com": new Set(["pages", "groups"]),
};

/* Top-level domains copy is likely to carry. A web address in copy ends on
   one, or on a two-letter country code; "Fresh.Cold.Yours." is three
   words, not an address. */
export const GENERIC_TLDS: ReadonlySet<string> = new Set(
  "com net org info biz io co app dev ai shop store online site xyz me tv ly cc africa page link live blog tech digital agency studio design food cafe restaurant menu pizza delivery market club world global life fashion beauty boutique salon fit fitness health care clinic church school academy edu gov bar sale deals buzz art top vip ink one pro plus hub fun space website wiki news media events works solutions services group company consulting coffee kitchen bakery wine beer catering yoga dental law finance money gallery photos tours travel hotel wedding clothing shoes jewelry makeup skin hair spa tickets games farm garden house homes realty estate properties cars auto gifts flowers".split(
    " ",
  ),
);
/* Two-letter endings that are also everyday English words: "Hot.Cold.Go"
   and "Dive.In" are slogans unless a scheme, a www or a path says
   otherwise. */
export const ENGLISH_TWO_LETTER: ReadonlySet<string> = new Set(
  "am an as at be by do go he if in is it my no of on or so to up us we".split(
    " ",
  ),
);

/** The national form of a phone number's digits: "+234 803..." and
 *  "0803..." are one number. */
export function phoneDigits(run: string): string | null {
  let digits = run.replace(/\D/g, "");
  if (digits.length < MIN_PHONE_DIGITS) return null;
  if (digits.startsWith("234") && digits.length >= 12) {
    digits = `0${digits.slice(3)}`;
  }
  return digits;
}

interface PhoneMention {
  written: string;
  digits: string;
  index: number;
}

/** Each phone number in `text` as written, with its digits. */
function phoneRunsIn(text: string): PhoneMention[] {
  return [...text.matchAll(PHONE_RUN)].flatMap((m) => {
    const parts = m[0].split(RANGE_DASH);
    const groups = parts.length === 2 ? parts : [m[0]];
    let offset = m.index ?? 0;
    return groups.flatMap((part) => {
      const index = text.indexOf(part, offset);
      offset = index + part.length;
      const digits = phoneDigits(part);
      return digits ? [{ written: part.trim(), digits, index }] : [];
    });
  });
}

const host = (domain: string) => domain.toLowerCase().replace(/^www\./, "");

function emailsIn(text: string): string[] {
  return [...text.matchAll(EMAIL)].map((m) => m[0].toLowerCase());
}

/* Blanked to the same length, so an index into the result is an index
   into the text. */
const withoutEmails = (text: string) =>
  text.replace(EMAIL, (email) => " ".repeat(email.length));

interface WebAddress {
  host: string;
  /** The account on a social host ("zoborepublic"), else null. */
  account: string | null;
  /** As the text writes it, scheme dropped and trailing punctuation cut. */
  written: string;
  index: number;
}

const TITLE_CASE_LABEL = /^\p{Lu}\p{Ll}*$/u;

/* A lowercase "zobo.in" is an address; only "Hot.Cold.Go" in title case,
   every label one capitalised word, reads as a slogan. */
function looksLikeAddress(
  domain: string,
  scheme: string | undefined,
  www: string | undefined,
  path: string | undefined,
) {
  const tld = domain.slice(domain.lastIndexOf(".") + 1).toLowerCase();
  if (scheme || www) return true;
  if (GENERIC_TLDS.has(tld)) return true;
  if (tld.length !== 2) return false;
  if (path || !ENGLISH_TWO_LETTER.has(tld)) return true;
  return !domain.split(".").every((label) => TITLE_CASE_LABEL.test(label));
}

const TRAILING_PUNCTUATION = /[.,;:!?)'"’”]+$/;

function accountOf(h: string, path: string | undefined): string | null {
  if (!path) return null;
  const clean = path.replace(TRAILING_PUNCTUATION, "");
  /* wa.me/<number> is a phone number; wa.me/message/<code> is one chat
     link, kept whole. */
  if (h === "wa.me") return clean.replace(/^\//, "").toLowerCase() || null;
  const [route, query = ""] = clean.split("?");
  const segments = route.split(/[/#]/).filter(Boolean);
  if (segments[0]?.toLowerCase() === "profile.php") {
    const id = new URLSearchParams(query).get("id");
    return id ? `id:${id}` : null;
  }
  const prefixes = ACCOUNT_PREFIX[h];
  const at =
    prefixes && segments.length > 1 && prefixes.has(segments[0].toLowerCase())
      ? 1
      : 0;
  const account = segments[at]?.replace(/^@/, "");
  return account ? account.toLowerCase() : null;
}

function webAddressesIn(text: string): WebAddress[] {
  const out: WebAddress[] = [];
  for (const m of withoutEmails(text).matchAll(WEB_ADDRESS)) {
    const [whole, scheme, www, domain, path] = m;
    if (!looksLikeAddress(domain, scheme, www, path)) continue;
    const h = host(domain);
    const index = (m.index ?? 0) + (scheme?.length ?? 0);
    out.push({
      host: h,
      account: isSocialHost(h) ? accountOf(h, path) : null,
      written: text
        .slice(index, (m.index ?? 0) + whole.length)
        .replace(TRAILING_PUNCTUATION, ""),
      index,
    });
  }
  return out;
}

interface HandleMention {
  handle: string;
  /** The platform it is labelled with, or null for a bare @handle. */
  platform: Platform | null;
  /** The handle as the text writes it, case kept, no @. */
  written: string;
  index: number;
}

function labelledHandlesIn(text: string): HandleMention[] {
  const out: HandleMention[] = [];
  const blanked = withoutEmails(text);
  for (const m of blanked.matchAll(LABELLED_HANDLE)) {
    const [whole, label, noun, colon, hyphen, at, raw] = m;
    const handle = raw.toLowerCase();
    const after = m.input.slice((m.index ?? 0) + whole.length);
    const explicit = Boolean(noun || colon || hyphen || at);
    const marked =
      explicit || (!EVERYDAY_LABEL.test(label) && ENDS_CLAUSE.test(after));
    const platform = platformOfLabel(label);
    if (marked && platform && !NOT_A_HANDLE.has(handle)) {
      out.push({
        handle,
        platform,
        written: raw,
        index: (m.index ?? 0) + whole.length - raw.length,
      });
    }
  }
  for (const m of blanked.matchAll(HANDLE_ON_PLATFORM)) {
    const [, raw, label] = m;
    const handle = raw.toLowerCase();
    const platform = platformOfLabel(label);
    if (platform && !NOT_A_HANDLE.has(handle)) {
      out.push({
        handle,
        platform,
        written: raw,
        index: m.indices?.[1]?.[0] ?? m.index ?? 0,
      });
    }
  }
  return out;
}

/** Every handle in `text`: labelled ones with their platform, then the bare
 *  @handles no label claims. */
function handlesIn(text: string): HandleMention[] {
  const labelled = labelledHandlesIn(text);
  const bare = [...withoutEmails(text).matchAll(AT_HANDLE)]
    .filter((m) => !labelled.some((l) => l.handle === m[1].toLowerCase()))
    .map((m) => ({
      handle: m[1].toLowerCase(),
      platform: null,
      written: m[1],
      index: (m.index ?? 0) + m[0].length - m[1].length,
    }));
  return [...labelled, ...bare];
}

export const sameSite = (a: string, b: string) =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/** A handle the sources give with no platform ("DM @zoborepublic"). */
const ANY_PLATFORM = "any";

/* What the sources give, read once. */
function knownContacts(source: string) {
  const addresses = webAddressesIn(source);
  const handles = new Map<string, Set<Platform | typeof ANY_PLATFORM>>();
  const give = (handle: string, platform: Platform | null) => {
    const on = handles.get(handle) ?? new Set();
    on.add(platform ?? ANY_PLATFORM);
    handles.set(handle, on);
  };
  for (const h of handlesIn(source)) give(h.handle, h.platform);
  for (const a of addresses) {
    if (a.account && a.host !== "wa.me") give(a.account, SOCIAL_HOSTS[a.host]);
  }
  return {
    phones: new Set(phoneRunsIn(source).map((p) => p.digits)),
    emails: new Set(emailsIn(source)),
    source,
    hosts: addresses.map((a) => a.host),
    accounts: addresses.filter((a) => a.account),
    handles,
  };
}

type KnownContacts = ReturnType<typeof knownContacts>;

/* A handle is known on a platform when the sources give it there, or give
   it bare and name that platform: "DM @zoborepublic, we're on Instagram"
   gives the Instagram handle. A handle given for one platform is not
   given for another. */
function handleKnownOn(
  handle: string,
  platform: Platform | null,
  known: KnownContacts,
): boolean {
  const on = known.handles.get(handle);
  if (!on) return false;
  if (!platform) return true;
  return (
    on.has(platform) ||
    (on.has(ANY_PLATFORM) && namesPlatform(platform, known.source))
  );
}

function addressIsKnown(address: WebAddress, known: KnownContacts): boolean {
  if (address.host === "wa.me" && address.account) {
    const digits = /^\+?\d+$/.test(address.account)
      ? phoneDigits(address.account)
      : null;
    if (digits) return known.phones.has(digits);
  }
  if (!isSocialHost(address.host) || !address.account) {
    return known.hosts.some((k) => sameSite(k, address.host));
  }
  if (
    known.accounts.some(
      (k) => k.host === address.host && k.account === address.account,
    )
  ) {
    return true;
  }
  const platform = SOCIAL_HOSTS[address.host];
  return Boolean(platform && handleKnownOn(address.account, platform, known));
}

/** The phone numbers, emails, web addresses and handles in `line` the
 *  sources never give, as written in the line. */
export function inventedContacts(line: string, source: string): string[] {
  const known = knownContacts(source);
  const found: string[] = [];
  for (const phone of phoneRunsIn(line)) {
    if (!known.phones.has(phone.digits)) found.push(phone.written);
  }
  for (const email of emailsIn(line)) {
    if (!known.emails.has(email)) found.push(email);
  }
  for (const address of webAddressesIn(line)) {
    if (!addressIsKnown(address, known)) {
      found.push(
        address.account ? `${address.host}/${address.account}` : address.host,
      );
    }
  }
  for (const { handle, platform } of handlesIn(line)) {
    if (!handleKnownOn(handle, platform, known)) {
      found.push(platform ? `${platform} ${handle}` : `@${handle}`);
    }
  }
  return found;
}

/* ------------------------------------------------- contacts as written */

export type ContactChannel =
  | "whatsapp"
  | "phone"
  | "email"
  | "web"
  | "handle"
  | Platform;

/** One contact a source gives, as it writes it. */
export interface SourceContact {
  channel: ContactChannel;
  /** The contact itself, character for character from the source (a
   *  handle without its @, a web address without its scheme). */
  value: string;
  /** Lowercased host, for a web address; else null. */
  host: string | null;
  /** Where the source writes it, for "the first contact the brief gives". */
  index: number;
}

const WHATSAPP_WORD = /\bwhats\s?app\b|\bwa\b/i;
const CALL_WORD = /\b(?:call|phone|tel|ring|mobile)\b/i;
/* How far back a phone number's label may sit: "WhatsApp us on 0803..." */
const PHONE_LABEL_REACH = 40;

function phoneChannel(text: string, index: number): "whatsapp" | "phone" {
  const before = text
    .slice(Math.max(0, index - PHONE_LABEL_REACH), index)
    .split(/[.!?\n](?:\s|$)/)
    .pop() as string;
  if (WHATSAPP_WORD.test(before)) return "whatsapp";
  if (CALL_WORD.test(before)) return "phone";
  return WHATSAPP_WORD.test(text) && !CALL_WORD.test(text)
    ? "whatsapp"
    : "phone";
}

/* A handle given bare ("DM @zobo") is on the one platform the source names,
   when it names exactly one. */
function bareHandleChannel(text: string): ContactChannel {
  const named = PLATFORMS.filter((p) => namesPlatform(p, text));
  return named.length === 1 ? named[0] : "handle";
}

/** Every contact `text` gives, in the order it gives them. Precision over
 *  recall: what this returns is printed on the end card, so a word that
 *  might not be a contact is left out. */
export function contactsIn(text: string): SourceContact[] {
  const out: SourceContact[] = [];
  for (const phone of phoneRunsIn(text)) {
    out.push({
      channel: phoneChannel(text, phone.index),
      value: phone.written,
      host: null,
      index: phone.index,
    });
  }
  for (const m of text.matchAll(EMAIL)) {
    out.push({
      channel: "email",
      value: m[0],
      host: null,
      index: m.index ?? 0,
    });
  }
  for (const address of webAddressesIn(text)) {
    const platform = SOCIAL_HOSTS[address.host];
    if (address.host === "wa.me") {
      out.push({
        channel: "whatsapp",
        value: address.written,
        host: address.host,
        index: address.index,
      });
    } else if (platform && address.account && !address.account.includes(":")) {
      const written = address.written.slice(
        address.written.toLowerCase().lastIndexOf(address.account),
      );
      out.push({
        channel: platform,
        value: written.slice(0, address.account.length),
        host: address.host,
        index: address.index,
      });
    } else if (!platform) {
      out.push({
        channel: "web",
        value: address.written.replace(/\/$/, ""),
        host: address.host,
        index: address.index,
      });
    }
  }
  for (const handle of handlesIn(text)) {
    out.push({
      channel: handle.platform ?? bareHandleChannel(text),
      value: handle.written,
      host: null,
      index: handle.index,
    });
  }
  return out.sort((a, b) => a.index - b.index);
}
