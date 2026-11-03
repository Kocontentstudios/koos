# KO video (PR 2) contract

The rubric is `/tmp/feat-video/critique/rubric.md` (frozen). The plan is `~/.claude/plans/piped-squishing-thompson.md`, section "PR 2". Types and constants live in two files:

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
  - ffmpeg and ffprobe are spawned as run-time files. Never import them as modules (see `scripts/check-build-output.mjs`).
- **V3** owns `planVideo` / `validateVideoPlan`, `checkVideoQuota`, the job, and the routes. It calls V1 and V2 only through the signatures above.
- **V4** reads only `SerializedVideo`, `VideoProgress`, the route bodies and the error bodies.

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
| 400 | bad input | `VideoErrorBody` with code `invalid` |
| 404 | not found or no access (one body for both) | `VideoErrorBody` with code `not_found` |
| 503 | no provider configured | code `not_configured` |
| 503 | no storage | code `storage` |
| 429 | quota used up | `VideoQuotaExceededBody` |
| 429 | rate limited | `VideoRateLimitedBody`, plus `Retry-After` |

`POST /api/video/generate` runs its checks in this order:

1. flag
2. auth and verified email
3. body
4. brand access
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

- Before any live submit, count the lines in `/tmp/feat-video/clip-ledger.jsonl`. Do not submit if the count is 25 or more.
- Each submit appends one line: `{at, agent, provider, model, aspect, seconds, purpose, operationId}`.
- Gate tests never call a provider.
