"use client";

import Link from "next/link";
import { VideoGallery } from "@/components/video/video-gallery";

/**
 * The brand's videos under its designs. Hidden until there is one, as the
 * designs above are; VideoGallery renders nothing with FEATURE_KO_VIDEO off.
 */
export function BrandVideos({ brandId }: { brandId: string }) {
  return (
    <VideoGallery
      brandId={brandId}
      heading="Videos"
      hideWhenEmpty
      className="mt-6 rounded-xl border border-[var(--border)] p-6 sm:p-8"
      action={
        <Link
          href="/design-studio"
          className="text-[13px] text-[var(--text-muted)] transition-colors hover:text-foreground"
        >
          Make one in Design Studio
        </Link>
      }
    />
  );
}
