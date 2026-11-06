import { describe, expect, it } from "vitest";
import { brandContactsOf } from "./brand-contacts";
import { parseOwnerContact } from "./owner-contact";

describe("brandContactsOf: the profile's own contacts, for the prefill", () => {
  it("reads the website and the social and WhatsApp links, best first", () => {
    expect(
      brandContactsOf({
        websiteUrl: "https://www.zoborepublic.ng/",
        helpfulLinks:
          "https://drive.google.com/drive/folders/abc, https://instagram.com/zoborepublic, https://wa.me/2348091112222, https://www.tiktok.com/@zobo.ng, https://punchng.com/zobo-feature",
      }),
    ).toEqual({
      contacts: [
        { channel: "whatsapp", value: "wa.me/2348091112222" },
        { channel: "instagram", value: "@zoborepublic" },
        { channel: "tiktok", value: "@zobo.ng" },
        { channel: "web", value: "www.zoborepublic.ng" },
      ],
    });
  });

  it("never offers a Drive folder or a press piece", () => {
    const { contacts } = brandContactsOf({
      websiteUrl: null,
      helpfulLinks:
        "drive.google.com/x, https://punchng.com/feature, https://linktr.ee/zobo",
    });
    expect(contacts).toEqual([]);
  });

  it("never offers a number, handle or email written in prose: prose cannot say whose it is", () => {
    expect(
      brandContactsOf({
        websiteUrl: null,
        helpfulLinks:
          "WhatsApp 0809 111 2222, IG @zoborepublic, orders@zobo.ng",
      }).contacts,
    ).toEqual([]);
  });

  it("gives each contact once", () => {
    const { contacts } = brandContactsOf({
      websiteUrl: "https://instagram.com/zoborepublic",
      helpfulLinks: "instagram.com/zoborepublic, @zoborepublic on Instagram",
    });
    expect(contacts).toEqual([
      { channel: "instagram", value: "@zoborepublic" },
    ]);
  });

  it("offers only what the end card's field accepts", () => {
    const { contacts } = brandContactsOf({
      websiteUrl: `https://www.${"z".repeat(50)}.ng`,
      helpfulLinks: "https://instagram.com/zoborepublic",
    });
    expect(contacts).toEqual([
      { channel: "instagram", value: "@zoborepublic" },
    ]);
    for (const c of contacts) expect(parseOwnerContact(c.value).ok).toBe(true);
  });

  it("is empty when the profile gives nothing", () => {
    expect(brandContactsOf({ websiteUrl: null, helpfulLinks: null })).toEqual({
      contacts: [],
    });
  });

  /* Owner-contact round 1, M15: the critic's profiles (brand-contacts.txt),
     each a row. */
  it.each([
    [
      "an Instagram post",
      "Instagram post we liked: https://www.instagram.com/p/Cxyz123/",
      [],
    ],
    [
      "a reel and a TikTok video",
      "Reel: https://www.instagram.com/reel/Cabc/ ; TikTok video https://www.tiktok.com/@zobo/video/123",
      [],
    ],
    [
      "a competitor's account",
      "Competitor we like: instagram.com/otherbrand",
      [],
    ],
    [
      "a private number in prose beside a press piece",
      "Press: https://techcabal.com/2026/zobo ; my personal number for the agency 0803 555 0142",
      [],
    ],
    [
      "a share link among profiles",
      "https://linktr.ee/zobo https://x.com/zobo https://facebook.com/zoborepublic https://facebook.com/share/abc",
      [
        { channel: "x", value: "@zobo" },
        { channel: "facebook", value: "@zoborepublic" },
      ],
    ],
    [
      "reserved pages and stories",
      "https://instagram.com/explore, https://instagram.com/stories/zobo/1, https://x.com/zobo/status/1, https://youtube.com/watch?v=abc, https://facebook.com/profile.php?id=1",
      [],
    ],
    [
      "profiles written every usual way",
      "Insta: https://www.instagram.com/zoborepublic/?igsh=abc\nhttps://m.facebook.com/zobo.fb\nhttps://www.tiktok.com/@zobo.ng\nhttps://www.youtube.com/@zoboyt\nhttps://www.snapchat.com/add/zobo_ng\nhttps://t.me/zobotg\n(https://wa.me/2348091112222)",
      [
        { channel: "whatsapp", value: "wa.me/2348091112222" },
        { channel: "instagram", value: "@zoborepublic" },
        { channel: "tiktok", value: "@zobo.ng" },
        { channel: "facebook", value: "@zobo.fb" },
        { channel: "snapchat", value: "@zobo_ng" },
        { channel: "telegram", value: "@zobotg" },
        { channel: "youtube", value: "@zoboyt" },
      ],
    ],
  ] as const)("%s", (_why, helpfulLinks, want) => {
    expect(
      brandContactsOf({ websiteUrl: null, helpfulLinks }).contacts,
    ).toEqual(want);
  });

  it("keeps the brand's own account beside a competitor's", () => {
    expect(
      brandContactsOf({
        websiteUrl: null,
        helpfulLinks:
          "Our IG: instagram.com/zoborepublic\nCompetitor we like: instagram.com/otherbrand",
      }).contacts,
    ).toEqual([{ channel: "instagram", value: "@zoborepublic" }]);
  });

  it("never offers @reel as the default prefill", () => {
    const { contacts } = brandContactsOf({
      websiteUrl: "https://www.zoborepublic.ng",
      helpfulLinks: "https://www.instagram.com/reel/Cabc/",
    });
    expect(contacts).toEqual([
      { channel: "web", value: "www.zoborepublic.ng" },
    ]);
  });
});
