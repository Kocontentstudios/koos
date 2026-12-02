import { describe, expect, it } from "vitest";
import { monthlyVideoLimit } from "./monthly-limit";

describe("monthlyVideoLimit", () => {
  it.each([
    [undefined, 20],
    ["", 20],
    ["0", 20],
    ["-3", 20],
    ["abc", 20],
    ["12.5", 20],
    [" 40 ", 40],
    ["5", 5],
  ])("%j reads as %i", (raw, limit) => {
    expect(monthlyVideoLimit({ VIDEO_GENERATION_MONTHLY_QUOTA: raw })).toBe(
      limit,
    );
  });
});
