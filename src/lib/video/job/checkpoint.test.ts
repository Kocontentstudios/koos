import { describe, expect, it } from "vitest";
import { VIDEO_LIMITS, VIDEO_PROGRESS_COPY } from "@/lib/video/contract";
import {
  initialCheckpoint,
  providerPollDue,
  readCheckpoint,
  readVideoJobInput,
  videoClaimIsEarly,
} from "./checkpoint";
import { failureFrom, OUR_SIDE, ownerCopy, VideoJobFailure } from "./failure";
import { IMAGE_KEY, SET_ID, T0, VIDEO_ID } from "./testing";

describe("initialCheckpoint", () => {
  it("starts a product clip planning and a slideshow composing", () => {
    expect(initialCheckpoint("product")).toEqual({
      stage: "planning",
      attempts: 0,
      pollFailures: 0,
      progress: {
        stage: "planning",
        message: VIDEO_PROGRESS_COPY.product.planning,
      },
    });
    expect(initialCheckpoint("slideshow").stage).toBe("composing");
    expect(initialCheckpoint("slideshow").progress.message).toBe(
      VIDEO_PROGRESS_COPY.slideshow.composing,
    );
  });
});

describe("readCheckpoint", () => {
  it("starts fresh from an empty or foreign result", () => {
    expect(readCheckpoint(null, "product").stage).toBe("planning");
    expect(readCheckpoint({ progress: 3 }, "product").stage).toBe("planning");
    expect(readCheckpoint({ stage: "rendering" }, "product").stage).toBe(
      "planning",
    );
  });

  it("keeps what a slice parked and the resume driver's counter", () => {
    const cp = readCheckpoint(
      {
        stage: "submitted",
        attempts: 1,
        pollFailures: 2,
        resumeCount: 1,
        paused: false,
        operation: { operationId: "op" },
      },
      "product",
    );
    expect(cp.stage).toBe("submitted");
    expect(cp.attempts).toBe(1);
    expect(cp.pollFailures).toBe(2);
    expect(cp.resumeCount).toBe(1);
    expect(cp.operation?.operationId).toBe("op");
    expect(cp.progress.message).toBe(VIDEO_PROGRESS_COPY.product.submitted);
  });
});

describe("provider poll interval", () => {
  const at = (ms: number) => new Date(T0 + ms).toISOString();

  it("is due on the first check and once per interval after", () => {
    expect(providerPollDue({ stage: "submitted" }, T0)).toBe(true);
    expect(
      providerPollDue({ stage: "submitted", lastPolledAt: at(0) }, T0 + 1),
    ).toBe(false);
    expect(
      providerPollDue(
        { stage: "submitted", lastPolledAt: at(0) },
        T0 + VIDEO_LIMITS.providerPollIntervalMs,
      ),
    ).toBe(true);
    expect(
      providerPollDue({ stage: "submitted", lastPolledAt: "garbage" }, T0),
    ).toBe(true);
  });

  it("never holds back a stage that is not waiting on the provider", () => {
    expect(
      providerPollDue({ stage: "composing", lastPolledAt: at(0) }, T0),
    ).toBe(true);
  });

  it("tells the poll route when a claim would only park the job again", () => {
    const parked = { stage: "submitted", lastPolledAt: at(0), paused: true };
    expect(videoClaimIsEarly(parked, T0 + 1000)).toBe(true);
    expect(
      videoClaimIsEarly(parked, T0 + VIDEO_LIMITS.providerPollIntervalMs),
    ).toBe(false);
    expect(videoClaimIsEarly({ stage: "composing", paused: true }, T0)).toBe(
      false,
    );
    expect(videoClaimIsEarly(null, T0)).toBe(false);
  });
});

describe("readVideoJobInput", () => {
  it("reads a product clip and defaults its length and audio", () => {
    expect(
      readVideoJobInput({
        video: {
          kind: "product",
          videoId: VIDEO_ID,
          aspect: "1:1",
          imageKey: IMAGE_KEY,
        },
      }),
    ).toEqual({
      video: {
        kind: "product",
        videoId: VIDEO_ID,
        aspect: "1:1",
        durationS: VIDEO_LIMITS.productDurationS,
        audio: true,
        imageKey: IMAGE_KEY,
        briefId: null,
        prompt: null,
        endCardContact: null,
      },
    });
  });

  it("reads a slideshow", () => {
    expect(
      readVideoJobInput({
        video: { kind: "slideshow", videoId: VIDEO_ID, setId: SET_ID },
      }),
    ).toEqual({
      video: { kind: "slideshow", videoId: VIDEO_ID, setId: SET_ID },
    });
  });

  it("refuses anything else rather than guessing", () => {
    for (const bad of [
      null,
      {},
      { video: { kind: "product", videoId: "x", aspect: "9:16" } },
      { video: { kind: "product", videoId: VIDEO_ID, aspect: "4:5" } },
      { video: { kind: "slideshow", videoId: VIDEO_ID } },
      { video: { kind: "gif", videoId: VIDEO_ID } },
    ]) {
      expect(readVideoJobInput(bad)).toBeNull();
    }
  });
});

describe("error mapping (CONTRACT.md)", () => {
  it("keeps the owner out of every failure on our side", () => {
    for (const code of OUR_SIDE) {
      const copy = ownerCopy(code);
      expect(copy).toMatch(/our side|try again/i);
      expect(copy).not.toMatch(/your photo|your brief|your words/i);
    }
  });

  it("maps an unknown error to transient before composing and compose after", () => {
    expect(failureFrom(new Error("boom"), "transient").code).toBe("transient");
    expect(failureFrom(new Error("boom"), "compose").code).toBe("compose");
    expect(failureFrom("text", "compose").detail).toBe("text");
  });

  it("passes a VideoJobFailure through untouched", () => {
    const failure = new VideoJobFailure("refused", "rai");
    expect(failureFrom(failure, "compose")).toBe(failure);
  });

  it("keeps a tool's stderr in the detail for the log", () => {
    const err = Object.assign(new Error("ffmpeg exited 1"), {
      detail: "moov atom not found",
    });
    expect(failureFrom(err, "compose").detail).toContain("moov atom not found");
  });
});
