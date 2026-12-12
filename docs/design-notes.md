# How CoSight renders and compares revisions

## Film time and page time

Reviewers mark moments in the finished film. CoSight converts those times to the page clock for rendering. A 60 fps export at `speed: 1.5` uses a 40 fps page clock and encodes at 60 fps. The frame at 2 seconds in the export shows 3 seconds of source animation.

Given the same inputs, a frame must look the same every time. Set `pure` only if the page can draw any frame directly from time. A scene that depends on previous frames needs preroll. See the [page contract](page-contract.md).

## What a comparison can detect

The review page saves notes with their positions and proposed edits. The agent edits the source and records a reply for each note. A checkpoint captures the project source and the mix for that round.

CoSight compares shot timing, chapters, subtitles, narration and rendered frames. It aligns shots by ID where possible, so moving an unchanged shot need not flag every frame that follows. The default scan samples five frames per second and can miss a brief flash. Image and video regions use a wider tolerance for decoding noise. For a precise check, inspect the relevant frame with `vk stills`.

## Segment reuse and export snapshots

CoSight records which functions each segment runs. Editing a function body can leave segments that never called it in the cache. Shared constants, styles or cuts can invalidate the entire film. Preroll may also bring a change into a neighboring segment. Resolve page errors before relying on cached results.

By default, a final render starts a private Vite server with a frozen copy of the project. Relative imports outside the project, symlink targets, `node_modules` and output directories can still refer to live files. Keep them stable during export. See [loading covers separately](cover-film-isolation.md) for ways to keep unrelated edits out of the film's dependencies.

## Local project data

Keep the preview server on localhost and use trusted projects. Review notes, recordings, media paths and checkpoints can contain private information. Keep `.video-kit/`, mixes and working caches out of version control. Back up valuable recordings and review history separately.
