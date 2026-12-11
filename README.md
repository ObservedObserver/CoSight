# video-kit

Render a web page frame by frame, review it with synced audio and leave notes on the picture. A coding agent can read each note with the shot, source file and time, edit the source, reply and show the change alongside the previous cut.

## Try a 12-second film

Use Node.js 20.11 or later and npm on macOS. Linux has a software rendering path. Windows is unsupported. The review interface is in Chinese. Installation downloads Chromium and FFmpeg.

From this checkout, in a shell with a free local preview port, run

```sh
npm ci
./vk setup
work="$(mktemp -d)"
archive="$(npm pack --silent --pack-destination "$work")"
./vk init "$work/demo" --kit "file:$work/$archive"
cd "$work/demo"
npm install
npx vk doctor
npx vk dev --detach
npx vk check
npx vk review
```

Open the printed URL. Press M at a frame, type a note and press Enter. Run `npx vk notes` to see its time and shot. Edit a subtitle in `src/subs.json`, run `npx vk notes --resolve ID --as done --reply "Updated the subtitle"` with the actual note ID, then run `npx vk review` and `npx vk diff`. Stop the server with `npx vk dev --stop`. The example has narration timings and no audio file. Keep the local tarball available for reinstalls.

To start another project from the installed demo, use `./node_modules/.bin/vk init ../second --kit "file:$work/$archive"`. The installed CLI requires an explicit dependency. Running `./vk init ../second` from the source checkout links the checkout instead. Avoid running `npx vk` before installing the local dependency. The registry package named `vk` is unrelated.

## Use an existing project

**Upgrading?** Restart existing preview servers and regenerate review links with `vk review`. Older servers cannot verify which project they serve.

The CLI drives a [page contract](docs/page-contract.md). The included React runtime implements it. Connect the review page by adding `import videoKit from 'video-kit/vite'` and `videoKit()` to your Vite plugins after installing the tarball as a development dependency. See the [project layout](docs/project-layout.md), [agent instructions](SKILL.md) and [design notes](docs/design-notes.md).

Keep the server on loopback and open only trusted projects. Back up reviews and recordings in `.video-kit/` separately from source control. Run `npm test` in a clean checkout for the test suite (tests/README.md in the checkout).

See [third-party software](THIRD_PARTY.md) for dependency and binary notices.

## License

Copyright 2026 video-kit contributors.

The kit is licensed under the [Apache License, Version 2.0](LICENSE).

## Agent integrations

The local CLI and [agent guide](docs/agent-guide.md) work without a particular agent. Install the film dependency first. The following optional adapters are in the source checkout.

**Codex.** Merge the section in `adapters/codex/AGENTS.md` into the film project's instructions. Preserve the project's existing guidance.

**Claude Code.** From the kit checkout, use a session-only plugin with `claude --plugin-dir "$PWD/adapters/claude-code"`. For a persistent installation from a local checkout run

```sh
claude plugin marketplace add "$PWD"
claude plugin install video-kit@video-kit-local
```

In the film directory start a new session and invoke `/video-kit:film`. The plugin supplies instructions. The Vite plugin in the film's dev server is what saves review notes. Keep the checkout available for the local marketplace.

For multiple films use a different `--port` for each project. New review links carry an identifier derived from the local project path. A stale link should be regenerated after moving a project.
