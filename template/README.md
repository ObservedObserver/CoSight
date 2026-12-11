# {{title}}

A film that is a web page, made with CoSight using the local `{{kitName}}` package.

```bash
npm install
npx vk setup            # once per machine: the Chromium that renders the film
npx vk dev --detach     # the dev server (npx vk dev --stop ends it)
npx vk review           # prints the review page's address: play, scrub, write notes on the picture
npx vk check            # walks the whole film looking for errors and blank stretches
npx vk stills 1,5,10    # a contact sheet of these moments
```

Only export after the user explicitly requests a final file. Set `EXPORT_REQUEST` to their exact words before running these commands. Leave it unset for a draft.

```bash
npx vk stage export --by "${EXPORT_REQUEST:?An explicit export request is required}" && \
  npx vk render --profile final        # out/kit/{{name}}-final.mp4
```

Where things are:

| File | What it holds |
| --- | --- |
| `src/film.tsx` | `SHOTS`: every shot with its start and end; the film component that mounts them |
| `src/scenes/c*_*.tsx` | the shots themselves, one module per chapter |
| `src/chapters.tsx` | `CHAPTERS`: the film's table of contents |
| `src/vo.ts`, `src/vo.json` | `LINES`: the narration, line by line, with times |
| `src/subs.json` | subtitle cues |
| `src/comps.ts` | the cuts this page can show (`?comp=film`) |
| `video-kit.json` | where the dev server is, frame rate, output name |

The review page's timeline reads the first five by these names. A film laid out differently sets `layout` in
`video-kit.json`.
