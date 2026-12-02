// @vitest-environment node
import { constants } from "node:fs";
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetRunnableBinaries,
  binaryPath,
  binaryRelativePath,
  FFPROBE_PLATFORMS,
  MissingBinaryError,
  runnableBinary,
} from "./binaries.mjs";

describe("binaryRelativePath", () => {
  it("points at the ffmpeg-static file, never its module", () => {
    expect(binaryRelativePath("ffmpeg", "linux", "x64")).toBe(
      "node_modules/ffmpeg-static/ffmpeg",
    );
    expect(binaryRelativePath("ffmpeg", "win32", "x64")).toBe(
      "node_modules/ffmpeg-static/ffmpeg.exe",
    );
  });

  it("points at the host's @ffprobe-installer package", () => {
    expect(binaryRelativePath("ffprobe", "linux", "x64")).toBe(
      "node_modules/@ffprobe-installer/linux-x64/ffprobe",
    );
    expect(binaryRelativePath("ffprobe", "darwin", "arm64")).toBe(
      "node_modules/@ffprobe-installer/darwin-arm64/ffprobe",
    );
  });
});

describe("binaryPath", () => {
  it("joins from the app root, as next.config.ts traces it", () => {
    expect(binaryPath("ffmpeg", {}, "/var/task")).toBe(
      `/var/task/${binaryRelativePath("ffmpeg")}`,
    );
  });

  it("takes FFMPEG_BIN and FFPROBE_BIN over the bundled files", () => {
    expect(binaryPath("ffmpeg", { FFMPEG_BIN: "/opt/ffmpeg" })).toBe(
      "/opt/ffmpeg",
    );
    expect(binaryPath("ffprobe", { FFPROBE_BIN: " /opt/ffprobe " })).toBe(
      "/opt/ffprobe",
    );
  });

  it("finds both binaries in this install", async () => {
    for (const name of ["ffmpeg", "ffprobe"] as const) {
      await expect(
        access(binaryPath(name, {}), constants.R_OK),
      ).resolves.toBeUndefined();
    }
  });
});

describe("runnableBinary", () => {
  let dir: string | undefined;
  const copies: string[] = [];
  afterEach(async () => {
    __resetRunnableBinaries();
    if (dir) await rm(dir, { recursive: true, force: true });
    for (const copy of copies.splice(0)) {
      await rm(copy, { recursive: true, force: true });
    }
  });

  it("names the missing file and the fix", async () => {
    await expect(
      runnableBinary("ffmpeg", { FFMPEG_BIN: "/nowhere/ffmpeg" }),
    ).rejects.toThrow(MissingBinaryError);
    await expect(
      runnableBinary("ffmpeg", { FFMPEG_BIN: "/nowhere/ffmpeg" }),
    ).rejects.toThrow(/FFMPEG_BIN/);
  });

  it("returns an executable file as it is", async () => {
    dir = await mkdtemp(join(tmpdir(), "koos-bin-"));
    const file = join(dir, "ffprobe");
    await writeFile(file, "#!/bin/sh\n");
    await chmod(file, 0o755);
    expect(await runnableBinary("ffprobe", { FFPROBE_BIN: file })).toBe(file);
  });

  /* @ffprobe-installer's postinstall is `chmod u+x`; a deploy that drops
     the bit, or runs as another user, must still get a runnable file. */
  it("copies a file without the execute bit somewhere it can run", async () => {
    dir = await mkdtemp(join(tmpdir(), "koos-bin-"));
    await mkdir(dir, { recursive: true });
    const file = join(dir, "ffprobe");
    await writeFile(file, "#!/bin/sh\n");
    await chmod(file, 0o644);
    const runnable = await runnableBinary("ffprobe", { FFPROBE_BIN: file });
    copies.push(dirname(runnable));
    expect(runnable).not.toBe(file);
    await expect(access(runnable, constants.X_OK)).resolves.toBeUndefined();
  });

  describe("the executable copy", () => {
    async function nonExecutableSource(body: string) {
      dir = await mkdtemp(join(tmpdir(), "koos-bin-"));
      const file = join(dir, "ffprobe");
      await writeFile(file, body);
      await chmod(file, 0o644);
      return file;
    }

    it("never runs a file planted at the old shared path", async () => {
      const body = "#!/bin/sh\necho ours\n";
      const file = await nonExecutableSource(body);
      const shared = join(tmpdir(), "koos-video-bin");
      await mkdir(shared, { recursive: true });
      const planted = join(shared, `ffprobe-${Buffer.byteLength(body)}`);
      await writeFile(planted, "#!/bin/sh\necho attacker\n");
      await chmod(planted, 0o755);
      try {
        const runnable = await runnableBinary("ffprobe", { FFPROBE_BIN: file });
        copies.push(dirname(runnable));
        expect(dirname(runnable)).not.toBe(shared);
        expect(await readFile(runnable, "utf8")).toBe(body);
      } finally {
        await rm(planted, { force: true });
      }
    });

    it("lives in a fresh directory only this user can open", async () => {
      const file = await nonExecutableSource("#!/bin/sh\n");
      const runnable = await runnableBinary("ffprobe", { FFPROBE_BIN: file });
      copies.push(dirname(runnable));
      const folder = await lstat(dirname(runnable));
      expect(folder.isSymbolicLink()).toBe(false);
      expect(folder.uid).toBe(process.getuid?.());
      expect(folder.mode & 0o077).toBe(0);
      expect((await lstat(runnable)).mode & 0o077).toBe(0);
    });

    it("gets a new, unguessable directory each time it is made", async () => {
      const file = await nonExecutableSource("#!/bin/sh\n");
      const first = await runnableBinary("ffprobe", { FFPROBE_BIN: file });
      __resetRunnableBinaries();
      const second = await runnableBinary("ffprobe", { FFPROBE_BIN: file });
      copies.push(dirname(first), dirname(second));
      expect(dirname(first)).not.toBe(dirname(second));
    });

    it("refuses an empty file rather than run it", async () => {
      const file = await nonExecutableSource("");
      await expect(
        runnableBinary("ffprobe", { FFPROBE_BIN: file }),
      ).rejects.toThrow(MissingBinaryError);
    });
  });
});

/* pnpm runs a package's install script only when allowBuilds names it, and
   only the host's platform package is installed, so a missing entry shows up
   only on that platform (V2 tournament finding 5). */
describe("install configuration", () => {
  const root = join(__dirname, "../../../..");

  it("allows the install script of ffmpeg-static and every ffprobe platform package", async () => {
    const { readFile } = await import("node:fs/promises");
    const workspace = await readFile(join(root, "pnpm-workspace.yaml"), "utf8");
    const allowed = new Set(
      [...workspace.matchAll(/^\s+'?([@\w/.-]+)'?:\s*true\s*$/gm)].map(
        (m) => m[1],
      ),
    );
    expect(allowed).toContain("ffmpeg-static");
    for (const platform of FFPROBE_PLATFORMS)
      expect(allowed).toContain(`@ffprobe-installer/${platform}`);
  });

  it("lists every ffprobe platform package as an optional dependency", async () => {
    const { readFile } = await import("node:fs/promises");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(Object.keys(pkg.optionalDependencies ?? {}).sort()).toEqual(
      FFPROBE_PLATFORMS.map((p) => `@ffprobe-installer/${p}`).sort(),
    );
  });
});

describe("the build scripts' import", () => {
  /* check-env.mjs and check-build-output.mjs run under plain node in every
     build; a .ts file here made Node re-parse it and print
     MODULE_TYPELESS_PACKAGE_JSON into the gate output (finding 4). */
  it("loads under plain node with no module-type warning", async () => {
    const { spawnSync } = await import("node:child_process");
    const file = join(__dirname, "binaries.mjs");
    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `await import(${JSON.stringify(file)})`],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    expect(run.stderr).not.toMatch(/MODULE_TYPELESS_PACKAGE_JSON|Warning/);
  });
});
