# Cutting footage

Use `vk cut` to edit real footage from the command line: interviews, tutorials, screen recordings and product demos. Your agent reads what is said, cuts by quoting it, covers it with other pictures or graphics, renders and listens back. The original files are only read.

Run commands inside the project. Every edit prints what changed and can be undone.

## Start

```sh
vk cut new my-film --from ~/Movies/shoot   # a folder or one file
cd my-film
vk cut media                               # what was imported, with ids
vk cut text talk                           # what is said, sentence by sentence
```

The first picture decides the size and frame rate. Override them with `--size 1080x1920` and `--fps 25`. Add more files with `vk cut import PATH --as ID`. Folders inside a folder are not read, so import them by name. For speech in another language, run `vk cut media talk --lang zh-CN` before `vk cut text`.

**Transcripts.** On macOS 26 the system recognizer runs on your machine and nothing is uploaded. Elsewhere, import one: `vk cut text talk --import words.json`. It accepts Whisper JSON with word times (`--word_timestamps True --output_format json`), SRT and VTT. Subtitles have no word times, so cuts made from them are approximate. Names and terms are often misheard. Correct them once with `vk cut media talk --fix "Federico Fagin=Federico Faggin"`, and captions follow. Transcripts are saved in `transcripts/`. Keep that folder with the film, because captions and quotes depend on it. You can correct the words and times there by hand, and a transcript that gets replaced is kept in `transcripts/older/`. Mandarin needs more correction than English. Listening takes about a minute for 20 minutes of footage, so run it in the background for long files.

## Build the cut

Place speech by quoting its first and last words. Cuts land on a quiet frame beside the word. Between sentences that works well. In the middle of fluent speech words run together, so listen to those cuts.

```sh
vk cut place open talk --from "So how did anyone" --to "here's how"
vk cut place story talk --from s12 --to s15 --drop "you know" --after open
vk cut place logo b-roll --in 0:04 --out 0:07
```

`s12` is a sentence number from the latest `vk cut text`. It works in `place`, `drop` and `split`. For `--on`, `--until` and cues, quote the words. If a quote occurs more than once, the command lists the places. Quote a few more words.

Look before choosing pictures. `vk cut shots ID` lists the shots of a source with a contact sheet, and `vk cut look ID --from 1:00 --to 2:00` shows frames beside the words.

```sh
vk cut cover screen demo --in 0:12 --on "open the settings" --until "press save" --inset br
vk cut graphic flow Steps --on "three steps" --until "and export" --props '{"items":["Import","Cut","Export"]}'
vk cut graphic name --text "Ada Park" --sub "Engineer" --on "I'm Ada" --for 3
vk cut graphic part2 --text "Part two" --for 2 --after story
vk cut sound music song --gain -16 --duck -8 --fade-in 1 --fade-out 2
vk cut captions on
```

- A **cover** hides the main picture while the voice goes on. `--inset br` keeps the speaker in a corner. `--box x,y,w,h` uses fractions of the frame. `--sound` keeps the cover's own sound.
- A **graphic** is a component exported from `src/graphics.tsx`, or a line of `--text`. Write components with `useTime()`, which starts at 0, and `dur`. The background is transparent. Run `npm install` once before rendering components.
- With `--on "words"` a clip is attached to that moment of the source. Cut or move anything before it and it stays on the same words, in that clip. The same words used elsewhere in the film do not attract it.
- Several beats in one graphic need **cues**. Add `--cue router="most routers" --cue shrink="a small program"` and the component receives `cues.router` and `cues.shrink`, in seconds from its start. Times written into the component do not follow an edit. The words have to be said while the graphic shows. `vk cut cue flow` lists the cues, and `vk cut cue flow router="other words"` changes one.
- `vk cut frame 0:12 0:15.5` draws single frames of the film as they will look, without a render.
- If the words a clip or cue hangs on are cut, `vk cut show` lists it and rendering stops until you decide. Attach it to other words, remove it, or accept where it is now with `vk cut keep CLIP`.

`--replace` puts a new clip where the one with that name is, and removes the pieces that `--drop` made of it. Clips on the main track can also sit in part of the frame, beside a graphic: `vk cut set story box '[0.5,0.2,0.5,0.6]'`.

## Change it

| Command | Effect |
| --- | --- |
| `vk cut show` | The cut as a script, with places to look at again. `--full` prints all words. |
| `vk cut drop story "um, basically"` | Take words out of a clip. |
| `vk cut trim story --out -0.3` | Move an edge. Everything after it follows. `@12.5` sets it to that time in the source. |
| `vk cut roll story --by 0.2` | Move the cut between two clips. The film keeps its length. |
| `vk cut slip story --by -0.5` | Use another part of the source in the same place. |
| `vk cut split story --at "but then"` | Two clips, divided before those words. |
| `vk cut move story --before open` | Reorder. |
| `vk cut set story zoom 1.15` | Any field of `film.json`. `null` clears it. |
| `vk cut undo` | Take back your latest edit. `vk cut undo e0007` takes back an earlier one and keeps those since. |

Add `--plan` to see the result without changing anything, and `--who NAME` to sign an edit. `vk cut log` lists who changed what. Several edits, all or nothing: `vk cut do '[{"op":"trim","clip":"main/story","edge":"out","by":-6},{"op":"remove","clip":"cover/screen"}]'`, in frames. You can also edit `film.json` by hand. The next command logs it as an edit that can be undone. If the file is lost or no longer reads, `vk cut restore` brings back the last good version and keeps yours beside it. Do not change `fps`: every time in the file counts frames.

When several agents share a cut, give each a `--who`. `undo` then refuses to take back someone else's latest edit unless you name it.

## Render and check

```sh
vk cut render      # out/cut/NAME-draft.mp4 and .srt, 720p
vk cut check
vk cut sheet
```

After an edit only the changed pieces are made again. A render replaces earlier renders, never footage or files made elsewhere. Subtitles you edited in `out/cut` are kept under another name. `vk cut check` transcribes the render again and compares it with the plan. It also reports half sentences, noisy cuts, jump cuts, stray shots, black or silent stretches and uneven levels. These are places to look and listen. It cannot tell whether the cut is any good, so ask a person to watch it.

A zoom on every second piece (`vk cut set story-2 zoom 1.15`) or a cover hides a jump cut.

A full-size file is an export. When the user asks for it, record their words with `vk stage export --by "…"` and run `vk cut render --profile final`.

## film.json

Times are whole frames at the film's rate. `in`, `out` and `src` count from the start of a source. The main track plays its clips in order, and other tracks are placed with `at`.

```json
{"id": "story", "media": "talk", "in": 1320, "out": 1610, "zoom": 1.15}
{"id": "screen", "media": "demo", "in": 360, "at": {"media": "talk", "src": 1402, "clip": "main/story"}, "to": {"media": "talk", "src": 1533, "clip": "main/story"}}
```

`at` is a source moment, a clip edge (`{"clip": "main/story", "edge": "end", "offset": -30}`) or a film frame. `cues` holds named moments of the same kinds. `zoom` takes 1 to 8, `focus` its center as `[x, y]` fractions, and `fit` is `contain` or `cover`. `lead` and `tail` let sound start before or run after its picture. `mid` is the middle of the word an anchor belongs to. The word counts as cut once its middle is gone. Captions take `size` and `pos` (`bottom` or `top`). Unknown fields are refused. Field names are listed in [cut.d.ts](https://github.com/ObservedObserver/CoSight/blob/main/src/types/cut.d.ts).

## Use the cut engine in another editor

The CLI owns the cut format and editing rules. Import the same functions from the
CoSight package in Node or a browser. The editing functions do no file or device I/O.

```ts
import { applyOps, validate, type CutDoc, type CutOp } from 'cosight/cut'

export function propose(doc: CutDoc) {
    const edits: CutOp[] = [{ op: 'cutout', clip: 'main/story', from: 1400, to: 1430 }]
    return applyOps(validate(doc), edits)
}
```

Here the frames are measured from the start of the source. The example removes
frames 1400 through 1429. For several gaps in one clip, work from the last gap
back to the first so the original clip ID keeps pointing to the earlier material.
`applyOps` returns a new document, the resolved positions before and after the
edit, and the changes. A failed operation leaves the input intact. Hosts should
keep the original until approval and check that it is still the reviewed revision.

Use `cutImpact(result, edits)` from `cosight/cut` for the CLI's proposal checks.
`loose` lists newly broken timing or attachments, including individual named cues.
`moved` lists untouched attached clips that would start over different footage.
Keep these warnings separate from the full list of problems in `result.after`.

For audio monitoring, call `await decodeSourceAudio({ dir, ffmpeg, media })` from
`cosight/cut-render` in Node. Supply a host-owned working directory and a local
`media.file` with optional `track` and `mark`. Omit the track to use the same
automatic choice as import and export. An explicit track counts from 1 and can
be silent. A video with no audio returns `null`. An invalid selection throws.
Read the returned `file` as interleaved signed 16-bit little-endian stereo PCM at
`sampleRate` Hz. `samples` counts stereo frames, `track` is the chosen track, and
`tracks` is the number of readable audio streams. The host can share the cache
across selections and remove it after reading. These are the source samples
before clip speed, effects and final loudness processing.

When a media entry has a `mark`, compare it with `await recordingMark(blob)` from
`cosight/cut` before reusing a cached recording. This reads up to 1 MiB of samples
from the bytes you will play. A file path alone cannot identify a recording.

`cosight/transcript` shares word alignment, corrections, caption line breaks
and subtitle parsing. `parseSubtitleCues(text)` preserves cue boundaries in seconds
and rejects partial imports. The CLI uses its permissive `'cli'` mode. Both skip
WebVTT notes and style blocks. Use `import.meta.resolve('cosight/transcribe.swift')`
to locate the macOS recognizer source. The host handles compilation and audio input.

For automatic captions, read the original `transcripts/<id>.json` files into
a `Record<string, Transcript>` keyed by media ID. Use `fitsTranscript(t, media)`
to check the recording, sound track and requested language when choosing
between saved versions. `cutCaptions(doc, transcripts)` applies the film's
corrections and follows the words through cuts, speed changes and voiceovers.
Each line has `text` and two film frames, `start` (inclusive) and `end`
(exclusive). Call `srt(lines, doc.fps)` for SubRip text.

Use `resolveCut(doc)` for the playhead, track lanes and the export range. Its
positions are film frames. `sourceFrame` maps a film frame to the corresponding
frame of a placed clip. `pictureFit` shares the compositor's crop, zoom and
focus math with a preview. Keep UI state, local file handles and undo history
in the host. A plugin checkout builds and tests independently of Desktop.

### Render a document from Node

An editor with its own drawing surface can supply transparent layers directly.
The same renderer used by `vk cut render` handles source timing, covers, audio
mixing, normalization, encoding and the final frame count check. For example,
to render a footage-only film with no graphics or captions, use

```ts
import { renderDocument } from 'cosight/cut-render'

const result = await renderDocument({
    doc, dir: privateWorkDir, ffmpeg: ffmpegPath, out: newMoviePath, layers: [],
})
```

Give each concurrent job its own working directory. Media paths are absolute
or relative to that directory. Before copying large media, call
`const check = prepareRender(privateWorkDir, stagingBytes)` from `cosight/cut-render`.
The optional byte count includes the planned copy in the initial disk check.
Call `check()` between writes to apply the CLI's disk and memory limits.
The output must be a new MP4 on a filesystem that supports hard links.
Check `result.damaged` before delivering an export.

Pass the same `transcripts` to `renderDocument` to use word times in the mix
and write an SRT beside the movie, even with captions turned off.
`result.srt` gives its path. It is `null` if there are no lines or an SRT
already exists. The existing file is left alone.

This API skips the project page. Supply **all** graphics, text and burned
captions as layers. Each has an absolute `file`, a `start` frame (inclusive),
an `end` frame (exclusive), and booleans `still` and `card`. Use a full-frame
PNG for a still or a transparent movie at the film rate for an animation.
Cards sit below covers, other graphics above. Within each group, later
layers draw over earlier ones. Optional `fade` is the number of frames of
opacity fade at each end. To draw the same titles and captions as the CLI,
use `textHtml(clip, width, height, reserveBottom)` and
`captionHtml(text, size, width, height, top)` from `cosight/cut-art`.
Set `reserveBottom` when burning captions at the bottom of the picture.
For custom React graphics, draw the project's components in the host or
use `vk cut render` to run the project page.

### Open a Desktop project

In the saved folder run `npm install` to install the bundled `cosight.tgz`,
then `npx vk cut show` and `npx vk cut render`. The folder uses the regular
footage template and `film.json`. The built-in graphics `Still` (embedded PNG
or JPEG in `props.image`), `Motion`, `NativeTitle` and `NativeCaption` share
their canvas drawing functions through `cosight/cut-art`. Titles and captions
with `props.hidden` remain editable without appearing in the movie. A project's
own exports from `src/graphics.tsx` take precedence over the built-ins.

## Footage it handles

It reads what FFmpeg reads, including H.264, HEVC, ProRes, AV1 and VP9. Uneven frame rates, camera rotation, interlaced pictures and late sound are handled. With several sound tracks the first that is not silent is used. Choose another with `vk cut media ID --track 2`. Damaged stretches are named after a render.

If a file moves, run `vk cut media ID --file NEW_PATH`. HDR is converted to normal range. Sound is leveled per source and set to -16 LUFS overall. Change this with `vk cut render --target`.

Decoded sound takes about 700 MB per hour of footage, in `.video-kit/media/`. MPEG-TS, AVCHD and some AVI files are also copied there once, so they can be cut exactly. Drawn graphics and pieces of the film are in `.video-kit/cut/`, up to about 1.5 GB each. Both folders are made again when needed. `vk disk` shows their size, and `vk disk --prune footage --yes` clears them.

Not supported yet: cross-dissolves, keyframed zooms, color grading, hand-set caption line breaks, several cameras in sync, still images and editing on the review page.
