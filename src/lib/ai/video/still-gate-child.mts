/**
 * Prepares each photo through both still paths (normaliseStillImage for
 * Omni and Veo, fitReferenceImage for Sora) in a process of its own: a panic
 * in a decoder is SIGABRT, which no try/catch contains and which would take
 * the vitest worker down with it. Spawned by still-in-child.ts under tsx.
 *
 * Usage: node --import tsx still-gate-child.mts <dir>. <dir> holds
 * manifest.json ([{file, name, contentType}]) and the files. Each photo is
 * announced on stderr as "START <name>" before it is touched; the last
 * stdout line is {verdicts: {name: {omni, sora}}}.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fitReferenceImage, SORA_SIZES } from "./adapters/openai";
import { normaliseStillImage, stillFailure } from "./media";
import type { VideoImageInput } from "./types";

interface Entry {
  file: string;
  name: string;
  contentType: string;
}

const JPEG_SOI = [0xff, 0xd8, 0xff];

async function verdictOf(
  prepare: () => Promise<VideoImageInput>,
): Promise<string> {
  try {
    const out = await prepare();
    const isJpeg = JPEG_SOI.every((b, i) => out.bytes[i] === b);
    return isJpeg && out.contentType === "image/jpeg" ? "ok" : "not-jpeg";
  } catch (error) {
    const { reason, detail } = stillFailure(error);
    return reason === "invalid" ? "invalid" : `${reason}: ${detail}`;
  }
}

const dir = process.argv[2];
const manifest: Entry[] = JSON.parse(
  readFileSync(join(dir, "manifest.json"), "utf8"),
);
const verdicts: Record<string, { omni: string; sora: string }> = {};
for (const { file, name, contentType } of manifest) {
  process.stderr.write(`START ${name}\n`);
  const image = {
    bytes: new Uint8Array(readFileSync(join(dir, file))),
    contentType,
  };
  verdicts[name] = {
    omni: await verdictOf(() => normaliseStillImage(image)),
    sora: await verdictOf(() => fitReferenceImage(image, SORA_SIZES["9:16"])),
  };
}
process.stdout.write(`${JSON.stringify({ verdicts })}\n`);
