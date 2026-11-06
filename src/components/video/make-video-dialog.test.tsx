import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignImageUpload } from "@/components/design/directions/use-design-image-upload";
import { VIDEO_FAILURE_COPY, VIDEO_LIMITS } from "@/lib/video/contract";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const upload = vi.hoisted(() => ({
  state: { status: "idle", rejection: null } as DesignImageUpload,
  clear: vi.fn(),
}));
vi.mock("@/components/design/directions/use-design-image-upload", () => ({
  useDesignImageUpload: () => ({
    state: upload.state,
    select: vi.fn(),
    retry: vi.fn(),
    clear: upload.clear,
  }),
}));

import { BRAND, json, VideoOn, videoRow } from "./fixtures";
import { MakeVideoDialog } from "./make-video-dialog";
import { readVideoJobs, rememberVideoJob } from "./video-jobs";

type Answer = () => Response;
let generate: Answer = () =>
  json({ jobId: "j1", videoId: "v1" }, { status: 202 });
let jobAnswers: Answer[] = [];
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url === "/api/video/generate") return generate();
  if (url.startsWith("/api/video/brand-contacts?"))
    return json({ contacts: [] });
  if (url.startsWith("/api/jobs/")) {
    const next = jobAnswers.length > 1 ? jobAnswers.shift() : jobAnswers[0];
    return (next ?? (() => json({ status: "running", progress: null })))();
  }
  throw new Error(`unexpected ${url}`);
});

const running = (stage: string) => () =>
  json({ status: "running", progress: { stage, message: "" } });
const succeeded =
  (overrides = {}) =>
  () =>
    json({
      status: "succeeded",
      result: { kind: "video", videoId: "v1", video: videoRow(overrides) },
    });

function Harness({
  prompt = "",
  follow = null,
}: {
  prompt?: string;
  follow?: string | null;
}) {
  const [open, setOpen] = useState(true);
  return (
    <VideoOn monthlyLimit={20}>
      <button type="button" onClick={() => setOpen(true)}>
        Reopen
      </button>
      <MakeVideoDialog
        brandId={BRAND}
        open={open}
        onOpenChange={setOpen}
        initialPrompt={prompt}
        follow={follow}
      />
    </VideoOn>
  );
}

function setup(props: { prompt?: string; follow?: string | null } = {}) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(<Harness {...props} />);
  return user;
}

async function tick(ms: number = VIDEO_LIMITS.clientPollIntervalMs) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const makeButton = () => screen.getByRole("button", { name: /make video/i });

/* The form waits for the profile's contacts before it starts (Addendum F),
   so each test lets that read land first. */
async function dialogReady() {
  const dialog = await screen.findByRole("dialog");
  await vi.waitFor(() =>
    expect(
      document.querySelector("[data-end-card-contact] [role=status]"),
    ).toBeNull(),
  );
  return dialog;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  upload.state = { status: "idle", rejection: null };
  generate = () => json({ jobId: "j1", videoId: "v1" }, { status: 202 });
  jobAnswers = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MakeVideoDialog: before submit", () => {
  it("names the three aspects in plain words, Reels first", async () => {
    setup();
    const dialog = await dialogReady();
    const radios = within(dialog).getAllByRole("radio");
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
      expect.stringContaining("Reels/TikTok"),
      expect.stringContaining("Feed"),
      expect.stringContaining("YouTube/landscape"),
    ]);
    expect(
      within(dialog).getByRole("radio", { name: /Reels\/TikTok/ }),
    ).toBeChecked();
  });

  it("states the cost before the button is pressed (rubric H16)", async () => {
    setup({ prompt: "Mango juice" });
    await dialogReady();
    expect(
      screen.getByText("Uses 1 of your 20 videos this month."),
    ).toBeInTheDocument();
  });

  it("says why it cannot start with nothing to film", async () => {
    setup();
    await dialogReady();
    expect(makeButton()).toBeDisabled();
    expect(
      screen.getByText("Add a product photo or a few words to start."),
    ).toBeInTheDocument();
  });

  it("waits for a photo still uploading, and says so", async () => {
    upload.state = {
      status: "uploading",
      fraction: 0.4,
      image: {
        name: "mango.jpg",
        bytes: 1000,
        previewUrl: "blob:x",
        width: null,
        height: null,
      },
    };
    setup({ prompt: "Mango juice" });
    await dialogReady();
    expect(makeButton()).toBeDisabled();
    expect(
      screen.getByText("Waiting for your photo to finish uploading."),
    ).toBeInTheDocument();
  });

  it("sends the photo key, words and chosen aspect", async () => {
    upload.state = {
      status: "ready",
      key: "design-images/b/photo.png",
      image: {
        name: "mango.jpg",
        bytes: 1000,
        previewUrl: "blob:x",
        width: 800,
        height: 800,
      },
    };
    const user = setup({ prompt: "  Mango juice  " });
    await dialogReady();
    await user.click(screen.getByRole("radio", { name: /Feed/ }));
    await user.click(makeButton());
    const call = fetchMock.mock.calls.find(
      ([url]) => url === "/api/video/generate",
    );
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      brandId: BRAND,
      kind: "product",
      aspect: "1:1",
      imageKey: "design-images/b/photo.png",
      prompt: "Mango juice",
    });
    await screen.findByText("Planning your video…");
    expect(document.querySelector("[data-video-wait] img")).toHaveAttribute(
      "src",
      "blob:x",
    );
  });
});

describe("MakeVideoDialog: the wait", () => {
  it("moves through planning, filming and branding in one status region", async () => {
    jobAnswers = [
      running("planning"),
      running("submitted"),
      running("composing"),
      succeeded(),
    ];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    const status = await screen.findByText("Planning your video…");
    expect(status).toHaveAttribute("role", "status");
    expect(status).not.toHaveAttribute("aria-busy");
    await tick();
    expect(screen.getByText("Filming your product…")).toHaveAttribute(
      "role",
      "status",
    );
    await tick();
    expect(screen.getByText("Adding your brand…")).toHaveAttribute(
      "role",
      "status",
    );
    await tick();
    expect(await screen.findByText("Your video is ready")).toBeInTheDocument();
  });

  it("shows the button working, never a bare disabled one, while it starts", async () => {
    let release: (r: Response) => void = () => {};
    generate = () =>
      new Promise<Response>((r) => {
        release = r;
      }) as unknown as Response;
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    const busy = screen.getByRole("button", { name: /starting/i });
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(busy).not.toBeDisabled();
    await act(async () =>
      release(json({ jobId: "j1", videoId: "v1" }, { status: 202 })),
    );
  });

  it("picks the same wait back up after closing and reopening", async () => {
    jobAnswers = [running("submitted")];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    expect(
      await screen.findByText("Filming your product…"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Close and keep going" }),
    );
    await tick(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readVideoJobs().map((j) => j.videoId)).toEqual(["v1"]);
    await tick();
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/jobs/"))
        .length,
    ).toBeGreaterThan(1);
    expect(
      fetchMock.mock.calls.filter(([u]) => u === "/api/video/generate"),
    ).toHaveLength(1);
  });

  it("opens on a running video's wait when a card hands it over", async () => {
    rememberVideoJob({
      jobId: "j9",
      videoId: "v9",
      brandId: BRAND,
      kind: "product",
      aspect: "16:9",
    });
    jobAnswers = [running("composing")];
    setup({ follow: "v9" });
    expect(await screen.findByText("Adding your brand…")).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.queryByRole("button", { name: /make video/i })).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([u]) => u === "/api/video/generate"),
    ).toHaveLength(0);
  });
});

describe("MakeVideoDialog: the result", () => {
  it("plays with poster and controls, inline, never on its own, and downloads the mp4", async () => {
    jobAnswers = [succeeded()];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    await screen.findByText("Your video is ready");
    const player = document.querySelector("video") as HTMLVideoElement;
    expect(player).toHaveAttribute("poster", videoRow().posterUrl);
    expect(player).toHaveAttribute("controls");
    expect(player).toHaveAttribute("playsinline");
    expect(player).not.toHaveAttribute("autoplay");
    expect(player.muted).toBe(false);
    expect(screen.getByRole("link", { name: /download mp4/i })).toHaveAttribute(
      "href",
      "/api/video/generations/v1/download",
    );
  });

  it("labels a clip that may have changed the product for re-roll", async () => {
    jobAnswers = [succeeded({ fidelity: "suspect" })];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    expect(
      await screen.findByText(/may have changed how your product looks/),
    ).toBeInTheDocument();
    /* One "Make another", beside the reason for it. */
    const again = screen.getAllByRole("button", { name: "Make another" });
    expect(again).toHaveLength(1);
    expect(again[0].closest("[data-fidelity-note]")).not.toBeNull();
  });

  it("discloses the provider's watermark next to the player (H8)", async () => {
    jobAnswers = [succeeded({ watermark: "SynthID" })];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    expect(
      await screen.findByText(/adds its own mark to every clip: SynthID/),
    ).toBeInTheDocument();
  });
});

describe("MakeVideoDialog: when it goes wrong", () => {
  it("blames our side for a provider hiccup and offers a retry", async () => {
    jobAnswers = [
      () => json({ status: "failed", error: "Veo 503 backend overloaded" }),
    ];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    const alert = await screen.findByText(VIDEO_FAILURE_COPY.transient);
    expect(alert).toHaveAttribute("role", "alert");
    expect(screen.queryByText(/Veo|503|overloaded/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Change something" }));
    expect(makeButton()).toBeEnabled();
  });

  it("Try again after our failure resends the very same request", async () => {
    jobAnswers = [() => json({ status: "failed", error: "ffmpeg exited 1" })];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    await screen.findByText(VIDEO_FAILURE_COPY.transient);
    const sent = () =>
      fetchMock.mock.calls
        .filter(([u]) => u === "/api/video/generate")
        .map(([, init]) => JSON.parse(String(init?.body)));
    generate = () => json({ jobId: "j2", videoId: "v2" }, { status: 202 });
    jobAnswers = [running("planning")];
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Making your video" }),
    ).toBeInTheDocument();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it("an input failure asks for a change instead of resending", async () => {
    jobAnswers = [
      () => json({ status: "failed", error: VIDEO_FAILURE_COPY.refused }),
    ];
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    await screen.findByText(VIDEO_FAILURE_COPY.refused);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Change and try again" }),
    );
    expect(makeButton()).toBeEnabled();
    expect(
      fetchMock.mock.calls.filter(([u]) => u === "/api/video/generate"),
    ).toHaveLength(1);
  });

  it("says when the month's videos come back on a quota 429", async () => {
    generate = () =>
      json(
        {
          error: "x",
          code: "quota",
          used: 20,
          limit: 20,
          remaining: 0,
          resetsAt: "2026-12-01T00:00:00.000Z",
        },
        { status: 429 },
      );
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    expect(
      await screen.findByText(
        "You have made all 20 videos for this month. You can make more from 1 December.",
      ),
    ).toBeInTheDocument();
    expect(makeButton()).toBeDisabled();
  });

  it("says how long to wait on a rate limit", async () => {
    generate = () =>
      json(
        { error: "x", code: "rate_limited", retryAfterSeconds: 1200 },
        { status: 429, headers: { "retry-after": "1200" } },
      );
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You have made several videos in the last hour.",
    );
    const line = document.querySelector("[data-rate-limit]");
    expect(line).toHaveTextContent(
      "You have made several videos in the last hour. Try again in about 20 minutes.",
    );
    expect(makeButton()).toBeDisabled();
  });

  it("counts the rate limit down and gives the button back when it lifts", async () => {
    generate = () =>
      json(
        { error: "x", code: "rate_limited", retryAfterSeconds: 150 },
        { status: 429 },
      );
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    const line = () => document.querySelector("[data-rate-limit]");
    await vi.waitFor(() =>
      expect(line()).toHaveTextContent("Try again in about 3 minutes."),
    );
    await tick(60_000);
    expect(line()).toHaveTextContent("Try again in about 2 minutes.");
    expect(makeButton()).toBeDisabled();
    await tick(91_000);
    expect(line()).toBeNull();
    expect(makeButton()).toBeEnabled();
  });

  it("keeps the countdown after the dialog is closed and reopened", async () => {
    generate = () =>
      json(
        { error: "x", code: "rate_limited", retryAfterSeconds: 600 },
        { status: 429 },
      );
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    await vi.waitFor(() => expect(makeButton()).toBeDisabled());
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Reopen" }));
    await dialogReady();
    expect(makeButton()).toBeDisabled();
    expect(document.querySelector("[data-rate-limit]")).toHaveTextContent(
      "Try again in about 10 minutes.",
    );
  });

  it("says a missing provider is ours, not the owner's", async () => {
    generate = () =>
      json({ error: "x", code: "not_configured" }, { status: 503 });
    const user = setup({ prompt: "Mango juice" });
    await dialogReady();
    await user.click(makeButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /on our side.*Nothing was charged/,
    );
  });

  /* Integration round 1 B1: the refusal is scrolled into view with the
     button it explains, not left past the fold for a sighted owner. Where
     it lands on screen is measured in video-states.layout.test.tsx. */
  it.each([
    [
      "not configured",
      () => json({ error: "x", code: "not_configured" }, { status: 503 }),
    ],
    [
      "quota used up",
      () =>
        json(
          {
            error: "x",
            code: "quota",
            limit: 20,
            used: 20,
            remaining: 0,
            resetsAt: "2026-12-01T00:00:00.000Z",
          },
          { status: 429 },
        ),
    ],
    [
      "rate limited",
      () =>
        json(
          { error: "x", code: "rate_limited", retryAfterSeconds: 600 },
          { status: 429 },
        ),
    ],
  ])("scrolls a %s refusal into view beside the button", async (_n, answer) => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      generate = answer;
      const user = setup({ prompt: "Mango juice" });
      await dialogReady();
      await user.click(makeButton());
      await vi.waitFor(() =>
        expect(scrolled.some((el) => el.matches("[data-compose-footer]"))).toBe(
          true,
        ),
      );
      const footer = document.querySelector("[data-compose-footer]");
      expect(footer).toContainElement(makeButton());
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
