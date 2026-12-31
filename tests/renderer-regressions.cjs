"use strict";
// Real Electron renderer regressions with deterministic IPC responses and silent
// local media. The app, preload, local audio protocol, React UI, and persistence
// are production code; only API responses are substituted inside this test run.
// Run after npm run build: node tests/renderer-regressions.cjs
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const { checkFullscreen, checkWindowCorners } = require("./window-geometry.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { localUrl } = require("../main/shell-utils.cjs");

async function silentWav(file, seconds = 120) {
  const sampleRate = 8000;
  const dataLength = seconds * sampleRate * 2;
  const wav = Buffer.alloc(44 + dataLength);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataLength, 40);
  await fs.writeFile(file, wav);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  await fs.access(path.join(root, "dist", "index.html"));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-renderer-regression-"));
  const fileA = path.join(profile, "Fixture Artist - Local A.wav");
  const fileB = path.join(profile, "Fixture Artist - Local B.wav");
  await Promise.all([silentWav(fileA), silentWav(fileB)]);
  const a = { id: "fixture-a", name: "Local A", artist: "Fixture Artist", album: "Regression fixtures", artwork: "", duration: 120, localPath: fileA, url: localUrl(fileA) };
  const b = { id: "fixture-b", name: "Local B", artist: "Fixture Artist", album: "Regression fixtures", artwork: "", duration: 120, localPath: fileB, url: localUrl(fileB) };
  const failed = { id: 990001, name: "Unavailable Source", artist: "Fixture Artist", album: "Regression fixtures", artwork: "", duration: 120 };
  const pending = { ...failed, id: 990002, name: "Pending Source" };
  const pendingLyrics = { ...failed, id: 990003, name: "Pending Lyrics" };
  const preview = {
    ...failed, id: 990004, name: "Preview Offset", duration: 240,
    artist: "Lead / Guest", artistId: 41,
    artists: [{ name: "Lead", id: 41 }, { name: "Guest", id: 42 }],
  };
  const state = { preferences: { theme: "light", volume: 0, quality: "standard", lyricTranslation: true, lyricRomanization: false, reduceMotion: true, closeToTray: false }, local: [a, b], queue: [a, b, a], currentId: a.id, currentIndex: 2, position: 7, liked: [], recent: [] };
  await fs.writeFile(path.join(profile, "state.json"), JSON.stringify(state));
  const passed = [];
  let app;
  try {
    app = await electron.launch({ args: [root], cwd: root, env: { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile }, timeout: 30000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.__regressionAudio = [];
      window.Audio = new Proxy(NativeAudio, { construct(target, args, newTarget) { const audio = Reflect.construct(target, args, newTarget); const load = audio.load.bind(audio); audio.__regressionLoads = 0; audio.__regressionTimeupdates = 0; audio.load = (...values) => { audio.__regressionLoads++; return load(...values); }; audio.addEventListener("timeupdate", () => audio.__regressionTimeupdates++); window.__regressionAudio.push(audio); return audio; } });
    });
    await app.evaluate(({ ipcMain }, fixtures) => {
      const control = { streamCalls: {}, pendingStreamResolve: null, pendingLyricsResolve: null, pendingSearchResolve: null, lyricCalls: 0, libraryCalls: 0, moreCalls: 0, profile: null };
      globalThis.__rendererRegression = control;
      ipcMain.removeHandler("glassnote:api");
      ipcMain.handle("glassnote:api", async (_event, action, args = {}) => {
        if (action === "home" || action === "discover") return { playlists: [], tracks: fixtures.tracks };
        if (action === "profile") return control.profile;
        if (action === "library") { control.libraryCalls++; return [{ id: 333, name: "喜欢的现场录音" }]; }
        if (action === "likes") return [fixtures.preview.id];
        if (action === "songs") {
          await control.likesReady;
          return [fixtures.preview];
        }
        if (action === "playlist") {
          const total = 601;
          const tracks = Array.from({ length: Math.min(args.limit, total - args.offset) },
            (_, i) => ({ ...fixtures.preview, id: 8000 + args.offset + i, name: "Song " + (1 + args.offset + i) }));
          return { playlist: { id: 333, name: "喜欢的现场录音", trackCount: total }, tracks, total };
        }
        if (action === "search") {
          if (args.keywords === "Alpha" && args.offset > 0) { control.moreCalls++; return new Promise(resolve => { control.pendingSearchResolve = resolve; }); }
          if (args.keywords === "Alpha") return { playlists: [], tracks: [fixtures.a], total: 2 };
          if (args.keywords === "Beta") return { playlists: [], tracks: [fixtures.b], total: 1 };
          if (args.keywords === "Preview") return { playlists: [], tracks: [fixtures.preview], total: 1 };
          return { playlists: [], tracks: fixtures.tracks, total: fixtures.tracks.length };
        }
        if (action === "daily") return [fixtures.a, fixtures.b];
        if (action === "artist") {
          const artist = fixtures.preview.artists.find(a => a.id === args.id);
          if (!artist) throw new Error("Unexpected artist ID " + args.id);
          return { playlist: { ...artist, artwork: "" }, tracks: [fixtures.preview] };
        }
        if (action === "lyrics") {
          if (args.id === 990003) { control.lyricCalls++; return new Promise(resolve => { control.pendingLyricsResolve = resolve; }); }
          if (args.id === 990004) return [{ time: 30, text: "Outside before preview" }, { time: 65, text: "Inside preview", words: [{ start: 65, duration: 2, text: "Inside " }, { start: 67, duration: 3, text: "preview" }], translation: "试听片段内的同步翻译" }, { time: 75, text: "交差点の真ん中 急ぐ人に紛れて 僕だけがあてもなく漂うみたいだ", translation: "置身十字路口正中央，混入熙来攘往的人群" }, { time: 190, text: "Outside after preview" }];
          return [];
        }
        if (action === "stream") {
          control.streamCalls[args.id] = (control.streamCalls[args.id] || 0) + 1;
          if (args.id === 990001) throw new Error("Fixture: unavailable playback source");
          if (args.id === 990002) return new Promise(resolve => { control.pendingStreamResolve = resolve; });
          if (args.id === 990004) return { url: fixtures.a.url, quality: "Fixture WAV", trial: true, duration: 120, startOffset: 60 };
          return { url: fixtures.a.url, quality: "Fixture WAV", duration: 120 };
        }
        throw new Error(`Unexpected regression API action: ${action}`);
      });
    }, { tracks: [a, failed, pending, b, pendingLyrics], a, b, preview });
    await page.reload();
    await page.waitForFunction(() => !!window.glassnote && window.__regressionAudio?.length > 0 && document.querySelector(".bottom-metadata strong")?.textContent === "Local A");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light" && document.documentElement.dataset.motion === "reduce");
    assert.equal((await page.evaluate(() => window.glassnote.loadState())).currentIndex, 2);
    assert.equal(await page.evaluate(() => window.glassnote.version), require("../package.json").version);
    passed.push("saved currentIndex, position, theme and reduced motion restored");
    const smallText = () => page.locator(".app-shell").evaluate(node =>
      getComputedStyle(node).getPropertyValue("--muted").trim());
    assert.equal(await smallText(), "#626c7d");

    const getBounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
    const initialBounds = await getBounds();
    const toggleSize = () => page.getByRole("button", { name: "最大化或还原" }).click();
    await checkWindowCorners(app, page, ".sidebar");
    await toggleSize();
    await page.locator(".app-shell:not([data-windowed])").waitFor();
    await checkWindowCorners(app, page, null);
    await page.evaluate(() => window.glassnote.window("fullscreen", true));
    await checkFullscreen(app, page, true);
    assert.equal((await page.evaluate(() => window.glassnote.window("fullscreen", false))).maximized, true);
    await toggleSize();
    await page.locator(".app-shell[data-windowed]").waitFor();
    assert.deepEqual(await getBounds(), initialBounds, "fullscreen must not overwrite the normal restore rectangle");
    passed.push("maximized → fullscreen → maximized → restored preserves window geometry");

    const resizer = page.locator(".sidebar-resizer");
    await resizer.waitFor();
    assert.equal(await resizer.getAttribute("aria-valuenow"), "213");
    const resizeBox = await resizer.boundingBox();
    await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + 30);
    await page.mouse.down();
    await page.mouse.move(resizeBox.x + resizeBox.width / 2 + 64, resizeBox.y + 30, { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuenow") === "277");
    await resizer.focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuenow") === "309");
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuenow") === "184");
    await page.keyboard.press("End");
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuenow") === "420");
    await resizer.dblclick();
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuenow") === "213");
    await page.waitForFunction(async () => (await window.glassnote.loadState()).preferences.sidebarWidth === 213);
    await page.reload();
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuenow") === "213");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 650));
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuemax") === "380" && document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuenow") === "213");
    assert.ok((await page.locator(".main-region").boundingBox()).width >= 500, "narrow-window width clamp preserves a usable content pane");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820));
    await page.waitForFunction(() => document.querySelector(".sidebar-resizer")?.getAttribute("aria-valuemax") === "420");
    passed.push("sidebar resizing supports pointer drag, keyboard limits, double-click reset, persistence, and narrow-window clamping");

    await page.locator(".bottom-metadata").click();
    const immersivePlayer = page.locator(".immersive-player");
    await immersivePlayer.waitFor();
    assert.equal(await immersivePlayer.locator(".immersive-metadata p").textContent(), a.artist);
    assert.equal(await immersivePlayer.locator(".immersive-metadata p button").count(), 0, "local credits without artist IDs are plain text");
    const immersiveProgress = await immersivePlayer.locator(".seek-container.large > input").evaluate(element => {
      const style = getComputedStyle(element);
      return { background: style.backgroundImage, accent: style.getPropertyValue("--cover-accent").trim() };
    });
    assert.match(immersiveProgress.accent, /^rgb\(/);
    assert.ok(immersiveProgress.background.includes(immersiveProgress.accent), "immersive progress follows the artwork accent");
    const fullscreenButton = immersivePlayer.locator(".immersive-chrome > div:last-child > button.icon-button").last();
    assert.equal(await fullscreenButton.getAttribute("aria-label"), "进入全屏");
    await fullscreenButton.click();
    await page.waitForFunction(() => document.querySelector(".app-shell")?.classList.contains("is-fullscreen"));
    assert.equal(await fullscreenButton.getAttribute("aria-label"), "退出全屏");
    assert.equal(await page.locator(".titlebar").evaluate(element => getComputedStyle(element).display), "none");
    assert.equal(await immersivePlayer.evaluate(element => element.getBoundingClientRect().top), 0, "immersive view expands into the native fullscreen top edge");
    await checkFullscreen(app, page, true);
    await fullscreenButton.click();
    await page.waitForFunction(() => !document.querySelector(".app-shell")?.classList.contains("is-fullscreen"));
    assert.equal(await fullscreenButton.getAttribute("aria-label"), "进入全屏");
    assert.notEqual(await page.locator(".titlebar").evaluate(element => getComputedStyle(element).display), "none");
    await checkFullscreen(app, page, false);
    await immersivePlayer.locator(".immersive-chrome").getByRole("button", { name: "收起播放器", exact: true }).click();
    await immersivePlayer.waitFor({ state: "detached" });
    passed.push("immersive fullscreen control enters/exits native fullscreen and hides/restores the custom titlebar");

    const media = async () => page.evaluate(() => { const audio = window.__regressionAudio[0]; return { paused: audio.paused, src: audio.getAttribute("src"), time: audio.currentTime, duration: audio.duration, error: audio.error?.code || null, loads: audio.__regressionLoads, timeupdates: audio.__regressionTimeupdates }; });
    const sendMedia = async action => app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send("glassnote:media-key", value), action);
    const waitPlaying = async expected => page.waitForFunction(src => { const audio = window.__regressionAudio[0]; return audio && !audio.paused && !audio.error && audio.src === src && audio.currentTime > 0; }, expected);
    const waitPaused = async () => page.waitForFunction(() => window.__regressionAudio[0]?.paused && document.querySelector(".bottom-player .play-toggle")?.getAttribute("aria-label") === "播放");
    const queueIndex = async expected => page.waitForFunction(index => Array.from(document.querySelectorAll(".queue-row")).findIndex(row => row.classList.contains("is-current")) === index, expected);
    const title = async expected => page.waitForFunction(value => document.querySelector(".bottom-metadata strong")?.textContent === value, expected);
    const playHomeTrack = async track => page.getByRole("button", { name: `播放 ${track.name}`, exact: true }).click();

    await page.getByRole("button", { name: "播放队列", exact: true }).click();
    await queueIndex(2);
    await sendMedia("play");
    await waitPlaying(a.url);
    assert.ok((await media()).time >= 7, "resume starts at the persisted position");
    await page.getByRole("button", { name: "下一首", exact: true }).click();
    await queueIndex(0);
    await waitPlaying(a.url);
    await page.getByRole("button", { name: "下一首", exact: true }).click();
    await queueIndex(1);
    await title(b.name);
    await waitPlaying(b.url);
    await page.waitForFunction(async () => (await window.glassnote.loadState()).currentIndex === 1);
    passed.push("duplicate [A, B, A] queue resumes index 2 then advances 0, 1");

    await sendMedia("pause");
    await waitPaused();
    await sendMedia("pause");
    await page.waitForTimeout(180);
    assert.equal((await media()).paused, true);
    await sendMedia("play");
    await waitPlaying(b.url);
    const priorTime = (await media()).time;
    await sendMedia("play");
    await page.waitForTimeout(120);
    assert.equal((await media()).paused, false);
    assert.ok((await media()).time >= priorTime);
    passed.push("native play and pause media commands are idempotent");

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    try {
      await page.evaluate(() => {
        const audio = window.__regressionAudio[0];
        audio.currentTime = audio.duration - .45;
      });
      // rAF is suspended in the tray. Observe the media element directly.
      await page.waitForFunction(url => {
        const audio = window.__regressionAudio[0];
        return audio.src === url && audio.currentTime > .25 && !audio.paused;
      }, a.url, { polling: 150 });
    } finally {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    }
    await queueIndex(2);
    await title(a.name);
    await page.getByRole("button", { name: "上一首", exact: true }).click();
    await queueIndex(1);
    await waitPlaying(b.url);
    passed.push("a natural song end advances in the tray and restores the correct duplicate queue entry");

    await page.getByRole("button", { name: "关闭队列", exact: true }).click();
    await playHomeTrack(failed);
    await title(failed.name);
    await page.getByRole("status").filter({ hasText: "Fixture: unavailable playback source" }).waitFor();
    await waitPaused();
    let observed = await media();
    assert.equal(observed.src, null, "failed stream cannot retain Local B's source");
    assert.equal(observed.paused, true);
    await page.locator(".bottom-player .play-toggle").click();
    await page.waitForFunction(() => window.__regressionAudio[0]?.paused);
    await app.evaluate(async () => { for (let i = 0; i < 30 && (globalThis.__rendererRegression.streamCalls[990001] || 0) < 2; i++) await new Promise(resolve => setTimeout(resolve, 20)); if (globalThis.__rendererRegression.streamCalls[990001] !== 2) throw new Error("Play must retry the failed current track"); });
    assert.equal((await media()).src, null);
    passed.push("failed track switch clears old audio and play retries current song");

    await playHomeTrack(a);
    await waitPlaying(a.url);
    await playHomeTrack(pending);
    await title(pending.name);
    await app.evaluate(async () => { for (let i = 0; i < 30 && !globalThis.__rendererRegression.pendingStreamResolve; i++) await new Promise(resolve => setTimeout(resolve, 20)); if (!globalThis.__rendererRegression.pendingStreamResolve) throw new Error("Stream request was not pending"); });
    observed = await media();
    assert.equal(observed.src, null, "pending switch must stop old audio immediately");
    assert.equal(observed.paused, true);
    await sendMedia("pause");
    await app.evaluate((_electron, url) => { globalThis.__rendererRegression.pendingStreamResolve({ url, quality: "Fixture WAV", duration: 120 }); globalThis.__rendererRegression.pendingStreamResolve = null; }, a.url);
    await page.waitForTimeout(220);
    observed = await media();
    assert.equal(observed.src, null, "late resolution must not undo explicit pause");
    assert.equal(observed.paused, true);
    passed.push("pending switch stops old audio and late response respects pause");

    const pendingCalls = await app.evaluate(() => globalThis.__rendererRegression.streamCalls[990002]);
    await playHomeTrack(pending);
    await app.evaluate(async () => { for (let i = 0; i < 30 && !globalThis.__rendererRegression.pendingStreamResolve; i++) await new Promise(resolve => setTimeout(resolve, 20)); if (!globalThis.__rendererRegression.pendingStreamResolve) throw new Error("Second stream request was not pending"); });
    assert.equal(await page.locator(".bottom-player .play-toggle").getAttribute("aria-label"), "暂停", "buffering offers pause so the user can cancel");
    await page.locator(".bottom-player .play-toggle").click();
    await waitPaused();
    assert.equal(await app.evaluate(() => globalThis.__rendererRegression.streamCalls[990002]), pendingCalls + 1, "cancel must not start another stream request");
    await app.evaluate((_electron, url) => { globalThis.__rendererRegression.pendingStreamResolve({ url, quality: "Fixture WAV", duration: 120 }); globalThis.__rendererRegression.pendingStreamResolve = null; }, a.url);
    await page.waitForTimeout(220);
    observed = await media();
    assert.equal(observed.src, null, "a stream cancelled through the UI must not replace the audio source when it resolves");
    assert.equal(observed.paused, true);
    await page.locator(".bottom-player .play-toggle").click();
    await app.evaluate(async () => { for (let i = 0; i < 30 && !globalThis.__rendererRegression.pendingStreamResolve; i++) await new Promise(resolve => setTimeout(resolve, 20)); if (!globalThis.__rendererRegression.pendingStreamResolve) throw new Error("Cancelled track could not be retried"); });
    await app.evaluate((_electron, url) => { globalThis.__rendererRegression.pendingStreamResolve({ url, quality: "Fixture WAV", duration: 120 }); globalThis.__rendererRegression.pendingStreamResolve = null; }, b.url);
    await waitPlaying(b.url);
    await title(pending.name);
    passed.push("buffering play-toggle cancels the request and permits an explicit retry");

    await playHomeTrack(pendingLyrics);
    await waitPlaying(a.url);
    await page.getByRole("button", { name: "歌词侧栏", exact: true }).click();
    await page.locator(".inspector").getByText("正在加载歌词", { exact: true }).waitFor();
    await playHomeTrack(b);
    await title(b.name);
    await waitPlaying(b.url);
    await page.locator(".inspector").getByRole("heading", { name: "本地音乐", exact: true }).waitFor();
    assert.equal(await page.locator(".inspector").getByText("正在加载歌词", { exact: true }).count(), 0);
    await app.evaluate(() => { globalThis.__rendererRegression.pendingLyricsResolve([{ time: 0, text: "Stale remote lyric" }]); globalThis.__rendererRegression.pendingLyricsResolve = null; });
    await page.waitForTimeout(150);
    assert.equal(await page.locator(".inspector").getByText("Stale remote lyric", { exact: true }).count(), 0);
    passed.push("online-to-local switch cancels lyric loading and ignores late lyrics");

    await sendMedia("pause");
    await waitPaused();
    await page.getByRole("button", { name: "关闭歌词", exact: true }).click();
    await page.reload();
    await title(b.name);
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light" && document.documentElement.dataset.motion === "reduce");
    await page.getByRole("button", { name: "播放队列", exact: true }).click();
    await queueIndex(3);
    assert.equal((await media()).paused, true, "restoration does not autoplay");
    passed.push("saved current song/index and preferences survive renderer restart without autoplay");

    await app.evaluate(() => {
      const control = globalThis.__rendererRegression;
      control.likesReady = new Promise(resolve => { control.releaseLikes = resolve; });
      control.profile = { userId: 12345, nickname: "Fixture User", avatarUrl: "" };
    });
    await page.reload();
    await page.locator(".account-button strong").filter({ hasText: "Fixture User" }).waitFor();
    await page.locator(".sidebar-library").getByRole("button", { name: "我的歌单", exact: true }).click();
    await page.locator('.media-card[title="喜欢的现场录音"]').waitFor();
    await app.evaluate(() => globalThis.__rendererRegression.releaseLikes());
    await page.getByRole("button", { name: "返回", exact: true }).click();
    passed.push("playlists are usable while favorites metadata is still loading");
    await page.locator(".quick-card.daily").click();
    await page.getByRole("heading", { name: "每日推荐", exact: true }).waitFor();
    await page.locator(".sidebar-library").getByRole("button", { name: "本地音乐", exact: true }).click();
    await page.getByRole("heading", { name: "本地音乐", exact: true }).waitFor();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await page.getByRole("heading", { name: "每日推荐", exact: true }).waitFor();
    assert.equal(await page.locator(".track-row").count(), 2);
    await page.getByRole("button", { name: "前进", exact: true }).click();
    await page.getByRole("heading", { name: "本地音乐", exact: true }).waitFor();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await page.getByRole("heading", { name: "每日推荐", exact: true }).waitFor();
    assert.equal(await page.locator(".track-row").count(), 2);
    passed.push("daily recommendation detail survives back and forward navigation");

    const libraryCalls = await app.evaluate(() => globalThis.__rendererRegression.libraryCalls);
    await page.keyboard.press("Control+k");
    const searchInput = page.getByRole("textbox", { name: "搜索网易云音乐", exact: true });
    await searchInput.fill("Alpha");
    await searchInput.press("Enter");
    await page.locator(".track-row").filter({ hasText: "Local A" }).waitFor();
    await page.getByRole("button", { name: "显示更多", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".load-more")?.disabled === true);
    await app.evaluate(() => { if (globalThis.__rendererRegression.moreCalls !== 1) throw new Error("Only one pagination request is permitted while pending"); });
    await searchInput.fill("Beta");
    await searchInput.press("Enter");
    await page.locator(".track-row").filter({ hasText: "Local B" }).waitFor();
    await app.evaluate((_electron, track) => { globalThis.__rendererRegression.pendingSearchResolve({ tracks: [track], playlists: [], total: 2 }); globalThis.__rendererRegression.pendingSearchResolve = null; }, failed);
    await page.waitForTimeout(150);
    assert.equal(await page.locator(".track-row").count(), 1);
    assert.equal(await page.locator(".track-row").filter({ hasText: "Unavailable Source" }).count(), 0);
    assert.equal(await app.evaluate(() => globalThis.__rendererRegression.libraryCalls), libraryCalls, "search must not refetch and overwrite the music library");
    passed.push("search pagination locks, rejects stale query responses, and preserves library state");

    await page.locator(".sidebar .nav-item").filter({ hasText: "首页" }).first().click();
    await page.getByRole("heading", { name: "首页", exact: true }).waitFor();
    // Build a two-track queue through the actual home and queue UI. No player
    // internals are mutated, so source changes, indexes and autoplay are tested
    // together through the production remove/play handlers.
    const queuePair = async (index = 0, playing = true) => {
      // The row play icon toggles an already-current song. Double-clicking
      // its metadata explicitly starts this list and also resets its queue.
      await page.locator(".track-row").filter({ hasText: a.name }).first().locator(".track-main").dblclick();
      await waitPlaying(a.url);
      if (!(await page.getByRole("button", { name: "关闭队列", exact: true }).count())) await page.getByRole("button", { name: "播放队列", exact: true }).click();
      for (const track of [pendingLyrics, pending, failed]) await page.getByRole("button", { name: `移除 ${track.name}`, exact: true }).click();
      assert.equal(await page.locator(".queue-row").count(), 2);
      await queueIndex(0);
      if (index === 1) {
        await page.locator(".queue-row").nth(1).locator(".queue-track").click();
        await title(b.name);
        await waitPlaying(b.url);
        await queueIndex(1);
      }
      if (!playing) { await sendMedia("pause"); await waitPaused(); }
    };
    const removeQueueRow = async index => {
      const row = page.locator(".queue-row").nth(index);
      await row.hover();
      await row.locator(".queue-remove").click();
    };

    await queuePair(1);
    await page.getByRole("slider", { name: "播放进度", exact: true }).press("PageUp");
    await page.waitForFunction(() => window.__regressionAudio[0].currentTime > 10);
    const beforeEarlierRemoval = await media();
    await removeQueueRow(0);
    await title(b.name);
    await queueIndex(0);
    observed = await media();
    assert.equal(observed.src, beforeEarlierRemoval.src);
    assert.equal(observed.loads, beforeEarlierRemoval.loads, "removing an earlier entry does not reload the current audio");
    assert.ok(observed.time >= beforeEarlierRemoval.time, "removing an earlier entry does not reset playback position");
    assert.equal(observed.paused, false);
    passed.push("removing an earlier queue entry preserves current source and playback position");

    await queuePair();
    await removeQueueRow(0);
    await title(b.name);
    await queueIndex(0);
    await waitPlaying(b.url);
    assert.equal(await page.locator(".queue-row").count(), 1);
    passed.push("removing the playing current entry immediately plays the next song");

    await removeQueueRow(0);
    await title("GlassNote");
    await page.getByRole("heading", { name: "队列空空的", exact: true }).waitFor();
    observed = await media();
    assert.equal(observed.src, null, "removing the final entry clears the actual audio source");
    assert.equal(observed.paused, true);
    assert.equal(await page.locator(".bottom-player .play-toggle").isDisabled(), true);
    await page.waitForFunction(async () => { const saved = await window.glassnote.loadState(); return saved.queue.length === 0 && saved.currentIndex === -1 && saved.currentId == null; });
    passed.push("removing the final queue entry clears audio, current song and saved selection");

    await queuePair(0, false);
    await removeQueueRow(0);
    await title(b.name);
    await queueIndex(0);
    await waitPaused();
    observed = await media();
    assert.ok(observed.src === null || observed.src === b.url, "a paused replacement cannot keep the deleted song's source");
    await page.locator(".bottom-player .play-toggle").click();
    await waitPlaying(b.url);
    passed.push("removing a paused current entry selects the next song paused and resumes it correctly");

    await queuePair(1);
    await removeQueueRow(1);
    await title(a.name);
    await queueIndex(0);
    await waitPlaying(a.url);
    passed.push("removing the playing last entry selects and plays the previous song");

    await queuePair(1, false);
    await removeQueueRow(1);
    await title(a.name);
    await queueIndex(0);
    await waitPaused();
    assert.ok((await media()).src === null || (await media()).src === a.url, "a paused previous-song fallback cannot keep the deleted last song's source");
    passed.push("removing the paused last entry selects the previous song without autoplay");

    await page.keyboard.press("Control+k");
    await searchInput.fill("Preview");
    await searchInput.press("Enter");
    await page.getByRole("button", { name: `播放 ${preview.name}`, exact: true }).click();
    await title(preview.name);
    await waitPlaying(a.url);
    await page.locator(".bottom-player .trial-badge").filter({ hasText: "试听" }).waitFor();
    await page.getByRole("button", { name: "歌词侧栏", exact: true }).click();
    const previewLyrics = page.locator(".inspector");
    await previewLyrics.locator('.lyric-line[data-line="0"].focused').waitFor();
    assert.ok((await media()).time < 4.8, "the lyric clock already selects the 30-second line when preview audio starts at zero");
    await previewLyrics.locator('.lyric-line[data-line="1"]').click();
    await page.waitForFunction(() => { const audio = window.__regressionAudio[0]; return audio.currentTime >= 4.9 && audio.currentTime < 6; });
    await previewLyrics.locator('.lyric-line[data-line="1"].focused').waitFor();
    await sendMedia("pause");
    await waitPaused();
    const previewPosition = (await media()).time;
    assert.ok(previewPosition >= 4.9 && previewPosition < 6, "the 65-second lyric maps to five seconds in a preview starting at 60");
    const wordSamples = await previewLyrics.evaluate(async root => {
      const audio = window.__regressionAudio[0];
      const results = [];
      for (const time of [6, 8.5, 5]) {
        audio.currentTime = time;
        audio.dispatchEvent(new Event("timeupdate"));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        results.push([...root.querySelectorAll(".focused .lyric-word")].map(word => [
          Math.round(parseFloat(word.style.getPropertyValue("--word-progress"))), word.classList.contains("singing"),
        ]));
      }
      return results;
    });
    assert.deepEqual(wordSamples, [[[50, true], [0, false]], [[100, false], [50, true]], [[0, false], [0, false]]]);
    passed.push("paused timed words seek in both directions and clear the previous highlight");
    for (const line of ["Outside before preview", "Outside after preview"]) {
      await previewLyrics.getByRole("button", { name: line, exact: true }).click();
      await page.getByRole("status").filter({ hasText: "当前试听片段不包含这句歌词。" }).waitFor();
      observed = await media();
      assert.ok(Math.abs(observed.time - 5) < 0.05, `${line} must not seek outside the actual preview`);
      assert.equal(observed.paused, true);
      await page.getByRole("button", { name: "关闭提示", exact: true }).click();
    }
    passed.push("preview lyrics apply the 60-second offset, seek inside media bounds and reject unavailable lines");

    const dockProgress = await page.locator(".bottom-player > .seek-container > input").evaluate(element => ({ background: getComputedStyle(element).backgroundImage, accent: getComputedStyle(element).getPropertyValue("--accent").trim() }));
    assert.ok(dockProgress.background.includes("rgb(231, 44, 70)"), "the light-theme dock progress uses the NetEase red accent");
    await page.getByRole("button", { name: "关闭歌词", exact: true }).click();
    await page.evaluate(() => window.glassnote.window("mini"));
    await page.locator(".app-shell.mini-window").waitFor();
    await page.locator(".mini-lyric-original").filter({ hasText: "Inside preview" }).waitFor();
    assert.equal(await smallText(), "#626c7d");
    passed.push("light mode keeps the same small-text contrast in the main and mini windows");
    await checkWindowCorners(app, page, ".mini-window .bottom-player");
    assert.equal(await page.locator(".mini-lyric-secondary").textContent(), "试听片段内的同步翻译");
    assert.equal((await media()).paused, true, "opening mini lyrics keeps playback paused");
    await page.evaluate(() => { const audio = window.__regressionAudio[0]; audio.currentTime = 6; audio.dispatchEvent(new Event("timeupdate")); });
    await page.waitForFunction(() => parseFloat(document.querySelector(".mini-lyrics .lyric-word.singing")?.style.getPropertyValue("--word-progress")) === 50);
    await page.evaluate(() => { const audio = window.__regressionAudio[0]; audio.currentTime = 16; audio.dispatchEvent(new Event("timeupdate")); });
    await page.waitForFunction(() => document.querySelector(".mini-lyrics")?.dataset.activeLine === "2");
    await page.locator(".mini-lyric-original .lyric-estimate.singing").waitFor({ state: "attached" });
    const miniScale = await page.evaluate(() => { const original = document.documentElement.style.getPropertyValue("--type-scale"); document.documentElement.style.setProperty("--type-scale", "1.3"); return original; });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(420, 150));
    // Windows can round the native minimum height up by two CSS pixels at
    // 150% display scale. Accept that native rounding, not a larger layout.
    await page.waitForFunction(() => innerWidth === 420 && innerHeight >= 150 && innerHeight <= 154);
    const miniLayout = await page.evaluate(() => {
      const bounds = selector => { const rect = document.querySelector(selector).getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }; };
      const original = document.querySelector(".mini-lyric-original");
      return { metadata: bounds(".bottom-metadata"), lyrics: bounds(".mini-lyrics"), transport: bounds(".bottom-player > .transport"), progress: bounds(".bottom-player > .seek-container"), clipped: original.scrollWidth > original.clientWidth, ellipsis: getComputedStyle(original).textOverflow };
    });
    assert.ok(miniLayout.metadata.right <= miniLayout.lyrics.left, "mini lyrics stay in their own column");
    assert.ok(miniLayout.lyrics.bottom <= miniLayout.transport.top, "mini lyrics do not collide with transport at the minimum size and 130% text scale");
    assert.ok(miniLayout.transport.bottom <= miniLayout.progress.top, "transport stays above the progress bar");
    assert.equal(miniLayout.clipped, true, "the long Japanese lyric exceeds its column");
    assert.equal(miniLayout.ellipsis, "ellipsis", "long lyric text is ellipsized instead of extending across controls");
    await page.evaluate(scale => { document.documentElement.style.setProperty("--type-scale", scale); const audio = window.__regressionAudio[0]; audio.currentTime = 5; audio.dispatchEvent(new Event("timeupdate")); }, miniScale);
    await page.waitForFunction(() => document.querySelector(".mini-lyrics")?.dataset.activeLine === "1");
    assert.equal(await page.locator(".mini-lyrics .lyric-unit:not(.upcoming)").count(), 0);
    await page.keyboard.press("Control+,");
    await page.locator(".settings-modal").waitFor();
    assert.equal(await page.locator(".app-shell.mini-window").count(), 0);
    assert.ok(await page.evaluate(() => innerWidth >= 980));
    await page.locator(".settings-sidebar button").filter({ hasText: "歌词" }).click();
    const appearance = page.getByRole("group", { name: "桌面歌词外观" });
    await appearance.getByRole("button", { name: "跟随应用" }).click();
    await page.waitForFunction(async () => (await window.glassnote.loadState()).preferences.desktopLyricsTheme === "follow");
    await page.keyboard.press("Escape");
    await page.locator(".settings-modal").waitFor({ state: "detached" });
    passed.push("Ctrl+, restores the main window before showing settings and desktop lyrics appearance persists");
    assert.equal(await page.locator(".mini-lyrics").count(), 0, "the mini timeline unmounts after returning to the main window");
    passed.push("red playback progress and mini lyrics preserve preview offset, translation, word progress, paused seeking and minimum-size layout");

    await sendMedia("play");
    await waitPlaying(a.url);
    await page.getByRole("button", { name: "歌词侧栏", exact: true }).click();
    await page.locator(".inspector .lyrics-wrap").waitFor();
    await page.locator(".bottom-metadata").click();
    await page.getByTestId("immersive-player").waitFor();
    assert.equal(await page.locator(".desktop-body").evaluate(node => node.inert), true);
    assert.equal(await page.locator(".inspector .lyrics-wrap").count(), 0);
    await immersivePlayer.getByRole("button", { name: "专注歌词", exact: true }).click();
    await page.keyboard.press("Control+,");
    await page.locator(".settings-modal").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".settings-modal").waitFor({ state: "detached" });
    await page.locator(".immersive-player.stage-focus").waitFor();
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true })));
    assert.equal(await page.locator(".immersive-player.stage-focus").count(), 1);
    await page.keyboard.press("Escape");
    await page.locator(".immersive-player.stage-focus").waitFor({ state: "detached" });
    passed.push("the covered inspector suspends its timeline and Escape reaches settings before focused lyrics");
    await immersivePlayer.getByRole("slider", {name: "音量", exact: true}).focus();
    await page.keyboard.press("Control+,");
    const settingsDialog = page.getByRole("dialog", { name: "设置", exact: true });
    await settingsDialog.waitFor();
    const darkTheme = settingsDialog.getByRole("button", { name: "深色", exact: true });
    await darkTheme.focus();
    const themeUpdates = (await media()).timeupdates;
    await page.waitForFunction(count => window.__regressionAudio[0].__regressionTimeupdates >= count + 2, themeUpdates);
    assert.equal(await darkTheme.evaluate(element => document.activeElement === element), true, "playback timeupdates must not reset settings focus");
    const motionSwitch = settingsDialog.getByRole("switch", { name: "减少动态效果", exact: true });
    await motionSwitch.focus();
    const switchUpdates = (await media()).timeupdates;
    await page.waitForFunction(count => window.__regressionAudio[0].__regressionTimeupdates >= count + 2, switchUpdates);
    assert.equal(await motionSwitch.evaluate(element => document.activeElement === element), true);
    const switchValue = await motionSwitch.getAttribute("aria-checked");
    const beforeSettingsKey = await media();
    await page.keyboard.press("Space");
    await page.waitForFunction(value => document.querySelector('.settings-modal [role="switch"][aria-label="减少动态效果"]')?.getAttribute("aria-checked") !== value, switchValue);
    observed = await media();
    assert.equal(observed.paused, false, "Space operates the focused settings switch without pausing music");
    assert.equal(observed.src, beforeSettingsKey.src);
    assert.ok(observed.time >= beforeSettingsKey.time);
    await page.keyboard.press("Escape");
    // An additional key event while the closing dialog is still visible
    // must not dismiss the player beneath it.
    await page.evaluate(() => {
      if (!document.querySelector(".modal-backdrop.is-closing")) throw new Error("missing settings exit");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await settingsDialog.waitFor({ state: "detached" });
    assert.equal(await page.locator(".immersive-player.is-closing").count(), 0);
    assert.equal(await page.getByTestId("immersive-player").isVisible(), true, "Escape closes only settings and keeps the underlying player open");
    assert.equal((await media()).paused, false);
    passed.push("settings retain keyboard focus during playback; Space toggles its switch and Escape closes only settings");
    assert.doesNotMatch(await immersivePlayer.locator(".immersive-chrome").textContent(), /正在播放|Fixture WAV/);
    await immersivePlayer.locator(".trial-note").waitFor();
    const beforeArtists = await media();
    await fullscreenButton.click();
    await page.locator(".is-fullscreen").waitFor();
    for (const name of ["Guest", "Lead"]) {
      const credit = immersivePlayer.getByRole("button", { name, exact: true });
      if (name === "Guest") await credit.click();
      else await credit.press("Enter");
      await immersivePlayer.waitFor({ state: "detached" });
      await page.locator('main[data-page="artist"]').getByRole("heading", { name, exact: true }).waitFor();
      await page.locator(".titlebar").waitFor();
      await checkFullscreen(app, page, false);
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await searchInput.waitFor();
      assert.equal(await searchInput.inputValue(), "Preview");
      if (name === "Guest") await page.locator(".bottom-metadata").click();
    }
    await page.locator('.track-artist').getByRole('button', {name: 'Guest', exact: true}).first().click();
    await page.locator('main[data-page="artist"]').getByRole('heading', {name: 'Guest', exact: true}).waitFor();
    observed = await media();
    assert.equal(observed.paused, false);
    assert.equal(observed.loads, beforeArtists.loads);
    assert.ok(observed.time >= beforeArtists.time);
    await page.locator(".bottom-metadata").click();
    await immersivePlayer.getByRole("slider", {name: "音量", exact: true}).press("Escape");
    await immersivePlayer.waitFor({state: "detached"});
    await page.locator(".bottom-player input[aria-label='音量']").press("Control+k");
    await searchInput.waitFor();
    assert.ok(await searchInput.evaluate(el => document.activeElement === el));
    passed.push("volume slider focus allows settings, Escape and search shortcuts");
    passed.push("list and fullscreen artist credits open the correct artist, restore the titlebar and keep the same audio playing");
    await page.locator(".inspector .lyrics-wrap").waitFor();
    await page.getByRole("button", { name: "关闭歌词", exact: true }).click();
    await sendMedia("pause");
    await waitPaused();
    await page.waitForFunction(() => document.documentElement.dataset.motion === "full");
    await page.evaluate(() => window.glassnote.window("mini"));
    await page.locator(".mini-lyrics").waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(420, 150));
    await page.waitForFunction(() => innerWidth === 420);
    for (const [time, fraction] of [[15, 0], [19, .5], [23, 1]]) {
      await page.evaluate(time => {
        const audio = window.__regressionAudio[0];
        audio.currentTime = time;
        audio.dispatchEvent(new Event("timeupdate"));
      }, time);
      await page.waitForFunction(value => {
        const host = document.querySelector(".mini-lyrics");
        return host.dataset.activeLine === "2" && Number(host.style.getPropertyValue("--glide")) === value;
      }, fraction);
      const offsets = await page.locator(".mini-lyric-content").evaluateAll(nodes => nodes.map(node => {
        const area = node.parentElement.getBoundingClientRect(), text = node.getBoundingClientRect();
        return { offset: area.left - text.left, overflow: text.width - area.width };
      }));
      assert.equal(offsets.length, 2);
      for (const { offset, overflow } of offsets) {
        assert.ok(overflow > 0 && Math.abs(offset - fraction * overflow) < 1, JSON.stringify(offsets));
      }
    }
    const [overlay] = await Promise.all([
      app.waitForEvent("window"), page.evaluate(() => window.glassnote.desktopLyrics.toggle(true)),
    ]);
    await overlay.locator('body[data-theme="light"]').waitFor();
    await page.keyboard.press("Control+,");
    await darkTheme.click();
    await overlay.locator('body[data-theme="dark"]').waitFor();
    await page.evaluate(() => window.glassnote.desktopLyrics.toggle(false));
    await page.keyboard.press("Escape");
    await settingsDialog.waitFor({ state: "detached" });
    passed.push("both mini lyric lines glide within bounds and the open desktop overlay follows app appearance");
    await page.locator(".sidebar-playlists .nav-item").filter({ hasText: "喜欢的现场录音" }).click();
    await page.locator(".detail-stats").filter({ hasText: "601 首歌曲" }).waitFor();
    assert.equal(await page.locator(".detail-page .track-row").count(), 601);
    await page.locator(".detail-hero .primary-button").click();
    await page.waitForFunction(async () => (await window.glassnote.loadState()).queue.length === 601);
    const saved = await page.evaluate(() => window.glassnote.loadState());
    assert.equal(saved.queue.at(-1).id, 8600);
    assert.deepEqual(saved.liked.map(track => track.id), [preview.id]);
    passed.push("Play All queues 601 songs and the account likes list wins over a playlist named 喜欢");
    assert.deepEqual(errors, [], "renderer emitted no uncaught JavaScript errors");
    console.log(JSON.stringify({ rendererRegressions: "passed", productionRenderer: true, networkRequired: false, checks: passed }, null, 2));
  } catch (error) {
    console.error("Checks completed:", JSON.stringify(passed));
    if (app) {
      try { const page = await app.firstWindow(); console.error("Renderer diagnostic:", JSON.stringify(await page.evaluate(() => ({ title: document.querySelector(".bottom-metadata strong")?.textContent, theme: document.documentElement.dataset.theme, window: { width: innerWidth, height: innerHeight }, miniLyrics: document.querySelector(".mini-lyrics")?.textContent, audio: window.__regressionAudio?.map(audio => ({ paused: audio.paused, src: audio.getAttribute("src"), time: audio.currentTime, error: audio.error?.code })), status: document.querySelector(".toast")?.textContent })))); } catch {}
    }
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
