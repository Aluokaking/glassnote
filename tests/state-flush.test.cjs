"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { restoreState } = require("../main/shell-utils.cjs");
const { createStateFlusher, createStateWriter, readJson } = require("../main/state-flush.cjs");

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("state reader and writer accept exactly 8 MiB of UTF-8 and reject one byte more", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-size-"));
  try {
    const file = path.join(directory, "state.json");
    const max = 8 * 1024 * 1024;
    const budget = max - Buffer.byteLength(JSON.stringify({ name: "" }), "utf8");
    const name = "曲".repeat(Math.floor(budget / 3)) + "x".repeat(budget % 3);
    const writer = createStateWriter((json) => fs.writeFile(file, json, "utf8"));
    await writer.save({ name });
    assert.equal((await fs.stat(file)).size, max);
    assert.equal(readJson(file).value.name, name);

    const tooLarge = { name: name + "!" };
    const json = JSON.stringify(tooLarge);
    assert.ok(json.length < max);
    assert.equal(Buffer.byteLength(json, "utf8"), max + 1);
    assert.throws(() => writer.save(tooLarge), /too large/);
    await writer.drain();
    assert.equal((await fs.stat(file)).size, max);
    await fs.writeFile(file, json, "utf8");
    assert.deepEqual(readJson(file).value, {});
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("oversized merged Chinese track lists leave the previous snapshot intact", async () => {
  const name = "歌".repeat(500);
  const tracks = Array.from({ length: 1000 }, (_, id) => ({ id, name, artist: name, album: name }));
  const writes = [];
  const writer = createStateWriter((json) => writes.push(json));
  const store = await restoreState({ position: 1, local: tracks }, {
    localFiles: new Map(), write: writer.save,
  });
  // Either list fits by itself, but omitting local must retain it in the byte budget.
  assert.throws(() => store.save({ position: 2, queue: tracks }), /too large/);
  assert.equal(store.load().position, 1);
  assert.equal(store.load().queue, undefined);
  await store.save({ position: 3 });
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0]).local.length, tracks.length);
});

test("state writes deduplicate only successful commits in queue order and serialize once", async () => {
  const a = { position: 1 };
  const b = { position: 2 };
  const writes = [];
  let attempts = 0;
  let serialized = 0;
  const writer = createStateWriter(async (json) => {
    if (++attempts === 1) throw new Error("disk full");
    writes.push(json);
  }, JSON.stringify(a));
  await writer.save(a);
  assert.equal(attempts, 0);
  await assert.rejects(writer.save(b), /disk full/);
  await Promise.all([
    writer.save({ toJSON() { serialized++; return b; } }),
    writer.save(b),
    writer.save(a),
    writer.save(a),
    writer.drain(),
  ]);
  assert.equal(serialized, 1);
  assert.deepEqual(writes, [JSON.stringify(b), JSON.stringify(a)]);
});

test("close flush saves a preference changed before the normal debounce and waits for disk", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-flush-"));
  try {
    const file = path.join(directory, "state.json");
    await fs.writeFile(file, JSON.stringify({ preferences: { fontScale: 100 } }));
    const release = deferred();
    const latest = { preferences: { fontScale: 125, theme: "light", lyricRomanization: true } };
    let write = Promise.resolve();
    const flusher = createStateFlusher({
      requestSnapshot(requestId) {
        write = release.promise.then(() => fs.writeFile(file, JSON.stringify(latest)));
        void write.then(() => flusher.acknowledge(requestId));
        return true;
      },
      drainWrites: () => write,
    });
    let finished = false;
    const flush = flusher.flush().then((value) => { finished = true; return value; });
    await nextTurn();
    assert.equal(finished, false);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).preferences.fontScale, 100);
    release.resolve();
    assert.equal(await flush, true);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), latest);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("concurrent close and quit share a snapshot; stale acknowledgements cannot release it", async () => {
  const requests = [];
  let drained = 0;
  const flusher = createStateFlusher({
    requestSnapshot: (requestId) => requests.push(requestId),
    drainWrites: async () => { drained++; },
  });
  const closing = flusher.flush();
  assert.equal(flusher.flush(), closing);
  assert.equal(requests.length, 1);
  assert.equal(flusher.acknowledge(requests[0] + 1), false);
  assert.equal(flusher.acknowledge(requests[0]), true);
  assert.equal(await closing, true);
  assert.equal(drained, 1);
  const later = flusher.flush();
  assert.equal(flusher.acknowledge(requests[0]), false);
  flusher.acknowledge(requests[1]);
  await later;
  assert.equal(drained, 2);
});

test("a missing or hung renderer still drains queued writes within the response deadline", async () => {
  let drained = 0;
  for (const requestSnapshot of [() => false, () => true, () => { throw new Error("destroyed"); }]) {
    const flusher = createStateFlusher({ requestSnapshot, drainWrites: async () => { drained++; }, timeout: 10 });
    assert.equal(await flusher.flush(), false);
    assert.equal(flusher.acknowledge(1), false);
  }
  assert.equal(drained, 3);
});

test("disk errors are reported and do not prevent a later flush attempt", async () => {
  let writes = 0;
  const flusher = createStateFlusher({
    requestSnapshot: () => false,
    drainWrites: async () => { if (++writes === 1) throw new Error("disk full"); },
  });
  await assert.rejects(flusher.flush(), /disk full/);
  assert.equal(await flusher.flush(), false);
  assert.equal(writes, 2);
});

test("a negative renderer acknowledgement drains disk writes and reports failure", async () => {
  let drained = false;
  const flusher = createStateFlusher({
    requestSnapshot: id => flusher.acknowledge(id, false),
    drainWrites: async () => { drained = true; },
  });
  assert.equal(await flusher.flush(), false);
  assert.equal(drained, true);
});

test("position checkpoints are tiny, restore across restarts and cannot outlive their snapshot", async () => {
  const snapshots = [], checkpoints = [];
  const writer = createStateWriter(json => snapshots.push(json), undefined, json => checkpoints.push(json));
  const options = { localFiles: new Map(), write: writer.save, writePosition: writer.savePosition };
  const store = restoreState({}, options);
  const queue = Array.from({ length: 5000 }, (_, id) => ({ id, name: "Song " + id }));
  await store.save({ queue, currentIndex: 7, currentId: 7, position: 10, preferences: { theme: "dark" } });
  const positions = [25, 40, 55].map(value => store.savePosition(value));
  await writer.drain();
  await Promise.all(positions);
  assert.equal(snapshots.length, 1);
  assert.equal(checkpoints.length, 3);
  assert.ok(checkpoints.every(json => json.length < 128 && !json.includes("queue")));
  assert.equal(store.load().position, 55);
  const checkpoint = JSON.parse(checkpoints.at(-1));
  const restart = () => restoreState(JSON.parse(snapshots.at(-1)), { ...options, checkpoint }).load();
  assert.equal(restart().position, 55);
  await store.save({ queue, currentIndex: 7, currentId: 7, position: 1 });
  assert.equal(restart().position, 1);
  assert.throws(() => store.savePosition(NaN));
});

test("preload acknowledges a shutdown snapshot only after the renderer save settles", async () => {
  const ipc = new EventEmitter();
  const acknowledgements = [];
  ipc.invoke = async (...args) => { acknowledgements.push(args); };
  let bridge;
  const source = await fs.readFile(path.join(__dirname, "../main/preload.cjs"), "utf8");
  vm.runInNewContext(source, {
    require: (name) => {
      assert.equal(name, "electron");
      return { ipcRenderer: ipc, contextBridge: { exposeInMainWorld(_name, value) { bridge = value; } } };
    },
  });
  assert.equal(bridge.version, "Dev");
  const saved = deferred();
  const unsubscribe = bridge.onStateFlush(() => saved.promise);
  ipc.emit("glassnote:state:flush", {}, 41);
  await nextTurn();
  assert.deepEqual(acknowledgements, []);
  saved.resolve();
  await nextTurn();
  assert.deepEqual(acknowledgements, [["glassnote:state:flushed", 41, true]]);
  unsubscribe();
  for (const handler of [async () => false, async () => { throw new Error("failed"); }]) {
    const stop = bridge.onStateFlush(handler);
    ipc.emit("glassnote:state:flush", {}, 42);
    await nextTurn();
    assert.deepEqual(acknowledgements.at(-1), ["glassnote:state:flushed", 42, false]);
    stop();
  }
  assert.equal(ipc.listenerCount("glassnote:state:flush"), 0);
  assert.throws(() => bridge.onStateFlush(null), /must be a function/);
});
