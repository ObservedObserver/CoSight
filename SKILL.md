---
name: video-kit
description: 用 CoSight 的 vk 创建网页视频工程、启动预览、截图和检查画面、处理时间线意见、对比审片轮次、生成代理片，按用户明确要求导出成片。
---

# CoSight

在含有 `video-kit.json` 的工程目录执行命令。工程已安装工具时用 `npx vk`，从源码运行时用本技能目录的 `vk` 可执行文件。下文简写为 `vk`。初始化和依赖安装见 [README](README.md)。

1. 先看 `vk stage`。新一轮修改执行 `vk stage draft`。所有时间用成片时间，可写秒数或 m:ss.ss。
2. 用 `vk dev --status` 检查服务，需要时运行 `vk dev --detach`。改完用 `vk check` 检查报错与空白，用 `vk stills 1,5,10` 检查画面。需要数值时用 `vk probe --t 1 --js "document.title"`。
3. 用户看片用 `vk review`，有混音时加 `--audio out/mix.wav`。打开并提供完整链接。独立审片加 `--blind`。只接受视频文件的审片工具用 `vk proxy`。不要把素材交给未经授权的外部服务。
4. 收到反馈先读 `vk notes`，按镜头、源文件、区域与编辑提案修改。每条用 `vk notes --resolve ID --as done --reply "改动说明"` 答复。未采纳用 `declined` 并说明原因，缺信息用 `question` 并写问题。完成答复再运行 `vk review`，用 `vk diff` 核对漏改与额外变化。
5. 用户明确要求导出后，记录原话 `vk stage export --by "用户原话"`，再运行 `vk render --profile final`，按需附混音。批准最长有效 12 小时。看一版或改一下都仍在草稿期。用 `vk sheet 文件.mp4` 检查结果。

工程接入见 [页面协议](docs/page-contract.md) 和 [时间线布局](docs/project-layout.md)。审片期间保持服务运行，结束后用 `vk dev --stop` 关闭自己启动的服务。

详见 [Agent 工作指南](docs/agent-guide.md)，包括独立审片、离线意见、录音、混音、检查点与交付。保留已有录音、缓存及工程文件，永久清理前先征得同意。
