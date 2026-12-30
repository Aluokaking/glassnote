"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

// bridge.ts reads the optional desktop bridge at module initialization.
globalThis.window = {};
const { createPageCache } = require("../src/usePageCache.ts");
delete globalThis.window;

test("pages promote fresh and pending revisits, never promote stale completions", async () => {
  const pages = createPageCache(2);
  const first = Promise.withResolvers();
  let calls = 0;
  const load = key => pages.load(key, async () => { calls++; return key; });
  const pending = pages.load("a", () => first.promise);
  await load("b");
  const snapshot = pages.read("b");
  await load("a");
  assert.equal(calls, 1, "the pending page did not issue a second request");
  await load("c");
  assert.equal(pages.read("b"), undefined);
  first.resolve("a");
  await pending;
  assert.equal(pages.read("a").data, "a");
  await load("b");
  assert.equal(pages.read("a"), undefined, "the late completion didn't change recency");
  await load("c");
  assert.equal(calls, 3);
  await load("d");
  assert.equal(pages.read("b"), undefined);
  assert.equal(pages.read("c").data, "c");
  assert.equal(snapshot.data, "b");
});

test("manual refresh overtakes background revalidation while preserving content and suppressing re-entry", async t => {
  const pages = createPageCache(2);
  let clock = 1000000;
  t.mock.method(Date, "now", () => clock);
  await pages.load("home", async () => "old");
  clock += 300000;
  const background = Promise.withResolvers();
  const manual = Promise.withResolvers();
  const stale = pages.load("home", () => background.promise);
  assert.equal(pages.read("home").pending, "background");
  const refresh = pages.load("home", previous => {
    assert.equal(previous, "old");
    return manual.promise;
  }, true);
  assert.equal(pages.read("home").pending, "load");
  assert.equal(pages.read("home").data, "old");
  let duplicate = false;
  await pages.load("home", async () => { duplicate = true; }, true);
  assert.equal(duplicate, false);
  manual.resolve("new");
  assert.deepEqual(await refresh, { data: "new" });
  background.reject(new Error("stale error"));
  assert.equal(await stale, undefined);
  assert.equal(pages.read("home").data, "new");
  assert.equal(pages.read("home").error, undefined);
  clock -= 100;
  await pages.load("home", async () => "clock rollback");
  assert.equal(pages.read("home").data, "clock rollback");
});

test("reset and eviction retire pending requests without replacing an active page or notifying stale listeners", async () => {
  const pages = createPageCache(1);
  let notifications = 0;
  const unsubscribe = pages.subscribe(() => notifications++);
  const first = Promise.withResolvers();
  const pending = pages.load("playlist:1", () => first.promise);
  await pages.load("artist:2", async () => "artist");
  const snapshot = pages.read("artist:2");
  first.resolve("removed");
  assert.equal(await pending, undefined);
  assert.equal(snapshot, pages.read("artist:2"));
  assert.equal(notifications, 3);
  const second = Promise.withResolvers();
  const oldAccount = pages.load("artist:2", () => second.promise, true);
  pages.reset();
  assert.equal(pages.read("artist:2"), undefined);
  unsubscribe();
  await pages.load("artist:2", async () => "new account");
  second.resolve("old account");
  assert.equal(await oldAccount, undefined);
  assert.equal(pages.read("artist:2").data, "new account");
  assert.equal(notifications, 5);
});

test("failed refresh keeps the last good data, exposes an error, and permits retry", async () => {
  const pages = createPageCache(2);
  await pages.load("home", async () => [1]);
  const fail = await pages.load("home", async () => { throw new Error("offline"); }, true);
  assert.deepEqual(fail, { error: "offline" });
  assert.deepEqual(pages.read("home").data, [1]);
  await pages.load("home", async () => [2], true);
  assert.deepEqual(pages.read("home").data, [2]);
  assert.equal(pages.read("home").error, undefined);
});
