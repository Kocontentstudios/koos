"use client";

import { useEffect, useRef, useState } from "react";
import {
  DIRECTIONS_POPUP_CLASS,
  DIRECTIONS_SCROLL_CLASS,
} from "@/components/design/directions/design-directions-dialog";
import { FlowChromeProvider } from "@/components/design/directions/flow-heading";
import { useDesignImageUpload } from "@/components/design/directions/use-design-image-upload";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { VideoAspect } from "@/lib/ai/video/types";
import { cn } from "@/lib/utils";
import {
  type GenerateProductVideoBody,
  VIDEO_FAILURE_COPY,
} from "@/lib/video/contract";
import { startVideo } from "./api";
import { startFailureLine } from "./copy";
import { endCardContactFor } from "./end-card-contact";
import { useKoVideo } from "./flag-context";
import { useVideoJobs } from "./jobs-context";
import {
  type AttachedBrief,
  type MakeVideoPhase,
  MakeVideoView,
} from "./make-video-view";
import { useBrandContacts } from "./use-brand-contacts";
import { useRateLimit } from "./use-rate-limit";

/** Where the dialog is in its one video, read from the shared job state so
 *  a wait closed and reopened (or picked up after a reload) is the same
 *  wait, never a second submit. */
export function phaseFor(
  videoId: string | null,
  jobs: ReturnType<typeof useVideoJobs>,
): MakeVideoPhase {
  if (!videoId) return { phase: "compose" };
  const live = jobs.live.find((job) => job.videoId === videoId);
  if (live) {
    return {
      phase: "waiting",
      kind: live.kind,
      aspect: live.aspect,
      stage: live.progress?.stage ?? null,
      startedAt: live.startedAt,
    };
  }
  const done = jobs.finished.find((f) => f.video.id === videoId);
  if (done) return { phase: "done", video: done.video };
  const failed = jobs.failed.find((f) => f.videoId === videoId);
  if (failed) return { phase: "failed", error: failed.error };
  return { phase: "compose" };
}

export interface MakeVideoDialogProps {
  brandId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The studio's prompt, carried over so nothing is typed twice. */
  initialPrompt?: string;
  brief?: AttachedBrief | null;
  /** Opens on this video's wait or result instead of a new one. */
  follow?: string | null;
}

/**
 * "Make a video" from a product photo, a brief, or both. One submit makes
 * one job; the wait, result and failure all follow that job through the
 * dashboard-wide poller, so closing the dialog never stops the video.
 */
export function MakeVideoDialog({
  brandId,
  open,
  onOpenChange,
  initialPrompt = "",
  brief: givenBrief = null,
  follow = null,
}: MakeVideoDialogProps) {
  const { monthlyLimit } = useKoVideo();
  const jobs = useVideoJobs();
  const upload = useDesignImageUpload(brandId);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [brief, setBrief] = useState<AttachedBrief | null>(givenBrief);
  const [aspect, setAspect] = useState<VideoAspect>("9:16");
  const [videoId, setVideoId] = useState<string | null>(follow);
  const [submitting, setSubmitting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [quota, setQuota] = useState<{
    limit: number;
    resetsAt: string;
  } | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  /* Kept by video, so a wait reopened from the gallery after another photo
     was picked never shows the wrong product. */
  const [submittedPhoto, setSubmittedPhoto] = useState<{
    videoId: string;
    url: string;
  } | null>(null);
  const rateLimitSeconds = useRateLimit("product");
  const brandContacts = useBrandContacts(brandId, open);
  /* Null until the owner touches the field: until then it shows the
     profile's best contact, and once they have, a late profile read never
     overwrites what they chose. */
  const [typedContact, setTypedContact] = useState<string | null>(null);
  const [noContact, setNoContact] = useState(false);
  const [contactError, setContactError] = useState<string | null>(null);
  const contactInput = useRef<HTMLInputElement>(null);
  /* What each video was asked for, so "Try again" after a failure on our
     side resends exactly that, not whatever the form holds now. */
  const sentBodies = useRef(new Map<string, GenerateProductVideoBody>());
  const [retrying, setRetrying] = useState(false);

  const contact =
    typedContact ??
    (brandContacts.state.status === "ready"
      ? (brandContacts.state.contacts[0]?.value ?? "")
      : "");

  /* Each opening starts from what the opener hands over: the studio's
     current words and brief, or the video a card asked to follow. Only on
     the opening itself: a parent re-render while open must not wipe what
     the owner is typing. */
  const opener = useRef({ initialPrompt, givenBrief, follow });
  opener.current = { initialPrompt, givenBrief, follow };
  useEffect(() => {
    if (!open) return;
    const given = opener.current;
    setVideoId(given.follow);
    setStartError(null);
    if (!given.follow) {
      setPrompt(given.initialPrompt);
      setBrief(given.givenBrief);
    }
  }, [open]);

  function formBody(): GenerateProductVideoBody {
    const words = prompt.trim();
    const endCardContact = endCardContactFor(contact, noContact);
    return {
      brandId,
      kind: "product",
      aspect,
      ...(upload.state.status === "ready"
        ? { imageKey: upload.state.key }
        : {}),
      ...(brief ? { briefId: brief.id } : {}),
      ...(words ? { prompt: words } : {}),
      ...(endCardContact ? { endCardContact } : {}),
    };
  }

  /** Sends one start. Returns false when it did not start, with the reason
   *  already set where the compose step shows it. */
  async function send(
    body: GenerateProductVideoBody,
    photoUrl: string | null,
  ): Promise<boolean> {
    const outcome = await startVideo(body);
    if (outcome.ok) {
      sentBodies.current.set(outcome.videoId, body);
      jobs.track({
        jobId: outcome.jobId,
        videoId: outcome.videoId,
        brandId,
        kind: "product",
        aspect: body.aspect,
      });
      setVideoId(outcome.videoId);
      if (photoUrl)
        setSubmittedPhoto({ videoId: outcome.videoId, url: photoUrl });
      setRemaining((r) => (r === null ? null : Math.max(0, r - 1)));
      return true;
    }
    if (outcome.reason === "quota") {
      setQuota({
        limit: outcome.limit || monthlyLimit,
        resetsAt: outcome.resetsAt,
      });
      setRemaining(0);
    } else if (outcome.reason === "rate_limited") {
      jobs.noteRateLimit("product", outcome.retryAfterSeconds);
    } else if (outcome.reason === "contact") {
      setContactError(outcome.message);
      focusContactSoon();
    } else {
      setStartError(startFailureLine(outcome.reason));
    }
    return false;
  }

  async function submit() {
    if (submitting) return;
    setSubmitting(true);
    setStartError(null);
    setContactError(null);
    await send(
      formBody(),
      upload.state.status === "ready" ? upload.state.image.previewUrl : null,
    );
    setSubmitting(false);
  }

  async function retrySame() {
    const body = videoId ? sentBodies.current.get(videoId) : undefined;
    if (!body || retrying) return;
    const failedId = videoId;
    setRetrying(true);
    setStartError(null);
    setContactError(null);
    const photo =
      submittedPhoto && submittedPhoto.videoId === failedId
        ? submittedPhoto.url
        : null;
    const started = await send(body, photo);
    setRetrying(false);
    if (started && failedId) jobs.dismissFailure(failedId);
    /* Refused before it started: the reason sits in the form, which still
       holds what the owner can change. */
    if (!started) setVideoId(null);
  }

  function focusContactSoon() {
    setTimeout(() => contactInput.current?.focus(), 0);
  }

  function editContact(value: string) {
    setTypedContact(value);
    setContactError(null);
  }

  function chooseNoContact(none: boolean) {
    setTypedContact(contact);
    setNoContact(none);
    setContactError(null);
  }

  function chooseAspect(next: VideoAspect) {
    setAspect(next);
    /* The fit is measured per format: a contact too long for one may fit
       another, so the old refusal no longer holds. */
    setContactError(null);
  }

  function backToCompose() {
    const failure = phaseFor(videoId, jobs);
    setVideoId(null);
    setStartError(null);
    if (
      failure.phase === "failed" &&
      failure.error === VIDEO_FAILURE_COPY.contact
    ) {
      setContactError(VIDEO_FAILURE_COPY.contact);
      focusContactSoon();
    }
  }

  function makeAnother() {
    backToCompose();
    upload.clear();
  }

  const view = phaseFor(videoId, jobs);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          DIRECTIONS_POPUP_CLASS,
          "sm:max-w-[min(40rem,calc(100%-2rem))]",
        )}
      >
        <div className={DIRECTIONS_SCROLL_CLASS}>
          <FlowChromeProvider value="dialog">
            <MakeVideoView
              view={view}
              upload={upload.state}
              prompt={prompt}
              brief={brief}
              aspect={aspect}
              monthlyLimit={quota?.limit ?? monthlyLimit}
              remaining={remaining}
              quotaResetsAt={quota?.resetsAt ?? null}
              submitting={submitting}
              filmingPhotoUrl={
                submittedPhoto && submittedPhoto.videoId === videoId
                  ? submittedPhoto.url
                  : null
              }
              startError={startError}
              rateLimitSeconds={rateLimitSeconds}
              contacts={brandContacts.state}
              contact={contact}
              noContact={noContact}
              contactError={contactError}
              contactInputRef={contactInput}
              onContact={editContact}
              onNoContact={chooseNoContact}
              onRetryContacts={brandContacts.retry}
              canRetrySame={videoId ? sentBodies.current.has(videoId) : false}
              retrying={retrying}
              onRetrySame={() => void retrySame()}
              onFile={upload.select}
              onRemoveImage={upload.clear}
              onRetryUpload={upload.retry}
              onPrompt={setPrompt}
              onClearBrief={() => setBrief(null)}
              onAspect={chooseAspect}
              onSubmit={() => void submit()}
              onClose={() => onOpenChange(false)}
              onMakeAnother={makeAnother}
              onTryAgain={backToCompose}
            />
          </FlowChromeProvider>
        </div>
      </DialogContent>
    </Dialog>
  );
}
