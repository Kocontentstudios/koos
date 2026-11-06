import { generateObject } from "ai";
import { getModel } from "@/lib/ai/provider";
import type { VideoImageInput } from "@/lib/ai/video/types";
import { sequenceFacts } from "@/lib/design/sequence/ledger";
import {
  ART_DIRECTOR_IMAGE_MAX_BYTES,
  brandFacts,
} from "@/lib/jobs/directions/brief";
import { brandRegion } from "@/lib/jobs/directions/brief-facts";
import { settleBriefRead } from "@/lib/jobs/directions/brief-read";
import type {
  PlanVideoInput,
  PlanVideoResult,
  VideoPlan,
  VideoPlanProblem,
} from "@/lib/video/contract";
import { type EndCardFit, endCardFitsFor } from "./end-card-fit";
import {
  buildVideoPlanPrompt,
  buildVideoPlanRepairPrompt,
  VIDEO_PLAN_SYSTEM,
  type VideoPlanAnswer,
  videoPlanAnswerSchema,
} from "./prompt";
import {
  CONTACT_PROBLEM_MARK,
  ctaFitProblems,
  fallbackCta,
  finalizeVideoPlan,
  normalizeVideoPlan,
  stripContactCopy,
  validateVideoPlan,
  videoPlanRules,
} from "./validate";

const PLAN_MAX_OUTPUT_TOKENS = 2000;

const carriesContact = (p: VideoPlanProblem) =>
  p.rule === "invented-fact" &&
  (p.field === "headline" || p.field === "cta") &&
  p.detail.includes(CONTACT_PROBLEM_MARK);

/** One structured model call. Injected so the gate tests never call a
 *  model; production's is askVideoPlanModel. */
export type VideoPlanAsk = (call: {
  system: string;
  prompt: string;
  image: VideoImageInput | null;
}) => Promise<VideoPlanAnswer>;

export const askVideoPlanModel: VideoPlanAsk = async ({
  system,
  prompt,
  image,
}) => {
  const { object } = await generateObject({
    model: getModel("strategy"),
    schema: videoPlanAnswerSchema,
    system,
    maxOutputTokens: PLAN_MAX_OUTPUT_TOKENS,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          ...(image
            ? [
                {
                  type: "image" as const,
                  image: image.bytes,
                  mediaType: image.contentType,
                },
              ]
            : []),
        ],
      },
    ],
  });
  return object;
};

/**
 * The plan for one product clip (rubric H10): one model call writes the
 * motion prompt and the overlay copy, code holds it to validateVideoPlan,
 * and a plan that fails is repaired once with the problems named. A
 * headline or CTA that still carries a contact after the repair is
 * stripped (stripContactCopy), and so is one only the second check on the
 * final copy sees; any other rule still broken comes back in `problems`
 * and the job refuses it with VIDEO_FAILURE_COPY.plan. The plan returned
 * is the one the overlay renders. Its CTA is the model's alone: the owner's
 * end-card contact is never joined to it but printed on the end card's own
 * second line (OverlayRenderInput.endCardContact), so the brief's action
 * survives a long phone number on every format. A thrown model error is the caller's to map: it is never the owner's
 * fault.
 */
export async function planVideo(
  input: PlanVideoInput,
  {
    ask = askVideoPlanModel,
    fit,
  }: {
    ask?: VideoPlanAsk;
    /** One line of the end card's CTA pill; production measures the
     *  brand's own body face (endCardFitsFor). */
    fit?: EndCardFit;
  } = {},
): Promise<PlanVideoResult> {
  const { context, aspect, durationS } = input;
  const image =
    input.image && input.image.bytes.byteLength <= ART_DIRECTOR_IMAGE_MAX_BYTES
      ? input.image
      : null;
  const fits =
    fit ??
    (
      await endCardFitsFor(aspect, {
        heading: context.brand.brandFontUrl,
        body: context.brand.bodyFontUrl,
      })
    ).cta;
  const rules = videoPlanRules(
    context,
    durationS,
    aspect,
    input.endCardContact ?? null,
  );
  const briefText = context.briefText ?? "";
  const promptInput = {
    context,
    aspect,
    durationS,
    hasPhoto: Boolean(input.image),
    contactLine: rules.contact,
  };
  const judge = async (candidate: VideoPlan) => [
    ...validateVideoPlan(candidate, rules),
    ...(await ctaFitProblems(candidate, rules, fits)),
  ];

  let modelCalls = 1;
  const first = await ask({
    system: VIDEO_PLAN_SYSTEM,
    prompt: buildVideoPlanPrompt(promptInput),
    image,
  });
  const read = settleBriefRead(
    { facts: first.facts, offering: first.offering, people: [] },
    briefText,
    brandRegion([
      ...brandFacts(context.brandSummary),
      context.brandSummary.websiteUrl,
    ]),
  );
  const facts = sequenceFacts(read, context.brandSummary.name, briefText);
  const offering = read.offering?.phrase ?? null;

  let plan: VideoPlan = normalizeVideoPlan(first, durationS);
  let problems: VideoPlanProblem[] = await judge(plan);
  let repaired = false;
  if (problems.length > 0) {
    modelCalls += 1;
    try {
      const second = await ask({
        system: VIDEO_PLAN_SYSTEM,
        prompt: [
          buildVideoPlanPrompt(promptInput),
          buildVideoPlanRepairPrompt(plan, problems),
        ].join("\n\n"),
        image,
      });
      const candidate = normalizeVideoPlan(second, durationS);
      plan = candidate;
      problems = await judge(candidate);
      repaired = problems.length === 0;
    } catch (err) {
      /* The repair call failing leaves the first plan's problems standing:
         the plan is refused, never shipped unrepaired. */
      console.error("video plan repair unavailable", err);
    }
  }
  if (problems.some(carriesContact)) {
    const stripped = stripContactCopy(plan, rules, {
      offering,
      brandName: context.brandSummary.name,
    });
    const left = await judge(stripped);
    if (left.length === 0 || !left.some(carriesContact)) {
      plan = stripped;
      problems = left;
      repaired = left.length === 0;
    }
  }
  /* A CTA still too wide for the pill after the repair is the model's
     length, not the owner's brief: the brief's own verb stands in. */
  if (
    problems.length > 0 &&
    problems.every((p) => p.field === "cta" && p.rule === "copy-length")
  ) {
    const shorter = { ...plan, cta: fallbackCta(rules.actions) };
    if ((await judge(shorter)).length === 0) {
      plan = shorter;
      problems = [];
    }
  }
  const final = finalizeVideoPlan(plan, rules, {
    offering,
    brandName: context.brandSummary.name,
  });
  if (problems.length === 0) problems = final.problems;
  return {
    plan: final.plan,
    facts,
    offering,
    problems,
    modelCalls,
    repaired,
  };
}
