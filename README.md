# GlassNote

**v0.1.5 · Windows 10/11 x64 · [GPL-3.0-only](LICENSE)**

[中文](#zh) · [English](#en) · [下载 / Download](https://github.com/Aluokaking/glassnote/releases/tag/v0.1.5) · [来源 / Credits](NOTICE.md)

GlassNote 是一款采用 Liquid Glass 界面的非官方 Windows 播放器，支持网易云音乐和本地音频。打开沉浸页，让封面色彩随音乐流动，或把双语歌词留在桌面上。

GlassNote is an unofficial Liquid Glass player for NetEase Cloud Music and local audio on Windows. Follow lyrics against a moving backdrop drawn from the album cover, or keep them on your desktop while you work.

## Live Motion & Lyrics Showcase / 动效与歌词实机展示

### 沉浸歌词 / Immersive lyrics

封面的暮色在背景里流动，歌词逐字点亮。换行时，玻璃透镜滑向下一句，边缘泛起一圈微光。

Sunset colors from the cover drift behind the lyrics. Each word lights up, then a ripple of light follows the glass lens to the next line.

[![沉浸页逐字高亮与玻璃透镜换行 / Word highlighting and the moving glass lens](docs/screenshots/demo-immersive-lyrics.gif)](docs/screenshots/immersive-lyrics-stage.png)

[查看沉浸页高清原图 / View the full-resolution stage](docs/screenshots/immersive-lyrics-stage.png)

### 双语桌面歌词 / Bilingual desktop lyrics

把播放器收进托盘，歌词和译文仍留在桌面。玻璃浮窗随每句歌词的长短伸缩。

Keep the lyrics and translation on your desktop with the player in the tray. The glass capsule stretches and settles around each new line.

![双语歌词逐字高亮与浮窗伸缩 / Bilingual highlighting and elastic resizing](docs/screenshots/demo-desktop-lyrics.gif)

### 液态玻璃交互 / Liquid Glass controls

指针滑过侧栏，玻璃滑块沿途放大导航项。右键点击歌曲，在菜单里选择「下一首播放」。

The glass glider magnifies sidebar items as the pointer moves. Right-click a track to find **Play next** in the glass menu.

![侧栏滑块、按钮悬停与歌曲右键菜单 / Sidebar glider, button hovers and track menu](docs/screenshots/demo-liquid-glass-ui.gif)

<details>
<summary><strong>高清截图 / Full-resolution screenshots</strong></summary>

![沉浸歌词舞台与双语字幕 / Immersive lyrics stage with translation](docs/screenshots/immersive-lyrics-stage.png)

| 亮色首页 / Light home | 暗色歌单 / Dark playlist |
| --- | --- |
| ![首页与悬浮播放器 / Home and floating player](docs/screenshots/home-light-liquid.png) | ![歌单与歌曲右键菜单 / Playlist and track menu](docs/screenshots/playlist-dark-context-menu.png) |

![独立桌面歌词 / Desktop lyrics overlay](docs/screenshots/desktop-lyrics-liquid.png)

</details>

*截图和动图均使用离线演示数据。录制时使用原创插画、双语歌词和静音音轨。*

*All visuals use offline demo data. The recordings feature original illustrations and bilingual lyrics with silent playback.*

<a id="zh"></a>

## 中文

### 下载与快速开始

在 [v0.1.5 发布页](https://github.com/Aluokaking/glassnote/releases/tag/v0.1.5) 选择一个 Windows x64 版本。两种版本都无需安装 Node.js。

| 文件 | 使用方式 |
| --- | --- |
| `GlassNote-Windows-0.1.5-win-x64-unpacked.zip` | **推荐日常使用。** 完整解压后双击 `GlassNote.exe`，保留同目录的文件和子目录。 |
| `GlassNote-Windows-0.1.5-portable.exe` | **适合携带。** 直接双击运行，每次启动都会临时解压，启动稍慢。 |

1. 在下载目录打开 PowerShell，执行 `Get-FileHash .\GlassNote-Windows-0.1.5* -Algorithm SHA256`，将结果与发布页或 `SHA256SUMS.txt` 核对。程序未签名，Windows 可能提示发布者未知。
2. 启动后在「本地音乐」导入文件，或通过网易云官方网页登录以访问个人歌单。点击底栏的封面或歌曲信息进入沉浸页。
3. 切换版本前请从托盘完全退出。两个正式版共用 `%APPDATA%\glassnote-windows` 下的设置、曲库索引和登录会话。便携版也会在本机保存资料。

### v0.1.5 功能

**界面与导航**

亮色、暗色和跟随系统三种外观，配合受 Apple macOS Tahoe 启发的 Liquid Glass 材质。窗口、侧栏、标题栏按钮和迷你播放器采用同心圆角。默认的「轻盈液态」模式在悬停或选中时显现玻璃，侧栏放大滑块随指针移动。也可选择「经典」或「全面液态」，调整全局字号至 85%–130%，或开启减少动态效果。

**歌单与播放队列**

大歌单会自动分页加载，喜欢的歌曲按账号收藏列表同步。右键歌曲可立即播放、设为下一首、加入队列或切换喜欢状态。单曲循环时，指定的下一首会优先播放一次，之后循环新曲目。连续播放会跳过确认不可用的歌曲，连续 5 首不可用时暂停。获取播放地址时遇到网络故障会立即暂停。

播放稳定后，应用会预取下一首的播放地址、歌词和封面。分组渲染和可见区域采样减少了 500 首以上歌单滚动时的重复绘制。

**两种歌词体验**

沉浸页从封面提取配色，生成动态歌词舞台。支持 LRC 逐行与 YRC 逐字同步、内嵌双语折叠、翻译与音译切换，点击歌词可跳转播放。在「设置 → 歌词」中可选择深色、珍珠浅色或跟随应用外观。通过顶栏的「桌面歌词」打开独立的液态玻璃浮窗。换行时玻璃随文字弹性伸缩，窗口可拖动、调字号或锁定穿透，主窗口收至托盘后仍可跟唱。

**曲库与桌面控制**

Electron 主进程直连网易云，无需另设 API 服务器，登录 Cookie 留在主进程管理的会话中。支持搜索、发现、歌单、专辑、艺人、每日推荐和私人漫游，以及本地音频、随机与循环、最近播放、状态恢复、迷你播放器和系统托盘。

### 键盘快捷键

| 快捷键 | 操作 |
| --- | --- |
| 空格 | 播放或暂停 |
| Ctrl + ← / → | 上一首或下一首 |
| ← / → | 快退或快进 5 秒 |
| Ctrl + ↑ / ↓ | 音量增减 5 个百分点 |
| M | 静音或取消静音 |
| Ctrl + L | 喜欢或取消喜欢当前歌曲 |
| Ctrl + K 或 Ctrl + F | 搜索 |
| Ctrl + , | 打开或关闭设置 |
| Esc | 关闭设置、收起沉浸页或侧栏 |

输入框、按钮、滑块及菜单获得焦点时，相关按键优先操作当前控件。

### 开发与测试

在 Windows x64 安装 Node.js 22.12+ 或 24 LTS，在项目根目录打开 PowerShell。

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:GLASSNOTE_DEV_URL -ErrorAction SilentlyContinue
npm.cmd ci
npm.cmd run build
npm.cmd start
```

热更新时，在一个终端执行 `npm.cmd run dev`，另一个终端设置 `$env:GLASSNOTE_DEV_URL = 'http://127.0.0.1:5173'` 后执行 `npm.cmd start`。登录、本地文件和窗口控制需要 Electron。退出开发模式后清除该变量。

```powershell
npm.cmd run typecheck    # TypeScript 类型检查
npm.cmd test             # Node.js 单元测试
npm.cmd run dist         # 在 release/ 生成直启目录和便携版，不上传
npm.cmd run test:windows # 用临时资料检查开发版、直启版与便携版
```

本地构建后可运行 `npm.cmd run install:desktop`，将程序复制到 `%LOCALAPPDATA%\Programs\GlassNote\<version>\GlassNote.exe`，并创建桌面快捷方式 `GlassNote.lnk`。直启目录中的 `Start-GlassNote.cmd` 也可启动同目录下的程序。

只需直启目录时运行 `npm.cmd run package`。构建后依次运行所需的回归测试，例如 `npm.cmd run test:hover-liquid`、`npm.cmd run test:scroll` 和 `node tests/desktop-lyrics.cjs`。其他脚本见 [package.json](package.json)。`test:shell` 和 `test:ui` 需要联网，`test:ui` 录屏前需执行 `npx.cmd playwright install ffmpeg`。

### 已知限制

- 真实账号登录后的同步、喜欢及个性化推荐仍需更广泛验证。歌曲可用性和音质由网易云的地区、版权及账号权限决定。
- 仅有逐行时间戳时，行内高亮进度为估算值。本地音频解码受 Chromium 支持范围限制，标签和封面管理较基础。
- 暂无自动更新或安装向导。云盘、下载管理、听歌识曲、一起听及 PV 模板等 Mac 版功能尚未完整移植。
- WebGL2 不可用或开启减少动态效果时，部分玻璃表面使用简化材质。显卡、远程桌面及多显示器缩放会影响显示效果。

### 许可与致谢

GlassNote 是独立的非官方项目，与网易云音乐、Apple 或上游作者均无隶属关系。[四柱应用图标](public/glassnote.png) 为 GlassNote 原创。

桌面架构与网易云直连逻辑源自 [youshen2/MeloX 的提交 `8dc1142308582a4e26e11598bd0d26e6418365a9`](https://github.com/youshen2/MeloX/tree/8dc1142308582a4e26e11598bd0d26e6418365a9)（GPL-3.0-only）。玻璃折射和边缘光效受到 Atrium Desktop（MIT）启发。项目使用 [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)（MIT）的 WebGL2 引擎，移植架构参考 [MeloX-Third/MeloX-Windows](https://github.com/MeloX-Third/MeloX-Windows)。

主体代码采用 [GPL-3.0-only](LICENSE)。发布页提供与二进制对应的 `GlassNote-Windows-0.1.5-source.zip`。再分发时请保留声明，按 GPLv3 提供对应源代码。修改记录、图标来源、第三方许可和内容权利说明见 [NOTICE.md](NOTICE.md)。

---

<a id="en"></a>

## English

### Download and quick start

Choose a Windows x64 package from the [v0.1.5 release](https://github.com/Aluokaking/glassnote/releases/tag/v0.1.5). Both include the runtime and work without Node.js.

| File | How to run |
| --- | --- |
| `GlassNote-Windows-0.1.5-win-x64-unpacked.zip` | **Recommended for daily use.** Extract the entire archive and open `GlassNote.exe`. Keep all accompanying files and folders together. |
| `GlassNote-Windows-0.1.5-portable.exe` | **Convenient for carrying a single file.** Double-click to launch. Temporary extraction adds time at each startup. |

1. In the download folder, run `Get-FileHash .\GlassNote-Windows-0.1.5* -Algorithm SHA256` in PowerShell. Compare the results with the release page or `SHA256SUMS.txt`. Windows may show an unknown publisher warning for these unsigned builds.
2. Import files under Local Music (本地音乐), or sign in through NetEase’s official website to access personal playlists. Click the cover or track information in the bottom player to enter the immersive view.
3. Quit from the tray before switching builds. Both stable packages save settings, the library index and login sessions in `%APPDATA%\glassnote-windows`, including when using the portable EXE.

### Features in v0.1.5

**Appearance and navigation**

Choose light, dark or system appearance with Liquid Glass inspired by Apple’s macOS Tahoe. The window, sidebar, title bar controls and mini-player have concentric corners. In the default hover-liquid mode (轻盈液态), glass appears on hover or selection and a magnifying glider follows the pointer along the sidebar. Switch to classic or full glass, scale text from 85% to 130%, or reduce motion.

**Playlists and queue**

GlassNote loads large playlists in pages and syncs favorites from your account’s liked tracks. Right-click a track to play it now, play it next, add it to the queue or toggle a like in the [Liquid Glass context menu](docs/screenshots/playlist-dark-context-menu.png). With repeat-one enabled, **Play next** takes priority once, then the new track repeats. Continuous playback skips unavailable tracks and pauses after five in a row. A network error while loading a stream pauses playback immediately.

Once playback settles, GlassNote preloads the next track’s stream URL, lyrics and artwork. Grouped rendering and visible-area sampling reduce redraws when scrolling playlists with 500+ tracks.

**Two ways to follow lyrics**

The immersive stage animates colors sampled from the cover. Follow line-timed LRC and word-timed YRC lyrics, fold embedded bilingual lines together, toggle translations or romanization, and click a line to seek. Choose dark glass, pearl light or the app theme in Settings → Lyrics. Open [desktop lyrics](docs/screenshots/desktop-lyrics-liquid.png) from the toolbar (桌面歌词) for an independent Liquid Glass overlay. The glass stretches and settles with each new line. Drag it, adjust its text size or lock it for click-through use while the player stays in the tray.

**Library and desktop controls**

The Electron main process connects directly to NetEase and manages login cookies in its own session. No separate API server is required. Search and browse playlists, albums, artists, daily recommendations and personal radio. Play local audio, shuffle or repeat the queue, revisit recent tracks and resume saved playback. A mini-player and system tray controls keep the main window out of the way.

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Space | Play or pause |
| Ctrl + ← / → | Previous or next track |
| ← / → | Seek back or forward 5 seconds |
| Ctrl + ↑ / ↓ | Raise or lower volume by 5 percentage points |
| M | Mute or unmute |
| Ctrl + L | Like or unlike the current track |
| Ctrl + K or Ctrl + F | Search |
| Ctrl + , | Toggle settings |
| Esc | Close settings, the immersive view or a side panel |

Focused text fields, buttons, sliders and menus take precedence for their own keys.

### Development and testing

Use Node.js 22.12+ or 24 LTS on Windows x64. Open PowerShell in the project root.

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:GLASSNOTE_DEV_URL -ErrorAction SilentlyContinue
npm.cmd ci
npm.cmd run build
npm.cmd start
```

For hot reload, run `npm.cmd run dev` in one terminal. In another, set `$env:GLASSNOTE_DEV_URL = 'http://127.0.0.1:5173'` and run `npm.cmd start`. Login, local files and window controls require Electron. Clear the variable when you finish.

```powershell
npm.cmd run typecheck    # Check TypeScript
npm.cmd test             # Run Node.js unit tests
npm.cmd run dist         # Build both Windows packages in release/ without publishing
npm.cmd run test:windows # Check development, unpacked and portable builds with a temporary profile
```

After packaging, `npm.cmd run install:desktop` copies the build to `%LOCALAPPDATA%\Programs\GlassNote\<version>\GlassNote.exe` and creates a `GlassNote.lnk` desktop shortcut. The unpacked build also includes `Start-GlassNote.cmd` to launch the adjacent executable.

Use `npm.cmd run package` for the unpacked directory alone. After building, run optional regression suites one at a time, such as `npm.cmd run test:hover-liquid`, `npm.cmd run test:scroll` and `node tests/desktop-lyrics.cjs`. See [package.json](package.json) for more scripts. The `test:shell` and `test:ui` suites require network access. Run `npx.cmd playwright install ffmpeg` before recording with `test:ui`.

### Known limitations

- Account sync, likes and personalized recommendations still need broader testing with signed-in accounts. NetEase determines availability and quality based on region, rights and account access.
- Highlighting within a line is approximate when only line timestamps are available. Local playback depends on Chromium codec support. Tag and artwork management is basic.
- There is no auto-updater or setup wizard. Mac features such as cloud storage, download management, song recognition, shared listening and PV templates remain incomplete.
- Some glass surfaces use simpler materials when WebGL2 is unavailable or motion is reduced. Rendering can vary by GPU, remote desktop session and multi-monitor scaling.

### License and credits

GlassNote is unofficial and is not affiliated with NetEase Cloud Music, Apple or the upstream authors. The [four-bar icon](public/glassnote.png) is an original design created for GlassNote.

The desktop architecture and direct NetEase connection logic derive from [youshen2/MeloX at `8dc1142308582a4e26e11598bd0d26e6418365a9`](https://github.com/youshen2/MeloX/tree/8dc1142308582a4e26e11598bd0d26e6418365a9) (GPL-3.0-only). Atrium Desktop (MIT) inspired the optical treatment of glass refraction and rim lighting. GlassNote uses the WebGL2 engine from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass) (MIT) and draws on [MeloX-Third/MeloX-Windows](https://github.com/MeloX-Third/MeloX-Windows) for architectural reference.

The application is licensed under [GPL-3.0-only](LICENSE). The release includes `GlassNote-Windows-0.1.5-source.zip` as Corresponding Source for the binaries. Preserve notices and provide Corresponding Source under GPLv3 when redistributing. See [NOTICE.md](NOTICE.md) for modifications, icon provenance, third-party licenses and content rights.
