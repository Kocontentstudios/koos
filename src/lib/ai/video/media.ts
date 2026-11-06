import { detectImageType } from "@/lib/images/detect";
import {
  type FetchLike,
  failure,
  httpFailure,
  REQUEST_TIMEOUT_MS,
  timedFetch,
} from "./http";
import type {
  VideoFailure,
  VideoImageInput,
  VideoPollResult,
  VideoSubmitInput,
  VideoSubmitResult,
} from "./types";

/** 720p output never uses more than 1280 px on its long edge; a 12 MP phone
 *  photo sent as is costs input tokens and risks a payload-size rejection
 *  that would be reported as our failure with no clip. */
export const STILL_LONG_EDGE_PX = 1280;
/* The same cap the design plate path uses: refused from the header, so a
   decompression bomb is never decoded in full. */
export const STILL_MAX_INPUT_PIXELS = 8192 * 8192;
const MAX_REDIRECTS = 5;

/** The photo's own fault: it is not a PNG or JPEG, or libvips' strict
 *  decoder refuses it. Anything else thrown while preparing a still is ours. */
export class UnusablePhotoError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(reason, options);
    this.name = "UnusablePhotoError";
  }
}

type Sharp = typeof import("sharp")["default"];

/**
 * The photo decoded by reencodeImage (strict libvips decode, pixel limit,
 * cache off) and written out fresh, so the final sharp pass only ever meets
 * bytes this process encoded. sharp sniffs its input: an SVG labelled
 * image/jpeg would reach librsvg, whose PNG decoder panics on a bad palette
 * and aborts the whole process (FEAT-033). So the bytes are sniffed first
 * and only PNG and JPEG go on.
 */
export async function cleanStill(
  image: VideoImageInput,
  longEdgePx: number,
): Promise<{ bytes: Buffer; sharp: Sharp }> {
  const type = detectImageType(image.bytes);
  if (type !== "png" && type !== "jpeg") {
    throw new UnusablePhotoError(
      `Photo is ${type ?? "not a recognised image"}; only PNG and JPEG are read`,
    );
  }
  const [
    { reencodeImage, UndecodableImageError, ImageOverBudgetError },
    sharp,
  ] = await Promise.all([
    import("@/lib/images/reencode"),
    import("sharp").then((m) => m.default),
  ]);
  try {
    const clean = await reencodeImage(image.bytes, type, {
      maxInputPixels: STILL_MAX_INPUT_PIXELS,
      maxOutputSide: longEdgePx,
      minOutputSide: Math.min(longEdgePx, 720),
      tolerateMissingJpegEnd: true,
    });
    if (!clean.visible) {
      throw new UnusablePhotoError("Every pixel of the photo is transparent");
    }
    return { bytes: clean.bytes, sharp };
  } catch (error) {
    if (
      error instanceof UndecodableImageError ||
      error instanceof ImageOverBudgetError
    ) {
      throw new UnusablePhotoError(`Photo unreadable: ${error.message}`, {
        cause: error,
      });
    }
    throw error;
  }
}

/** Product cutouts are often transparent PNGs, and JPEG has no alpha:
 *  without the white flatten the product lands on a black frame. */
export async function normaliseStillImage(
  image: VideoImageInput,
): Promise<VideoImageInput> {
  const { bytes: clean, sharp } = await cleanStill(image, STILL_LONG_EDGE_PX);
  const bytes = await sharp(clean)
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { bytes: new Uint8Array(bytes), contentType: "image/jpeg" };
}

/** Only the photo's own fault is `invalid`; a pipeline that failed to load
 *  or an encode of our own bytes that threw is ours, never the owner's. */
export function stillFailure(error: unknown): VideoFailure {
  if (error instanceof UnusablePhotoError) {
    return failure("invalid", error.message);
  }
  return failure(
    "transient",
    `Preparing the photo failed on our side: ${String(error)}`,
  );
}

/** The submit input with its photo normalised, or the failure to return. */
export async function withNormalisedStill(
  input: VideoSubmitInput,
): Promise<
  | { ok: true; input: VideoSubmitInput }
  | Extract<VideoSubmitResult, { ok: false }>
> {
  if (!input.image) return { ok: true, input };
  try {
    return {
      ok: true,
      input: { ...input, image: await normaliseStillImage(input.image) },
    };
  } catch (error) {
    return { ok: false, ...stillFailure(error) };
  }
}

interface Box {
  type: string;
  body: number;
  end: number;
}

function* boxes(bytes: Uint8Array, start: number, end: number): Generator<Box> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return;
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || at + size > end) return;
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    yield { type, body: at + header, end: at + size };
    at += size;
  }
}

function child(bytes: Uint8Array, parent: Box, type: string): Box[] {
  return [...boxes(bytes, parent.body, parent.end)].filter(
    (b) => b.type === type,
  );
}

/** Reads the clip itself rather than trusting what was asked for: a model
 *  told to stay silent may still score the clip. True when any track's
 *  handler is `soun` (moov > trak > mdia > hdlr). */
export function mp4HasAudioTrack(bytes: Uint8Array): boolean {
  const top = [...boxes(bytes, 0, bytes.length)];
  for (const moov of top.filter((b) => b.type === "moov")) {
    for (const trak of child(bytes, moov, "trak")) {
      for (const mdia of child(bytes, trak, "mdia")) {
        for (const hdlr of child(bytes, mdia, "hdlr")) {
          const handlerAt = hdlr.body + 8;
          if (handlerAt + 4 > hdlr.end) continue;
          const handler = String.fromCharCode(
            ...bytes.subarray(handlerAt, handlerAt + 4),
          );
          if (handler === "soun") return true;
        }
      }
    }
  }
  return false;
}

export function looksLikeMp4(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp"
  );
}

/** A CDN serving the clip may label it generically, so octet-stream is
 *  accepted when the bytes are an mp4. JSON or HTML is a metadata or error
 *  page, never a clip. */
export function clipContentType(
  declared: string | null | undefined,
  bytes: Uint8Array,
): string | null {
  const type = (declared ?? "").split(";")[0].trim().toLowerCase();
  if (type.startsWith("video/")) return type;
  if (
    (type === "" ||
      type === "application/octet-stream" ||
      type === "binary/octet-stream") &&
    looksLikeMp4(bytes)
  ) {
    return "video/mp4";
  }
  return null;
}

export function doneClip(
  bytes: Uint8Array,
  declared: string | null | undefined,
): VideoPollResult {
  const contentType = clipContentType(declared, bytes);
  if (!contentType) {
    return {
      status: "failed",
      ...failure(
        "transient",
        `Provider returned ${declared || "an untyped body"} where a video was expected`,
      ),
    };
  }
  return {
    status: "done",
    bytes,
    contentType,
    hasAudio: mp4HasAudioTrack(bytes),
  };
}

export interface ClipDownload {
  url: string;
  /** The only host the credentials may go to. */
  trustedHost: string;
  credentials: Record<string, string>;
}

/** Redirects are walked by hand because fetch forwards custom headers such
 *  as x-goog-api-key to whatever host a redirect names; the key goes only
 *  to the provider's own API host, and every hop must stay on https. */
export async function downloadClip(
  fetchImpl: FetchLike,
  { url, trustedHost, credentials }: ClipDownload,
): Promise<VideoPollResult> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return {
      status: "failed",
      ...failure("transient", `Unparseable download URL: ${url}`),
    };
  }
  if (target.protocol !== "https:" || target.host !== trustedHost) {
    return {
      status: "failed",
      ...failure("transient", `Refusing download from ${target.origin}`),
    };
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await timedFetch(
      fetchImpl,
      target.href,
      {
        headers: target.host === trustedHost ? credentials : {},
        redirect: "manual",
      },
      REQUEST_TIMEOUT_MS.download,
    );
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      target = new URL(location, target);
      if (target.protocol !== "https:") {
        return {
          status: "failed",
          ...failure(
            "transient",
            `Refusing non-https redirect to ${target.origin}`,
          ),
        };
      }
      continue;
    }
    if (!res.ok) return { status: "failed", ...(await httpFailure(res)) };
    const bytes = new Uint8Array(await res.arrayBuffer());
    return doneClip(bytes, res.headers.get("content-type"));
  }
  return {
    status: "failed",
    ...failure(
      "transient",
      `More than ${MAX_REDIRECTS} redirects downloading the clip`,
    ),
  };
}
