import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRAND, frameRows } from "@/components/design/sequence/fixtures";
import { json, VideoOn } from "@/components/video/fixtures";
import { DesignStudioClient } from "./design-studio-client";

vi.mock("@/components/design/use-design-generation", () => ({
  useDesignGeneration: () => ({
    pending: false,
    progressLabel: null,
    stage: null,
    progress: null,
    jobStage: null,
    error: null,
    partial: null,
    failedCount: 0,
    failedIds: [],
    generations: [],
    generate: vi.fn(),
    retry: vi.fn(),
    reset: vi.fn(),
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics/posthog-client", () => ({ captureEvent: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("./context-picker", () => ({
  ContextPicker: () => null,
  toAttachmentRefs: () => [],
}));

const fetchMock = vi.fn(async (url: string) => {
  if (url.startsWith("/api/video/generations?")) return json({ videos: [] });
  return json({ generations: [] });
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

function renderStudio(enabled: boolean) {
  return render(
    <VideoOn enabled={enabled}>
      <DesignStudioClient
        brandId={BRAND}
        brandName="Lagos Loom"
        initialGenerations={frameRows(5)}
      />
    </VideoOn>,
  );
}

describe("Design Studio with FEATURE_KO_VIDEO", () => {
  it("off: no video entry, no gallery, no slideshow button, no video request", async () => {
    renderStudio(false);
    expect(screen.queryByRole("button", { name: /make a video/i })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Your videos" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /turn into video/i }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes("/api/video/")),
    ).toBe(false);
  });

  it("on: Make a video opens the dialog, the gallery sits by the designs, the set card turns into video", async () => {
    renderStudio(true);
    expect(
      await screen.findByRole("heading", { name: "Your videos" }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/No videos yet/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Turn into video" }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getAllByRole("button", { name: /make a video/i })[0],
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Uses 1 of your 20 videos this month."),
    ).toBeInTheDocument();
  });
});
