import { spawn } from "node:child_process";
import { runnableBinary, type VideoBinary } from "./binaries.mjs";

/** ffmpeg, ffprobe or our own check of their output failed. The message is
 *  for the log (it carries ffmpeg's stderr); the job maps it to
 *  VIDEO_FAILURE_COPY.compose and never sends it to the client. */
export class ComposeError extends Error {
  readonly code = "compose" as const;
  constructor(
    message: string,
    readonly detail: string = "",
  ) {
    super(message);
    this.name = "ComposeError";
  }
}

/* An 8s 1080x1920 compose takes about 4s of CPU here; the margin is for a
   cold, shared function, not for a pathological input. */
export const DEFAULT_RUN_LIMIT_MS = 120_000;

/* ffmpeg prints a progress line per second of output; only the end says
   why it stopped. */
const STDERR_TAIL_CHARS = 4_000;

export interface RunResult {
  stdout: string;
  stderr: string;
  ms: number;
}

export async function runBinary(
  name: VideoBinary,
  args: readonly string[],
  { limitMs = DEFAULT_RUN_LIMIT_MS }: { limitMs?: number } = {},
): Promise<RunResult> {
  const path = await runnableBinary(name);
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn(path, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_CHARS);
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new ComposeError(
          `${name} ran past ${Math.round(limitMs / 1000)}s and was stopped`,
          stderr,
        ),
      );
    }, limitMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new ComposeError(`${name} could not start: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const ms = Math.round(performance.now() - started);
      if (code === 0) {
        resolve({ stdout: Buffer.concat(out).toString("utf8"), stderr, ms });
        return;
      }
      reject(
        new ComposeError(
          `${name} exited with ${signal ?? code}: ${lastLine(stderr)}`,
          stderr,
        ),
      );
    });
  });
}

function lastLine(text: string): string {
  const lines = text.trim().split("\n");
  return lines[lines.length - 1] ?? "";
}
