# CoSight

[English](README.md) · **简体中文** · [日本語](README.ja.md) · [Español](README.es.md)

**和编程 Agent 一起逐帧审片。** 暂停视频，框选要改的地方，写下意见。CoSight 会把这条意见关联到对应的镜头和源文件。Agent 改完后可以逐条答复，你可以对照两版画面检查结果。

![在第 5.32 秒，审片人希望把曲线上的蓝点放大。下方时间线标出了对应的镜头和配音。](docs/review.png)

CoSight 适合审看以网页形式制作的视频。自带的 React 和 Vite 模板根据时间绘制每一帧。你可以在浏览器里同步播放画面和音频，对比不同版本，定稿后再导出 MP4。没有接入 Agent 也可以直接使用命令行。

## 快速开始

请先安装 Node.js 20.11 或更高版本和 npm。运行 `cosight setup` 时会下载 FFmpeg 和 Chromium。

进入准备存放新工程的目录，依次执行以下命令。

```sh
npx cosight@latest init my-film
cd my-film
npm install
npx cosight setup
npx cosight doctor
npx cosight dev --detach
npx cosight check
npx cosight timeline
npx cosight review
```

打开最后一条命令输出的链接，播放 12 秒的示例视频，在时间线上查看配音标记。

在 `SHOTS` 中给镜头加上 `track: 'broll'`，就能将它归到 B-roll 轨，剪辑保持不变。

[cosight 安装包](https://www.npmjs.com/package/cosight) 提供 `cosight` 命令和简写 `vk`。安装工程依赖后，就可以在工程目录里使用 `npx vk`。

## 剪实拍素材

手里是录好的视频，也可以让 Agent 按原话来剪。

```sh
npx cosight@latest cut new my-cut --from ~/Movies/shoot
cd my-cut
npm install
npx vk cut text talk
npx vk cut place intro talk --from "开头几个字" --to "结尾几个字"
npx vk cut render
```

把 `talk` 换成导入列表里的编号。盖在上面的画面、标题和图会跟着对应的那句话走，前面删掉一段也不会错位。每一步都能撤销。macOS 26 可以在本机转写，中文素材先运行 `npx vk cut media talk --lang zh-CN`。中文转写的错字较多，用前请核对。其他系统需要导入逐字稿。目前只能用命令行操作，详见[剪辑指南（英文）](docs/cutting-footage.md)。

## 切换语言

审片页支持简体中文和英文。首次打开时跟随浏览器语言，两种都不匹配时显示英文。在顶栏的语言菜单中切换后，浏览器会记住这个预览地址的选择。页面会在当前播放位置重新加载，并保留未提交的意见草稿。

在审片链接末尾加上 `&lang=zh` 或 `&lang=en` 可以指定界面语言，优先于浏览器偏好。中英文链接共用同一剪辑、意见和审片轮次。

命令行的帮助、报错和摘要始终使用英文。影片文字、字幕、审片意见和回复保留原文。已有工程升级后，请重启预览服务并重新运行 `npx vk review`。

## 试着改一个镜头

1. 在第 5.32 秒附近暂停，按 **M**，写下「把蓝色圆点放大一点」，按回车保存。
2. 运行 `npx vk notes`。这条意见会指向镜头 `clock` 和文件 `src/scenes/c1_page.tsx` 中的 `Clock` 组件。
3. 让 Agent 修改，或自己把圆点的半径从 `r={16}` 改为 `r={28}`，再运行 `npx vk check`。
4. 把下方的 `ID` 换成实际意见编号，答复后开启下一轮审片。

```sh
npx vk notes --resolve ID --as done --reply "已放大蓝色圆点"
npx vk review
npx vk diff
```

打开新链接，核对变化是否只出现在第二个镜头。审片结束后用 `npx vk dev --stop` 关闭预览。

## 接入 Agent

编程 Agent 可以直接阅读 [Agent 指南](docs/agent-guide.md)或 [Skill](SKILL.md)。要使用下面两种可选的接入方式，请先克隆[源码仓库](https://github.com/ObservedObserver/CoSight)。

### Codex

把 [CoSight 的项目指引](adapters/codex/AGENTS.md)合入视频工程的 `AGENTS.md`，保留工程原有约定。

### Claude Code

在 CoSight 源码根目录执行以下命令。安装后保留源码目录，本地插件市场会继续使用它。

```sh
claude plugin marketplace add "$PWD"
claude plugin install cosight@cosight-local
```

在视频工程目录打开新的 Claude Code 会话，调用 `/cosight:film`。如果只想在当前会话使用插件，也可以直接在视频工程目录运行 `claude --plugin-dir "/absolute/path/to/CoSight/adapters/claude-code"`，把示例路径换成本机实际路径。

## 接入已有工程

有新版本时，审片页会提示。点“立即更新”，或让 Agent 更新即可。已在使用 CoSight 的工程请参阅[升级指引](docs/upgrading.md)。

运行 `npm install -D cosight`。在 Vite 配置中从 `cosight/vite` 导入 `videoKit`，将 `videoKit()` 加入插件列表，审片意见就能保存到工程中。React 运行时从 `cosight/runtime` 导入。详见[页面协议](docs/page-contract.md)、[工程布局](docs/project-layout.md)和[设计说明](docs/design-notes.md)。

从本地 `video-kit` 包迁移时，更新导入路径，保留 `video-kit.json` 和 `.video-kit/`。升级或移动工程后，重启 Vite 并运行 `npx vk review` 生成新链接。同时预览多个工程时，分别指定不同的 `--port`。

## 从源码开发

以下命令会新建视频工程并链接到本地源码。如果已有 `my-film` 目录，请换一个工程名。

```sh
git clone https://github.com/ObservedObserver/CoSight.git
cd CoSight
npm ci
./vk setup
./vk init ../my-film
cd ../my-film
npm install
npx vk doctor
```

在干净的 CoSight 源码目录运行 `npm test`。完成后再运行 `sh tests/test-install.sh`，检查源码链接和压缩包两种安装方式。若要试用本地压缩包，在源码目录运行 `npm pack`，再给 `./vk init` 传入 `--kit file:/absolute/path/to/cosight-VERSION.tgz`。请替换为实际路径并保留压缩包，方便重装。

## 隐私与反馈

请将预览服务限制在本机（localhost），只打开可信工程。CoSight 每天向 npm 查询一次最新版本，请求不包含任何影片信息。设置 `VK_NO_UPDATE_CHECK=1` 可以关闭。请单独备份 `.video-kit/` 中的审片意见和录音。[提交问题](https://github.com/ObservedObserver/CoSight/issues)时，请附上操作系统、Node.js 版本、所用 Agent 和最小复现示例。分享前请移除私人素材、本机路径和凭据。

## 许可证

[Apache License 2.0](LICENSE) · [第三方软件说明](THIRD_PARTY.md)

Copyright 2026 CoSight contributors.
