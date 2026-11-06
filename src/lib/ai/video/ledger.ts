import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

/** Oluwaseyi's cap on live paid clips for all of PR 2 (rubric "Clip
 *  budget"): builders, critics and evals share it. */
export const CLIP_BUDGET = 25;
export const CLIP_LEDGER_PATH = "/tmp/feat-video/clip-ledger.jsonl";

/** Where the ledger is for this process: VIDEO_CLIP_LEDGER when set, so a
 *  run can keep it somewhere a session restart does not wipe (/tmp is), and
 *  every reader and writer, the app's own submit included, agree on it
 *  (integration round 1 M4). */
export function clipLedgerPath(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.VIDEO_CLIP_LEDGER?.trim() || CLIP_LEDGER_PATH;
}

/**
 * The ledger is append-only, because several agents write it at once: a
 * rewrite of the file (read, change a line, rename) drops whatever another
 * process appended in between, and a dropped line is a billed clip the
 * budget never sees. Each clip is a `reserve` line written before its
 * submit; the operation id arrives later as a separate `settle` line.
 */
export interface ClipReservation {
  type: "reserve";
  id: string;
  at: string;
  agent: string;
  provider: string;
  model: string;
  aspect: string;
  seconds: number;
  purpose: string;
}

export interface ClipSettlement {
  type: "settle";
  id: string;
  at: string;
  operationId: string;
}

/** Written by a reserver that found itself past the budget. */
export interface ClipVoid {
  type: "void";
  id: string;
  at: string;
}

export type ClipDetails = Omit<ClipReservation, "type" | "id">;

export interface LedgerClip extends ClipDetails {
  id: string | null;
  /** Null until settled, and for ever when the submit sent no operation
   *  back: a timed-out submit may still have started a billed clip. */
  operationId: string | null;
}

export interface LedgerOptions {
  path?: string;
  budget?: number;
  /** How long to wait for another writer's lock before giving up. */
  lockWaitMs?: number;
}

export type ReserveResult =
  | { ok: true; reservation: ClipReservation; used: number }
  | { ok: false; used: number };

export class LedgerLockTimeoutError extends Error {
  constructor(lockPath: string, waitedMs: number) {
    super(`Clip ledger lock ${lockPath} still held after ${waitedMs} ms`);
    this.name = "LedgerLockTimeoutError";
  }
}

const DEFAULT_LOCK_WAIT_MS = 10_000;
/* A lock file with no pid yet is a writer between its create and its write,
   a window of microseconds; one that old is a writer that died there. */
const EMPTY_LOCK_STALE_MS = 30_000;

interface LedgerRecord {
  type?: unknown;
  id?: unknown;
  operationId?: unknown;
}

function parseLine(line: string): LedgerRecord | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed && typeof parsed === "object"
      ? (parsed as LedgerRecord)
      : null;
  } catch {
    return null;
  }
}

function ledgerLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim());
}

/** Every line that may be a billed clip. Settle and void lines are not
 *  clips; anything else, including a legacy line with no type or a line
 *  that does not parse, is counted, because overcounting only stops a
 *  submit early and undercounting spends money nobody agreed to. */
function clipLines(lines: string[]): { id: string | null; index: number }[] {
  const records = lines.map(parseLine);
  const voided = new Set(
    records
      .filter((r) => r?.type === "void" && typeof r.id === "string")
      .map((r) => r?.id as string),
  );
  const clips: { id: string | null; index: number }[] = [];
  records.forEach((record, index) => {
    if (record?.type === "settle" || record?.type === "void") return;
    const id = typeof record?.id === "string" ? record.id : null;
    if (id && voided.has(id)) return;
    clips.push({ id, index });
  });
  return clips;
}

export function countLedgerClips(path = clipLedgerPath()): number {
  return clipLines(ledgerLines(path)).length;
}

export function clipsLeft(
  path = clipLedgerPath(),
  budget = CLIP_BUDGET,
): number {
  return Math.max(0, budget - countLedgerClips(path));
}

/** Each clip once, with its operation id when a settle line names it. */
export function readLedgerClips(path = clipLedgerPath()): LedgerClip[] {
  const lines = ledgerLines(path);
  const settled = new Map<string, string>();
  for (const record of lines.map(parseLine)) {
    if (
      record?.type === "settle" &&
      typeof record.id === "string" &&
      typeof record.operationId === "string"
    ) {
      settled.set(record.id, record.operationId);
    }
  }
  return clipLines(lines).map(({ id, index }) => {
    const { type: _, ...rest } = (parseLine(lines[index]) ?? {}) as Partial<
      ClipReservation & { operationId: string | null }
    >;
    return {
      ...(rest as ClipDetails),
      id,
      operationId: (id && settled.get(id)) || rest.operationId || null,
    };
  });
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readLockOwner(lockPath: string): number | null {
  try {
    const pid = Number.parseInt(readFileSync(lockPath, "utf8"), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function lockIsStale(lockPath: string): boolean {
  const owner = readLockOwner(lockPath);
  if (owner !== null) return !isAlive(owner);
  try {
    return Date.now() - statSync(lockPath).mtimeMs > EMPTY_LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/* The stale lock is renamed aside, not unlinked, so a breaker that raced
   another breaker can tell from the content whether it took the dead lock
   or a live one, and hand a live one back. If even that loses a race, two
   writers may hold the lock at once; appendReservation's position check
   still keeps the count within budget. */
function breakStaleLock(lockPath: string): void {
  if (!lockIsStale(lockPath)) return;
  const aside = `${lockPath}.stale.${process.pid}.${randomUUID()}`;
  try {
    renameSync(lockPath, aside);
  } catch {
    return;
  }
  if (!lockIsStale(aside)) {
    try {
      linkSync(aside, lockPath);
    } catch {
      // A fresh lock is already back in place.
    }
  }
  rmSync(aside, { force: true });
}

function tryLock(lockPath: string): boolean {
  let fd: number;
  try {
    fd = openSync(lockPath, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(fd, `${process.pid}\n`);
  } finally {
    closeSync(fd);
  }
  return true;
}

/** An O_EXCL lock file holding the owner's pid. A lock whose owner has
 *  died (kill, OOM, Ctrl-C while holding it) is broken, so a crashed agent
 *  never blocks the budget for everyone else. */
export function withLedgerLock<T>(
  fn: () => T,
  { path = clipLedgerPath(), lockWaitMs = DEFAULT_LOCK_WAIT_MS } = {},
): T {
  mkdirSync(dirname(path), { recursive: true });
  const lockPath = `${path}.lock`;
  const started = Date.now();
  let backoffMs = 1;
  while (!tryLock(lockPath)) {
    breakStaleLock(lockPath);
    const waited = Date.now() - started;
    if (waited >= lockWaitMs) {
      throw new LedgerLockTimeoutError(lockPath, waited);
    }
    sleepSync(backoffMs + Math.random() * backoffMs);
    backoffMs = Math.min(backoffMs * 2, 50);
  }
  try {
    return fn();
  } finally {
    // Never unlink a lock a breaker has already handed to someone else.
    if (readLockOwner(lockPath) === process.pid) {
      rmSync(lockPath, { force: true });
    }
  }
}

/* One write() with O_APPEND: on a local file it lands whole, after every
   line before it, whatever other processes append at the same moment. */
function appendRecord(
  record: ClipReservation | ClipSettlement | ClipVoid,
  path: string,
): void {
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

/**
 * The budget check and the append, without the lock. The file's own order
 * decides who got the last slot: the line is appended, then the ledger is
 * re-read, and a reservation that landed past the budget is voided. So the
 * budget holds even if a broken stale lock ever let two writers in at once.
 * Exported for the lock-free race test; callers use reserveClip.
 */
export function appendReservation(
  details: ClipDetails,
  path: string,
  budget: number,
): ReserveResult {
  const before = countLedgerClips(path);
  if (before >= budget) return { ok: false, used: before };
  const reservation: ClipReservation = {
    type: "reserve",
    id: randomUUID(),
    ...details,
  };
  appendRecord(reservation, path);
  const clips = clipLines(ledgerLines(path));
  const position = clips.findIndex((c) => c.id === reservation.id) + 1;
  if (position === 0 || position > budget) {
    appendRecord(
      { type: "void", id: reservation.id, at: new Date().toISOString() },
      path,
    );
    return { ok: false, used: countLedgerClips(path) };
  }
  return { ok: true, reservation, used: clips.length };
}

/**
 * Checks the budget and writes the reservation under one lock, before the
 * submit leaves the process: a kill, OOM or Ctrl-C while the submit is in
 * flight would otherwise leave a billed clip the budget never saw. The
 * reservation counts as a clip from the moment it is written, and is never
 * released: a submit that was sent may have been billed.
 */
export function reserveClip(
  details: ClipDetails,
  {
    path = clipLedgerPath(),
    budget = CLIP_BUDGET,
    lockWaitMs,
  }: LedgerOptions = {},
): ReserveResult {
  return withLedgerLock(() => appendReservation(details, path, budget), {
    path,
    lockWaitMs,
  });
}

/** Appends the operation id for a reservation. Nothing is rewritten, so a
 *  settle can never lose another agent's line. */
export function settleClip(
  reservation: Pick<ClipReservation, "id">,
  operationId: string,
  { path = clipLedgerPath(), lockWaitMs }: LedgerOptions = {},
): void {
  withLedgerLock(
    () =>
      appendRecord(
        {
          type: "settle",
          id: reservation.id,
          at: new Date().toISOString(),
          operationId,
        },
        path,
      ),
    { path, lockWaitMs },
  );
}
