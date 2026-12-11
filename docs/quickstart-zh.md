# CoSight 中文快速上手

[English](../README.md) · [Agent 使用指南](agent-guide.md) · [反馈问题](https://github.com/ObservedObserver/CoSight/issues)

CoSight 让你和编程 Agent 一起审看用网页制作的视频。你在画面上指出要改的地方，Agent 能读到对应的时间、镜头和源码位置。改完后，你可以对照两版画面，逐条查看答复。

![示例工程在第 5.32 秒的审片意见](review.png)

## 跑通一次修改

准备 macOS、Node.js 20.11 或更新版本和 npm。安装过程会下载 FFmpeg 和 Chromium。审片页是中文界面。示例长 12 秒，只有配音时间标记，没有音频。

```sh
npx cosight@latest init my-film
cd my-film
npm install
npx cosight setup
npx cosight doctor
npx cosight dev --detach
npx cosight check
npx cosight review
```

[cosight](https://www.npmjs.com/package/cosight) 同时提供 `cosight` 和 `vk` 两个命令。工程会固定使用初始化时的版本。请先安装本地依赖再运行 `npx vk`，避免误装 npm 上无关的同名包。旧工程沿用 `video-kit.json` 和 `.video-kit/`，切换到 npm 包后将导入路径更新为 `cosight/vite` 和 `cosight/runtime`。

1. 打开最后输出的审片链接，在第 5.32 秒附近暂停，按 **M**，写下「把蓝色圆点放大一点」，按回车保存。
2. 在示例工程运行 `npx vk notes`。这条意见会指向镜头 `clock` 和文件 `src/scenes/c1_page.tsx` 中的 `Clock` 组件。
3. 让 Agent 按意见修改，或自己把圆点的 `r={16}` 改为 `r={28}`，再运行 `npx vk check`。
4. 把下方的 ID 替换成实际意见编号，答复后开启下一轮。

```sh
npx vk notes --resolve ID --as done --reply "已放大蓝色圆点"
npx vk review
npx vk diff
```

打开新链接，核对变化是否只发生在第二个镜头。审片结束后用 `npx vk dev --stop` 停掉自己启动的预览。

## 接入 Agent

本地 Agent 适配文件在源码仓库中。先运行 `git clone https://github.com/ObservedObserver/CoSight.git` 下载，再进入 CoSight 目录。

- Claude Code 用户在 CoSight 源码根目录执行 `claude plugin marketplace add "$PWD"` 和 `claude plugin install cosight@cosight-local`。保留源码目录。在视频工程打开新会话，调用 `/cosight:film`。
- Codex 用户将 [AGENTS.md 片段](../adapters/codex/AGENTS.md) 合入视频工程已有的说明。保留工程原有约定。
- 其他 Agent 可以直接阅读 [Skill](../SKILL.md)。接入已有工程请看[页面协议](page-contract.md)和[工程布局](project-layout.md)。

预览服务只在本机运行，只打开可信工程。审片意见、录音和检查点保存在工程的 `.video-kit/` 中，请单独备份。提交反馈前请移除私人素材、路径与凭据。
