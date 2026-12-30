"use strict";
// Live, signed-out Electron acceptance. Build first, then node tests/stage6.cjs.
// Only the final CORS fault injection substitutes an API response.
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { createNeteaseClient } = require("../main/netease.cjs");

const root = path.resolve(__dirname, "..");
const folder = path.join(root, "test-results", "stage6");
// Use only the user's liked songs for listening-stage QA.
const songs = [
  { id: 1850977722, label: "又三郎", seek: 21.7 },
  { id: 2097485069, label: "迷星叫", seek: 22.0 },
  { id: 2003496380, label: "星座になれたら", seek: 20.4 },
  { id: 1890402858, label: "Radiant", seek: 52.85 },
];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function instrument() {
  const stats = window.stats = { raf: 0, draws: 0, samples: 0, peak: 0, redirects: 0 };
  window.Audio = new Proxy(window.Audio, { construct(target, args) {
    return window.audio = Reflect.construct(target, args);
  } });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = cb => raf(t => { stats.raf++; cb(t); });
  const draw = WebGL2RenderingContext.prototype.drawArrays;
  WebGL2RenderingContext.prototype.drawArrays = function(...args) {
    stats.draws++;
    return draw.apply(this, args);
  };
  const source = AudioContext.prototype.createMediaElementSource;
  AudioContext.prototype.createMediaElementSource = function(...args) {
    stats.redirects++;
    return source.apply(this, args);
  };
  const samples = AnalyserNode.prototype.getFloatTimeDomainData;
  AnalyserNode.prototype.getFloatTimeDomainData = function(buffer) {
    samples.call(this, buffer);
    stats.samples++;
    for (const sample of buffer) stats.peak = Math.max(stats.peak, Math.abs(sample));
  };
}

async function checkCollapse(page, maximized) {
  const mode = maximized ? "maximized" : "fullscreen";
  const restoredSize = maximized ? null : await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  if (maximized) {
    await page.evaluate(() => window.glassnote.window("maximize"));
    await page.locator(".bottom-metadata").click();
  } else await page.getByRole("button", { name: "进入全屏" }).click();
  await page.waitForFunction(async key => (await window.glassnote.window("state"))[key], mode);
  await delay(550);
  if (!maximized) return checkFullscreenCollapse(page, restoredSize);
  await page.evaluate(() => {
    const player = document.querySelector(".immersive-player");
    const width = innerWidth, height = innerHeight;
    const result = { width, height, frames: 0, jumps: 0, completed: false, travel: 0 };
    const check = () => {
      if (player.isConnected && (innerWidth !== width || innerHeight !== height)) result.jumps++;
    };
    const frame = () => {
      if (!player.isConnected) return window.removeEventListener("resize", check);
      check();
      if (player.classList.contains("is-closing")) {
        result.frames++;
        result.travel = Math.max(result.travel, player.getBoundingClientRect().top / height);
      }
      requestAnimationFrame(frame);
    };
    window.exitStats = result;
    window.addEventListener("resize", check);
    player.addEventListener("animationend", e => {
      if (e.target === player && e.animationName === "player-out") {
        check();
        result.completed = true;
        result.travel = Math.max(result.travel, player.getBoundingClientRect().top / height);
      }
    });
    frame();
  });
  await page.getByRole("button", { name: "收起播放器" }).click();
  await page.locator(".immersive-player").waitFor({ state: "detached" });
  await page.locator(".titlebar").waitFor();
  const result = await page.evaluate(() => window.exitStats);
  console.log(mode, result);
  assert.ok(result.completed && result.frames >= 2 && result.travel >= .999);
  assert.equal(result.jumps, 0);
  const state = await page.evaluate(() => window.glassnote.window("state"));
  assert.equal(state.fullscreen, false);
  assert.equal(state.maximized, maximized);
  return result;
}

async function checkFullscreenCollapse(page, restoredSize) {
  await page.evaluate(() => {
    const player = document.querySelector(".immersive-player");
    const result = window.exitStats = {
      frames: 0, completed: false, dissolve: false, duration: 0,
      firstOpacity: null, lastOpacity: null, decreases: 0, increases: 0,
      fullBleed: true, inert: true, restoredDuringExit: false,
    };
    const sample = () => {
      if (!player.isConnected || !player.classList.contains("is-closing")) return;
      const style = getComputedStyle(player);
      const opacity = Number(style.opacity);
      result.frames++;
      result.dissolve ||= player.classList.contains("is-fullscreen-exit") &&
        style.animationName === "player-fullscreen-out";
      result.duration = parseFloat(style.animationDuration) * 1000;
      result.fullBleed &&= style.zIndex === "25" &&
        [style.top, style.right, style.bottom, style.left].every(value => value === "0px");
      result.inert &&= player.inert && style.pointerEvents === "none";
      result.restoredDuringExit ||= !document.querySelector(".is-fullscreen");
      if (result.firstOpacity === null) result.firstOpacity = opacity;
      if (result.lastOpacity !== null) {
        if (opacity < result.lastOpacity - .001) result.decreases++;
        if (opacity > result.lastOpacity + .005) result.increases++;
      }
      result.lastOpacity = opacity;
    };
    const frame = () => {
      if (!player.isConnected) return;
      sample();
      requestAnimationFrame(frame);
    };
    player.addEventListener("animationstart", event => {
      if (event.target === player && event.animationName === "player-fullscreen-out") sample();
    });
    player.addEventListener("animationend", event => {
      if (event.target === player && event.animationName === "player-fullscreen-out") {
        sample();
        result.completed = true;
      }
    });
    frame();
  });
  await page.getByRole("button", { name: "收起播放器" }).click();
  await page.locator(".immersive-player").waitFor({ state: "detached" });
  await page.waitForFunction(async () => !(await window.glassnote.window("state")).fullscreen &&
    !document.documentElement.classList.contains("is-fullscreen") && !document.querySelector(".app-shell.is-fullscreen"));
  const result = await page.evaluate(() => window.exitStats);
  console.log("fullscreen", result);
  assert.ok(result.dissolve && result.completed && result.frames >= 2, "fullscreen dissolve must finish and detach");
  assert.equal(result.duration, 220, "fullscreen uses the unified 220ms exit");
  assert.ok(result.firstOpacity > .5 && result.lastOpacity <= .02 && result.decreases >= 2,
    "fullscreen opacity must fade through intermediate frames");
  assert.equal(result.increases, 0, "fullscreen dissolve must not flash back to opaque");
  assert.ok(result.fullBleed && result.inert && result.restoredDuringExit,
    "native fullscreen must exit while the full-bleed inert dissolve is still mounted");
  const restored = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(Math.abs(restored.width - restoredSize.width) <= 2 && Math.abs(restored.height - restoredSize.height) <= 2,
    "fullscreen collapse restores the original window size " + JSON.stringify({ restoredSize, restored }));
  const state = await page.evaluate(() => window.glassnote.window("state"));
  assert.equal(state.fullscreen, false);
  assert.equal(state.maximized, false);
  assert.ok(await page.evaluate(() => {
    const dock = document.querySelector(".player-dock");
    return dock && !dock.hidden && !dock.inert && !document.querySelector(".immersive-open, .is-fullscreen-exit");
  }), "desktop dock must be exposed without stale immersive state");
  // A real desktop action catches leftover inert ancestry or an invisible
  // overlay intercepting clicks after the native window has been restored.
  await page.locator(".titlebar").waitFor();
  await page.locator(".toolbar-trailing").getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  return { ...result, restored, desktopInteractive: true };
}

async function main() {
  await fs.mkdir(folder, { recursive: true });
  const metadata = await createNeteaseClient().call("songs", { ids: songs.map(s => s.id) });
  const queue = songs.map(({ id }) => metadata.find(t => t.id === id));
  assert.ok(queue.every(Boolean), "live track metadata");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-stage6-"));
  const report = { tracks: [], idle: {}, errors: [] };
  let app, page;
  try {
    const boot = path.join(profile, "boot.html");
    await fs.writeFile(boot, "<!doctype html><title>Stage 6</title>");
    await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({
      queue, currentIndex: 0, currentId: queue[0].id,
      preferences: { volume: .025, theme: "dark", quality: "standard", materialTheme: "liquid" },
    }));
    await fs.writeFile(path.join(profile, "window.json"), JSON.stringify({ width: 1280, height: 820 }));
    app = await electron.launch({ args: [root], cwd: root, env: {
      ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot,
    } });
    page = await app.firstWindow();
    page.setDefaultTimeout(18000);
    page.on("pageerror", error => report.errors.push(error.message));
    await page.addInitScript(instrument);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      globalThis.main = BrowserWindow.getAllWindows()[0];
      globalThis.frames = { count: 0 };
      ipcMain.on("glassnote:desktop-lyrics:update", (_, data) => {
        globalThis.frames = { count: frames.count + 1, position: data.position, size: data.fontSize,
          words: data.words?.length, progress: data.progress, secondary: !!data.secondary };
      });
    });
    await page.goto(pathToFileURL(path.join(root, "dist/index.html")).href);
    const audible = () => app.evaluate(() => globalThis.main.webContents.isCurrentlyAudible());
    const frames = () => app.evaluate(() => globalThis.frames);
    const activity = () => page.evaluate(() => ({
      ...window.stats, time: audio.currentTime, hidden: document.hidden,
      paints: Number(document.querySelector(".flow-canvas")?.dataset.frame),
    }));
    async function idle(label, ms = 950) {
      await delay(1450);
      const start = await activity();
      await delay(ms);
      const end = await activity();
      const native = await page.evaluate(() => window.glassnote.window("state"));
      const delta = report.idle[label] = {
        seconds: end.time - start.time, documentHidden: end.hidden,
        minimized: native.minimized, visible: native.visible,
      };
      if (label === "minimize") assert.equal(native.minimized, true);
      if (label === "hide") assert.equal(native.visible, false);
      for (const key of ["raf", "draws", "samples", "paints"]) delta[key] = end[key] - start[key];
      console.log(label, delta);
      for (const key of ["raf", "draws", "samples", "paints"]) assert.equal(delta[key], 0, label + " " + key);
      if (label !== "paused") assert.ok(delta.seconds > .6);
    }

    await page.locator(".bottom-metadata strong").filter({ hasText: queue[0].name }).waitFor();
    await page.locator(".bottom-player .play-toggle").click();
    await page.locator(".bottom-metadata").click();
    const player = page.locator(".immersive-player");
    const lens = player.locator(".lyric-bubble");
    const desktop = player.getByRole("button", { name: "桌面歌词", exact: true });
    const play = player.locator(".play-toggle");
    for (const [i, song] of songs.entries()) {
      if (i) await player.getByRole("button", { name: "下一首", exact: true }).click();
      await player.locator("h2").filter({ hasText: queue[i].name }).waitFor();
      await player.locator('.lyrics-scroll[data-lyric-live="true"]').waitFor();
      assert.equal(await player.locator(".lyric-stage-badge").count(), 0);
      await page.waitForFunction(() => !audio.paused && audio.readyState >= 3 && audio.currentTime > 0 &&
        document.querySelector(".big-artwork img")?.naturalWidth > 0);
      await page.mouse.move(8, 300);
      await page.evaluate(time => { window.stats.peak = window.stats.samples = 0; audio.currentTime = time; }, song.seek);
      await page.waitForFunction(time => !audio.seeking && audio.currentTime >= time && window.stats.peak > 0.001 &&
        document.querySelector(".lyric-bubble[data-glass-ready]"), song.seek + 1.75);
      const timed = song.id === 1890402858;
      // Capture the partial word and the settled lens in the same animation frame.
      const snapshot = await page.waitForFunction(() => {
        const line = document.querySelector(".immersive-lyrics .lyric-line.focused");
        const lens = document.querySelector(".lyric-bubble[data-glass-ready]");
        const singing = line?.querySelector(".lyric-unit.singing");
        if (!singing || !lens || lens.style.width) return;
        const rect = document.querySelector(".big-artwork").getBoundingClientRect();
        const text = line.querySelector(".lyric-copy").getBoundingClientRect();
        const bubble = lens.getBoundingClientRect();
        return {
          host: new URL(audio.currentSrc).hostname, time: audio.currentTime, peak: stats.peak, samples: stats.samples,
          square: Math.abs(rect.width - rect.height) < .1,
          aligned: ["left", "top", "width", "height"].every(key => Math.abs(text[key] - bubble[key]) < 1),
          timed: !!line.querySelector(".lyric-word"),
          estimated: !!line.querySelector(".lyric-estimate"),
          partial: parseFloat(singing.style.getPropertyValue("--word-progress")),
          steady: [...line.querySelectorAll(".lyric-unit")].every(w => getComputedStyle(w).transform === "none"),
        };
      });
      const state = await snapshot.jsonValue();
      await snapshot.dispose();
      assert.equal(state.timed, timed);
      assert.equal(state.estimated, !timed);
      assert.ok(state.partial > 0 && state.partial < 100);
      await page.screenshot({ path: path.join(folder, "stage-" + song.id + ".png") });
      const result = { ...song, name: queue[i].name, audible: await audible(), ...state };
      console.log(result);
      report.tracks.push(result);
      assert.ok(result.audible && state.samples > 1 && state.square && state.aligned && state.steady);
    }
    assert.equal((await frames()).count, 0);
    await play.click();
    await page.waitForFunction(() => audio.paused);
    await page.mouse.move(8, 300);
    await idle("paused");
    await play.click();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => document.documentElement.dataset.motion === "reduce");
    await idle("reduced");
    assert.equal(await lens.getAttribute("data-webgl-state"), "reduced-motion");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => document.documentElement.dataset.motion === "full");

    const [overlay] = await Promise.all([app.waitForEvent("window"), desktop.click()]);
    await overlay.waitForFunction(() => document.querySelectorAll("#primary .ink").length >= 2);
    const command = action => overlay.locator('[data-action="' + action + '"]').evaluate(button => button.click());
    await command("font-up");
    await overlay.waitForFunction(() => document.body.style.getPropertyValue("--size") === "30px");
    await command("font-down");
    await overlay.waitForFunction(() => document.body.style.getPropertyValue("--size") === "28px");
    await command("play-pause");
    await page.waitForFunction(() => audio.paused);
    await command("play-pause");
    await page.waitForFunction(() => !audio.paused);
    await command("lock");
    await overlay.locator("body.locked").waitFor();
    assert.deepEqual(await page.evaluate(() => window.glassnote.desktopLyrics.state()), { open: true, locked: true });
    await page.evaluate(() => { audio.currentTime = 111.4; });
    await delay(650);
    await overlay.waitForFunction(() => document.querySelector("#secondary").textContent.length &&
      [...document.querySelectorAll("#primary .ink")].some(node => parseFloat(node.style.getPropertyValue("--progress")) > 0));
    await overlay.screenshot({ path: path.join(folder, "desktop-lyrics.png"), omitBackground: true });
    await player.getByRole("button", { name: "解锁桌面歌词" }).click();
    await overlay.locator("body:not(.locked)").waitFor();
    assert.deepEqual(await page.evaluate(() => window.glassnote.desktopLyrics.state()), { open: true, locked: false });
    const currentFrames = await frames();
    assert.ok(currentFrames.words && currentFrames.size === 28 && currentFrames.secondary);
    for (const mode of ["minimize", "hide"]) {
      await page.evaluate(() => { audio.currentTime = 96.8; });
      await delay(450);
      const before = await frames();
      const original = await overlay.locator("#primary").textContent();
      await app.evaluate((_, method) => globalThis.main[method](), mode);
      try {
        await idle(mode, 1800);
        const after = await frames();
        assert.ok(after.position - before.position > 2 && after.count >= before.count + 5, JSON.stringify({ before, after }));
        assert.notEqual(await overlay.locator("#primary").textContent(), original);
        report.idle[mode].updates = after.count - before.count;
      } finally {
        await app.evaluate(() => { globalThis.main.restore(); globalThis.main.show(); });
        await page.waitForFunction(() => !document.hidden);
      }
    }
    await command("previous");
    await page.waitForFunction(() => audio.currentTime < 3);
    await command("previous");
    await player.locator("h2").filter({ hasText: queue.at(-2).name }).waitFor();
    await page.waitForFunction(() => !audio.paused && audio.readyState >= 3 && audio.currentTime > .1);
    await page.evaluate(t => { audio.currentTime = t; }, songs.at(-2).seek + 1);
    await page.waitForFunction(() => !audio.seeking && document.querySelector(".immersive-lyrics .focused .lyric-estimate.singing"));
    await overlay.waitForFunction(() => {
      const progress = [...document.querySelectorAll("#primary .ink")].map(e => parseFloat(e.style.getPropertyValue("--progress")));
      return progress.includes(100) && progress.some(p => p > 0 && p < 100) && progress.includes(0);
    });
    await command("next");
    await player.locator("h2").filter({ hasText: queue.at(-1).name }).waitFor();
    await page.waitForFunction(() => !audio.paused && audio.currentTime > .1);
    await command("close");
    await page.waitForFunction(async () => !(await window.glassnote.desktopLyrics.state()).open);
    const closed = await frames();
    await delay(900);
    assert.deepEqual(await frames(), closed);
    report.desktop = { ...currentFrames, closedUpdates: 0, lockAndUnlock: true, commands: true };
    report.fullscreen = await checkCollapse(page, false);
    report.maximized = await checkCollapse(page, true);
    await page.evaluate(() => window.glassnote.window("maximize"));
    await page.locator(".toolbar-trailing").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "歌词", exact: true }).click();
    const glass = dialog.getByRole("switch", { name: "液态玻璃歌词" });
    assert.equal(await glass.getAttribute("aria-checked"), "true");
    await glass.click();
    assert.equal(await glass.getAttribute("aria-checked"), "false");
    await dialog.getByRole("button", { name: "增大桌面歌词字号" }).click();
    await dialog.getByRole("button", { name: "重置桌面歌词位置" }).click();
    await page.waitForFunction(async () => {
      const { preferences: p } = await window.glassnote.loadState();
      return p.lyricGlass === false && p.desktopLyricsFontSize === 30 && !p.desktopLyrics && !p.desktopLyricsLocked;
    });
    await page.screenshot({ path: path.join(folder, "lyrics-settings.png") });
    await dialog.getByRole("switch", { name: "显示桌面歌词" }).click();
    await dialog.getByRole("switch", { name: "锁定桌面歌词" }).click();
    await page.waitForFunction(async () => {
      const s = await window.glassnote.desktopLyrics.state();
      return s.open && s.locked;
    });
    await dialog.getByRole("button", { name: "通用", exact: true }).click();
    await dialog.locator("#font-scale-slider").press("End");
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await app.evaluate(() => globalThis.main.setSize(980, 640));
    await page.waitForFunction(() => Math.abs(innerWidth - 980) <= 2);
    // The Windows non-client area can add two CSS pixels at minimum size.
    // Also exercise the exact requested client viewport in this Electron window.
    const nativeSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const sizing = await page.context().newCDPSession(page);
    await sizing.send("Emulation.setDeviceMetricsOverride", {
      width: 980, height: 640, deviceScaleFactor: 0, mobile: false,
    });
    await page.waitForFunction(() => innerWidth === 980 && innerHeight === 640);
    await delay(500);
    report.narrow = await page.evaluate(() => {
      const box = css => document.querySelector(css).getBoundingClientRect();
      const info = box(".bottom-metadata"), tools = box(".bottom-actions");
      const transport = box(".bottom-player .transport"), dock = box(".bottom-player");
      const toolbar = document.querySelector(".content-toolbar");
      return {
        width: innerWidth, height: innerHeight, scale: document.documentElement.dataset.fontScale,
        dockGap: Math.min(info.left - transport.right, tools.left - info.right, dock.right - tools.right),
        overflow: Math.max(document.documentElement.scrollWidth - innerWidth, toolbar.scrollWidth - toolbar.clientWidth),
      };
    });
    report.narrow.nativeSize = nativeSize;
    assert.equal(report.narrow.scale, "130");
    assert.ok(report.narrow.dockGap > 9 && report.narrow.overflow === 0, JSON.stringify(report.narrow));
    const toolbar = page.locator(".toolbar-trailing");
    await toolbar.getByRole("button", { name: "解锁桌面歌词" }).click();
    await toolbar.getByRole("button", { name: "桌面歌词", exact: true }).click();
    await page.waitForFunction(async () => {
      const s = await window.glassnote.desktopLyrics.state();
      return !s.open && !s.locked;
    });
    await sizing.send("Emulation.clearDeviceMetricsOverride");
    await sizing.detach();
    await page.locator(".bottom-metadata").click();
    await player.locator(".lyric-line.focused").waitFor();
    assert.equal(await lens.count(), 0, "disabling glass keeps normal synchronized lyrics");
    await page.keyboard.press("Escape");
    await player.waitFor({ state: "detached" });
    await checkUntrustedStream(app, page, audible);
    assert.equal((await activity()).redirects, 0);
    assert.deepEqual(report.errors, []);
    report.nonCorsAudible = true;
    report.passed = true;
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error("Stage 6 diagnostic", await page.evaluate(() => ({
        title: document.querySelector(".bottom-metadata strong")?.textContent,
        glass: document.querySelector(".lyric-bubble")?.dataset.webglState,
        time: audio.currentTime, cors: audio.crossOrigin, paused: audio.paused, stats,
        error: audio.error?.code, toast: document.querySelector(".toast")?.textContent,
      })).catch(() => null));
      await page.screenshot({ path: path.join(folder, "diagnostic.png"), timeout: 3000 }).catch(() => {});
    }
    throw error;
  } finally {
    await fs.writeFile(path.join(folder, "report.json"), JSON.stringify(report, null, 2));
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
  }
}

// Use a non-silent WAV to verify both a direct opaque stream and an anonymous
// request blocked by Chromium. No real third-party traffic.
async function checkUntrustedStream(app, page, audible) {
  const wav = Buffer.alloc(44 + 16000 * 6);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(Math.round(5000 * Math.sin(i * Math.PI * 220 / 8000)), i);
  // route.fulfill adds CORS headers automatically. Use raw responses here.
  const cdp = await page.context().newCDPSession(page);
  let attempts = 0;
  cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
    // CDP-fulfilled media from a file: page may skip Chromium's CORS checks.
    // Explicitly simulate the failed initial request in the retry case.
    if (request.url.endsWith("/2.wav") && ++attempts === 1)
      return cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByResponse" });
    return cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "audio/wav" }],
      body: wav.toString("base64"),
    });
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://media.invalid/*" }] });
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("glassnote:api");
    let requests = 0;
    ipcMain.handle("glassnote:api", (_, action) => {
      if (action === "stream") return { url: "https://media.invalid/" + (++requests) + ".wav", allowAudioCapture: requests === 2 };
      return [];
    });
  });
  for (const n of [1, 2]) {
    await page.locator(".bottom-player").getByRole("button", { name: "下一首", exact: true }).click();
    await page.waitForFunction(n => audio.currentSrc.endsWith("/" + n + ".wav") && !audio.paused &&
      !audio.error && audio.currentTime > .7 && audio.crossOrigin === null, n);
    assert.ok(await audible(), "non-CORS media must reach Electron's native audio output");
  }
  await cdp.detach();
  assert.ok(attempts >= 2, "blocked request retried as plain media");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
