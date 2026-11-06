import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import {
  BRAND,
  frameRow,
  frameRows,
  SET,
} from "@/components/design/sequence/fixtures";
import { SetCard } from "@/components/design/sequence/set-card";
import {
  buildSet,
  type DesignSet,
} from "@/components/design/sequence/set-model";
import { SetViewerDialog } from "@/components/design/sequence/set-viewer-dialog";
import type { SerializedVideo } from "@/lib/video/contract";
import { json, VideoOn, videoRow } from "./fixtures";
import {
  slideshowAspect,
  slideshowReadiness,
  TurnIntoVideo,
  TurnIntoVideoView,
} from "./turn-into-video";
import { forgetSetSlideshows } from "./use-set-slideshow";
import { readVideoJobs } from "./video-jobs";

function setOf(rows = frameRows(5), setId = SET): DesignSet {
  const set = buildSet(BRAND, rows) as DesignSet;
  return { ...set, setId };
}

let generate: () => Response = () =>
  json({ jobId: "j1", videoId: "v1" }, { status: 202 });
let stored: SerializedVideo[] = [];
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url === "/api/video/generate") return generate();
  if (url.startsWith("/api/video/generations?")) {
    return json({ videos: stored });
  }
  if (url.startsWith("/api/jobs/")) {
    return json({
      status: "running",
      progress: { stage: "composing", message: "" },
    });
  }
  throw new Error(`unexpected ${url}`);
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  generate = () => json({ jobId: "j1", videoId: "v1" }, { status: 202 });
  stored = [];
  forgetSetSlideshows();
});
afterEach(() => vi.unstubAllGlobals());

describe("slideshowReadiness", () => {
  it("waits for a set still being made", () => {
    const rows = frameRows(5);
    rows[3] = frameRow(3, { status: "pending", url: null });
    expect(slideshowReadiness(setOf(rows))).toEqual({
      open: false,
      note: "Turn into video opens once every frame of the carousel is in.",
    });
  });

  it("needs two frames that rendered", () => {
    const rows = frameRows(2);
    rows[1] = frameRow(1, { count: 2, status: "failed", url: null });
    expect(slideshowReadiness(setOf(rows))).toMatchObject({ open: false });
  });

  it("says how long the video will be and what it leaves out", () => {
    const rows = frameRows(5);
    rows[2] = frameRow(2, { status: "failed", url: null });
    expect(slideshowReadiness(setOf(rows))).toEqual({
      open: true,
      frames: 4,
      seconds: 12,
      note: "Uses the 4 of 5 frames that rendered.",
    });
  });

  it("keeps the set's own shape", () => {
    expect(slideshowAspect(setOf())).toBe("4:5");
    const deck = frameRows(3).map((r) => ({ ...r, width: 1920, height: 1080 }));
    expect(slideshowAspect(setOf(deck))).toBe("16:9");
  });
});

describe("TurnIntoVideo", () => {
  it("is absent with the flag off, on the viewer and the card", async () => {
    render(
      <VideoOn enabled={false}>
        <SetCard
          set={setOf()}
          onOpen={vi.fn()}
          footer={<TurnIntoVideo set={setOf()} variant="card" />}
        />
        <SetViewerDialog set={setOf()} onClose={vi.fn()} />
      </VideoOn>,
    );
    await screen.findByRole("dialog");
    expect(
      screen.queryByRole("button", { name: /turn into video/i }),
    ).toBeNull();
  });

  it("is absent where no provider was mounted", async () => {
    render(<SetViewerDialog set={setOf()} onClose={vi.fn()} />);
    await screen.findByRole("dialog");
    expect(
      screen.queryByRole("button", { name: /turn into video/i }),
    ).toBeNull();
  });

  it("starts a slideshow from the viewer with no quota note", async () => {
    render(
      <VideoOn>
        <SetViewerDialog set={setOf()} onClose={vi.fn()} />
      </VideoOn>,
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByText(/of your .* videos|this month/i),
    ).toBeNull();
    expect(
      within(dialog).getByText(/A 15-second video of your 5 slides/),
    ).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Turn into video" }),
    );
    const call = fetchMock.mock.calls.find(
      ([u]) => u === "/api/video/generate",
    );
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      brandId: BRAND,
      kind: "slideshow",
      setId: SET,
    });
    expect(readVideoJobs()).toMatchObject([
      { kind: "slideshow", setId: SET, aspect: "4:5" },
    ]);
    const busy = await within(dialog).findByRole("button", {
      name: /making video/i,
    });
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(
      await within(dialog).findByText("Putting your slides in motion…"),
    ).toHaveAttribute("role", "status");
  });

  it("is busy only on the set whose video is being made", async () => {
    const other = setOf(frameRows(5), "other-set");
    render(
      <VideoOn>
        <TurnIntoVideo set={setOf()} variant="card" />
        <TurnIntoVideo set={other} variant="card" />
      </VideoOn>,
    );
    const [first, second] = screen.getAllByRole("button", {
      name: "Turn into video",
    });
    await userEvent.click(first);
    await screen.findByRole("button", { name: /making video/i });
    expect(second).not.toHaveAttribute("aria-busy");
    expect(
      screen.getAllByRole("button", { name: /making video/i }),
    ).toHaveLength(1);
  });

  it("says the hourly limit, not a quota, when it is hit", async () => {
    generate = () =>
      json(
        { error: "x", code: "rate_limited", retryAfterSeconds: 300 },
        { status: 429 },
      );
    render(
      <VideoOn>
        <TurnIntoVideo set={setOf()} />
      </VideoOn>,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Turn into video" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You have turned several sets into videos in the last hour.",
    );
    expect(document.querySelector("[data-rate-limit]")).toHaveTextContent(
      "You have turned several sets into videos in the last hour. Try again in about 5 minutes.",
    );
    expect(
      screen.getByRole("button", { name: "Turn into video" }),
    ).toBeDisabled();
  });

  it("holds every set's button while the hourly limit is in force", async () => {
    generate = () =>
      json(
        { error: "x", code: "rate_limited", retryAfterSeconds: 300 },
        { status: 429 },
      );
    render(
      <VideoOn>
        <TurnIntoVideo set={setOf()} />
        <TurnIntoVideo set={setOf(frameRows(5), "other-set")} />
      </VideoOn>,
    );
    const [first] = screen.getAllByRole("button", { name: "Turn into video" });
    await userEvent.click(first);
    await vi.waitFor(() =>
      expect(
        screen
          .getAllByRole("button", { name: "Turn into video" })
          .every((b) => (b as HTMLButtonElement).disabled),
      ).toBe(true),
    );
    expect(
      fetchMock.mock.calls.filter(([u]) => u === "/api/video/generate"),
    ).toHaveLength(1);
  });

  it("knows a slideshow made on an earlier visit, after a reload", async () => {
    stored = [
      videoRow({
        id: "older",
        kind: "slideshow",
        setId: SET,
        aspect: "4:5",
        headline: null,
      }),
    ];
    render(
      <VideoOn>
        <TurnIntoVideo set={setOf()} variant="card" />
        <SetViewerDialog set={setOf()} onClose={vi.fn()} />
      </VideoOn>,
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByRole("button", { name: "Play video" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Make it again" }),
    ).toBeInTheDocument();
    const reads = fetchMock.mock.calls.filter(([u]) =>
      u.startsWith("/api/video/generations?"),
    );
    /* The card and the viewer of one set share one read. */
    expect(reads).toEqual([
      [`/api/video/generations?brandId=${BRAND}&setId=${SET}&limit=5`],
    ]);
  });

  it("a failed or pending earlier attempt is not a finished video", async () => {
    stored = [
      videoRow({ id: "p", kind: "slideshow", setId: SET, status: "pending" }),
      videoRow({ id: "f", kind: "slideshow", setId: SET, status: "failed" }),
    ];
    render(
      <VideoOn>
        <TurnIntoVideo set={setOf()} />
      </VideoOn>,
    );
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) =>
          u.startsWith("/api/video/generations?"),
        ),
      ).toBe(true),
    );
    expect(
      screen.getByRole("button", { name: "Turn into video" }),
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Play video" })).toBeNull();
  });

  it("says why it cannot start yet on the viewer, and hides on a card", () => {
    const rows = frameRows(5);
    rows[4] = frameRow(4, { status: "pending", url: null });
    render(
      <VideoOn>
        <TurnIntoVideo set={setOf(rows)} />
        <div data-testid="card">
          <TurnIntoVideo set={setOf(rows)} variant="card" />
        </div>
      </VideoOn>,
    );
    expect(
      screen.getByRole("button", { name: "Turn into video" }),
    ).toBeDisabled();
    expect(screen.getByText(/opens once every frame/)).toBeInTheDocument();
    expect(screen.getByTestId("card")).toBeEmptyDOMElement();
  });
});

/* Integration round 1 L4: the limit line showed under a card's "Play
   video", which the limit does not touch. */
describe("the hourly limit on a set card", () => {
  const view = (variant: "card" | "full", done: boolean) =>
    render(
      <TurnIntoVideoView
        variant={variant}
        readiness={slideshowReadiness(setOf())}
        liveStage={undefined}
        done={done}
        starting={false}
        error={null}
        rateLimitSeconds={290}
        onStart={() => {}}
        onPlay={() => {}}
      />,
    );

  it("is not said under a card that only offers Play video", () => {
    view("card", true);
    expect(screen.getByRole("button", { name: /Play video/ })).toBeEnabled();
    expect(document.querySelector("[data-rate-limit]")).toBeNull();
  });

  it("is said where a start button is", () => {
    view("card", false);
    expect(document.querySelector("[data-rate-limit]")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: /Turn into video/ }),
    ).toBeDisabled();
  });
});
