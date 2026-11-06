// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bundledRuntimeFiles,
  COMPOSE_ROUTES,
  checkBuildOutput,
  checkTraceScope,
  checkVideoBinaries,
  videoBinaryFiles,
} from "./check-build-output.mjs";

/* The chunk names Turbopack 16.4 wrote when it bundled the render worker
   (integration critic round 1, job 2281afa3 drew 0 of 5 frames). */
const BUNDLED_WORKER = [
  "chunks/[worker thread]-src_lib_design_render_satori-worker_cjs_13k1dmb8epu96._.js",
  "chunks/src_lib_design_render_satori-worker_cjs_0g6-eg2mcgpoz._.js",
];

describe("bundledRuntimeFiles", () => {
  it("names every chunk the bundler made of the render worker", () => {
    expect(
      bundledRuntimeFiles([...BUNDLED_WORKER, "chunks/ssr/app_page_abc._.js"]),
    ).toEqual(BUNDLED_WORKER);
  });

  it("passes a build that left the worker on disk", () => {
    expect(
      bundledRuntimeFiles([
        "chunks/src_lib_design_render_satori-pool_ts_1a._.js",
        "app/api/design/generate/route.js",
      ]),
    ).toEqual([]);
  });
});

describe("checkBuildOutput", () => {
  let dir;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function serverWith(files, text = {}) {
    dir = await mkdtemp(path.join(tmpdir(), "koos-build-check-"));
    for (const file of files) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), text[file] ?? "");
    }
    return dir;
  }

  /* Integration round 2, LOW 4: the text told the reader to use
     webpackIgnore, which f06259a found Turbopack 16.4.1 ignores. */
  it("fails a build that bundled the worker, naming the fix that works", async () => {
    const result = await checkBuildOutput(await serverWith(BUNDLED_WORKER));
    expect(result.ok).toBe(false);
    expect(result.problems).toHaveLength(2);
    expect(result.problems[0]).toMatch(/process\.getBuiltinModule/);
    expect(result.problems[0]).toMatch(
      /webpackIgnore and turbopackIgnore do not stop/,
    );
    expect(result.problems[0]).not.toMatch(/Pass its path .* webpackIgnore/);
  });

  it("fails a build whose chunk compiled a require into a throw, whatever its name", async () => {
    const chunk = "chunks/ssr/some_renamed_chunk._.js";
    const result = await checkBuildOutput(
      await serverWith([chunk, "app/page.js"], {
        [chunk]: `e.exports=function(){throw Error("Cannot find module as expression is too dynamic")}`,
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      expect.stringMatching(
        /^chunks\/ssr\/some_renamed_chunk\._\.js: .*too dynamic/,
      ),
    ]);
  });

  it("passes a build that did not", async () => {
    const result = await checkBuildOutput(
      await serverWith(["app/api/design/generate/route.js"]),
    );
    expect(result).toEqual({ ok: true, problems: [] });
  });

  it("fails when there is no build to check, rather than passing nothing", async () => {
    const result = await checkBuildOutput(
      path.join(tmpdir(), "koos-no-such-build-dir"),
    );
    expect(result.ok).toBe(false);
  });
});

describe("checkVideoBinaries", () => {
  let dir;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const PNPM = "../../../../../../node_modules/.pnpm";
  const TRACED = [
    `${PNPM}/ffmpeg-static@5.3.0/node_modules/ffmpeg-static/ffmpeg`,
    `${PNPM}/@ffprobe-installer+linux-x64@5.2.0/node_modules/@ffprobe-installer/linux-x64/ffprobe`,
  ];
  const LINUX = { platform: "linux", arch: "x64" };

  /* A build root with the binaries installed and a server dir whose
     compose routes trace `traced`. */
  async function build({
    traced = TRACED,
    routes = ["api/jobs/[id]", "api/video/generate"],
    chunks = {},
    installed = true,
  } = {}) {
    dir = await mkdtemp(path.join(tmpdir(), "koos-video-check-"));
    const server = path.join(dir, ".next/server");
    for (const route of routes) {
      const nft = path.join(server, "app", route, "route.js.nft.json");
      await mkdir(path.dirname(nft), { recursive: true });
      await writeFile(nft, JSON.stringify({ version: 1, files: traced }));
    }
    for (const [file, text] of Object.entries(chunks)) {
      await mkdir(path.dirname(path.join(server, file)), { recursive: true });
      await writeFile(path.join(server, file), text);
    }
    if (installed) {
      for (const file of [
        "node_modules/ffmpeg-static/ffmpeg",
        "node_modules/@ffprobe-installer/linux-x64/ffprobe",
      ]) {
        await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
        await writeFile(path.join(dir, file), "");
      }
    }
    return { server, root: dir };
  }

  it("passes a build whose compose routes ship both binaries", async () => {
    const { server, root } = await build({
      routes: ["api/jobs/[id]", "api/video/generate"],
    });
    expect(await checkVideoBinaries(server, { root, ...LINUX })).toEqual({
      ok: true,
      problems: [],
    });
  });

  it("fails a job route that does not trace ffprobe, naming the include", async () => {
    const { server, root } = await build({
      traced: [TRACED[0]],
      routes: ["api/jobs/[id]"],
    });
    const result = await checkVideoBinaries(server, { root, ...LINUX });
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      expect.stringMatching(
        /^api\/jobs\/\[id\]: ffprobe is not traced .*outputFileTracingIncludes/,
      ),
      expect.stringMatching(/^api\/video\/generate: no route.js.nft.json/),
    ]);
  });

  it("fails a generate route that does not trace the binaries", async () => {
    const { server, root } = await build({ routes: ["api/jobs/[id]"] });
    const generate = path.join(
      server,
      "app/api/video/generate/route.js.nft.json",
    );
    await mkdir(path.dirname(generate), { recursive: true });
    await writeFile(generate, JSON.stringify({ files: [] }));
    const result = await checkVideoBinaries(server, { root, ...LINUX });
    expect(result.problems).toHaveLength(2);
    expect(result.problems[0]).toMatch(/^api\/video\/generate: ffmpeg/);
  });

  /* The slideshow's first slice composes in the generate route's after(),
     so a build without that route's trace cannot say it ships ffmpeg. */
  it("fails when the generate route has no trace to check", async () => {
    const { server, root } = await build({ routes: ["api/jobs/[id]"] });
    const result = await checkVideoBinaries(server, { root, ...LINUX });
    expect(result.problems).toEqual([
      expect.stringMatching(/api\/video\/generate: no route.js.nft.json/),
    ]);
  });

  it("fails when the job route has no trace to check", async () => {
    const { server, root } = await build({ routes: [] });
    const result = await checkVideoBinaries(server, { root, ...LINUX });
    expect(result.problems).toEqual([
      expect.stringMatching(/api\/jobs\/\[id\]: no route.js.nft.json/),
      expect.stringMatching(/api\/video\/generate: no route.js.nft.json/),
    ]);
  });

  it("fails when pnpm skipped the binaries' install scripts", async () => {
    const { server, root } = await build({ installed: false });
    const result = await checkVideoBinaries(server, { root, ...LINUX });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(
      /ffmpeg-static\/ffmpeg is missing.*allowBuilds/,
    );
  });

  it("fails a build that bundled ffmpeg-static as a module", async () => {
    const chunk = "chunks/ssr/node_modules_ffmpeg-static_index_abc._.js";
    const { server, root } = await build({
      chunks: {
        [chunk]: `const {"binary-path-env-var":a,"executable-base-name":b}=pkg[pkg.name]`,
      },
    });
    const result = await checkVideoBinaries(server, { root, ...LINUX });
    expect(result.problems).toEqual([
      expect.stringMatching(/bundled as a module.*binaryPath\("ffmpeg"\)/),
    ]);
  });
});

describe("next.config.ts", () => {
  /* The keys are route globs: Turbopack 16.4.1 dropped every include
     keyed "/api/jobs/[id]" because [id] is a character class. */
  const escaped = (route) => route.replace(/[[\]]/g, "\\$&");

  it("traces the binaries into every compose route the check reads", async () => {
    const { default: config } = await import("../next.config.ts");
    for (const { route } of COMPOSE_ROUTES) {
      const includes =
        config.outputFileTracingIncludes[escaped(`/${route}`)] ?? [];
      expect(includes).toContain("./node_modules/ffmpeg-static/ffmpeg");
      expect(includes).toContain("./node_modules/@ffprobe-installer/*/ffprobe");
      expect(includes).toContain("./src/lib/design/render/satori-worker.cjs");
    }
  });

  it("escapes every dynamic segment in its include keys", async () => {
    const { default: config } = await import("../next.config.ts");
    for (const key of Object.keys(config.outputFileTracingIncludes)) {
      expect(key.replace(/\\[[\]]/g, "")).not.toMatch(/[[\]]/);
    }
    expect(Object.keys(config.outputFileTracingIncludes)).toContain(
      "/api/jobs/\\[id\\]",
    );
  });

  /* Integration round 1 M2: every <video> load logged a violation, and the
     planned switch to enforcing would have broken every player. */
  it("lets the video player load from the R2 hosts its URLs are signed for", async () => {
    vi.resetModules();
    vi.stubEnv("R2_ACCOUNT_ID", "acct");
    vi.stubEnv("R2_BUCKET", "koos");
    vi.stubEnv("R2_PUBLIC_BASE_URL", "https://media.koos.example");
    try {
      const { default: config } = await import("../next.config.ts");
      const [{ headers }] = await config.headers();
      const csp = headers.find(
        (h) => h.key === "Content-Security-Policy-Report-Only",
      ).value;
      const media = csp
        .split("; ")
        .find((d) => d.startsWith("media-src "))
        ?.split(" ");
      expect(media).toEqual([
        "media-src",
        "'self'",
        "blob:",
        "https://koos.acct.r2.cloudflarestorage.com",
        "https://media.koos.example",
      ]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("names the files the check looks for", () => {
    expect(videoBinaryFiles("linux", "x64").map((b) => b.file)).toEqual([
      "node_modules/ffmpeg-static/ffmpeg",
      "node_modules/@ffprobe-installer/linux-x64/ffprobe",
    ]);
  });
});

/* Integration round 1 M1: binaries.mjs made Turbopack trace the whole
   project into the compose routes, and this check passed it. */
describe("checkTraceScope", () => {
  let dir;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function buildWith(traces) {
    dir = await mkdtemp(path.join(tmpdir(), "koos-trace-check-"));
    const serverDir = path.join(dir, ".next", "server");
    for (const [route, files] of Object.entries(traces)) {
      const nft = path.join(serverDir, "app", route, "route.js.nft.json");
      await mkdir(path.dirname(nft), { recursive: true });
      const fromNft = path.relative(path.dirname(nft), dir);
      await writeFile(
        nft,
        JSON.stringify({
          version: 1,
          files: files.map((f) => path.join(fromNft, f)),
        }),
      );
    }
    return serverDir;
  }

  it("fails a route that traced the whole project, naming the fix", async () => {
    const serverDir = await buildWith({
      "api/jobs/[id]": [
        "node_modules/ffmpeg-static/ffmpeg",
        "src/lib/video/job/run.test.ts",
        "docs/KO_OS UI.Specification.md",
        "CLAUDE.md",
      ],
    });
    const result = await checkTraceScope(serverDir, { root: dir });
    expect(result.ok).toBe(false);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatch(/api\/jobs\/\[id\].*traces 3 file/);
    expect(result.problems[0]).toMatch(/turbopackIgnore/);
  });

  it("passes routes that trace only what they run", async () => {
    const serverDir = await buildWith({
      "api/jobs/[id]": [
        "node_modules/ffmpeg-static/ffmpeg",
        "node_modules/@ffprobe-installer/linux-x64/ffprobe",
      ],
      "api/design/generate": ["src/lib/design/render/satori-worker.cjs"],
    });
    expect(await checkTraceScope(serverDir, { root: dir })).toEqual({
      ok: true,
      problems: [],
    });
  });
});
