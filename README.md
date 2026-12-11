# CoSight

[中文快速上手](docs/quickstart-zh.md) · [Agent guide](docs/agent-guide.md) · [Report an issue](https://github.com/ObservedObserver/CoSight/issues)

**Review a video with your coding agent, one frame at a time.** Pause on a frame, point to a region and leave a note. CoSight gives the agent the time, shot and matching source file. The agent can edit the scene, reply to the note and show you what changed between cuts.

![CoSight review of the sample at 5.32 seconds. A note asks for a larger blue dot on the curve.](docs/review.png)

In this example, “make the dot bigger” lands on the `clock` shot in `src/scenes/c1_page.tsx`. The reviewer never needs to find that file.

CoSight works with videos built as web pages. The included React and Vite template renders each frame from a clock. You can review a draft in the browser with synced audio, compare revisions and render an approved cut to MP4. The local CLI works with or without an agent.

## Try a 12-second film

Use Node.js 20.11 or later and npm on macOS. Linux has a software rendering path. Windows is unsupported. The review interface is in Chinese. Installation downloads Chromium and FFmpeg.

Start in a directory with room for a new project and a free preview port. The [npm package](https://www.npmjs.com/package/cosight) provides both `cosight` and its short alias `vk`. New projects use the version that created them.

```sh
npx cosight@latest init my-film
cd my-film
npm install
npx cosight setup
npx cosight doctor
npx cosight dev --detach
npx cosight check
npx cosight review
```

Open the printed URL. The demo has narration timings and no audio file.

1. Pause near 5.32 seconds, press **M**, type “Make the blue dot bigger” and press **Enter**.
2. Run `npx vk notes` in the demo directory. Look for the shot, source path and note ID.
3. Ask your agent to address the note, or change `r={16}` to `r={28}` on the circle in `src/scenes/c1_page.tsx`. Check the result with `npx vk check`.
4. Reply with `npx vk notes --resolve ID --as done --reply "Enlarged the dot"`, replacing `ID` with the actual note ID.
5. Run `npx vk review` and `npx vk diff`. Open the new link to compare the cuts. When finished, run `npx vk dev --stop`.

Only run `npx vk` after installing the project dependencies. The registry package named `vk` is unrelated.

### Install from source

Run these commands to use a local tarball instead. Keep it available for reinstalls. You can also omit `--kit` when running `./vk init` from the checkout to link the checkout directly.

```sh
git clone https://github.com/ObservedObserver/CoSight.git
cd CoSight
npm ci
./vk setup
work="$(mktemp -d)"
archive="$(npm pack --silent --pack-destination "$work")"
./vk init ../my-film --kit "file:$work/$archive"
cd ../my-film
npm install
npx vk doctor
```

## Use an existing project

**Upgrading?** Restart existing preview servers and regenerate review links with `vk review`. Older servers cannot verify which project they serve.

The CLI drives a [page contract](docs/page-contract.md). The included React runtime implements it. Connect the review page by adding `import videoKit from 'cosight/vite'` and `videoKit()` to your Vite plugins after running `npm install -D cosight`. Existing projects keep `video-kit.json` and `.video-kit/`. When migrating the local package name, update imports to `cosight/runtime` and `cosight/vite`. See the [project layout](docs/project-layout.md), [agent instructions](SKILL.md) and [design notes](docs/design-notes.md).

Keep the server on loopback and open only trusted projects. Back up reviews and recordings in `.video-kit/` separately from source control. Run `npm test` in a clean checkout for the test suite (tests/README.md in the checkout).

See [third-party software](THIRD_PARTY.md) for dependency and binary notices.

## Agent integrations

The local CLI and [agent guide](docs/agent-guide.md) work without a particular agent. Install the film dependency first. The following optional adapters are in the source checkout.

**Codex.** Merge the section in `adapters/codex/AGENTS.md` into the film project's instructions. Preserve the project's existing guidance.

**Claude Code.** From the kit checkout, use a session-only plugin with `claude --plugin-dir "$PWD/adapters/claude-code"`. For a persistent installation from a local checkout run

```sh
claude plugin marketplace add "$PWD"
claude plugin install cosight@cosight-local
```

In the film directory start a new session and invoke `/cosight:film`. The plugin supplies instructions. The Vite plugin in the film's dev server is what saves review notes. Keep the checkout available for the local marketplace.

For multiple films use a different `--port` for each project. New review links carry an identifier derived from the local project path. A stale link should be regenerated after moving a project.

## Feedback

[Open an issue](https://github.com/ObservedObserver/CoSight/issues) with your OS, Node version, agent and the smallest example that reproduces the problem. Please remove private notes, recordings, paths and credentials before sharing.

## License

Copyright 2026 CoSight contributors.

[Apache License, Version 2.0](LICENSE)
