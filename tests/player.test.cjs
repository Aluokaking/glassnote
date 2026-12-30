"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compileFunction } = require("node:vm");
const { createRequire } = require("node:module");
const ts = require("typescript");
const { createElement, act } = require("react");
const { createRoot } = require("react-dom/client");

// Exercise the actual provider, including React batching and effect cleanup,
// with no Electron process, media files, browser, network or disk writes.
function providerModule(bridge) {
  const fileName = path.resolve(__dirname, "../src/player.tsx");
  const { outputText } = ts.transpileModule(fs.readFileSync(fileName, "utf8"), {
    fileName, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const imports = createRequire(fileName);
  const provider = {};
  compileFunction(outputText, ["require", "exports"], { filename: fileName })(name => {
    if (name === "./bridge") return { ...imports("./bridge.ts"), bridge };
    return imports(name.startsWith(".") ? name + ".ts" : name);
  }, provider);
  return provider;
}

class Media extends EventTarget {
  src = "";
  paused = true;
  ended = false;
  readyState = 0;
  duration = 180;
  currentTime = 0;
  load() { this.ended = false; this.currentTime = this.readyState = 0; }
  removeAttribute(name) { if (name === "src") this.src = ""; }
  emit(name) { this.dispatchEvent(new Event(name)); }
  async play() {
    this.ended = this.paused = false;
    this.readyState = 4;
    this.onloadedmetadata?.();
    this.emit("play");
    this.emit("playing");
  }
  pause() { this.paused = true; this.emit("pause"); }
  end() { this.ended = this.paused = true; this.emit("ended"); }
}

async function mount(t, initial, options = {}) {
  const timers = new Map();
  const window = Object.assign(new EventTarget(), {
    HTMLIFrameElement: class {},
    setTimeout(handler, ms) { timers.set(handler, ms); return handler; },
    clearTimeout(handler) { timers.delete(handler); },
  });
  const document = Object.assign(new EventTarget(), {
    defaultView: window, hidden: false, documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } },
  });
  const container = Object.assign(new EventTarget(), {
    nodeType: 1, tagName: "DIV", ownerDocument: document, namespaceURI: "http://www.w3.org/1999/xhtml",
  });
  const globals = { window, document, navigator: { onLine: true }, matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    Audio: Media, IS_REACT_ACT_ENVIRONMENT: true };
  const before = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value });
  let player, clock, flush;
  const saved = [], calls = [];
  const { PlayerProvider, usePlayer, usePlaybackClock } = providerModule({
    loadState: async () => initial,
    saveState: async state => { saved.push(state); },
    onMediaKey: () => () => {},
    onStateFlush(handler) { flush = handler; return () => { flush = undefined; }; },
    desktopLyrics: { state: async () => ({ open: false, locked: false }), onCommand: () => () => {}, onState: () => () => {} },
    async api(action, args) {
      calls.push({ action, args });
      if (action === "stream") return { url: "https://example.test/" + args.id };
    },
    ...options,
  });
  function Probe() {
    player = usePlayer();
    clock = usePlaybackClock();
    return null;
  }
  const root = createRoot(container);
  t.after(async () => {
    await act(() => root.unmount());
    for (const key of Object.keys(globals)) {
      if (before[key]) Object.defineProperty(globalThis, key, before[key]);
      else delete globalThis[key];
    }
    assert.equal(timers.size, 0);
    assert.equal(flush, undefined);
  });
  await act(async () => root.render(createElement(PlayerProvider, null, createElement(Probe))));
  assert.equal(player.ready, true);
  return { get player() { return player; }, get clock() { return clock; }, audio: clock.audio.current,
    saved, calls, timers, flush: () => flush() };
}

const track = id => ({ id, name: "Song " + id, duration: 180, artwork: "" });

test("the provider restores duplicate slots, honors repeat modes and stays idle until playback", async t => {
  const queue = [track(1), track(2), track(1)];
  const app = await mount(t, { queue, currentIndex: 2, currentId: 1, position: 17 });
  assert.equal(app.player.queueIndex, 2);
  assert.equal(app.audio.src, "");
  assert.deepEqual(app.calls, []);
  assert.deepEqual(app.saved, []);
  assert.equal(app.timers.size, 0);
  await act(async () => app.player.resume());
  assert.equal(app.audio.currentTime, 17);
  await act(async () => app.audio.end());
  assert.equal(app.player.queueIndex, 0);
  assert.equal(app.audio.currentTime, 0);
  await act(async () => app.player.cycleRepeat());
  const calls = app.calls.length;
  await act(async () => app.audio.end());
  assert.equal(app.player.queueIndex, 0);
  assert.equal(app.player.playing, true);
  assert.equal(app.calls.length, calls);
  await act(async () => { app.player.cycleRepeat(); app.player.next(); app.player.next(); });
  assert.equal(app.player.queueIndex, 2);
  assert.equal(app.player.repeat, "off");
  await act(async () => app.audio.end());
  assert.equal(app.player.queueIndex, 2);
  assert.equal(app.player.playing, false);
  assert.equal(app.timers.size, 0);
});

test("an index-only snapshot restores a valid selection and an offline transition retires its pending URL", async t => {
  const gate = Promise.withResolvers();
  let requests = 0;
  const app = await mount(t, { queue: [track(1), track(2)], currentIndex: 1 }, {
    async api(action) {
      if (action === "stream") return ++requests === 1 ? gate.promise : { url: "online" };
    },
  });
  assert.equal(app.player.current.id, 2);
  await act(async () => app.player.resume());
  assert.equal(app.player.buffering, true);
  await act(async () => { navigator.onLine = false; window.dispatchEvent(new Event("offline")); });
  assert.equal(app.player.buffering, false);
  await act(async () => gate.resolve({ url: "stale" }));
  await act(async () => app.player.resume());
  assert.equal(app.audio.src, "");
  assert.equal(requests, 1, "an offline retry cannot start a network request");
  assert.equal(app.timers.size, 0);
  await act(async () => { navigator.onLine = true; app.player.resume(); });
  assert.equal(app.audio.src, "online");
  await act(async () => { navigator.onLine = false; window.dispatchEvent(new Event("offline")); });
  assert.equal(app.player.playing, true, "buffered audio can keep playing offline");
});

test("removing a playing last slot follows repeat mode and clearing the final slot leaves no source", async t => {
  const queue = [track(1), track(2), track(3)];
  const app = await mount(t, { queue, currentIndex: 2, currentId: 3 });
  await act(async () => app.player.resume());
  await act(async () => app.player.removeQueue(2));
  assert.equal(app.player.current.id, 1);
  assert.equal(app.player.playing, true);
  await act(async () => { app.player.next(); app.player.cycleRepeat(); app.player.cycleRepeat(); });
  assert.equal(app.player.current.id, 2);
  assert.equal(app.player.repeat, "off");
  await act(async () => app.player.removeQueue(1));
  assert.equal(app.player.current.id, 1);
  assert.equal(app.player.playing, false);
  await act(async () => app.player.removeQueue(0));
  assert.equal(app.player.current, null);
  assert.equal(app.player.queueIndex, -1);
  assert.equal(app.audio.src, "");
  assert.deepEqual(app.saved.at(-1).queue, []);
});

test("a quality switch restarts only an unresolved selection, and pause wins over a late response", async t => {
  const requests = [], actions = [];
  const app = await mount(t, { queue: [track(1), track(2)], currentId: 1 }, {
    async api(action, args) {
      actions.push(action);
      if (action !== "stream") return;
      const job = Promise.withResolvers();
      requests.push({ ...args, ...job });
      return job.promise;
    },
  });
  await act(async () => app.player.resume());
  assert.equal(app.player.buffering, true);
  await act(async () => app.player.setPreferences({ quality: "lossless" }));
  assert.deepEqual(actions, ["stream", "clearStreams", "stream"]);
  assert.deepEqual(requests.map(r => [r.quality, r.playback]), [["exhigh", true], ["lossless", true]]);
  await act(async () => {
    requests[1].resolve({ url: "new" });
    requests[0].resolve({ url: "stale" });
  });
  assert.equal(app.audio.src, "new");
  assert.equal(app.player.playing, true);
  await act(async () => app.player.setPreferences({ quality: "standard" }));
  assert.equal(requests.length, 2);
  assert.equal(app.audio.src, "new");
  await act(async () => app.player.next());
  assert.equal(requests[2].quality, "standard");
  await act(async () => { app.player.toggle(); requests[2].resolve({ url: "cancelled" }); });
  assert.equal(actions.at(-1), "cancelPreloads");
  assert.equal(app.audio.src, "");
  assert.equal(app.player.buffering, false);
  assert.equal(app.player.playing, false);
});

test("a local track warms the updated remote queue slot and a hidden window stops speculative work", async t => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const local = { ...track("local"), url: "glassnote-local://audio/a" };
  const app = await mount(t, { queue: [local, track(2)], currentId: local.id });
  await act(async () => app.player.resume());
  await act(async () => app.player.addQueue([track(3)], true));
  const tick = () => act(async () => { now += 1500; app.audio.emit("timeupdate"); });
  await tick();
  assert.deepEqual(app.calls.filter(c => c.args?.prefetch).map(c => [c.action, c.args.id]), [["stream", 3], ["lyrics", 3]]);
  await act(async () => { document.hidden = true; document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(app.calls.at(-1).action, "cancelPreloads");
  await act(async () => app.player.removeQueue(1));
  await tick();
  await tick();
  assert.equal(app.calls.filter(c => c.args?.prefetch).length, 2);
  await act(async () => { document.hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
  await tick();
  await tick();
  assert.deepEqual(app.calls.filter(c => c.args?.prefetch).map(c => c.args.id), [3, 3, 2, 2]);
  await act(async () => app.player.next());
  assert.equal(app.player.current.id, 2);
  assert.equal(app.timers.size, 0);
});

test("delayed library hydration cannot resurrect a removed import or undo a queue edit", async t => {
  const old = { ...track("local-a"), url: "glassnote-local://audio/a" };
  const added = { ...track("local-b"), url: "glassnote-local://audio/b" };
  const initial = { queue: [old, track(2)], local: [old], localRestorePending: true };
  const scan = Promise.withResolvers();
  let reads = 0;
  const app = await mount(t, initial, {
    loadState: async () => ++reads === 1 ? initial : scan.promise,
    importFiles: async () => [added],
  });
  assert.equal(reads, 2);
  await act(async () => { await app.player.importMusic(); });
  await act(async () => { app.player.removeLocal(added); app.player.removeQueue(0); });
  assert.deepEqual(app.saved.at(-1).removedLocalIds, [added.id]);
  await act(async () => { scan.resolve({ local: [{ ...old, localPath: "a.mp3" }, added], queue: initial.queue }); });
  assert.deepEqual(app.player.local.map(track => track.id), [old.id]);
  assert.equal(app.player.local[0].localPath, "a.mp3");
  assert.deepEqual(app.player.queue.map(track => track.id), [2]);
  assert.equal(reads, 2, "restoration must never poll the bridge");
});

test("a slider debounce is flushed on pause, hide or offline and never restarts on a paused seek", async t => {
  const app = await mount(t, { queue: [track(1)], currentId: 1 });
  await act(async () => app.player.resume());
  await act(async () => app.player.setVolume(0.2));
  assert.deepEqual([...app.timers.values()], [500]);
  app.audio.currentTime = 3.75;
  await act(async () => app.player.pause());
  assert.equal(app.timers.size, 0);
  assert.equal(app.saved.at(-1).position, 3.75);
  assert.equal(app.saved.at(-1).preferences.volume, 0.2);
  await act(async () => app.player.seek(12));
  assert.equal(app.timers.size, 0);
  assert.equal(app.saved.at(-1).position, 12);
  await act(async () => app.player.setPreferences({ fontScale: 130 }));
  assert.deepEqual([...app.timers.values()], [500]);
  await act(async () => { document.hidden = true; document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(app.timers.size, 0);
  assert.equal(app.saved.at(-1).preferences.fontScale, 130);
  await act(async () => { document.hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
  await act(async () => app.player.setVolume(0.6));
  assert.deepEqual([...app.timers.values()], [500]);
  await act(async () => { navigator.onLine = false; window.dispatchEvent(new Event("offline")); });
  assert.equal(app.timers.size, 0);
  assert.equal(app.saved.at(-1).preferences.volume, 0.6);
});

test("shutdown flush samples native playback and drains a later preference change during an outstanding save", async t => {
  const writes = [];
  const blocked = Promise.withResolvers();
  const app = await mount(t, { queue: [track(1)], currentId: 1 }, {
    async saveState(state) { if (writes.push(state) === 1) await blocked.promise; },
  });
  await act(async () => app.player.resume());
  assert.equal(writes.length, 1);
  app.audio.currentTime = 19.875;
  await act(async () => app.player.setPreferences({ fontScale: 130 }));
  assert.deepEqual([...app.timers.values()], [500]);
  let flushed = false;
  await act(async () => {
    const flush = app.flush().then(() => { flushed = true; });
    assert.equal(app.timers.size, 0);
    await Promise.resolve();
    assert.equal(flushed, false);
    blocked.resolve();
    await flush;
  });
  assert.equal(writes.length, 2);
  assert.equal(writes.at(-1).preferences.fontScale, 130);
  assert.equal(writes.at(-1).position, 19.875);
  assert.equal(flushed, true);
  await act(async () => app.flush());
  assert.equal(writes.length, 2, "flushing an unchanged snapshot does not write it again");
});
