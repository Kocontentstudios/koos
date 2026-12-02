# Product video eval

Run from the KO OS checkout with Linux Node. The fixture directory contains `manifest.json` and the eight JPEGs listed in `cases.ts`. Keep fixture photos and generated media outside Git.

Validate the fixture set and list the configured providers without making model calls.

```sh
pnpm exec tsx src/lib/video/eval/run.mts /path/to/products /tmp/koos-video-eval --check
```

For a live run, load the approved non-production provider configuration, point `VIDEO_CLIP_LEDGER` at the existing shared PR 2 ledger, and choose a new output directory.

```sh
VIDEO_CLIP_LEDGER=/path/to/shared/clip-ledger.jsonl pnpm exec tsx src/lib/video/eval/run.mts /path/to/products /tmp/koos-video-eval --live
```

The live run calls the app's planner, video adapter, composer, and fidelity check. It keeps database and object storage state in memory. A separate vision review scores sampled frames. The output includes MP4s, JPEG samples, and incremental `results.json` reports by provider. Successful job usage includes estimated video cost. The aspect ratio rotates across 9:16, 1:1, and 16:9. A failed case, missing score, or missed quality threshold fails the run.

The ledger reserves before every video submission, including retries. Vision and planning calls also use provider capacity. The ledger cap is shared by all PR 2 work.
