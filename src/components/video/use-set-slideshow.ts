"use client";

import { useEffect, useState } from "react";
import type { SerializedVideo } from "@/lib/video/contract";
import { listVideos } from "./api";

/* A few, so a newer failed or still-pending attempt does not hide an
   older one that finished. */
const LOOKBACK = 5;

/* One read per set for the page's life, shared by the set's card and its
   viewer. A failed read is dropped so the next mount asks again. */
const reads = new Map<string, Promise<SerializedVideo | null>>();

export function forgetSetSlideshows() {
  reads.clear();
}

function readSetSlideshow(
  brandId: string,
  setId: string,
): Promise<SerializedVideo | null> {
  const key = `${brandId}:${setId}`;
  const known = reads.get(key);
  if (known) return known;
  const read = listVideos(brandId, fetch, { setId, limit: LOOKBACK }).then(
    (outcome) => {
      if (!outcome.ok) {
        reads.delete(key);
        return null;
      }
      return (
        outcome.videos.find(
          (v) =>
            v.kind === "slideshow" &&
            v.setId === setId &&
            v.status === "succeeded",
        ) ?? null
      );
    },
  );
  reads.set(key, read);
  return read;
}

/**
 * The newest finished slideshow of this set from an earlier visit, so the
 * set offers "Play video" after a reload, not only after a job this tab
 * watched. Null while unknown: the set then offers "Turn into video", which
 * is still true.
 */
export function useSetSlideshow(
  brandId: string,
  setId: string,
  active: boolean,
): SerializedVideo | null {
  const [video, setVideo] = useState<SerializedVideo | null>(null);
  useEffect(() => {
    if (!active) return;
    let stale = false;
    void readSetSlideshow(brandId, setId).then((found) => {
      if (!stale) setVideo(found);
    });
    return () => {
      stale = true;
    };
  }, [active, brandId, setId]);
  return video;
}
