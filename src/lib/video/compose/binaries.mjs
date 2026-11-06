import { constants } from "node:fs";
import { access, chmod, copyFile, mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// @ts-check
/**
 * Where the ffmpeg and ffprobe executables live, found at run time.
 *
 * Never `import ffmpegPath from "ffmpeg-static"`: that module computes its
 * path from __dirname, and once the bundler has inlined it __dirname is the
 * chunk's folder, so the path points at nothing on `next start`. The paths
 * are joined from process.cwd() instead, like satori-pool.ts's WORKER_FILE,
 * and next.config.ts traces the files into every route that composes.
 *
 * Node built-ins only, and plain JavaScript typed by JSDoc: scripts/check-env.mjs
 * and check-build-output.mjs import this file directly, so the preflight and
 * the server cannot disagree about where the binaries are. As a .ts file
 * Node had to strip and re-parse it, and every build printed
 * MODULE_TYPELESS_PACKAGE_JSON (V2 tournament finding 4).
 */

/** @typedef {"ffmpeg" | "ffprobe"} VideoBinary */

/** Env overrides, for a host that ships its own build.
 *  @type {Record<VideoBinary, string>} */
export const BINARY_ENV = {
  ffmpeg: "FFMPEG_BIN",
  ffprobe: "FFPROBE_BIN",
};

/* @ffprobe-installer publishes one package per platform; package.json lists
   the ones we build on as optionalDependencies, so pnpm installs only the
   host's and links it at the top of node_modules. */
export const FFPROBE_PLATFORMS = [
  "linux-x64",
  "linux-arm64",
  "darwin-arm64",
  "darwin-x64",
];

/** @param {VideoBinary} name @param {string} platform */
function executableName(name, platform) {
  return platform === "win32" ? `${name}.exe` : name;
}

/** The binary's path relative to the app root, for this platform.
 *  @param {VideoBinary} name
 *  @returns {string} */
export function binaryRelativePath(
  name,
  platform = process.platform,
  arch = process.arch,
) {
  const file = executableName(name, platform);
  return name === "ffmpeg"
    ? `node_modules/ffmpeg-static/${file}`
    : `node_modules/@ffprobe-installer/${platform}-${arch}/${file}`;
}

/** @param {VideoBinary} name
 *  @param {Record<string, string | undefined>} [env]
 *  @returns {string} */
export function binaryPath(name, env = process.env, root = process.cwd()) {
  const override = env[BINARY_ENV[name]]?.trim();
  /* Turbopack cannot resolve this join, so it traced the whole project
     into every compose route (2021 files, 207MB). The binaries reach the
     deploy through next.config.ts outputFileTracingIncludes instead, and
     check-build-output.mjs fails a trace that grows back. */
  return (
    override || join(/* turbopackIgnore: true */ root, binaryRelativePath(name))
  );
}

export class MissingBinaryError extends Error {
  /** @param {VideoBinary} binary @param {string} path */
  constructor(binary, path) {
    super(
      `${binary} is not at ${path}. Run pnpm install with build scripts allowed for ffmpeg-static and @ffprobe-installer, or set ${BINARY_ENV[binary]}.`,
    );
    this.name = "MissingBinaryError";
    this.binary = binary;
    this.path = path;
  }
}

/** @type {Map<string, Promise<string>>} */
const runnable = new Map();

/**
 * A path that can be executed. @ffprobe-installer's postinstall only does
 * `chmod u+x`, and a deploy can drop the mode bit altogether; the function
 * runs as a different user on a read-only filesystem, so a copy in the temp
 * dir is made executable instead of failing the render.
 *
 * @param {VideoBinary} name
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<string>}
 */
export function runnableBinary(name, env = process.env, root = process.cwd()) {
  const path = binaryPath(name, env, root);
  let found = runnable.get(path);
  if (!found) {
    found = makeRunnable(name, path);
    runnable.set(path, found);
    found.catch(() => runnable.delete(path));
  }
  return found;
}

/** @param {VideoBinary} name @param {string} path @returns {Promise<string>} */
async function makeRunnable(name, path) {
  let size;
  try {
    size = (await stat(path)).size;
  } catch {
    throw new MissingBinaryError(name, path);
  }
  if (size === 0) throw new MissingBinaryError(name, path);
  try {
    await access(path, constants.X_OK);
    return path;
  } catch {
    /* A fixed name under the shared temp dir could be pre-planted or
       symlinked by another local user, and we would then execute their
       file. mkdtemp gives a fresh 0700 directory only this user can write. */
    const dir = await mkdtemp(join(tmpdir(), "koos-video-bin-"));
    const copy = join(dir, executableName(name, process.platform));
    await copyFile(path, copy, constants.COPYFILE_EXCL);
    await chmod(copy, 0o700);
    return copy;
  }
}

/** Test seam: the cache lives for the process. */
export function __resetRunnableBinaries() {
  runnable.clear();
}
