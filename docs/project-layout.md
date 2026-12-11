# 工程约定和配置

`vk init` 建出来的工程就是按这份约定写的。渲染、自检、截图只需要[页面约定](page-contract.md)；这里说的是审片页的时间线（章节、镜头、配音、字幕、配乐各一条轨道）从哪里读数据。

## 时间线读什么

| 轨道 | 默认位置 | 要导出什么 |
| --- | --- | --- |
| 镜头 | `src/film.tsx` | `SHOTS: [{ id, from, to, C }]`（秒），`FILM_DURATION` |
| 镜头的源文件 | `src/scenes/c*_*.tsx`、`s*_*.tsx`、`end.tsx` | 导出镜头组件的模块。章节模块还可以导出 `CUTS()`、`BEATS()`、`NOTES()`，对应标题轨和注释轨 |
| 章节 | `src/chapters.tsx` | `CHAPTERS`（数组或函数）：`[{ at, name }]` |
| 配音 | `src/vo.ts` | `LINES: [{ id, text, start, end, file, take? }]`；时间表是估算时导出 `VO_ESTIMATED = true` |
| 字幕 | `src/subs*.json` | `[{ a, b, t }]`。有多份时按 `src/lang.ts` 的 `LANG` 取 `subs_<LANG>.json` |
| 配音波形 | `out/<版本>/vo.wav` | 混音叫 `out/mix-<版本>[-<变体>].wav` 时，找同版本的人声干声 |
| 配乐 | `out/music/<名字>-<版本>.flac` | 变体名对上文件名开头的那一条；否则按 `review.musicPrefer`；再否则用最新的 |

只有「正在播放 `SHOTS` 这张镜头表」的剪辑会接通：页面的 `__director.cuts` 和总长要与 `SHOTS` 一致。封面、另有镜头表的短片保持只有切点的基础视图。

## 换位置：`layout`

工程不是这样排的，就在 `video-kit.json` 里写 `layout`，只写和默认不同的几项：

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

路径相对工程目录。`scenes` 和 `subs` 是 Vite 的 glob 写法。改了 `layout` 要重启预览服务。

## `video-kit.json` 的全部字段

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `url` | `http://localhost:5173` | 预览服务的地址。`vk dev` 就在这里启动 |
| `query` | `{}` | 页面固定参数，比如 `{ "comp": "film" }` |
| `size` | 读 `__director` | `[宽, 高]` |
| `fps` | 页面自己的 | 成片帧率 |
| `speed` | 1 | 整片提速倍数：页面时钟按 `fps ÷ speed` 渲染，按 `fps` 编码 |
| `preroll` | 3 | 每个起点前逐帧预走的秒数。纯函数页面写 0 |
| `workers` | `auto` | 并行页面数 |
| `out` / `name` | `out/kit` / `film` | 输出目录、文件名前缀 |
| `watch` | `src`、`public`、`index.html` | 额外算进源码哈希的路径 |
| `deps` | `true` | 按函数跟踪每段用到的代码 |
| `layout` | 见上 | 时间线从哪里读 |
| `review.musicPrefer` | 无 | 同一版本有几条配乐、混音名又没指明时，优先文件名以它开头的那条 |
| `review.profiles` | 无 | 手写的时间线数据，写了就不走自动接通 |
| `otherRenders` | 无 | 正则。命令行匹配它的进程算「kit 之外的渲染」，渲染和测速时会提示 |
| `prompter`、`thumbs`、`diff`、`checkpoints` | — | 提词稿路径；后三项写 `false` 关掉缩略图、轮次对比、检查点 |

## 一个文件夹里的多个工程共用设置

在这些工程上面的任一层放一份 `video-kit.defaults.json`，字段和 `video-kit.json` 相同。每个工程读配置时，顺序是：kit 的默认值、最近的一份 `video-kit.defaults.json`、工程自己的 `video-kit.json`、命令行参数，后面的盖前面的；`layout` 和 `review` 逐项合并。适合放一个频道自己的习惯，比如配乐偏好和旧渲染脚本的进程名。

每个用户、每台机器的设置（Chromium 的目录）不在这里，在 `~/.config/video-kit/config.json`，由 `vk setup --browsers` 写。
