"use strict";
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  session,
  shell,
  protocol,
  screen,
  nativeImage,
} = require("electron");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");
const {
  API_ACTIONS,
  AUDIO_EXTENSIONS,
  isAudioPath,
  localToken,
  localUrl,
  validExternalUrl,
  validLoginUrl,
  restoreState,
  parseRange,
  restoreBounds,
} = require("./shell-utils.cjs");
const { createNeteaseClient } = require("./netease.cjs");
const { createDesktopLyricsController } = require("./desktop-lyrics.cjs");
const { createStateFlusher, createStateWriter, readJson } = require("./state-flush.cjs");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "glassnote-local",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);
const previewBuild = app.isPackaged && app.getVersion().includes("-beta.");
app.setAppUserModelId(previewBuild ? "io.github.aluokaking.glassnote.beta" : "io.github.aluokaking.glassnote");
// Use the same GlassNote profile in development and packaged builds.
// Chromium stores the persistent NetEase partition alongside preferences here.
const testProfile = !app.isPackaged && process.env.NODE_ENV === "test"
  ? process.env.GLASSNOTE_TEST_USER_DATA : undefined;
const customProfile = testProfile || app.commandLine.getSwitchValue("user-data-dir");
if (customProfile || process.platform === "win32") {
  const profile = customProfile
    ? path.resolve(customProfile)
    : path.join(app.getPath("appData"), previewBuild ? "glassnote-windows-beta" : "glassnote-windows");
  fs.mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
}

let mainWindow = null;
let authWindow = null;
let loginPromise = null;
let tray = null;
let desktopLyrics;
let quitting = false;
let mini = false;
let normalBounds = null;
const customFrame = process.platform === "win32";
let frameFullscreen = false;
let restoreMaximized = false;
let stateStore;
let stateWriter;
let geometry = {};
let quitReady = false;
let quitPending = null;
const stateFlusher = createStateFlusher({
  requestSnapshot(requestId) {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const contents = mainWindow.webContents;
    if (contents.isDestroyed() || contents.isLoadingMainFrame()) return false;
    contents.send("glassnote:state:flush", requestId);
    return true;
  },
  drainWrites: () => stateWriter?.drain(),
});
let authSession;
let client;
const localFiles = new Map();
const devUrl = app.isPackaged ? "" : process.env.GLASSNOTE_DEV_URL || "";
if (devUrl) {
  const parsedDevUrl = new URL(devUrl);
  if (
    parsedDevUrl.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(parsedDevUrl.hostname) ||
    !parsedDevUrl.port ||
    parsedDevUrl.pathname !== "/"
  )
    throw new Error("GLASSNOTE_DEV_URL must be a loopback HTTP origin.");
}
const rendererEntry =
  !app.isPackaged &&
  process.env.NODE_ENV === "test" &&
  process.env.GLASSNOTE_TEST_RENDERER_ENTRY
    ? path.resolve(process.env.GLASSNOTE_TEST_RENDERER_ENTRY)
    : path.join(__dirname, "..", "dist", "index.html");
const appIcon = () =>
  path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(__dirname, "..", "public"),
    "glassnote.png",
  );
const stateFile = () => path.join(app.getPath("userData"), "state.json");
const positionFile = () => path.join(app.getPath("userData"), "position.json");
const geometryFile = () => path.join(app.getPath("userData"), "window.json");

async function atomicWrite(file, json) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const pending = `${file}.tmp`;
  await fsp.writeFile(pending, json, {
    encoding: "utf8",
    mode: 0o600,
  });
  await fsp.rename(pending, file);
}
// On Windows, Electron makes a transparent window fullscreen by resizing it.
// Electron emits the native events but isFullScreen() stays false, and
// fullscreen and maximize share one restore rectangle.
function isFullscreen() {
  return customFrame ? frameFullscreen : mainWindow.isFullScreen();
}
function setFullscreen(target) {
  if (target && customFrame) {
    restoreMaximized = mainWindow.isMaximized();
    if (restoreMaximized) mainWindow.unmaximize();
  }
  mainWindow.setFullScreen(target);
  if (!target && restoreMaximized) {
    restoreMaximized = false;
    mainWindow.maximize();
  }
}
function toggleMaximize() {
  if (mini || isFullscreen()) return currentWindowState();
  const target = !mainWindow.isMaximized();
  if (target) mainWindow.maximize();
  else mainWindow.unmaximize();
  return waitForWindowState((snapshot) => snapshot.maximized === target);
}
function saveGeometry() {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    mainWindow.isMinimized() ||
    mini ||
    isFullscreen()
  )
    return;
  const next = {
    ...mainWindow.getNormalBounds(),
    maximized: mainWindow.isMaximized(),
  };
  // Close and before-quit can both fire several times for the same bounds.
  if (Object.keys(next).every(key => next[key] === geometry[key])) return;
  try {
    fs.writeFileSync(geometryFile(), JSON.stringify(next));
    geometry = next;
  } catch {}
}
function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (!contents.isDestroyed()) contents.send(channel, payload);
}
function emitWindowState() {
  sendToRenderer("glassnote:window-state", currentWindowState());
}
function currentWindowState() {
  if (!mainWindow || mainWindow.isDestroyed())
    return { maximized: false, fullscreen: false, minimized: false, mini };
  const fullscreen = isFullscreen();
  return {
    maximized: !fullscreen && mainWindow.isMaximized(),
    fullscreen,
    minimized: mainWindow.isMinimized(),
    visible: mainWindow.isVisible(),
    mini,
  };
}
function waitForWindowState(predicate, timeoutMs = 2500) {
  const window = mainWindow;
  const initial = currentWindowState();
  if (!window || window.isDestroyed() || initial.minimized || !initial.visible || predicate(initial))
    return Promise.resolve(initial);
  return new Promise((resolve) => {
    const events = ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen",
      "minimize", "restore", "resize", "show", "hide", "closed"];
    const finish = () => {
      clearTimeout(timer);
      for (const event of events) window.removeListener(event, check);
      resolve(currentWindowState());
    };
    const check = () => {
      const state = currentWindowState();
      if (window.isDestroyed() || state.minimized || !state.visible || predicate(state)) finish();
    };
    // No polling. Bound this single user command if the native event is lost.
    const timer = setTimeout(finish, timeoutMs);
    for (const event of events) window.on(event, check);
  });
}
function emitMediaKey(action) {
  sendToRenderer("glassnote:media-key", action);
}
function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
function refreshTray({ open, locked }) {
  if (!tray || quitting) return;
  try {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开 GlassNote", click: showWindow },
        { type: "separator" },
        { label: "播放 / 暂停", click: () => emitMediaKey("play-pause") },
        { label: "上一首", click: () => emitMediaKey("previous") },
        { label: "下一首", click: () => emitMediaKey("next") },
        { type: "separator" },
        { label: open ? "隐藏桌面歌词" : "显示桌面歌词", click: () => desktopLyrics.toggle() },
        { label: locked ? "解锁桌面歌词" : "锁定桌面歌词", click: () => desktopLyrics.setLocked(!locked) },
        { label: "重置桌面歌词位置", click: () => desktopLyrics.resetPosition() },
        { type: "separator" },
        {
          label: "退出",
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
  } catch (error) {
    console.error("Tray menu could not be updated:", error.message);
  }
}
function installTray() {
  try {
    const image = nativeImage.createFromPath(appIcon());
    if (image.isEmpty()) return;
    tray = new Tray(image.resize({ width: 24, height: 24 }));
    tray.setToolTip("GlassNote");
    refreshTray(desktopLyrics.getState());
    tray.on("double-click", showWindow);
    tray.on("click", showWindow);
  } catch (error) {
    console.error("Tray could not be created:", error.message);
  }
}
function trustedSender(event) {
  return mainWindow && !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame;
}
function handle(channel, callback) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!trustedSender(event)) throw new Error("Untrusted IPC sender");
    return callback(...args);
  });
}
async function getCookie() {
  const cookies = await authSession.cookies.get({
    url: "https://music.163.com",
  });
  return cookies
    .filter(
      (cookie) =>
        ![10, 13, 59].some((code) =>
          (cookie.name + cookie.value).includes(String.fromCharCode(code)),
        ),
    )
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}
function secureLoginContents(contents) {
  contents.on("will-navigate", (event, url) => {
    if (!validLoginUrl(url)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!validLoginUrl(url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) =>
    validLoginUrl(url)
      ? {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 640,
            height: 760,
            autoHideMenuBar: true,
            webPreferences: {
              partition: "persist:glassnote-netease",
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
            },
          },
        }
      : { action: "deny" },
  );
  contents.on("did-create-window", (child) =>
    secureLoginContents(child.webContents),
  );
}
async function login() {
  if (loginPromise) {
    authWindow?.show();
    authWindow?.focus();
    return loginPromise;
  }
  loginPromise = new Promise((resolve) => {
    let settled = false;
    let checking = false;
    let checkAgain = false;
    const finish = (profile) => {
      if (settled) return;
      settled = true;
      authWindow?.removeListener("focus", check);
      if (authWindow && !authWindow.isDestroyed())
        authWindow.webContents.removeListener("did-finish-load", check);
      authSession.cookies.removeListener("changed", cookieChanged);
      const oldWindow = authWindow;
      authWindow = null;
      if (oldWindow && !oldWindow.isDestroyed()) oldWindow.close();
      resolve(profile);
    };
    const check = async () => {
      if (settled) return;
      if (checking) {
        checkAgain = true;
        return;
      }
      checking = true;
      try {
        const cookies = await authSession.cookies.get({ name: "MUSIC_U" });
        if (
          !settled && cookies.some(
            (cookie) =>
              cookie.value &&
              ["music.163.com", ".music.163.com", ".163.com"].includes(
                cookie.domain,
              ),
          )
        ) {
          const profile = await client.call("profile", {});
          if (!settled && !checkAgain && profile?.userId) {
            await authSession.cookies.flushStore();
            if (!checkAgain) finish(profile);
          }
        }
      } catch (error) {
        if (error.code === "ACCOUNT_CHANGED") checkAgain = true;
        else console.error("Login status:", error.message);
      } finally {
        checking = false;
        if (checkAgain && !settled) {
          checkAgain = false;
          void check();
        }
      }
    };
    const cookieChanged = (_event, cookie) => {
      if (cookie.name === "MUSIC_U") void check();
    };
    authWindow = new BrowserWindow({
      width: 1100,
      height: 780,
      minWidth: 800,
      minHeight: 600,
      title: "登录网易云音乐 · GlassNote",
      parent: mainWindow,
      icon: appIcon(),
      autoHideMenuBar: true,
      backgroundColor: "#ffffff",
      webPreferences: {
        partition: "persist:glassnote-netease",
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    secureLoginContents(authWindow.webContents);
    authWindow.on("page-title-updated", (event) => event.preventDefault());
    authWindow.on("closed", () => finish(null));
    authSession.cookies.on("changed", cookieChanged);
    // Check on real login activity. A cookie change during an outstanding
    // profile check queues exactly one follow-up, including after redirects.
    authWindow.on("focus", check);
    authWindow.webContents.on("did-finish-load", check);
    authWindow.loadURL("https://music.163.com/").catch((error) => {
      console.error("Official login page:", error.message);
    });
    void check();
  });
  try {
    return await loginPromise;
  } finally {
    loginPromise = null;
  }
}

const mimeTypes = {
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
};
function installLocalProtocol() {
  protocol.handle("glassnote-local", async (request) => {
    try {
      const url = new URL(request.url);
      if (
        url.hostname !== "audio" ||
        url.pathname.length !== 65 ||
        !/^[a-f0-9]+$/.test(url.pathname.slice(1)) ||
        url.search ||
        !["GET", "HEAD"].includes(request.method)
      )
        return new Response("Not found", { status: 404 });
      const audio = await stateStore.statAudio(url.pathname.slice(1));
      if (!audio) return new Response("Not found", { status: 404 });
      const { file, stat } = audio;
      let range;
      try {
        range = parseRange(request.headers.get("Range"), stat.size);
      } catch {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${stat.size}` },
        });
      }
      const headers = {
        "Content-Type":
          mimeTypes[path.extname(file).toLowerCase()] ||
          "application/octet-stream",
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
        "Content-Length": String(
          range ? range.end - range.start + 1 : stat.size,
        ),
        "Access-Control-Allow-Origin": "*",
      };
      if (range)
        headers["Content-Range"] =
          `bytes ${range.start}-${range.end}/${stat.size}`;
      const body =
        request.method === "HEAD"
          ? null
          : Readable.toWeb(fs.createReadStream(file, range || {}));
      return new Response(body, { status: range ? 206 : 200, headers });
    } catch {
      return new Response("File is unavailable", { status: 404 });
    }
  });
}
async function readAudioMetadata(filePath) {
  const basename = path.basename(filePath, path.extname(filePath));
  const split = basename.indexOf(" - ");
  let name = split >= 0 ? basename.slice(split + 3) : basename;
  let artist = split >= 0 ? basename.slice(0, split) : "本地音乐";
  let album = "";
  let duration = 0;
  let handle;
  try {
    handle = await fsp.open(filePath, "r");
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    if (path.extname(filePath).toLowerCase() === ".mp3" && stat.size >= 128) {
      const tag = Buffer.alloc(128);
      await handle.read(tag, 0, 128, stat.size - 128);
      if (tag.toString("ascii", 0, 3) === "TAG") {
        const decode = (start, end) =>
          tag
            .subarray(start, end)
            .toString("latin1")
            .split(String.fromCharCode(0))
            .join("")
            .trim();
        name = decode(3, 33) || name;
        artist = decode(33, 63) || artist;
        album = decode(63, 93);
      }
    }
    if (path.extname(filePath).toLowerCase() === ".wav") {
      const head = Buffer.alloc(Math.min(65536, stat.size));
      await handle.read(head, 0, head.length, 0);
      if (
        head.toString("ascii", 0, 4) === "RIFF" &&
        head.toString("ascii", 8, 12) === "WAVE"
      ) {
        let bytesPerSecond = 0;
        for (let offset = 12; offset + 8 <= head.length;) {
          const type = head.toString("ascii", offset, offset + 4);
          const size = head.readUInt32LE(offset + 4);
          if (type === "fmt " && size >= 16 && offset + 20 <= head.length)
            bytesPerSecond = head.readUInt32LE(offset + 16);
          if (type === "data" && bytesPerSecond > 0) {
            duration = size / bytesPerSecond;
            break;
          }
          offset += 8 + size + (size % 2);
        }
      }
    }
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
  const token = localToken(filePath);
  localFiles.set(token, filePath);
  return {
    id: `local-${token}`,
    name,
    artist,
    album,
    artwork: "",
    duration,
    localPath: filePath,
    url: localUrl(filePath),
  };
}

// Limit anonymous media reads to the player's HTTPS NetEase audio CDN.
// Other hosts (including redirected sources) keep Chromium's normal policy.
const audioCdn = /^https:\/\/m\d+\.music\.126\.net\//i;
function installIpc() {
  handle("glassnote:desktop-lyrics:state", desktopLyrics.getState);
  handle("glassnote:desktop-lyrics:toggle", (open) =>
    quitting ? desktopLyrics.getState() : desktopLyrics.toggle(open));
  handle("glassnote:desktop-lyrics:setLocked", desktopLyrics.setLocked);
  handle("glassnote:desktop-lyrics:resetPosition", desktopLyrics.resetPosition);
  ipcMain.on("glassnote:desktop-lyrics:update", (event, payload) => {
    // A late frame during shutdown has no receiver and needs no acknowledgement.
    if (trustedSender(event)) desktopLyrics.update(payload);
  });
  handle("glassnote:api", (action, args = {}) => {
    if (!API_ACTIONS.has(action)) throw new Error("Unsupported API action");
    if (
      !args ||
      typeof args !== "object" ||
      Array.isArray(args) ||
      JSON.stringify(args).length > 16000
    )
      throw new Error("Invalid API arguments");
    // A warmup only needs to fill the main-process cache. Don't serialize
    // a full set of karaoke timestamps or a signed URL back to the renderer.
    if (args.prefetch === true && (action === "lyrics" || action === "stream")) {
      if (quitting || mainWindow.isMinimized() || !mainWindow.isVisible()) return;
      // A resumed player may hit an almost-expired URL. Give it the original
      // deadline so it can renew on a media event without a background timer.
      return client.call(action, args).then(
        result => action === "stream" ? result?.expiresAt : undefined,
        () => undefined,
      );
    }
    if (action !== "stream") return client.call(action, args);
    return client.call(action, args).then(
      stream => audioCdn.test(stream.url) ? { ...stream, allowAudioCapture: true } : stream,
      error => {
        // Electron drops custom Error fields across invoke().
        if (error.code === "NO_PLAYABLE_SOURCE")
          return { url: "", unavailable: true, message: error.message };
        throw error;
      },
    );
  });
  // Return the startup snapshot immediately. The renderer's follow-up read
  // can then wait for the scan instead of polling the whole library over IPC.
  handle("glassnote:state:load", async (waitForLocal) => {
    if (waitForLocal === true) await stateStore.restoreRemaining();
    return stateStore.load();
  });
  handle("glassnote:state:flushed", (requestId, success) =>
    Number.isSafeInteger(requestId) && stateFlusher.acknowledge(requestId, success === true),
  );
  handle("glassnote:state:save", stateStore.save);
  handle("glassnote:state:position", stateStore.savePosition);
  handle("glassnote:login", login);
  handle("glassnote:logout", async () => {
    if (authWindow && !authWindow.isDestroyed()) authWindow.close();
    client.resetAccount();
    await authSession.clearStorageData({
      storages: [
        "cookies",
        "localstorage",
        "indexdb",
        "serviceworkers",
        "cachestorage",
      ],
    });
    client.resetAccount();
    await authSession.cookies.flushStore();
  });
  handle("glassnote:import", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "添加本地音乐",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "音频文件",
          extensions: Array.from(AUDIO_EXTENSIONS, (extension) =>
            extension.slice(1),
          ),
        },
      ],
    });
    if (result.canceled) return [];
    const tracks = [];
    for (const filePath of result.filePaths.slice(0, 2000)) {
      if (!isAudioPath(filePath)) continue;
      const track = await readAudioMetadata(filePath);
      if (track) tracks.push(track);
    }
    return tracks;
  });
  handle("glassnote:external", async (url) => {
    if (!validExternalUrl(url))
      throw new Error("This external URL is not permitted");
    await shell.openExternal(url);
  });
  handle("glassnote:window", async (action, requestedState) => {
    if (!mainWindow || mainWindow.isDestroyed()) return currentWindowState();
    switch (action) {
      case "minimize":
        mainWindow.minimize();
        return waitForWindowState((snapshot) => snapshot.minimized);
      case "maximize":
        return toggleMaximize();
      case "close":
        mainWindow.close();
        return currentWindowState();
      case "fullscreen":
      {
        if (mini) return currentWindowState();
        const target =
          typeof requestedState === "boolean"
            ? requestedState
            : !isFullscreen();
        if (isFullscreen() === target) return currentWindowState();
        setFullscreen(target);
        return waitForWindowState((snapshot) => snapshot.fullscreen === target);
      }
      case "state":
        return currentWindowState();
      case "restore":
      case "mini": {
        if (action === "restore" && !mini) return currentWindowState();
        if (!mini) {
          if (isFullscreen()) {
            setFullscreen(false);
            await waitForWindowState((snapshot) => !snapshot.fullscreen);
            if (!mainWindow || mainWindow.isDestroyed()) return currentWindowState();
          }
          normalBounds = mainWindow.getNormalBounds();
          if (mainWindow.isMaximized()) {
            mainWindow.unmaximize();
            await waitForWindowState((snapshot) => !snapshot.maximized);
            if (!mainWindow || mainWindow.isDestroyed()) return currentWindowState();
          }
          mini = true;
          mainWindow.setMinimumSize(420, 150);
          mainWindow.setSize(460, 170);
          mainWindow.setAlwaysOnTop(true);
        } else {
          mini = false;
          mainWindow.setAlwaysOnTop(false);
          mainWindow.setMinimumSize(980, 640);
          mainWindow.setBounds(
            restoreBounds(normalBounds || geometry, screen.getAllDisplays()),
          );
        }
        emitWindowState();
        return waitForWindowState(
          (snapshot) =>
            snapshot.mini === mini && !snapshot.fullscreen && !snapshot.maximized,
        );
      }
      default:
        throw new Error("Unsupported window action");
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    ...restoreBounds(geometry, screen.getAllDisplays()),
    minWidth: 980,
    minHeight: 640,
    frame: false,
    title: "GlassNote",
    icon: appIcon(),
    // Windows' native corner mask and grey border otherwise sit outside
    // the continuous curve painted by the renderer.
    ...(customFrame
      ? { transparent: true, roundedCorners: false, backgroundColor: "#00000000" }
      : { backgroundColor: "#111112" }),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: ["--glassnote-version=" + app.getVersion()],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Keep page visibility in sync with the tray/minimized window so
      // background playback can suspend glass, artwork and lyric motion.
      backgroundThrottling: true,
      spellcheck: false,
    },
  });
  mainWindow.setMenu(null);
  if (customFrame) {
    mainWindow.on("enter-full-screen", () => { frameFullscreen = true; });
    mainWindow.on("leave-full-screen", () => { frameFullscreen = false; });
    // Electron suppresses the system maximize command on transparent windows.
    // Keep double-clicks on the draggable title bar equivalent to the button.
    const WM_NCLBUTTONDBLCLK = 0x00a3, HTCAPTION = 2;
    mainWindow.hookWindowMessage(WM_NCLBUTTONDBLCLK, hit => {
      if (hit.readUInt32LE() === HTCAPTION) void toggleMaximize();
    });
  }
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  mainWindow.webContents.on("will-attach-webview", (event) =>
    event.preventDefault(),
  );
  mainWindow.webContents.on("did-finish-load", emitWindowState);
  mainWindow.once("ready-to-show", () => {
    if (geometry.maximized) mainWindow.maximize();
    mainWindow.show();
    void stateStore.restoreRemaining().catch((error) => {
      console.error("Could not restore local library:", error.message);
    });
  });
  mainWindow.on("app-command", (event, command) => {
    const map = {
      "media-play-pause": "play-pause",
      "media-nexttrack": "next",
      "media-previoustrack": "previous",
      "media-stop": "pause",
    };
    if (map[command]) {
      event.preventDefault();
      emitMediaKey(map[command]);
    }
  });
  for (const event of [
    "maximize",
    "unmaximize",
    "enter-full-screen",
    "leave-full-screen",
    "minimize",
    "restore",
    "show",
    "hide",
  ])
    mainWindow.on(event, emitWindowState);
  // Windows reports the end of an interactive move/resize. Avoid both a
  // write per pixel and a timer that survives minimization or tray close.
  for (const event of ["resized", "moved"]) mainWindow.on(event, saveGeometry);
  for (const event of ["minimize", "hide"]) mainWindow.on(event, client.cancelPreloads);
  let closeReady = false;
  let closePending = false;
  mainWindow.on("close", (event) => {
    saveGeometry();
    if (quitReady || closeReady) return;
    event.preventDefault();
    if (closePending) return;
    closePending = true;
    const window = mainWindow;
    void stateFlusher.flush().then(success => {
      if (!success) console.warn("State save was not confirmed before closing.");
    }).catch((error) => {
      console.error("Could not save state before closing:", error.message);
    }).finally(() => {
      closePending = false;
      if (window.isDestroyed()) return;
      if (!quitting && stateStore.preferences?.closeToTray && tray) window.hide();
      else {
        closeReady = true;
        window.close();
      }
    });
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    desktopLyrics.close();
    app.quit();
  });
  if (devUrl) mainWindow.loadURL(devUrl).catch(console.error);
  else mainWindow.loadFile(rendererEntry).catch(console.error);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.on("before-quit", (event) => {
    quitting = true;
    client?.cancelPreloads();
    saveGeometry();
    if (quitReady) {
      desktopLyrics?.close();
      return;
    }
    event.preventDefault();
    if (quitPending) return;
    quitPending = stateFlusher.flush().then(success => {
      if (!success && mainWindow) console.warn("State save was not confirmed before quitting.");
    }).catch((error) => {
      console.error("Could not save state before quitting:", error.message);
    }).finally(() => {
      quitReady = true;
      app.quit();
    });
  });
  app.on("will-quit", () => {
    client?.resetAccount();
    tray?.destroy();
  });
  app.on("window-all-closed", () => {
    if (!authWindow) app.quit();
  });
  app
    .whenReady()
    .then(async () => {
      geometry = readJson(geometryFile()).value || {};
      const { value, json } = readJson(stateFile());
      stateWriter = createStateWriter(text => atomicWrite(stateFile(), text), json,
        text => atomicWrite(positionFile(), text));
      stateStore = restoreState(value, {
        localFiles,
        stat: fsp.stat,
        write: stateWriter.save,
        writePosition: stateWriter.savePosition,
        checkpoint: readJson(positionFile()).value,
      });
      authSession = session.fromPartition("persist:glassnote-netease");
      authSession.setPermissionRequestHandler(
        (_contents, _permission, callback) => callback(false),
      );
      session.defaultSession.setPermissionRequestHandler(
        (_contents, _permission, callback) => callback(false),
      );
      client = createNeteaseClient({
        getCookie,
        onAccountChange(reset) {
          authSession.cookies.on("changed", (_event, cookie) => {
            if (cookie.name === "MUSIC_U" || cookie.name === "MUSIC_A") reset();
          });
        },
      });
      session.defaultSession.webRequest.onHeadersReceived(
        (details, callback) => {
          if (details.resourceType === "media" && details.method === "GET" &&
              mainWindow && !mainWindow.isDestroyed() &&
              details.webContentsId === mainWindow.webContents.id && audioCdn.test(details.url)) {
            const headers = { ...details.responseHeaders };
            for (const key of Object.keys(headers))
              if (key.toLowerCase() === "access-control-allow-origin") delete headers[key];
            headers["Access-Control-Allow-Origin"] = ["*"];
            callback({ responseHeaders: headers });
            return;
          }
          const ownPage =
            details.resourceType === "mainFrame" &&
            (details.url.startsWith("file:") ||
              (devUrl && details.url.startsWith(devUrl)));
          if (!ownPage) {
            callback({ responseHeaders: details.responseHeaders });
            return;
          }
          const dev = devUrl
            ? `${devUrl} ws://127.0.0.1:* ws://localhost:*`
            : "";
          const scripts = devUrl ? "'self' 'unsafe-inline'" : "'self'";
          callback({
            responseHeaders: {
              ...details.responseHeaders,
              "Content-Security-Policy": [
                `default-src 'self'; script-src ${scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' glassnote-local: https: blob:; connect-src 'self' glassnote-local: https: ${dev}; font-src 'self' data:; object-src 'none'; frame-src 'none'; base-uri 'self'`,
              ],
            },
          });
        },
      );
      installLocalProtocol();
      desktopLyrics = createDesktopLyricsController({
        icon: appIcon(),
        getMainWindow: () => mainWindow,
        getDisplays: () => {
          const primary = screen.getPrimaryDisplay();
          return [primary, ...screen.getAllDisplays().filter(({ id }) => id !== primary.id)];
        },
        getGeometryFile: () => path.join(app.getPath("userData"), "desktop-lyrics.json"),
        onStateChange: refreshTray,
        onCommand: (action) => sendToRenderer("glassnote:desktop-lyrics-command", action),
      });
      desktopLyrics.setLocked(stateStore.preferences?.desktopLyricsLocked);
      installIpc();
      createWindow();
      installTray();
      if (stateStore.preferences?.desktopLyrics) desktopLyrics.open();
    })
    .catch((error) => {
      console.error(error);
      dialog.showErrorBox("GlassNote 启动失败", error.message);
      app.quit();
    });
}
