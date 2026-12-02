// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  failure,
  parseProviderError,
  reasonFromHttp,
  reasonFromText,
  thrownFailure,
} from "./http";

const google = (
  message: string,
  status: string,
  details: unknown[] = [],
): string => JSON.stringify({ error: { code: 400, message, status, details } });

const BAD_REQUEST = (field: string, description: string) => ({
  "@type": "type.googleapis.com/google.rpc.BadRequest",
  fieldViolations: [{ field, description }],
});

describe("provider failure mapping", () => {
  it.each([
    "The prompt was blocked by safety filters",
    "Request violates the usage policy",
    "moderation_blocked",
    "raiMediaFilteredReasons: Unsafe",
  ])("reads %j as refused", (text) => {
    expect(reasonFromText(text)).toBe("refused");
  });

  it.each([
    "Unable to process input image",
    "Invalid image data",
    "Failed to decode the provided image",
  ])("reads %j as invalid", (text) => {
    expect(reasonFromText(text)).toBe("invalid");
  });

  it.each([
    "Unknown field 'image_bytes'",
    "Internal error",
    "image.inlineData is required",
    "",
  ])("never blames the owner for %j", (text) => {
    expect(reasonFromText(text)).toBe("transient");
  });

  it("keeps auth, rate-limit and server statuses on our side whatever they say", () => {
    const safety = google("blocked by safety policy", "INVALID_ARGUMENT");
    for (const status of [401, 403, 404, 408, 429, 500, 503]) {
      expect(reasonFromHttp(status, safety)).toBe("transient");
    }
    expect(reasonFromHttp(400, safety)).toBe("refused");
    expect(
      reasonFromHttp(
        422,
        JSON.stringify({ error: { message: "Invalid image" } }),
      ),
    ).toBe("invalid");
  });

  it("caps detail so a provider body cannot flood the logs", () => {
    expect(failure("transient", "x".repeat(10_000)).detail).toHaveLength(2_000);
  });

  it("maps any throw to transient", () => {
    expect(thrownFailure(new TypeError("fetch failed"))).toEqual({
      reason: "transient",
      detail: "TypeError: fetch failed",
    });
  });

  it.each([
    [
      "unknown field",
      google(
        "Invalid JSON payload received. Unknown name \"duration\" at 'response_format': Cannot find field.",
        "INVALID_ARGUMENT",
        [
          BAD_REQUEST(
            "response_format",
            "Invalid JSON payload received. Unknown name \"duration\" at 'response_format': Cannot find field.",
          ),
        ],
      ),
    ],
    [
      "bad enum",
      google(
        "Invalid value at 'response_format.resolution' (TYPE_ENUM), \"720P\"",
        "INVALID_ARGUMENT",
        [BAD_REQUEST("response_format.resolution", "Invalid value")],
      ),
    ],
    [
      "invalid API key",
      google(
        "API key not valid. Please pass a valid API key.",
        "INVALID_ARGUMENT",
        [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "API_KEY_INVALID",
            domain: "googleapis.com",
          },
        ],
      ),
    ],
    [
      "free tier, billing off",
      google(
        "Gemini API free tier is not available in your country. Please enable billing on your project in Google AI Studio.",
        "FAILED_PRECONDITION",
      ),
    ],
    [
      "unsupported location",
      google(
        "User location is not supported for the API use.",
        "FAILED_PRECONDITION",
      ),
    ],
    [
      "a BadRequest whose words sound like safety",
      google("Request blocked by safety settings field", "INVALID_ARGUMENT", [
        BAD_REQUEST("safety_settings", "violates schema"),
      ]),
    ],
  ])("[H3] a verbatim Google 400 (%s) is ours", (_, body) => {
    expect(reasonFromHttp(400, body)).toBe("transient");
  });

  it.each([
    "Request blocked: billing account not enabled for this project",
    "fieldViolations: response_format",
    "IP address blocked by firewall",
    "Filtered list is empty",
  ])("never reads %j as a refusal", (text) => {
    expect(reasonFromText(text)).toBe("transient");
  });

  it.each([
    "Your prompt contains words that violate Vertex AI's usage guidelines.",
    "The input image was blocked by our responsible AI practices.",
    "Content flagged for violating our policies",
    "Output blocked due to safety",
  ])("still reads %j as refused", (text) => {
    expect(reasonFromText(text)).toBe("refused");
  });

  it("reads only the provider's message fields, never status, details or field names", () => {
    expect(
      parseProviderError(
        google("Unknown name", "INVALID_ARGUMENT", [
          BAD_REQUEST("safety", "x"),
        ]),
      ),
    ).toEqual({ text: "Unknown name", schemaViolation: true });
    expect(
      parseProviderError(
        JSON.stringify({ errors: [{ code: "safety", message: "blocked" }] }),
      ),
    ).toEqual({ text: "safety blocked", schemaViolation: false });
    expect(parseProviderError("plain text body")).toEqual({
      text: "",
      schemaViolation: false,
    });
    expect(parseProviderError("{}").text).toBe("");
  });
});

describe("round 2 low findings: errors that are ours stay ours", () => {
  it("[L1] reads a non-JSON 4xx from a proxy as ours, whatever it says", () => {
    const html =
      "<html><body><h1>400 Bad Request</h1><p>Blocked by the gateway safety filter. See our content policy.</p></body></html>";
    expect(reasonFromHttp(400, html)).toBe("transient");
    expect(reasonFromHttp(422, "Invalid image")).toBe("transient");
  });

  it.each(["Unsupported MIME type: image/jpeg", "Unsupported image format"])(
    "[L2] reads %j as ours: every still is sent as a JPEG we encoded",
    (message) => {
      expect(reasonFromHttp(400, google(message, "INVALID_ARGUMENT"))).toBe(
        "transient",
      );
    },
  );

  it.each([
    'Invalid JSON payload received. Unknown name "safety": Cannot find field.',
    "Invalid value at 'safety_settings[0].threshold' (TYPE_ENUM), \"BLOCK_ALL\"",
    'The field "safety" is not supported for this model.',
    "Unknown parameter: 'moderation'.",
  ])("[L5] reads a field name echoed back in %j as ours", (message) => {
    expect(reasonFromHttp(400, google(message, "INVALID_ARGUMENT"))).toBe(
      "transient",
    );
  });

  it("still reads a safety verdict written in prose with apostrophes", () => {
    expect(
      reasonFromText(
        "Your request can't be processed because it's against our safety policy.",
      ),
    ).toBe("refused");
    expect(
      reasonFromHttp(
        400,
        JSON.stringify({
          error: {
            code: "moderation_blocked",
            message: "Your request was blocked by our moderation system.",
          },
        }),
      ),
    ).toBe("refused");
  });
});
