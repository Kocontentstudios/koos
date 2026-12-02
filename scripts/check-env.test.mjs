// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { binaryPath } from "../src/lib/video/compose/binaries.mjs";

/**
 * The preflight's video gate (rubric H15): a deploy without a runnable
 * ffmpeg or ffprobe fails before `next build`, naming the binary and the
 * fix. Run as a child from an empty directory so no .env and no live
 * integration is touched; every other check is skipped by its own flag.
 */

const SCRIPT = path.resolve("scripts/check-env.mjs");
const OFFLINE = {
  SKIP_DB_CHECK: "1",
  SKIP_AI_CHECK: "1",
  SKIP_R2_CHECK: "1",
  SKIP_PUBLIC_ENV_CHECK: "1",
};

let cwd;
beforeAll(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "koos-preflight-"));
});
afterAll(async () => {
  await rm(cwd, { recursive: true, force: true });
});

function preflight(env) {
  const { PATH, HOME } = process.env;
  return spawnSync(process.execPath, [SCRIPT], {
    cwd,
    env: { PATH, HOME, ...OFFLINE, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
}

const installed = {
  FFMPEG_BIN: binaryPath("ffmpeg"),
  FFPROBE_BIN: binaryPath("ffprobe"),
};

describe("check-env video binaries", () => {
  it("passes when both binaries run", () => {
    const run = preflight(installed);
    expect(run.stdout).toMatch(/Video: ffmpeg version/);
    expect(run.stdout).toMatch(/Video: ffprobe version/);
    expect(run.status).toBe(0);
  });

  it("fails the deploy when ffmpeg is missing, naming the fix", () => {
    const run = preflight({ ...installed, FFMPEG_BIN: "/nowhere/ffmpeg" });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/ffmpeg is not at \/nowhere\/ffmpeg/);
    expect(run.stdout).toMatch(/FFMPEG_BIN/);
    expect(run.stdout).toMatch(/blocking deploy: video/);
  });

  it("fails the deploy when ffprobe is a file that does not run", () => {
    const run = preflight({ ...installed, FFPROBE_BIN: SCRIPT });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/Video: .* did not run/);
  });

  /* The default path is joined from the app root, so an install whose
     node_modules lacks the binaries fails without any override set. */
  it("fails from a root that has no node_modules", () => {
    const run = preflight({});
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(
      /ffmpeg is not at .*node_modules\/ffmpeg-static/,
    );
  });

  it("can be skipped for an offline CI step", () => {
    const run = preflight({ SKIP_VIDEO_CHECK: "1" });
    expect(run.stdout).toMatch(/Video binary check skipped/);
    expect(run.status).toBe(0);
  });
});
