import { z } from "zod";
import type { DesignContext } from "@/lib/design/context";
import { BRIEF_FACT_KINDS } from "@/lib/jobs/directions/brief-facts";
import { OFFERING_KINDS } from "@/lib/jobs/directions/brief-read";
import {
  VIDEO_LIMITS,
  type VideoAspect,
  type VideoPlan,
  type VideoPlanProblem,
} from "@/lib/video/contract";
import { endCardCtaChars } from "./end-card-fit";

/* Looser than VIDEO_LIMITS on purpose: an answer a few characters over is
   repaired with the validator's named problem, where a schema failure would
   throw the whole answer away. */
export const videoPlanAnswerSchema = z.object({
  offering: z.object({
    kind: z.enum(OFFERING_KINDS),
    phrase: z.string().max(120),
  }),
  facts: z
    .array(
      z.object({ kind: z.enum(BRIEF_FACT_KINDS), text: z.string().max(200) }),
    )
    .max(20),
  motionPrompt: z.string().max(VIDEO_LIMITS.motionPromptChars * 2),
  negativePrompt: z.string().max(VIDEO_LIMITS.negativePromptChars * 2),
  headline: z.string().max(VIDEO_LIMITS.headlineChars * 3),
  cta: z.string().max(VIDEO_LIMITS.ctaChars * 3),
});

export type VideoPlanAnswer = z.infer<typeof videoPlanAnswerSchema>;

const ASPECT_WORDS: Record<VideoAspect, string> = {
  "9:16": "a vertical 9:16 phone video (Reels, TikTok)",
  "1:1":
    "a vertical 9:16 video that will be cropped to a square around the product, so keep the product near the middle",
  "16:9": "a landscape 16:9 video",
};

export const VIDEO_PLAN_SYSTEM = [
  "You are the creative director of a short product ad for a small business. You write two things: the motion prompt an image-to-video model films from, and the two lines of copy our own designers lay over the clip.",
  "The motion prompt describes camera movement, light and the product's own motion only. The product must stay exactly as it is in the photo: same shape, colour, label and logo, never redrawn, morphed, multiplied or replaced. Never ask the video model for any text, caption, title, logo, sign or watermark; our overlay adds the brand.",
  "The copy is for a buyer scrolling past. Never address the business owner or a designer, never repeat the brief's notes to the designer, and never state a price, date, number, discount, award or promise the brief does not state in its own words.",
  "The copy never carries a contact, even the brief's own: no phone number, web address, email, @ or handle, and no platform or channel name (WhatsApp, Instagram, TikTok, Facebook, X, DM, call, text us, link in bio). Our end card prints the owner's own contact after the CTA itself, when the owner gives one.",
].join(" ");

export function buildVideoPlanPrompt({
  context,
  aspect,
  durationS,
  hasPhoto,
  contactLine = null,
}: {
  context: DesignContext;
  aspect: VideoAspect;
  durationS: number;
  hasPhoto: boolean;
  /** The owner's contact the end card prints after the CTA. */
  contactLine?: string | null;
}): string {
  const brand = context.brandSummary;
  return [
    `Brand: ${brand.name}.`,
    brand.businessType ? `Business: ${brand.businessType}.` : null,
    brand.tone ? `Tone: ${brand.tone}.` : null,
    brand.wordsAvoid ? `Words the brand avoids: ${brand.wordsAvoid}.` : null,
    context.title ? `Title: ${context.title}` : null,
    context.briefText?.trim()
      ? `Brief:\n${context.briefText.trim()}`
      : "There is no brief: work from the photo and the brand alone.",
    hasPhoto
      ? "The attached photo is the product. The clip starts from it."
      : "There is no product photo: the clip is filmed from your words alone, so describe the product plainly.",
    `Format: ${ASPECT_WORDS[aspect]}, ${durationS} seconds, with the model's own ambient sound.`,
    `"motionPrompt": at most ${VIDEO_LIMITS.motionPromptChars} characters. Aim for 60 to 90 words. One continuous shot: a slow, smooth camera move (push-in, orbit or glide) on the product in soft, premium light, a believable setting, and gentle motion around it (steam, condensation, fabric, light sweep). The product stays whole and in frame for all ${durationS} seconds.`,
    `"negativePrompt": at most ${VIDEO_LIMITS.negativePromptChars} characters, comma-separated things the clip must not show.`,
    `"headline": the lower third over the first 2.5 seconds. At most ${VIDEO_LIMITS.headlineWords} words and ${VIDEO_LIMITS.headlineChars} characters, no full stop, no contact. Name the product or what it does for the buyer, in the brief's words where it has them.`,
    `"cta": the end card's action, at most ${endCardCtaChars(aspect)} characters, no full stop, no contact and no channel. Use the action the brief asks the buyer to take, with its verb ("Order yours today", "Book your table"); if the brief names no action, a plain invitation ("Shop now"). ${contactLine ? `The end card prints "${contactLine}" on its own line under your CTA, so the CTA must not repeat where to go: write "Order now", never "Order on WhatsApp".` : 'The CTA must not say where to go: write "Order now", never "Order on WhatsApp".'}`,
    `"offering": what the brief promotes, as {kind, phrase}, phrase copied exactly from the brief ("" and kind "none" when it names nothing).`,
    `"facts": every hard fact in the brief a buyer would act on (day, date, time, price, quantity, place, contact, offer, condition), each copied character for character, as {kind, text}. Not the product's own name.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The one repair: the plan as it was and exactly what to change. */
export function buildVideoPlanRepairPrompt(
  plan: VideoPlan,
  problems: VideoPlanProblem[],
): string {
  return [
    "Your plan broke these rules. Fix exactly these and keep everything else as it was:",
    problems.map((p) => `- ${p.detail}`).join("\n"),
    ...(problems.some(
      (problem) =>
        problem.field === "motionPrompt" && problem.rule === "copy-length",
    )
      ? [
          "Rewrite motionPrompt in 60 to 90 words. Keep the product identity, camera move, light, and motion. Cut redundant phrasing and extra scene directions.",
        ]
      : []),
    `Your plan was:\n${JSON.stringify(
      {
        motionPrompt: plan.motionPrompt,
        negativePrompt: plan.negativePrompt,
        headline: plan.headline,
        cta: plan.cta,
      },
      null,
      2,
    )}`,
    "Answer with the whole plan again, offering and facts included.",
  ].join("\n\n");
}
