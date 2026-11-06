import { describe, expect, it } from "vitest";
import { contactHitsIn, statedNumbersIn } from "./copy-guard";

/*
 * Owner-contact round 2: the round-1 critic's guard probe (guard.txt). M12's
 * misspelled platforms and inbox phrases, and L14's stated number after a
 * dialling verb. The buyer lines are the probe's own, and must stay clean.
 */

const MISSPELT: string[] = [
  "Order on Whtsapp",
  "Order on Whatzapp",
  "Find us on Instgram",
  "Find us on lnstagram",
  "Find us on Instagrarn",
  "Find us on |nstagram",
  "Follow zobolagos on Tic Tok",
  "Follow zobolagos on Tiktk",
  "Find us on Facebok",
  "Follow on Snapchap",
  "Order on Telegrm",
  "Order via Bolt Food",
  "Order on Truecaller",
  "Hit our inbox",
  "Ping us to order",
];

const BUYER: string[] = [
  "Fine threads, fair price",
  "Threads of gold",
  "Last call for zobo",
  "Call it a treat",
  "Insta-ready glow",
  "20000mAh in your pocket",
  "Back Dec 25 2026",
  "Ẹ wá ra zobo",
  "Over 10000 happy customers",
  "Now 15000 only",
  "Was 20000, now 15000",
  "Call of the wild",
  "Calling all zobo lovers",
  "Ring in the new year",
  "Snap, sip, repeat",
  "X marks the spot",
  "Polka dot dress",
  "Big sale on bags",
  "Sip.Chill.Repeat",
  "Text that pops",
  "Made for the gram",
  "Gold ring, 18k",
  "Phone cases for every phone",
  "Signal red lipstick",
  "Google Pixel cases",
  "Amazon green dress",
  "Messenger bag restock",
  "Your daily dose of zobo",
  "Size 40-45 in stock",
  "Open 8.00 - 22.00",
  "From 1500 to 25000",
  "3 for 10000",
  "Wa ra zobo",
  "What's up, Lagos",
  "Snapshot of summer",
  "Tick tock, sale ends soon",
  "Facelift for your feed",
  "Telegraph your style",
  "Bolt down your order",
  "Pinging with flavour",
];

describe("M12: a platform one letter off is still the platform", () => {
  it.each(MISSPELT)("%s", (line) => {
    expect(contactHitsIn(line).length).toBeGreaterThan(0);
  });

  it.each(BUYER)("leaves buyer copy alone: %s", (line) => {
    expect(contactHitsIn(line)).toEqual([]);
  });
});

describe("L14: a number the brief states is a price, not after a dialling verb", () => {
  const stated = statedNumbersIn(
    "Zobo crate 15000. Ref 809111. Call 0809 111 2222",
  );

  it.each(["Call 809111", "Call 15000", "Text 809111 now", "WhatsApp 15000"])(
    "%s",
    (line) => {
      expect(
        contactHitsIn(line, { statedNumbers: stated }).length,
      ).toBeGreaterThan(0);
    },
  );

  it.each(["Crate 15000", "Bundle 809111", "Now 15000 only"])(
    "still passes %s",
    (line) => {
      expect(contactHitsIn(line, { statedNumbers: stated })).toEqual([]);
    },
  );
});
