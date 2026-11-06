// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolveVideoProviders, videoProviderOrder } from "./index";

const BOTH = { GOOGLE_GENERATIVE_AI_API_KEY: "g", OPENAI_API_KEY: "o" };

describe("resolveVideoProviders", () => {
  it("defaults to google then openai", () => {
    expect(resolveVideoProviders(BOTH).map((a) => a.id)).toEqual([
      "google",
      "openai",
    ]);
  });

  it("follows AI_VIDEO_PROVIDERS order", () => {
    const ids = resolveVideoProviders({
      ...BOTH,
      AI_VIDEO_PROVIDERS: "openai, google",
    }).map((a) => a.id);
    expect(ids).toEqual(["openai", "google"]);
  });

  it("leaves out an adapter without credentials", () => {
    expect(
      resolveVideoProviders({ OPENAI_API_KEY: "o" }).map((a) => a.id),
    ).toEqual(["openai"]);
    expect(
      resolveVideoProviders({ GOOGLE_GENERATIVE_AI_API_KEY: "g" }).map(
        (a) => a.id,
      ),
    ).toEqual(["google"]);
    expect(resolveVideoProviders({})).toEqual([]);
    expect(resolveVideoProviders({ OPENAI_API_KEY: "" })).toEqual([]);
    expect(
      resolveVideoProviders({
        GOOGLE_GENERATIVE_AI_API_KEY: "  ",
        OPENAI_API_KEY: "\t\n",
      }),
    ).toEqual([]);
  });

  it("offers only the providers listed", () => {
    expect(
      resolveVideoProviders({ ...BOTH, AI_VIDEO_PROVIDERS: "google" }).map(
        (a) => a.id,
      ),
    ).toEqual(["google"]);
  });

  it("ignores unknown ids, case and duplicates", () => {
    expect(
      videoProviderOrder({
        AI_VIDEO_PROVIDERS: "Runway,GOOGLE,google, openai",
      }),
    ).toEqual(["google", "openai"]);
  });

  it("treats a list of only unknown ids as no provider, not the default", () => {
    expect(
      resolveVideoProviders({ ...BOTH, AI_VIDEO_PROVIDERS: "gogle" }),
    ).toEqual([]);
  });

  it("treats a blank list as the default order", () => {
    expect(videoProviderOrder({ AI_VIDEO_PROVIDERS: "  " })).toEqual([
      "google",
      "openai",
    ]);
  });

  it("builds adapters with the models from the env", () => {
    const [google, openai] = resolveVideoProviders({
      ...BOTH,
      AI_VIDEO_GOOGLE_MODEL: "veo-3.1-fast-generate-preview",
      AI_VIDEO_OPENAI_MODEL: "sora-2-pro",
    });
    expect(google.model).toBe("veo-3.1-fast-generate-preview");
    expect(openai.model).toBe("sora-2-pro");
  });
});
