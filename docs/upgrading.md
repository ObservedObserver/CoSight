# Upgrade an existing CoSight film

The review page offers new releases. Press **Update now**, or ask your agent to run `npx vk update` in the film's directory. Both install the release, check that it runs, restart a preview started with `vk dev` and put the old version back if something fails. CoSight 0.2.0 and earlier cannot do this yet. Update them once with `npm install -D cosight@latest` and restart the preview.

Each film has its own copy of CoSight, so updating one leaves the others as they are. Then check the film.

## 1. Run the existing cut

Keep `SHOTS` as written. CoSight continues to read the notes, checkpoints and fingerprints in `.video-kit/` in place. No file migration is needed.

Restart any preview server still running the old version. From the directory containing `video-kit.json`, use the project's installed `vk` and the same cut, speed and mix as before.

```sh
vk check
vk timeline
vk review
```

Open the new link and compare the picture, timing and notes with the previous review. For a static review page, rerun `vk review` after each upgrade to refresh the page files.

## 2. Check the cuts

Read the problems at the end of `vk timeline`. This read-only check runs when the Vite plugin reads `SHOTS` automatically. `vk check` checks the picture and optional mix separately.

| Result | Action |
| --- | --- |
| Named shots with no lead notice | Keep the cuts. With zero `lead` the story and page clocks agree. |
| `warning  probe.doubleLead` | Remove the manual addition of `lead` from `Composition.cuts`. Pass the story starts to `mountFilm`. It adds `lead` when publishing cuts. |
| `info  probe.missingLead` | In a custom director, add `lead` to each story cut before assigning `__director.cuts`, or use `mountFilm` with story cuts. |
| `probe.wrongCut` or only numbered cuts | Confirm the selected composition, plugin and [layout](project-layout.md). A cover can have its own cuts. Check the cut count, individual times and duration before changing any offset. |

Both notices leave named shots available. Until corrected, render segments and playback markers use the published cuts and can be off by one `lead` in page seconds. If the page supplies its own `__reviewDetails`, check the [clock convention](page-contract.md#clocks-and-cuts) directly. Each published cut should equal the next shot's `from + lead`. After a correction, repeat step 1.

## 3. Optionally label B-roll

1. Start from a reviewed cut with no unrelated edits. Run `vk timeline` to list all shots.
2. For an uncertain shot, inspect a frame inside it with `vk stills 5` (replace 5 with a film time). Compare the component name, picture and narration. Does the voice carry the story? Does the picture illustrate the words, like a close-up of a desk the speaker describes? Would the story still make sense without that shot? Leave doubtful shots untagged for a person to check on the review page.
3. Add `track: 'broll'` to a small batch of existing `SHOTS` entries. Keep their IDs, components, order and times.
4. Run `vk timeline --role broll`. Only the shots you tagged should have joined that list. Run `vk review` to record the new version, then `vk diff` to compare the two rounds. Expect zero editing changes even if the source file is listed as changed. Comparison needs both checkpoints and a Vite config. Run `vk check` and resolve any errors before the next batch.

## 4. Follow existing notes

Old notes still display and resolve. Use `vk notes --history` for previous rounds. After tagging, run `vk timeline --note ID` with the full note ID or a unique prefix of at least four characters.

When several shots share an ID, new review notes stay tied to the selected track. If that shot disappears, a same-ID shot on another track won't inherit its notes. For older notes, CoSight checks the original time before following a changed address. If the result is ambiguous, compare the original picture and time with the listed candidates before editing.

## 5. Current limits

Track tags do not provide cross-shot overlays, hide or solo controls, or separate audio mixing.

- For a B-roll overlay spanning several shots, draw it in the film component across that interval.
- To inspect one track, search for `track:broll` and jump to a result. The picture still shows the full composition.
- For separate audio tracks, mix them externally and review the resulting mix.
