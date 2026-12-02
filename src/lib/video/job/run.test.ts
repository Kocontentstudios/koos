import { describe, expect, it } from "vitest";
import {
  VIDEO_FAILURE_COPY,
  VIDEO_LIMITS,
  VIDEO_PROGRESS_COPY,
  VIDEO_TRACE_EVENT,
  type VideoJobResult,
  type VideoRenderTrace,
} from "@/lib/video/contract";
import type { StoredVideoCheckpoint } from "./checkpoint";
import {
  ABANDONED_VIDEO_MS,
  failVideoJobWith,
  runVideoJobSlice,
  sweepAbandonedVideoJobs,
  sweepVideoGallery,
} from "./run";
import {
  BRAND_ID,
  type FakeWorld,
  fakeAdapter,
  fakeComposer,
  fakeWorld,
  IMAGE_KEY,
  JOB_ID,
  PLAN,
  planResult,
  probe,
  productJob,
  SET_ID,
  T0,
  USER_ID,
  VIDEO_ID,
  videoRow,
} from "./testing";

const RAW_KEY = `videos/${BRAND_ID}/${VIDEO_ID}/raw.mp4`;

function checkpointOf(world: FakeWorld): StoredVideoCheckpoint {
  return world.job.result as StoredVideoCheckpoint;
}

/** One poll's worth of work, as /api/jobs/[id] runs it after a claim. */
async function slice(world: FakeWorld, video: Record<string, unknown> = {}) {
  await runVideoJobSlice(productJob(world, video), world.deps);
}

function traces(world: FakeWorld): VideoRenderTrace[] {
  return world.logs
    .filter((l) => l.startsWith(`${VIDEO_TRACE_EVENT} `))
    .map((l) => JSON.parse(l.slice(VIDEO_TRACE_EVENT.length + 1)));
}

/* Drives a fresh world from planning to a parked raw clip, the provider
   finishing on the first status check. */
async function toComposing(world: FakeWorld, video = {}) {
  await slice(world, video);
  world.adapter.pollResults.push({
    status: "done",
    bytes: new Uint8Array([1, 2, 3]),
    contentType: "video/mp4",
    hasAudio: true,
  });
  world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
  await slice(world, video);
  expect(checkpointOf(world).stage).toBe("composing");
}

function expectFailed(world: FakeWorld, code: keyof typeof VIDEO_FAILURE_COPY) {
  expect(world.job.status).toBe("failed");
  expect(world.job.error).toBe(VIDEO_FAILURE_COPY[code]);
  expect(world.row.status).toBe("failed");
  expect(world.row.error).toBe(VIDEO_FAILURE_COPY[code]);
  expect(world.usage).toHaveLength(0);
  const [trace] = traces(world);
  expect(trace?.outcome).toBe(code);
  expect(traces(world)).toHaveLength(1);
}

describe("planning → submitted", () => {
  it("plans once, submits once and parks the operation, paused", async () => {
    const world = fakeWorld();
    await slice(world);

    const cp = checkpointOf(world);
    expect(cp.stage).toBe("submitted");
    expect(cp.paused).toBe(true);
    expect(cp.attempts).toBe(1);
    expect(cp.operation?.operationId).toBe("operations/abc");
    expect(cp.plan?.headline).toBe("Chilled zobo, made fresh");
    expect(cp.progress).toEqual({
      stage: "submitted",
      message: VIDEO_PROGRESS_COPY.product.submitted,
    });
    expect(world.job.status).toBe("running");
    expect(world.adapter.submits).toHaveLength(1);
    expect(world.adapter.polls).toBe(0);
  });

  it("submits the native aspect, the plan's prompts, the photo and audio", async () => {
    const world = fakeWorld();
    await slice(world, { aspect: "1:1" });
    const [sent] = world.adapter.submits;
    expect(sent.aspect).toBe("9:16");
    expect(sent.durationS).toBe(8);
    expect(sent.prompt).toBe(PLAN.motionPrompt);
    expect(sent.negativePrompt).toContain("watermarks");
    expect(sent.image?.contentType).toBe("image/jpeg");
    expect(sent.audio).toBe(true);
  });

  it("records the provider, model and watermark on the row", async () => {
    const world = fakeWorld({ row: videoRow({ provider: "x", model: "y" }) });
    await slice(world);
    expect(world.row.provider).toBe("google");
    expect(world.row.model).toBe("veo-test");
    expect(world.row.watermark).toBe("SynthID");
  });

  it("keeps the photo's subject and the brief's product name for later slices", async () => {
    const world = fakeWorld();
    await slice(world);
    expect(checkpointOf(world).photo).toEqual({
      width: 1000,
      height: 1000,
      subject: { x: 0.3, y: 0.2, w: 0.4, h: 0.6 },
      product: "zobo",
    });
  });

  it("refuses a plan still breaking its rules, before any submit, as the brief's when it names nothing to sell", async () => {
    const world = fakeWorld({
      plan: planResult({
        offering: null,
        problems: [{ field: "cta", rule: "cta-action", detail: "no action" }],
        modelCalls: 2,
      }),
    });
    await slice(world);
    expect(world.adapter.submits).toHaveLength(0);
    expectFailed(world, "plan");
  });

  it("never blames the owner's brief for a plan the model kept breaking (round-1 M1)", async () => {
    const world = fakeWorld({
      plan: planResult({
        offering: "chilled zobo",
        problems: [
          { field: "motionPrompt", rule: "drawn-text", detail: "logo" },
        ],
        modelCalls: 2,
      }),
    });
    await slice(world);
    expect(world.adapter.submits).toHaveLength(0);
    expectFailed(world, "transient");
    expect(world.errors.join("\n")).toContain("drawn-text");
  });

  it("retries a planning model error once on the next poll (round-1 M2)", async () => {
    const world = fakeWorld();
    let calls = 0;
    world.deps.plan = async () => {
      calls += 1;
      if (calls === 1) throw new Error("529 overloaded");
      return planResult();
    };
    await slice(world);
    expect(world.job.status).toBe("running");
    expect(checkpointOf(world).stage).toBe("planning");
    expect(checkpointOf(world).paused).toBe(true);
    expect(checkpointOf(world).planAttempts).toBe(1);
    expect(world.row.status).toBe("pending");
    expect(world.adapter.submits).toHaveLength(0);

    await slice(world);
    expect(calls).toBe(2);
    expect(checkpointOf(world).stage).toBe("submitted");
    expect(world.adapter.submits).toHaveLength(1);
  });

  it("fails as ours when planning throws on the retry too", async () => {
    const world = fakeWorld();
    world.deps.plan = async () => {
      throw new Error("529 overloaded");
    };
    await slice(world);
    await slice(world);
    expectFailed(world, "transient");
    expect(world.adapter.submits).toHaveLength(0);
  });

  it("does not look at the photo again on a planning retry", async () => {
    const world = fakeWorld();
    let looks = 0;
    const look = world.deps.lookAtPhoto;
    world.deps.lookAtPhoto = async (bytes) => {
      looks += 1;
      return look(bytes);
    };
    let calls = 0;
    world.deps.plan = async () => {
      calls += 1;
      if (calls === 1) throw new Error("timeout");
      return planResult();
    };
    await slice(world);
    await slice(world);
    expect(looks).toBe(1);
    expect(checkpointOf(world).photo?.subject).toEqual({
      x: 0.3,
      y: 0.2,
      w: 0.4,
      h: 0.6,
    });
  });

  it("retries a transient submit once, then fails it as ours", async () => {
    const world = fakeWorld();
    world.adapter.submitResults.push(
      { ok: false, reason: "transient", detail: "503 from provider" },
      { ok: false, reason: "transient", detail: "503 again" },
    );
    await slice(world);
    expect(checkpointOf(world).stage).toBe("planning");
    expect(checkpointOf(world).paused).toBe(true);
    expect(world.row.status).toBe("pending");

    await slice(world);
    expect(world.adapter.submits).toHaveLength(2);
    expectFailed(world, "transient");
  });

  it("does not plan again on the retry", async () => {
    let plans = 0;
    const world = fakeWorld();
    const plan = world.deps.plan;
    world.deps.plan = async (input, fit) => {
      plans += 1;
      return plan(input, fit);
    };
    world.adapter.submitResults.push({
      ok: false,
      reason: "transient",
      detail: "timeout",
    });
    await slice(world);
    await slice(world);
    expect(plans).toBe(1);
    expect(checkpointOf(world).stage).toBe("submitted");
  });

  it("treats a thrown submit as transient", async () => {
    const world = fakeWorld();
    world.adapter.submitResults.push(new Error("ECONNRESET"));
    await slice(world);
    expect(checkpointOf(world).stage).toBe("planning");
    expect(world.row.status).toBe("pending");
  });

  it("passes a safety refusal through as the owner's to change", async () => {
    const world = fakeWorld();
    world.adapter.submitResults.push({
      ok: false,
      reason: "refused",
      detail: "RAI filter: person under 18",
    });
    await slice(world);
    expectFailed(world, "refused");
  });

  it("passes an unreadable photo through as invalid", async () => {
    const world = fakeWorld();
    world.adapter.submitResults.push({
      ok: false,
      reason: "invalid",
      detail: "image too small",
    });
    await slice(world);
    expectFailed(world, "invalid");
  });

  it("never sends a photo to a provider that cannot take one", async () => {
    const world = fakeWorld({
      adapter: fakeAdapter({ supportsImageInput: false }),
    });
    await slice(world);
    expect(world.adapter.submits).toHaveLength(0);
    expectFailed(world, "transient");
  });

  it("has the attempt saved durably before the provider is called", async () => {
    const world = fakeWorld();
    let savedAtSubmit: number | undefined;
    const submit = world.adapter.submit;
    world.adapter.submit = async (input) => {
      savedAtSubmit = (world.job.result as StoredVideoCheckpoint).attempts;
      return submit(input);
    };
    await slice(world);
    expect(savedAtSubmit).toBe(1);
  });

  it("counts the attempt before the call, so a killed slice cannot submit past the cap", async () => {
    const world = fakeWorld();
    world.job.result = {
      stage: "planning",
      plan: planResult().plan,
      photo: null,
      attempts: VIDEO_LIMITS.maxSubmitAttempts,
      pollFailures: 0,
      progress: { stage: "planning", message: "" },
    };
    await slice(world);
    expect(world.adapter.submits).toHaveLength(0);
    expectFailed(world, "transient");
  });
});

describe("submitted: one provider check per interval", () => {
  it("does not ask the provider again inside the interval", async () => {
    const world = fakeWorld();
    await slice(world);
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs - 1;
    await slice(world);
    expect(world.adapter.polls).toBe(0);
    expect(checkpointOf(world).paused).toBe(true);
  });

  it("stays paused while the provider is pending", async () => {
    const world = fakeWorld();
    await slice(world);
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
    await slice(world);
    expect(world.adapter.polls).toBe(1);
    expect(checkpointOf(world).stage).toBe("submitted");
    expect(checkpointOf(world).paused).toBe(true);
    expect(checkpointOf(world).lastPolledAt).toBe(
      new Date(world.clock.now).toISOString(),
    );
  });

  it("fails as a timeout once pending past the ceiling", async () => {
    const world = fakeWorld();
    await slice(world);
    world.clock.now = T0 + VIDEO_LIMITS.providerCeilingMs + 1;
    await slice(world);
    expectFailed(world, "timeout");
  });

  it("still takes a clip that lands after the ceiling", async () => {
    const world = fakeWorld();
    await slice(world);
    world.clock.now = T0 + VIDEO_LIMITS.providerCeilingMs + 1;
    world.adapter.pollResults.push({
      status: "done",
      bytes: new Uint8Array([1]),
      contentType: "video/mp4",
      hasAudio: false,
    });
    await slice(world);
    expect(checkpointOf(world).stage).toBe("composing");
  });

  it("fails as ours after maxPollFailures status checks that throw", async () => {
    const world = fakeWorld();
    await slice(world);
    for (let i = 0; i < VIDEO_LIMITS.maxPollFailures; i += 1) {
      world.adapter.pollResults.push(new Error("socket hang up"));
      world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
      await slice(world);
      if (i < VIDEO_LIMITS.maxPollFailures - 1) {
        expect(world.row.status).toBe("pending");
        expect(checkpointOf(world).pollFailures).toBe(i + 1);
      }
    }
    expectFailed(world, "transient");
  });

  it("forgets earlier failed checks once a check succeeds", async () => {
    const world = fakeWorld();
    await slice(world);
    world.adapter.pollResults.push(
      new Error("502"),
      new Error("502"),
      { status: "pending" },
      new Error("502"),
      new Error("502"),
    );
    for (let i = 0; i < 5; i += 1) {
      world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
      await slice(world);
    }
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world).pollFailures).toBe(2);
  });

  it("counts a transient failed status like a thrown one", async () => {
    const world = fakeWorld();
    await slice(world);
    world.adapter.pollResults.push({
      status: "failed",
      reason: "transient",
      detail: "500 on operations.get",
    });
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
    await slice(world);
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world).pollFailures).toBe(1);
  });

  it("fails a refused clip with the refusal copy", async () => {
    const world = fakeWorld();
    await slice(world);
    world.adapter.pollResults.push({
      status: "failed",
      reason: "refused",
      detail: "raiMediaFilteredReasons: celebrity likeness",
    });
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
    await slice(world);
    expectFailed(world, "refused");
  });

  it("stores a finished clip's bytes in R2 and moves to composing", async () => {
    const world = fakeWorld();
    await toComposing(world);
    expect(world.bucket.get(RAW_KEY)).toEqual(new Uint8Array([1, 2, 3]));
    expect(world.row.rawClipKey).toBe(RAW_KEY);
    expect(world.row.hasAudio).toBe(true);
    expect(checkpointOf(world).progress.message).toBe(
      VIDEO_PROGRESS_COPY.product.composing,
    );
  });

  it("fetches a clip handed back as a URL", async () => {
    const world = fakeWorld();
    const fetched: string[] = [];
    world.deps.fetchClip = async (url) => {
      fetched.push(url);
      return new Uint8Array([4, 5]);
    };
    await slice(world);
    world.adapter.pollResults.push({
      status: "done",
      url: "https://cdn.provider.example/clip.mp4",
      contentType: "video/mp4",
      hasAudio: false,
    });
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
    await slice(world);
    expect(fetched).toEqual(["https://cdn.provider.example/clip.mp4"]);
    expect(world.bucket.get(RAW_KEY)).toEqual(new Uint8Array([4, 5]));
  });

  it("treats a failed download as a failed status check, not a failed clip", async () => {
    const world = fakeWorld();
    world.deps.fetchClip = async () => {
      throw new Error("403 signed url expired");
    };
    await slice(world);
    world.adapter.pollResults.push({
      status: "done",
      url: "https://cdn.provider.example/clip.mp4",
      contentType: "video/mp4",
      hasAudio: false,
    });
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
    await slice(world);
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world).stage).toBe("submitted");
    expect(checkpointOf(world).pollFailures).toBe(1);
  });
});

describe("submitted: keeping a finished clip (round-1 B3)", () => {
  function finish(world: FakeWorld) {
    world.adapter.pollResults.push({
      status: "done",
      bytes: new Uint8Array([1, 2, 3]),
      contentType: "video/mp4",
      hasAudio: true,
    });
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
  }

  it("counts an R2 failure storing the raw clip as a failed check and fetches again next poll", async () => {
    const world = fakeWorld();
    await slice(world);
    const upload = world.deps.storage.upload;
    let uploads = 0;
    world.deps.storage.upload = async (key, body, type) => {
      uploads += 1;
      if (uploads === 1) throw new Error("R2 503");
      return upload(key, body, type);
    };
    finish(world);
    await slice(world);
    expect(world.row.status).toBe("pending");
    expect(world.job.status).toBe("running");
    expect(checkpointOf(world).stage).toBe("submitted");
    expect(checkpointOf(world).pollFailures).toBe(1);
    expect(world.errors.join("\n")).toContain("R2 503");

    finish(world);
    await slice(world);
    expect(checkpointOf(world).stage).toBe("composing");
    expect(checkpointOf(world).pollFailures).toBe(0);
    expect(world.bucket.get(RAW_KEY)).toEqual(new Uint8Array([1, 2, 3]));
    expect(world.row.rawClipKey).toBe(RAW_KEY);
  });

  it("counts a database failure recording the raw clip the same way", async () => {
    const world = fakeWorld();
    await slice(world);
    const update = world.deps.db.updatePendingVideo;
    world.deps.db.updatePendingVideo = async (id, patch) => {
      if ("rawClipKey" in patch) throw new Error("connection reset");
      return update(id, patch);
    };
    finish(world);
    await slice(world);
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world).pollFailures).toBe(1);
  });

  it("does not time out a finished clip that failed to store past the ceiling", async () => {
    const world = fakeWorld();
    await slice(world);
    world.deps.storage.upload = async () => {
      throw new Error("R2 503");
    };
    world.adapter.pollResults.push({
      status: "done",
      bytes: new Uint8Array([1]),
      contentType: "video/mp4",
      hasAudio: false,
    });
    world.clock.now = T0 + VIDEO_LIMITS.providerCeilingMs + 1;
    await slice(world);
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world).pollFailures).toBe(1);
  });

  it("does not time out a finished clip when a status check throws past the ceiling after a failed store (round-2 L2)", async () => {
    const world = fakeWorld();
    await slice(world);
    const upload = world.deps.storage.upload;
    world.deps.storage.upload = async () => {
      throw new Error("R2 503");
    };
    finish(world);
    await slice(world);
    expect(checkpointOf(world).providerDoneAt).toBeDefined();

    world.deps.storage.upload = upload;
    world.clock.now = T0 + VIDEO_LIMITS.providerCeilingMs + 60_000;
    world.adapter.pollResults.push(new Error("socket hang up"));
    await slice(world);
    expect(world.row.status).toBe("pending");
    expect(world.job.status).toBe("running");
    expect(checkpointOf(world).pollFailures).toBe(2);

    finish(world);
    await slice(world);
    expect(checkpointOf(world).stage).toBe("composing");
    await slice(world);
    expect(world.row.status).toBe("succeeded");
  });

  it("counts a provider saying pending after it said done as a failed check, so it cannot loop forever", async () => {
    const world = fakeWorld();
    await slice(world);
    world.deps.storage.upload = async () => {
      throw new Error("R2 503");
    };
    finish(world);
    await slice(world);
    for (let i = 1; i < VIDEO_LIMITS.maxPollFailures; i++) {
      world.adapter.pollResults.push({ status: "pending" });
      world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
      await slice(world);
    }
    expectFailed(world, "transient");
  });

  it("gives up as ours, never timeout, after maxPollFailures failed stores", async () => {
    const world = fakeWorld();
    await slice(world);
    world.deps.storage.upload = async () => {
      throw new Error("R2 503");
    };
    for (let i = 0; i < VIDEO_LIMITS.maxPollFailures; i++) {
      finish(world);
      await slice(world);
    }
    expectFailed(world, "transient");
  });
});

describe("the row names the provider that holds the clip (round-4 L8)", () => {
  /* The route wrote another provider's name; the submit's own row update
     is lost, as when updatePendingVideo throws after a good submit. */
  function staleRowWorld({
    throwOnSubmitWrite,
  }: {
    throwOnSubmitWrite: boolean;
  }) {
    const world = fakeWorld({
      row: videoRow({
        provider: "openai",
        model: "sora-test",
        watermark: null,
      }),
    });
    const update = world.deps.db.updatePendingVideo;
    let submitWrites = 0;
    world.deps.db.updatePendingVideo = async (id, patch) => {
      if ("provider" in patch && submitWrites === 0) {
        submitWrites += 1;
        if (throwOnSubmitWrite) throw new Error("connection reset");
        return;
      }
      return update(id, patch);
    };
    return world;
  }

  it.each([false, true])(
    "writes the parked operation's provider, model and watermark on the next check (throws: %s)",
    async (throwOnSubmitWrite) => {
      const world = staleRowWorld({ throwOnSubmitWrite });
      await slice(world);
      expect(world.adapter.submits).toHaveLength(1);
      expect(world.row.provider).toBe("openai");

      world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
      await slice(world);
      expect(world.adapter.submits).toHaveLength(1);
      expect(world.row).toMatchObject({
        provider: "google",
        model: "veo-test",
        watermark: "SynthID",
      });
    },
  );

  it("names that provider in the trace and the usage row", async () => {
    const world = staleRowWorld({ throwOnSubmitWrite: true });
    await toComposing(world);
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect(traces(world)).toEqual([
      expect.objectContaining({ provider: "google", model: "veo-test" }),
    ]);
    expect(world.usage).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({
          provider: "google",
          model: "veo-test",
        }),
      }),
    ]);
  });

  it("counts a failed write against the status-check budget", async () => {
    const world = fakeWorld({
      row: videoRow({
        provider: "openai",
        model: "sora-test",
        watermark: null,
      }),
    });
    await slice(world);
    world.row.provider = "openai";
    const update = world.deps.db.updatePendingVideo;
    world.deps.db.updatePendingVideo = async (id, patch) => {
      if ("provider" in patch) throw new Error("connection reset");
      return update(id, patch);
    };
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
    await slice(world);
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world).pollFailures).toBe(1);
    expect(world.adapter.polls).toBe(0);
  });
});

describe("composing → succeeded", () => {
  it("composes, stores mp4 and poster, settles the row and charges once", async () => {
    const world = fakeWorld();
    await toComposing(world);
    await slice(world);

    expect(world.job.status).toBe("succeeded");
    const result = world.job.result as VideoJobResult;
    expect(result.kind).toBe("video");
    expect(result.videoId).toBe(VIDEO_ID);
    expect(result.video.status).toBe("succeeded");
    expect(result.video.downloadUrl).toBe(
      `/api/video/generations/${VIDEO_ID}/download`,
    );
    expect(world.bucket.has(`videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`)).toBe(
      true,
    );
    expect(world.bucket.has(`videos/${BRAND_ID}/${VIDEO_ID}/poster.jpg`)).toBe(
      true,
    );
    expect(world.row.status).toBe("succeeded");
    expect(world.row.hasAudio).toBe(true);
    expect(world.row.durationS).toBe(8);
    expect(world.row.spec).toMatchObject({
      kind: "product",
      fidelity: "pass",
      crop: null,
    });

    expect(world.usage).toEqual([
      {
        userId: USER_ID,
        brandId: BRAND_ID,
        metadata: {
          videoId: VIDEO_ID,
          videoKind: "product",
          provider: "google",
          model: "veo-test",
          aspect: "9:16",
          providerSeconds: 8,
          estimatedCostUsd: 6,
          hasAudio: true,
          ms: world.clock.now - T0,
        },
      },
    ]);
    const [trace] = traces(world);
    expect(trace).toEqual({
      videoId: VIDEO_ID,
      kind: "product",
      provider: "google",
      model: "veo-test",
      aspect: "9:16",
      durationS: 8,
      hasAudio: true,
      ms: world.clock.now - T0,
      outcome: "succeeded",
    });
  });

  it("checks the product before any compose work", async () => {
    const world = fakeWorld();
    await toComposing(world);
    await slice(world);
    expect(world.composer?.calls).toEqual([
      "probe",
      "frames:0.5,2,4,6,7.5",
      "overlay",
      "compose",
    ]);
  });

  it("crops 1:1 for the probed clip's own size, around the product", async () => {
    const world = fakeWorld({ composer: fakeComposer("1:1") });
    await toComposing(world, { aspect: "1:1" });
    let cropInput: unknown;
    const composer = world.composer as NonNullable<typeof world.composer>;
    const square = composer.squareCrop;
    composer.squareCrop = (input) => {
      cropInput = input;
      return square(input);
    };
    await slice(world, { aspect: "1:1" });
    expect(cropInput).toMatchObject({ sourceWidth: 720, sourceHeight: 1280 });
    /* A square photo's product, mapped into the 9:16 clip by cover. */
    const subject = (cropInput as { subject: { x: number; w: number } })
      .subject;
    expect(subject.x).toBeCloseTo((0.3 * 1280 - 280) / 720, 6);
    expect(composer.lastCompose?.crop).toEqual({
      x: 0,
      y: 280,
      width: 720,
      height: 720,
    });
    expect(world.job.status).toBe("succeeded");
  });

  it("refuses a clip whose product went missing from two sampled frames", async () => {
    const world = fakeWorld();
    world.judge = [true, false, true, false, true];
    await toComposing(world);
    await slice(world);
    expect(world.composer?.calls).not.toContain("compose");
    expectFailed(world, "fidelity");
  });

  it("judges every sampled frame against the owner's photo and its subject box (round-1 B1)", async () => {
    const world = fakeWorld();
    await toComposing(world);
    await slice(world);
    expect(world.judged).toHaveLength(5);
    for (const { reference } of world.judged) {
      expect(reference.photo).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
      expect(reference.subject).toEqual({ x: 0.3, y: 0.2, w: 0.4, h: 0.6 });
      expect(reference.product).toBe("zobo");
    }
    expect((world.job.result as VideoJobResult).video.fidelity).toBe("pass");
  });

  it("labels the clip suspect, never pass, when the photo cannot be loaded for the check", async () => {
    const world = fakeWorld();
    await toComposing(world);
    world.deps.loadPhoto = async () => {
      throw new Error("R2 503");
    };
    await slice(world);
    expect(world.judged).toHaveLength(0);
    expect(world.job.status).toBe("succeeded");
    expect((world.job.result as VideoJobResult).video.fidelity).toBe("suspect");
  });

  it("labels the clip suspect when the judge cannot answer for any frame", async () => {
    const world = fakeWorld();
    world.judge = [null, null, null, null, null];
    await toComposing(world);
    await slice(world);
    expect((world.job.result as VideoJobResult).video.fidelity).toBe("suspect");
  });

  it("ships a clip with one doubtful frame labelled suspect", async () => {
    const world = fakeWorld();
    world.judge = [true, true, null, true, true];
    await toComposing(world);
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect((world.job.result as VideoJobResult).video.fidelity).toBe("suspect");
  });

  it("labels a brief-only clip unchecked: there is no photo to hold it to", async () => {
    const world = fakeWorld();
    await toComposing(world, { imageKey: null, briefId: null, prompt: "zobo" });
    await slice(world, { imageKey: null, briefId: null, prompt: "zobo" });
    expect(world.composer?.calls).not.toContain("frames:0.5,2,4,6,7.5");
    expect((world.job.result as VideoJobResult).video.fidelity).toBe(
      "unchecked",
    );
  });

  it("refuses its own output when the probe breaks H4/H5", async () => {
    const world = fakeWorld();
    (world.composer as NonNullable<typeof world.composer>).outputProbe = probe(
      "9:16",
      { hasAudio: false, audioCodec: null, audioDurationS: null },
    );
    await toComposing(world);
    await slice(world);
    expectFailed(world, "compose");
  });

  it("fails as compose when ffmpeg throws, with ffmpeg's words in the log only", async () => {
    const world = fakeWorld();
    const composer = world.composer as NonNullable<typeof world.composer>;
    composer.composeVideo = async () => {
      const err = new Error("ffmpeg exited 1") as Error & { detail: string };
      err.detail = "Invalid data found when processing input";
      throw err;
    };
    await toComposing(world);
    await slice(world);
    expectFailed(world, "compose");
    expect(world.errors.join("\n")).toContain("Invalid data found");
    expect(JSON.stringify(world.job)).not.toContain("Invalid data found");
  });

  it("fails as compose when no composer is wired", async () => {
    const world = fakeWorld({ composer: null });
    await toComposing(world);
    await slice(world);
    expectFailed(world, "compose");
  });

  it("charges nothing when a sweep settled the row first", async () => {
    const world = fakeWorld();
    await toComposing(world);
    const settle = world.deps.db.settleVideo;
    world.deps.db.settleVideo = async () => null;
    await slice(world);
    world.deps.db.settleVideo = settle;
    expect(world.usage).toHaveLength(0);
    expect(traces(world)).toHaveLength(0);
  });
});

describe("a blip while composing keeps the paid clip (round-3 M7)", () => {
  function failOnce<A extends unknown[], R>(
    fn: (...args: A) => Promise<R>,
    when: (...args: A) => boolean,
    message: string,
  ): (...args: A) => Promise<R> {
    let thrown = false;
    return async (...args: A) => {
      if (!thrown && when(...args)) {
        thrown = true;
        throw new Error(message);
      }
      return fn(...args);
    };
  }

  it("retries an R2 error storing the composed mp4 on the next poll", async () => {
    const world = fakeWorld();
    await toComposing(world);
    world.deps.storage.upload = failOnce(
      world.deps.storage.upload,
      (key) => key.endsWith("/video.mp4"),
      "R2 503",
    );
    await slice(world);
    expect(world.job.status).toBe("running");
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world)).toMatchObject({
      stage: "composing",
      storeFailures: 1,
      paused: true,
    });
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect(world.row.status).toBe("succeeded");
    expect(world.usage).toHaveLength(1);
    expect(traces(world)).toHaveLength(1);
  });

  it("retries a settle that threw without committing (a dropped connection, a usage insert that rolled it back)", async () => {
    const world = fakeWorld();
    await toComposing(world);
    world.deps.db.settleVideo = failOnce(
      world.deps.db.settleVideo,
      (_id, patch) => patch.status === "succeeded",
      "connection reset",
    );
    await slice(world);
    expect(world.job.status).toBe("running");
    expect(world.usage).toHaveLength(0);
    await slice(world);
    expect(world.row.status).toBe("succeeded");
    expect(world.usage).toHaveLength(1);
    expect(traces(world).map((t) => t.outcome)).toEqual(["succeeded"]);
  });

  it("retries an R2 error reading the stored clip back", async () => {
    const world = fakeWorld();
    await toComposing(world);
    world.deps.storage.read = failOnce(
      world.deps.storage.read,
      (key) => key === RAW_KEY,
      "R2 timeout",
    );
    await slice(world);
    await slice(world);
    expect(world.job.status).toBe("succeeded");
  });

  it("gives up as compose once the budget is spent, charging nothing", async () => {
    const world = fakeWorld();
    await toComposing(world);
    world.deps.storage.read = async () => {
      throw new Error("R2 down");
    };
    for (let i = 0; i < VIDEO_LIMITS.maxPollFailures; i++) await slice(world);
    expectFailed(world, "compose");
  });

  it("never retries a composer error: ffmpeg failing is the clip's ending", async () => {
    const world = fakeWorld();
    const composer = world.composer as NonNullable<typeof world.composer>;
    composer.renderVideoOverlay = async () => {
      throw new Error("satori: font missing");
    };
    await toComposing(world);
    await slice(world);
    expectFailed(world, "compose");
  });

  it("retries a database error at the start of a submitted slice", async () => {
    const world = fakeWorld();
    await slice(world);
    world.deps.db.getVideo = failOnce(
      world.deps.db.getVideo,
      () => true,
      "connection reset",
    );
    world.clock.now += VIDEO_LIMITS.providerPollIntervalMs;
    await slice(world);
    expect(world.job.status).toBe("running");
    expect(world.row.status).toBe("pending");
    expect(checkpointOf(world).stage).toBe("submitted");
  });

  it("still fails at once on a planning error: no clip is paid for yet", async () => {
    const world = fakeWorld();
    world.deps.db.getVideo = async () => {
      throw new Error("connection reset");
    };
    await slice(world);
    expect(world.job.status).toBe("failed");
  });
});

describe("a settle that commits and then throws (round-3 L6)", () => {
  it("reads the row back, so the trace and the job follow at once", async () => {
    const world = fakeWorld();
    await toComposing(world);
    const settle = world.deps.db.settleVideo;
    world.deps.db.settleVideo = async (...args) => {
      await settle(...args);
      throw new Error("reply lost");
    };
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect(world.usage).toHaveLength(1);
    expect(traces(world).map((t) => t.outcome)).toEqual(["succeeded"]);
  });

  it("writes the trace on the slice that finds the row settled when the read-back failed too", async () => {
    const world = fakeWorld();
    await toComposing(world);
    const settle = world.deps.db.settleVideo;
    const getVideo = world.deps.db.getVideo;
    world.deps.db.settleVideo = async (...args) => {
      await settle(...args);
      world.deps.db.getVideo = async () => {
        throw new Error("db gone");
      };
      throw new Error("reply lost");
    };
    await slice(world);
    expect(traces(world)).toHaveLength(0);
    expect(checkpointOf(world).settleUnconfirmed).toBe(true);

    world.deps.db.getVideo = getVideo;
    world.deps.db.settleVideo = settle;
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect(world.usage).toHaveLength(1);
    expect(traces(world).map((t) => t.outcome)).toEqual(["succeeded"]);
    await failVideoJobWith(productJob(world), "access", "x", world.deps);
    expect(traces(world)).toHaveLength(1);
  });

  it("clears the flag before a settle that is tried again, so no trace is written twice", async () => {
    const world = fakeWorld();
    await toComposing(world);
    const settle = world.deps.db.settleVideo;
    const getVideo = world.deps.db.getVideo;
    world.deps.db.settleVideo = async () => {
      world.deps.db.getVideo = async () => {
        throw new Error("db gone");
      };
      throw new Error("never committed");
    };
    await slice(world);
    expect(checkpointOf(world).settleUnconfirmed).toBe(true);
    world.deps.db.getVideo = getVideo;
    world.deps.db.settleVideo = settle;
    const updateJob = world.deps.db.updateJob;
    world.deps.db.updateJob = async (id, patch) => {
      if (patch.status === "succeeded") throw new Error("slice killed");
      return updateJob(id, patch);
    };
    await slice(world);
    expect(traces(world)).toHaveLength(1);
    world.deps.db.updateJob = updateJob;
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect(traces(world)).toHaveLength(1);
  });

  it("traces a failure whose settle committed and threw", async () => {
    const world = fakeWorld();
    const settle = world.deps.db.settleVideo;
    world.deps.db.settleVideo = async (...args) => {
      await settle(...args);
      throw new Error("reply lost");
    };
    await failVideoJobWith(productJob(world), "access", "revoked", world.deps);
    expect(world.job.status).toBe("failed");
    expect(traces(world).map((t) => t.outcome)).toEqual(["access"]);
  });
});

describe("slideshow", () => {
  async function slideshowSlice(world: FakeWorld) {
    await runVideoJobSlice(
      {
        id: JOB_ID,
        userId: USER_ID,
        brandId: BRAND_ID,
        createdAt: new Date(T0),
        input: {
          video: { kind: "slideshow", videoId: VIDEO_ID, setId: SET_ID },
        },
        result: world.job.result ?? null,
      },
      world.deps,
    );
  }

  it("goes straight to composing, with no plan, provider or quota unit", async () => {
    const world = fakeWorld({
      row: videoRow({
        kind: "slideshow",
        source: "set",
        setId: SET_ID,
        provider: "ffmpeg",
        model: "slideshow",
        aspect: "4:5",
        durationS: null,
      }),
    });
    let planned = false;
    world.deps.plan = async () => {
      planned = true;
      return planResult();
    };
    world.bucket.set("generated/a/0.png", new Uint8Array([0]));
    world.bucket.set("generated/a/1.png", new Uint8Array([1]));
    world.bucket.set("generated/a/2.png", new Uint8Array([2]));
    await slideshowSlice(world);

    expect(planned).toBe(false);
    expect(world.adapter.submits).toHaveLength(0);
    expect(world.composer?.calls).toEqual(["slideshow:3"]);
    expect(world.job.status).toBe("succeeded");
    expect(world.row.spec).toMatchObject({
      kind: "slideshow",
      frames: [
        { generationId: "g0", holdS: VIDEO_LIMITS.slideshowHoldS.hook },
        { generationId: "g1", holdS: VIDEO_LIMITS.slideshowHoldS.body },
        { generationId: "g2", holdS: VIDEO_LIMITS.slideshowHoldS.cta },
      ],
    });
    expect(world.usage).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({
          provider: "ffmpeg",
          providerSeconds: 0,
          estimatedCostUsd: 0,
          videoKind: "slideshow",
        }),
      }),
    ]);
  });

  it("fails as compose on a set with fewer than two frames", async () => {
    const world = fakeWorld({
      row: videoRow({ kind: "slideshow", setId: SET_ID, aspect: "4:5" }),
    });
    world.deps.db.slideshowSource = async () => ({
      kind: "carousel",
      frames: [],
    });
    await slideshowSlice(world);
    expectFailed(world, "compose");
  });
});

describe("rows and jobs stay in step", () => {
  it("brings a job in line with a row that already succeeded", async () => {
    const world = fakeWorld({
      row: videoRow({
        status: "succeeded",
        videoKey: `videos/${BRAND_ID}/${VIDEO_ID}/video.mp4`,
      }),
    });
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect(world.adapter.submits).toHaveLength(0);
    expect(world.usage).toHaveLength(0);
  });

  it("fails a job whose feature was switched off mid-flight, as ours", async () => {
    const world = fakeWorld();
    world.enabled = false;
    await slice(world);
    expectFailed(world, "transient");
  });

  it("fails an unreadable input without touching any row", async () => {
    const world = fakeWorld();
    await runVideoJobSlice(
      { ...productJob(world), input: { video: { kind: "product" } } },
      world.deps,
    );
    expect(world.job.status).toBe("failed");
    expect(world.job.error).toBe(VIDEO_FAILURE_COPY.transient);
    expect(world.row.status).toBe("pending");
  });

  it("never lets provider text reach the job, the row or the client (H3)", async () => {
    const world = fakeWorld();
    world.adapter.submitResults.push({
      ok: false,
      reason: "refused",
      detail: "SECRET-PROVIDER-WORDS policy 7.3",
    });
    await slice(world);
    expect(JSON.stringify(world.job)).not.toContain("SECRET-PROVIDER-WORDS");
    expect(JSON.stringify(world.row)).not.toContain("SECRET-PROVIDER-WORDS");
    expect(world.errors.join("\n")).toContain("SECRET-PROVIDER-WORDS");
  });

  it("clears the paused flag when a job fails, so a poll never claims it", async () => {
    const world = fakeWorld();
    world.adapter.submitResults.push({
      ok: false,
      reason: "refused",
      detail: "x",
    });
    await slice(world);
    expect(world.job.result).toBeNull();
  });

  it("settles the row once when the poll route ends the job itself", async () => {
    const world = fakeWorld();
    await failVideoJobWith(productJob(world), "access", "revoked", world.deps);
    await failVideoJobWith(productJob(world), "access", "revoked", world.deps);
    expect(world.job.error).toBe(VIDEO_FAILURE_COPY.access);
    expect(world.row.error).toBe(VIDEO_FAILURE_COPY.access);
    expect(traces(world)).toHaveLength(1);
  });
});

describe("a late failure never overrides a success (round-1 M4)", () => {
  async function succeeded() {
    const world = fakeWorld();
    await toComposing(world);
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    return world;
  }

  it("keeps the job succeeded when the poll route fails it after the row settled", async () => {
    const world = await succeeded();
    await failVideoJobWith(productJob(world), "access", "revoked", world.deps);
    expect(world.job.status).toBe("succeeded");
    expect((world.job.result as VideoJobResult).videoId).toBe(VIDEO_ID);
    expect(world.row.status).toBe("succeeded");
    expect(traces(world)).toHaveLength(1);
  });

  it("repairs a job that died between settling the row and writing the job", async () => {
    const world = await succeeded();
    world.job.status = "running";
    world.job.result = { stage: "composing", attempts: 1, pollFailures: 0 };
    await failVideoJobWith(productJob(world), "timeout", "stalled", world.deps);
    expect(world.job.status).toBe("succeeded");
    expect(world.job.error).toBeNull();
  });

  it("writes the usage row with the settle and the trace before the job, so a slice that dies there leaves the cost report whole (round-2 L1)", async () => {
    const world = fakeWorld();
    await toComposing(world);
    const updateJob = world.deps.db.updateJob;
    world.deps.db.updateJob = async (id, patch) => {
      if (patch.status === "succeeded") throw new Error("slice killed");
      return updateJob(id, patch);
    };
    await slice(world);
    expect(world.row.status).toBe("succeeded");
    expect(world.usage).toHaveLength(1);
    expect(traces(world).map((t) => t.outcome)).toContain("succeeded");

    world.deps.db.updateJob = updateJob;
    world.job.status = "running";
    await slice(world);
    expect(world.job.status).toBe("succeeded");
    expect(world.usage).toHaveLength(1);
    expect(traces(world).filter((t) => t.outcome === "succeeded")).toHaveLength(
      1,
    );
  });

  it("brings a swept job back in line with a row that had succeeded", async () => {
    const world = await succeeded();
    world.deps.db.failAbandonedJobs = async () => {
      world.job.status = "failed";
      return [
        { id: JOB_ID, createdAt: new Date(T0), input: productJob(world).input },
      ];
    };
    await sweepAbandonedVideoJobs("ws", world.deps);
    expect(world.job.status).toBe("succeeded");
    expect(world.row.status).toBe("succeeded");
  });

  it("still fails the job when settling the row itself failed", async () => {
    const world = fakeWorld();
    world.deps.db.settleVideo = async () => {
      throw new Error("db down");
    };
    await failVideoJobWith(productJob(world), "transient", "x", world.deps);
    expect(world.job.status).toBe("failed");
    expect(world.job.error).toBe(VIDEO_FAILURE_COPY.transient);
  });
});

describe("sweepVideoGallery (round-1 M3)", () => {
  it("settles a pending row whose job is no longer in flight, in our words", async () => {
    const world = fakeWorld();
    world.job.status = "failed";
    expect(await sweepVideoGallery("ws", BRAND_ID, world.deps)).toBe(1);
    expect(world.row.status).toBe("failed");
    expect(world.row.error).toBe(VIDEO_FAILURE_COPY.transient);
    expect(traces(world)[0]?.outcome).toBe("transient");
  });

  it("leaves a row whose job is still running alone", async () => {
    const world = fakeWorld();
    world.job.status = "running";
    expect(await sweepVideoGallery("ws", BRAND_ID, world.deps)).toBe(0);
    expect(world.row.status).toBe("pending");
  });

  it("fails abandoned jobs first, so their rows are settled as a timeout", async () => {
    const world = fakeWorld();
    world.job.status = "running";
    world.deps.db.failAbandonedJobs = async () => {
      world.job.status = "failed";
      return [
        { id: JOB_ID, createdAt: new Date(T0), input: productJob(world).input },
      ];
    };
    world.clock.now = T0 + ABANDONED_VIDEO_MS + 1;
    expect(await sweepVideoGallery("ws", BRAND_ID, world.deps)).toBe(1);
    expect(world.row.error).toBe(VIDEO_FAILURE_COPY.timeout);
  });
});

describe("sweepAbandonedVideoJobs", () => {
  it("fails the silent jobs and frees their rows as a timeout", async () => {
    const world = fakeWorld();
    let silentBefore: Date | null = null;
    world.deps.db.failAbandonedJobs = async (_ws, before) => {
      silentBefore = before;
      return [
        {
          id: JOB_ID,
          createdAt: new Date(T0),
          input: productJob(world).input,
        },
      ];
    };
    world.clock.now = T0 + ABANDONED_VIDEO_MS + 1;
    expect(await sweepAbandonedVideoJobs("ws", world.deps)).toBe(1);
    expect(silentBefore).toEqual(new Date(T0 + 1));
    expect(world.row.status).toBe("failed");
    expect(world.row.error).toBe(VIDEO_FAILURE_COPY.timeout);
    expect(traces(world)[0]?.outcome).toBe("timeout");
  });

  it("is never shorter than the provider ceiling", () => {
    expect(ABANDONED_VIDEO_MS).toBeGreaterThan(VIDEO_LIMITS.providerCeilingMs);
  });
});

describe("fixture sanity", () => {
  it("uses a photo key pinned to the brand", () => {
    expect(IMAGE_KEY.startsWith(`design-images/${BRAND_ID}/`)).toBe(true);
  });
});

describe("the owner's end-card contact (Addendum F)", () => {
  it("hands the planner the owner's contact as typed", async () => {
    const world = fakeWorld();
    await slice(world, { endCardContact: "WhatsApp 0809 111 2222" });
    expect(world.planInputs).toHaveLength(1);
    expect(world.planInputs[0].endCardContact).toBe("WhatsApp 0809 111 2222");
    expect(world.adapter.submits).toHaveLength(1);
  });

  it("hands it no contact when the owner gave none, or the job predates the field", async () => {
    for (const video of [
      {},
      { endCardContact: null },
      { endCardContact: "" },
    ]) {
      const world = fakeWorld();
      await slice(world, video);
      expect(world.planInputs[0].endCardContact).toBeNull();
    }
  });

  it("refuses a contact that no longer fits one line, before any plan or submit", async () => {
    const world = fakeWorld();
    world.contactFits = (text) => text.length <= 10;
    await slice(world, { endCardContact: "WhatsApp 0809 111 2222" });
    expectFailed(world, "contact");
    expect(world.planInputs).toHaveLength(0);
    expect(world.adapter.submits).toHaveLength(0);
  });

  it("holds the contact to the contact line, not the CTA pill", async () => {
    const world = fakeWorld();
    world.fits = (text) => text.length <= 10;
    await slice(world, { endCardContact: "WhatsApp 0809 111 2222" });
    expect(world.planInputs).toHaveLength(1);
    expect(world.adapter.submits).toHaveLength(1);
  });

  it("refuses a stored contact that is not one, never printing it", async () => {
    const world = fakeWorld();
    await slice(world, { endCardContact: "Order on WhatsApp today" });
    expectFailed(world, "contact");
    expect(world.planInputs).toHaveLength(0);
  });
});

/* Owner-contact round 1, B11 and B12: the pill is the plan's CTA alone and
   the line under it is the owner's contact, verbatim, or nothing. Never the
   brand's website, never a contact from the brief. */
describe("the end card's second line", () => {
  const TYPED = "Call/WhatsApp  +234 (0)809-111-2222";

  it("is the owner's contact exactly as typed, ends trimmed", async () => {
    const world = fakeWorld();
    await toComposing(world, { endCardContact: `  ${TYPED} ` });
    await slice(world, { endCardContact: `  ${TYPED} ` });
    const overlay = world.composer?.lastOverlay;
    expect(overlay?.endCardContact).toBe(TYPED);
    expect(overlay?.plan.cta).not.toContain("0809");
    expect(overlay?.plan.cta).not.toContain(" · ");
  });

  it.each([
    ["no field", {}],
    ["null", { endCardContact: null }],
    ["empty", { endCardContact: "" }],
    ["blank", { endCardContact: "  \u00a0 " }],
  ])("is absent when the owner gave none (%s)", async (_why, video) => {
    const world = fakeWorld();
    await toComposing(world, video);
    await slice(world, video);
    expect(world.composer?.calls).toContain("overlay");
    expect(world.composer?.lastOverlay?.endCardContact).toBeNull();
  });

  it("never falls back to the brand's website or the brief's number", async () => {
    const world = fakeWorld();
    await toComposing(world);
    await slice(world);
    const overlay = world.composer?.lastOverlay;
    expect(overlay?.context.brandSummary.websiteUrl).toBe(
      "https://www.zoborepublic.ng",
    );
    expect(overlay?.context.briefText).toContain("0803 555 0142");
    expect(overlay?.endCardContact).toBeNull();
  });
});

/* Integration round 1 L2: with no provider able to film the clip, the
   plan's model call was spent first. */
describe("no provider for this clip", () => {
  it("fails as ours before the plan is asked for", async () => {
    const world = fakeWorld();
    world.deps.adapters = () => [];
    await slice(world);
    expectFailed(world, "transient");
    expect(world.planInputs).toHaveLength(0);
  });
});

/* Integration round 1 M4: the app's own submit never wrote the clip
   ledger, so a live clip on next start was unledgered by construction. */
describe("the clip ledger", () => {
  function ledgered(world: FakeWorld, full = false) {
    const calls: string[] = [];
    const reserved: unknown[] = [];
    world.deps.clipLedger = {
      reserve(details) {
        calls.push(`reserve after ${world.adapter.submits.length} submits`);
        reserved.push(details);
        return full
          ? { ok: false, used: 25, budget: 25 }
          : { ok: true, id: "line-1" };
      },
      settle(id, operationId) {
        calls.push(`settle ${id} ${operationId}`);
      },
    };
    return { calls, reserved };
  }

  it("reserves each submit before it is sent and settles it with its operation", async () => {
    const world = fakeWorld();
    const { calls, reserved } = ledgered(world);
    await slice(world);
    expect(calls).toEqual([
      "reserve after 0 submits",
      "settle line-1 operations/abc",
    ]);
    expect(reserved[0]).toMatchObject({
      provider: world.adapter.id,
      model: world.adapter.model,
      aspect: "9:16",
      seconds: 8,
      purpose: `app job ${JOB_ID}`,
    });
  });

  it("sends nothing past the budget and fails as ours", async () => {
    const world = fakeWorld();
    ledgered(world, true);
    await slice(world);
    expect(world.adapter.submits).toHaveLength(0);
    expectFailed(world, "transient");
  });

  it("keeps a submitted clip going when the settle line cannot be written", async () => {
    const world = fakeWorld();
    ledgered(world);
    const ledger = world.deps.clipLedger;
    if (!ledger) throw new Error("no ledger");
    ledger.settle = () => {
      throw new Error("lock timeout");
    };
    await slice(world);
    expect(checkpointOf(world).stage).toBe("submitted");
    expect(world.errors.some((e) => e.includes("clip ledger settle"))).toBe(
      true,
    );
  });
});
