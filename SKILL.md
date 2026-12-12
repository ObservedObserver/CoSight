---
name: video-kit
description: Use CoSight to create a web video project, preview and check frames, respond to review notes, compare revisions, and export a finished film on explicit request.
---

# CoSight

Run commands beside `video-kit.json`. In this guide, `vk` means the project's `./node_modules/.bin/vk` or the executable in this skill's directory. See the [README](README.md) for installation and project setup.

## Check a draft

1. Check `vk stage`. Start each new edit with `vk stage draft`. Use finished-film times in seconds or `m:ss.ss`.
2. Check `vk dev --status`. Start the preview with `vk dev --detach` if needed.
3. Run `vk check` after editing. Inspect errors and blank stretches with `vk stills 1,5,10`. To inspect a page value, run `vk probe --t 1 --js "document.title"`.

## Review and revise

1. Run `vk review`, adding `--audio out/mix.wav` for a cut with a mix. Open the complete URL, share it with the reviewer and keep the server running. Use `--blind` for an independent review. Use `vk proxy` when a reviewer needs a video file. Get permission before sending material to an external service.
2. Read `vk notes` before revising. Use each note's shot, source file, region and proposed edit to locate the change. Answer each note with `vk notes --resolve ID --as done --reply "What changed"`. Use `declined` with a reason or `question` with the information you need.
3. Run `vk review` again and check `vk diff` for missed edits or unexpected changes. Stop a server you started with `vk dev --stop` when review ends.

The CLI uses English. Reviewers choose the interface language in the browser. Preserve the original wording of notes and replies.

## Export

Keep previews and revisions in draft. When the user explicitly requests the finished file, record their exact words with `vk stage export --by "USER REQUEST"`. Approval lasts up to 12 hours. Run `vk render --profile final` with the selected cut and mix, then check `vk sheet FILE.mp4`. Preserve recordings, caches and project files. Ask before permanent deletion.

See the [agent guide](docs/agent-guide.md) for offline feedback, recordings, mixing and checkpoints. To connect a custom project, follow the [page contract](docs/page-contract.md) and [timeline layout](docs/project-layout.md).
