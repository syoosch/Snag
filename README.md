<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/snag-mobile-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/snag-mobile-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/snag-dark.webp">
  <img src="docs/snag-light.webp" width="100%" alt="Snag · 在浏览器侧栏保存网页资源。图中从 ESA/Hubble 图库筛选长边至少 1280 像素的 JPG 图片。">
</picture>

<p align="center">
  <strong><a href="https://github.com/syoosch/Snag/releases/download/v1.3.1/snag-1.3.1.zip">下载 Snag 1.3.1</a></strong> · <a href="#安装">安装</a> · <a href="docs/usage.md">使用指南</a> · <a href="CHANGELOG.md">更新记录</a>
</p>

**Snag** 是桌面版 Edge 和 Chrome 的侧栏扩展，可以预览和保存网页上的视频、音频、图片和附件。遇到多个播放器，点 **去网页上选**，再点你正在看的视频。

想[保存 X 动图](docs/usage.md#保存-x-动图)，先在网页上播放动图，再打开 **视频**，在「X 动图」卡片上点 **下载 GIF**。要保留原文件，点旁边的 **▾**，选 **保存原 MP4**。

## 截取一段视频，或从合集中挑几集

选好画质和编码，点 **下载** 保存整片。点旁边的 **▾** 可以只留声音、保存无声画面或 **截取片段**。音画分开传输时，Snag 用内置的 FFmpeg 在本机合并。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/clips-mobile-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/clips-mobile-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/clips-dark.webp">
  <img src="docs/clips-light.webp" width="100%" alt="B 站实测。左图截取韦伯太空望远镜视频的 01:12 至 01:45 并勾选弹幕，右图在 2025 ESA 合集中选中第 7 和第 10 集。">
</picture>

- **只保存一段**　填入起止时间，也可以取网页当前播放时间。视频保留原编码，从前一个关键帧开始，开头可能早几秒。[截取范围与流量](docs/usage.md#只保存视频或音频的一段)
- **保留 B 站弹幕和字幕**　整片和片段都能把弹幕和多种语言的字幕存进同一个 MKV，播放时可以切换或关闭。截取时按实际画面起点对齐，已滚入画面的弹幕会从原位置继续移动。[字幕与弹幕](docs/usage.md#b-站字幕与弹幕)
- **按集选择**　在 B 站的合集、番剧和列表页，点 **选集批量下载**，搜索标题或序号，对照封面勾选。整批可以统一设置画质上限、字幕语言和保存位置。[选集指南](docs/usage.md#b-站选集批量下载)

## 把一页讲义存到同一个文件夹

[俄亥俄州立大学的天文学课程](https://www.astronomy.ohio-state.edu/pogge.1/Ast141/Unit5/)把讲义和录音列在一起。打开 **文件**，Snag 会预选这个页面直接链接的 15 份附件。取消不需要的项目，点底部的 **下载**，文件会放进以网页标题命名的文件夹。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/files-mobile-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/files-mobile-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/files-dark.webp">
  <img src="docs/files-light.webp" width="100%" alt="课程网页与 Snag 侧栏。The Properties of Stars 和 Meet the Neighbors 对应右边的两张 PDF 卡片，底部显示已选 15 份文件。">
</picture>

收集图片时，切到 **图片**，按尺寸和格式筛选，打开大图逐张勾选。想回到出处，点卡片上的 **在网页中定位**。

[网页附件](docs/usage.md#保存网页文件) · [图片筛选与编号](docs/usage.md#收集网页图片) · [画质和大小](docs/usage.md#选画质格式和大小) · [下载进度与历史](docs/usage.md#查看下载进度和历史)

## 安装

1. 在[最新发布页](https://github.com/syoosch/Snag/releases/latest)的 **Assets** 下下载 `snag-<版本号>.zip`，解压到一个长期保留的文件夹。Edge 和 Chrome 共用同一个安装包。
2. 在浏览器中打开下表对应的地址，开启开发者模式。点击加载按钮，选择打开后能直接看到 `manifest.json` 的那层文件夹。
3. 在欢迎页点 **同意并打开侧栏**。以后从浏览器右上角的 **扩展 → Snag** 打开。

| 浏览器 | 扩展管理页 | 加载按钮 |
| --- | --- | --- |
| [Microsoft Edge](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/getting-started/extension-sideloading) | `edge://extensions` | 加载解压缩的扩展 |
| [Google Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world?hl=zh-cn#load-unpacked) | `chrome://extensions` | 加载已解压的扩展程序 |

[更新已安装的 Snag](docs/usage.md#更新插件) · [找不到视频或文件](docs/usage.md#播放了视频怎么还找不到)

## 隐私与开源

Snag 从正在浏览的网站和媒体服务器获取文件。音画合并、片段截取、字幕封装和 GIF 转换都在本机完成。可选的外部下载器和消息转发默认关闭。[联网、权限与临时文件说明](lib/third-party-libraries.md)

Snag 基于 xifangczy 的[猫抓 2.7.4](https://github.com/xifangczy/cat-catch/tree/2.7.4) 开发，沿用 [GPL-3.0](LICENSE) 许可证。感谢 xifangczy、Momo707577045 和上游贡献者。

[反馈问题](https://github.com/syoosch/Snag/issues) · [开发与测试](CONTRIBUTING.md)

### 截图与影像来源

侧栏截图来自 [ESA/Hubble 图库](https://esahubble.org/images/archive/top100/)、[B 站「2025 ESA」合集](https://www.bilibili.com/video/BV1yfBhBoEwP/)及 [Richard Pogge 的 Astronomy 141 课程页](https://www.astronomy.ohio-state.edu/pogge.1/Ast141/Unit5/)。首图背景由木星和 Westerlund 2 星团影像裁切、叠放并调整明暗。[ESA/Hubble 使用说明](https://esahubble.org/copyright/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

- [木星与木卫二](https://esahubble.org/images/heic2017a/) · NASA, ESA, A. Simon (Goddard Space Flight Center), and M. H. Wong (University of California, Berkeley) and the OPAL team.
- [Westerlund 2](https://esahubble.org/images/heic1509a/) · NASA, ESA, the Hubble Heritage Team (STScI/AURA), A. Nota (ESA/STScI), and the Westerlund 2 Science Team
- [NGC 2014 与 NGC 2020](https://esahubble.org/images/heic2007a/) · NASA, ESA, and STScI
- [创生之柱](https://esahubble.org/images/heic1501a/) · [NASA](https://www.nasa.gov/), [ESA/Hubble](https://esahubble.org/) and the Hubble Heritage Team
