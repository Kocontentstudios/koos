/**
 * Fails the build when the bundler has swallowed a file the server starts
 * from disk at run time.
 *
 * Why this exists: satori-pool.ts starts its render worker from a path.
 * Turbopack can read that path, so it bundled the worker as an entry and
 * compiled the worker's run-time require of next/og into
 * `throw Error("Cannot find module as expression is too dynamic")`. Every
 * test passed (vitest never bundles), the build passed, and no design drew a
 * single pixel on `next start`. The only place the defect is visible before
 * a user meets it is the build output, so it is checked there.
 *
 * Pure functions here; the directory walk is the only impure part and takes
 * its root as an argument, so the whole module is testable.
 */

import { constants } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { binaryRelativePath } from "../src/lib/video/compose/binaries.mjs";

/* Files loaded by path at run time (new Worker, child_process). A built
   chunk named after one means the bundler took it for its own. */
export const RUNTIME_ONLY_FILES = ["satori-worker"];

/* What Turbopack writes in place of a require it cannot resolve: a chunk
   holding it throws the moment that code runs, whatever the chunk is
   named. */
export const UNRESOLVED_REQUIRE = "as expression is too dynamic";

/* Turbopack 16.4.1 ignores webpackIgnore and turbopackIgnore on a Worker
   path (both tried, f06259a), so the fix named is the one that worked. */
const BUNDLED_FIX =
  'Load it at run time where the bundler cannot follow it: take the Worker class from process.getBuiltinModule("node:worker_threads") as satori-pool.ts does. webpackIgnore and turbopackIgnore do not stop Turbopack 16.4.1.';

export function bundledRuntimeFiles(chunkNames) {
  return chunkNames.filter((name) =>
    RUNTIME_ONLY_FILES.some((file) => name.includes(file)),
  );
}

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else found.push(path.relative(root, full));
    }
  }
  await walk(root);
  return found;
}

/** The JavaScript files among `files` whose text holds an unresolved
 *  require (UNRESOLVED_REQUIRE). */
export async function unresolvedRequires(root, files) {
  const found = [];
  for (const file of files) {
    if (!/\.(?:c|m)?js$/.test(file)) continue;
    const text = await readFile(path.join(root, file), "utf8").catch(() => "");
    if (text.includes(UNRESOLVED_REQUIRE)) found.push(file);
  }
  return found;
}

export async function checkBuildOutput(serverDir) {
  const files = await listFiles(serverDir);
  if (files.length === 0) {
    return { ok: false, problems: [`no build output under ${serverDir}`] };
  }
  const bundled = bundledRuntimeFiles(files);
  const unresolved = await unresolvedRequires(serverDir, files);
  const problems = [
    ...bundled.map(
      (file) =>
        `${file}: the bundler compiled a file the server loads from disk. ${BUNDLED_FIX}`,
    ),
    ...unresolved.map(
      (file) =>
        `${file}: the bundler compiled a require it could not resolve into a throw ("${UNRESOLVED_REQUIRE}"); that code fails the first time it runs.`,
    ),
  ];
  return { ok: problems.length === 0, problems };
}

/* ── KO video: ffmpeg and ffprobe ─────────────────────────────────────

   Both are spawned from a path at run time (src/lib/video/compose/
   binaries.mjs), the same shape of dependency as the render worker: the
   build passes and the tests pass whether or not the file reaches the
   function. So the route traces are read for them, and a chunk holding
   ffmpeg-static's own module code means someone imported it, which yields
   a __dirname path that points at nothing once bundled. */

/** Routes that compose video: the job poll, where every product clip and
 *  slideshow is finished, and the generate route, whose after() runs a
 *  slideshow's first slice (src/lib/video/job/run.ts). Both must ship the
 *  binaries. */
export const COMPOSE_ROUTES = [
  { route: "api/jobs/[id]", required: true },
  { route: "api/video/generate", required: true },
];

/* A string only ffmpeg-static's index.js holds: it reads its binary's name
   from package.json["ffmpeg-static"]["executable-base-name"]. */
export const BUNDLED_BINARY_MODULE = "executable-base-name";

export function videoBinaryFiles(
  platform = process.platform,
  arch = process.arch,
) {
  return ["ffmpeg", "ffprobe"].map((name) => ({
    name,
    file: binaryRelativePath(name, platform, arch),
  }));
}

async function readTrace(serverDir, route) {
  const file = path.join(serverDir, "app", route, "route.js.nft.json");
  try {
    return JSON.parse(await readFile(file, "utf8")).files ?? [];
  } catch {
    return null;
  }
}

export async function checkVideoBinaries(
  serverDir,
  {
    root = process.cwd(),
    platform = process.platform,
    arch = process.arch,
  } = {},
) {
  const problems = [];
  const binaries = videoBinaryFiles(platform, arch);

  for (const { name, file } of binaries) {
    try {
      await access(path.join(root, file), constants.R_OK);
    } catch {
      problems.push(
        `${file} is missing: ${name} was not installed. pnpm runs its install script only when pnpm-workspace.yaml allowBuilds lists the package.`,
      );
    }
  }

  for (const { route, required } of COMPOSE_ROUTES) {
    const traced = await readTrace(serverDir, route);
    if (traced === null) {
      if (required)
        problems.push(
          `${route}: no route.js.nft.json, so whether it ships ffmpeg cannot be checked.`,
        );
      continue;
    }
    for (const { name, file } of binaries) {
      const suffix = file.replace(/^node_modules\//, "");
      if (!traced.some((entry) => entry.endsWith(suffix)))
        problems.push(
          `${route}: ${name} is not traced into the function; list ./${file} in next.config.ts outputFileTracingIncludes for it.`,
        );
    }
  }

  const files = await listFiles(serverDir);
  for (const file of files) {
    if (!/\.(?:c|m)?js$/.test(file)) continue;
    const text = await readFile(path.join(serverDir, file), "utf8").catch(
      () => "",
    );
    if (text.includes(BUNDLED_BINARY_MODULE))
      problems.push(
        `${file}: ffmpeg-static was bundled as a module; its path is computed from __dirname and is wrong once bundled. Spawn binaryPath("ffmpeg") from src/lib/video/compose/binaries.mjs instead.`,
      );
  }

  return { ok: problems.length === 0, problems };
}

/* A traced path that only a whole-project trace pulls in: Turbopack falls
   back to tracing everything when it cannot resolve a filesystem path
   (integration round 1 M1: binaries.mjs's join put 1419 src files, 624
   tests, docs and CLAUDE.md into the video routes, 207MB of Vercel's 250MB).
   No server function needs any of these at run time. */
export const UNSHIPPABLE_TRACE = [
  /^src\/.*\.(?:test|spec)\.[cm]?[jt]sx?$/,
  /^src\/.*\.smoke\.test\./,
  /^docs\//,
  /^CLAUDE\.md$/,
  /^\.env(?:\..*)?$/,
];

/** Paths in one route's trace, relative to the app root. */
export function tracedFromRoot(nftFile, entries, root) {
  return entries.map((entry) =>
    path
      .relative(root, path.resolve(path.dirname(nftFile), entry))
      .split(path.sep)
      .join("/"),
  );
}

/** Every route's trace that reaches files no function should ship. */
export async function checkTraceScope(
  serverDir,
  { root = process.cwd() } = {},
) {
  const problems = [];
  const files = await listFiles(serverDir);
  for (const file of files) {
    if (!file.endsWith(".nft.json")) continue;
    const nftFile = path.join(serverDir, file);
    let entries;
    try {
      entries = JSON.parse(await readFile(nftFile, "utf8")).files ?? [];
    } catch {
      continue;
    }
    const strays = tracedFromRoot(nftFile, entries, root).filter((entry) =>
      UNSHIPPABLE_TRACE.some((pattern) => pattern.test(entry)),
    );
    if (strays.length > 0)
      problems.push(
        `${file}: traces ${strays.length} file(s) no function needs (e.g. ${strays.slice(0, 3).join(", ")}). A filesystem path Turbopack cannot resolve made it trace the whole project; build the path with /* turbopackIgnore: true */ and list what ships in next.config.ts outputFileTracingIncludes.`,
      );
  }
  return { ok: problems.length === 0, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const serverDir = path.resolve(process.argv[2] ?? ".next/server");
  const build = await checkBuildOutput(serverDir);
  const video = await checkVideoBinaries(serverDir);
  const scope = await checkTraceScope(serverDir);
  const ok = build.ok && video.ok && scope.ok;
  const problems = [...build.problems, ...video.problems, ...scope.problems];
  if (!ok) {
    for (const problem of problems)
      console.error(`check-build-output: ${problem}`);
    process.exit(1);
  }
  console.log(
    "check-build-output: no run-time file was bundled, no unresolved require, ffmpeg and ffprobe ship with every compose route, no route traces the whole project",
  );
}
