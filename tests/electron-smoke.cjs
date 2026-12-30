"use strict";
// Integration smoke: node tests/electron-smoke.cjs after npm run build.
// Uses an isolated temporary profile. Does not enter or print credentials.
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const { checkFullscreen } = require("./window-geometry.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

async function verifyImmediateFontScaleExit(root) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-immediate-exit-"));
  const stateFile = path.join(profile, "state.json");
  let app;
  const launch = () => electron.launch({
    args: [root],
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      GLASSNOTE_TEST_USER_DATA: profile,
      GLASSNOTE_TEST_RENDERER_ENTRY: "",
      GLASSNOTE_DEV_URL: "",
    },
    timeout: 30000,
  });
  try {
    await fs.writeFile(stateFile, JSON.stringify({
      preferences: { fontScale: 110, theme: "dark", volume: 0, closeToTray: false },
    }));
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "110", null, { timeout: 15000 });
    await page.keyboard.press("Control+,");
    const slider = page.getByRole("slider", { name: "全局字体大小" });
    await slider.waitFor();
    // Keep the ordinary debounce pending across test-driver round trips. This
    // makes the immediate-close race deterministic even on a slow CI machine.
    await page.evaluate(() => {
      const nativeTimeout = window.setTimeout.bind(window);
      window.__smokeDeferredPreferenceSaves = 0;
      window.setTimeout = (handler, delay, ...args) => {
        if (delay === 500) {
          window.__smokeDeferredPreferenceSaves++;
          return nativeTimeout(handler, 60000, ...args);
        }
        return nativeTimeout(handler, delay, ...args);
      };
    });
    await slider.press("End");
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130");
    const beforeClose = await page.evaluate(async () => {
      const saved = await window.glassnote.loadState();
      return {
        fontScale: document.documentElement.dataset.fontScale,
        savedFontScale: saved.preferences?.fontScale,
        closeToTray: saved.preferences?.closeToTray,
        pendingDebounces: window.__smokeDeferredPreferenceSaves,
      };
    });
    assert.equal(beforeClose.fontScale, "130");
    assert.equal(beforeClose.savedFontScale, 110, "the preference must still be unsaved when closing begins");
    assert.equal(beforeClose.closeToTray, false);
    assert.ok(beforeClose.pendingDebounces > 0, "the ordinary renderer save is held pending");
    const firstProcess = app.process();
    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Electron did not exit after native close")), 15000);
      firstProcess.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    const closed = app.waitForEvent("close", { timeout: 15000 });
    const fullyClosed = Promise.all([closed, exited]);
    void fullyClosed.catch(() => {});
    await page.evaluate(() => { void window.glassnote.window("close").catch(() => {}); });
    const [, processExit] = await fullyClosed;
    app = null;
    assert.equal(processExit.code, 0, "the first Electron process must actually exit cleanly");
    const onDisk = JSON.parse(await fs.readFile(stateFile, "utf8"));
    assert.equal(onDisk.preferences.fontScale, 130, "native close must flush the latest preference to disk");
    assert.equal(onDisk.preferences.closeToTray, false);

    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130", null, { timeout: 15000 });
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
    const restarted = await page.evaluate(() => window.glassnote.loadState());
    assert.equal(restarted.preferences.fontScale, 130);
    assert.equal(restarted.preferences.closeToTray, false);
    await page.keyboard.press("Control+,");
    assert.equal(await page.getByRole("slider", { name: "全局字体大小" }).inputValue(), "130");
    return { immediateClose: "passed", actualProcessExit: true, sameProfileRestart: "passed", fontScale: 130 };
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const profileDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "glassnote-electron-smoke-"),
  );
  const fixturePath = path.join(profileDir, "Smoke Artist - Smoke Track.wav");
  const isolated = process.argv.includes("--isolated-renderer");
  const testHtml = path.join(profileDir, "shell-test.html");
  if (isolated)
    await fs.writeFile(
      testHtml,
      "<!doctype html><html><head><meta charset=utf-8><title>Shell Integration</title></head><body>Shell integration test</body></html>",
    );
  const dataLength = 48000 * 2;
  const wav = Buffer.alloc(44 + dataLength);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataLength, 40);
  for (let i = 0; i < dataLength / 2; i++)
    wav.writeInt16LE(
      Math.round(Math.sin((i / 48000) * 2 * Math.PI * 440) * 500),
      44 + i * 2,
    );
  await fs.writeFile(fixturePath, wav);
  let app;
  try {
    app = await electron.launch({
      args: [root],
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        GLASSNOTE_TEST_USER_DATA: profileDir,
        ...(isolated ? { GLASSNOTE_TEST_RENDERER_ENTRY: testHtml } : {}),
      },
      timeout: 30000,
    });
    const window = await app.firstWindow();
    await window.waitForFunction(() => !!window.glassnote, { timeout: 15000 });
    const setup = await app.evaluate(
      ({ app, BrowserWindow }, expectedProfile) => {
        const main = BrowserWindow.getAllWindows()[0];
        return {
          profile: app.getPath("userData"),
          bounds: main.getBounds(),
          minimum: main.getMinimumSize(),
          preferences: main.webContents.getLastWebPreferences(),
        };
      },
      profileDir,
    );
    assert.equal(setup.profile, profileDir);
    assert.deepEqual(setup.minimum, [980, 640]);
    assert.equal(setup.preferences.nodeIntegration, false);
    assert.equal(setup.preferences.contextIsolation, true);
    assert.equal(setup.preferences.sandbox, true);
    const initial = await window.evaluate(() => window.glassnote.loadState());
    assert.deepEqual(initial, {});
    await window.evaluate(() =>
      window.glassnote.saveState({
        preferences: {
          volume: 0.4,
          theme: "dark",
          quality: "lossless",
          closeToTray: false,
        },
        position: 12,
      }),
    );
    const saved = await window.evaluate(() => window.glassnote.loadState());
    assert.equal(saved.preferences.volume, 0.4);
    assert.equal(saved.position, 12);
    await assert.rejects(
      () =>
        window.evaluate(() =>
          window.glassnote.api("shellExecute", { command: "bad" }),
        ),
      /Unsupported API action/,
    );
    await assert.rejects(
      () =>
        window.evaluate(() =>
          window.glassnote.openExternal("file:///C:/Windows/notepad.exe"),
        ),
      /not permitted/,
    );
    const importResult = await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [filePath],
      });
      return true;
    }, fixturePath);
    assert.equal(importResult, true);
    const tracks = await window.evaluate(() => window.glassnote.importFiles());
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].name, "Smoke Track");
    assert.equal(tracks[0].artist, "Smoke Artist");
    assert.equal(tracks[0].duration, 1);
    const media = await window.evaluate(async (url) => {
      const full = await fetch(url);
      const fullBuffer = await full.arrayBuffer();
      const range = await fetch(url, { headers: { Range: "bytes=44-63" } });
      const unauthorized = await fetch("glassnote-local://audio/" + "0".repeat(64));
      const invalidRange = await fetch(url, {
        headers: { Range: "bytes=999999999-" },
      });
      const audio = new Audio(url);
      audio.volume = 0;
      await audio.play();
      const duration = audio.duration;
      audio.pause();
      return {
        fullStatus: full.status,
        fullSize: fullBuffer.byteLength,
        rangeStatus: range.status,
        rangeSize: (await range.arrayBuffer()).byteLength,
        contentRange: range.headers.get("Content-Range"),
        unauthorized: unauthorized.status,
        invalidRange: invalidRange.status,
        duration,
      };
    }, tracks[0].url);
    assert.equal(media.fullStatus, 200);
    assert.equal(media.fullSize, wav.length);
    assert.equal(media.rangeStatus, 206);
    assert.equal(media.rangeSize, 20);
    assert.equal(media.contentRange, `bytes 44-63/${wav.length}`);
    assert.equal(media.unauthorized, 404);
    assert.equal(media.invalidRange, 416);
    assert.equal(media.duration, 1);
    await window.evaluate(
      (track) =>
        window.glassnote.saveState({
          local: [track],
          queue: [track],
          currentId: track.id,
        }),
      tracks[0],
    );
    const restoredTrack = await window.evaluate(() => window.glassnote.loadState());
    assert.equal(restoredTrack.local[0].url, tracks[0].url);
    await window.evaluate(() => window.glassnote.window("mini"));
    assert.deepEqual(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getMinimumSize(),
      ),
      [420, 150],
    );
    await window.evaluate(() => window.glassnote.window("mini"));
    assert.deepEqual(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getMinimumSize(),
      ),
      [980, 640],
    );
    await window.evaluate(() => window.glassnote.window("maximize"));
    assert.equal(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMaximized(),
      ),
      true,
    );
    await window.evaluate(() => window.glassnote.window("maximize"));
    const fullscreenEntry = await window.evaluate(async () => {
      let unsubscribe;
      const changed = new Promise((resolve) => {
        unsubscribe = window.glassnote.onWindowState((state) => {
          if (state.fullscreen) {
            unsubscribe();
            resolve(state);
          }
        });
      });
      const ack = await window.glassnote.window("fullscreen", true);
      return { ack, event: await changed };
    });
    assert.equal(fullscreenEntry.ack.fullscreen, true);
    assert.equal(fullscreenEntry.event.fullscreen, true);
    await checkFullscreen(app, window, true);
    const fullscreenExit = await window.evaluate(async () => {
      let unsubscribe;
      const changed = new Promise((resolve) => {
        unsubscribe = window.glassnote.onWindowState((state) => {
          if (!state.fullscreen) {
            unsubscribe();
            resolve(state);
          }
        });
      });
      const ack = await window.glassnote.window("fullscreen", false);
      return { ack, event: await changed };
    });
    assert.equal(fullscreenExit.ack.fullscreen, false);
    assert.equal(fullscreenExit.event.fullscreen, false);
    await checkFullscreen(app, window, false);
    const loginResult = window.evaluate(() => window.glassnote.login());
    await app.waitForEvent("window", { timeout: 15000 });
    const login = await app.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows();
      const auth = windows.find((win) =>
        win.getTitle().includes("登录网易云音乐"),
      );
      return {
        count: windows.length,
        secure: auth
          ? auth.webContents.getLastWebPreferences().nodeIntegration === false
          : false,
      };
    });
    assert.equal(login.count, 2);
    assert.equal(login.secure, true);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((win) => win.getTitle().includes("登录网易云音乐"))
        ?.close();
    });
    assert.equal(await loginResult, null);
    const search = await window.evaluate(() =>
      window.glassnote.api("search", { keywords: "陈奕迅", limit: 3 }),
    );
    assert.ok(Array.isArray(search.tracks));
    assert.ok(search.tracks.length > 0);
    await app.close();
    app = null;
    // This check always uses the production renderer, including when the
    // preceding shell controls used --isolated-renderer.
    const shutdownPersistence = await verifyImmediateFontScaleExit(root);
    console.log(
      JSON.stringify(
        {
          shell: "passed",
          profileIsolated: true,
          bridge: "passed",
          state: "passed",
          shutdownPersistence,
          localAudioAndRangeSeek: "passed",
          windowControls: "passed",
          nativeFullscreenAckAndEvents: "passed",
          loginOpenCancel: "passed",
          searchTrackCount: search.tracks.length,
        },
        null,
        2,
      ),
    );
  } finally {
    if (app) await app.close();
    await fs.rm(profileDir, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
