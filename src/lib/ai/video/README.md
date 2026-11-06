# Video adapters (KO video, PR 2 unit V1)

Image-to-video providers behind one contract, `VideoAdapter` in `types.ts`. The job calls `submit` once, then `poll` once per claim. No adapter call ever waits on a clip.

## Files

| File | What it does |
| --- | --- |
| `index.ts` | `resolveVideoProviders(env)`: the configured adapters, in `AI_VIDEO_PROVIDERS` order (default `google,openai`) |
| `adapters/google.ts` | The Google adapter. It picks the wire protocol from the model id |
| `adapters/google-omni.ts` | Gemini Omni Flash through the Interactions API, run in background mode |
| `adapters/google-veo.ts` | Veo through `predictLongRunning`, its operations, and the file download |
| `adapters/openai.ts` | Sora through the Videos API: create, retrieve, and content download |
| `http.ts` | Request timeouts and the mapping from errors to failure reasons |
| `media.ts` | Still preparation before submit (see "Stills"), the pinned-host clip download, the content-type check and the mp4 audio-track sniff |
| `ledger.ts` | The clip budget ledger at `/tmp/feat-video/clip-ledger.jsonl`, capped at 25 clips (see "Clip ledger") |
| `still-gate-child.mts`, `ledger-race-child.mts` | Child processes for the hostile-image test and the ledger race test |
| `probe.mts` | The manual live probe (see "Live probe") |

## Provider status on 2026-11-03

Check this before you set any env var. It is the reason the Google default is not Veo.

- **Veo on the Gemini API has shut down.** The deprecations page gives every Veo model a shutdown date on or before 2026-10-22: `veo-2.0-generate-001` and `veo-3.0-*` on 2026-06-30, and `veo-3.1-*-preview` on 2026-10-22. The Veo guide confirms that the 3.1 previews are gone. The project key's `models.list` returns no `veo-*` model. It returns only `gemini-omni-1.1-flash` and `gemini-omni-flash-preview`, and the preview is itself shut down. Enabling the paid tier will not bring Veo back on this API. Google points to two replacements:
  - Gemini Omni Flash, on the same key. This is the default here.
  - GA Veo on the Gemini Enterprise Agent Platform. That needs Vertex credentials, and this adapter does not implement that transport.
- **Gemini Omni Flash** (`gemini-omni-1.1-flash`) is paid tier only. Its list price is about $0.10 per second of 720p output: $17.50 per 1M output tokens at 5,792 tokens per second. Audio is included. It returns 3 to 10 seconds of video, at 9:16 or 16:9, and puts an invisible SynthID watermark on it. It has no negative-prompt field, so the adapter folds negatives into the prompt as "Do not show: …".
- **Sora 2 and the OpenAI Videos API shut down on 2026-09-24.** OpenAI offers no replacement. The OpenAI adapter is proven against mocked HTTP only. `OPENAI_API_KEY` is empty in this project, so the registry leaves the adapter out.

## Env

| Var | Default | Notes |
| --- | --- | --- |
| `AI_VIDEO_PROVIDERS` | `google,openai` | Comma list. Unknown ids are dropped. If only unknown ids are listed, no provider is offered; the registry does not fall back to the default |
| `AI_VIDEO_GOOGLE_MODEL` | `gemini-omni-1.1-flash` | A `veo-*` id switches the adapter to the `predictLongRunning` protocol |
| `GOOGLE_GENERATIVE_AI_API_KEY` | | The same key the image adapters use for AI Studio |
| `AI_VIDEO_OPENAI_MODEL` | `sora-2` | `sora-2-pro` is priced at $0.30/s |
| `OPENAI_API_KEY` | | |

## Wire shapes

**Gemini Omni Flash**

1. Submit with `POST /v1beta/interactions`. The request sends:
   - headers `x-goog-api-key` and `Api-Revision: 2026-05-20`
   - `input`: an image part, then a text part that starts with `<FIRST_FRAME>`. The photo is first prepared as in "Stills": fitted inside 1280 px, flattened onto white and re-encoded as JPEG (`normaliseStillImage`)
   - `response_format`: `{type: "video", aspect_ratio, resolution: "720p", duration: "8s", delivery: "inline"}`
   - `generation_config.video_config.task`
   - `background: true` and `store: true`
2. Poll with `GET /v1beta/interactions/{id}`.
   - `in_progress` means pending. It is the only pending status.
   - `completed` means the job reads the `model_output` video part: inline base64 `data`, or a `uri` that the adapter downloads (see "Downloads").
   - `failed` and `incomplete` are mapped from `errors[]`.
   - `requires_continuation`, `requires_action`, `cancelled`, a missing status and any undocumented status fail at once as `transient`. Each needs a follow-up request the adapter never makes, so treating it as pending would burn the whole provider ceiling and report `timeout`.

**Veo**

1. Submit with `POST /v1beta/models/{model}:predictLongRunning`. The body is:
   - `instances[0]`: `{prompt, image: {inlineData: {mimeType, data}}}`
   - `parameters`: `{aspectRatio, durationSeconds: "8", resolution: "720p", numberOfVideos: 1, personGeneration, negativePrompt}`. The guide lists `durationSeconds` as a string. The photo is normalised as for Omni
2. Poll with `GET /v1beta/{operation.name}` until `done` is true.
3. Download from `response.generateVideoResponse.generatedSamples[0].video.uri` (see "Downloads").
4. A `raiMediaFilteredCount` above 0 means `refused`.

**Sora**

1. Submit with `POST /v1/videos`. The body is `{model, prompt, seconds: "8", size: "720x1280" | "1280x720", input_reference: {image_url: <data URL>}}`. `seconds` may be 4, 8, 12, 16 or 20.
   - Sora rejects a reference image whose size differs from the clip's, so the photo is prepared as in "Stills" (cleaned at up to 2560 px) and then fitted to that size with an attention crop, flattened onto white (`fitReferenceImage`).
2. Poll with `GET /v1/videos/{id}`.
   - `queued` and `in_progress` mean pending, with `progress / 100`.
   - `completed` means the adapter downloads `GET /v1/videos/{id}/content` (see "Downloads").
   - `failed` is mapped from `error`; `expired` and any undocumented status fail at once as `transient`.

**Downloads** (all three adapters, `downloadClip` in `media.ts`)

- The first URL must be https on the provider's own API host (`generativelanguage.googleapis.com` or `api.openai.com`). Anything else fails as `transient` before any request.
- Redirects are followed by hand, up to 5 hops, https only. The key goes only to the API host. Fetch would forward `x-goog-api-key` to a redirect target, so `redirect: "manual"` is used.
- The body must be `video/*`, or an octet-stream or untyped body whose bytes are an mp4 (`ftyp`). JSON or HTML (a files-metadata URI, an error page) fails as `transient`.
- `hasAudio` is read from the clip: true when a `moov > trak > mdia > hdlr` box names a `soun` track. A model told to stay silent may still score the clip, so the request is not trusted.

## Stills

Every adapter sends a JPEG this process encoded, never the owner's bytes (`cleanStill` in `media.ts`):

1. The magic bytes are sniffed. Only PNG and JPEG go on. SVG, WebP, GIF and anything else are `invalid` before any decoder runs. sharp picks its loader by sniffing, not by `contentType`, so an SVG labelled `image/jpeg` would reach librsvg, whose PNG decoder panics on a bad palette. A Rust panic aborts the whole Node process (the FEAT-033 class).
2. `reencodeImage` (`src/lib/images/reencode.ts`) decodes with libvips' strict decoder (`failOn: "warning"`), refuses more than 8192 x 8192 input pixels from the header, runs with the libvips cache off, and checks the decoded format matches the sniffed one.
3. A photo whose every pixel is transparent is `invalid`: nothing would show.
4. The fresh PNG or JPEG is then flattened onto white and encoded as JPEG.

Only the photo's own faults (steps 1 to 3) are `invalid`. If the image pipeline fails to load, or an encode of our own bytes throws, the result is `transient`: it is never blamed on the photo. `still-hostile.test.ts` runs the repo's hostile image corpus (`hostileImageCorpus`, the `hostileSvgLogos` under three labels, the palette crash, a pixel bomb, WebP, GIF, HTML) through both still paths in a child process. It asserts that the child exits 0 with no signal and that every result is a JPEG or `invalid`. With round 2's raw `sharp(bytes)`, the child dies with SIGABRT on `svg-embeds-plte-len4.svg`.

## Failure mapping

| Signal | Reason |
| --- | --- |
| HTTP 429, any 5xx, 401, 403, 404, a network error, a request timeout, a malformed body | `transient` |
| A 400 or 422 whose message says safety, a content or usage policy, moderation, or "blocked/violates" next to a safety word. A Veo `raiMediaFiltered` result. An Omni interaction that completes with only a policy explanation | `refused` |
| A 400 or 422 whose message says the image could not be read or decoded. A photo refused in "Stills" (all adapters, before submit) | `invalid` |
| A 400 or 422 for a type the provider will not take ("Unsupported MIME type"): every still is a JPEG we encoded | `transient` |
| A 400 carrying Google's `google.rpc.BadRequest` / `fieldViolations` detail, whatever its message says | `transient` |
| A message naming our request shape ("Invalid JSON payload", "Unknown name", "Invalid value at", "Unknown parameter"), checked before the safety words | `transient` |
| A 4xx whose body is not JSON (a proxy or gateway page) | `transient` |
| Any other 400, including a field we built wrong, a bad key, or billing / location `FAILED_PRECONDITION` | `transient` |

A 400 or 422 is classified from the parsed `error.message` / `error.code` / `errors[].message` only. Status names, field names and `details` are not read, because their vocabulary (`fieldViolations`, a field called `safety_settings`) is not a verdict on the owner's input. A quoted identifier in the message (`"safety"`, `'moderation'`) is a field name echoed back and is removed before the safety words are matched; prose apostrophes are left alone. A body that is not JSON has no provider message to read, so it is `transient`. The regression tests in `http.test.ts` use the verbatim Google body shapes for an unknown field, a bad enum, a bad key, billing off and an unsupported location.

`timeout` (the provider never finished) belongs to the job, which measures `VIDEO_LIMITS.providerCeilingMs` from `submittedAt`. The adapters give each request its own deadline: 60s for a submit, 30s for a poll, 120s for a download. Every `detail` is capped at 2,000 characters and goes to logs only.

## Live probe

```
corepack pnpm tsx --env-file=.env src/lib/ai/video/probe.mts
corepack pnpm tsx --env-file=.env src/lib/ai/video/probe.mts --submit photo.jpg --agent <name> --purpose <why>
```

The first command is free. It lists the video models on the key and the adapters the registry would offer.

The second command makes one paid clip:

1. It checks the provider, `--aspect`, `--seconds` (against `adapter.durations`) and the photo (readable, PNG or JPEG, and through `normaliseStillImage`) before touching the ledger. A typo never spends a budget line.
2. Under the ledger lock it counts the clips and either refuses (exit 2) or appends a reservation (`reserveClip`), before the submit leaves the process.
3. After the submit it appends a settle line with the operation id (`settleClip`). The reservation stays counted when the submit failed, because a submit that timed out may still have started a billed clip.
4. It polls every 10s and saves the mp4 under `/tmp/feat-video/probe/`.

`VIDEO_CLIP_LEDGER` overrides the ledger path. It exists only so `probe.test.ts` can run the refusal paths against a temp ledger, with a fake key and `fetch` replaced by a throw.

## Clip ledger

`/tmp/feat-video/clip-ledger.jsonl` is shared by builders, critics and evals, so it is append-only. Nothing ever rewrites it: a read-change-rename drops whatever another process appended in between (round 2 lost 3% of lines that way at a gentle rate).

| Line | Meaning |
| --- | --- |
| `{"type":"reserve","id",...}` | One clip, written before its submit. Counts from that moment |
| `{"type":"settle","id","operationId"}` | The operation id for a reservation. Not a clip |
| `{"type":"void","id"}` | A reservation that found itself past the budget. Cancels it |
| anything else, including a legacy line or an unparseable one | Counted as a clip. Overcounting stops a submit early; undercounting spends money |

- `reserveClip` holds an `O_EXCL` lock file (`clip-ledger.jsonl.lock`, holding the owner's pid) across the count and the append, so two agents at 24 cannot both submit.
- A lock whose pid is dead is broken. So is an empty lock older than 30s. A live owner is waited on for up to 10s, and then the call throws `LedgerLockTimeoutError` without writing.
- After its append, a reserver re-reads the file and voids its own line if it landed past the budget. The file's order then holds the budget even if a stale-lock break ever let two writers in at once.
- `ledger.test.ts` races real processes: 4 writers x 150 reserve+settle cycles keep all 1,200 lines; 4 writers draining a budget of 25 get exactly 25; the same drain with the lock bypassed never passes 25; and a writer killed while holding the lock does not block the next one.

As of 2026-11-03 it has never been run with `--submit`.

**Unverified until the first live clip:**

- Omni's `response_format.duration` format. The schema only says "string"; the adapter sends `"8s"` and also states the length in the prompt.
- Whether `background: true` is honoured for video.
- How a safety block appears on a completed interaction.

The mocked tests pin down the documented shapes. Only a live clip settles these three.

## Sources

- Gemini video overview, which records the Veo shutdown: https://aistudio.google.com/docs/video
- Gemini Omni Flash guide: https://aistudio.google.com/docs/omni
- Gemini Omni Flash model page: https://aistudio.google.com/docs/models/gemini-omni-flash
- Interactions API background execution: https://aistudio.google.com/docs/background-execution
- Interactions API, get an interaction: https://aistudio.google.com/api-reference/interactions-api/get-interaction-by-id
- Veo 3.1 guide (predictLongRunning, polling, download): https://aistudio.google.com/docs/veo
- Gemini deprecations: https://aistudio.google.com/docs/deprecations
- Gemini pricing: https://aistudio.google.com/docs/pricing
- GA Veo on the Gemini Enterprise Agent Platform: https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/veo/3-1-generate
- OpenAI video generation guide, which records the shutdown: https://developers.openai.com/api/docs/guides/video-generation
- OpenAI create video reference: https://developers.openai.com/api/reference/resources/videos/methods/create
