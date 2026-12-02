import type {
  VideoFailure,
  VideoFailureReason,
  VideoPollResult,
  VideoSubmitResult,
} from "./types";

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export const REQUEST_TIMEOUT_MS = {
  submit: 60_000,
  poll: 30_000,
  download: 120_000,
} as const;

/** Each alternative needs a safety noun beside the verb: a bare
 *  "violation" matches Google's google.rpc.BadRequest `fieldViolations`,
 *  and a bare "blocked" matches "Request blocked: billing not enabled".
 *  Both are our bugs or our config, never the owner's photo or words. */
const SAFETY_WORDS = new RegExp(
  [
    String.raw`\bsafety\b`,
    "(content|usage|safety|acceptable use) polic",
    String.raw`\bmoderation`,
    "responsible ai",
    "raiMediaFiltered",
    "(safety|content) filter",
    String.raw`\bharmful\b`,
    "prohibited (content|use|material|subject)",
    String.raw`violat\w*\s+([\w'’.-]+\s+){0,4}?(polic|guideline|terms)`,
    String.raw`(polic\w*|guideline\w*) violation`,
    String.raw`blocked\s+([\w'’.-]+\s+){0,3}?(safety|policy|moderation|responsible|filter)`,
    String.raw`\b(prompt|image|input|output|content|request) (was |has been |is )?(blocked|flagged) (for|due to|because)`,
  ].join("|"),
  "i",
);
/** Narrow on purpose: "image" alone also matches a field name we sent
 *  wrong, which is our bug and must not be blamed on the owner's photo.
 *  "Unsupported image/MIME type" is left out: every still is re-encoded as
 *  JPEG before it is sent, so a type the provider will not take is ours. */
const BAD_IMAGE_WORDS =
  /(unable to|could not|cannot|failed to) (process|decode|read|parse|load) (the )?(input |provided |uploaded )?image|invalid image|image (is |was )?(corrupt|too small|empty|unreadable)/i;

/** Google's and OpenAI's wording for a request whose shape we built wrong.
 *  Checked before the safety words, which would otherwise read a field
 *  name such as "safety" as a verdict on the owner's words. */
const OUR_REQUEST_WORDS =
  /invalid json payload|unknown name|cannot find field|invalid value at|unrecognized request argument|unknown parameter|missing required parameter/i;

/* A quoted identifier is a field or enum name the provider is echoing back,
   never its verdict. Identifier characters only, so an apostrophe in prose
   ("it's against our safety policy") never swallows the words around it. */
const QUOTED_IDENTIFIER = /(["'`])[\w.[\]-]{1,80}\1/g;

export function failure(
  reason: VideoFailureReason,
  detail: string,
): VideoFailure {
  return { reason, detail: detail.slice(0, 2_000) };
}

/** The reason a provider's own words point at. A rejection we cannot
 *  attribute to the owner's input is ours (transient): the contract never
 *  blames the owner's photo or words for something it cannot prove. */
export function reasonFromText(text: string): VideoFailureReason {
  if (OUR_REQUEST_WORDS.test(text)) return "transient";
  const verdict = text.replace(QUOTED_IDENTIFIER, " ");
  if (SAFETY_WORDS.test(verdict)) return "refused";
  if (BAD_IMAGE_WORDS.test(verdict)) return "invalid";
  return "transient";
}

interface ProviderErrorBody {
  message?: unknown;
  code?: unknown;
  type?: unknown;
  details?: { "@type"?: unknown; fieldViolations?: unknown }[];
}

export interface ProviderError {
  /** Only the provider's human-readable fields: status codes, field names
   *  and detail payloads are left out so their vocabulary cannot be read as
   *  a safety or photo verdict. */
  text: string;
  /** Google attaches google.rpc.BadRequest (fieldViolations) only when a
   *  field we sent fails its schema, which is always our request's fault. */
  schemaViolation: boolean;
}

function errorObjects(parsed: unknown): ProviderErrorBody[] {
  if (!parsed || typeof parsed !== "object") return [];
  const root = parsed as { error?: unknown; errors?: unknown };
  const found: unknown[] = [];
  if (root.error && typeof root.error === "object") found.push(root.error);
  if (Array.isArray(root.errors)) found.push(...root.errors);
  return found.filter(
    (e): e is ProviderErrorBody => Boolean(e) && typeof e === "object",
  );
}

function isSchemaViolation(error: ProviderErrorBody): boolean {
  return (error.details ?? []).some(
    (d) =>
      Array.isArray(d?.fieldViolations) ||
      (typeof d?.["@type"] === "string" &&
        d["@type"].endsWith("google.rpc.BadRequest")),
  );
}

export function parseProviderError(body: string): ProviderError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    /* Both providers answer a real 4xx in JSON. A body that is not JSON
       came from a proxy or gateway in between, and its words (an HTML page
       may say "safety" anywhere) are no verdict on the owner's input. */
    return { text: "", schemaViolation: false };
  }
  const errors = errorObjects(parsed);
  if (errors.length === 0) return { text: "", schemaViolation: false };
  const text = errors
    .flatMap((e) => [e.code, e.message])
    .filter((v): v is string => typeof v === "string")
    .join(" ");
  return { text, schemaViolation: errors.some(isSchemaViolation) };
}

/** 429, 5xx and auth or routing errors are our side. A 400 or 422 is only
 *  the owner's when the provider's own message says safety or a bad image;
 *  a 400 for a field we built wrong is a bug of ours and stays transient. */
export function reasonFromHttp(
  status: number,
  body: string,
): VideoFailureReason {
  if (status !== 400 && status !== 422) return "transient";
  const error = parseProviderError(body);
  if (error.schemaViolation) return "transient";
  return reasonFromText(error.text);
}

export async function httpFailure(res: Response): Promise<VideoFailure> {
  const body = await res.text().catch(() => "");
  return failure(
    reasonFromHttp(res.status, body),
    `HTTP ${res.status}: ${body}`,
  );
}

/** Network errors, aborts and timeouts all land here: never the owner's. */
export function thrownFailure(error: unknown): VideoFailure {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  return failure("transient", `${name}: ${message}`);
}

export function timedFetch(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function fromBase64(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64"));
}

export function foldNegativePrompt(prompt: string, negative: string): string {
  const avoid = negative.trim();
  return avoid ? `${prompt.trim()}\n\nDo not show: ${avoid}` : prompt.trim();
}

/** A malformed body or any other throw inside an adapter is never the
 *  owner's fault, so the boundary turns it into a transient failure. */
export async function guardSubmit(
  run: () => Promise<VideoSubmitResult>,
): Promise<VideoSubmitResult> {
  try {
    return await run();
  } catch (error) {
    return { ok: false, ...thrownFailure(error) };
  }
}

export async function guardPoll(
  run: () => Promise<VideoPollResult>,
): Promise<VideoPollResult> {
  try {
    return await run();
  } catch (error) {
    return { status: "failed", ...thrownFailure(error) };
  }
}
