// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { CLIP_BUDGET } from "./ledger";

/* A refused run must not spend a budget line (round 2, L4). The probe runs
   for real, against a temp ledger, with a fake key and fetch replaced by a
   throw, so no path here can reach a provider. */

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const PROBE = fileURLToPath(new URL("./probe.mts", import.meta.url));
const BLOCK_FETCH =
  "data:text/javascript,globalThis.fetch=()=>{throw new Error('network blocked by probe.test')}";

let dir: string;
let photo: string;
let clearPhoto: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "probe-test-"));
  photo = join(dir, "photo.png");
  writeFileSync(
    photo,
    await sharp({
      create: { width: 64, height: 64, channels: 3, background: "#c33" },
    })
      .png()
      .toBuffer(),
  );
  clearPhoto = join(dir, "clear.png");
  writeFileSync(
    clearPhoto,
    await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer(),
  );
});

function probe(ledger: string, args: string[]) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "--import", BLOCK_FETCH, PROBE, ...args],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        VIDEO_CLIP_LEDGER: ledger,
        AI_VIDEO_PROVIDERS: "google",
        GOOGLE_GENERATIVE_AI_API_KEY: "fake-key-for-probe-test",
      },
    },
  );
}

describe("probe refusals", () => {
  it.each([
    [
      "a missing photo",
      () => ["--submit", join(dir, "nope.jpg")],
      /Cannot read/,
    ],
    [
      "an SVG photo",
      () => {
        const svg = join(dir, "logo.jpg");
        writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
        return ["--submit", svg];
      },
      /is svg/,
    ],
    [
      "a fully transparent photo",
      () => ["--submit", clearPhoto],
      /would not be sent/,
    ],
    [
      "seconds the model does not take",
      () => ["--submit", photo, "--seconds", "7"],
      /--seconds must be one of/,
    ],
    ["a 1:1 aspect", () => ["--submit", photo, "--aspect", "1:1"], /--aspect/],
  ])("refuses %s before writing to the ledger", (_, args, message) => {
    const ledger = join(mkdtempSync(join(dir, "l-")), "ledger.jsonl");
    const run = probe(ledger, args());
    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).toMatch(message);
    expect(existsSync(ledger)).toBe(false);
  });

  it("refuses at the budget, under the lock, without a line or a request", () => {
    const ledger = join(mkdtempSync(join(dir, "l-")), "ledger.jsonl");
    const full = `${'{"type":"reserve","id":"x"}\n'.repeat(CLIP_BUDGET)}`;
    writeFileSync(ledger, full);
    const run = probe(ledger, ["--submit", photo]);
    expect(run.status, run.stderr).toBe(2);
    expect(run.stderr).toMatch(`${CLIP_BUDGET} of ${CLIP_BUDGET} clips used`);
    expect(readFileSync(ledger, "utf8")).toBe(full);
    expect(run.stderr).not.toMatch(/network blocked/);
  });
});
