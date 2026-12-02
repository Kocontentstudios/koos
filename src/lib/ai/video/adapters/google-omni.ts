import {
  type FetchLike,
  failure,
  foldNegativePrompt,
  fromBase64,
  httpFailure,
  REQUEST_TIMEOUT_MS,
  reasonFromText,
  thrownFailure,
  timedFetch,
  toBase64,
} from "../http";
import { doneClip, downloadClip, withNormalisedStill } from "../media";
import type {
  VideoOperation,
  VideoPollResult,
  VideoSubmitInput,
  VideoSubmitResult,
} from "../types";
import { GEMINI_API_BASE, GEMINI_API_HOST } from "./google-shared";

/** Pinned so a later Interactions schema revision cannot change the shapes
 *  this file parses underneath a running deployment. */
export const INTERACTIONS_API_REVISION = "2026-05-20";

interface ContentPart {
  type?: string;
  text?: string;
  data?: string;
  uri?: string;
  mime_type?: string;
}

interface Interaction {
  id?: string;
  status?: string;
  steps?: { type?: string; content?: ContentPart[] }[];
  outputs?: ContentPart[];
  errors?: { code?: string; message?: string }[];
  error?: { code?: string; message?: string };
}

function headers(apiKey: string): Record<string, string> {
  return {
    "x-goog-api-key": apiKey,
    "Content-Type": "application/json",
    "Api-Revision": INTERACTIONS_API_REVISION,
  };
}

/** Omni has no negative-prompt or audio field, so both ride in the prompt.
 *  <FIRST_FRAME> binds the product photo as the opening frame rather than a
 *  loose style reference, which is what keeps the product recognisable. */
export function omniPrompt(input: VideoSubmitInput): string {
  const parts = [
    input.image ? `<FIRST_FRAME> ${input.prompt.trim()}` : input.prompt.trim(),
    `One continuous ${input.durationS}-second shot, no scene cuts.`,
  ];
  if (!input.audio) parts.push("Silent: no music, no sound effects.");
  return foldNegativePrompt(parts.join("\n\n"), input.negativePrompt);
}

export function omniRequestBody(model: string, input: VideoSubmitInput) {
  const text = omniPrompt(input);
  return {
    model,
    input: input.image
      ? [
          {
            type: "image",
            data: toBase64(input.image.bytes),
            mime_type: input.image.contentType,
          },
          { type: "text", text },
        ]
      : text,
    response_format: {
      type: "video",
      aspect_ratio: input.aspect,
      resolution: "720p",
      duration: `${input.durationS}s`,
      delivery: "inline",
    },
    generation_config: {
      video_config: { task: input.image ? "image_to_video" : "text_to_video" },
    },
    background: true,
    store: true,
  };
}

function errorText(interaction: Interaction): string {
  const errors = [...(interaction.errors ?? [])];
  if (interaction.error) errors.push(interaction.error);
  return errors.map((e) => `${e.code ?? ""} ${e.message ?? ""}`).join("; ");
}

function allParts(interaction: Interaction): ContentPart[] {
  const fromSteps = (interaction.steps ?? [])
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? []);
  return [...fromSteps, ...(interaction.outputs ?? [])];
}

export async function submitOmni(
  fetchImpl: FetchLike,
  apiKey: string,
  model: string,
  input: VideoSubmitInput,
): Promise<VideoSubmitResult> {
  const prepared = await withNormalisedStill(input);
  if (!prepared.ok) return prepared;
  let res: Response;
  try {
    res = await timedFetch(
      fetchImpl,
      `${GEMINI_API_BASE}/interactions`,
      {
        method: "POST",
        headers: headers(apiKey),
        body: JSON.stringify(omniRequestBody(model, prepared.input)),
      },
      REQUEST_TIMEOUT_MS.submit,
    );
  } catch (error) {
    return { ok: false, ...thrownFailure(error) };
  }
  if (!res.ok) return { ok: false, ...(await httpFailure(res)) };

  const interaction = (await res.json()) as Interaction;
  if (interaction.status === "failed") {
    const text = errorText(interaction);
    return { ok: false, ...failure(reasonFromText(text), text) };
  }
  if (!interaction.id) {
    return {
      ok: false,
      ...failure("transient", "Interaction created without an id"),
    };
  }
  return {
    ok: true,
    operation: {
      operationId: interaction.id,
      provider: "google",
      model,
      submittedAt: new Date().toISOString(),
    },
  };
}

async function completedResult(
  fetchImpl: FetchLike,
  apiKey: string,
  interaction: Interaction,
): Promise<VideoPollResult> {
  const parts = allParts(interaction);
  const video = parts.find((p) => p.type === "video" && (p.data || p.uri));
  if (video?.data) return doneClip(fromBase64(video.data), video.mime_type);
  if (video?.uri) {
    return downloadClip(fetchImpl, {
      url: video.uri,
      trustedHost: GEMINI_API_HOST,
      credentials: { "x-goog-api-key": apiKey },
    });
  }

  // A block can arrive as a completed interaction whose only output is the
  // model's explanation, so its text is read for the reason.
  const said = [errorText(interaction), ...parts.map((p) => p.text ?? "")]
    .join(" ")
    .trim();
  return {
    status: "failed",
    ...failure(
      reasonFromText(said),
      `Interaction completed without a video${said ? `: ${said}` : ""}`,
    ),
  };
}

export async function pollOmni(
  fetchImpl: FetchLike,
  apiKey: string,
  operation: VideoOperation,
): Promise<VideoPollResult> {
  let res: Response;
  try {
    res = await timedFetch(
      fetchImpl,
      `${GEMINI_API_BASE}/interactions/${encodeURIComponent(operation.operationId)}`,
      { headers: headers(apiKey) },
      REQUEST_TIMEOUT_MS.poll,
    );
  } catch (error) {
    return { status: "failed", ...thrownFailure(error) };
  }
  if (!res.ok) return { status: "failed", ...(await httpFailure(res)) };

  const interaction = (await res.json()) as Interaction;
  switch (interaction.status) {
    case "completed":
      try {
        return await completedResult(fetchImpl, apiKey, interaction);
      } catch (error) {
        return { status: "failed", ...thrownFailure(error) };
      }
    case "failed":
    case "incomplete": {
      const text = errorText(interaction) || `status ${interaction.status}`;
      return { status: "failed", ...failure(reasonFromText(text), text) };
    }
    case "in_progress":
      return { status: "pending" };
    default:
      // cancelled, requires_action and requires_continuation need a follow-up
      // request this adapter never makes, and an undocumented status cannot
      // be trusted to finish: left as pending, each would burn the whole
      // provider ceiling and surface as a timeout.
      return {
        status: "failed",
        ...failure(
          "transient",
          `Interaction status ${interaction.status ?? "missing"}: ${errorText(interaction)}`,
        ),
      };
  }
}
