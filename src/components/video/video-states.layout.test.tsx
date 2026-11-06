// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Browser, Page } from "playwright";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DIRECTIONS_POPUP_CLASS,
  DIRECTIONS_SCROLL_CLASS,
} from "@/components/design/directions/design-directions-dialog";
import { FlowChromeProvider } from "@/components/design/directions/flow-heading";
import type { DesignImageUpload } from "@/components/design/directions/use-design-image-upload";
import {
  BRAND,
  frameRow,
  frameRows,
} from "@/components/design/sequence/fixtures";
import {
  buildSet,
  type DesignSet,
} from "@/components/design/sequence/set-model";
import { DIALOG_CONTENT_CLASS } from "@/components/ui/dialog";
import {
  appCssFor,
  launchChromium,
  pageHtml,
} from "@/lib/testing/browser-layout";
import { cn } from "@/lib/utils";
import { VIDEO_FAILURE_COPY } from "@/lib/video/contract";
import { POSTER, VideoOn, videoRow } from "./fixtures";
import type { FailedVideo, LiveVideoJob } from "./jobs-context";
import {
  MakeVideoView,
  type MakeVideoViewProps,
  REVEAL_FOOTER,
} from "./make-video-view";
import { slideshowReadiness, TurnIntoVideoView } from "./turn-into-video";
import { VideoGalleryView } from "./video-gallery";

/* What a gallery on the studio page holds, for the whole-page shot. */
const gallery = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("./use-brand-videos", () => ({ useBrandVideos: () => gallery.value }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, refresh() {} }),
}));
vi.mock("sonner", () => ({ toast: { success() {}, error() {} } }));
vi.mock("@/lib/analytics/posthog-client", () => ({ captureEvent() {} }));
vi.mock("@/components/design/use-design-generation", () => ({
  useDesignGeneration: () => ({
    pending: false,
    progressLabel: null,
    stage: null,
    progress: null,
    jobStage: null,
    error: null,
    partial: null,
    failedCount: 0,
    failedIds: [],
    generations: [],
    generate() {},
    retry() {},
    reset() {},
  }),
}));
vi.mock("@/app/(dashboard)/design-studio/context-picker", () => ({
  ContextPicker: () => null,
  toAttachmentRefs: () => [],
}));

import { DesignStudioClient } from "@/app/(dashboard)/design-studio/design-studio-client";

/* Screenshots for the critic land here when asked for; the layout checks
   run either way. */
const SHOTS_DIR = process.env.VIDEO_SHOTS_DIR;
const WIDTHS = [375, 1280] as const;
const NOW = Date.parse("2026-11-04T10:01:12.000Z");
const STARTED = NOW - 72_000;
const noop = () => {};

const PRODUCT_PHOTO =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="#f3efe6"/><rect x="300" y="200" width="200" height="460" rx="40" fill="#f4c24d"/><rect x="340" y="130" width="120" height="90" rx="16" fill="#2d6a4f"/></svg>',
  );

const IDLE: DesignImageUpload = { status: "idle", rejection: null };
const READY: DesignImageUpload = {
  status: "ready",
  key: "design-images/b/mango.png",
  image: {
    name: "mango-juice.png",
    bytes: 482_000,
    previewUrl: PRODUCT_PHOTO,
    width: 800,
    height: 800,
  },
};
const UPLOADING: DesignImageUpload = {
  status: "uploading",
  fraction: 0.42,
  image: { ...READY.image, width: null, height: null },
};

const BASE: MakeVideoViewProps = {
  view: { phase: "compose" },
  upload: IDLE,
  prompt: "",
  brief: null,
  aspect: "9:16",
  monthlyLimit: 20,
  remaining: null,
  quotaResetsAt: null,
  submitting: false,
  startError: null,
  contacts: {
    status: "ready",
    contacts: [
      { channel: "whatsapp", value: "WhatsApp 0809 111 2222" },
      { channel: "instagram", value: "@lagosloom" },
      { channel: "web", value: "lagosloom.ng" },
    ],
  },
  contact: "WhatsApp 0809 111 2222",
  noContact: false,
  contactError: null,
  onContact: noop,
  onNoContact: noop,
  onRetryContacts: noop,
  now: NOW,
  onFile: noop,
  onRemoveImage: noop,
  onRetryUpload: noop,
  onPrompt: noop,
  onClearBrief: noop,
  onAspect: noop,
  onSubmit: noop,
  onClose: noop,
  onMakeAnother: noop,
  onTryAgain: noop,
};

function dialog(props: Partial<MakeVideoViewProps>): ReactElement {
  return (
    <div
      role="dialog"
      className={cn(
        DIALOG_CONTENT_CLASS,
        DIRECTIONS_POPUP_CLASS,
        "sm:max-w-[min(40rem,calc(100%-2rem))]",
      )}
    >
      <div data-scroller className={DIRECTIONS_SCROLL_CLASS}>
        <FlowChromeProvider value="static">
          <MakeVideoView {...BASE} {...props} />
        </FlowChromeProvider>
      </div>
    </div>
  );
}

function liveJob(overrides: Partial<LiveVideoJob>): LiveVideoJob {
  return {
    jobId: "j",
    videoId: "v",
    brandId: BRAND,
    kind: "product",
    aspect: "9:16",
    startedAt: STARTED,
    progress: { stage: "submitted", message: "" },
    ...overrides,
  };
}

const FAILED: FailedVideo = {
  jobId: "jf",
  videoId: "vf",
  brandId: BRAND,
  kind: "product",
  aspect: "9:16",
  startedAt: STARTED,
  error: VIDEO_FAILURE_COPY.transient,
};

const READY_VIDEOS = [
  videoRow({ id: "a" }),
  videoRow({
    id: "b",
    aspect: "16:9",
    width: 1920,
    height: 1080,
    headline: "Launch week",
  }),
  videoRow({
    id: "c",
    kind: "slideshow",
    aspect: "4:5",
    width: 1080,
    height: 1350,
    durationS: 11,
    hasAudio: false,
    headline: null,
  }),
  videoRow({ id: "d", aspect: "1:1", width: 1080, height: 1080 }),
];

function page(children: ReactElement): ReactElement {
  return (
    <main className="mx-auto w-full max-w-[960px] px-4 py-6">{children}</main>
  );
}

function galleryView(
  props: Partial<Parameters<typeof VideoGalleryView>[0]>,
): ReactElement {
  return page(
    <VideoGalleryView
      state={{ status: "ready", videos: [] }}
      live={[]}
      failed={[]}
      onMakeVideo={noop}
      onOpenVideo={noop}
      onOpenJob={noop}
      onTryAgain={noop}
      onDismiss={noop}
      onRetryList={noop}
      {...props}
    />,
  );
}

function setOf(rows = frameRows(5)): DesignSet {
  return buildSet(BRAND, rows) as DesignSet;
}

function slideshow(
  props: Partial<Parameters<typeof TurnIntoVideoView>[0]>,
): ReactElement {
  return page(
    <div className="flex flex-col gap-6">
      <div className="rounded-xl border p-4">
        <TurnIntoVideoView
          variant="full"
          readiness={slideshowReadiness(setOf())}
          liveStage={undefined}
          done={false}
          starting={false}
          error={null}
          onStart={noop}
          onPlay={noop}
          {...props}
        />
      </div>
      <div className="grid w-[200px] grid-cols-1">
        <TurnIntoVideoView
          variant="card"
          readiness={slideshowReadiness(setOf())}
          liveStage={undefined}
          done={false}
          starting={false}
          error={null}
          onStart={noop}
          onPlay={noop}
          {...props}
        />
      </div>
    </div>,
  );
}

function studio(): ReactElement {
  gallery.value = {
    state: { status: "ready", videos: READY_VIDEOS.slice(0, 3) },
    live: [liveJob({ jobId: "l1", videoId: "l1" })],
    failed: [],
    retry: noop,
  };
  const pending = frameRows(5);
  pending[4] = frameRow(4, { status: "pending", url: null });
  return (
    <VideoOn>
      {page(
        <DesignStudioClient
          brandId={BRAND}
          brandName="Lagos Loom"
          initialGenerations={frameRows(5).map((row) => ({
            ...row,
            url: POSTER,
          }))}
        />,
      )}
    </VideoOn>
  );
}

const STATES: [string, () => ReactElement][] = [
  ["01-compose-empty", () => dialog({})],
  [
    "02-compose-photo-uploading",
    () => dialog({ upload: UPLOADING, prompt: "Cold-pressed mango juice" }),
  ],
  [
    "03-compose-ready-feed-brief",
    () =>
      dialog({
        upload: READY,
        prompt: "Our new cold-pressed mango juice. Order on WhatsApp.",
        brief: { id: "b1", label: "November launch: mango juice" },
        aspect: "1:1",
        remaining: 14,
      }),
  ],
  [
    "04-compose-submitting",
    () => dialog({ upload: READY, prompt: "Mango juice", submitting: true }),
  ],
  [
    "05-compose-rate-limited",
    () => dialog({ prompt: "Mango juice", rateLimitSeconds: 1140 }),
  ],
  [
    "06-compose-quota-used-up",
    () =>
      dialog({
        prompt: "Mango juice",
        remaining: 0,
        quotaResetsAt: "2026-12-01T00:00:00.000Z",
      }),
  ],
  [
    "07-wait-planning",
    () =>
      dialog({
        view: {
          phase: "waiting",
          kind: "product",
          aspect: "9:16",
          stage: "planning",
          startedAt: NOW - 9_000,
        },
      }),
  ],
  [
    "08-wait-filming",
    () =>
      dialog({
        filmingPhotoUrl: PRODUCT_PHOTO,
        view: {
          phase: "waiting",
          kind: "product",
          aspect: "9:16",
          stage: "submitted",
          startedAt: STARTED,
        },
      }),
  ],
  [
    "09-wait-adding-brand",
    () =>
      dialog({
        view: {
          phase: "waiting",
          kind: "product",
          aspect: "16:9",
          stage: "composing",
          startedAt: NOW - 151_000,
        },
      }),
  ],
  ["10-result", () => dialog({ view: { phase: "done", video: videoRow() } })],
  [
    "11-result-suspect-watermark",
    () =>
      dialog({
        view: {
          phase: "done",
          video: videoRow({
            fidelity: "suspect",
            watermark: "SynthID",
            aspect: "1:1",
            width: 1080,
            height: 1080,
          }),
        },
      }),
  ],
  [
    "12-failed-our-side",
    () =>
      dialog({
        view: { phase: "failed", error: VIDEO_FAILURE_COPY.transient },
      }),
  ],
  [
    "13-failed-refused",
    () =>
      dialog({ view: { phase: "failed", error: VIDEO_FAILURE_COPY.refused } }),
  ],
  [
    "12b-failed-our-side-retry-same",
    () =>
      dialog({
        view: { phase: "failed", error: VIDEO_FAILURE_COPY.compose },
        canRetrySame: true,
        onRetrySame: noop,
      }),
  ],
  [
    "13b-failed-contact",
    () =>
      dialog({ view: { phase: "failed", error: VIDEO_FAILURE_COPY.contact } }),
  ],
  [
    "24-contact-prefilled",
    () => dialog({ upload: READY, prompt: "Cold-pressed mango juice" }),
  ],
  [
    "25-contact-edited",
    () =>
      dialog({
        upload: READY,
        prompt: "Cold-pressed mango juice",
        contact: "Call/WhatsApp 0809 111 2222",
      }),
  ],
  [
    "26-contact-none",
    () =>
      dialog({
        upload: READY,
        prompt: "Cold-pressed mango juice",
        noContact: true,
      }),
  ],
  [
    "26b-contact-long-number",
    () =>
      dialog({
        upload: READY,
        prompt: "Private dining for 10",
        contact: "WhatsApp +234 803 555 0142",
      }),
  ],
  [
    "27-contact-refused",
    () =>
      dialog({
        upload: READY,
        prompt: "Cold-pressed mango juice",
        contact: "Call/WhatsApp +234 809 111 2222",
        contactError:
          'Contact on the end card "Call/WhatsApp +234 809 111 2222" is too long for one line of the end card in this format. Shorten it, for example to the number or handle alone.',
      }),
  ],
  [
    "28-contact-loading",
    () =>
      dialog({
        upload: READY,
        prompt: "Cold-pressed mango juice",
        contacts: { status: "loading" },
        contact: "",
      }),
  ],
  [
    "29-contact-profile-empty",
    () =>
      dialog({
        upload: READY,
        prompt: "Cold-pressed mango juice",
        contacts: { status: "ready", contacts: [] },
        contact: "",
      }),
  ],
  [
    "30-contact-profile-error",
    () =>
      dialog({
        upload: READY,
        prompt: "Cold-pressed mango juice",
        contacts: { status: "error", retrying: false },
        contact: "",
      }),
  ],
  ["14-gallery-loading", () => galleryView({ state: { status: "loading" } })],
  ["15-gallery-empty", () => galleryView({})],
  [
    "16-gallery-error",
    () => galleryView({ state: { status: "error", retrying: false } }),
  ],
  [
    "17-gallery-ready",
    () =>
      galleryView({
        state: { status: "ready", videos: READY_VIDEOS },
        live: [
          liveJob({ jobId: "l1", videoId: "l1" }),
          liveJob({
            jobId: "l2",
            videoId: "l2",
            kind: "slideshow",
            aspect: "4:5",
            progress: { stage: "composing", message: "" },
          }),
        ],
        failed: [FAILED],
      }),
  ],
  ["18-slideshow-ready", () => slideshow({})],
  ["19-slideshow-making", () => slideshow({ liveStage: "composing" })],
  ["20-slideshow-rate-limited", () => slideshow({ rateLimitSeconds: 290 })],
  ["21-slideshow-done", () => slideshow({ done: true })],
  [
    "22-slideshow-building-set",
    () => {
      const rows = frameRows(5);
      rows[4] = frameRow(4, { status: "pending", url: null });
      return slideshow({ readiness: slideshowReadiness(setOf(rows)) });
    },
  ],
  ["23-studio-with-video", studio],
];

let browser: Browser;
beforeAll(async () => {
  browser = await launchChromium();
  if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });
});
afterAll(async () => {
  await browser?.close();
});

interface Measured {
  pageOverflow: number;
  scrollerOverflow: number;
  offscreen: string[];
  smallTargets: string[];
  clips: PlayedClip[];
}

interface PlayedClip {
  readyState: number;
  videoWidth: number;
  /** The player's box against its frame's: a control bar narrower than the
   *  poster would show here. */
  playerWidth: number;
  frameWidth: number;
}

/* The fixtures' clip URLs point nowhere, and a static page has no mp4 to
   hand. So each <video> is given a real clip recorded in the page itself
   (the poster drawn onto a canvas, through MediaRecorder): the player then
   lays out and paints a decoded frame with its native controls, which a
   src that never loads does not. It is WebM because Chromium's open build
   does not encode H.264; the element and its controls are the same. */
async function playRealClips(tab: Page): Promise<PlayedClip[]> {
  return tab.evaluate(async () => {
    const played: PlayedClip[] = [];
    for (const video of document.querySelectorAll<HTMLVideoElement>("video")) {
      const frame = video.parentElement as HTMLElement;
      const box = frame.getBoundingClientRect();
      const canvas = document.createElement("canvas");
      canvas.width = 360;
      canvas.height = Math.round((360 * box.height) / box.width);
      const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
      const poster = new Image();
      poster.src = video.poster;
      await poster.decode().catch(() => {});
      const recorder = new MediaRecorder(canvas.captureStream(30), {
        mimeType: "video/webm;codecs=vp8",
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise((done) => {
        recorder.onstop = done;
      });
      recorder.start();
      const started = performance.now();
      await new Promise<void>((done) => {
        const draw = () => {
          const t = (performance.now() - started) / 1000;
          ctx.drawImage(poster, 0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "rgba(255,255,255,0.85)";
          ctx.fillRect(0, canvas.height - 6, canvas.width * Math.min(1, t), 6);
          if (t < 1.2) requestAnimationFrame(draw);
          else done();
        };
        draw();
      });
      recorder.stop();
      await stopped;
      video.removeAttribute("poster");
      video.src = URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
      await new Promise((done) => {
        video.onloadeddata = done;
        video.onerror = done;
      });
      video.currentTime = 0.6;
      await new Promise((done) => {
        video.onseeked = done;
        setTimeout(done, 2000);
      });
      played.push({
        readyState: video.readyState,
        videoWidth: video.videoWidth,
        playerWidth: video.getBoundingClientRect().width,
        frameWidth: frame.clientWidth,
      });
    }
    return played;
  });
}

async function measure(
  name: string,
  element: ReactElement,
  width: number,
): Promise<Measured> {
  const markup = renderToStaticMarkup(element);
  const tab = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await tab.setContent(pageHtml(markup, await appCssFor(markup), "light"), {
      waitUntil: "load",
    });
    await tab.evaluate(() => document.fonts.ready);
    const clips = await playRealClips(tab);
    const measured = await tab.evaluate((phone) => {
      const root = document.documentElement;
      const scroller = document.querySelector<HTMLElement>("[data-scroller]");
      const offscreen = [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 && (r.right > window.innerWidth + 0.5 || r.left < -0.5)
          );
        })
        .filter((el) => !el.closest(".sr-only") && !el.matches(".sr-only"))
        .map(
          (el) =>
            `${el.tagName.toLowerCase()}.${el.className.toString().slice(0, 40)}`,
        );
      const smallTargets = phone
        ? [
            ...document.querySelectorAll<HTMLElement>(
              "[data-scroller] button, [data-scroller] a[href], [data-scroller] label[data-aspect-option], main button, main a[href]",
            ),
          ]
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height < 43.5;
            })
            .map((el) =>
              (el.getAttribute("aria-label") ?? el.textContent ?? "")
                .trim()
                .slice(0, 40),
            )
        : [];
      return {
        pageOverflow: root.scrollWidth - root.clientWidth,
        scrollerOverflow: scroller
          ? scroller.scrollWidth - scroller.clientWidth
          : 0,
        offscreen,
        smallTargets,
      };
    }, width < 640);
    if (SHOTS_DIR) {
      /* Measured as shipped; photographed unrolled, so a state taller than
         the viewport is seen whole rather than cut at the dialog's scroll. */
      await tab.evaluate(() => {
        const placement =
          /^(?:max-sm:|sm:)?(?:fixed|top-|left-|bottom-|inset-|-?translate-|max-h-)/;
        for (const el of document.querySelectorAll<HTMLElement>(
          "[role=dialog]",
        )) {
          /* duration-100 with the initial transition-property of "all"
             would animate the unpinning past the shutter. */
          el.style.transition = "none";
          el.className = el.className
            .split(/\s+/)
            .filter((token) => !placement.test(token))
            .join(" ");
          el.style.position = "relative";
          el.style.margin = "24px auto";
        }
        for (const el of document.querySelectorAll<HTMLElement>(
          "[data-scroller]",
        )) {
          el.style.overflow = "visible";
        }
      });
      await tab.screenshot({
        path: path.join(
          SHOTS_DIR,
          `${name}-${width === 375 ? "375" : "desktop"}.png`,
        ),
        fullPage: true,
      });
    }
    return { ...measured, clips };
  } finally {
    await tab.close();
  }
}

/* Rubric H18: at 375px and at desktop width, nothing scrolls sideways and
   nothing sits past the edge, in every state the video UI can be in. On a
   phone every control is a 44px target (UI spec 11.3). */
describe.each(WIDTHS)("video UI at %ipx", (width) => {
  it.each(STATES)(
    "%s fits with no horizontal scroll",
    async (name, element) => {
      const measured = await measure(name, element(), width);
      expect(measured.pageOverflow).toBeLessThanOrEqual(0);
      expect(measured.scrollerOverflow).toBeLessThanOrEqual(0);
      expect(measured.offscreen).toEqual([]);
      if (name !== "23-studio-with-video")
        expect(measured.smallTargets).toEqual([]);
      for (const clip of measured.clips) {
        expect(clip.readyState).toBeGreaterThanOrEqual(2);
        expect(clip.videoWidth).toBeGreaterThan(0);
        expect(Math.abs(clip.playerWidth - clip.frameWidth)).toBeLessThan(1);
      }
    },
  );
});

/* Integration round 1 B1: a refused start (503 not_configured, the quota
   and rate-limit 429s) must be seen where the owner is looking, the button
   they just pressed. The scroll position is the one the owner pressed from:
   the form scrolled to its end, captured before the refusal existed, then
   kept as React keeps it across the re-render. */
describe.each([
  [375, 812],
  [1440, 900],
] as const)("a refused start at %ix%i", (width, height) => {
  const form = {
    upload: READY,
    prompt: "Our new cold-pressed mango juice. Order on WhatsApp.",
  } satisfies Partial<MakeVideoViewProps>;
  const refusals: [string, Partial<MakeVideoViewProps>, string][] = [
    [
      "not configured",
      {
        startError:
          "Video making is not available right now, on our side. Nothing was charged. Please try again later.",
      },
      "[data-start-error]",
    ],
    [
      "quota used up",
      { remaining: 0, quotaResetsAt: "2026-12-01T00:00:00.000Z" },
      "[data-quota-line]",
    ],
    ["rate limited", { rateLimitSeconds: 2820 }, "[data-rate-limit]"],
  ];

  async function pressedFrom(): Promise<number> {
    const markup = renderToStaticMarkup(dialog(form));
    const tab = await browser.newPage({ viewport: { width, height } });
    try {
      await tab.setContent(pageHtml(markup, await appCssFor(markup), "light"));
      await tab.evaluate(() => document.fonts.ready);
      return await tab.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(
          "[data-scroller]",
        ) as HTMLElement;
        scroller.scrollTop = scroller.scrollHeight;
        return scroller.scrollTop;
      });
    } finally {
      await tab.close();
    }
  }

  it.each(refusals)(
    "shows %s inside the viewport, beside the button",
    async (_name, refusal, selector) => {
      const scrollTop = await pressedFrom();
      const markup = renderToStaticMarkup(dialog({ ...form, ...refusal }));
      const tab = await browser.newPage({ viewport: { width, height } });
      try {
        await tab.setContent(
          pageHtml(markup, await appCssFor(markup), "light"),
        );
        await tab.evaluate(() => document.fonts.ready);
        const boxes = await tab.evaluate(
          ({ top, selector, reveal }) => {
            const scroller = document.querySelector<HTMLElement>(
              "[data-scroller]",
            ) as HTMLElement;
            scroller.scrollTop = top;
            /* What revealFooter does once the refusal renders (its call is
               held by make-video-dialog.test.tsx). */
            document
              .querySelector("[data-compose-footer]")
              ?.scrollIntoView(reveal);
            const line = document.querySelector(selector) as HTMLElement;
            const button = [...document.querySelectorAll("button")].find((b) =>
              b.textContent?.includes("Make video"),
            ) as HTMLElement;
            const visible = scroller.getBoundingClientRect();
            const box = (el: HTMLElement) => {
              const r = el.getBoundingClientRect();
              return { top: r.top, bottom: r.bottom };
            };
            return {
              line: box(line),
              button: box(button),
              view: {
                top: Math.max(0, visible.top),
                bottom: Math.min(window.innerHeight, visible.bottom),
              },
            };
          },
          { top: scrollTop, selector, reveal: REVEAL_FOOTER },
        );
        expect(boxes.line.top).toBeGreaterThanOrEqual(boxes.view.top - 0.5);
        expect(boxes.line.bottom).toBeLessThanOrEqual(boxes.view.bottom + 0.5);
        expect(boxes.button.top).toBeGreaterThanOrEqual(boxes.view.top - 0.5);
        expect(boxes.button.bottom).toBeLessThanOrEqual(
          boxes.view.bottom + 0.5,
        );
        if (SHOTS_DIR)
          await tab.screenshot({
            path: path.join(
              SHOTS_DIR,
              `refused-${_name.replaceAll(" ", "-")}-${width}x${height}.png`,
            ),
          });
      } finally {
        await tab.close();
      }
    },
  );
});
