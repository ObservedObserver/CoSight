# Load cover compositions separately

If your project includes covers, load each cover only when the preview requests it. This keeps cover edits out of the film's dependency graph so CoSight can reuse cached film segments.

## Load a cover on demand

In the starter project's `src/comps.ts`, keep the static import for the film. Give cover compositions IDs starting with `cover` and load them from `src/covers/`.

```ts
export async function loadComposition(id: string): Promise<Composition | undefined> {
    if (id.startsWith('cover')) {
        const { COVERS } = await import('./covers');
        return COVERS[id];
    }
    return COMPS[id];
}
```

Export `COVERS` from `src/covers/index.tsx`. At module scope, declare only components, constants and functions. Decode images, load fonts and perform other asynchronous setup in each composition's `prepare()` callback. The runtime waits for it before drawing the first frame.

```tsx
import type { Composition } from 'cosight/runtime';

function Cover() { return <div>Example</div>; }

export const COVERS: Record<string, Composition> = {
    coverWide: {
        component: Cover, duration: 1, width: 1920, height: 1080,
        prepare: async () => { await document.fonts.ready; }
    }
};
```

## Check the dependencies

1. Open the film and look for requests to `covers/` in the browser's network panel. Trace any requests through static imports, re-exports and CSS. Put shared components in a module that both compositions can import directly.
2. Check eager imports, watch paths and any font script that scans the source for characters. For example, in `src/fx/fonts.ts`, exclude covers with `import.meta.glob(['../**/*.tsx', '!../covers/**'], { query: '?raw', eager: true })`.
3. Run `vk stills 0 --query comp=film` and `vk stills 0 --query comp=coverWide --full`. Change the cover alone and repeat both commands. The cover should change and the film frame should stay the same.

A [render snapshot](design-notes.md) freezes source inside the project. Keep external dependencies and symlink targets stable throughout the export.
