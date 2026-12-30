"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getEventListeners } = require("node:events");
const { createNeteaseClient } = require("../main/netease.cjs");
const { QueueOrder, createPlayback, afterStablePlayback, warmTrack } = require("../src/preload-cache.ts");
const { syncWindowVisibility } = require("../src/window-visibility.ts");

const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const track = id => ({ id, artwork: "https://example.test/" + id + ".jpg" });

test("repeat-one never warms a different song, manual skips work, and off stops without wrapping", () => {
  const order = new QueueOrder();
  for (const shuffle of [true, false]) {
    assert.equal(order.peek(0, -1, shuffle, "all"), -1);
    assert.equal(order.peek(1, 0, shuffle, "off"), -1);
    assert.equal(order.peek(3, 0, shuffle, "one"), -1);
    assert.equal(order.advance(2, 0, shuffle, "one"), 1);
  }
  assert.equal(order.peek(2, 1, false, "off"), -1);
  assert.equal(order.peek(2, 1, false, "all"), 0);
  assert.equal(order.advance(2, -1, false, "off"), 0);
});

test("a shuffle cycle visits every slot once, reuses its prediction and supports previous/next", () => {
  const order = new QueueOrder();
  let current = 7;
  const seen = new Set([current]);
  for (let i = 0; i < 29; i++) {
    const planned = order.peek(30, current, true, "off");
    assert.equal(order.peek(30, current, true, "all"), planned);
    assert.equal(order.advance(30, current, true, "off"), planned);
    assert.equal(seen.has(planned), false);
    seen.add(planned);
    assert.equal(order.previous(planned), current);
    current = order.advance(30, current, true, "off");
    assert.equal(current, planned);
  }
  assert.equal(seen.size, 30);
  const next = order.peek(30, current, true, "all");
  assert.notEqual(next, current);
  assert.equal(order.advance(30, current, true, "off"), -1);
  assert.equal(order.advance(30, current, true, "all"), next);
  order.reset();
  assert.equal(order.previous(next), undefined);
});

test("play-next insertions, removals and appends remap shuffle history by queue slot", () => {
  const order = new QueueOrder();
  const current = order.advance(2, 0, true, "all");
  assert.equal(current, 1);
  order.insert(2, current, 2, true);
  assert.equal(order.peek(4, current, true, "off"), 2);
  order.remove(0);
  assert.equal(order.previous(0), undefined, "the removed slot is gone from history");
  assert.equal(order.advance(3, 0, true, "off"), 1);
  order.insert(3, 1, 1, false);
  assert.equal(order.peek(4, 1, true, "off"), 2);
  order.remove(2);
  assert.equal(order.advance(3, 1, true, "off"), 2);
  assert.equal(order.advance(3, 2, true, "off"), -1);
  assert.equal(order.previous(2), 1);
  assert.equal(order.previous(1), 0);
  assert.equal(order.advance(3, 0, true, "off"), 1);
});

test("shuffle predictions remain valid across cycle boundaries, removals and consecutive back/forward clicks", t => {
  let seed = 27;
  t.mock.method(Math, "random", () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const order = new QueueOrder();
  let length = 5, index = 0;
  for (let step = 0; step < 4000; step++) {
    const op = Math.floor(Math.random() * 7);
    const predicted = order.peek(length, index, true, "all");
    assert.ok(predicted >= 0 && predicted < length);
    if (length > 1) assert.notEqual(predicted, index);
    if (op < 3) {
      index = order.advance(length, index, true, "all");
      assert.equal(index, predicted);
    } else if (op === 3) {
      const previous = order.previous(index);
      if (previous === undefined) continue;
      assert.notEqual(previous, index);
      assert.ok(previous >= 0 && previous < length);
      assert.equal(order.peek(length, previous, true, "all"), index);
      index = previous;
    } else if (op < 6 && length < 12) {
      order.insert(length++, index, 1, op === 4);
      if (op === 4) assert.equal(order.peek(length, index, true, "off"), index + 1);
    } else if (length > 1) {
      const removed = Math.floor(Math.random() * length);
      if (removed === index) index = order.advance(length, index, true, "all");
      order.remove(removed);
      length--;
      if (index > removed) index--;
    }
  }
});

// A deterministic media element. The browser can report a resource failure
// either via the media event or the pending play() promise, in either order.
class AudioStub extends EventTarget {
  paused = true;
  ended = false;
  seeking = false;
  readyState = 4;
  currentTime = 0;
  duration = 200;
  src = "";
  error = null;
  crossOrigin = null;
  plays = [];
  play() {
    this.paused = false;
    this.plays.push([this.src, this.crossOrigin]);
    return this.onPlay?.() ?? Promise.resolve();
  }
  pause() { this.paused = true; }
  load() { this.error = null; this.currentTime = 0; }
  removeAttribute(name) {
    if (name === "src") this.src = "";
    if (name === "crossorigin") this.crossOrigin = null;
  }
  fail() {
    this.error = { code: 4 };
    this.dispatchEvent(new Event("error"));
  }
}

function fixture(resolve) {
  const audio = new AudioStub();
  const requests = [], started = [], errors = [], loaded = [];
  let position = 0;
  const player = createPlayback(audio, {
    resolve(song, fresh) { requests.push([song.id, fresh]); return resolve(song, fresh); },
    position: () => position,
    starting(resumePosition) { position = resumePosition ?? position; },
    loaded(stream) { loaded.push(stream); },
    started(song) { started.push(song.id); },
    failed(error) { errors.push(error); },
  });
  return { player, audio, requests, started, errors, loaded, seek: value => { position = value; } };
}

test("a cached audio error evicts the URL and retries the same quality once, even after play resolved", async () => {
  let calls = 0;
  const api = createNeteaseClient({ fetch: async () => Response.json({
    data: [{ id: 8, url: "https://cdn.example/" + (++calls), level: "lossless" }],
  }) });
  const args = { id: 8, quality: "lossless" };
  await api.call("stream", { ...args, prefetch: true });
  const { player, audio, requests, loaded, errors, seek } = fixture((song, fresh) =>
    api.call("stream", { ...args, id: song.id, fresh }));
  await player.start(track(8));
  assert.equal(loaded[0].cached, true);
  assert.equal(calls, 1);
  seek(35);
  audio.currentTime = 35.875;
  audio.fail();
  await nextTurn();
  assert.deepEqual(requests, [[8, false], [8, true]]);
  assert.equal(audio.src, "https://cdn.example/2");
  assert.equal(loaded[1].quality, "lossless");
  audio.onloadedmetadata();
  assert.equal(audio.currentTime, 35.875);
  assert.equal(errors.length, 0);
  audio.fail();
  audio.fail();
  await nextTurn();
  assert.equal(calls, 2);
  assert.equal(errors.length, 1);
  assert.equal(player.pending, false);
  assert.equal(player.requested, false);
});

test("error during pending play retries even if the failed play promise doesn't settle", async () => {
  const { player, audio, requests, errors, started } = fixture(async (_song, fresh) => ({
    url: fresh ? "fresh" : "warm", cached: true, allowAudioCapture: true,
  }));
  const first = Promise.withResolvers();
  audio.onPlay = () => {
    if (audio.src === "warm") {
      audio.fail();
      return first.promise;
    }
  };
  await player.start(track(3));
  first.reject(new Error("late failure of the retired URL"));
  await nextTurn();
  assert.deepEqual(started, [3]);
  assert.deepEqual(requests, [[3, false], [3, true]]);
  assert.deepEqual(audio.plays, [["warm", "anonymous"], ["fresh", "anonymous"]]);
  assert.deepEqual(errors, []);
  audio.fail();
  assert.equal(errors.length, 1, "a stale cached flag on the fresh result cannot start a retry loop");
});

test("a rejected play with a media error retries, but a playback permission error does not", async () => {
  for (const mediaFailure of [true, false]) {
    const { player, audio, requests, errors } = fixture(async (_song, fresh) => ({
      url: fresh ? "new" : "old", cached: !fresh,
    }));
    audio.onPlay = async () => {
      if (audio.src !== "old") return;
      if (mediaFailure) audio.error = { code: 2 };
      throw new Error("play rejected");
    };
    await player.start(track(1));
    assert.equal(requests.length, mediaFailure ? 2 : 1);
    assert.equal(errors.length, mediaFailure ? 0 : 1);
  }
});

test("media-specific play rejections can precede the audio error event, including on resume", async () => {
  for (const name of ["NotSupportedError", "NetworkError", "NotAllowedError"]) {
    const { audio, player, requests, errors } = fixture(async (_song, fresh) =>
      ({ url: fresh ? "fresh" : "warm", cached: !fresh }));
    await player.start(track(8));
    player.pause();
    audio.onPlay = async () => {
      if (audio.src === "warm") throw new DOMException("play rejected", name);
    };
    await player.resume(track(8));
    const recover = name !== "NotAllowedError";
    assert.equal(requests.length, recover ? 2 : 1);
    assert.equal(errors.length, recover ? 0 : 1);
    assert.equal(audio.paused, !recover);
    if (recover) assert.equal(audio.src, "fresh");
  }
});

test("CORS redirects fall back to native audio only once and local sources never fetch a URL", async () => {
  const { player, audio, requests, errors } = fixture(async () => ({ url: "remote", allowAudioCapture: true }));
  audio.onPlay = async () => {
    if (audio.crossOrigin) {
      audio.error = { code: 4 };
      throw new Error("CORS");
    }
    audio.error = null;
  };
  await player.start(track(2));
  assert.deepEqual(audio.plays, [["remote", "anonymous"], ["remote", null]]);
  await player.start({ id: "local", url: "glassnote-local://audio/abc" });
  assert.deepEqual(requests, [[2, false]]);
  assert.equal(errors.length, 0);
  assert.equal(audio.src, "glassnote-local://audio/abc");
});

test("a missing local file cannot turn into a network lookup", async () => {
  const { player, audio, requests, errors } = fixture(async () => ({ url: "remote" }));
  await player.start(track("local-missing"));
  assert.deepEqual(requests, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /本地音频文件/);
  assert.equal(audio.src, "");
});

test("rapid next/previous, pause and disposal retire old attempts and late fresh retries", async () => {
  const outstanding = [];
  const { player, audio, requests, started, errors } = fixture(() => {
    const deferred = Promise.withResolvers();
    outstanding.push(deferred);
    return deferred.promise;
  });
  const first = player.start(track(1));
  const second = player.start(track(2));
  const back = player.start(track(1));
  outstanding[2].resolve({ url: "wanted", cached: true });
  outstanding[0].resolve({ url: "stale" });
  outstanding[1].reject(new Error("stale failure"));
  await Promise.all([first, second, back]);
  assert.equal(audio.src, "wanted");
  audio.fail();
  assert.equal(player.pending, true);
  player.pause();
  outstanding[3].resolve({ url: "cancelled" });
  await nextTurn();
  assert.equal(audio.src, "");
  assert.equal(audio.paused, true);
  const next = player.resume(track(1));
  player.dispose();
  outstanding[4].resolve({ url: "disposed" });
  await next;
  assert.deepEqual(started, [1]);
  assert.deepEqual(requests, [[1, false], [2, false], [1, false], [1, true], [1, false]]);
  assert.deepEqual(errors, []);
  assert.equal(getEventListeners(audio, "error").length, 0);
  assert.equal(audio.onloadedmetadata, null);
});

test("an error during pause cannot restart playback and resume won't reuse the broken source", async () => {
  const { player, audio, requests, errors } = fixture(async (_song, fresh) => ({ url: fresh ? "fresh" : "warm", cached: !fresh }));
  await player.start(track(3));
  player.pause();
  audio.fail();
  assert.equal(requests.length, 1);
  await player.resume(track(3));
  assert.equal(audio.src, "fresh");
  assert.deepEqual(requests, [[3, false], [3, true]]);
  assert.deepEqual(errors, []);
});

test("a retired metadata handler cannot seek a new source or consume its pending seek", async () => {
  const { audio, player, seek } = fixture(async song => ({ url: "song-" + song.id }));
  await player.start(track(4));
  const retired = audio.onloadedmetadata;
  await player.start(track(5));
  seek(51);
  retired();
  assert.equal(audio.currentTime, 0);
  audio.readyState = 0;
  audio.onloadedmetadata();
  assert.equal(audio.currentTime, 0);
  audio.readyState = 1;
  audio.onloadedmetadata();
  assert.equal(audio.currentTime, 51);
  assert.equal(audio.onloadedmetadata, null);
});

test("a media error racing a resolved play promise still starts exactly one fresh attempt", async () => {
  const { audio, player, requests, errors, started } = fixture(async (_song, fresh) =>
    ({ url: fresh ? "fresh" : "warm", cached: !fresh }));
  audio.onPlay = () => {
    if (audio.src === "warm") queueMicrotask(() => queueMicrotask(() => audio.fail()));
  };
  await player.start(track(6));
  assert.deepEqual(requests, [[6, false], [6, true]]);
  assert.deepEqual(started, [6]);
  assert.deepEqual(errors, []);
});

function globalValue(t, key, value) {
  const before = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, key, before);
    else delete globalThis[key];
  });
}

test("only uninterrupted, visible online playback drives prefetch and TTL renewal, without timers or RAF", t => {
  const forbidden = () => assert.fail("idle scheduler must use native media events only");
  const window = Object.assign(new EventTarget(), { setTimeout: forbidden, setInterval: forbidden, requestAnimationFrame: forbidden });
  const document = Object.assign(new EventTarget(), { hidden: false });
  const navigator = { onLine: true };
  for (const [key, value] of Object.entries({ window, document, navigator, setTimeout: forbidden,
    setInterval: forbidden, requestAnimationFrame: forbidden })) globalValue(t, key, value);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const audio = new AudioStub();
  const warmed = [];
  const tick = (elapsed = 2000) => {
    now += elapsed;
    audio.dispatchEvent(new Event("timeupdate"));
  };
  const stop = afterStablePlayback(audio, signal => { warmed.push(signal); });
  t.after(() => syncWindowVisibility({ visible: true }));
  tick();
  audio.paused = false;
  audio.dispatchEvent(new Event("playing"));
  tick(500);
  audio.currentTime = 180;
  audio.dispatchEvent(new Event("seeking"));
  tick();
  audio.readyState = 2;
  tick();
  audio.readyState = 4;
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  tick();
  document.hidden = false;
  syncWindowVisibility({ minimized: true, visible: true });
  tick();
  tick();
  syncWindowVisibility({ minimized: false, visible: false });
  tick();
  syncWindowVisibility({ minimized: false, visible: true });
  navigator.onLine = false;
  window.dispatchEvent(new Event("offline"));
  tick();
  tick();
  navigator.onLine = true;
  tick();
  tick(1249);
  assert.equal(warmed.length, 0);
  tick(1);
  assert.equal(warmed.length, 1);
  tick(480000 - 1);
  assert.equal(warmed.length, 1);
  tick(1);
  assert.equal(warmed.length, 2);
  assert.equal(warmed[0].aborted, true);
  syncWindowVisibility({ minimized: true });
  assert.equal(warmed[1].aborted, true);
  syncWindowVisibility({ minimized: false });
  tick();
  tick();
  assert.equal(warmed.length, 3);
  audio.paused = true;
  audio.dispatchEvent(new Event("pause"));
  assert.equal(warmed[2].aborted, true);
  stop();
  audio.paused = false;
  tick();
  tick();
  assert.equal(warmed.length, 3);
  for (const event of ["playing", "pause", "ended", "error", "timeupdate", "seeking", "waiting", "emptied"])
    assert.equal(getEventListeners(audio, event).length, 0);
  assert.equal(getEventListeners(window, "offline").length, 0);
  assert.equal(getEventListeners(document, "visibilitychange").length, 0);
});

test("revisiting a warm URL renews at its original expiry and ignores a retired lookahead's late response", async t => {
  globalValue(t, "window", new EventTarget());
  globalValue(t, "document", Object.assign(new EventTarget(), { hidden: false }));
  globalValue(t, "navigator", { onLine: true });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(Date, "now", () => 1000000 + now);
  const audio = new AudioStub();
  audio.paused = false;
  let requests = 0, cancelled = 0;
  const late = Promise.withResolvers();
  const api = async action => {
    if (action === "stream") return ++requests === 1 ? late.promise : Date.now() + 4000;
  };
  const stop = afterStablePlayback(audio, signal =>
    warmTrack({ id: 5 }, "standard", api, signal, () => cancelled++));
  t.after(stop);
  const tick = async elapsed => {
    now += elapsed;
    audio.dispatchEvent(new Event("timeupdate"));
    await nextTurn();
  };
  await tick(1250);
  audio.dispatchEvent(new Event("seeking"));
  assert.equal(cancelled, 1);
  await tick(0);
  await tick(1250);
  assert.equal(requests, 2);
  late.resolve(Date.now() + 480000);
  await tick(3999);
  assert.equal(requests, 2);
  await tick(1);
  assert.equal(requests, 3);
  assert.equal(cancelled, 1, "completed warmups retain no transport cancellation callback");
});

test("artwork is decoded anonymously at low priority, and cancellation detaches the outstanding load", async t => {
  const images = [];
  globalValue(t, "Image", class {
    constructor() { images.push(this); }
    set src(url) { this.url = url; this.cors = this.crossOrigin; }
    decode() { this.job = Promise.withResolvers(); return this.job.promise; }
    removeAttribute(name) { assert.equal(name, "src"); this.url = undefined; this.job.reject(new Error("cancelled")); }
  });
  const calls = [];
  const api = async (action, args) => { calls.push([action, args]); throw new Error("warmup rejected"); };
  const first = new AbortController();
  warmTrack(track(12), "lossless", api, first.signal);
  assert.deepEqual(calls, [["stream", { id: 12, quality: "lossless", prefetch: true }], ["lyrics", { id: 12, prefetch: true }]]);
  assert.equal(images[0].cors, "anonymous");
  assert.equal(images[0].fetchPriority, "low");
  assert.equal(images[0].decoding, "async");
  first.abort();
  assert.equal(images[0].url, undefined);
  warmTrack(track(13), "standard", api, first.signal);
  const second = new AbortController();
  warmTrack({ ...track(13), url: "glassnote-local://audio/13" }, "standard", api, second.signal);
  warmTrack({ ...track(14), localPath: "local.mp3" }, "standard", api, second.signal);
  warmTrack(track("local-invalid"), "standard", api, second.signal);
  assert.equal(calls.length, 2);
  warmTrack({ ...track(15), artwork: "http://example.test/insecure" }, "standard", api, second.signal);
  assert.equal(images.length, 1);
  warmTrack(track(16), "standard", api, second.signal);
  images[1].job.resolve();
  await nextTurn();
  assert.equal(getEventListeners(second.signal, "abort").length, 0);
  second.abort();
  assert.equal(images[1].url, track(16).artwork, "successful decodes keep no abort handler");
});
