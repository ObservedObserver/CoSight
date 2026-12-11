# 页面约定

vk 把一部片子当成一个网页来渲染、检查和审片。它对这个网页只有下面这些要求。满足了，用什么框架画都可以。

## 网址

```text
<url>/?render=1&t=<起始秒>&fps=<帧率>&<video-kit.json 里 query 的参数>
```

- `render=1`：由 vk 打开。页面按真实尺寸画，不显示播放控件。
- `t`：页面准备好时应当停在的时间（秒）。
- `fps`：这次渲染用的帧率。提速片是 `成片帧率 ÷ speed`。

## `window.__director`

| 字段 | 必需 | 含义 |
| --- | --- | --- |
| `ready` | 是 | 第一帧画好以后变成 `true`。vk 等它 |
| `fps` | 是 | 页面时钟的帧率 |
| `totalFrames` | 是 | 总帧数 |
| `setFrame(f)` | 是 | 画出第 `f` 帧，返回 Promise，画稳了（异步内容到位、DOM 不再变）才 resolve。vk 在它 resolve 之后截图 |
| `cuts` | 否 | 镜头切点（秒）。vk 在切点处分段，分段缓存和并行渲染都靠它 |
| `width` / `height` | 否 | 画面尺寸。`video-kit.json` 没写 `size` 时用它 |
| `duration` / `lead` | 否 | 总长（秒）、故事时钟开始前的片头长度。审片页的时间线用 |
| `cues` | 否 | 页面在渲染过程中登记的声音提示点，随成片一起写出 |
| `pure` | 否 | 每一帧只由时间决定时设为 `true`，vk 就不做逐帧预走，直接跳到任意帧 |

两条隐含的要求：

- **同一帧每次画出来都一样。** 分段缓存、只重渲改动的段、冻结快照、轮次对比都建立在这上面。动画由时间算出来，不靠定时器。CSS 动画可以用：渲染时 vk 把文档时间线冻结，运行库按虚拟时间逐帧定位。
- **不写 `pure` 时，vk 会从目标时间往前 `preroll` 秒逐帧走过来。** 所以依赖前几帧状态的页面（进入动画、脚本驱动的 DOM）也能截到正确的画面。

## kit 自带的实现

`video-kit/runtime` 是这份约定的一个 React 实现，工程模板用的就是它：

```ts
import { mountFilm, useAbsTime, Seq, interp, Easing } from 'video-kit/runtime';

await mountFilm({ load: (id) => compositions[id], defaultComp: 'film' });
```

- `mountFilm`：按 `?comp=` 取出一条剪辑（组件、时长、尺寸、切点），挂到 `#root`，发布 `window.__director`。人打开时带播放条，vk 打开时没有。
- `director`：虚拟时钟。`track(promise)`、`addBusy(fn)`、`observe(node)` 用来告诉它「这一帧还没画稳」。
- `useFrame` / `useTime` / `useAbsTime`、`Seq`、`interp`、`spring`、`keyframes`、`Easing`：从时钟算画面用的工具。

运行库以 TypeScript 源码发布，由工程自己的 Vite 编译。kit 的 Vite 插件会让它和工程共用同一份 React。

不用 React 的页面：自己实现上表的字段即可，其余命令照常可用。审片页的时间线自动接通另有约定，见 [工程约定](project-layout.md)。
