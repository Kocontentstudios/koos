import { describe, expect, it } from "vitest";
import { koVideoEnabled } from "./flag";

describe("koVideoEnabled", () => {
  it("is off unless the flag says on", () => {
    expect(koVideoEnabled({})).toBe(false);
    expect(koVideoEnabled({ FEATURE_KO_VIDEO: "" })).toBe(false);
    expect(koVideoEnabled({ FEATURE_KO_VIDEO: "0" })).toBe(false);
    expect(koVideoEnabled({ FEATURE_KO_VIDEO: "off" })).toBe(false);
    expect(koVideoEnabled({ FEATURE_KO_VIDEO: "enabled" })).toBe(false);
  });

  it.each(["1", "true", "on", "yes", " TRUE "])("is on for %s", (value) => {
    expect(koVideoEnabled({ FEATURE_KO_VIDEO: value })).toBe(true);
  });

  it("ignores the other feature flags", () => {
    expect(koVideoEnabled({ FEATURE_MULTI_FRAME: "1" })).toBe(false);
  });
});
