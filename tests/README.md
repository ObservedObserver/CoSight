# Test CoSight

## Build from source

Edit Node modules in `src/scripts/`, the plugin in `src/vite-plugin.mts` and browser modules in `src/templates/`. Shared interfaces live in `src/types/`. HTML and CSS stay in `templates/`.

`npm ci` runs the TypeScript build. After edits, run `npm run build` before using `./vk` or running a test directly. The build writes the existing entry points in `scripts/`, `templates/` and `vite-plugin.mjs`, plus declarations under `.types/`. Both `npm test` and `npm pack` rebuild automatically. The JavaScript tests load the same modules consumers use.

## Run the suite

Use a separate checkout. Several tests edit and restore the same four-shot, 12-second fixture and use port 4699. Run the installation test after the suite finishes.

```sh
npm ci
npm run typecheck
node scripts/vk.mjs setup
node scripts/vk.mjs doctor
npm test
sh tests/test-install.sh
```

`npm test` runs the `test-*.mjs` files in sequence and prints one result per file. To run specific tests, pass names without the prefix or extension.

```sh
node tests/run.mjs deps snapshot
node tests/run.mjs i18n review-ui
```

- `tests/fixture/node_modules` links to the checkout's `node_modules`. A workspace can link the checkout's dependencies to a shared installation. If the kit has no installation, rendering can use the film project's `playwright-core` and `ffmpeg-static`.
- `src/scripts/lib/env.mts` looks for Chromium in `PLAYWRIGHT_BROWSERS_PATH`, then the directory saved by `vk setup --browsers <directory>` in `~/.config/video-kit/config.json`, then Playwright's default location.
- The installation test needs network access and Chromium. It checks both a local link and an npm tarball, including TypeScript compilation, dependency selection and `vk doctor`.
- The two `accept-*.mjs` scripts below run on real projects. The standard suite skips them.

## Sign the macOS result

CI tests Linux on Node 20.11.1 and 22 for every push and pull request. macOS runs there only without a valid result signed on a trusted Mac. [Proof CI](https://github.com/ObservedObserver/proof-ci) makes and checks the signature. `.proof-ci.json` lists the trusted keys, the exact Node version and the command, `sh tests/clean-check.sh`. CI runs the same script on Node 22 when it has to test macOS itself.

Commit your work, then sign the last commit right before pushing. This fetches `main`, runs the full check in a temporary clean copy and adds one `Proof-CI` line to the commit message. It takes about six minutes, needs port 4699 and runs once at a time per machine. Sign before you tag or branch from the commit, because signing gives it a new ID.

```sh
npm run sign
git push
```

GitHub runs macOS in these cases:

- The final files have no signed result. A pull request needs it on its last commit. A push to `main` can carry it on any of its commits.
- `main` moved after signing. Update the branch and sign again before pushing.
- The signature is more than 24 hours old when the job starts.
- The push changes `.proof-ci.json` or anything in `.github/workflows` or `.github/actions`.
- The pull request comes from a fork.

Signed results cover macOS on the Node version in the policy. To run everything on GitHub, including macOS on Node 20.11.1 and 22, start the `test` workflow by hand with `gh workflow run test`. Do this before publishing to npm.

To set up a trusted Mac, install the Proof CI command from [its v0.3.0 tag](https://github.com/ObservedObserver/proof-ci#add-proof-ci-to-another-project). Run `proof-ci install macos --manual` once in the clone. If the key or Node version is new, it prints an entry to add to `.proof-ci.json`. Merge that first, then repeat the command. After any change to `.proof-ci.json` reaches `main`, review it and run the command again in every trusted clone. `--manual` leaves Git hooks alone, so ordinary commits stay fast. Keep the private key in `~/.proof-ci/signing.pem` on that machine and only sign code you trust.

`.github/workflows/verify-push.mjs` extends the pull request rules to direct pushes and merges, using Proof CI's own code at the pinned revision.

## Pick a test

| Test | What it checks |
| --- | --- |
| `contracts` | Checks CLI flags and errors, project defaults, public entry points, review assets and bounded concurrency. |
| `init` | Creates a project, moves chapters to `src/toc.tsx`, applies workspace defaults, starts a detached server and checks the timeline. It verifies the draft export guard and renders a 12-second 1080p60 fixture from a snapshot after test approval. |
| `project-routing` | Checks two projects, port conflicts, stale links, editor previews and loopback addresses. |
| `update` | Updates a real npm install from a local registry. Checks the agent's notice, the card on the review page, restarting detached and foreground previews, and putting the old version back when the install, the new version or its preview fails. |
| `deps` | Checks which segments each edit invalidates and compares incremental output with a full render frame by frame. |
| `snapshot` | Reuses the live cache and verifies that later edits to code, public assets or broken modules stay out of the snapshot. |
| `review` | Detects blank shots and page errors, saves project notes and reads them with `vk notes`. |
| `review-ui` | Checks note timing, keyboard controls, round prompts, loading, search and layout. |
| `review-notes-ui` | Edits notes in place against current and older servers, with changes from other tabs. Covers half-written notes across rounds and reloads, proposals that follow their wording, slow and failing saves, and notes kept in the browser. Checks shared moments, filters, note stepping, scrolling to the open note, the clip tag and independent viewing. |
| `change-summary` | Checks how a diff becomes the rows of the Changes tab: splitting by shot and chapter, matching notes, and stating only what the diff shows. Runs without a browser. |
| `review-panels` | Checks the Changes and Script tabs: the summary, change order, version buttons, following playback, the recorder, saved takes and the caption fallback. |
| `review-authors` | Checks reviewer identities and note storage through the review API. |
| `mix-editor` | Uses two test tones to check switching at the current time, unsaved previews, persistence, conflicting saves, proxy volume, cut isolation and restoring the original mix. |
| `voice-takes` | Validates WAV files, actual durations, covered script lines, discard and restore, agent decisions, purging and cut isolation. Runs without a browser. |
| `levels` | Captures and encodes a page, then compares the MP4 with BT.709 values. Checks code-drawn colors, and, on a Mac, a video clip retagged with the command in the page contract. Reports how an ordinary BT.709 clip shifts on this machine. |
| `cut-model` | Checks `film.json` edits, anchors, undo, hand edits and 40 writers at once, plus quotes, corrections and cut points. Runs without a browser. |
| `cut-footage` | Cuts files as recorders write them (MPEG-TS, AVI, MPEG-2, a silent first track, sound past the last picture, damage) and checks every frame. Also checks that renders never replace footage, transcripts outlive the cache, moved files are noticed and agents working at once keep each other's edits. Runs without a browser. |
| `cut-render` | Cuts numbered pictures and rising tones, then reads every frame and pitch back from the MP4. Covers uneven frame rates, late sound, speed, covers, graphics, captions, HDR, rotation and reuse after an edit. |
| `audio-diff` | Checks level changes across aligned and retimed audio, short gaps and decoding errors. |
| `edit-proposals` | Checks validation and rounding for text, timing, pause and gain changes, their CLI descriptions and conflicting edits under the same ID. Runs without a browser. |

## Inspect tracks and audio

`node tests/test-inspector.mjs` uses synthetic audio and temporary files. It checks file placement versus speech onset, source and film times, recording seams, waveforms, search, zoom, frame stepping, playback, notes, narrow windows and missing data.

The inspector also checks slow audio, play before `canplay`, pause while loading, HTML responses in place of audio, 404 responses, retry and silent cuts. When a link specifies audio, playback follows its clock. A failed load pauses playback and shows the URL and a retry action.

For an explicit audio profile, `src/scripts/lib/review-data.mts` matches the query and `--audio` against `review.profiles` and writes `vk-review-data-*.json`. Waveforms live in `.video-kit/review-waveforms/`. Run `vk review` after changing the mix, narration or templates. Keep the preview server alive.

```json
{
  "review": {
    "profiles": [{
      "query": { "comp": "film" },
      "audio": "out/mix.wav",
      "voice": "out/vo/timeline.json",
      "meta": "../audio/voices.json",
      "music": "out/bgm.wav",
      "report": "out/report.json",
      "speakers": { "N": "Narrator" }
    }]
  }
}
```

The `voice` file uses finished-film time. Clip paths are relative to `video-kit.json`. The optional `meta` file supplies speaker and take details by ID. A missing match or incompatible speed must never borrow segments from another cut.

A page opened with `?review=1` can supply `window.__reviewDetails` with a title, `clock: 'source'`, layers and tracks. Layers explicitly describe the composition. Each track supplies an ID, label, kind and clips with times and source references. Convert visual tracks from the director's clock only once. Audio already uses film time. The basic view still shows cuts when track details are unavailable.

## Verify automatic tracks and thumbnails

`node tests/test-autowire.mjs` starts a temporary Vite project. It checks stem selection, API responses and probe URLs after edits. A three-shot fixture places a voice tone at 6.5–7 seconds, quiet 3 kHz hiss inside and after the line, and a mix tone elsewhere. It checks peak levels per channel and above 1 kHz. The browser checks the waveform's position, its height in dBFS and the sound between lines, track order and counts, shot and chapter sources, 1.05× timing, fallback cuts, custom details and explicit profiles.

`node tests/test-thumbs.mjs` checks cache keys, API paths, repeated requests, process exits and stale locks. It verifies shot colors, speed changes, sprite dimensions, tile order and failure handling. A second run with an empty browser directory checks cache hits. The test also checks invalidation, forced rebuilds and cleanup, then restores the fixture.

## Verify notes and comparisons

- `node tests/test-note-anchors.mjs` records playhead context with M, ranges with I/O, narration labels and regions with B. It checks coordinates, text and component names, CLI replies, polling, navigation to previous results and read-only history. Add `--node-only` to check storage, validation, ID conflicts and replies without a browser.
- `node tests/test-trees.mjs` checks frozen copies, round-specific mixes, that `vk review` keeps every round and that only `--prune --rounds N` deletes versions. Add `--browser` to check old frames, assets and preview server eviction.
- `node tests/test-diff.mjs` checks shot alignment, image and subtitle changes and previous notes using synthetic frames. Add `--browser` to compare two review rounds, including color, text, duration, identical versions and cache hits. The suite enables browser coverage for both `trees` and `diff`.
- `node tests/test-compare-ui.mjs` builds two fixture rounds and checks progress, frame synchronization in four views, changes, replies, historical frames and audio. It checks that shortcuts, recording and region selection work after leaving comparison mode. The exit code counts failed assertions.

## Check real projects

Both commands require Playwright Chromium. Replace the example paths with your project directories.

```sh
node tests/accept-autowire.mjs --workspace /path/to/projects --only demo --json /tmp/vk-demo.json
node tests/accept-diff.mjs --project /path/to/first --project /path/to/second --json /tmp/vk-noise.json
```

`accept-autowire.mjs` searches up to five levels below the workspace, defaulting to the current directory. Omit `--only` to inspect all matching projects with a Vite config and `video-kit.json`. It uses `VK_KIT_DEV` to load this checkout's plugin, picks the newest `out/mix*.wav` and opens the hosted review page without starting a round. Each project gets a temporary Vite cache. The stems endpoint can cache waveforms in the project.

The report lists track counts, music, cut notices, load times and errors. It samples the first, middle and last narration clips. Optional JSON includes waveform counts, `__reviewAuto` and page and console errors. `expected fallback` indicates a missing or mismatched shot list. `browser unavailable` means no tracks were measured.

Run `accept-diff.mjs` while other renders are idle. It scans the live page and a frozen copy, then reports frame counts, scan time, video coverage and changes before and after slower verification. Remaining differences appear as film-time ranges. Repeat `--project` for each project. JSON output is optional. The exit code counts failed projects.

## Check interface languages

Run `node tests/run.mjs i18n review-ui` to check the catalogs, browser preferences, URL overrides, saved and local notes, playhead position and draft preservation. With `page=comp%3Dfilm%26lang%3Dzh`, an outer `lang=en` changes only the review interface. The tests also check English CLI help, errors and summaries in a Chinese environment.

To add a language, copy `src/templates/vk-review-en.mts` to `src/templates/vk-review-<code>.mts`. Translate each entry and set `nativeName` to the language's own name. Preserve placeholders such as `{0}` and `{1}`, reordering them as needed. Plural entries must include `other`. The first argument selects the form through `Intl.PluralRules`.

Import the catalog in `src/templates/vk-review-i18n.mts` and add it to `catalogs`. The menu, Vite routes and standalone file list use that registry. Preserve project titles, tracks, dialogue and feedback. Store structured fields for reusable data and localize tool messages when displaying them.
