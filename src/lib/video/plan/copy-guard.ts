import { ENGLISH_TWO_LETTER, GENERIC_TLDS } from "./contacts";

/**
 * The model never writes a contact. Four rounds of reading invented
 * contacts out of model copy each left a new spelling passing, so the
 * rule is now the other way round: any model-written headline or CTA
 * with something contact-like in it is refused (repaired once, then
 * stripped). The end card's contact is the owner's own, typed in the
 * form and printed verbatim after the CTA (owner-contact.ts).
 *
 * Contact-like is deliberately broad: an @, a run of five or more digits,
 * a dotted host or URL, or a platform or contact word. Every check runs on
 * a folded copy of each word (NFKC, lowercase, zero-width characters
 * removed, accents and look-alike letters folded), and on runs of
 * single letters joined up, so "Іnstagram" with a Cyrillic І, "insta gram",
 * "w h a t s a p p" and "zobo dot ng" are caught like the plain words.
 */

export type ContactHitKind = "at" | "digits" | "host" | "word";

export interface ContactHit {
  kind: ContactHitKind;
  /** The words of the line that carry it, as the line writes them. */
  text: string;
  /** Indexes into the line's whitespace-separated words. */
  words: number[];
}

/* Format and filler characters that render as nothing: "insta\u200Bgram"
   must read as "instagram". Joiners that are combining marks (U+034F,
   variation selectors) go with the accents, after NFD. */
const INVISIBLE =
  /[\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;
const COMBINING_MARK = /\p{M}/gu;

/* Letters from other scripts that look like Latin ones, lowercased. NFKC
   leaves these alone because they are real letters of their own scripts. */
const LOOK_ALIKES: Record<string, string> = {
  а: "a",
  в: "b",
  г: "r",
  е: "e",
  ё: "e",
  з: "3",
  і: "i",
  ї: "i",
  ј: "j",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  п: "n",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  ѕ: "s",
  һ: "h",
  ԁ: "d",
  ԛ: "q",
  ԝ: "w",
  ӏ: "l",
  α: "a",
  β: "b",
  γ: "y",
  ε: "e",
  ζ: "z",
  η: "n",
  ι: "i",
  κ: "k",
  μ: "m",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
  ω: "w",
  ı: "i",
  ɡ: "g",
  ɑ: "a",
  ℓ: "l",
  ɩ: "i",
  ʋ: "v",
  ɾ: "r",
  ϲ: "c",
  ϳ: "j",
  ԍ: "g",
  օ: "o",
  ս: "u",
  հ: "h",
  ո: "n",
  ց: "g",
  զ: "q",
  ᴀ: "a",
  ʙ: "b",
  ᴄ: "c",
  ᴅ: "d",
  ᴇ: "e",
  ꜰ: "f",
  ɢ: "g",
  ʜ: "h",
  ɪ: "i",
  ᴊ: "j",
  ᴋ: "k",
  ʟ: "l",
  ᴍ: "m",
  ɴ: "n",
  ᴏ: "o",
  ᴘ: "p",
  ʀ: "r",
  ꜱ: "s",
  ᴛ: "t",
  ᴜ: "u",
  ᴠ: "v",
  ᴡ: "w",
  ʏ: "y",
  ᴢ: "z",
  "＠": "@",
  "﹫": "@",
  "․": ".",
  "。": ".",
  "｡": ".",
  "∙": ".",
};
const LOOK_ALIKE = new RegExp(`[${Object.keys(LOOK_ALIKES).join("")}]`, "gu");

/* Letters NFKC has no compatibility form for: 🅘 (negative circled), 🅸
   (negative squared) and the regional indicators flags are made of. */
const ENCLOSED_LETTER_BLOCKS = [0x1f150, 0x1f170, 0x1f1e6];
const ENCLOSED_LETTER =
  /[\u{1F150}-\u{1F169}\u{1F170}-\u{1F189}\u{1F1E6}-\u{1F1FF}]/gu;
function enclosedLetter(c: string): string {
  const code = c.codePointAt(0) as number;
  const base = ENCLOSED_LETTER_BLOCKS.filter((b) => code >= b).at(-1) as number;
  return String.fromCharCode(97 + code - base);
}

/* Every script's digits as ASCII: "٠٨٠٣" is a phone number too. NFKC folds
   fullwidth and mathematical digits but not other scripts'. Each script's
   digits are ten consecutive code points from zero, and blocks that touch
   (the mathematical digits) are whole tens apart. */
const DECIMAL_DIGIT = /\p{Nd}/gu;
const isDigitChar = (code: number) =>
  /\p{Nd}/u.test(String.fromCodePoint(code));
function asciiDigit(c: string): string {
  const code = c.codePointAt(0) as number;
  let zero = code;
  while (code - zero < 100 && isDigitChar(zero - 1)) zero -= 1;
  return String((code - zero) % 10);
}

/** A word as the guard reads it: compatibility forms unfolded, lowercase,
 *  nothing invisible, no accents, look-alike letters made Latin, every
 *  script's digits made ASCII. */
export function foldWord(word: string): string {
  return word
    .normalize("NFKC")
    .replace(ENCLOSED_LETTER, enclosedLetter)
    .replace(DECIMAL_DIGIT, asciiDigit)
    .toLowerCase()
    .replace(INVISIBLE, "")
    .normalize("NFD")
    .replace(COMBINING_MARK, "")
    .replace(LOOK_ALIKE, (c) => LOOK_ALIKES[c] ?? c)
    .normalize("NFC");
}

interface Token {
  text: string;
  /** Word indexes the token covers: more than one for joined letters. */
  words: number[];
  /** True when whitespace comes before it. */
  spaced: boolean;
  alnum: boolean;
  /** Spelled a letter at a time: "W.A", "t i k t o k". */
  joined?: true;
}

const TOKEN = /[a-z]+|[0-9]+|[^a-z0-9]/g;

/* O for zero and l or I for one, inside a run of digits: "O8O3 555 O142"
   is a phone number. Only where the run has a real digit and no other
   letter touches it, so "1nstagram" and "Oil" keep their letters. */
const DIGIT_LOOKALIKE_RUN = /(?<![a-z])[0-9oil]*[0-9][0-9oil]*(?![a-z])/g;
const withLookalikeDigits = (word: string) =>
  word.replace(DIGIT_LOOKALIKE_RUN, (run) =>
    run.replace(/o/g, "0").replace(/[il]/g, "1"),
  );

function tokensOf(words: string[]): Token[] {
  const tokens: Token[] = [];
  words.forEach((word, w) => {
    let first = true;
    for (const [text] of withLookalikeDigits(foldWord(word)).matchAll(TOKEN)) {
      tokens.push({
        text,
        words: [w],
        spaced: first && w > 0,
        alnum: /^[a-z0-9]+$/.test(text),
      });
      first = false;
    }
  });
  return joinSingleLetters(tokens);
}

/* Any punctuation or symbol between two letters joins them, "whats+app"
   and "whats‐app" (U+2010) as much as "whats-app". The @ is a contact of
   its own. */
const JOINER = /^(?!@)[\p{P}\p{S}]$/u;

/* Spelled out a letter at a time, "w h a t s a p p" or "i.g", the letters
   join into one token. */
const LETTER_JOINER = JOINER;

function joinSingleLetters(tokens: Token[]): Token[] {
  const out: Token[] = [];
  let i = 0;
  const single = (t: Token | undefined) => Boolean(t && /^[a-z]$/.test(t.text));
  while (i < tokens.length) {
    if (!single(tokens[i])) {
      out.push(tokens[i]);
      i += 1;
      continue;
    }
    const run = [tokens[i]];
    let j = i + 1;
    while (j < tokens.length) {
      if (single(tokens[j]) && tokens[j].spaced) {
        run.push(tokens[j]);
        j += 1;
      } else if (
        LETTER_JOINER.test(tokens[j].text) &&
        !tokens[j].spaced &&
        single(tokens[j + 1]) &&
        !tokens[j + 1].spaced
      ) {
        run.push(tokens[j + 1]);
        j += 2;
      } else break;
    }
    out.push(
      run.length === 1
        ? run[0]
        : {
            text: run.map((t) => t.text).join(""),
            words: [...new Set(run.flatMap((t) => t.words))],
            spaced: run[0].spaced,
            alnum: true,
            joined: true,
          },
    );
    i = j;
  }
  return out;
}

/* ------------------------------------------------------------------ @ */

function atHits(tokens: Token[]): ContactHit["words"][] {
  const hits: number[][] = [];
  tokens.forEach((t, i) => {
    if (t.text === "@") {
      const next = tokens[i + 1];
      hits.push([...t.words, ...(next?.alnum ? next.words : [])]);
    }
    /* "zobo (at) gmail": an email spelled out. */
    if (
      t.text === "at" &&
      /^[([{]$/.test(tokens[i - 1]?.text ?? "") &&
      /^[)\]}]$/.test(tokens[i + 1]?.text ?? "")
    ) {
      hits.push([...t.words]);
    }
  });
  return hits;
}

/* ------------------------------------------------------------- digits */

const MIN_CONTACT_DIGITS = 5;
const DIGIT_WORDS: Record<string, number> = {
  zero: 1,
  oh: 1,
  one: 1,
  two: 1,
  three: 1,
  four: 1,
  five: 1,
  six: 1,
  seven: 1,
  eight: 1,
  nine: 1,
};
/* "double five" is two digits read aloud. */
const REPEATERS: Record<string, number> = { double: 1, triple: 2 };
const DIGIT_SEPARATOR = /^[()\-.+/–—]$/;
const CURRENCY = /^[₦$£€¥₹¢]$|^(?:n|ngn|usd|gbp|eur)$/;
/* Groups no phone number is written as: a time, a date. */
const TIME_OR_DATE =
  /^(?:\d{1,2}[.:]\d{2}|\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)$/;

interface DigitRun {
  tokens: Token[];
  digits: number;
  start: number;
}

/* A spelled number reads as a phone number only when it spells several
   digits: "Buy one 2026" is a count and a year. */
const MIN_SPELLED_DIGITS = 3;

const digitValue = (t: Token) =>
  /^\d+$/.test(t.text) ? t.text.length : (DIGIT_WORDS[t.text] ?? 0);

function digitRuns(tokens: Token[]): DigitRun[] {
  const runs: DigitRun[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (!digitValue(tokens[i]) && !REPEATERS[tokens[i].text]) {
      i += 1;
      continue;
    }
    const run: Token[] = [];
    let digits = 0;
    let spelled = 0;
    let pending = 0;
    let j = i;
    while (j < tokens.length) {
      const t = tokens[j];
      const value = digitValue(t);
      if (value) {
        if (!/^\d/.test(t.text)) spelled += 1;
        digits += value + pending;
        pending = 0;
        run.push(t);
      } else if (REPEATERS[t.text]) {
        pending += REPEATERS[t.text];
        run.push(t);
      } else if (
        DIGIT_SEPARATOR.test(t.text) &&
        tokens[j + 1] &&
        (digitValue(tokens[j + 1]) || REPEATERS[tokens[j + 1].text])
      ) {
        run.push(t);
      } else break;
      j += 1;
    }
    const counted =
      spelled > 0 && spelled < MIN_SPELLED_DIGITS ? digits - spelled : digits;
    runs.push({ tokens: run, digits: counted, start: i });
    i = Math.max(j, i + 1);
  }
  return runs;
}

/* The run as groups split at whitespace: "8.00 - 22.00" is ["8.00", "-",
   "22.00"]. */
function groupsOf(run: Token[]): string[] {
  const groups: string[] = [];
  for (const t of run) {
    if (t.spaced || groups.length === 0) groups.push(t.text);
    else groups[groups.length - 1] += t.text;
  }
  return groups;
}

/* A quantity: "20000mAh", "500 ml", "34567 sold". No phone number is
   followed by a unit. */
const UNITS = new Set(
  "mah ah wh kwh w kw v ml cl l ltr litre litres liter liters g kg mg oz lb lbs mm cm km ft sqm gb tb mb kb mp hz khz mhz ghz rpm lm pcs pieces units sold orders customers reviews bottles packs naira kobo cal kcal calories steps followers".split(
    " ",
  ),
);
const MONTHS =
  /^(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)$/;
/* "Dec 25 2026": a day and a year after a month's name. */
const DAY_OR_YEAR = /^(?:[0-2]?\d|3[01]|(?:19|20)\d{2})$/;

/* A price ("₦15000", "N 25000"), a quantity, a date or a time or date range
   is a number a buyer reads, never a contact. "500 - 1000" has two short
   ends; a phone number written with spaced dashes has three groups or a
   long one. */
function isNotAContact(
  run: DigitRun,
  tokens: Token[],
  statedNumbers: ReadonlySet<string>,
): boolean {
  if (isBarePrice(run, tokens, statedNumbers)) return true;
  const before = tokens[run.start - 1];
  if (before && CURRENCY.test(before.text)) return true;
  const after = tokens[run.start + run.tokens.length];
  if (after?.alnum && UNITS.has(after.text)) return true;
  if (
    before &&
    MONTHS.test(before.text) &&
    groupsOf(run.tokens).every((g) => DAY_OR_YEAR.test(g))
  ) {
    return true;
  }
  const groups = groupsOf(run.tokens).filter((g) => !/^[-–—]$/.test(g));
  if (groups.every((g) => TIME_OR_DATE.test(g))) return true;
  const dashes = groupsOf(run.tokens).filter((g) => /^[-–—]$/.test(g));
  return (
    dashes.length === 1 &&
    groups.length === 2 &&
    groups.every((g) => /^\d{1,4}$/.test(g))
  );
}

/* Prices written bare, as Nigerian briefs often write them: "Now 15000
   only", "3 for 10000", "From 1500 to 25000" (round 6, M13). A 4 to 6
   digit run that starts on a non-zero digit is too short for a phone
   number, so it is a price where a price word leads or "only" follows, or
   where the brief states that very number. The ledger check still refuses
   a price the brief never gives. */
const PRICE_LEAD = new Set([
  "for",
  "now",
  "was",
  "only",
  "from",
  "to",
  "over",
  "under",
  "just",
  "price",
  "priced",
]);
const BARE_PRICE = /^[1-9]\d{3,5}$/;
const DIALLING_VERB = new Set([
  "call",
  "ring",
  "phone",
  "dial",
  "text",
  "sms",
  "tel",
  "whatsapp",
  "wa",
]);

function isBarePrice(
  run: DigitRun,
  tokens: Token[],
  statedNumbers: ReadonlySet<string>,
): boolean {
  if (run.tokens.length !== 1 || !BARE_PRICE.test(run.tokens[0].text)) {
    return false;
  }
  const before = tokens[run.start - 1];
  const after = tokens[run.start + 1];
  /* "Call 15000" asks to be phoned, whatever else the brief says 15000 is
     (owner-contact round 1, L14). */
  if (before?.alnum && DIALLING_VERB.has(before.text)) return false;
  if (statedNumbers.has(run.tokens[0].text)) return true;
  return (
    Boolean(before?.alnum && PRICE_LEAD.has(before.text)) ||
    after?.text === "only"
  );
}

/** The bare 4 to 6 digit numbers `source` states, commas dropped ("15,000"
 *  states 15000), for contactHitsIn's statedNumbers. */
export function statedNumbersIn(source: string): Set<string> {
  const found = new Set<string>();
  for (const [run] of source.matchAll(
    /(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d,])|(?<![\d.,])\d{4,6}(?![\d])/g,
  )) {
    found.add(run.replace(/,/g, ""));
  }
  return found;
}

function digitHits(
  tokens: Token[],
  statedNumbers: ReadonlySet<string>,
): number[][] {
  return digitRuns(tokens)
    .filter((run) => run.digits >= MIN_CONTACT_DIGITS)
    .filter((run) => !isNotAContact(run, tokens, statedNumbers))
    .map((run) => run.tokens.flatMap((t) => t.words));
}

/* --------------------------------------------------------------- host */

const SCHEME_WORDS = new Set(["http", "https", "www"]);
const isLabel = (t: Token | undefined) => Boolean(t?.alnum);

/* A dot between labels: "zobo.ng", "zobo .ng", "zobo . ng", "zobo dot ng",
   "zobo (dot) ng". A dot with a space after it and none before ends a
   sentence ("Cold zobo. In stock"), so it is not one. Returns how many
   tokens the separator takes, or 0. */
function dotAt(
  tokens: Token[],
  i: number,
): { length: number; spelled: boolean } {
  const t = tokens[i];
  const next = tokens[i + 1];
  if (!t || !next) return { length: 0, spelled: false };
  if (t.text === "." && isLabel(next) && (!next.spaced || t.spaced)) {
    return { length: 1, spelled: false };
  }
  if (t.text === "dot" && t.spaced && isLabel(next) && next.spaced) {
    return { length: 1, spelled: true };
  }
  /* "zobo，ng": NFKC makes the fullwidth comma a comma. Read like a spelled
     dot, so an English word after it ("Hot,so good") is not an ending. */
  if (t.text === "," && !t.spaced && isLabel(next) && !next.spaced) {
    return { length: 1, spelled: true };
  }
  /* "zobo·ng", "zobo•ng", "zobo_ng" (round 6, M12): a middle dot, a
     bullet or an underscore inside one word stands in for the dot. Read
     like a spelled dot, so "shea_by_amaka" is not an address. */
  if (/^[·•_]$/.test(t.text) && !t.spaced && isLabel(next) && !next.spaced) {
    return { length: 1, spelled: true };
  }
  if (
    /^[([{]$/.test(t.text) &&
    (next.text === "dot" || next.text === ".") &&
    /^[)\]}]$/.test(tokens[i + 2]?.text ?? "") &&
    isLabel(tokens[i + 3])
  ) {
    return { length: 3, spelled: next.text === "dot" };
  }
  return { length: 0, spelled: false };
}

/* A label written with digits for letters ("c0m") is split into letter
   and digit tokens; read the unspaced run as one. */
function labelAt(tokens: Token[], j: number): { text: string; length: number } {
  let text = "";
  let k = j;
  while (isLabel(tokens[k]) && (k === j || !tokens[k].spaced)) {
    text += tokens[k].text;
    k += 1;
  }
  return { text: /[a-z]/.test(text) ? unLeet(text) : text, length: k - j };
}

/* An ending a web address could have. A literal dot takes any two-letter
   ending ("zobo.in" is an address; "Dive.In" goes to the repair, which is
   cheap). A spelled-out "dot" is ordinary English ("polka dot dress"), so
   it needs an ending no English word shares. */
function hostEnding(label: string, spelled: boolean, last: boolean): boolean {
  if (!/^[a-z]{2,}$/.test(label)) return false;
  if (GENERIC_TLDS.has(label)) return true;
  /* "zobolagos dot in" ends the line on its ending; "polka dot in red"
     goes on. */
  return (
    label.length === 2 && (!spelled || last || !ENGLISH_TWO_LETTER.has(label))
  );
}

function hostHits(tokens: Token[]): number[][] {
  const hits: number[][] = [];
  tokens.forEach((t) => {
    if (SCHEME_WORDS.has(t.text)) hits.push([...t.words]);
  });
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isLabel(tokens[i])) continue;
    const span: Token[] = [tokens[i]];
    let j = i + 1;
    let found = false;
    for (;;) {
      while (
        tokens[j]?.text === "-" &&
        !tokens[j].spaced &&
        isLabel(tokens[j + 1]) &&
        !tokens[j + 1].spaced
      ) {
        span.push(tokens[j], tokens[j + 1]);
        j += 2;
      }
      const dot = dotAt(tokens, j);
      if (!dot.length) break;
      const label = labelAt(tokens, j + dot.length);
      const end = j + dot.length + label.length;
      span.push(...tokens.slice(j, end));
      j = end;
      const last = !tokens.slice(j).some((t) => t.alnum);
      if (hostEnding(label.text, dot.spelled, last)) found = true;
    }
    if (found) hits.push(span.flatMap((t) => t.words));
    /* A later label of the same chain starts a shorter chain with no
       ending the whole one lacked, so the scan moves past it: linear. */
    i = Math.max(i, j - 1);
  }
  return hits;
}

/* --------------------------------------------------------------- words */

/* Spelled whole, these are a platform however they are split up:
   "insta gram", "whats-app", "1nstagram". */
const LONG_PLATFORM_WORDS = [
  "instagram",
  "whatsapp",
  "facebook",
  "snapchat",
  "youtube",
  "linkedin",
  "telegram",
  "twitter",
  "tiktok",
  "pinterest",
  "chowdeck",
  "linktree",
  "linktr",
  "paystack",
  "flutterwave",
  "email",
  "gmail",
  "hotmail",
  "ymail",
  "icloud",
  "protonmail",
  "truecaller",
  "boltfood",
];
/* Misspelled one letter off, these are still the app to a buyer:
   "Whtsapp", "Instgram", "lnstagram", "Facebok", "Tic Tok", "Telegrm"
   (owner-contact round 1, M12). Only names long enough that one edit
   cannot reach an everyday word. */
const FUZZY_PLATFORM_WORDS = [
  "instagram",
  "whatsapp",
  "facebook",
  "snapchat",
  "telegram",
  "tiktok",
];
const MIN_FUZZY_CHARS = 5;
/* WhatsApp as owners spell it: "Watsapp", "Whatsap", "Whatapp". */
const WHATSAPP_LIKE = /w+h?a+t+s*a+p+/;
const WHATSAPP_WHOLE = /^w+h?a+t+s*a+p+s?$/;
/* Short ones count only as a whole token: "ig" is inside "big". */
const SHORT_CONTACT_WORDS = new Set([
  "ig",
  "fb",
  "dm",
  "dms",
  "yt",
  "tg",
  "tt",
  "website",
  "jumia",
  "konga",
  "glovo",
  "selar",
  "etsy",
  "jiji",
]);
/* Everyday words that are a channel only where copy points at them: "on
   Signal", "X: zobolagos", "Snap @zobo". "Fine threads", "Messenger bag"
   and "Snap it, sip it" are buyer copy. */
const CONTEXT_PLATFORM_WORDS = new Set([
  "x",
  "snap",
  "threads",
  "signal",
  "messenger",
  "amazon",
  "google",
  "insta",
  "wa",
  "yahoo",
  "outlook",
  "aol",
  "gram",
]);
const POINTING_BEFORE = new Set(["on", "via", "through", "at"]);
/* "Insta-ready", "Insta-worthy": a compound adjective, not the app. */
const COMPOUND_OK = new Set(["insta"]);
/* Asking to be phoned: "call us", "call now", "give us a call". "Last
   call for zobo" and "Call it a treat" are not. */
const CALL_WORDS = new Set(["call", "ring", "phone"]);
const CALL_NEXT = new Set([
  "us",
  "me",
  "now",
  "today",
  "our",
  "to",
  "or",
  "and",
  "anytime",
]);
const CALL_NOT_AFTER = new Set(["last", "final", "wake", "curtain", "close"]);
/* Two- and more-word phrases, matched on whole tokens. */
const CONTACT_PHRASES = [
  ["text", "us"],
  ["text", "me"],
  ["mail", "us"],
  ["inbox", "us"],
  ["inbox", "me"],
  ["our", "inbox"],
  ["my", "inbox"],
  ["ping", "us"],
  ["ping", "me"],
  ["link", "in", "bio"],
  ["link", "in", "our", "bio"],
  ["link", "in", "the", "bio"],
  ["link", "in", "my", "bio"],
  ["in", "our", "bio"],
  ["in", "the", "bio"],
  ["in", "my", "bio"],
  ["bio", "link"],
];
const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "8": "b",
};
const unLeet = (text: string) => text.replace(/[0-9]/g, (d) => LEET[d] ?? d);
const MAX_WINDOW = 8;

/* Whether `a` and `b` are at most one insertion, deletion or substitution
   apart. */
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const rest = (x: string, skip: number) => x.slice(i + skip);
  return (
    rest(a, 1) === rest(b, 1) ||
    rest(a, 1) === rest(b, 0) ||
    rest(a, 0) === rest(b, 1)
  );
}

/* "rn" set close reads as "m": "Instagrarn". */
const misspeltPlatform = (plain: string) =>
  plain.length >= MIN_FUZZY_CHARS &&
  [plain, plain.replace(/rn/g, "m")].some((p) =>
    FUZZY_PLATFORM_WORDS.some((w) => oneEditApart(p, w)),
  );

const isPlatformLike = (plain: string) =>
  LONG_PLATFORM_WORDS.some((w) => plain.includes(w)) ||
  WHATSAPP_LIKE.test(plain) ||
  misspeltPlatform(plain);

/* Whether the token at `i` is pointed at as a channel: after "on" or
   "via", or labelling what follows with a colon, a dash or an @. */
function pointedAt(tokens: Token[], i: number, prevAlnum: Token | undefined) {
  const next = tokens[i + 1];
  const after = tokens[i + 2];
  if (prevAlnum && POINTING_BEFORE.has(prevAlnum.text)) {
    /* "on X-mas day" is a word that only starts with x. A colon is never
       that joiner: "on WA: zobolagos" labels a handle (round 6, M12). */
    return !(
      next &&
      !next.spaced &&
      next.text !== ":" &&
      JOINER.test(next.text) &&
      after?.alnum
    );
  }
  if (!next) return false;
  if (next.text === ":" || next.text === "@") return true;
  return next.text === "-" && next.spaced && Boolean(after?.alnum);
}

function wordHits(tokens: Token[]): number[][] {
  const hits: number[][] = [];
  const alnum = tokens.map((t, i) => ({ t, i })).filter(({ t }) => t.alnum);
  alnum.forEach(({ t, i }, k) => {
    const prev = alnum[k - 1]?.t;
    const nextAlnum = alnum[k + 1]?.t;
    const next = tokens[i + 1];
    const compound =
      COMPOUND_OK.has(t.text) &&
      next?.text === "-" &&
      !next.spaced &&
      tokens[i + 2]?.alnum &&
      !tokens[i + 2].spaced;
    if (SHORT_CONTACT_WORDS.has(t.text)) hits.push([...t.words]);
    if (
      CONTEXT_PLATFORM_WORDS.has(t.text) &&
      !compound &&
      (pointedAt(tokens, i, prev) ||
        (t.text === "wa" && t.joined) ||
        t.text === "insta")
    ) {
      hits.push([...t.words]);
    }
    if (CALL_WORDS.has(t.text) && !(prev && CALL_NOT_AFTER.has(prev.text))) {
      /* Only "call" ends a line asking for one ("Give us a call"): a line
         ending on "ring" sells a ring. */
      const asks =
        (!nextAlnum && t.text === "call") ||
        (nextAlnum && CALL_NEXT.has(nextAlnum.text)) ||
        next?.text === ":" ||
        next?.text === "/";
      if (asks) hits.push([...t.words]);
    }
    if (isPlatformLike(unLeet(t.text))) hits.push([...t.words]);
  });
  /* A window of parts, joined only across a space or one joiner. */
  for (let a = 0; a < alnum.length; a += 1) {
    let joined = "";
    const words: number[] = [];
    for (let b = a; b < Math.min(alnum.length, a + MAX_WINDOW); b += 1) {
      if (b > a) {
        const between = tokens.slice(alnum[b - 1].i + 1, alnum[b].i);
        if (between.length > 1) break;
        if (between.length === 1 && !JOINER.test(between[0].text)) break;
      }
      joined += unLeet(alnum[b].t.text);
      words.push(...alnum[b].t.words);
      if (
        b > a &&
        (LONG_PLATFORM_WORDS.includes(joined) ||
          WHATSAPP_WHOLE.test(joined) ||
          misspeltPlatform(joined))
      ) {
        hits.push([...words]);
      }
      if (joined.length > 14) break;
    }
  }
  for (let a = 0; a < alnum.length; a += 1) {
    for (const phrase of CONTACT_PHRASES) {
      const parts = alnum.slice(a, a + phrase.length);
      if (
        parts.length === phrase.length &&
        parts.every((p, k) => p.t.text === phrase[k])
      ) {
        hits.push(parts.flatMap((p) => p.t.words));
      }
    }
  }
  return hits;
}

/* ---------------------------------------------------------------- guard */

const splitWords = (line: string) => line.split(/\s+/).filter(Boolean);

export interface ContactGuardOptions {
  /** Bare numbers the brief states (statedNumbersIn), read as prices. */
  statedNumbers?: ReadonlySet<string>;
}

const NO_NUMBERS: ReadonlySet<string> = new Set();

/** Everything contact-like in `line`; empty when the line carries none. */
export function contactHitsIn(
  line: string,
  { statedNumbers = NO_NUMBERS }: ContactGuardOptions = {},
): ContactHit[] {
  const words = splitWords(line);
  if (words.length === 0) return [];
  const tokens = tokensOf(words);
  const hit = (kind: ContactHitKind) => (indexes: number[]) => {
    const unique = [...new Set(indexes)].sort((a, b) => a - b);
    return {
      kind,
      words: unique,
      text: unique.map((w) => words[w]).join(" "),
    };
  };
  return [
    ...atHits(tokens).map(hit("at")),
    ...digitHits(tokens, statedNumbers).map(hit("digits")),
    ...hostHits(tokens).map(hit("host")),
    ...wordHits(tokens).map(hit("word")),
  ];
}

/* Where a line's clauses part: a comma, a colon, a bar, a bullet, a
   bracket, a dash between spaces, a full stop, "or" and "and". */
const CLAUSE_BREAK =
  /(\s*[,;:|•·–—/!?()[\]{}]\s*|\s+-\s+|\.\s+|\s+(?:or|and|&)\s+)/;
/* A one-word clause that is the buyer's action, kept beside a cut one:
   "Order" in "Order: IG | zobolagos". */
const ACTION_WORD =
  /^(?:order|shop|buy|book|visit|reserve|join|try|get|discover|explore|subscribe|claim|apply|download|register|now|today)$/i;
/* Words left hanging once a contact is cut away: "Order on" from "Order on
   WhatsApp". */
const DANGLING =
  /^(?:on|at|via|to|from|with|or|and|&|us|for|through|by|our|my|the|a)$/i;

const LEADING_DANGLING = /^(?:on|at|via|to|from|with|or|and|&|through|by)$/i;

function trimDangling(clause: string): string {
  const words = splitWords(clause);
  while (words.length && DANGLING.test(words[words.length - 1])) words.pop();
  while (words.length && LEADING_DANGLING.test(words[0])) words.shift();
  return words.join(" ");
}

const oneWord = (clause: string) => splitWords(clause).length === 1;

/**
 * `line` with every clause that carries a contact cut out, and the words
 * a cut leaves hanging tidied away. A whole clause goes, not just the
 * flagged words: in "Follow zobolagos on TikTok" the invented handle is a
 * plain word only the platform name gives away. A one-word clause next to
 * a cut one goes too: in "Order: IG | zobolagos" the handle is a clause of
 * its own. Empty when nothing is left.
 */
export function stripContacts(
  line: string,
  carries: (text: string) => boolean = (text) => contactHitsIn(text).length > 0,
  options: ContactGuardOptions = {},
): string {
  const parts = line.split(CLAUSE_BREAK);
  const clauses = parts
    .filter((_, i) => i % 2 === 0)
    .map((text, n) => ({ text, before: parts[2 * n - 1] ?? " " }))
    .filter((c) => c.text.trim());
  const cut = clauses.map((c) => carries(c.text));
  const kept: string[] = [];
  clauses.forEach((clause, n) => {
    const besideCut = Boolean(cut[n - 1] || cut[n + 1]);
    const handleBesideCut =
      besideCut &&
      oneWord(clause.text) &&
      !ACTION_WORD.test(clause.text.trim());
    if (cut[n] || handleBesideCut) return;
    const tidy = trimDangling(clause.text);
    if (!tidy) return;
    if (kept.length > 0) kept.push(clause.before);
    kept.push(tidy);
  });
  const out = kept.join("").trim();
  return /\p{L}/u.test(out) &&
    !carries(out) &&
    contactHitsIn(out, options).length === 0
    ? out
    : "";
}
