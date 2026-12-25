# {{title}}

This film is cut from real footage. `film.json` holds the cut and `transcripts/` what is said. The footage itself stays where it was and is only read.

```sh
npm install
npx vk cut show          # the cut as a script
npx vk cut text ID       # what is said in a source
npx vk cut render        # a draft in out/cut/
npx vk cut check         # places to look at and listen to
npx vk cut undo          # take back your latest edit
```

Graphics are components in `src/graphics.tsx`. The full guide is in `node_modules/{{kitName}}/docs/cutting-footage.md`.
