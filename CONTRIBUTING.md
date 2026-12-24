# 开发与测试

Snag 是一个采用 Manifest V3 的浏览器扩展。仓库根目录就是可以加载的扩展目录，脚本、样式和 FFmpeg 都已随源码提供。桌面 Edge 是主要验证环境，Chrome 使用同一份 Chromium 清单。[浏览器清单](manifest.json) · [本地依赖与来源](lib/third-party-libraries.md)

## 从一次下载看代码

| 用户动作 | 从这里读起 |
| --- | --- |
| 网页开始播放 | [后台脚本](js/background.js)记录符合规则的网络请求。[页面扫描脚本](js/sidebar-page.js)查找播放器和可定位的页面元素，补充标题、预览和位置。 |
| 普通播放器使用 HLS 或 DASH | [通用清单匹配](js/sidebar-streams.js)在同一 iframe 文档中核对媒体标识、播放时长和实际分片，再沿清单里的引用找回主清单。[清单解析](js/media-sources.js)负责读取资源引用和制定下载顺序。 |
| 用户打开侧栏 | [侧栏入口](sidebar.html)加载界面。[侧栏主脚本](js/sidebar.js)更新当前标签页的数据，[资源目录](js/sidebar-catalog.js)将抓取记录和页面结果组合成卡片。 |
| 选择画质或编码 | [画质选择](js/sidebar-quality.js)处理下载选项，[卡片信息](js/sidebar-metadata.js)显示格式和大小。B 站和 YouTube 的播放器适配分别在 [B 站适配](js/sidebar-bili.js)和[播放器识别](js/sidebar-player.js)中。 |
| 保存视频或音轨 | [下载按钮](js/media-panel.js)提交完整、仅音频或仅画面任务。[后台桥接](js/media-bridge.js)连接浏览器下载接口与[后台处理页面](media-host.html)。 |
| 合并、保存与清理 | [任务管理](js/media-jobs.js)负责进度、重试和临时文件。[处理线程](js/media-worker.js)调用内置 FFmpeg。普通图片等直接下载的文件走侧栏的保存逻辑。 |

设置从 [options.html](options.html) 进入，对应 [js/options.js](js/options.js)。首次安装和使用指南共用 [install.html](install.html)。界面文本在 [_locales/](_locales/) 中，英语是浏览器清单的默认语言。

## 界面设计约定

- [基础样式](css/brand.css) 定义浅色、深色、字号、间距、圆角、键盘焦点和动效。扩展页面直接引用它，旧工具页经 [公共样式](css/public.css) 引入。网页捕捉面板在独立的 Shadow DOM 中使用[浮窗样式](catch-script/panel.js)，控件只作用于面板内部。
- 正文用系统界面字体，侧栏标题 19–22 px，资源名 14 px，次要信息 12–13 px。时长、尺寸与数量使用等宽数字。资源卡内使用 8 px 间距，鼠标操作区至少 24 px。
- 多选框锚定封面或无封面卡片的标题区，保留可访问名称。媒体任务进度与取消、打开文件夹共用状态区。在窄栏与宽栏核对进入多选、下载及完成时的卡片高度和主要操作位置。
- 每个操作区突出一个主要动作。次要动作使用中性描边或文字按钮。空间紧张的画廊可用图标按钮，并保留本地化的可访问名称、悬停标题和键盘焦点。
- 悬停用中性底色，勾选保留复选框，当前播放带文字标记。长列表独立滚动，顶部的搜索与底部的目标目录、提交操作始终可达。更新选中状态时保留当前焦点和滚动位置。
- 按钮、开关的反馈使用 120 ms，菜单和设置面板的出现使用 160 ms。列表勾选立即生效。系统启用减少动态效果时，直接显示最终状态。
- 复核至少包含 320 px 侧栏、宽栏、深浅主题以及 Tab、空格和 Esc。扩展页使用随包的视觉资源和系统字体。

## 在本机运行

1. 克隆仓库，在 Edge 的 `edge://extensions` 打开开发人员模式，选择 **加载解压缩的扩展**，指向仓库根目录。Chrome 的入口是 `chrome://extensions`。
2. 修改代码后，在扩展管理页重新加载 Snag。修改注入网页的脚本时，还要刷新对应的测试网页。
3. 检查和打包使用 **Node.js 22 或更高版本**，打包另需 **Python 3**。从仓库根目录运行以下命令。

```sh
node tools/check-dependencies.js
node tests/welcome.js
python tools/package.py
```

依赖检查会核对随包库、固定域名、权限、扩展标识和页面引用。打包脚本先运行这项检查，再把运行所需的文件写入 `dist/snag-<版本>.zip`。本机验证发行包时，解压 ZIP，把 `SNAG_EXT` 指向解压目录，再运行浏览器测试。

## 按改动选择测试

| 改动位置 | 适合先跑的测试 |
| --- | --- |
| 公共界面、选集操作和独立工具布局 | `node tests/interface.js`、`node tests/selection-ui.js` |
| 安装、设置、升级 | `node tests/welcome.js`、`node tests/controls-settings.js`、`node tests/upgrade.js` |
| 资源列表、网页定位、画质和编码选择 | `node tests/sidebar.js`、`node tests/sidebar-quality.js`、`node tests/selection-ui.js` |
| X 动图 | `node tests/x-gif.js` 核对动图与普通视频的区分、同帖命名、单张和批量下载、GIF 帧和循环、原 MP4 的字节与临时文件清理。 |
| 图片画廊、网页背景与封面、原图回退和按页保存 | `node tests/images-gallery.js`、`node tests/images-responsive.js`、`node tests/images-originals.js`。本地样本验证响应式像素、视口外筛选、动态背景与批量授权，回环服务器核实来源标头和保存字节。 |
| 连续看大图、跨筛选勾选和图片编号 | `node tests/image-viewer.js`、`node tests/image-batch-numbering.js`。验证键盘翻页和焦点、筛选后的实际保存内容及失败重试的编号。 |
| 图片标题和保存名 | `node tests/image-names.js`。核对响应头和网址、说明文字回退、高清原图、命名模板，以及浏览器目录和自选目录中实际保存的文件。 |
| 文件分类与批量保存 | `node tests/page-attachments.js`。核对页面附件和后台文件能在同一分类查看、初次进入时的预选范围，以及单项和批量保存的实际目录、文件内容与错误响应。 |
| B 站连播、稍后再看、收藏夹、合集和番剧 | `node tests/bili-autoplay.js`、`node tests/bili-lists.js`、`node tests/bili-episodes.js` |
| B 站字幕与弹幕 | `node --test tests/bili-danmaku.js tests/bili-subtitles.js tests/danmaku-ass.js` 检查分段、字幕解析和跨片段边界的排版。`node tests/bili-tracks-panel.js` 检查整片和片段各自的选择、键盘、尺寸和换集。`node tests/danmaku-download.js` 验证独立文件、完整视频、选集及片段的多轨 MKV。后者与 `tests/clip-index.js`、`tests/clip-media.js` 共用 `tests/lib/clip-mkv.js`，对照音视频包和字幕的实际时间。 |
| 保存位置、B 站选集工作台与离屏批次 | `node tests/save-folders.js`、`node tests/bili-batch-catalog.js`、`node tests/bili-batch-engine.js` |
| YouTube 分段 | `node tests/youtube-segments.js` |
| 点播片段截取 | `node tests/clip-panel.js` 检查侧栏入口、时间输入和键盘操作。`node tests/clip-streams.js`、`node tests/clip-index.js` 核对 HLS、DASH、单轨失败后刷新地址重试的字节区间，以及回退时的字幕和弹幕请求次数。`node tests/clip-media.js` 核对非整秒关键帧处的 MKV 数据包、回退裁切、音画同步和输出模式。`node tests/clip-jobs.js` 验证任务隔离、重试、目录和历史。 |
| 动态播放器、开放 Shadow DOM、无后缀分片、签名刷新、单档 HLS 卡片与透明遮罩 | `node tests/generic-streams.js`、`node tests/player-discovery.js` |
| 封面悬停预览、隐藏播放器与 B 站推荐卡 | `node tests/player-placeholders.js`、`node tests/bili-hover.js`。检查分类计数、手动点选，以及推荐卡播放时正片可选的画质和文件。 |
| MP4 初始化段与 MPEG-TS 的视频编码识别 | `node tests/leaf-codecs.js` |
| 多任务排队、分片并发与进度、HLS AES-128 解密、TS 重封装、取消与清理 | `node tests/stream-parts.js` |
| 下载入口、跨网站进度、图片批次整批取消与历史清理 | `node tests/download-center.js`、`node tests/image-batch-cancel.js`、`node tests/download-history-cleanup.js` |
| 下载文件可用性、永久删除、最近记录与键盘操作 | `node tests/download-files.js`、`node tests/download-panel.js`。面板测试在独立浏览器配置的下载目录中验证删除和取消，并检查窄宽、浅深色模式下的操作。 |
| 来源帧的 Referrer 策略、离屏请求规则、音轨提取和本机保存 | `node tests/local-media.js`、`node tests/stream-save.js`、`node tests/media-cleanup.js` |

运行全部浏览器测试可使用以下命令。测试使用本地媒体样本和独立的临时浏览器配置，默认无头运行。可以用 `CHROME` 环境变量指定 Edge 或 Chrome 可执行文件的位置。[测试驱动](tests/lib/harness.js) · [测试样本](tests/fixtures/) · [上游测试框架与部分媒体样本来源](https://github.com/xifangczy/cat-catch/tree/33b21ba98995d01602cd289f082754fa00ccf042/tests)

```sh
node --test --test-concurrency=1 "tests/*.js"
```

## 提交反馈或改动

反馈时写明浏览器、复现步骤、预期结果和实际结果。有公开的示例网页时可以附上页面链接。修复识别或下载问题时，可以参照现有测试，用小型本地样本重现。涉及画质或音轨的改动，可以直接核对最终保存的媒体文件。[问题反馈](https://github.com/syoosch/Snag/issues)

变更库、固定联网地址或权限时，在[依赖与联网说明](lib/third-party-libraries.md)记录用途，并核对[依赖基线](tools/dependency-baseline.json)。Edge 和 Chrome 的安装包使用 [manifest.json](manifest.json) 中的版本号，发布记录见[更新说明](CHANGELOG.md)。仓库对 AI 开发助手的具体约定写在 [AGENTS.md](AGENTS.md)。
