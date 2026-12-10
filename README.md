# Snag

Snag 是一款浏览器侧栏扩展。看网页时，可以在侧栏里挑选视频、音频和图片，也可以一次保存网页链接的讲义、课件和其他附件。视频的画面和声音分开传输时，Snag 会用内置的 FFmpeg 在本机合并。主要支持桌面版 Microsoft Edge，Google Chrome 共用同一个安装包。

**[下载最新版](https://github.com/syoosch/Snag/releases/latest)** · [使用指南](docs/usage.md) · [更新记录](CHANGELOG.md)

<p><img src="docs/sidebar.png" width="440" alt="Snag 侧栏识别本地示例视频，卡片显示文件格式、大小、画质和下载按钮"></p>

## 安装

1. 点上方的 **下载最新版**，在发布页的 **Assets** 下下载 `snag-<版本号>.zip`，解压到一个会长期保留的文件夹。
2. 在 Edge 地址栏输入 `edge://extensions`，打开 **开发人员模式**，点 **加载解压缩的扩展**。选择打开后能直接看到 `manifest.json` 的那层文件夹。
3. 欢迎页出现后，点 **同意并打开侧栏**。以后可以从浏览器右上角的 **扩展 → Snag** 打开。

Chrome 用户在 `chrome://extensions` 打开 **开发者模式**，点 **加载已解压的扩展程序**，选择同一个文件夹。[Edge 官方安装图解](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/getting-started/extension-sideloading) · [Chrome 官方安装图解](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world?hl=zh-cn#load-unpacked)

已安装 Snag 的用户可在原安装目录更新，再到扩展管理页确认版本号。[更新步骤](docs/usage.md#更新插件)

## 下载第一个文件

打开目标网页并播放视频。侧栏会显示封面、文件格式和大小。有多个清晰度时，在 **画质** 中选择，再点 **下载**。想单独保存声音或画面，点下载按钮旁的 **▾**，选择 **仅下载音频** 或 **下载无声视频**。

只需要一段时，在点播视频或音频卡片点 **▾ → 截取片段…**，填入起止时间即可按原编码保存。[片段截取与下载范围](docs/usage.md#只保存视频或音频的一段)

- **找图片或音频**可以直接切换顶部分类。页面里有好几个视频时，点 **去网页上选**，再点你想要的那个。
- **收齐课程附件**可以点 **文件**。网页直接列出的讲义、课件和表格会预先勾选，也可以勾选同一列表里的其他文件。点底部 **下载**，这批文件会放进以网页标题命名的子文件夹。[保存网页文件](docs/usage.md#保存网页文件)
- **看进度和历史**可以点侧栏顶部的下载箭头。各网站的任务都在这里，一次多选的图片会归为一批。[查看下载进度和历史](docs/usage.md#查看下载进度和历史)
- **对照原网页**可以点资源卡片的 **在网页中定位**。页面上的元素仍在时，Snag 会滚动到对应位置。
- **查看画质和大小**时，以下载按钮上的画质为准。带「约」的大小是估算值。网页上的播放器和可下载文件有时提供不同的清晰度。[画质、编码与常见问题](docs/usage.md)
- **批量保存 B 站选集**时，在视频合集、番剧或列表页点 **选集批量下载**，可按标题或序号搜索，再对照封面勾选。默认目录在 **设置 → 常用设置 → 保存文件** 中显示，也可以为一批临时换目录。[选集批量下载用法](docs/usage.md#b-站选集批量下载)

## 隐私与源码

Snag 从正在浏览的网站及其媒体服务器获取文件，音画合并和音轨提取在电脑上完成。可选的外部下载器和消息转发默认关闭。各功能会访问哪里、发送哪些信息，以及临时文件何时清理，都列在[依赖与联网说明](lib/third-party-libraries.md)中。

Snag 基于 xifangczy 的猫抓 2.7.4 开发，沿用 GPL-3.0 许可证。感谢 xifangczy、Momo707577045 和上游贡献者。[上游项目](https://github.com/xifangczy/cat-catch/tree/2.7.4) · [许可证](LICENSE)

[反馈问题](https://github.com/syoosch/Snag/issues) · [开发与测试](CONTRIBUTING.md)
