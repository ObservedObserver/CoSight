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

When using `mountFilm`, write `Composition.cuts` in story seconds, just like `SHOTS.from`. The runtime adds `lead` when publishing `window.__director.cuts`. With a 2-second lead, a cut at story second 3 appears at page second 5. If you publish `__director` yourself, supply 5 directly.

## Make frames reproducible

The same inputs must produce the same frame for segment caching, snapshot renders and revision comparisons to work. Compute animation from the page clock. During rendering, CoSight freezes the document timeline so the runtime can seek CSS animations to the requested time.

When `pure` is unset or false, CoSight steps forward from up to `preroll` seconds before the target. This gives stateful effects, such as scripted DOM transitions, time to settle.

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
