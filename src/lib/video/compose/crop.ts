import { isSubjectBox, type SubjectBox } from "@/lib/design/document/subject";
import type { CropRect, SquareCropInput } from "@/lib/video/contract";

/**
 * The 1:1 crop of a 9:16 clip, kept around the product (rubric H9).
 *
 * The rule is containment, not centring: every pixel of the subject box is
 * inside the square. When the product is taller than the frame is wide, no
 * square inside the frame can hold it, so the square grows past the frame's
 * short side and the job's filter fills the overhang with a blurred copy of
 * the clip (compose/args.ts) rather than cutting the product.
 *
 * The box is from the photo, which is the clip's first frame. A model's
 * push-in or turn makes the product larger and moves it a little, so the box
 * is grown by SUBJECT_MOTION_ALLOWANCE of its own size on every side before
 * the square is placed round it (H9: never cut off in any sampled frame).
 */

/** Growth allowed for the product's motion through the clip, per side, as a
 *  share of the box's own width or height: a slow push-in to about 115%
 *  stays inside the square. */
export const SUBJECT_MOTION_ALLOWANCE = 0.08;

/** Clear space kept around the product when the frame has room for it, as
 *  a share of the frame's short side. Room only: never at the cost of
 *  containment, and never a reason to pad. */
export const SUBJECT_CROP_MARGIN = 0.04;

const evenFloor = (n: number) => Math.floor(n / 2) * 2;
const evenCeil = (n: number) => Math.ceil(n / 2) * 2;
const evenRound = (n: number) => Math.round(n / 2) * 2;

interface Span {
  lo: number;
  hi: number;
}

/** Where a window of `side` starts on an axis of `dim` pixels so it holds
 *  [lo, hi], as near centred on it as the frame allows. */
function placeAxis(side: number, dim: number, span: Span): number {
  if (side > dim) return -evenCeil((side - dim) / 2);
  const centre = (span.lo + span.hi) / 2;
  const clamp = (start: number) => Math.min(Math.max(start, 0), dim - side);
  let start = clamp(evenRound(centre - side / 2));
  if (start > span.lo) start = evenFloor(span.lo);
  if (start + side < span.hi) start = evenCeil(span.hi) - side;
  return clamp(start);
}

export function squareCrop({
  sourceWidth,
  sourceHeight,
  subject,
}: SquareCropInput): CropRect {
  const width = evenFloor(sourceWidth);
  const height = evenFloor(sourceHeight);
  const short = Math.min(width, height);
  const long = Math.max(width, height);

  /* A box that fails subject.ts's own check says nothing reliable about
     where the product is (it never clamps one), so it is not trusted here
     either: the crop falls back to the centre. */
  if (!subject || !isSubjectBox(subject)) {
    return {
      x: evenFloor((width - short) / 2),
      y: evenFloor((height - short) / 2),
      width: short,
      height: short,
    };
  }

  const held = withMotion(subject);
  const xs: Span = {
    lo: Math.floor(held.x * width),
    hi: Math.ceil((held.x + held.w) * width),
  };
  const ys: Span = {
    lo: Math.floor(held.y * height),
    hi: Math.ceil((held.y + held.h) * height),
  };
  const needed = Math.max(
    evenCeil(xs.hi) - evenFloor(xs.lo),
    evenCeil(ys.hi) - evenFloor(ys.lo),
  );

  let side = short;
  if (needed > short) {
    const margin = 2 * Math.round(SUBJECT_CROP_MARGIN * short);
    side = Math.min(evenCeil(long), evenCeil(needed + margin));
  } else {
    const margin = Math.round(SUBJECT_CROP_MARGIN * short);
    xs.lo = Math.max(0, xs.lo - margin);
    xs.hi = Math.min(width, xs.hi + margin);
    ys.lo = Math.max(0, ys.lo - margin);
    ys.hi = Math.min(height, ys.hi + margin);
    /* With the margin the box may no longer fit the short side; it is
       dropped rather than letting it push the product out. */
    if (
      evenCeil(xs.hi) - evenFloor(xs.lo) > short ||
      evenCeil(ys.hi) - evenFloor(ys.lo) > short
    ) {
      xs.lo = Math.floor(held.x * width);
      xs.hi = Math.ceil((held.x + held.w) * width);
      ys.lo = Math.floor(held.y * height);
      ys.hi = Math.ceil((held.y + held.h) * height);
    }
  }

  return {
    x: placeAxis(side, width, xs),
    y: placeAxis(side, height, ys),
    width: side,
    height: side,
  };
}

function withMotion(subject: SubjectBox): SubjectBox {
  const dx = subject.w * SUBJECT_MOTION_ALLOWANCE;
  const dy = subject.h * SUBJECT_MOTION_ALLOWANCE;
  const x = Math.max(0, subject.x - dx);
  const y = Math.max(0, subject.y - dy);
  return {
    x,
    y,
    w: Math.min(1, subject.x + subject.w + dx) - x,
    h: Math.min(1, subject.y + subject.h + dy) - y,
  };
}

/**
 * Why `crop` could not be squareCrop's answer for a clip of `source`'s size,
 * or null when it could. A crop worked out for another size is applied
 * without complaint by ffmpeg and cuts the product (V2 tournament probe 4: a
 * 1080x1920 crop on a 720x1280 clip lost the top of the box), so compose
 * refuses one before it runs.
 */
export function cropProblem(
  crop: CropRect,
  source: { width: number; height: number },
): string | null {
  const width = evenFloor(source.width);
  const height = evenFloor(source.height);
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  const size = `${crop.width}x${crop.height}+${crop.x}+${crop.y}`;
  const values = [crop.x, crop.y, crop.width, crop.height];
  if (!values.every((v) => Number.isInteger(v) && v % 2 === 0))
    return `crop ${size} is not on the even pixel grid`;
  if (crop.width !== crop.height) return `crop ${size} is not square`;
  if (crop.width < short || crop.width > evenCeil(long))
    return `crop ${size} does not suit a ${source.width}x${source.height} clip`;
  const axisFits = (start: number, dim: number) =>
    crop.width > dim
      ? start === -evenCeil((crop.width - dim) / 2)
      : start >= 0 && start + crop.width <= dim;
  if (!axisFits(crop.x, width) || !axisFits(crop.y, height))
    return `crop ${size} falls outside a ${source.width}x${source.height} clip`;
  return null;
}

/** True when the crop lies wholly inside the source frame, so a plain
 *  ffmpeg crop does it; false means compose fills the overhang. */
export function cropFitsSource(
  crop: CropRect,
  source: { width: number; height: number },
): boolean {
  return (
    crop.x >= 0 &&
    crop.y >= 0 &&
    crop.x + crop.width <= source.width &&
    crop.y + crop.height <= source.height
  );
}

/** Whether every pixel of `subject` (shares of the source) is inside
 *  `crop`. The invariant squareCrop keeps; the tests and the job's own
 *  check use it. */
export function cropHoldsSubject(
  crop: CropRect,
  source: { width: number; height: number },
  subject: SubjectBox,
): boolean {
  return (
    crop.x <= Math.floor(subject.x * source.width) &&
    crop.y <= Math.floor(subject.y * source.height) &&
    crop.x + crop.width >= Math.ceil((subject.x + subject.w) * source.width) &&
    crop.y + crop.height >= Math.ceil((subject.y + subject.h) * source.height)
  );
}

/**
 * The photo's subject box carried into the clip's frame, assuming the
 * provider fills its frame from the photo the way CSS object-fit: cover
 * does (scaled to cover, centred). Returns null when the product falls
 * outside the frame altogether; a box the cover cut is clipped to the
 * frame, which is what the clip can still show.
 */
export function subjectInClipFrame(
  subject: SubjectBox,
  photo: { width: number; height: number },
  clip: { width: number; height: number },
): SubjectBox | null {
  const scale = Math.max(clip.width / photo.width, clip.height / photo.height);
  const offsetX = (clip.width - photo.width * scale) / 2;
  const offsetY = (clip.height - photo.height * scale) / 2;
  const left = (subject.x * photo.width * scale + offsetX) / clip.width;
  const top = (subject.y * photo.height * scale + offsetY) / clip.height;
  const right =
    ((subject.x + subject.w) * photo.width * scale + offsetX) / clip.width;
  const bottom =
    ((subject.y + subject.h) * photo.height * scale + offsetY) / clip.height;
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const w = Math.min(1, right) - x;
  const h = Math.min(1, bottom) - y;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}
