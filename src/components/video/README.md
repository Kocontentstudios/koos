# KO video: the client (PR 2, unit V4)

The owner-facing side of KO video: "Make a video" from a product photo or
brief, "Turn into video" on a finished set, the wait, the player and the
gallery. It reads only the contract in `src/lib/video/contract.ts`
(`SerializedVideo`, `VideoProgress`, the route and error bodies). Every route
is mocked in its tests; no test calls a provider.

| File | What it is |
| --- | --- |
| `flag-provider.tsx` | Server component in `src/app/(dashboard)/layout.tsx`. Reads `FEATURE_KO_VIDEO` (`koVideoEnabled`) and the monthly allowance (`monthly-limit.ts`), and mounts the one job poller. |
| `flag-context.tsx` | `useKoVideo()`: `{ enabled, monthlyLimit }`. Without a provider it reads off, so an unwired surface shows nothing. |
| `jobs-context.tsx` | `VideoJobsProvider` / `useVideoJobs()`. Polls every open video job on `/api/jobs/[id]` every `VIDEO_LIMITS.clientPollIntervalMs` (30s in a hidden tab). That poll is what moves the job on, so it sits above every dashboard page. Ends in `finished` or `failed`; a toast says so unless a gallery for that brand is on screen (`watchBrand`). |
| `video-jobs.ts` | The jobs this browser started (localStorage, every access guarded, TTL three provider ceilings). Leaving, reloading or another tab picks the same wait back up; a second submit never happens. |
| `api.ts` | `startVideo`, `checkVideoJob`, `listVideos`, `fetchBrandContacts`: each response read into a closed union. A 400 whose `error` is the route's own "Contact on the end card ..." sentence becomes `reason: "contact"`; every other 400 is a closed reason with no server text. |
| `end-card-contact.ts` | The end card's contact, client side (Addendum F): `rankContacts` (WhatsApp, then phone, then a handle, then the website, then email), `brandContactsFrom` (the route's body read strictly), `isContactRefusal`, `contactPreview`, `endCardContactFor`. |
| `end-card-contact-field.tsx` | "Contact on the end card": the field prefilled from the profile, the profile's other contacts as one-tap swaps, "No contact on the end card", the two-line preview (the call to action's pill, the contact under it, or "Nothing under the call to action"; none while the profile loads) and the route's refusal under the field (`role="alert"`, `aria-invalid`, `aria-describedby`). Loading is a `<Skeleton>` in a `role="status"` with text; empty and error each say so, error with a Retry. |
| `use-brand-contacts.ts` | `GET /api/video/brand-contacts?brandId=` once per brand while the dialog is open: loading, error and ready are distinct. |
| `use-rate-limit.ts` | Seconds left on a kind's hourly limit, from the shared `rateLimitedUntil` in the job context. Ticks every 15s and lifts on time, so "Make video" and every "Turn into video" stay disabled until then and come back by themselves. Only the reason is a live region; the countdown beside it is not, so it is not re-announced. |
| `use-set-slideshow.ts` | The newest finished slideshow of a set from an earlier visit (`GET /api/video/generations?brandId=&setId=&limit=5`), one read per set shared by its card and viewer, so a set offers "Play video" after a reload. |
| `copy.ts` | Every line the UI writes. `ownerSafeFailure` lets only `VIDEO_FAILURE_COPY` through; anything else becomes our own transient copy (rubric H3). |
| `make-video-view.tsx` | The dialog's four phases from state alone: compose (photo, words, brief, aspect, end-card contact, cost line), waiting, done, failed. A failure's buttons follow `failureRemedy`: ours resends the same request ("Try again", with "Change something" beside it), an input failure asks for a change, a contact failure returns to the field with the reason under it, an access failure offers only Close. |
| `make-video-dialog.tsx` | Wires the view: upload (`useDesignImageUpload`), the profile's contacts, `POST /api/video/generate` with `endCardContact`, and the phase read from the shared job state by video id (`phaseFor`). Each started video's body is kept by id, so "Try again" resends exactly it. |
| `aspect-choice.tsx` | Native radios: "Reels/TikTok" 9:16, "Feed" 1:1, "YouTube/landscape" 16:9. |
| `video-wait.tsx` | The frame the clip will fill (skeleton, with the photo being filmed), the step strip, the `role="status"` line, and the elapsed clock outside the live region. |
| `video-player.tsx` | `VideoResult`: `<video>` with poster, controls, `playsInline`, no autoplay, not muted; "Download MP4"; sound, watermark and fidelity notes. |
| `video-card.tsx` | Gallery cards: finished (poster, play mark, length), building (its own status line), failed (says why, nothing charged), and pending in another browser. |
| `video-gallery.tsx` | Loading (skeletons), error (retry), empty and the grid are four different screens. |
| `turn-into-video.tsx` | The slideshow entry on the set card and set viewer. No cost line (a slideshow spends no quota); the hourly rate limit is said when hit. Busy per set. |

## Where it shows

- Design Studio: "Make a video" beside "Generate Design", "Your videos" above
  "Your designs", "Turn into video" under each set card and in the set viewer.
- Brand page: "Videos" under "Generated Designs", hidden until there is one.
- Flag off: none of it renders and no video route is called
  (`src/app/(dashboard)/ko-video-pages.test.tsx`,
  `design-studio-client.video.test.tsx`).

## Contact on the end card (Addendum F)

The owner, not code, picks the contact the end card prints. The field opens
prefilled with the profile's best contact (`rankContacts`), the owner can edit
it, swap in another profile contact, or tick "No contact on the end card".
Blank means none, as in the contract. The preview draws the end card's two
lines: a stand-in call to action ("Order now", the real one is written when
the video is planned) in the pill, and the owner's contact verbatim on the
line under it, or nothing.

This follows ownerContact round 1's B11 and B12 fix, which is a V2/V3/V4
contract change: the contact leaves the pill for V2-b's second line (the
`domain` slot), and that line holds `endCardContact` or nothing, never
`brand.websiteUrl`. Until V2 and V3 land that change and CONTRACT.md records
it, this preview describes the agreed end card, not today's V2-b.

The client never judges shape or fit beyond the contract's 40 characters
(`maxLength`): the route does both, in the brand's own font for the chosen
format. Its refusal is shown under the field and cleared when the contact,
"No contact" or the format changes, since the fit is measured per format. A
job that fails with `contact` (the brand's font changed after the route
checked) sends the owner back to the same field with the same reason.

## Routes this unit reads from V3

- `GET /api/video/generations?brandId=[&setId=&limit=]` answering
  `{ videos: SerializedVideo[] }`, newest first, URLs minted per request.
  V3-a ships it; the contract does not name it yet (V4 critic finding 3,
  a contract change for the integrator). Until it lands the gallery shows its
  error state with a retry, never an empty one.
- `GET /api/video/brand-contacts?brandId=` answering `VideoBrandContactsBody`
  (in the contract).

## Testing

`pnpm vitest run src/components/video "src/app/(dashboard)/ko-video-pages.test.tsx" "src/app/(dashboard)/design-studio/design-studio-client.video.test.tsx"`

`video-states.layout.test.tsx` renders every state in headless Chromium at
375px and 1280px and fails on any sideways scroll, anything past the edge, or
a phone control under 44px. Every `<video>` in a state is given a real clip
recorded in the page (the poster on a canvas, through MediaRecorder; WebM,
since Chromium's open build does not encode H.264), and the test fails unless
it decodes and the player fills its frame. With `VIDEO_SHOTS_DIR=/some/dir` it also saves a
full-page screenshot of each state there.
