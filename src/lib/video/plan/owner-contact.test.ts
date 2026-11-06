import { describe, expect, it } from "vitest";
import { VIDEO_LIMITS } from "@/lib/video/contract";
import { checkEndCardContact, parseOwnerContact } from "./owner-contact";
import { fitByChars } from "./testing";

describe("parseOwnerContact: one contact, as the owner types it (Addendum F)", () => {
  it.each([
    ["0809 111 2222", "phone"],
    ["08091112222", "phone"],
    ["+234 809 111 2222", "phone"],
    ["+234 (0)809-111-2222", "phone"],
    ["0809.111.2222", "phone"],
    ["WhatsApp 0809 111 2222", "phone"],
    ["WhatsApp: 0809 111 2222", "phone"],
    ["Whats App - 0809 111 2222", "phone"],
    ["Call/WhatsApp 0809 111 2222", "phone"],
    ["Call or WhatsApp 0809 111 2222", "phone"],
    ["Tel: 01 234 5678", "phone"],
    ["@zoborepublic", "handle"],
    ["@shea_by_amaka.ng", "handle"],
    ["Instagram @zoborepublic", "handle"],
    ["IG: zoborepublic", "handle"],
    ["TikTok zobo_republic", "handle"],
    ["X @zobo", "handle"],
    ["orders@sheabyamaka.com", "email"],
    ["Email: orders@sheabyamaka.com", "email"],
    ["zoborepublic.ng", "web"],
    ["www.zoborepublic.ng", "web"],
    ["https://zoborepublic.ng/shop", "web"],
    ["selar.co/zoborepublic", "web"],
    ["wa.me/2348091112222", "web"],
    ["Order: zoborepublic.ng", null],
    ["Instagram zobo_", "handle"],
    ["zoborepublic.shop", "web"],
    ["sheabyamaka.com.ng", "web"],
    ["(0809) 111 2222", "phone"],
    /* Integration round 1 L1: a profile link whose path opens with @. */
    ["tiktok.com/@zobofresh", "web"],
    ["https://www.tiktok.com/@zobofresh", "web"],
    ["instagram.com/zobofresh", "web"],
    ["medium.com/@zobo/our-story", "web"],
  ])("%s", (text, kind) => {
    const parsed = parseOwnerContact(text);
    if (kind === null) {
      expect(parsed.ok).toBe(false);
      return;
    }
    expect(parsed).toEqual({ ok: true, contact: { text, kind } });
  });

  it("keeps the owner's text verbatim, ends trimmed", () => {
    expect(parseOwnerContact("  WhatsApp  0809 111 2222 ")).toEqual({
      ok: true,
      contact: { text: "WhatsApp  0809 111 2222", kind: "phone" },
    });
  });

  it.each([undefined, null, "", "   ", "\u00a0", "\u200b\u200d"])(
    "takes %j as no contact",
    (raw) => {
      expect(parseOwnerContact(raw)).toEqual({ ok: true, contact: null });
    },
  );

  it.each([
    ["Order on WhatsApp today", "a sentence"],
    ["Call me", "no contact in it"],
    ["zoborepublic", "a bare word with no platform"],
    ["12345", "too few digits for a phone"],
    ["0809 111 2222 2222 2222 22", "too many digits"],
    ["0809 111 2222 or @zobo", "two contacts"],
    ["0809 111 2222, 0803 555 0142", "two numbers"],
    ["@zobo republic", "a handle with a space"],
    ["@", "an @ alone"],
    ["zobo@", "half an email"],
    ["Visit us soon", "words only"],
    ["https://", "a scheme alone"],
    ["Instagram", "a channel alone"],
    ["<script>alert(1)</script>", "markup"],
    /* Owner-contact round 1, L12: words that only look like a contact. */
    ["Order.now", "a dotted phrase, no business ending"],
    ["Thanks.bye", "a dotted phrase, no business ending"],
    ["Instagram lol", "a word after a platform"],
    ["Instagram scam", "a word after a platform"],
    ["x marks", "a word after the letter x"],
    ["X: zobolagos", "a bare word after x"],
    ["2026 2027 2028", "years, not a dialled number"],
    ["8091112222", "no trunk 0 or +"],
    ["xn--zbo-8cd.ng", "a punycode look-alike"],
    ["zobo.ng/../../admin", "a path that climbs"],
    ["orders@zobo.bye", "an email with no business ending"],
    ["zobo.ng/x@evil.com", "an @ inside a path segment"],
    ["zobo.ng/@@zobo", "a doubled @"],
  ])("refuses %s (%s), naming the field", (raw) => {
    const parsed = parseOwnerContact(raw);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/^Contact on the end card /);
  });

  it("refuses a line break, a tab or a line separator", () => {
    for (const raw of ["0809 111\n2222", "0809\t111 2222", "0809 111 2222"]) {
      expect(parseOwnerContact(raw)).toEqual({
        ok: false,
        error: "Contact on the end card must be on one line.",
      });
    }
  });

  it("refuses anything but text", () => {
    for (const raw of [8091112222, true, {}, ["0809 111 2222"]]) {
      expect(parseOwnerContact(raw)).toEqual({
        ok: false,
        error: "Contact on the end card must be text.",
      });
    }
  });

  it(`refuses more than ${VIDEO_LIMITS.endCardContactChars} characters`, () => {
    const long = `${"z".repeat(VIDEO_LIMITS.endCardContactChars - 9)}@gmail.com`;
    expect(long.length).toBe(VIDEO_LIMITS.endCardContactChars + 1);
    const parsed = parseOwnerContact(long);
    expect(parsed).toEqual({
      ok: false,
      error: `Contact on the end card is ${long.length} characters; keep it to ${VIDEO_LIMITS.endCardContactChars}.`,
    });
  });
});

describe("checkEndCardContact: shape, then one line of the end card", () => {
  it("accepts a contact that fits", async () => {
    expect(await checkEndCardContact("@zoborepublic", fitByChars(22))).toEqual({
      ok: true,
      contact: { text: "@zoborepublic", kind: "handle" },
    });
  });

  it("refuses one that wraps, naming the field and the contact", async () => {
    const fit = fitByChars(22);
    const checked = await checkEndCardContact(
      "Call/WhatsApp +234 809 111 2222",
      fit,
    );
    expect(checked).toEqual({
      ok: false,
      error:
        'Contact on the end card "Call/WhatsApp +234 809 111 2222" is too long for one line of the end card in this format. Shorten it, for example to the number or handle alone.',
    });
    expect(fit.asked).toEqual(["Call/WhatsApp +234 809 111 2222"]);
  });

  it("measures nothing for a shape it refuses, or for no contact", async () => {
    const fit = fitByChars();
    expect((await checkEndCardContact("Order now", fit)).ok).toBe(false);
    expect(await checkEndCardContact("", fit)).toEqual({
      ok: true,
      contact: null,
    });
    expect(fit.asked).toEqual([]);
  });
});
