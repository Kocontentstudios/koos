import { isVideoAspect } from "@/lib/ai/video/types";
import { isUuid } from "@/lib/validation/uuid";
import type { GenerateVideoBody } from "@/lib/video/contract";
import { parseOwnerContact } from "@/lib/video/plan/owner-contact";

export const MAX_PROMPT_CHARS = 2000;
const MAX_KEY_CHARS = 512;

export type ParsedVideoBody =
  | { ok: true; body: GenerateVideoBody }
  | { ok: false; error: string };

/** The request body, held to GenerateVideoBody. Unknown fields are
 *  ignored; a field of the wrong shape refuses the request. */
export function parseGenerateVideoBody(raw: unknown): ParsedVideoBody {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "The request body is not an object." };
  }
  const b = raw as Record<string, unknown>;
  if (!isUuid(b.brandId))
    return { ok: false, error: "Missing or invalid brandId." };
  if (b.kind === "slideshow") {
    if (!isUuid(b.setId))
      return { ok: false, error: "Missing or invalid setId." };
    return {
      ok: true,
      body: { brandId: b.brandId, kind: "slideshow", setId: b.setId },
    };
  }
  if (b.kind !== "product") {
    return { ok: false, error: 'kind must be "product" or "slideshow".' };
  }
  if (!isVideoAspect(b.aspect)) {
    return { ok: false, error: 'aspect must be "9:16", "1:1" or "16:9".' };
  }
  const text = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;
  const imageKey = text(b.imageKey);
  const briefId = text(b.briefId);
  const prompt = text(b.prompt);
  if (b.imageKey != null && (!imageKey || imageKey.length > MAX_KEY_CHARS)) {
    return { ok: false, error: "Invalid imageKey." };
  }
  if (b.briefId != null && !isUuid(briefId)) {
    return { ok: false, error: "Invalid briefId." };
  }
  if (b.prompt != null && typeof b.prompt !== "string") {
    return { ok: false, error: "Invalid prompt." };
  }
  if (prompt && prompt.length > MAX_PROMPT_CHARS) {
    return {
      ok: false,
      error: `Keep the description to ${MAX_PROMPT_CHARS} characters.`,
    };
  }
  /* Shape only: whether it fits one line of the end card depends on the
     brand's face, which the route measures once it has the brand. */
  const contact = parseOwnerContact(b.endCardContact);
  if (!contact.ok) return { ok: false, error: contact.error };
  if (!imageKey && !briefId && !prompt) {
    return {
      ok: false,
      error: "Add a product photo, a brief or a few words about the product.",
    };
  }
  return {
    ok: true,
    body: {
      brandId: b.brandId,
      kind: "product",
      aspect: b.aspect,
      ...(imageKey ? { imageKey } : {}),
      ...(briefId ? { briefId } : {}),
      ...(prompt ? { prompt } : {}),
      ...(contact.contact ? { endCardContact: contact.contact.text } : {}),
    },
  };
}
