# Connect a web page to CoSight

CoSight opens the film in a browser and asks the page to draw specific frames. Any framework can implement this contract. If you use React, the [starter runtime](#react-runtime) implements it for you.

## Render URL

CoSight opens a URL such as `http://localhost:5173/?render=1&t=3&fps=60&comp=film`.

| Parameter | What the page should do |
| --- | --- |
| `render=1` | Draw at the composition's full size and hide playback controls. |
| `t` | Draw the initial frame at this many seconds on the page clock. |
| `fps` | Use this frame rate for the page clock. CoSight divides the output frame rate by `speed`. |
| Project query | Read any additional parameters from `video-kit.json`, such as `comp=film`. |

## Expose `window.__director`

CoSight waits for `ready` before requesting frames. It captures each frame after the promise returned by `setFrame` resolves.

| Field | Required | Behavior |
| --- | --- | --- |
| `ready` | Yes | Set to `true` when the first frame is fully drawn. |
| `fps` | Yes | Frame rate of the page clock. |
| `totalFrames` | Yes | Number of frames in this composition. |
| `setFrame(f)` | Yes | Draw frame `f`. Resolve the promise only after asynchronous content has loaded and the DOM has settled. |
| `cuts` | No | Shot boundaries in page seconds. CoSight splits work here for parallel rendering and segment caching. |
| `width`, `height` | No | Dimensions in pixels when the project omits `size`. |
| `duration`, `lead` | No | Total duration and the delay before the story starts, both in page seconds. Story time is page time minus `lead` (default 0). |
| `cues` | No | Audio cues registered during rendering and written alongside the film. |
| `pure` | No | Set to `true` if every frame depends only on time and can be drawn without stepping through earlier frames. |

## Clocks and cuts

| Clock | Used for | Seconds |
| --- | --- | --- |
| `story` | Scene timing, `SHOTS.from` and `SHOTS.to` | `page - lead` |
| `page` | Drawing frames and publishing cuts | `story + lead` or `film × speed` |
| `film` | Finished video, review notes and CLI times | `page / speed` |

With `mountFilm`, set `Composition.cuts` to the story starts after the first shot, as in `SHOTS.slice(1).map(s => s.from)`. The runtime adds `lead` once when publishing `window.__director.cuts`. If you publish it yourself, add `lead` once before assigning the array. With a 2-second lead and 1.5× playback, story second 3 is page second 5 and film second 3⅓ (frame 200 at 60 fps). See [upgrading](upgrading.md) to check an existing cut.

## Supply review details

The [standard layout](project-layout.md) supplies named tracks automatically. A page can instead set `window.__reviewDetails` to `{ clock, tracks }`. Choose one clock for all clip times. Use `'story'` (the default), `'page'` or `'film'`. The older `'source'` means `'story'`. This setting never changes the clock of `__director.cuts`.

Each track has `{ id, kind, label, clips }` and can specify `declFile` for the file that places its clips. Each clip needs a unique `id` on its track and a span from `start` (inclusive) to `end` (exclusive). The following clip fields are optional.

- `track` to group a clip on a `kind: 'shot'` track, just like a tag in `SHOTS`.
- `file` and `component` for the implementation path and component name.
- `media: { src, in, out }` for the media path and source range, with optional `rate` and `audioRef`. The timeline passes this metadata through unchanged.
- `label`, `text` and `source` for a display name, wording and source description or path.

## Make frames reproducible

The same inputs must produce the same frame for segment caching, snapshot renders and revision comparisons to work. Compute animation from the page clock. During rendering, CoSight freezes the document timeline so the runtime can seek CSS animations to the requested time.

When `pure` is unset or false, CoSight steps forward from up to `preroll` seconds before the target. This gives stateful effects, such as scripted DOM transitions, time to settle.

## Keep the levels of real footage

A `<video>` clip can render with different brightness than its file. On macOS, Chromium converts H.264, HEVC, AV1 and VP9 clips tagged BT.709, or carrying no tag, from Apple's video gamma (about 1.96) to sRGB. Midtones rise by up to 10 luma levels out of 255, and near-black drops by up to 4. Software decoding leaves the same clip unchanged, so Linux can produce a different picture. Code-drawn colors are unaffected.

To keep the file's own levels everywhere, mark the clip's transfer function as sRGB before placing it. The command copies the video without re-encoding.

```sh
ffmpeg -i clip.mp4 -an -c copy -bsf:v h264_metadata=transfer_characteristics=13 -color_trc iec61966-2-1 clip-levels.mp4
```

For HEVC, replace `h264_metadata` with `hevc_metadata` and add `-tag:v hvc1`. For AV1, use `av1_metadata`. Changing only the MP4 container tag has no effect on H.264. HDR clips need tone mapping first.

Do this only for films rendered on a Mac: on Linux the retagged clip shifts and the original does not. Do this before grading. Retagging changes the picture in both the review page and the export, so leave the clips of an approved film as they are.

## React runtime

In the starter project, `src/comps.ts` exports the composition loader. Use it from the page entry point.

```ts
import { mountFilm } from 'cosight/runtime';
import { loadComposition } from './comps';

await mountFilm({ load: loadComposition, defaultComp: 'film' });
```

`mountFilm` selects a composition using `?comp=`, mounts it in `#root` and publishes `window.__director`. Interactive visits include a playback bar. Render requests hide it.

- Use `director.track(promise)`, `director.addBusy(fn)` and `director.observe(node)` to tell the runtime when work is still pending.
- Read the clock with `useFrame`, `useTime` or `useAbsTime`. Build scenes with `Seq`, `interp`, `spring`, `keyframes` and `Easing`.

The package ships the runtime as TypeScript. Your project's Vite server compiles it, and the CoSight plugin lets the runtime share the project's React instance.

For named shots, chapters, narration and subtitles in the review timeline, see the [project layout](project-layout.md).
