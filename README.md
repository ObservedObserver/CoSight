# CoSight

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [Español](README.es.md)

**Review videos with your coding agent, one frame at a time.** Pause on a frame, mark a region and leave a note. CoSight connects the note to the shot and source file so your agent can make the edit, reply and show you what changed.

![A review note at 5.32 seconds asks for a larger blue dot on the curve. The timeline shows the corresponding shot and narration.](docs/review.png)

CoSight works with videos built as web pages. The included React and Vite template draws each frame from a clock. Review drafts in the browser with synced audio, compare cuts and render an approved cut to MP4. You can also use the CLI on its own.

## Quick start

Install Node.js 20.11 or later and npm. The `cosight setup` command downloads FFmpeg and Chromium.

Run these commands in a directory where you want to create a new project.

```sh
npx cosight@latest init my-film
cd my-film
npm install
npx cosight setup
npx cosight doctor
npx cosight dev --detach
npx cosight check
npx cosight timeline
npx cosight review
```

Open the URL printed by the last command to explore the 12-second demo and its narration markers on the timeline.

Add `track: 'broll'` to a shot in `SHOTS` to group it on the B-roll track without changing the cut.

The [cosight package](https://www.npmjs.com/package/cosight) provides the `cosight` command and its short alias `vk`. After installing the project dependencies, you can use `npx vk` in the project directory.

## Cut real footage

Have recordings instead of code? Your agent can cut them by quoting what is said.

```sh
npx cosight@latest cut new my-cut --from ~/Movies/shoot
cd my-cut
npm install
npx vk cut text talk
npx vk cut place intro talk --from "first words" --to "last words"
npx vk cut render
```

Replace `talk` with an ID from the import list. Covers, titles and graphics stay attached to the words they illustrate when you cut something earlier. Every edit can be undone. Speech to text runs on your machine with macOS 26. On other systems, import a transcript. This works from the command line for now. See [Cutting footage](docs/cutting-footage.md).

## Interface language

The review page supports English and Simplified Chinese. It follows your browser’s language on the first visit and defaults to English if neither language matches. Use the language menu in the top bar to change it. The browser remembers your choice for that preview address. Switching reloads the page at the current playhead and keeps your note draft.

To share a link in a specific language, add `&lang=en` or `&lang=zh` to the review URL. This setting overrides the browser preference. Both links share the same cut, notes and review round.

The CLI always uses English for help, diagnostics and summaries. Film text, captions, notes and replies stay in their original language. After upgrading, restart the preview server and run `npx vk review` to update existing review pages.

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

Already using CoSight? When a new version is out, the review page offers it. Press **Update now** or ask your agent to update. See the [upgrade guide](docs/upgrading.md).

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

Keep the preview on localhost and open only trusted projects. Once a day, CoSight asks npm for its newest version. The request contains nothing about your films. Set `VK_NO_UPDATE_CHECK=1` to turn it off. Back up the notes and recordings in `.video-kit/` separately. When [reporting an issue](https://github.com/ObservedObserver/CoSight/issues), include the OS, Node.js version, agent and a minimal example. Remove private media, paths and credentials first.

## License

[Apache License 2.0](LICENSE) · [Third-party software](THIRD_PARTY.md)

Copyright 2026 CoSight contributors.
