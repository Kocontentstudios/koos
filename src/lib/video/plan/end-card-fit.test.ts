import { describe, expect, it } from "vitest";
import { monospaceMeasurer } from "@/lib/design/document/fixtures";
import {
  endCardContactFit,
  endCardContactLine,
  endCardCtaChars,
  endCardFit,
  endCardPill,
} from "./end-card-fit";

describe("endCardPill: V2-b's end-card CTA pill", () => {
  /* V2-b overlay/layout.ts: ctaSize round(60u), ctaPadX round(68u), inside
     safeBox (side 0.06 on 9:16 and 1:1, 0.05 on 16:9), u = short side /
     1080. A V2 change to any of these must change this test with it. */
  it.each([
    ["9:16", 60, 1080 - 2 * 65 - 2 * 68],
    ["1:1", 60, 1080 - 2 * 65 - 2 * 68],
    ["16:9", 60, 1920 - 2 * 96 - 2 * 68],
  ] as const)("%s: %ipx type over %ipx", (aspect, fontSize, textWidth) => {
    expect(endCardPill(aspect)).toEqual({
      fontSize,
      fontWeight: 600,
      textWidth,
    });
  });
});

describe("endCardContactLine: the line under V2-b's pill", () => {
  /* V2-b overlay/layout.ts urlSize round(38u), layers.tsx weight 400, as
     wide as safeBox's content. Same rule: a V2 change moves this test. */
  it.each([
    ["9:16", 38, 1080 - 2 * 65],
    ["1:1", 38, 1080 - 2 * 65],
    ["16:9", 38, 1920 - 2 * 96],
  ] as const)("%s: %ipx type over %ipx", (aspect, fontSize, textWidth) => {
    expect(endCardContactLine(aspect)).toEqual({
      fontSize,
      fontWeight: 400,
      textWidth,
    });
  });

  it("holds what the pill could not: a labelled number on 9:16", async () => {
    const line = "Call/WhatsApp +234 803 555 0142";
    expect(await endCardFit("9:16", monospaceMeasurer())(line)).toBe(false);
    expect(await endCardContactFit("9:16", monospaceMeasurer())(line)).toBe(
      true,
    );
  });

  it("still refuses a line wider than the safe box", async () => {
    const fit = endCardContactFit("9:16", monospaceMeasurer());
    expect(await fit("x".repeat(60))).toBe(false);
  });
});

describe("endCardFit: one line, by fitText over a measurer", () => {
  /* The monospace stand-in sets every character at 0.5em: 30px at 60px,
     so the 9:16 pill (814px, 797px after fitText's wrap slack) holds 26. */
  const fit = endCardFit("9:16", monospaceMeasurer());

  it("fits a line that sets on one line", async () => {
    expect(await fit("x".repeat(26))).toBe(true);
    expect(await fit("Order now · 0809 111 2222")).toBe(true);
  });

  it("refuses a line that would wrap", async () => {
    expect(await fit("x".repeat(27))).toBe(false);
    expect(await fit("Order yours today · WhatsApp 0809 111 2222")).toBe(false);
  });

  it("refuses one word wider than the pill", async () => {
    expect(await fit("w".repeat(40))).toBe(false);
  });

  it("takes an empty line as fitting", async () => {
    expect(await fit("   ")).toBe(true);
  });

  it("is wider on 16:9", async () => {
    const wide = endCardFit("16:9", monospaceMeasurer());
    expect(await wide("Order yours today · WhatsApp 0809 111 2222")).toBe(true);
  });
});

describe("endCardCtaChars: the limit the prompt names", () => {
  it("is the narrowest pill's, never over the contract's 28", () => {
    expect(endCardCtaChars("9:16")).toBe(21);
    expect(endCardCtaChars("1:1")).toBe(21);
    expect(endCardCtaChars("16:9")).toBe(28);
    expect(endCardCtaChars()).toBe(21);
  });
});
