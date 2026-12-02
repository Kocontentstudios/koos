# KO video (PR 2) contract

The rubric is `~/.cache/koos-critique/feat-video/critique/rubric.md` (frozen). The plan is `~/.claude/plans/piped-squishing-thompson.md`, section "PR 2". Types and constants live in two files:

- `src/lib/ai/video/types.ts`: the provider adapter.
- `src/lib/video/contract.ts`: everything else (plan, compose, job, rows, routes, quota, usage).

The contract also includes `src/lib/video/flag.ts`, `src/lib/video/CONTRACT.md` and the `videos` entry in `src/lib/storage-keys.ts`. Builders must not edit these files. To change one, make a contract change: update every side in one commit and say so in its message.

## Units and ownership

Each builder edits only its own paths.

| Unit | Owns |
| --- | --- |
| V1 adapters | `src/lib/ai/video/**` except `types.ts` |
| V2 compose | `src/lib/video/compose/**`, `src/lib/video/slideshow/**`, `src/lib/video/overlay/**` (satori overlay layers), `next.config.ts`, `scripts/check-build-output.mjs` and its test, `scripts/check-env.mjs` and its test, `package.json` and `pnpm-lock.yaml` (the ffmpeg and ffprobe binary deps) |
| V3 job | `src/lib/db/schema.ts`, drizzle migrations, `src/lib/db/queries*`, `src/lib/video/plan/**`, `src/lib/video/quota.ts`, `src/lib/video/job/**`, additions under `src/lib/jobs/**`, `src/app/api/video/**`, `src/app/api/jobs/[id]/route.ts`, `src/lib/design/formats.ts`, `.env.example` |
| V4 UI | `src/components/video/**`, wiring under `src/app/(dashboard)/**`, and `src/components/design/sequence/**` for the "Turn into video" entry only |

What each unit provides to the others:

- **V1** exports `resolveVideoProviders(env): VideoAdapter[]` from `src/lib/ai/video/index.ts`.
  - The list follows the order in `AI_VIDEO_PROVIDERS` (default `google,openai`).
  - An adapter without credentials is left out.
- **V2** exports these functions:
  - `squareCrop(input: SquareCropInput): CropRect` (pure)
  - `composeVideo(input: ComposeInput): Promise<ComposeResult>`
  - `composeSlideshow(input: SlideshowInput): Promise<SlideshowResult>`
  - `renderVideoOverlay(input: OverlayRenderInput): Promise<OverlaySpec>`
  - The end card draws `plan.cta` in the pill and `input.endCardContact` on the line under it (V2-b's `domain` slot: `urlSize` 38 per 1080, weight 400, as wide as `safeBox`), verbatim. When `endCardContact` is null there is no second line. The renderer never fills that line from the brand: no `brand.websiteUrl`, no `displayDomain` (Addendum F, owner-contact round 1 B12). `overlay/render.ts` does this; `overlay/render.smoke.test.ts` holds it.
  - ffmpeg and ffprobe are spawned as run-time files. Never import them as modules (see `scripts/check-build-output.mjs`).
- **V3** owns `planVideo` / `validateVideoPlan`, `checkVideoQuota`, the job, and the routes. It calls V1 and V2 only through the signatures above.
  - The model never writes a contact. The `plan.cta` that V2 renders in the pill is the model's own contact-free action and nothing else. The owner's end-card contact is never joined to it: the job passes it as `OverlayRenderInput.endCardContact` and V2 prints it on the line under the pill. A phone number beside the CTA in the 60px pill did not fit on 9:16 and 1:1 and pushed the brief's action off the card (owner-contact round 1 B11).
  - The end card's contact comes from the owner, never from the brief or the profile on code's own choice (Addendum F). It travels as `endCardContact` in `GenerateProductVideoBody`, `ProductVideoJobInput` and `PlanVideoInput`. Absent or empty means no contact.
  - The route and the job accept it only if it is one contact (a phone number, an @handle or a platform label and handle, an email, a web address or a wa.me link, optionally after a channel label such as "WhatsApp" or "Call/WhatsApp", at most `VIDEO_LIMITS.endCardContactChars`) and it sets on one line of V2-b's end-card contact line (under the pill) for the job's aspect in the brand's own body face. Otherwise the route answers 400 `invalid` with a message that names "Contact on the end card", and the job fails with `contact`.
  - The fit is `fitText` (`src/lib/design/document/fit.ts`) over the satori measurer, in the boxes V2-b's `overlay/layout.ts` gives the pill (the model's CTA) and the contact line (`src/lib/video/plan/end-card-fit.ts` `endCardPill` and `endCardContactLine`, pinned by its test). A V2 change to either must update it in the same commit.
  - `GET /api/video/brand-contacts?brandId=` returns `VideoBrandContactsBody`: the profile's website and the social profile and wa.me links among its helpful links, for the form to prefill from. A post, reel, share or video link, a link labelled as someone else's, and a number or handle written in prose are never offered. See `src/lib/video/plan/README.md`.
- **V4** shows the end card as two lines wherever it previews it: the CTA, and the owner's contact under it (or no second line). It never says the contact sits beside the CTA.
- **V4** reads only `SerializedVideo`, `VideoProgress`, the route bodies and the error bodies.
- `SerializedVideo.jobId` is the in-flight job carrying a pending row, and null once the row settles. Every gallery polls it through `GET /api/jobs/[id]`, so a clip started on another device, by a teammate, or in a tab since closed still moves on (integration round 1 B2). The jobs route lets any member who can manage the brand poll a `video_render` job; every other kind stays its starter's. With the flag off a video job answers 404.

## Job stages and poll transitions

There is one `generation_jobs` row of kind `video_render`.

- `input` is a `VideoJobInput`. Its `video` key is what marks a video job, the same way `sequence` marks a set.
- `result` holds a `VideoJobCheckpoint` while the job runs, and a `VideoJobResult` once it succeeds.

No invocation waits on the provider. A job is moved forward only by a claim (`claimPausedGenerationJob` or the stale resume) made from `GET /api/jobs/[id]`. Each claim does at most one stage's work, then writes the checkpoint with `paused: true` and returns.

```
route: create video_generations(pending) + job, 202 {jobId, videoId}
  └─ after(): planning
planning   planVideo → validateVideoPlan (one repair) → submit
           ok → stage submitted, operation set, paused
           transient → retry while attempts < maxSubmitAttempts, else fail transient
           refused | invalid → fail with that code
           plan still failing → fail plan
submitted  each claim: skip if lastPolledAt is within providerPollIntervalMs
           (stay paused), else poll once
           pending → paused; past providerCeilingMs since submittedAt → fail timeout
           done → store raw clip in R2 → stage composing, paused
           failed → fail with its reason
           thrown or transient → pollFailures + 1; at maxPollFailures → fail transient
composing  crop (1:1) → overlay → ffmpeg → ffprobe check → fidelity → R2 → succeed
           a probe outside H4/H5 or an ffmpeg error → fail compose
           a fidelity refusal → fail fidelity
slideshow  starts in composing. It needs no model call, no quota unit and no provider.
           Between holds the outgoing frame fades down into the set's
           background (the hook's edge colour) and only then does the next
           fade up: half of slideshowCrossfadeS each, eased, never two
           frames on screen at once.
```

When a job ends, either way:

1. The `video_generations` row is settled (`succeeded` or `failed` plus the owner copy).
2. `video.render.completed` is logged once, as a `VideoRenderTrace`.
3. On success, one `usage_events` row of kind `video_generated` is written, with `VideoUsageMetadata` as its metadata.

A failed job writes no usage row and frees its quota reservation (the pending row is no longer pending). Every resumed claim checks brand access again, as the existing driver does.

## Error mapping

| Where it fails | Code | Whose side | Owner sees |
| --- | --- | --- | --- |
| 5xx, timeout, rate limit, network, or a request we built wrong | `transient` | ours | `VIDEO_FAILURE_COPY.transient` |
| Provider never finishes within `providerCeilingMs` | `timeout` | ours | `.timeout` |
| ffmpeg, ffprobe or the overlay render | `compose` | ours | `.compose` |
| Provider safety filter | `refused` | input | `.refused`: what to change |
| Photo the provider cannot read | `invalid` | input | `.invalid` |
| Plan still breaking its rules after one repair | `plan` | input | `.plan` |
| The owner's end-card contact no longer fits one line (the brand's font changed after the route checked it) | `contact` | input | `.contact` |
| Product changed in the clip (H7) | `fidelity` | ours | `.fidelity` |
| Access revoked mid-job | `access` | n/a | `.access` |

Rules that apply to every row:

- A transient error is never blamed on the owner's photo or words.
- `VideoFailure.detail` (provider text) goes to logs only. It is never sent to the client, and it is never written to `video_generations.error`.
- No failure is charged.

The routes return these statuses:

| Status | When | Body |
| --- | --- | --- |
| 404 | flag off | `{error: "Not found"}`, with no code |
| 400 | bad input, including an `endCardContact` that is not one contact or does not fit one line of the end card | `VideoErrorBody` with code `invalid` |
| 404 | not found or no access (one body for both) | `VideoErrorBody` with code `not_found` |
| 503 | no provider configured | code `not_configured` |
| 503 | no storage | code `storage` |
| 429 | quota used up | `VideoQuotaExceededBody` |
| 429 | rate limited | `VideoRateLimitedBody`, plus `Retry-After` |

`POST /api/video/generate` runs its checks in this order:

1. flag
2. auth and verified email
3. body (the end-card contact's shape included)
4. brand access, then the end-card contact's fit in the brand's face (product only)
5. provider configured (product only)
6. storage
7. quota (product only)
8. rate limit (`VIDEO_RATE_LIMITS[kind]`)
9. job

`GET /api/video/generations/[id]/download` follows the design download route:

- The same brand-access check, answering 404 when it fails.
- The key must sit under `videos/`.
- It answers with a 302 to a signed URL that is valid for 300 seconds.

## Flag

`FEATURE_KO_VIDEO` is read only in `src/lib/video/flag.ts`, through `koVideoEnabled(env)`. It accepts `1`, `true`, `on` or `yes`, case-insensitive. When it is off:

- Every video route returns 404.
- No UI entry point renders.
- `formats.ts` keeps `motion` ungeneratable.

## Clip budget

The live paid clip budget for all of PR 2 is 25 clips.

- The ledger is `VIDEO_CLIP_LEDGER` when set, else `/tmp/feat-video/clip-ledger.jsonl` (`clipLedgerPath()` in `src/lib/ai/video/ledger.ts`). `/tmp` is wiped when a session restarts, so a run sets `VIDEO_CLIP_LEDGER` to a path that survives.
- Before any live submit, count the clips in the ledger. Do not submit if the count is 25 or more.
- Each submit appends one line: `{at, agent, provider, model, aspect, seconds, purpose, operationId}`.
- The app's own submit does this too. With `VIDEO_CLIP_LEDGER` set, the job reserves a line before the provider call (agent `koos-app`, purpose `app job <jobId>`), settles it with the operation id, and past the budget sends nothing and fails as `transient`. Unset (production), it keeps no ledger.
- Gate tests never call a provider.
