import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VIDEO_FAILURE_COPY } from "@/lib/video/contract";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { BRAND, json, VideoOn, videoRow } from "./fixtures";
import { VideoGallery, VideoGalleryView } from "./video-gallery";
import { rememberVideoJob } from "./video-jobs";

let list: () => Response | Promise<Response> = () => json({ videos: [] });
let job: () => Response = () => json({ status: "running", progress: null });
const fetchMock = vi.fn(async (url: string) => {
  if (url.startsWith("/api/video/generations?")) return list();
  if (url.startsWith("/api/jobs/")) return job();
  throw new Error(`unexpected ${url}`);
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  toast.success.mockClear();
  list = () => json({ videos: [] });
  job = () => json({ status: "running", progress: null });
});
afterEach(() => vi.unstubAllGlobals());

const noop = () => {};

describe("VideoGalleryView states", () => {
  it("loading is skeletons in a status region, not the empty state", () => {
    render(
      <VideoGalleryView
        state={{ status: "loading" }}
        live={[]}
        failed={[]}
        onOpenVideo={noop}
        onDismiss={noop}
        onRetryList={noop}
      />,
    );
    /* Real text, not only a label (CLAUDE.md: role=status and real text). */
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Loading your videos…");
    expect(status).not.toHaveAttribute("aria-busy");
    expect(
      status.querySelectorAll("[data-slot=skeleton]").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/No videos yet/)).toBeNull();
  });

  it("empty says what to do and offers the entry", async () => {
    const onMake = vi.fn();
    render(
      <VideoGalleryView
        state={{ status: "ready", videos: [] }}
        live={[]}
        failed={[]}
        onMakeVideo={onMake}
        onOpenVideo={noop}
        onDismiss={noop}
        onRetryList={noop}
      />,
    );
    expect(screen.getByText(/No videos yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Make a video" }));
    expect(onMake).toHaveBeenCalled();
  });

  it("error says it is ours and retries with a working button", () => {
    render(
      <VideoGalleryView
        state={{ status: "error", retrying: true }}
        live={[]}
        failed={[]}
        onOpenVideo={noop}
        onDismiss={noop}
        onRetryList={noop}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/on our side/);
    expect(screen.getByRole("button", { name: /loading/i })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  });

  it("hides an empty brand-page gallery but never an error", () => {
    const { container, rerender } = render(
      <VideoGalleryView
        hideWhenEmpty
        state={{ status: "ready", videos: [] }}
        live={[]}
        failed={[]}
        onOpenVideo={noop}
        onDismiss={noop}
        onRetryList={noop}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <VideoGalleryView
        hideWhenEmpty
        state={{ status: "error", retrying: false }}
        live={[]}
        failed={[]}
        onOpenVideo={noop}
        onDismiss={noop}
        onRetryList={noop}
      />,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("gives each running video its own status line", () => {
    const base = { brandId: BRAND, startedAt: 0, aspect: "9:16" as const };
    render(
      <VideoGalleryView
        state={{ status: "ready", videos: [] }}
        live={[
          {
            ...base,
            jobId: "a",
            videoId: "va",
            kind: "product",
            progress: { stage: "submitted", message: "" },
          },
          {
            ...base,
            jobId: "b",
            videoId: "vb",
            kind: "slideshow",
            aspect: "4:5",
            progress: { stage: "composing", message: "" },
          },
        ]}
        failed={[]}
        onOpenVideo={noop}
        onDismiss={noop}
        onRetryList={noop}
      />,
    );
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual([
      "Filming your product…",
      "Putting your slides in motion…",
    ]);
  });

  it("states a failure and that nothing was charged", async () => {
    const onDismiss = vi.fn();
    render(
      <VideoGalleryView
        state={{ status: "ready", videos: [] }}
        live={[]}
        failed={[
          {
            jobId: "a",
            videoId: "va",
            brandId: BRAND,
            kind: "product",
            aspect: "9:16",
            startedAt: 0,
            error: VIDEO_FAILURE_COPY.timeout,
          },
        ]}
        onOpenVideo={noop}
        onTryAgain={noop}
        onDismiss={onDismiss}
        onRetryList={noop}
      />,
    );
    expect(screen.getByText(VIDEO_FAILURE_COPY.timeout)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /try again/i }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalled();
  });

  it("a ready video is one button naming it, with its poster in its shape", () => {
    render(
      <VideoGalleryView
        state={{
          status: "ready",
          videos: [videoRow({ aspect: "16:9", width: 1920, height: 1080 })],
        }}
        live={[]}
        failed={[]}
        onOpenVideo={noop}
        onDismiss={noop}
        onRetryList={noop}
      />,
    );
    const card = screen.getByRole("button", {
      name: "Play video: Cold-pressed mango, YouTube/landscape, 0:08",
    });
    expect((card.firstElementChild as HTMLElement).style.aspectRatio).toBe(
      "1920 / 1080",
    );
  });
});

describe("VideoGallery wired", () => {
  it("renders nothing and fetches nothing with the flag off", () => {
    const { container } = render(
      <VideoOn enabled={false}>
        <VideoGallery brandId={BRAND} />
      </VideoOn>,
    );
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads the brand's videos and opens one in the player", async () => {
    list = () => json({ videos: [videoRow()] });
    render(
      <VideoOn>
        <VideoGallery brandId={BRAND} />
      </VideoOn>,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading your videos…",
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /Play video/ }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("link", { name: /download mp4/i }),
    ).toBeInTheDocument();
  });

  it("retries a failed list read", async () => {
    list = () => json({ error: "x" }, { status: 500 });
    render(
      <VideoOn>
        <VideoGallery brandId={BRAND} />
      </VideoOn>,
    );
    await screen.findByRole("alert");
    list = () => json({ videos: [videoRow()] });
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(
      await screen.findByRole("button", { name: /Play video/ }),
    ).toBeInTheDocument();
  });

  it("puts a video that finishes while watched at the front, with no toast", async () => {
    rememberVideoJob({
      jobId: "j1",
      videoId: "new",
      brandId: BRAND,
      kind: "product",
      aspect: "9:16",
    });
    list = () =>
      json({
        videos: [
          videoRow({ id: "new", status: "pending", url: null }),
          videoRow({ id: "old" }),
        ],
      });
    job = () =>
      json({
        status: "succeeded",
        result: {
          kind: "video",
          videoId: "new",
          video: videoRow({ id: "new", headline: "Fresh" }),
        },
      });
    render(
      <VideoOn>
        <VideoGallery brandId={BRAND} />
      </VideoOn>,
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("button", { name: /Play video/ })
          .map((b) => b.getAttribute("data-video-card")),
      ).toEqual(["new", "old"]),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows a pending row with no job left as in progress, not as missing", async () => {
    list = () =>
      json({
        videos: [videoRow({ id: "elsewhere", status: "pending", url: null })],
      });
    render(
      <VideoOn>
        <VideoGallery brandId={BRAND} />
      </VideoOn>,
    );
    expect(await screen.findByText("Still being made")).toBeInTheDocument();
    expect(screen.queryByText(/another window/)).toBeNull();
    await act(async () => {});
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/jobs/")),
    ).toHaveLength(0);
  });

  /* Integration round 1 B2: a clip started on a phone that then locked, or
     by a teammate, sat pending until the 15-minute sweep failed it, a paid
     clip thrown away, because only the starting tab polled. The gallery
     now drives it to its end with nothing in this browser's storage. */
  it("polls a pending row it did not start through to its finished video", async () => {
    window.localStorage.clear();
    const JOB = "job-from-the-phone";
    list = () =>
      json({
        videos: [
          videoRow({
            id: "phone",
            status: "pending",
            url: null,
            posterUrl: null,
            jobId: JOB,
            createdAt: new Date(Date.now() - 90_000).toISOString(),
          }),
        ],
      });
    const answers = [
      () =>
        json({
          status: "running",
          progress: { stage: "submitted", message: "" },
        }),
      () =>
        json({
          status: "succeeded",
          result: {
            kind: "video",
            videoId: "phone",
            video: videoRow({ id: "phone", headline: "From the phone" }),
          },
        }),
    ];
    job = () =>
      (answers.length > 1 ? answers.shift() : answers[0])?.() as Response;
    render(
      <VideoOn>
        <VideoGallery brandId={BRAND} />
      </VideoOn>,
    );
    expect(
      await screen.findByText("Filming your product…"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Still being made")).toBeNull();
    await waitFor(
      () =>
        expect(
          screen.getByRole("button", { name: /Play video: From the phone/ }),
        ).toBeInTheDocument(),
      { timeout: 10_000 },
    );
    expect(fetchMock.mock.calls.some(([u]) => u === `/api/jobs/${JOB}`)).toBe(
      true,
    );
    expect(toast.success).not.toHaveBeenCalled();
  }, 15_000);

  it("polls a pending row it did not start through to its failure", async () => {
    window.localStorage.clear();
    list = () =>
      json({
        videos: [
          videoRow({
            id: "phone2",
            status: "pending",
            url: null,
            jobId: "job-2",
          }),
        ],
      });
    job = () =>
      json({
        status: "failed",
        error: VIDEO_FAILURE_COPY.transient,
      });
    render(
      <VideoOn>
        <VideoGallery brandId={BRAND} />
      </VideoOn>,
    );
    expect(await screen.findByText("Video not made")).toBeInTheDocument();
    expect(screen.queryByText("Still being made")).toBeNull();
  });
});
