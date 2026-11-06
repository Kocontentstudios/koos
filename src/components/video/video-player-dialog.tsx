"use client";

import {
  DIRECTIONS_POPUP_CLASS,
  DIRECTIONS_SCROLL_CLASS,
} from "@/components/design/directions/design-directions-dialog";
import { FlowTitle } from "@/components/design/directions/flow-heading";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { SerializedVideo } from "@/lib/video/contract";
import { VideoResult } from "./video-player";

/** A video from a gallery, opened on its own. */
export function VideoPlayerDialog({
  video,
  onClose,
}: {
  video: SerializedVideo | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={video !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={cn(
          DIRECTIONS_POPUP_CLASS,
          "sm:max-w-[min(44rem,calc(100%-2rem))]",
        )}
      >
        <div className={DIRECTIONS_SCROLL_CLASS}>
          {video ? (
            <>
              <div className="pr-8 pb-4 max-sm:pr-14">
                <FlowTitle>
                  {video.kind === "slideshow" ? "Slideshow" : "Product video"}
                </FlowTitle>
              </div>
              <VideoResult video={video} />
              <DialogFooter className="mt-4 max-sm:rounded-b-none max-sm:pb-10">
                <Button type="button" onClick={onClose} className="max-sm:h-11">
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
