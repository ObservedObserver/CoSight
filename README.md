# CoSight

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [Español](README.es.md)

**Review videos with your coding agent, one frame at a time.** Pause on a frame, mark a region and leave a note. CoSight connects the note to the shot and source file so your agent can make the edit, reply and show you what changed.

![A review note at 5.32 seconds asks for a larger blue dot on the curve. The timeline shows the corresponding shot and narration.](docs/review.png)

CoSight works with videos built as web pages. The included React and Vite template draws each frame from a clock. Review drafts in the browser with synced audio, compare cuts and render an approved cut to MP4. You can also use the CLI on its own.

## Quick start

You’ll need Node.js 20.11 or later and npm. We recommend macOS. Linux uses software rendering. Windows is unsupported. The review interface is in Chinese. Setup downloads FFmpeg and Chromium.

Run these commands in a directory where you want to create a new project.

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

Open the URL printed by the last command. The 12-second demo includes narration timings but no audio file.

The [cosight package](https://www.npmjs.com/package/cosight) includes the `cosight` command and its short alias `vk`. Use `npx vk` only after installing the project dependencies. The npm package named `vk` is unrelated.

## Try a review

1. Pause near 5.32 seconds, press **M**, type “Make the blue dot bigger” and press **Enter**.
2. Run `npx vk notes`. The note identifies the `clock` shot and the `Clock` component in `src/scenes/c1_page.tsx`.
3. Ask your agent to enlarge the dot, or change the circle’s radius from `r={16}` to `r={28}` yourself. Run `npx vk check`.
4. Replace `ID` below with the note ID, reply and open the next review round.

```sh
npx vk notes --resolve ID --as done --reply "Enlarged the blue dot"
npx vk review
npx vk diff
```

Open the new link. Only the second shot should have changed. Stop the preview with `npx vk dev --stop` when you’re done.

## Agent integrations

Any coding agent can follow the [agent guide](docs/agent-guide.md) or the [Skill](SKILL.md). The optional adapters below are in the [source repository](https://github.com/ObservedObserver/CoSight). Clone it before using them.

### Codex

Merge the [CoSight instructions](adapters/codex/AGENTS.md) into your film’s `AGENTS.md`. Keep any existing project guidance.

### Claude Code

Run the following from the CoSight repository root and keep the checkout available for the local marketplace.

```sh
claude plugin marketplace add "$PWD"
claude plugin install cosight@cosight-local
```

Start a new Claude Code session in the film directory and invoke `/cosight:film`. For a single session, use `claude --plugin-dir "/absolute/path/to/CoSight/adapters/claude-code"` from the film directory instead.

## Existing projects

Run `npm install -D cosight`. Import `videoKit` from `cosight/vite` and add `videoKit()` to your Vite plugins to save review notes. The React runtime is available from `cosight/runtime`. See the [page contract](docs/page-contract.md), [project layout](docs/project-layout.md) and [design notes](docs/design-notes.md).

When migrating from the local `video-kit` package, update the imports and keep `video-kit.json` and `.video-kit/`. Restart Vite and run `npx vk review` after upgrading or moving the project. Give each simultaneous preview a different `--port`.

## Development

To work from source, link a new film to your checkout. Choose a different project name if `my-film` already exists.

```sh
git clone https://github.com/ObservedObserver/CoSight.git
cd CoSight
npm ci
./vk setup
./vk init ../my-film
cd ../my-film
npm install
npx vk doctor
```

Run `npm test` from a clean CoSight checkout. Once it finishes, run `sh tests/test-install.sh` to check both linked and packed installs. To try a local tarball, run `npm pack` in the checkout and pass `--kit file:/absolute/path/to/cosight-VERSION.tgz` to `./vk init`. Keep the archive for reinstalls.

## Privacy and feedback

Keep the preview on localhost and open only trusted projects. Back up the notes and recordings in `.video-kit/` separately. When [reporting an issue](https://github.com/ObservedObserver/CoSight/issues), include the OS, Node.js version, agent and a minimal example. Remove private media, paths and credentials first.

## License

[Apache License 2.0](LICENSE) · [Third-party software](THIRD_PARTY.md)

Copyright 2026 CoSight contributors.
