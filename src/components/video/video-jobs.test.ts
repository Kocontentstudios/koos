import { describe, expect, it, vi } from "vitest";
import {
  forgetVideoJob,
  readVideoJobs,
  rememberVideoJob,
  VIDEO_JOB_TTL_MS,
  VIDEO_JOBS_EVENT,
} from "./video-jobs";

const JOB = {
  jobId: "j1",
  videoId: "v1",
  brandId: "b1",
  kind: "product" as const,
  aspect: "9:16" as const,
};

describe("video job memory", () => {
  it("keeps a job across reads and forgets it on request", () => {
    rememberVideoJob(JOB, 1000);
    expect(readVideoJobs(2000)).toEqual([{ ...JOB, startedAt: 1000 }]);
    forgetVideoJob("j1", 2000);
    expect(readVideoJobs(2000)).toEqual([]);
  });

  it("drops jobs past the TTL", () => {
    rememberVideoJob(JOB, 0);
    expect(readVideoJobs(VIDEO_JOB_TTL_MS + 1)).toEqual([]);
  });

  it("replaces a job remembered twice", () => {
    rememberVideoJob(JOB, 1);
    rememberVideoJob(JOB, 2);
    expect(readVideoJobs(3)).toHaveLength(1);
  });

  it("ignores rows that are not jobs", () => {
    localStorage.setItem(
      "koos.video.jobs.v1",
      JSON.stringify([
        { jobId: 1 },
        "x",
        { ...JOB, kind: "gif", startedAt: 1 },
      ]),
    );
    expect(readVideoJobs(2)).toEqual([]);
    localStorage.setItem("koos.video.jobs.v1", "{not json");
    expect(readVideoJobs(2)).toEqual([]);
  });

  it("survives storage that throws", () => {
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    expect(readVideoJobs()).toEqual([]);
    spy.mockRestore();
    const set = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("quota");
      });
    expect(() => rememberVideoJob(JOB)).not.toThrow();
    set.mockRestore();
  });

  it("tells this tab's listeners when the list changes", () => {
    const heard = vi.fn();
    window.addEventListener(VIDEO_JOBS_EVENT, heard);
    rememberVideoJob(JOB);
    forgetVideoJob("j1");
    window.removeEventListener(VIDEO_JOBS_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
