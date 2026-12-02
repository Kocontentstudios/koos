/**
 * One writer in the clip-ledger race tests (ledger.test.ts). Waits for the
 * go file so every writer starts at once, then:
 *   cycle <n>   reserves and settles n clips under an unbounded budget
 *   drain       reserves until the budget refuses
 *   drain-unlocked  the same with no lock, so only the position check
 *               stands between the writers and the budget
 *   die         takes the lock and exits while holding it, as a kill would
 * Prints {"reserved": <count>} on stdout. Exits 3 if its parent dies and 4
 * if the go file never comes, so an aborted run leaves no writer behind.
 *
 * Usage: node --import tsx ledger-race-child.mts <ledger> <go-file> <mode>
 *        [<n> | <budget>]
 */
import { existsSync } from "node:fs";
import {
  appendReservation,
  reserveClip,
  settleClip,
  withLedgerLock,
} from "./ledger";

const GO_FILE_WAIT_MS = 20_000;

const [path, goFile, mode, amount] = process.argv.slice(2);
const wait = new Int32Array(new SharedArrayBuffer(4));
/* A test run cut short (a vitest timeout, a killed worker) never writes the
   go file. Without these exits the writer spun here forever and outlived the
   suite. A reparented child means the test process is gone. */
const parentAtStart = process.ppid;
const giveUpAt = Date.now() + GO_FILE_WAIT_MS;
while (!existsSync(goFile)) {
  if (process.ppid !== parentAtStart) process.exit(3);
  if (Date.now() > giveUpAt) process.exit(4);
  Atomics.wait(wait, 0, 0, 2);
}

const details = {
  at: new Date().toISOString(),
  agent: `race-${process.pid}`,
  provider: "google",
  model: "gemini-omni-1.1-flash",
  aspect: "9:16",
  seconds: 8,
  purpose: "ledger race test",
};

let reserved = 0;
if (mode === "cycle") {
  for (let i = 0; i < Number(amount); i++) {
    const result = reserveClip(details, {
      path,
      budget: Number.MAX_SAFE_INTEGER,
    });
    if (!result.ok) throw new Error("unbounded budget refused a clip");
    reserved += 1;
    settleClip(result.reservation, `op-${process.pid}-${i}`, { path });
  }
} else if (mode === "drain") {
  while (reserveClip(details, { path, budget: Number(amount) }).ok) {
    reserved += 1;
  }
} else if (mode === "drain-unlocked") {
  while (appendReservation(details, path, Number(amount)).ok) {
    reserved += 1;
  }
} else if (mode === "die") {
  withLedgerLock(() => process.exit(0), { path });
}
process.stdout.write(`${JSON.stringify({ reserved })}\n`);
