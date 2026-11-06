// @vitest-environment node
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  CLIP_BUDGET,
  CLIP_LEDGER_PATH,
  clipLedgerPath,
  clipsLeft,
  countLedgerClips,
  LedgerLockTimeoutError,
  readLedgerClips,
  reserveClip,
  settleClip,
} from "./ledger";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const RACE_CHILD = fileURLToPath(
  new URL("./ledger-race-child.mts", import.meta.url),
);

function tempLedger(): string {
  return join(
    mkdtempSync(join(tmpdir(), "clip-ledger-")),
    "sub",
    "ledger.jsonl",
  );
}

const DETAILS = {
  at: "2026-11-03T10:00:00.000Z",
  agent: "test",
  provider: "google",
  model: "gemini-omni-1.1-flash",
  aspect: "9:16",
  seconds: 8,
  purpose: "unit test",
};

function records(path: string): Record<string, unknown>[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
}

type RaceMode = "cycle" | "drain" | "drain-unlocked" | "die";

const spawnedWriters = new Set<ChildProcess>();

function spawnWriter(args: string[]): ChildProcess {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", RACE_CHILD, ...args],
    {
      cwd: REPO_ROOT,
    },
  );
  spawnedWriters.add(child);
  child.on("exit", () => spawnedWriters.delete(child));
  return child;
}

function killWriters(): void {
  for (const child of spawnedWriters) child.kill("SIGKILL");
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilDead(
  pids: number[],
  withinMs: number,
): Promise<number[]> {
  const until = Date.now() + withinMs;
  let alive = pids.filter(isAlive);
  while (alive.length > 0 && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 50));
    alive = alive.filter(isAlive);
  }
  return alive;
}

interface RaceOptions {
  /** Writers that have not all exited by then are killed and the race fails. */
  timeoutMs?: number;
  /** When the go file is written; null never writes it, as an aborted run. */
  releaseAfterMs?: number | null;
  onSpawn?: (pids: number[]) => void;
}

/** Real processes, released together by a go file, so their writes contend
 *  for the ledger the way agents' writes do. Resolves to each writer's
 *  count of clips reserved. */
async function race(
  path: string,
  writers: number,
  mode: RaceMode,
  amount = 0,
  { timeoutMs = 45_000, releaseAfterMs = 1_500, onSpawn }: RaceOptions = {},
): Promise<number[]> {
  const goFile = `${path}.go`;
  mkdirSync(dirname(path), { recursive: true });
  const children = Array.from({ length: writers }, () =>
    spawnWriter([path, goFile, mode, String(amount)]),
  );
  onSpawn?.(children.map((c) => c.pid as number));
  const runs = children.map(
    (child) =>
      new Promise<number>((resolve, reject) => {
        let out = "";
        let err = "";
        child.stdout?.on("data", (d) => {
          out += d;
        });
        child.stderr?.on("data", (d) => {
          err += d;
        });
        child.on("error", reject);
        child.on("close", (code, signal) => {
          if (code !== 0)
            reject(new Error(`writer exited ${code ?? signal}: ${err}`));
          else resolve(out ? JSON.parse(out).reserved : 0);
        });
      }),
  );
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      for (const child of children) child.kill("SIGKILL");
      reject(new Error(`race timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  // Long enough for every child to load tsx and sit waiting on the go file.
  if (releaseAfterMs !== null) {
    setTimeout(() => writeFileSync(goFile, ""), releaseAfterMs);
  }
  try {
    return await Promise.race([Promise.all(runs), timedOut]);
  } finally {
    clearTimeout(timer);
    for (const run of runs) run.catch(() => {});
  }
}

function deadPid(): number {
  return spawnSync(process.execPath, ["-e", "0"]).pid as number;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("clip ledger", () => {
  it("counts a missing ledger as empty", () => {
    const path = tempLedger();
    expect(countLedgerClips(path)).toBe(0);
    expect(clipsLeft(path)).toBe(CLIP_BUDGET);
  });

  it("reserves before the submit and settles by appending, never rewriting", () => {
    const path = tempLedger();
    const first = reserveClip(DETAILS, { path });
    const second = reserveClip({ ...DETAILS, agent: "other" }, { path });
    if (!first.ok || !second.ok) throw new Error("budget refused");
    expect(countLedgerClips(path)).toBe(2);
    const before = readFileSync(path, "utf8");

    settleClip(first.reservation, "v1_first", { path });
    expect(readFileSync(path, "utf8").startsWith(before)).toBe(true);
    expect(records(path).map((r) => r.type)).toEqual([
      "reserve",
      "reserve",
      "settle",
    ]);
    expect(countLedgerClips(path)).toBe(2);
    expect(readLedgerClips(path).map((c) => [c.agent, c.operationId])).toEqual([
      ["test", "v1_first"],
      ["other", null],
    ]);
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it("refuses at the budget without writing a line", () => {
    const path = tempLedger();
    for (let i = 0; i < 3; i++) {
      expect(reserveClip(DETAILS, { path, budget: 3 }).ok).toBe(true);
    }
    const full = readFileSync(path, "utf8");
    expect(reserveClip(DETAILS, { path, budget: 3 })).toEqual({
      ok: false,
      used: 3,
    });
    expect(readFileSync(path, "utf8")).toBe(full);
    expect(clipsLeft(path, 3)).toBe(0);
  });

  it("counts legacy, unparseable and untyped lines as clips, and blanks as nothing", () => {
    const path = tempLedger();
    reserveClip(DETAILS, { path });
    appendFileSync(
      path,
      `${JSON.stringify({ ...DETAILS, operationId: "legacy" })}\n\n{"half\n{}\n`,
    );
    expect(countLedgerClips(path)).toBe(4);
    expect(readLedgerClips(path)[1].operationId).toBe("legacy");
  });

  it("does not count a voided reservation", () => {
    const path = tempLedger();
    const kept = reserveClip(DETAILS, { path });
    if (!kept.ok) throw new Error("budget refused");
    appendFileSync(
      path,
      `${JSON.stringify({ type: "reserve", id: "lost", ...DETAILS })}\n${JSON.stringify({ type: "void", id: "lost", at: DETAILS.at })}\n`,
    );
    expect(countLedgerClips(path)).toBe(1);
    expect(readLedgerClips(path).map((c) => c.id)).toEqual([
      kept.reservation.id,
    ]);
  });

  describe("lock", () => {
    it("breaks a lock whose owner is dead", () => {
      const path = tempLedger();
      reserveClip(DETAILS, { path });
      writeFileSync(`${path}.lock`, `${deadPid()}\n`);
      expect(reserveClip(DETAILS, { path, lockWaitMs: 2_000 }).ok).toBe(true);
      expect(existsSync(`${path}.lock`)).toBe(false);
    });

    it("breaks an empty lock only once it is old", () => {
      const path = tempLedger();
      reserveClip(DETAILS, { path });
      writeFileSync(`${path}.lock`, "");
      expect(() => reserveClip(DETAILS, { path, lockWaitMs: 50 })).toThrow(
        LedgerLockTimeoutError,
      );
      const old = new Date(Date.now() - 60_000);
      utimesSync(`${path}.lock`, old, old);
      expect(reserveClip(DETAILS, { path, lockWaitMs: 2_000 }).ok).toBe(true);
    });

    it("waits on a live owner and gives up without touching its lock or the ledger", () => {
      const path = tempLedger();
      reserveClip(DETAILS, { path });
      const before = readFileSync(path, "utf8");
      writeFileSync(`${path}.lock`, `${process.ppid}\n`);
      expect(() => reserveClip(DETAILS, { path, lockWaitMs: 100 })).toThrow(
        LedgerLockTimeoutError,
      );
      expect(() =>
        settleClip({ id: "x" }, "op", { path, lockWaitMs: 100 }),
      ).toThrow(LedgerLockTimeoutError);
      expect(readFileSync(`${path}.lock`, "utf8")).toBe(`${process.ppid}\n`);
      expect(readFileSync(path, "utf8")).toBe(before);
    });
  });

  describe("under real multi-process contention", () => {
    it("keeps every line from four writers reserving and settling at once", async () => {
      const path = tempLedger();
      const perWriter = 150;
      expect(await race(path, 4, "cycle", perWriter)).toEqual(
        Array(4).fill(perWriter),
      );

      const all = records(path);
      const reserves = all.filter((r) => r.type === "reserve");
      const settles = all.filter((r) => r.type === "settle");
      expect(all).toHaveLength(4 * perWriter * 2);
      expect(new Set(reserves.map((r) => r.id)).size).toBe(4 * perWriter);
      expect(new Set(settles.map((s) => s.id))).toEqual(
        new Set(reserves.map((r) => r.id)),
      );
      expect(countLedgerClips(path)).toBe(4 * perWriter);
      expect(readLedgerClips(path).every((c) => c.operationId)).toBe(true);
    }, 60_000);

    it("lets exactly the budget through when four writers drain at once", async () => {
      const path = tempLedger();
      const reserved = await race(path, 4, "drain", 25);
      expect(sum(reserved)).toBe(25);
      expect(countLedgerClips(path)).toBe(25);
    }, 60_000);

    it("holds the budget on the file's order alone if the lock is bypassed", async () => {
      const path = tempLedger();
      const reserved = await race(path, 4, "drain-unlocked", 25);
      const kept = countLedgerClips(path);
      expect(kept).toBeLessThanOrEqual(25);
      expect(sum(reserved)).toBe(kept);
    }, 60_000);

    it("recovers from a writer killed while it held the lock", async () => {
      const path = tempLedger();
      await race(path, 1, "die");
      expect(readFileSync(`${path}.lock`, "utf8")).toMatch(/^\d+\n$/);
      expect(reserveClip(DETAILS, { path, lockWaitMs: 2_000 }).ok).toBe(true);
    }, 30_000);

    afterEach(killWriters);

    it("kills every writer when a race times out before the go file", async () => {
      const path = tempLedger();
      let pids: number[] = [];
      await expect(
        race(path, 3, "cycle", 1, {
          timeoutMs: 3_000,
          releaseAfterMs: null,
          onSpawn: (spawned) => {
            pids = spawned;
          },
        }),
      ).rejects.toThrow(/timed out/);
      expect(pids).toHaveLength(3);
      expect(await waitUntilDead(pids, 5_000)).toEqual([]);
    }, 15_000);

    it("a writer exits on its own when the test process that spawned it dies", async () => {
      const path = tempLedger();
      mkdirSync(dirname(path), { recursive: true });
      /* Stands in for a vitest worker killed mid-race: no afterEach runs,
         so only the writer's own parent check can end it. */
      const standIn = spawn(
        process.execPath,
        [
          "-e",
          `const { spawn } = require("node:child_process");
           const c = spawn(process.execPath, ["--import", "tsx", ${JSON.stringify(RACE_CHILD)}, ${JSON.stringify(path)}, ${JSON.stringify(`${path}.go`)}, "cycle", "1"], { cwd: ${JSON.stringify(REPO_ROOT)}, stdio: "ignore" });
           console.log(c.pid);
           setInterval(() => {}, 1000);`,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const writerPid = await new Promise<number>((resolve) =>
        standIn.stdout.once("data", (d) => resolve(Number(String(d).trim()))),
      );
      try {
        // Let it load tsx and reach the go-file wait before its parent goes.
        await new Promise((r) => setTimeout(r, 2_000));
        expect(isAlive(writerPid)).toBe(true);
        standIn.kill("SIGKILL");
        expect(await waitUntilDead([writerPid], 5_000)).toEqual([]);
      } finally {
        standIn.kill("SIGKILL");
        if (isAlive(writerPid)) process.kill(writerPid, "SIGKILL");
      }
    }, 20_000);
  });

  afterAll(() => {
    const leaked = [...spawnedWriters].map((c) => c.pid);
    killWriters();
    expect(leaked, "race writers outlived the suite").toEqual([]);
  });
});

/* Integration round 1 M4: the path was hardcoded under /tmp, which a
   session restart wipes, and only the probe read VIDEO_CLIP_LEDGER. */
describe("clipLedgerPath", () => {
  it("is VIDEO_CLIP_LEDGER when set, the contract's default otherwise", () => {
    expect(
      clipLedgerPath({ VIDEO_CLIP_LEDGER: "/keep/clip-ledger.jsonl" }),
    ).toBe("/keep/clip-ledger.jsonl");
    expect(clipLedgerPath({ VIDEO_CLIP_LEDGER: "  " })).toBe(CLIP_LEDGER_PATH);
    expect(clipLedgerPath({})).toBe(CLIP_LEDGER_PATH);
  });
});
