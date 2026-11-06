import { generateObject } from "ai";
import { z } from "zod";
import { getModel } from "@/lib/ai/provider";
import type { SubjectBox } from "@/lib/design/document/subject";
import { imageMediaType, withTimeout } from "@/lib/design/quality/vision";

/**
 * Rubric H7: is the product in a frame of the provider's clip the same
 * product as in the owner's photo? Round 1 asked only "is this a drink?"
 * of the frame alone, so a morphed label or a shifted colour passed. Here
 * the judge sees the owner's photo (cut to the product) beside the frame
 * and answers on shape, colour, label and logo separately; code, not the
 * model, turns those answers into the verdict.
 */

export const FIDELITY_JUDGE_TIMEOUT_MS = 25_000;
const FIDELITY_MAX_OUTPUT_TOKENS = 500;
/* Large enough to read a label's layout and a logo's shape, small enough
   for two images per call to stay quick. */
const JUDGE_EDGE = 1024;
/* Room around the photo's subject box, so the crop never cuts the edge of
   the bottle the model must compare. */
const CROP_MARGIN = 0.08;

const trait = z
  .enum(["same", "changed", "not visible"])
  .describe(
    '"same" when it matches the photo, "changed" when it differs in any way a customer would notice, "not visible" when this frame cannot show it (turned away, out of frame, hidden).',
  );

export const fidelityAnswerSchema = z.object({
  productVisible: z
    .boolean()
    .describe(
      "True if the product from the first image appears in the second image at all.",
    ),
  shape: trait.describe(
    "The product's outline and proportions: silhouette, cap, neck, edges, number of items.",
  ),
  colour: trait.describe(
    "The product's own colours: the container, the contents, the label's colours.",
  ),
  label: trait.describe(
    "The label or packaging print: its layout, its blocks of colour, and any words on it, which must not be warped, scrambled, new or missing.",
  ),
  logo: trait.describe(
    'The brand mark on the product, if it has one. "not visible" when the product carries none.',
  ),
  differences: z.string().describe('In a few words, what differs, or "none".'),
});

export type FidelityAnswer = z.infer<typeof fidelityAnswerSchema>;

const SYSTEM = `You check AI-generated product videos for a design studio before a client sees them. The first image is the client's own photograph of their product. The second is one frame of a video a model made from that photograph. Your only question is whether the product in the frame is still exactly the client's product. Camera angle, distance, lighting, motion blur, reflections, background, props and hands do NOT matter. What matters is the product itself: a changed silhouette, a recoloured container or drink, a label whose layout or lettering is warped, scrambled, invented or missing, a different or distorted logo, or a different product altogether. Be strict: a client would refuse a video where their label reads differently. When the frame turns part of the product away, say that trait is not visible rather than guessing.`;

/** The verdict from the judge's answers: any change, or no product at all,
 *  is a miss. Null when the answer is off the schema. */
export function fidelityVerdictFrom(answer: unknown): boolean | null {
  const parsed = fidelityAnswerSchema.safeParse(answer);
  if (!parsed.success) return null;
  const a = parsed.data;
  if (!a.productVisible) return false;
  const traits = [a.shape, a.colour, a.label, a.logo];
  if (traits.includes("changed")) return false;
  /* A frame that shows none of the product's traits compared nothing. */
  if (traits.every((t) => t === "not visible")) return null;
  return true;
}

/** The photo's product region as a share box, widened by CROP_MARGIN and
 *  held inside the image, in pixels. Null when it would not be a region. */
export function cropRegion(
  subject: SubjectBox | null,
  size: { width: number; height: number },
): { left: number; top: number; width: number; height: number } | null {
  if (!subject || size.width <= 0 || size.height <= 0) return null;
  const x0 = Math.max(0, subject.x - CROP_MARGIN);
  const y0 = Math.max(0, subject.y - CROP_MARGIN);
  const x1 = Math.min(1, subject.x + subject.w + CROP_MARGIN);
  const y1 = Math.min(1, subject.y + subject.h + CROP_MARGIN);
  const left = Math.round(x0 * size.width);
  const top = Math.round(y0 * size.height);
  const width = Math.min(size.width - left, Math.round((x1 - x0) * size.width));
  const height = Math.min(
    size.height - top,
    Math.round((y1 - y0) * size.height),
  );
  return width >= 16 && height >= 16 ? { left, top, width, height } : null;
}

type JudgeImage = { bytes: Uint8Array; mediaType: string };

async function prepared(
  bytes: Uint8Array,
  subject: SubjectBox | null = null,
): Promise<JudgeImage | null> {
  try {
    const { default: sharp } = await import("sharp");
    /* No .rotate(): the photo look boxed the subject on the unrotated
       pixels (plate-check.ts smaller()), so the crop must use the same. */
    let image = sharp(bytes, { failOn: "none" });
    if (subject) {
      const meta = await image.metadata();
      const region = cropRegion(subject, {
        width: meta.width ?? 0,
        height: meta.height ?? 0,
      });
      if (region) image = image.extract(region);
    }
    const out = await image
      .resize(JUDGE_EDGE, JUDGE_EDGE, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 85 })
      .toBuffer();
    return { bytes: new Uint8Array(out), mediaType: "image/jpeg" };
  } catch {
    const mediaType = imageMediaType(bytes);
    return mediaType ? { bytes, mediaType } : null;
  }
}

export type FidelityAsk = (call: {
  system: string;
  text: string;
  reference: JudgeImage;
  frame: JudgeImage;
  timeoutMs: number;
}) => Promise<unknown>;

export const askFidelityModel: FidelityAsk = async ({
  system,
  text,
  reference,
  frame,
  timeoutMs,
}) => {
  const { object } = await withTimeout(
    generateObject({
      /* The reasoning tier, as the design judge uses: a weaker model than
         the one that made the clip would wave its changes through. */
      model: getModel("strategy"),
      schema: fidelityAnswerSchema,
      maxOutputTokens: FIDELITY_MAX_OUTPUT_TOKENS,
      abortSignal: AbortSignal.timeout(timeoutMs),
      system,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "First image: the client's photograph." },
            {
              type: "image",
              image: reference.bytes,
              mediaType: reference.mediaType,
            },
            { type: "text", text: "Second image: one frame of the video." },
            { type: "image", image: frame.bytes, mediaType: frame.mediaType },
            { type: "text", text },
          ],
        },
      ],
    }),
    timeoutMs,
    "video fidelity check",
  );
  return object;
};

export interface FidelityReference {
  /** The owner's photo as uploaded. */
  photo: Uint8Array;
  /** Where the product is in it (the photo look's box); null sends the
   *  whole photo. */
  subject: SubjectBox | null;
  /** The brief's name for the product: a hint, never the test. */
  product: string;
}

/**
 * One sampled frame against the owner's photo. True when the product is
 * unchanged, false when it changed or is gone, null when no comparison was
 * made (an unreadable image, a timeout, a refusal): the caller labels the
 * clip suspect, never pass.
 */
export async function judgeFrameAgainstPhoto(
  frame: Uint8Array,
  reference: FidelityReference,
  {
    ask = askFidelityModel,
    timeoutMs = FIDELITY_JUDGE_TIMEOUT_MS,
  }: { ask?: FidelityAsk; timeoutMs?: number } = {},
): Promise<boolean | null> {
  const [photo, still] = await Promise.all([
    prepared(reference.photo, reference.subject),
    prepared(frame),
  ]);
  if (!photo || !still) return null;
  try {
    const answer = await ask({
      system: SYSTEM,
      text: [
        reference.product
          ? `The product, as the brief names it: ${reference.product}.`
          : null,
        "Is the product in the second image the same as in the first, with the same shape, colours, label and logo? Answer each trait separately.",
      ]
        .filter(Boolean)
        .join("\n"),
      reference: photo,
      frame: still,
      timeoutMs,
    });
    return fidelityVerdictFrom(answer);
  } catch (err) {
    console.error("video fidelity check unavailable", err);
    return null;
  }
}
