import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VIDEO_FAILURE_COPY, VIDEO_LIMITS } from "@/lib/video/contract";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { json, VideoOn, videoRow } from "./fixtures";
import { useVideoJobs, VIDEO_WATCH_HIDDEN_INTERVAL_MS } from "./jobs-context";
import { readVideoJobs, rememberVideoJob } from "./video-jobs";

const JOB = {
  jobId: "j1",
  videoId: "v1",
  brandId: "b1",
  kind: "product" as const,
  aspect: "9:16" as const,
};

let answers: (() => Response)[] = [];
const fetchMock = vi.fn(async (url: string) => {
  if (!url.startsWith("/api/jobs/")) throw new Error(`unexpected ${url}`);
  const next = answers.length > 1 ? answers.shift() : answers[0];
  if (!next) throw new Error("no answer");
  return next();
});

const running = (stage: string) => () =>
  json({ status: "running", progress: { stage, message: "" } });

function Probe({ watch }: { watch?: string }) {
  const jobs = useVideoJobs();
  useWatch(jobs.watchBrand, watch);
  return (
    <div>
      <p data-testid="enabled">{String(jobs.enabled)}</p>
      <p data-testid="live">
        {jobs.live
          .map((j) => `${j.videoId}:${j.progress?.stage ?? "none"}`)
          .join(",")}
      </p>
      <p data-testid="finished">
        {jobs.finished.map((f) => f.video.id).join(",")}
      </p>
      <p data-testid="failed">{jobs.failed.map((f) => f.error).join("|")}</p>
    </div>
  );
}

function useWatch(watchBrand: (b: string) => () => void, brand?: string) {
  useEffect(() => (brand ? watchBrand(brand) : undefined), [watchBrand, brand]);
}

const text = (id: string) => screen.getByTestId(id).textContent;

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function nextTick(ms: number = VIDEO_LIMITS.clientPollIntervalMs) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  toast.success.mockClear();
  toast.error.mockClear();
  answers = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("VideoJobsProvider", () => {
  it("picks a stored job back up after a reload and follows it to the end", async () => {
    rememberVideoJob(JOB);
    answers = [
      running("submitted"),
      running("composing"),
      () =>
        json({
          status: "succeeded",
          result: { kind: "video", videoId: "v1", video: videoRow() },
        }),
    ];
    render(
      <VideoOn>
        <Probe />
      </VideoOn>,
    );
    await flush();
    expect(fetchMock).toHaveBeenCalledWith("/api/jobs/j1");
    expect(text("live")).toBe("v1:submitted");
    await nextTick();
    expect(text("live")).toBe("v1:composing");
    await nextTick();
    expect(text("live")).toBe("");
    expect(text("finished")).toBe("v1");
    expect(readVideoJobs()).toEqual([]);
    expect(toast.success).toHaveBeenCalledWith(
      "Your video is ready.",
      expect.anything(),
    );
  });

  it("stays quiet when a gallery for the brand is showing the outcome", async () => {
    rememberVideoJob(JOB);
    answers = [
      () =>
        json({
          status: "succeeded",
          result: { kind: "video", videoId: "v1", video: videoRow() },
        }),
    ];
    render(
      <VideoOn>
        <Probe watch="b1" />
      </VideoOn>,
    );
    await flush();
    expect(text("finished")).toBe("v1");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows our own copy for a failure, never the provider's", async () => {
    rememberVideoJob(JOB);
    answers = [
      () => json({ status: "failed", error: "upstream 500: INTERNAL" }),
    ];
    render(
      <VideoOn>
        <Probe />
      </VideoOn>,
    );
    await flush();
    expect(text("failed")).toBe(VIDEO_FAILURE_COPY.transient);
    expect(toast.error).toHaveBeenCalledWith(VIDEO_FAILURE_COPY.transient);
    expect(readVideoJobs()).toEqual([]);
  });

  it("keeps a job through a blip and drops one that is gone", async () => {
    rememberVideoJob(JOB);
    answers = [
      () => json({}, { status: 502 }),
      () => json({ error: "Job not found" }, { status: 404 }),
    ];
    render(
      <VideoOn>
        <Probe />
      </VideoOn>,
    );
    await flush();
    expect(text("live")).toBe("v1:none");
    await nextTick();
    expect(text("live")).toBe("");
    expect(text("failed")).toBe("");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("polls a hidden tab slowly rather than not at all", async () => {
    rememberVideoJob(JOB);
    answers = [running("submitted")];
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    render(
      <VideoOn>
        <Probe />
      </VideoOn>,
    );
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await nextTick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await nextTick(VIDEO_WATCH_HIDDEN_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    visibility.mockRestore();
  });

  it("does nothing at all with the flag off", async () => {
    rememberVideoJob(JOB);
    render(
      <VideoOn enabled={false}>
        <Probe />
      </VideoOn>,
    );
    await nextTick();
    expect(text("enabled")).toBe("false");
    expect(text("live")).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("picks up a job another tab started", async () => {
    answers = [running("planning")];
    render(
      <VideoOn>
        <Probe />
      </VideoOn>,
    );
    await flush();
    expect(text("live")).toBe("");
    act(() => {
      rememberVideoJob(JOB);
    });
    await flush();
    expect(text("live")).toBe("v1:planning");
  });
});
