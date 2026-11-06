import { describe, expect, it } from "vitest";
import { VIDEO_LIMITS } from "@/lib/video/contract";
import {
  brandContactsFrom,
  endCardContactFor,
  endCardPreview,
  isContactRefusal,
  rankContacts,
} from "./end-card-contact";

describe("rankContacts: WhatsApp or phone, then a handle, then the site", () => {
  it("puts WhatsApp before phone before any handle before the web", () => {
    expect(
      rankContacts([
        { channel: "web", value: "zobo.ng" },
        { channel: "email", value: "hi@zobo.ng" },
        { channel: "instagram", value: "@zobo" },
        { channel: "phone", value: "0809 111 2222" },
        { channel: "whatsapp", value: "wa.me/2348091112222" },
      ]).map((c) => c.channel),
    ).toEqual(["whatsapp", "phone", "instagram", "web", "email"]);
  });

  it("a handle beats the website when there is no number", () => {
    expect(
      rankContacts([
        { channel: "web", value: "zobo.ng" },
        { channel: "tiktok", value: "@zobo" },
      ])[0],
    ).toEqual({ channel: "tiktok", value: "@zobo" });
  });

  it("keeps the server's order within a rank and drops repeats", () => {
    expect(
      rankContacts([
        { channel: "x", value: "@zobo_x" },
        { channel: "instagram", value: "@zobo" },
        { channel: "handle", value: "@ZOBO" },
      ]),
    ).toEqual([
      { channel: "x", value: "@zobo_x" },
      { channel: "instagram", value: "@zobo" },
    ]);
  });
});

describe("brandContactsFrom: the route's body read strictly", () => {
  it("keeps known channels with a one-line value", () => {
    expect(
      brandContactsFrom({
        contacts: [
          { channel: "whatsapp", value: "WhatsApp 0809 111 2222" },
          { channel: "fax", value: "01 234" },
          { channel: "web", value: "a\nb" },
          {
            channel: "web",
            value: "x".repeat(VIDEO_LIMITS.endCardContactChars + 1),
          },
          { channel: "phone", value: "  " },
          { channel: "phone" },
          null,
        ],
      }),
    ).toEqual([{ channel: "whatsapp", value: "WhatsApp 0809 111 2222" }]);
  });

  it.each([[null], [{}], [{ contacts: "x" }], ["text"]])(
    "is unreadable for %j",
    (body) => {
      expect(brandContactsFrom(body)).toBeNull();
    },
  );
});

describe("isContactRefusal: only the field's own sentence is shown", () => {
  it("accepts the route's shape and fit refusals", () => {
    expect(
      isContactRefusal(
        'Contact on the end card must be one phone number, @handle, email or web address, for example "0809 111 2222".',
      ),
    ).toBe(true);
    expect(
      isContactRefusal("Contact on the end card must be on one line."),
    ).toBe(true);
  });

  it.each([
    ['kind must be "product" or "slideshow".'],
    ["Invalid imageKey."],
    ["Contact on the end card <b>x</b>"],
    ["Contact on the end card\nstack trace"],
    [`Contact on the end card ${"x".repeat(400)}`],
    [42],
    [undefined],
  ])("refuses %j", (message) => {
    expect(isContactRefusal(message)).toBe(false);
  });
});

describe("endCardPreview and endCardContactFor", () => {
  it("keeps the call to action on its own line and the contact under it", () => {
    expect(endCardPreview(" @zobo ", false)).toEqual({
      cta: "Order now",
      contact: "@zobo",
    });
  });

  it("previews exactly what is sent under the call to action", () => {
    for (const [value, none] of [
      ["  WhatsApp 0809 111 2222 ", false],
      ["0809 111 2222", true],
      ["   ", false],
      ["", false],
    ] as const) {
      expect(endCardPreview(value, none).contact).toBe(
        endCardContactFor(value, none),
      );
    }
  });

  it("No contact and blank leave nothing under the call to action", () => {
    expect(endCardPreview("WhatsApp 0809 111 2222", true).contact).toBeNull();
    expect(endCardPreview("   ", false).contact).toBeNull();
  });

  it("sends the trimmed text, or nothing for none or blank", () => {
    expect(endCardContactFor("  0809 111 2222 ", false)).toBe("0809 111 2222");
    expect(endCardContactFor("0809 111 2222", true)).toBeNull();
    expect(endCardContactFor("  ", false)).toBeNull();
  });
});
