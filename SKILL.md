---
name: video-kit
description: Use CoSight to edit real footage by quoting what is said, create a web video project, preview and check frames, respond to review notes, compare revisions, and export a finished film on explicit request.
---

# CoSight

Run commands beside `video-kit.json`. In this guide, `vk` means the project's `./node_modules/.bin/vk` or the executable in this skill's directory. See the [README](README.md) for installation and project setup.

## Cut footage

If the project has a `film.json`, or the user gives you video files to edit, use `vk cut`. Follow [Cutting footage](docs/cutting-footage.md). The rest of this guide is for films drawn by code.

1. Import with `vk cut new FOLDER --from PATH`, then read `vk cut text ID` before choosing anything. Pictures alone do not show that a clip starts mid-sentence.
2. Agree on what the film should say. Place speech by quoting it, then add covers and graphics with `--on "words"`.
3. After each round, run `vk cut render`, `vk cut check` and `vk cut sheet`. Look at the sheet and fix real problems. Tell the user which places you could not judge by ear.

## Check a draft

1. Check `vk stage`. Start each new edit with `vk stage draft`. Use finished-film times in seconds or `m:ss.ss`.
2. Check `vk dev --status`. Start the preview with `vk dev --detach` if needed.
3. Run `vk check` after editing. Inspect errors and blank stretches with `vk stills 1,5,10`. To inspect a page value, run `vk probe --t 1 --js "document.title"`.

## Review and revise

1. Run `vk review`, adding `--audio out/mix.wav` for a cut with a mix. Open the complete URL, share it with the reviewer and keep the server running. Use `--blind` for an independent review. Use `vk proxy` when a reviewer needs a video file. Get permission before sending material to an external service.
2. Read `vk notes`. Before editing, run `vk timeline --note ID` with the full ID or a unique prefix of at least four characters. Check the current target, region and any stale timing proposal. Answer each note with `vk notes --resolve ID --as done --reply "What changed"`. Use `declined` with a reason or `question` with the information you need. A note marked `Edited` was changed by the reviewer. Follow its current wording and answer it with the `--seen` value shown. Notes under `Unanswered from` belong to the round before and still need an answer.
3. Run `vk review` again and check `vk diff` for missed edits or unexpected changes. Stop a server you started with `vk dev --stop` when review ends.

If `vk review` says a newer CoSight is available, tell the user and ask. Run `npx vk update` only after they agree. See [Keep CoSight up to date](docs/agent-guide.md#keep-cosight-up-to-date).

The CLI uses English. Reviewers choose the interface language in the browser. Preserve the original wording of notes and replies.

## Find the source

In `vk notes`, main shots read `Shot desk`. For video on another track, `Target: B-roll broll/desk` gives the role label and the address `track ID/clip ID`. Edit content at the implementation (`implementation`) and placement at the declaration (`decl`, shown as `placed`). A line prefixed with `~` is a hint. Verify it before editing.

Run `vk timeline` for the live list. Add `--json` for structured output.

- Use `--at 5` for active clips and clocks or `--from 4 --to 7` for overlapping clips.
- Filter by role with `--role broll` or track ID with `--track broll`. Review search accepts `role:broll` and `track:broll`.
- Use `--clip broll/desk` for one clip, `--source src/scenes/c1_desk.tsx` for an implementation or declaration file, or `--media out/voice.wav` for a declared media or source path.

## Export

Keep previews and revisions in draft. When the user explicitly requests the finished file, record their exact words with `vk stage export --by "USER REQUEST"`. Approval lasts up to 12 hours. Run `vk render --profile final` with the selected cut and mix, then check `vk sheet FILE.mp4`. Preserve recordings, caches and project files. Ask before permanent deletion.

See the [agent guide](docs/agent-guide.md) for offline feedback, recordings, mixing and checkpoints. To connect a custom project, follow the [page contract](docs/page-contract.md) and [timeline layout](docs/project-layout.md).
