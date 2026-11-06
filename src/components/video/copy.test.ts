import { describe, expect, it } from "vitest";
import { VIDEO_FAILURE_COPY } from "@/lib/video/contract";
import {
  costLine,
  durationLabel,
  elapsedLabel,
  failureLineFor,
  failureRemedy,
  ownerSafeFailure,
  progressLine,
  quotaExceededLine,
  rateLimitLine,
  rateLimitReason,
  rateLimitWhen,
  resetDay,
  SLIDESHOW_COMPOSE_FAILURE,
  slideshowSeconds,
  startFailureLine,
  waitPhrase,
} from "./copy";

describe("costLine (rubric H16)", () => {
  it("names the monthly allowance before submit", () => {
    expect(costLine(20, null)).toBe("Uses 1 of your 20 videos this month.");
  });
  it("adds what is left once the route has said", () => {
    expect(costLine(20, 3)).toBe(
      "Uses 1 of your 20 videos this month. 3 left.",
    );
  });
  it("is singular for a one-video plan", () => {
    expect(costLine(1, null)).toBe("Uses 1 of your 1 video this month.");
  });
});

describe("quota reset day", () => {
  it("reads the reset instant in UTC, not the viewer's zone", () => {
    expect(resetDay("2026-12-01T00:00:00.000Z")).toBe("1 December");
  });
  it("drops the day when the body has none", () => {
    expect(resetDay("")).toBeNull();
    expect(quotaExceededLine(20, "")).toBe(
      "You have made all 20 videos for this month.",
    );
  });
  it("says when more can be made", () => {
    expect(quotaExceededLine(20, "2026-12-01T00:00:00.000Z")).toBe(
      "You have made all 20 videos for this month. You can make more from 1 December.",
    );
  });
});

describe("rate limit copy", () => {
  it("rounds the wait up to whole minutes", () => {
    expect(waitPhrase(61)).toBe("in about 2 minutes");
    expect(waitPhrase(30)).toBe("in about a minute");
    expect(waitPhrase(Number.NaN)).toBe("in about a minute");
  });
  it("says a slideshow limit without any quota words", () => {
    const line = rateLimitLine("slideshow", 600);
    expect(line).toBe(
      "You have turned several sets into videos in the last hour. Try again in about 10 minutes.",
    );
    expect(line).not.toMatch(/month|of your/i);
  });
});

describe("ownerSafeFailure (rubric H3)", () => {
  it.each(Object.values(VIDEO_FAILURE_COPY))(
    "passes our own copy through: %s",
    (copy) => {
      expect(ownerSafeFailure(copy)).toBe(copy);
    },
  );
  it.each([
    "googleapis: 503 UNAVAILABLE model overloaded",
    "Error: Cannot find module '/var/task/node_modules/ffmpeg-static/ffmpeg'",
    "Generation stalled. Please try again.",
    "",
    null,
    undefined,
  ])("never shows anything else: %j", (raw) => {
    expect(ownerSafeFailure(raw)).toBe(VIDEO_FAILURE_COPY.transient);
  });
});

describe("start failures never blame the owner", () => {
  it.each(["not_configured", "storage", "network", "unknown"] as const)(
    "%s is ours and says nothing was charged",
    (reason) => {
      const line = startFailureLine(reason);
      expect(line).toMatch(/nothing was charged/i);
      expect(line).not.toMatch(/your (photo|image|words|brief)/i);
    },
  );
});

describe("progress", () => {
  it("uses the contract's words for each stage", () => {
    expect(progressLine("product", "submitted")).toBe("Filming your product…");
    expect(progressLine("product", "composing")).toBe("Adding your brand…");
    expect(progressLine("product", null)).toBe("Planning your video…");
  });
  it("formats the clock", () => {
    expect(elapsedLabel(72_400)).toBe("1:12");
    expect(elapsedLabel(-5)).toBe("0:00");
    expect(durationLabel(8.02)).toBe("0:08");
    expect(durationLabel(7.98)).toBe("0:08");
    /* Integration round 1 L5: the card said 0:13 where the player said 0:12. */
    expect(durationLabel(12.8)).toBe("0:12");
    expect(durationLabel(null)).toBeNull();
  });
});

describe("slideshowSeconds", () => {
  it("holds the hook and CTA longer and adds one transition between each pair", () => {
    expect(
      slideshowSeconds(["hook", "body", "body", "body", "cta"]),
    ).toBeCloseTo(3 + 2.5 * 3 + 3 + 0.6 * 4);
    /* The critic's carousel: 3 + 2.5 + 2.5 + 3 + 3 x 0.6, probed at 12.8s. */
    expect(slideshowSeconds(["hook", "body", "body", "cta"])).toBeCloseTo(12.8);
    expect(slideshowSeconds([])).toBe(0);
  });
});

describe("failureRemedy: what Try again means after a failure", () => {
  it.each([
    ["transient", "same"],
    ["timeout", "same"],
    ["compose", "same"],
    ["fidelity", "same"],
    ["refused", "change"],
    ["invalid", "change"],
    ["plan", "change"],
    ["contact", "contact"],
    ["access", "none"],
  ] as const)("%s is %s", (code, remedy) => {
    expect(failureRemedy(VIDEO_FAILURE_COPY[code])).toBe(remedy);
  });

  it("text it does not know is ours", () => {
    expect(failureRemedy("something else")).toBe("same");
  });
});

describe("the rate-limit line in two parts", () => {
  it("joins back into the whole line", () => {
    expect(`${rateLimitReason("product")} ${rateLimitWhen(300)}`).toBe(
      rateLimitLine("product", 300),
    );
    expect(rateLimitWhen(30)).toBe("Try again in about a minute.");
  });
});

describe("failureLineFor", () => {
  it("never tells a slideshow it was adding the brand to a clip", () => {
    expect(failureLineFor("slideshow", VIDEO_FAILURE_COPY.compose)).toBe(
      SLIDESHOW_COMPOSE_FAILURE,
    );
    expect(SLIDESHOW_COMPOSE_FAILURE).toMatch(/Nothing was charged/);
    expect(failureLineFor("product", VIDEO_FAILURE_COPY.compose)).toBe(
      VIDEO_FAILURE_COPY.compose,
    );
    expect(failureLineFor("slideshow", VIDEO_FAILURE_COPY.transient)).toBe(
      VIDEO_FAILURE_COPY.transient,
    );
  });
});
