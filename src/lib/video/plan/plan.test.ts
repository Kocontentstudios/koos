import { describe, expect, it } from "vitest";
import type { DesignContext } from "@/lib/design/context";
import { ART_DIRECTOR_IMAGE_MAX_BYTES } from "@/lib/jobs/directions/brief";
import { directionsContext } from "@/lib/jobs/directions/fixtures";
import { OVERLAY_TIMINGS } from "@/lib/video/contract";
import { planVideo, type VideoPlanAsk } from "./plan";
import type { VideoPlanAnswer } from "./prompt";
import { fitByChars } from "./testing";
import { VIDEO_NEGATIVE_BASE } from "./validate";

const context = directionsContext({
  brand: { id: "b", name: "Shea Haus", logoUrl: null },
  brandSummary: { name: "Shea Haus", overview: "Whipped shea butter, Abuja" },
  title: "Whipped shea",
  briefText:
    "Our whipped shea butter in the amber jar. ₦6,000 a jar. DM us on Instagram to order.",
}) as DesignContext;

function answer(over: Partial<VideoPlanAnswer> = {}): VideoPlanAnswer {
  return {
    offering: { kind: "product", phrase: "whipped shea butter" },
    facts: [{ kind: "price", text: "₦6,000 a jar" }],
    motionPrompt:
      "Slow orbit around an amber jar of whipped shea butter on linen, soft morning light, a fingertip lifting a swirl.",
    negativePrompt: "blur",
    headline: "Whipped shea, made in Abuja",
    cta: "Order yours today",
    ...over,
  };
}

function scripted(...answers: (VideoPlanAnswer | Error)[]) {
  const calls: Parameters<VideoPlanAsk>[0][] = [];
  const ask: VideoPlanAsk = async (call) => {
    calls.push(call);
    const next = answers.shift();
    if (!next) throw new Error("no more scripted answers");
    if (next instanceof Error) throw next;
    return next;
  };
  return { ask, calls };
}

const image = {
  bytes: new Uint8Array([0xff, 0xd8]),
  contentType: "image/jpeg",
};

describe("planVideo", () => {
  it("makes one model call for a plan that keeps the rules", async () => {
    const { ask, calls } = scripted(answer());
    const result = await planVideo(
      { context, aspect: "9:16", durationS: 8, image },
      { ask, fit: fitByChars() },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].image).toBe(image);
    expect(result.modelCalls).toBe(1);
    expect(result.repaired).toBe(false);
    expect(result.problems).toEqual([]);
    expect(result.plan.overlays).toEqual(OVERLAY_TIMINGS);
    expect(result.plan.negativePrompt.startsWith(VIDEO_NEGATIVE_BASE)).toBe(
      true,
    );
  });

  it("holds the brief read to the brief's own words", async () => {
    const { ask } = scripted(
      answer({
        offering: { kind: "product", phrase: "shea body cream" },
        facts: [
          { kind: "price", text: "₦6,000 a jar" },
          { kind: "date", text: "Friday 3 March" },
        ],
      }),
    );
    const result = await planVideo(
      { context, aspect: "9:16", durationS: 8, image: null },
      { ask, fit: fitByChars() },
    );
    expect(result.offering).toBeNull();
    expect(result.facts.map((f) => f.text)).toEqual(["₦6,000 a jar"]);
  });

  it("repairs a failing plan once, naming what broke", async () => {
    const { ask, calls } = scripted(
      answer({ cta: "Shop the range" }),
      answer({ cta: "Order yours" }),
    );
    const result = await planVideo(
      { context, aspect: "9:16", durationS: 8, image: null },
      { ask, fit: fitByChars() },
    );
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain('the CTA "Shop the range" does not name');
    expect(result).toMatchObject({
      modelCalls: 2,
      repaired: true,
      problems: [],
    });
    expect(result.plan.cta).toBe("Order yours");
  });

  it("asks for a shorter rewrite when the motion prompt exceeds the limit", async () => {
    const { ask, calls } = scripted(
      answer({
        motionPrompt: "Slow camera orbit around the whole jar. ".repeat(40),
      }),
      answer(),
    );
    const result = await planVideo(
      { context, aspect: "1:1", durationS: 8, image },
      { ask, fit: fitByChars() },
    );
    expect(calls[1].prompt).toContain("Rewrite motionPrompt in 60 to 90 words");
    expect(result.repaired).toBe(true);
    expect(result.problems).toEqual([]);
  });

  it("refuses with the problems left when the repair still fails", async () => {
    const { ask, calls } = scripted(
      answer({ headline: "Now only ₦4,000 a jar" }),
      answer({ headline: "Was ₦9,000, now ₦4,000" }),
    );
    const result = await planVideo(
      { context, aspect: "9:16", durationS: 8, image: null },
      { ask, fit: fitByChars() },
    );
    expect(calls).toHaveLength(2);
    expect(result.repaired).toBe(false);
    expect(result.problems.map((p) => p.rule)).toContain("invented-fact");
  });

  it("never repairs twice", async () => {
    const { ask, calls } = scripted(
      answer({ cta: "" }),
      answer({ cta: "" }),
      answer(),
    );
    await planVideo(
      { context, aspect: "9:16", durationS: 8, image: null },
      { ask, fit: fitByChars() },
    );
    expect(calls).toHaveLength(2);
  });

  it("refuses rather than ships when the repair call itself fails", async () => {
    const { ask } = scripted(answer({ cta: "" }), new Error("model down"));
    const result = await planVideo(
      { context, aspect: "9:16", durationS: 8, image: null },
      { ask, fit: fitByChars() },
    );
    expect(result.problems.map((p) => p.rule)).toEqual(["empty"]);
  });

  it("lets a first-call error reach the job, which maps it as ours", async () => {
    const { ask } = scripted(new Error("429 from the model"));
    await expect(
      planVideo(
        { context, aspect: "9:16", durationS: 8, image: null },
        { ask, fit: fitByChars() },
      ),
    ).rejects.toThrow("429");
  });

  it("does not send the planner a photo over the art director's size cap", async () => {
    const { ask, calls } = scripted(answer());
    await planVideo(
      {
        context,
        aspect: "1:1",
        durationS: 8,
        image: {
          bytes: new Uint8Array(ART_DIRECTOR_IMAGE_MAX_BYTES + 1),
          contentType: "image/jpeg",
        },
      },
      { ask, fit: fitByChars() },
    );
    expect(calls[0].image).toBeNull();
    expect(calls[0].prompt).toContain("The attached photo is the product");
    expect(calls[0].prompt).toContain("cropped to a square");
  });

  it("tells the model the overlay is ours and the copy is for the buyer", async () => {
    const { ask, calls } = scripted(answer());
    await planVideo(
      { context, aspect: "16:9", durationS: 8, image: null },
      { ask, fit: fitByChars() },
    );
    expect(calls[0].system).toMatch(/Never ask the video model for any text/);
    expect(calls[0].system).toMatch(/Never address the business owner/);
    expect(calls[0].prompt).toContain("landscape 16:9");
  });
});
