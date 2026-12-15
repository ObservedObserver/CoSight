# Project layout and configuration

`vk init` creates a project with the layout below. The [page contract](page-contract.md) is enough to render, check and capture frames. To show named tracks in the review timeline, expose the following data to the CoSight Vite plugin.

## Timeline inputs

| Track | Default location | Data |
| --- | --- | --- |
| Shots | `src/film.tsx` | Export `SHOTS` as `[{ id, from, to, C }]` with times in story seconds, and `FILM_DURATION`. Each shot can also have a `track`. |
| Shot sources | Modules matched by `layout.scenes` | Export the shot components. Chapter modules with `CUTS` can also expose `BEATS()` and `NOTES()` for titles and annotations. |
| Chapters | `src/chapters.tsx` | Export `CHAPTERS` as an array of `{ at, name }` or a function returning that array. |
| Narration | `src/vo.ts` | Export `LINES` as `[{ id, text, start, end, file, take? }]`. Export `VO_ESTIMATED = true` for estimated timings. |
| Subtitles | `src/subs*.json` | Provide `[{ a, b, t }]`. With multiple files, export `LANG` from `src/lang.ts` to select `subs_<LANG>.json`. |
| Voice waveform | `out/<version>/vo.wav` | Supply the isolated voice track for the version in `out/mix-<version>[-<variant>].wav`. |
| Music | `out/music/<name>-<version>.flac` or `.wav` | CoSight tries the mix variant as a filename prefix, then `review.musicPrefer`, then the newest matching file. |

The active composition's `__director.cuts` and duration must match the shot list. A cover or a shorter cut with a different shot list keeps the basic view with cut markers.

The film's `LANG` controls subtitle selection. Reviewers choose the interface language independently in the browser. Changing it preserves the cut and review round.

## Group shots on the timeline

Leave `track` out to keep a shot on the main track (`shots`). To put an insert on the predefined B-roll track, add the field to its existing entry in `SHOTS`.

```ts
{ id: 'desk', from: 4, to: 7, C: Desk, track: 'broll' },
```

The tag groups shots for review. It leaves render order, cuts and shot identity unchanged. A custom name such as `'interviews'` becomes both the track ID and role. It must not contain `/` or match an existing track ID such as `voice` or `subs`. Both `'main'` and `'shots'` keep the shot on the main track.

CoSight finds the implementation by looking for the component in exports of modules matched by `layout.scenes`. If your B-roll file falls outside those patterns, the implementation falls back to the film module (normally `src/film.tsx`). Add the file or a matching pattern to `scenes` to show its location.

## Override paths with `layout`

Set only the paths that differ from these defaults in `video-kit.json`. Paths are relative to the project directory. The `scenes` and `subs` fields use Vite glob patterns. Restart the preview server after changing `layout`.

```json
{
  "layout": {
    "film": "src/film.tsx",
    "chapters": "src/chapters.tsx",
    "voice": "src/vo.ts",
    "lang": "src/lang.ts",
    "scenes": ["src/scenes/c[0-9]*.tsx", "src/scenes/s[0-9]*.tsx", "src/scenes/end.tsx"],
    "subs": "src/subs*.json",
    "music": "out/music"
  }
}
```

## Configure `video-kit.json`

| Field | Default | Purpose |
| --- | --- | --- |
| `url` | `http://localhost:5173` | Address where `vk dev` starts the preview. |
| `query` | `{}` | Page parameters, for example `{ "comp": "film" }`. |
| `size` | Page dimensions | Output size as `[width, height]`. |
| `fps` | Page frame rate | Output frames per second. |
| `speed` | `1` | Playback multiplier. CoSight renders at `fps / speed` and encodes at `fps`. |
| `preroll` | `3` | Seconds to step through before a segment starts. Use `0` if frames depend only on time. |
| `workers` | `auto` | Number of pages rendering in parallel. |
| `out`, `name` | `out/kit`, `film` | Output directory and filename prefix. |
| `watch` | `src`, `public`, `index.html` | Paths included in the source hash. |
| `deps` | `true` | Track function use per segment for cache reuse. |
| `layout` | See above | Files and modules used by the timeline. |
| `review.musicPrefer` | Unset | Preferred music filename prefix when the mix leaves the choice open. |
| `review.profiles` | Unset | Supply explicit audio timeline data for a matching cut and mix. |
| `otherRenders` | Unset | Regular expression matching other render processes to report during rendering and benchmarking. |
| `prompter` | Automatic | Script path for recording narration. |
| `thumbs`, `diff`, `checkpoints` | Enabled | Set individual fields to `false` to disable automatic thumbnails, comparisons or checkpoints. |

## Share settings across projects

Place `video-kit.defaults.json` in a parent directory to share options such as a preferred music track. CoSight applies built-in defaults, the nearest ancestor's defaults file, the project's `video-kit.json` and command-line overrides in that order. Later values take precedence. CoSight merges `layout` and `review` one field at a time.

Use `vk setup --browsers <directory>` for a machine-specific Chromium location. CoSight stores it in `~/.config/video-kit/config.json`.
