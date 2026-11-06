// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { hostileImageCorpus } from "@/lib/images/hostile-image-fixtures";
import {
  hostileSvgLogos,
  paletteCrashPng,
} from "@/lib/images/hostile-svg-fixtures";
import { PNG_SIGNATURE, pngChunk } from "@/lib/images/image-fixtures";

/* The FEAT-033 abort class, through the video stills: every file a member
   could hand the job, prepared in a child process so a decoder panic shows
   up as a signal on the child rather than killing this worker. */

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CHILD = fileURLToPath(new URL("./still-gate-child.mts", import.meta.url));

interface Photo {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

interface ChildRun {
  status: number | null;
  signal: NodeJS.Signals | null;
  lastStarted: string | null;
  verdicts: Record<string, { omni: string; sora: string }>;
  stderr: string;
}

function prepareInChild(photos: Photo[]): ChildRun {
  const dir = mkdtempSync(join(tmpdir(), "still-gate-"));
  try {
    const manifest = photos.map(({ name, contentType, bytes }, i) => {
      writeFileSync(join(dir, `${i}.bin`), bytes);
      return { file: `${i}.bin`, name, contentType };
    });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
    const child = spawnSync(process.execPath, ["--import", "tsx", CHILD, dir], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 240_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const started = [...child.stderr.matchAll(/^START (.+)$/gm)];
    const last = child.stdout.trim().split("\n").pop() ?? "";
    return {
      status: child.status,
      signal: child.signal,
      lastStarted: started.at(-1)?.[1] ?? null,
      verdicts: child.status === 0 ? JSON.parse(last).verdicts : {},
      stderr: child.stderr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A well-formed PNG header promising more pixels than the cap; the IDAT
 *  is a token, since a strict decoder must refuse from the header alone. */
function pixelBombPng(side: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk(
      "IDAT",
      Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]),
    ),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const MUST_REFUSE = new Set<string>();

async function photos(): Promise<Photo[]> {
  const crash = await paletteCrashPng();
  const svgs = Object.entries(hostileSvgLogos(crash)).flatMap(([name, svg]) => {
    const bytes = new Uint8Array(Buffer.from(svg));
    /* sharp sniffs, so the label is no defence: the SVG goes in labelled
         as the photo types the job would claim. */
    return ["image/jpeg", "image/png", "image/svg+xml"].map((contentType) => ({
      name: `${name} as ${contentType}`,
      contentType,
      bytes,
    }));
  });
  const webp = await sharp({
    create: { width: 64, height: 64, channels: 3, background: "#a33" },
  })
    .webp()
    .toBuffer();
  const gif = await sharp({
    create: { width: 64, height: 64, channels: 3, background: "#3a3" },
  })
    .gif()
    .toBuffer();
  const refused: Photo[] = [
    ...svgs,
    { name: "palette-crash.png", contentType: "image/png", bytes: crash },
    {
      name: "pixel-bomb-20000.png",
      contentType: "image/png",
      bytes: pixelBombPng(20_000),
    },
    { name: "webp", contentType: "image/jpeg", bytes: webp },
    { name: "gif", contentType: "image/jpeg", bytes: gif },
    {
      name: "html-error-page",
      contentType: "image/jpeg",
      bytes: new Uint8Array(Buffer.from("<html><body>502</body></html>")),
    },
    { name: "empty", contentType: "image/jpeg", bytes: new Uint8Array() },
  ];
  for (const p of refused) MUST_REFUSE.add(p.name);
  const corpus = (await hostileImageCorpus()).map(({ name, type, bytes }) => ({
    name,
    contentType: `image/${type}`,
    bytes: new Uint8Array(bytes),
  }));
  return [...refused, ...corpus];
}

describe("video stills against the hostile image corpus", () => {
  let all: Photo[];
  let run: ChildRun;

  beforeAll(async () => {
    all = await photos();
    run = prepareInChild(all);
  }, 300_000);

  it("prepares every file without the process dying", () => {
    expect(
      { status: run.status, signal: run.signal, last: run.lastStarted },
      run.stderr.slice(-4_000),
    ).toEqual({ status: 0, signal: null, last: all.at(-1)?.name });
    expect(Object.keys(run.verdicts)).toHaveLength(all.length);
  });

  it("refuses SVG, WebP, GIF, non-images, the palette crash and a pixel bomb as invalid", () => {
    for (const name of MUST_REFUSE) {
      expect(run.verdicts[name], name).toEqual({
        omni: "invalid",
        sora: "invalid",
      });
    }
  });

  it("only ever sends a fresh JPEG, or refuses the photo as the owner's to fix", () => {
    const wrong = Object.entries(run.verdicts).filter(
      ([, v]) =>
        !["ok", "invalid"].includes(v.omni) ||
        !["ok", "invalid"].includes(v.sora),
    );
    expect(wrong).toEqual([]);
  });

  it("still prepares the valid opaque sources libvips wrote itself", () => {
    for (const name of ["s-rgb8.png", "s-baseline.jpg", "s-exif-orient6.jpg"]) {
      expect(run.verdicts[name], name).toEqual({ omni: "ok", sora: "ok" });
    }
  });
});
