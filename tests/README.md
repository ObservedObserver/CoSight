# video-kit 的自测

## 准备和整套运行

在独立检出的 kit 根目录依次运行。等 `npm test` 完成后再运行 `sh tests/test-install.sh`，并行运行可能会占用同一个预览端口。

```bash
npm install            # kit 自己的依赖，加上测试工程用的 vite、react 和字体
node scripts/vk.mjs setup    # 装 Chromium；已经装在别处时用 --browsers <目录> 指过去
node scripts/vk.mjs doctor   # 逐项检查 Node、playwright-core、Chromium、ffmpeg
npm test               # 依次跑完全部 test-*.mjs，每个文件一行结果，约 2 分钟
node tests/run.mjs deps snapshot   # 只跑其中几个
```

- 测试不再依赖 kit 放在哪个工作区里。`fixture/node_modules` 是指向 kit 根 `node_modules` 的链接，测试用的依赖都从那里取。
- Chromium 的位置由 `scripts/lib/env.mjs` 统一查找：环境变量 `PLAYWRIGHT_BROWSERS_PATH`，其次是 `vk setup --browsers` 存进 `~/.config/video-kit/config.json` 的目录，最后是 Playwright 的默认目录。
- kit 检出在一个已有共享依赖的工作区里时，可以不装第二份：在 kit 根建一个指向共享 `node_modules` 的链接（已在 `.gitignore` 里）。kit 根没有自己的安装时，渲染用的 `playwright-core` 和 `ffmpeg-static` 从被渲染的工程里取。
- `accept-autowire.mjs` 和 `accept-diff.mjs` 拿真实片子做验收，不在 `npm test` 里。`accept-autowire.mjs` 用 `--workspace <目录>` 指定去哪里找工程，默认是当前目录。

## 单个测试的说明

`node tests/test-init.mjs`：用 `vk init` 建一个工程，改成非默认的布局（章节放在 `src/toc.tsx`），上层放一份 `video-kit.defaults.json`，然后走完 `vk dev --detach`、`vk check`、审片页时间线、草稿期拒绝终版、`vk stage export`、从冻结快照出 12 秒 1080p60 的终版、`vk dev --stop`。

改了 `scripts/render.mjs`、`lib/deps.mjs`、`check.mjs`、审片页或 Vite 插件之后跑一遍（各约 1 分钟，自己起测试用的 dev server，端口 4699）：

```bash
node tests/test-deps.mjs      # 分段缓存：哪种改动重渲哪些段；增量结果和整片重渲逐帧一致
node tests/test-snapshot.mjs  # 冻结快照渲染：沿用 live 缓存；拍快照后的改动（代码、public 素材、写坏的模块）进不了这次渲染
node tests/test-review.mjs    # vk check 抓空镜头和抛错镜头；审片页意见存进项目并被 vk notes 读到
node tests/test-review-ui.mjs # 审片页交互：意见时间、键盘流程、轮次提示、加载状态、搜索浮层、布局
```

`fixture/` 是一个 12 秒、四个镜头的小工程。


## 只读组装查看

`node tests/test-inspector.mjs` 检查音频文件起点与口播起点的区别、源时间 / 成片时间换算、录音接缝、波形、搜索、缩放、M 记意见、逐帧定位、播放、窄窗口和数据缺失降级。测试使用临时目录和合成音频，不写真实项目的意见。

审片页附加 `vk-review-inspector.js/css`，由 `vk review` 一起复制。`scripts/lib/review-data.mjs` 从 `video-kit.json` 的 `review.profiles` 中匹配当前 query 和 `--audio`，生成 `vk-review-data-*.json`；波形缓存位于 `.video-kit/review-waveforms/`。改配音、混音或工具后重跑 `vk review`。

音频配置示例：
```json
{"review":{"profiles":[{"query":{"comp":"film"},"audio":"out/mix.wav","voice":"out/vo/timeline.json","meta":"../audio/voices.json","music":"out/bgm.wav","report":"out/report.json","speakers":{"N":"旁白"}}]}}
```
`voice` 使用已变速的成片时间表，片段文件路径相对于 video-kit.json 所在目录；`meta` 仅补充同 ID 的说话人与录音来源。匹配失败或速度不一致时不借用其他剪辑的分段。

画面可在 `?review=1` 时提供 `window.__reviewDetails = {title, clock:'source', layers:[{label,source}], tracks:[{id,label,kind,clips:[{id,label,start,end,source,kind}]}]}`。画面轨时间按导演时钟换算，音频轨已经是成片时间，不能再次除以速度。图层是显式登记的主要合成结构，不是自动分析 DOM 的可见性。未接入项目保留基础切点视图。

组装时间线用于查看与定位；现有审片意见仍通过原接口保存。

### 音频加载与恢复

`test-inspector.mjs` 同时覆盖：慢音频等待、canplay 前点击播放、加载时暂停、HTML 回退伪装成音频、404、故障恢复后重试，以及无音轨审片。配置了音频的链接在加载或缓冲时以音频为时钟；失败时暂停并显示地址与重试入口，不自动转成无声播放。

已有审片页是模板副本；修改模板后须通过 `vk review` 更新。预览服务需要独立存活，关闭服务会使页面和音频都无法继续加载。

## 分轨音量

运行 `node tests/test-mix-editor.mjs` 验证同一时间点切换原混音和分轨、未保存试听、设置持久化、多页保存冲突、代理片实际音量、剪辑隔离和恢复原混音。测试使用临时工程和两种频率的测试音。

## 自己口播录音

`node tests/test-voice-takes.mjs` 检查录音存储：WAV 校验、按 WAV 实际长度记录起止、从审片数据的提词稿算出覆盖的句子、删除进回收区和恢复、页面不能写 agent 的决定、`--decide` 和 `--purge`、剪辑之间互不混用。不需要浏览器。


## 组装时间线缩略图

在 kit 根目录运行 `node tests/test-thumbs.mjs`。测试先检查缓存键、审片接口、图片路径限制，以及重复请求、进程退出和锁过期时的构建状态，再在 4699 端口启动测试片。它按成片时间核对镜头颜色、倍速剪辑、拼图尺寸和跨图排列，并检查单帧失败时对应格子变黑、全片失败时返回非零退出码。第二次运行用空的浏览器目录验证缓存命中，另测源码变化、强制重建和旧图清理。结束时恢复测试源码并清理 `fixture/.video-kit/review-thumbs/`。

## 审片时间线自动接线

在 kit 根目录运行。

```bash
node tests/test-autowire.mjs
node tests/accept-autowire.mjs
node tests/accept-autowire.mjs --only demo --json /tmp/vk-demo.json
```

第一条命令在临时工程中启动 Vite，检查分轨文件的选择、接口响应，以及探针文件修改后模块地址是否更新。三镜头小片的人声只在 6.5–7 秒有响声，混音的响声放在另一处。浏览器测试核对配音片段的波形和画布上的响声位置，再检查各轨顺序与片段数、镜头来源和所在章节、1.05 倍速的时间换算、其他剪辑的切点提示、项目自带详情，以及显式配音清单的优先级。改动时间戳用的是临时探针副本。首个断言失败即退出。

第二条命令在 `--workspace` 指定的目录（默认当前目录）的五层目录内寻找同时含有 `video-kit.json` 和 Vite 配置的项目。它逐个启动服务，通过 `VK_KIT_DEV` 加载当前工作树的插件，按修改时间选取最新的 `out/mix*.wav`，根据项目帧率和速度直接访问托管审片页。每个项目使用独立的临时 Vite 缓存，看片不会新开审片轮次。分轨接口可在项目的 `.video-kit/review-waveforms/` 中缓存波形。

汇总表列出各轨片段数、配乐文件、切点提示、载入秒数和错误数。配音波形抽查每条配音轨的首句、中间句和末句。`--json` 把样本的波形点数、画面里的 `__reviewAuto`、页面和控制台错误明细一并写入工作树或临时目录。`expected fallback` 表示当前画面缺少约定的镜头表，或切点、总长与镜头表不符。`browser unavailable` 表示 Chromium 未能启动，此时没有实测轨道或探针结果。

## 审片意见的锚点与答复

在仓库根目录运行：

```bash
node tests/test-note-anchors.mjs
```

测试在临时目录中启动带 React 和本工作树 `videoKit()` 插件的 Vite 服务。测试片按约定导出镜头、章节、配音和字幕。测试核对 M 记下的播放头上下文、I/O 标出的时间段、配音片段标签，以及 B 框选和点选得到的画面坐标、文字与组件名。随后从命令行答复意见，检查页面轮询、上一轮结果的跳转和历史轮次的只读行为。

只检查意见存储、字段校验、ID 冲突和命令行答复时，运行 `node tests/test-note-anchors.mjs --node-only`。这个模式无需启动浏览器或监听端口。

## 编辑提案

`node tests/test-edit-proposals.mjs` 检查意见携带的编辑提案（改文字、调时间、改停顿、调音量）：保存时的校验与取整、`vk notes` 打印给 agent 的那一行、同一 id 不能悄悄换成别的提案。不需要浏览器。

## 审片检查点与版本对比

在 kit 根目录运行 `node tests/test-trees.mjs` 检查冻结副本、每轮混音和按剪辑清理旧轮次，运行 `node tests/test-diff.mjs` 用合成帧检查镜头对齐、画面与字幕的改动点，以及上一轮意见的核对结果。两条命令默认无需浏览器。加 `--browser` 后各自在临时工程启动 Vite。前者在 4699 端口核对旧版画面、素材和预览服务的淘汰顺序，后者从两轮 `vk review` 跑到 `vk diff`，核对改色、改字、延长镜头、相同版本和缓存命中。

## 审片对比交互与指纹噪声验收

在 kit 根目录运行 `node tests/test-compare-ui.mjs`。它在 4699 端口用临时四镜头测试片建立两轮审片，核对比对进度、四种看法的逐帧同步、改动点、意见答复、历史画面与混音，以及退出后的快捷键、录音和框选。退出码是失败断言数。

在没有渲染任务时运行 `node tests/accept-diff.mjs --project <工程一> --project <工程二> --json /tmp/vk-noise.json`。每个工程单独扫描当前画面和冻结副本，报告采样帧数、扫描秒数、含视频的帧数和慢速复核前后的改动数。复核后仍有差异时列出成片时间段。工程参数可重复，JSON 可省略，退出码是失败工程数。两条命令均需可用的 Playwright Chromium。

## 工程隔离与真实安装

`node tests/test-project-routing.mjs` 验证双工程、同端口拒绝、旧链接、编辑器预览及回环地址。运行 `sh tests/test-install.sh` 额外验证源码链接与 npm 压缩包两条安装路径。这一步需要联网下载依赖和已完成的浏览器安装。

## 界面语言

运行 `node tests/run.mjs i18n review-ui` 检查词表、浏览器偏好、链接指定语言、项目意见、无插件时的本地意见，以及切换时的播放位置和草稿。测试中影片本身使用 `page=comp%3Dfilm%26lang%3Dzh`，外层的 `lang=en` 只影响审片工具。

新增语言时，复制 `templates/vk-review-en.mjs` 为 `templates/vk-review-<语言代码>.mjs`，翻译各项并填写语言自称 `nativeName`。保留占位符 `{0}`、`{1}` 等，按语序调整位置。计数文案可以使用包含 `other` 的复数形式对象，由第一个参数按 `Intl.PluralRules` 选择形式。在 `templates/vk-review-i18n.mjs` 导入词表并加入 `catalogs`。菜单、Vite 托管路径和独立页面的复制清单都会更新。

命令行始终使用英文，测试会在中文环境下检查帮助、错误和意见摘要。项目提供的片名、轨道、台词及审片意见直接显示原文。需要在不同语言下复用的数据文件应保存结构化字段，在显示时翻译工具生成的提示。
