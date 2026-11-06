import { open } from "node:fs/promises";
import { VIDEO_LIMITS, type VideoProbe } from "@/lib/video/contract";
import { ComposeError, runBinary } from "./run";

/**
 * What a finished file really is, read back with ffprobe, and the rubric's
 * H4/H5 rules held against it. compose refuses its own output on any
 * problem: a file that is the wrong length or lost its audio must fail the
 * job as ours, not reach the owner as a success.
 */

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string; format_name?: string };
}

const seconds = (value: string | undefined): number | null => {
  const n = Number(value);
  return value !== undefined && Number.isFinite(n) ? n : null;
};

/** ffprobe's JSON as the contract's facts. `faststart` is read off the
 *  file's atoms (moovPrecedesMdat), since ffprobe does not report it. */
export function probeFromFfprobe(
  output: FfprobeOutput,
  faststart: boolean,
): VideoProbe {
  const streams = output.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  return {
    durationS:
      seconds(output.format?.duration) ?? seconds(video?.duration) ?? 0,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    videoCodec: video?.codec_name ?? "",
    pixFmt: video?.pix_fmt ?? "",
    hasAudio: Boolean(audio),
    audioCodec: audio?.codec_name ?? null,
    audioDurationS: audio ? seconds(audio.duration) : null,
    faststart,
  };
}

/**
 * True when the mp4's moov atom comes before its mdat, which is what
 * +faststart does and what lets a browser start playing before the whole
 * file arrives. Reads top-level box headers only.
 */
export function moovPrecedesMdat(
  readHeader: (offset: number) => { size: number; type: string } | null,
  fileSize: number,
): boolean {
  let offset = 0;
  while (offset < fileSize) {
    const box = readHeader(offset);
    if (!box || box.size <= 0) return false;
    if (box.type === "moov") return true;
    if (box.type === "mdat") return false;
    offset += box.size;
  }
  return false;
}

/** One ISO BMFF box header from its first 16 bytes. A 32-bit size of 1
 *  means a 64-bit size follows; 0 means "to the end of the file". */
export function parseBoxHeader(
  bytes: Uint8Array,
  offset: number,
  fileSize: number,
): { size: number; type: string } | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = String.fromCharCode(...bytes.subarray(4, 8));
  let size = view.getUint32(0);
  if (size === 1) {
    if (bytes.length < 16) return null;
    size = Number(view.getBigUint64(8));
  } else if (size === 0) {
    size = fileSize - offset;
  }
  return { size, type };
}

export async function fileIsFaststart(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { size: fileSize } = await file.stat();
    const headers = new Map<number, { size: number; type: string } | null>();
    let offset = 0;
    while (offset < fileSize && headers.size < 64) {
      const head = new Uint8Array(16);
      const { bytesRead } = await file.read(head, 0, 16, offset);
      const box = parseBoxHeader(head.subarray(0, bytesRead), offset, fileSize);
      headers.set(offset, box);
      if (!box || box.size <= 0 || box.type === "moov" || box.type === "mdat")
        break;
      offset += box.size;
    }
    return moovPrecedesMdat((at) => headers.get(at) ?? null, fileSize);
  } finally {
    await file.close();
  }
}

export async function probeVideo(path: string): Promise<VideoProbe> {
  const { stdout } = await runBinary("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_streams",
    "-show_format",
    path,
  ]);
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(stdout) as FfprobeOutput;
  } catch {
    throw new ComposeError("ffprobe did not answer with JSON", stdout);
  }
  return probeFromFfprobe(parsed, await fileIsFaststart(path));
}

export interface ProbeExpectation {
  width: number;
  height: number;
  durationS: number;
  /** True: an AAC stream of the clip's length. False: no audio stream. */
  audio: boolean;
}

/* H4 asks for playback in Chrome and Safari: H.264 in 4:2:0 is the one
   combination both decode in hardware on every device. */
const PLAYABLE = { videoCodec: "h264", pixFmt: "yuv420p", audioCodec: "aac" };

/** Every way `probe` breaks rubric H4/H5 for what was asked, in plain
 *  words for the log. Empty means the file ships. */
export function probeProblems(
  probe: VideoProbe,
  expected: ProbeExpectation,
): string[] {
  const problems: string[] = [];
  const tolerance = VIDEO_LIMITS.durationToleranceS;
  if (probe.videoCodec !== PLAYABLE.videoCodec)
    problems.push(`video codec is ${probe.videoCodec || "missing"}, not h264`);
  if (probe.pixFmt !== PLAYABLE.pixFmt)
    problems.push(`pixel format is ${probe.pixFmt || "missing"}, not yuv420p`);
  if (probe.width !== expected.width || probe.height !== expected.height)
    problems.push(
      `size is ${probe.width}x${probe.height}, not ${expected.width}x${expected.height}`,
    );
  if (Math.abs(probe.durationS - expected.durationS) > tolerance)
    problems.push(
      `duration is ${probe.durationS}s, not ${expected.durationS}s ±${tolerance}s`,
    );
  if (!probe.faststart) problems.push("moov atom is not before mdat");
  if (expected.audio) {
    if (!probe.hasAudio) problems.push("the clip's audio was lost");
    else {
      if (probe.audioCodec !== PLAYABLE.audioCodec)
        problems.push(`audio codec is ${probe.audioCodec}, not aac`);
      if (
        probe.audioDurationS === null ||
        Math.abs(probe.audioDurationS - expected.durationS) > tolerance
      )
        problems.push(
          `audio runs ${probe.audioDurationS ?? "an unknown time"}s, not the clip's ${expected.durationS}s`,
        );
    }
  } else if (probe.hasAudio) {
    problems.push("a silent clip came out with an audio stream");
  }
  return problems;
}
