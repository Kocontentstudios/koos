import type { VideoKind } from "@/lib/video/contract";

const slug = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** "zobo-republic-video-9x16-1a2b3c4d.mp4": the brand, what it is, its
 *  shape and enough of the id to tell two apart. ASCII only, so the
 *  Content-Disposition header never needs encoding. */
export function videoFileName({
  brandName,
  kind,
  aspect,
  id,
}: {
  brandName: string;
  kind: VideoKind;
  aspect: string;
  id: string;
}): string {
  const brand = slug(brandName) || "ko";
  const what = kind === "slideshow" ? "slideshow" : "video";
  const shape = aspect.replace(":", "x");
  return `${brand}-${what}-${shape}-${id.slice(0, 8)}.mp4`;
}
