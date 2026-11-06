import { describe, expect, it } from "vitest";
import { createRendererMeasurer } from "@/lib/design/document/measure";
import { TEST_PROBE_LIMIT_MS } from "@/lib/design/document/testing-measure";
import { loadBrandFonts } from "@/lib/design/render/fonts";
import type { VideoAspect } from "@/lib/video/contract";
import { endCardContactFit, endCardFit } from "./end-card-fit";

/* The real measure: satori laying out the bundled Montserrat SemiBold, the
   face V2-b's end card draws the CTA in for a brand with no body font of
   its own. Widths at 60px (9:16 and 1:1 hold 814px, 16:9 1592px):
   "WhatsApp 0809 111 2222" 746, "Order now · @zoborepublic" 849,
   "orders@sheabyamaka.com" 845. */
async function fitFor(aspect: VideoAspect) {
  const fonts = await loadBrandFonts(null);
  return endCardFit(
    aspect,
    createRendererMeasurer({ fonts, probeLimitMs: TEST_PROBE_LIMIT_MS }),
  );
}

const CASES: [string, Record<VideoAspect, boolean>][] = [
  ["0809 111 2222", { "9:16": true, "1:1": true, "16:9": true }],
  ["WhatsApp 0809 111 2222", { "9:16": true, "1:1": true, "16:9": true }],
  ["@zoborepublic", { "9:16": true, "1:1": true, "16:9": true }],
  ["www.zoborepublic.ng", { "9:16": true, "1:1": true, "16:9": true }],
  ["Order now · 0809 111 2222", { "9:16": true, "1:1": true, "16:9": true }],
  [
    "Call/WhatsApp 0809 111 2222",
    { "9:16": false, "1:1": false, "16:9": true },
  ],
  ["orders@sheabyamaka.com", { "9:16": false, "1:1": false, "16:9": true }],
  ["Order now · @zoborepublic", { "9:16": false, "1:1": false, "16:9": true }],
  [
    "Order yours today · WhatsApp 0809 111 2222",
    { "9:16": false, "1:1": false, "16:9": true },
  ],
  [
    "Order yours today · Instagram @shea_by_amaka_official",
    { "9:16": false, "1:1": false, "16:9": false },
  ],
];

describe("endCardFit with the real face (smoke)", () => {
  it.each(["9:16", "1:1", "16:9"] as const)(
    "%s",
    async (aspect) => {
      const fit = await fitFor(aspect);
      const got = Object.fromEntries(
        await Promise.all(CASES.map(async ([line]) => [line, await fit(line)])),
      );
      expect(got).toEqual(
        Object.fromEntries(CASES.map(([line, want]) => [line, want[aspect]])),
      );
    },
    120_000,
  );
});

/* Owner-contact round 1, B11: ten ordinary Nigerian numbers, which on the
   60px pill fit beside "Order now" twice in ten and alone with "WhatsApp"
   six in ten on 9:16. On the contact line every one fits on every format,
   as does the contract's longest accepted value. */
const NUMBERS = [
  "0803 555 0142",
  "0806 000 9988",
  "0809 111 2222",
  "0908 765 4321",
  "0703 456 7890",
  "0802 222 3333",
  "0813 090 8080",
  "0705 500 6600",
  "+234 803 555 0142",
  "08035550142",
];
const CONTACT_LINES = [
  ...NUMBERS.flatMap((n) => [n, `WhatsApp ${n}`, `Call/WhatsApp ${n}`]),
  "orders@sheabyamaka.com",
  "Instagram @shea_by_amaka_official",
  "https://www.zoborepublic.ng/shop/zobo-1l",
];

describe("endCardContactFit with the real face (smoke)", () => {
  it.each(["9:16", "1:1", "16:9"] as const)(
    "%s",
    async (aspect) => {
      const fonts = await loadBrandFonts(null);
      const fit = endCardContactFit(
        aspect,
        createRendererMeasurer({ fonts, probeLimitMs: TEST_PROBE_LIMIT_MS }),
      );
      const wraps: string[] = [];
      for (const line of CONTACT_LINES) {
        if (!(await fit(line))) wraps.push(line);
      }
      expect(wraps).toEqual([]);
      expect(await fit("w".repeat(40))).toBe(aspect === "16:9");
    },
    120_000,
  );
});
