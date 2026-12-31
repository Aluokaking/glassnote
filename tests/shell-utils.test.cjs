"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  validExternalUrl,
  validLoginUrl,
  sanitizeState,
  restoreState,
  localToken,
  localUrl,
  parseRange,
  restoreBounds,
} = require("../main/shell-utils.cjs");

test("external links and login navigation accept exact trusted hosts, not lookalikes", () => {
  assert.equal(validExternalUrl("https://github.com/youshen2/MeloX"), true);
  for (const url of [
    "file:///C:/Windows/notepad.exe",
    "https://github.com.evil.test",
    "https://github.com@evil.test",
    "javascript:alert(1)",
    "http://music.163.com",
  ])
    assert.equal(validExternalUrl(url), false, url);
  assert.equal(validLoginUrl("https://reg.163.com/login"), true);
  assert.equal(validLoginUrl("https://163.com.evil.test"), false);
});

test("state sanitization bounds preferences and excludes unselected local paths", () => {
  const filePath = path.resolve("song.mp3");
  const track = {
    id: "local-1",
    name: "Song",
    artist: "Artist",
    duration: 200,
    localPath: filePath,
    url: "file:///secret",
    artwork: "javascript:bad",
  };
  const state = sanitizeState({
    preferences: {
      theme: "bright",
      volume: 100,
      closeToTray: true,
      quality: "lossless",
      fontScale: 130,
      injected: true,
    },
    local: [track],
    position: -2,
    injected: true,
  });
  assert.deepEqual(state.preferences, {
    volume: 1,
    quality: "lossless",
    fontScale: 130,
    closeToTray: true,
  });
  assert.equal(state.local[0].localPath, undefined);
  assert.equal(state.local[0].url, undefined);
  assert.equal(state.local[0].artwork, "");
  assert.equal(state.position, 0);
  assert.equal(state.injected, undefined);
  const accepted = sanitizeState(
    { local: [track] },
    new Map([[localToken(filePath), filePath]]),
  );
  assert.equal(accepted.local[0].url, localUrl(filePath));
});

test("saved artist links retain credit order, exclude invalid IDs and reject mismatched credits", () => {
  const track = { id: 9, artistId: 17, artist: "A / B / C", artists: [{ name: "A", id: 17 }, { name: "B", id: -1 }, { name: "C", id: 21, extra: 10 }] };
  const { queue } = sanitizeState({ queue: [track, { ...track, artist: "A / D" }] });
  assert.deepEqual(queue[0].artists, [{ name: "A", id: 17 }, { name: "B" }, { name: "C", id: 21 }]);
  assert.equal(queue[1].artists, undefined);
});

test("startup returns before disk checks, then prioritizes the selected file in an eight-worker scan", async () => {
  const tracks = Array.from({ length: 19 }, (_, id) => ({
    id, name: "歌曲 " + id, localPath: path.resolve(id + ".mp3"),
  }));
  const current = { ...tracks[17], id: 0 };
  const localFiles = new Map();
  const calls = [];
  let active = 0;
  let peak = 0;
  const store = await restoreState({
    queue: [tracks[0], current], currentIndex: 1, currentId: "0", position: 12,
    local: tracks, recent: [tracks[1]], liked: [tracks[2]], preferences: { theme: "light" },
  }, {
    localFiles,
    async stat(file) {
      calls.push(file);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return { isFile: () => true };
    },
  });
  assert.deepEqual(calls, []);
  assert.equal(localFiles.size, 0);
  const initial = store.load();
  assert.equal(initial.position, 12);
  assert.equal(initial.preferences.theme, "light");
  assert.equal(initial.queue[0].name, tracks[0].name);
  assert.equal(initial.queue[0].localPath, undefined);
  assert.equal(initial.queue[1].localPath, undefined);
  assert.equal(initial.queue[1].url, localUrl(current.localPath));
  assert.equal(initial.localRestorePending, true);
  await store.restoreRemaining();
  assert.equal(calls[0], current.localPath);
  assert.equal(peak, 8);
  assert.equal(calls.length, tracks.length);
  assert.equal(localFiles.size, tracks.length);
  assert.equal(store.load().localRestorePending, undefined);
  assert.equal(store.load().queue[0].localPath, tracks[0].localPath);
});

test("a stalled current drive cannot delay shell creation, playback shares its asynchronous check", async () => {
  const selected = { id: "local-a", localPath: path.resolve("a.wav") };
  const later = { id: "local-b", localPath: path.resolve("b.wav") };
  const gate = Promise.withResolvers();
  const calls = [];
  const store = restoreState({ queue: [later, selected], currentId: selected.id }, {
    localFiles: new Map(),
    async stat(file) {
      calls.push(file);
      if (file === selected.localPath) await gate.promise;
      return { isFile: () => true };
    },
  });
  assert.equal(typeof store.load, "function");
  assert.equal(store.load().queue[1].localPath, undefined);
  assert.equal(calls.length, 0);
  const scan = store.restoreRemaining();
  const request = store.statAudio(localToken(selected.localPath));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [selected.localPath, later.localPath]);
  assert.equal(store.load().queue[0].localPath, later.localPath);
  assert.equal(store.load().localRestorePending, true);
  gate.resolve();
  await scan;
  assert.equal((await request).file, selected.localPath);
  assert.equal(store.load().queue[1].localPath, selected.localPath);
});

test("the bounded queue retains the exact selected copy and its neighbors after trimming", () => {
  const queue = Array.from({ length: 6100 }, (_, i) => ({ id: i % 5000, name: "slot " + i }));
  const state = sanitizeState({ queue, currentIndex: 6000, currentId: 1000, position: 22 });
  assert.equal(state.queue.length, 5000);
  assert.equal(state.queue[state.currentIndex].name, "slot 6000");
  assert.equal(state.queue[state.currentIndex + 1].name, "slot 6001");
  assert.equal(state.position, 22);
  queue[5812].id = 7001;
  const byId = sanitizeState({ queue, currentId: 7001 });
  assert.equal(byId.queue[byId.currentIndex].id, 7001);
});

test("concurrent startup readers share one scan and a stalled file cannot block later work", async () => {
  const tracks = Array.from({ length: 33 }, (_, id) => ({ id, localPath: path.resolve(id + ".mp3") }));
  const blocked = Promise.withResolvers();
  const calls = [];
  const store = await restoreState({ local: tracks }, {
    localFiles: new Map(),
    async stat(file) {
      calls.push(file);
      if (file === tracks[0].localPath) await blocked.promise;
      return { isFile: () => true };
    },
  });
  const scan = store.restoreRemaining();
  assert.equal(store.restoreRemaining(), scan);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, tracks.map(track => track.localPath));
  const partial = store.load();
  assert.equal(partial.localRestorePending, true);
  assert.equal(partial.local[0].localPath, undefined);
  assert.equal(partial.local.at(-1).localPath, tracks.at(-1).localPath);
  blocked.resolve();
  await scan;
  assert.equal(store.restoreRemaining(), scan);
  assert.equal(store.load().localRestorePending, undefined);
  assert.equal(calls.length, tracks.length);
});

test("an early save, import and close preserve pending history and newer renderer changes", async () => {
  const a = { id: "a", localPath: path.resolve("a.flac") };
  const b = { id: "b", localPath: path.resolve("b.aac") };
  const imported = { id: "c", localPath: path.resolve("c.wav") };
  const localFiles = new Map();
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  let checks = 0;
  let disk;
  const store = await restoreState({
    local: [a, b], queue: [a, b], currentIndex: 1, currentId: "a", position: 3,
  }, {
    localFiles,
    async stat(file) {
      if (file === b.localPath) {
        checks++;
        await blocked;
      }
      return { isFile: () => true };
    },
    async write(snapshot) { disk = JSON.parse(JSON.stringify(snapshot)); },
  });
  const restoring = store.restoreRemaining();
  const playing = store.statAudio(localToken(b.localPath));
  assert.equal(checks, 1);
  await new Promise(resolve => setImmediate(resolve));
  const initial = store.load();
  assert.equal(initial.queue[0].localPath, a.localPath);
  assert.equal(initial.queue[1].localPath, undefined);
  assert.equal(initial.queue[1].url, localUrl(b.localPath));
  const update = { ...initial, position: 99, preferences: { volume: 0.2 }, local: [] };
  delete update.localRestorePending;
  await store.save(update);
  assert.deepEqual(disk.local.map((track) => track.localPath), [a.localPath, b.localPath]);
  assert.equal(disk.queue[1].localPath, b.localPath);
  assert.equal(disk.localRestorePending, undefined);
  assert.equal(localFiles.has(localToken(b.localPath)), false);
  localFiles.set(localToken(imported.localPath), imported.localPath);
  await store.save({ ...update, local: [a, imported] });
  await store.save(update);
  assert.deepEqual(disk.local.map((track) => track.localPath), [a.localPath, b.localPath, imported.localPath]);
  release();
  await restoring;
  assert.equal((await playing).file, b.localPath);
  const restored = store.load();
  assert.equal(restored.position, 99);
  assert.equal(restored.preferences.volume, 0.2);
  assert.deepEqual(restored.local, disk.local);
  await store.save({ ...update, localRestorePending: true });
  assert.deepEqual(disk.local, restored.local);
  // The legacy renderer may send its URL-only entries after the scan ended.
  await store.save({ ...update, local: [...initial.local, imported] });
  assert.equal(disk.local[1].localPath, b.localPath);
  await store.save({ position: 100 });
  assert.deepEqual(disk.local, restored.local);
  await store.save({ local: [] });
  assert.deepEqual(disk.local, []);
});

test("closing during a scan preserves unreported files while honoring explicit removals and re-imports", async () => {
  const [first, second] = ["a", "b"].map(id => ({ id, localPath: path.resolve(id + ".mp3") }));
  let disk;
  const store = await restoreState({ local: [first, second] }, {
    localFiles: new Map(), stat: async () => ({ isFile: () => true }), write: next => { disk = next; },
  });
  const startup = store.load();
  await store.save({ ...startup, local: [], removedLocalIds: [first.id] });
  assert.deepEqual(disk.local.map(track => track.localPath), [second.localPath]);
  assert.equal(disk.removedLocalIds, undefined);
  await store.save({ position: 25 });
  assert.deepEqual(disk.local.map(track => track.id), [second.id]);
  await store.save({ ...startup, local: [first] });
  assert.deepEqual(disk.local.map(track => track.id), [second.id, first.id]);
  await store.restoreRemaining();
  assert.deepEqual(store.load().local, disk.local);
});

test("pending playback and background validation reject directories, missing files and untrusted paths", async () => {
  const valid = path.resolve("real.MP3");
  const directory = path.resolve("folder.wav");
  const missing = path.resolve("missing.flac");
  const foreign = path.resolve("unselected.mp3");
  const localFiles = new Map();
  const calls = [];
  let disk;
  const store = await restoreState({
    local: [valid, directory, missing, "relative.mp3", path.resolve("not-audio.txt")]
      .map((localPath, id) => ({ localPath, id, url: "file:///secret" })),
  }, {
    localFiles,
    async stat(file) {
      calls.push(file);
      if (file === missing) throw new Error("not found");
      return { isFile: () => file === valid };
    },
    async write(snapshot) { disk = snapshot; },
  });
  assert.deepEqual(calls, []);
  assert.equal(await store.statAudio(localToken(foreign)), null);
  assert.equal(await store.statAudio(localToken(directory)), null);
  assert.equal((await store.statAudio(localToken(valid))).file, valid);
  await store.save({ local: [{ id: "new", localPath: foreign, url: localUrl(foreign) }] });
  assert.equal(disk.local.at(-1).localPath, undefined);
  await store.restoreRemaining();
  assert.deepEqual(calls, [directory, valid, missing]);
  assert.deepEqual([...localFiles.values()], [valid]);
  for (const track of store.load().local.slice(1)) {
    assert.equal(track.localPath, undefined);
    assert.equal(track.url, undefined);
  }
});

test("lyric stages and desktop lyric settings use a strict preference allowlist", () => {
  for (const lyricStage of ["auto", "ethereal", "drum", "majestic", "minimal"]) {
    const preferences = { lyricStage, lyricGlass: true, desktopLyrics: true, desktopLyricsLocked: false };
    assert.deepEqual(sanitizeState({ preferences }).preferences, preferences);
  }
  const disabled = { lyricGlass: false, desktopLyrics: false, desktopLyricsLocked: true };
  assert.deepEqual(sanitizeState({ preferences: disabled }).preferences, disabled);
  for (const invalid of [null, "unknown", 1, ["auto"], {}, "true"]) {
    const preferences = { lyricStage: invalid, lyricGlass: invalid, desktopLyrics: invalid, desktopLyricsLocked: invalid };
    assert.deepEqual(sanitizeState({ preferences }).preferences, {});
  }
});

test("desktop lyric appearance persists only dark, light or follow", () => {
  for (const desktopLyricsTheme of ["dark", "light", "follow", "system", "", 1, true, null]) {
    const value = sanitizeState({ preferences: { desktopLyricsTheme } });
    assert.equal(value.preferences.desktopLyricsTheme,
      ["dark", "light", "follow"].includes(desktopLyricsTheme) ? desktopLyricsTheme : undefined);
  }
});

test("desktop lyric font size accepts only finite numbers and clamps to 18–48", () => {
  const size = (desktopLyricsFontSize) =>
    sanitizeState({ preferences: { desktopLyricsFontSize } }).preferences.desktopLyricsFontSize;
  for (const [input, expected] of [[-1, 18], [18, 18], [31.5, 31.5], [48, 48], [999, 48]])
    assert.equal(size(input), expected);
  for (const input of [undefined, null, NaN, Infinity, -Infinity, "28", true])
    assert.equal(size(input), undefined);
});

test("font scale persists and is bounded to the supported slider steps", () => {
  for (const [input, expected] of [[130, 130], [100, 100], [85, 85], [999, 130], [-1, 85], [112, 110]]) {
    assert.equal(sanitizeState({ preferences: { fontScale: input } }).preferences.fontScale, expected);
  }
  for (const input of [undefined, null, "130", NaN, Infinity]) {
    assert.equal(sanitizeState({ preferences: { fontScale: input } }).preferences.fontScale, undefined);
  }
});

test("glass presets survive sanitization and unsupported values fall back to the renderer default", () => {
  for (const glassPreset of ["clear", "balanced", "frosted"]) {
    assert.deepEqual(sanitizeState({ preferences: { glassPreset } }).preferences, { glassPreset });
  }
  for (const glassPreset of ["unknown", null, {}, ["clear"], 1]) {
    assert.deepEqual(sanitizeState({ preferences: { glassPreset } }).preferences, {});
  }
});

test("material choice and sidebar width survive state sanitization with supported bounds", () => {
  assert.deepEqual(sanitizeState({ preferences: { materialTheme: "liquid", sidebarWidth: 328 } }).preferences, { materialTheme: "liquid", sidebarWidth: 328 });
  assert.deepEqual(sanitizeState({ preferences: { materialTheme: "classic", sidebarWidth: 9999 } }).preferences, { materialTheme: "classic", sidebarWidth: 420 });
  assert.deepEqual(sanitizeState({ preferences: { materialTheme: "hover-liquid", glassPreset: "clear" } }).preferences, { materialTheme: "hover-liquid", glassPreset: "clear" });
  assert.deepEqual(sanitizeState({ preferences: { materialTheme: "unknown", sidebarWidth: -4 } }).preferences, { sidebarWidth: 184 });
  assert.deepEqual(sanitizeState({ preferences: { materialTheme: {}, sidebarWidth: NaN } }).preferences, {});
});

test("byte ranges support seeking, open-ended and suffix ranges without overreads", () => {
  assert.deepEqual(parseRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(parseRange("bytes=80-", 100), { start: 80, end: 99 });
  assert.deepEqual(parseRange("bytes=-20", 100), { start: 80, end: 99 });
  assert.deepEqual(parseRange("bytes=90-999", 100), { start: 90, end: 99 });
  assert.equal(parseRange(null, 100), null);
  for (const range of [
    "bytes=100-110",
    "bytes=20-10",
    "bytes=-",
    "bytes=1-2,5-6",
    "bytes=-0",
  ])
    assert.throws(() => parseRange(range, 100), RangeError);
});

test("a compact overlay fits secondary displays and recovers after disconnect", () => {
  const options = { minWidth: 360, minHeight: 88, defaultWidth: 680, defaultHeight: 116 };
  const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  const left = { workArea: { x: -1280, y: 0, width: 1280, height: 720 } };
  const bounds = { x: -200, y: 632, width: 50, height: 40 };
  assert.deepEqual(restoreBounds({}, [primary], options), { width: 680, height: 116 });
  assert.deepEqual(restoreBounds(bounds, [primary, left], options),
    { x: -360, y: 632, width: 360, height: 88 });
  assert.deepEqual(restoreBounds({ ...bounds, x: -1100 }, [primary], options),
    { width: 360, height: 88 });
  const locked = { minWidth: 700, maxWidth: 700, minHeight: 128, maxHeight: 128, defaultWidth: 700, defaultHeight: 128 };
  assert.deepEqual(
    restoreBounds({ x: 683, y: 115, width: 1258, height: 861 }, [primary], locked),
    { x: 683, y: 115, width: 700, height: 128 },
  );
});

test("window geometry recovers from disconnected monitors and too-small persisted sizes", () => {
  const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
  assert.deepEqual(
    restoreBounds({ x: 4000, y: 200, width: 300, height: 100 }, displays),
    { width: 980, height: 640 },
  );
  assert.deepEqual(
    restoreBounds({ x: 100, y: 50, width: 1280, height: 820 }, displays),
    { width: 1280, height: 820, x: 100, y: 50 },
  );
  const laptop = [{ workArea: { x: 0, y: 0, width: 1366, height: 728 } }];
  assert.deepEqual(restoreBounds({}, laptop), { width: 1280, height: 712 });
  assert.deepEqual(
    restoreBounds({ x: 300, y: 200, width: 1280, height: 820 }, laptop),
    { width: 1280, height: 712, x: 86, y: 16 },
  );
});
