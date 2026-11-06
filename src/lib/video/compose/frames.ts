import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { ComposeError, runBinary } from "./run";

/* Wide enough for a vision judge to read a label, small enough that eight
   stills stay well under a model request's image budget. */
const FRAME_LONG_SIDE = 768;

/**
 * Stills of the provider's clip at the given times, as JPEG bytes in the
 * order asked, for the product fidelity check (rubric H7). Seeks before the
 * input (-ss first) so each still costs one decode near its time, not a
 * decode of the clip up to it.
 */
export async function extractFrames(
  clipPath: string,
  timesS: readonly number[],
  workDir: string,
): Promise<Uint8Array[]> {
  const stills: Uint8Array[] = [];
  for (const [i, atS] of timesS.entries()) {
    if (!Number.isFinite(atS) || atS < 0)
      throw new ComposeError(`cannot sample a frame at ${atS}s`);
    const out = join(workDir, `fidelity-${i}.jpg`);
    /* A still left by an earlier call in the same work dir would otherwise
       stand in for one ffmpeg did not write. */
    await rm(out, { force: true });
    await runBinary("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      atS.toFixed(3),
      "-i",
      clipPath,
      "-frames:v",
      "1",
      "-vf",
      `scale='if(gt(iw,ih),${FRAME_LONG_SIDE},-2)':'if(gt(iw,ih),-2,${FRAME_LONG_SIDE})'`,
      "-q:v",
      "3",
      "-update",
      "1",
      out,
    ]);
    const bytes = await readFile(out).catch(() => null);
    /* ffmpeg exits 0 and writes nothing when the seek lands past the last
       frame; a missing still must not read as "the product is fine". */
    if (!bytes || bytes.byteLength === 0)
      throw new ComposeError(`no frame at ${atS}s in the clip`);
    stills.push(new Uint8Array(bytes));
  }
  return stills;
}
