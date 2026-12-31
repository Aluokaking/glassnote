"use strict";
const { app, BrowserWindow, screen } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { restoreBounds } = require("./shell-utils.cjs");
const { createStateWriter, readJson } = require("./state-flush.cjs");

const size = {
  minWidth: 700,
  maxWidth: 700,
  minHeight: 128,
  maxHeight: 128,
  defaultWidth: 700,
  defaultHeight: 128,
};
const commands = new Set(["previous", "play-pause", "next", "font-down", "font-up"]);
const stateChannel = "glassnote:desktop-lyrics-state";
const updateChannel = "glassnote:desktop-lyrics:update";
const line = (value) => typeof value === "string" ? value.slice(0, 2048) : "";

// A frame contains lyrics only, never a track object, artwork or audio URL.
function sanitizeFrame(data) {
  const frame = {
    theme: data.theme === "light" ? "light" : "dark",
    text: line(data.text),
    secondary: line(data.secondary) || line(data.translation) || line(data.next),
    playing: data.playing === true,
    fontSize: Number.isFinite(data.fontSize) ? Math.max(18, Math.min(48, data.fontSize)) : 28,
    reduceMotion: data.reduceMotion === true,
    duration: Number.isFinite(data.duration) && data.duration > 0 ? data.duration : 0,
    progress: Number.isFinite(data.progress) ? Math.max(0, Math.min(1, data.progress)) : 0,
  };
  if (Number.isFinite(data.position)) frame.position = data.position;
  if (frame.position !== undefined && Array.isArray(data.words) && data.words.length <= 256) {
    frame.words = data.words.filter((word) => typeof word?.text === "string" &&
      Number.isFinite(word.start) && Number.isFinite(word.duration) && word.duration >= 0)
      .map(({ text, start, duration }) => ({ text: text.slice(0, 128), start, duration }));
  }
  return frame;
}

function createDesktopLyricsController({
  icon, getMainWindow, getDisplays, onCommand, getGeometryFile, onStateChange,
}) {
  let win = null;
  let locked = false;
  let ready = false;
  let latest = null;
  let bounds;
  let saveTimer;
  const writer = createStateWriter(async (json) => {
    const file = getGeometryFile();
    await fs.writeFile(file + ".tmp", json, "utf8");
    await fs.rename(file + ".tmp", file);
  });
  const getState = () => ({ open: !!win && !win.isDestroyed(), locked });
  function broadcast() {
    const state = getState();
    const main = getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isDestroyed())
      main.webContents.send(stateChannel, state);
    if (ready) win.webContents.send(stateChannel, state);
    onStateChange?.(state);
    return state;
  }

  // getDisplays returns the primary display first, even with monitors to its left.
  function safeBounds(saved) {
    const displays = getDisplays();
    const result = restoreBounds(saved, displays, size);
    if (result.x === undefined && displays.length) {
      const area = displays[0].workArea;
      result.x = area.x + Math.max(0, Math.round((area.width - result.width) / 2));
      result.y = area.y + Math.max(0, area.height - result.height - 64);
    }
    return result;
  }
  function save() {
    clearTimeout(saveTimer);
    if (bounds) void writer.save(bounds).catch((error) =>
      console.error("Could not save desktop lyric position:", error.message));
  }
  function remember() {
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    bounds = { x, y, width: size.defaultWidth, height: size.defaultHeight };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 250);
  }
  function recover() {
    if (win && !win.isDestroyed()) win.setBounds(safeBounds(win.getBounds()));
  }
  function resetPosition() {
    bounds = safeBounds({});
    win?.setBounds(bounds);
    save();
    return getState();
  }
  function applyLock() {
    if (locked) win.setIgnoreMouseEvents(true, { forward: true });
    else win.setIgnoreMouseEvents(false);
  }
  function setLocked(value) {
    if (typeof value !== "boolean" || value === locked) return getState();
    locked = value;
    if (win) applyLock();
    return broadcast();
  }
  function update(payload) {
    if (!win || !payload || typeof payload !== "object") return;
    latest = sanitizeFrame(payload);
    if (ready) win.webContents.send(updateChannel, latest);
  }
  function close() {
    win?.destroy();
    return getState();
  }
  function open() {
    if (win) return getState();
    const savedBounds = bounds ?? readJson(getGeometryFile()).value;
    bounds = safeBounds(savedBounds);
    // Heal previously bloated geometry files (e.g. from Windows DPI drag drift) immediately.
    if (savedBounds && (savedBounds.width !== bounds.width || savedBounds.height !== bounds.height)) save();
    const overlay = new BrowserWindow({
      title: "GlassNote 桌面歌词", icon,
      ...bounds,
      minWidth: size.minWidth, maxWidth: size.maxWidth,
      minHeight: size.minHeight, maxHeight: size.maxHeight,
      show: false, transparent: true, backgroundColor: "#00000000",
      frame: false, alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
      resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, focusable: false,
      webPreferences: {
        preload: path.join(__dirname, "desktop-lyrics-preload.cjs"),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        // The self-contained page has its own CSP and no access to app cookies.
        partition: "glassnote-desktop-lyrics", spellcheck: false,
      },
    });
    win = overlay;
    overlay.setMenu(null);
    applyLock();
    const contents = overlay.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    // Scoped handlers disappear with this WebContents and only accept its main frame.
    const trusted = (event) => win === overlay && event.senderFrame === contents.mainFrame;
    contents.ipc.handle("glassnote:desktop-lyrics:getState", (event) => trusted(event) && getState());
    contents.ipc.on("glassnote:desktop-lyrics:command", (event, action) => {
      if (!trusted(event) || locked) return;
      if (action === "lock") setLocked(true);
      else if (action === "close") close();
      else if (commands.has(action)) onCommand(action);
    });
    let dragAnchor = null;
    const placeLocked = (x, y) => {
      // On Windows fractional DPI scaling, setPosition() on a frameless transparent window
      // can incrementally inflate width/height by 1-2 DIP per move. Always commit locked bounds.
      overlay.setBounds({
        x: Math.round(x),
        y: Math.round(y),
        width: size.defaultWidth,
        height: size.defaultHeight,
      });
    };
    contents.ipc.on("glassnote:desktop-lyrics:dragStart", (event) => {
      if (!trusted(event) || locked) return;
      const cursor = screen.getCursorScreenPoint();
      const [x, y] = overlay.getPosition();
      dragAnchor = { cursorX: cursor.x, cursorY: cursor.y, winX: x, winY: y };
    });
    contents.ipc.on("glassnote:desktop-lyrics:dragMove", (event) => {
      if (!trusted(event) || locked || !dragAnchor) return;
      const cursor = screen.getCursorScreenPoint();
      const dx = cursor.x - dragAnchor.cursorX;
      const dy = cursor.y - dragAnchor.cursorY;
      if (Math.abs(dx) <= 16384 && Math.abs(dy) <= 16384)
        placeLocked(dragAnchor.winX + dx, dragAnchor.winY + dy);
    });
    contents.ipc.on("glassnote:desktop-lyrics:dragEnd", (event) => {
      if (!trusted(event)) return;
      dragAnchor = null;
    });
    contents.ipc.on("glassnote:desktop-lyrics:moveBy", (event, dx, dy) => {
      if (!trusted(event) || locked || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
      const [x, y] = overlay.getPosition();
      if (Math.abs(dx) <= 16384 && Math.abs(dy) <= 16384)
        placeLocked(x + dx, y + dy);
    });
    overlay.on("move", remember);
    overlay.on("resize", () => {
      if (!win || win.isDestroyed()) return;
      const b = overlay.getBounds();
      if (b.width !== size.defaultWidth || b.height !== size.defaultHeight) {
        placeLocked(b.x, b.y);
      }
      remember();
    });
    screen.on("display-removed", recover);
    screen.on("display-metrics-changed", recover);
    overlay.once("closed", () => {
      screen.removeListener("display-removed", recover);
      screen.removeListener("display-metrics-changed", recover);
      save();
      win = null;
      ready = false;
      latest = null;
      broadcast();
    });
    contents.once("render-process-gone", () => { if (win === overlay) close(); });
    contents.once("did-finish-load", () => {
      if (win !== overlay) return;
      ready = true;
      contents.send(stateChannel, getState());
      if (latest) contents.send(updateChannel, latest);
      overlay.showInactive();
    });
    const page = path.join(__dirname, "..", app.isPackaged ? "dist" : "public", "desktop-lyrics.html");
    void overlay.loadFile(page).catch((error) => {
      if (win !== overlay) return;
      console.error("Could not load desktop lyrics:", error.message);
      close();
    });
    return broadcast();
  }
  function toggle(value = !win) {
    if (typeof value !== "boolean") return getState();
    return value ? open() : close();
  }
  return { open, close, toggle, setLocked, resetPosition, update, getState };
}

module.exports = { createDesktopLyricsController };
