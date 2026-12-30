# GlassNote v0.1.4

[中文](#zh) · [English](#en)

<a id="zh"></a>

## 来源、修改与许可

[GlassNote](https://github.com/Aluokaking/glassnote) 是独立的非官方 Windows 播放器，与网易云音乐、Apple 及上游作者没有隶属关系。主体代码及 MeloX 衍生部分采用 **GNU 通用公共许可证第 3 版（仅限该版本，GPL-3.0-only）**。完整条款见 [LICENSE](LICENSE)。再分发时请保留版权和许可声明，并依照 GPLv3 提供对应源代码。

### MeloX 与 Windows 移植

桌面架构和网易云直连逻辑源自 [youshen2/MeloX 的提交 `8dc1142308582a4e26e11598bd0d26e6418365a9`](https://github.com/youshen2/MeloX/tree/8dc1142308582a4e26e11598bd0d26e6418365a9)（2026-12-05），参考了 `MeloXDesktop/` 的 Mac 桌面布局、播放和歌词交互、官方截图，以及 `MeloXDesktop/Core/Networking/` 的网易云接口和请求加密逻辑。上游作者与贡献者保留相应版权。

[四柱 Liquid Glass 应用图标](public/glassnote.png) 为 GlassNote 原创。

**Windows 版修改时间为 2026-12-11 至 2026-12-30。**

- 将网络逻辑迁移到 Node.js CommonJS，使用 Electron 主进程处理网易云请求、官方网页登录会话、IPC、本地音频协议和状态保存。桌面界面用 React、TypeScript 和 CSS 重建，未将 SwiftUI、AppKit 或 AVFoundation 编入 Windows 程序。
- 为亮色和暗色界面加入 Liquid Glass 歌曲右键菜单、轻盈液态模式及侧栏放大滑块。窗口外框与相邻控件采用同心圆角。
- 新增独立的 Liquid Glass 桌面歌词窗口，支持弹性换行、拖动和锁定穿透。沉浸歌词舞台用封面配色驱动动态背景，支持 LRC、YRC、逐字高亮和双语折叠。
- 预取下一首的播放地址、歌词和封面，优化长歌单的分组渲染、滚动及玻璃背景采样。

[MeloX-Third/MeloX-Windows](https://github.com/MeloX-Third/MeloX-Windows) 仅供移植架构参考。本项目未包含其 Kotlin/Compose 业务或界面实现。

### 玻璃引擎与视觉参考

- [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass/tree/ce5ce7b581cd8ae3ab8e3abfe2b7ff6a08b14258)（MIT，提交 `ce5ce7b581cd8ae3ab8e3abfe2b7ff6a08b14258`）提供 WebGL2 引擎。引入的 `engine.ts`、`dom-snapshot.ts` 和 `glass-layer.tsx` 经修改，涉及连续圆角、折射与边缘高光、首帧绘制、滚动采样、层间隔离、阴影边界和空闲暂停。详见 [MIT 原文](src/vendor/liquid-glass/LICENSE) 和 [修改记录](src/vendor/liquid-glass/UPSTREAM.md)。
- `src/WebGLGlass.tsx` 和 `src/LiquidTheme.tsx` 将引擎接入播放器、导航、卡片和控件，保留上游悬停、按压及拖拽弹簧。独立桌面歌词窗口使用自己的透明页面和动效。
- 透明玻璃的折射与边缘光效（本地开发提交 `7cee671`）在视觉和光学表现上受到 Atrium Desktop（MIT）启发。未复制 Atrium 的源文件或素材。
- 早期原型曾参考 [Aluokaking/liquid-glass-ui-kit](https://github.com/Aluokaking/liquid-glass-ui-kit) 的视觉效果。该原型的 SVG 位移滤镜和弹簧实现已移除。

### 第三方组件与内容

下表列出主要依赖。版本见 [package-lock.json](package-lock.json)。各组件保留原版权和许可证，相关声明随依赖、Electron 发行文件和应用的 `resources/licenses/` 提供。

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| Electron | 桌面运行时、窗口与会话 | MIT，Chromium 等组件另有许可 |
| React、React DOM、Scheduler | 界面与调度 | MIT |
| Lucide | 图标 | ISC，部分图标保留 MIT 声明 |
| Vite、@vitejs/plugin-react | 开发与构建 | MIT |
| TypeScript | 类型检查 | Apache-2.0 |
| electron-builder | Windows 打包 | MIT |
| Playwright | 集成测试 | Apache-2.0 |

网易云返回的音乐、封面、歌词和账号资料仍归各权利人所有，不因本项目取得 GPL 许可。上游另行许可的 PV Tool 模板、模型和其他未使用资源未随本项目分发。

---

<a id="en"></a>

## Sources, modifications and licensing

[GlassNote](https://github.com/Aluokaking/glassnote) is an unofficial Windows player. It is not affiliated with NetEase Cloud Music, Apple or the upstream authors. The main application and the portions derived from MeloX are licensed under the **GNU General Public License, version 3 only (GPL-3.0-only)**. See [LICENSE](LICENSE) for the full terms. Preserve copyright and license notices when redistributing and provide Corresponding Source as required by GPLv3.

### MeloX and the Windows port

The desktop architecture and direct NetEase connection logic derive from [youshen2/MeloX at `8dc1142308582a4e26e11598bd0d26e6418365a9`](https://github.com/youshen2/MeloX/tree/8dc1142308582a4e26e11598bd0d26e6418365a9) (2026-12-05). References include the Mac layout, player and lyric interactions in `MeloXDesktop/`, official screenshots, and NetEase API and request encryption logic in `MeloXDesktop/Core/Networking/`. The original authors and contributors retain their copyrights.

The [four-bar Liquid Glass icon](public/glassnote.png) is an original design created for GlassNote.

**Windows modifications span 2026-12-11 through 2026-12-30.**

- Ported networking to Node.js CommonJS. The Electron main process handles NetEase requests, the official web login session, IPC, the local audio protocol and saved state. The interface was rebuilt in React, TypeScript and CSS. The Windows binary includes no SwiftUI, AppKit or AVFoundation code.
- Added a Liquid Glass track context menu, hover-liquid mode and a magnifying sidebar glider in light and dark themes. The window and adjacent controls use concentric corners.
- Added a separate Liquid Glass desktop lyrics window with elastic line transitions, dragging and a click-through lock. The immersive stage uses cover colors to animate the background and supports LRC, YRC, word highlighting and bilingual folding.
- Added preloading of the next track’s stream URL, lyrics and artwork. Optimized grouped rendering, scrolling and glass backdrop sampling for long playlists.

[MeloX-Third/MeloX-Windows](https://github.com/MeloX-Third/MeloX-Windows) served as an architectural reference. This project includes none of its Kotlin/Compose application logic or UI implementation.

### Glass engine and visual references

- The WebGL2 engine comes from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass/tree/ce5ce7b581cd8ae3ab8e3abfe2b7ff6a08b14258) (MIT, commit `ce5ce7b581cd8ae3ab8e3abfe2b7ff6a08b14258`). Changes to `engine.ts`, `dom-snapshot.ts` and `glass-layer.tsx` cover continuous corners, refraction and rim lighting, first paint, scroll sampling, layer isolation, shadow bounds and idle suspension. See the [original MIT license](src/vendor/liquid-glass/LICENSE) and [modification record](src/vendor/liquid-glass/UPSTREAM.md).
- `src/WebGLGlass.tsx` and `src/LiquidTheme.tsx` integrate the engine with the player, navigation, cards and controls, retaining the upstream hover, press and drag springs. The separate desktop lyrics window has its own transparent page and animations.
- The clear glass refraction and rim lighting in local development commit `7cee671` drew visual and optical inspiration from Atrium Desktop (MIT). No Atrium source files or assets were copied.
- An early prototype referenced the look of [Aluokaking/liquid-glass-ui-kit](https://github.com/Aluokaking/liquid-glass-ui-kit). Its SVG displacement filter and spring implementation have been removed.

### Third-party components and content

The table lists key dependencies. See [package-lock.json](package-lock.json) for versions. Each component retains its own copyright and license. Notices accompany the dependencies, the Electron distribution and the application’s `resources/licenses/` directory.

| Component | Purpose | License |
| --- | --- | --- |
| Electron | Desktop runtime, windows and sessions | MIT, with separate terms for Chromium and other components |
| React, React DOM, Scheduler | UI and scheduling | MIT |
| Lucide | Icons | ISC, with MIT notices for some icons |
| Vite, @vitejs/plugin-react | Development and builds | MIT |
| TypeScript | Type checking | Apache-2.0 |
| electron-builder | Windows packaging | MIT |
| Playwright | Integration testing | Apache-2.0 |

Music, artwork, lyrics and account data returned by NetEase remain subject to their respective rights and are outside this project’s GPL grant. Separately licensed upstream PV Tool templates, models and other unused resources are excluded.
