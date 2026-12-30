"use strict";
// Offline Electron regression for the home recommendation refresh flow.
// Only API IPC is stubbed; this exercises the built app, preload, React, and UI.
// Run after npm run build: node tests/home-refresh-renderer.cjs
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

function playlists(prefix, count = 10, firstId = 1000) {
  return Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    name: `${prefix} ${index + 1}`,
    artwork: "",
    description: "offline recommendation fixture",
    trackCount: 32 + index,
  }));
}

async function main() {
  const root = path.resolve(__dirname, "..");
  await fs.access(path.join(root, "dist", "index.html"));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-home-refresh-"));
  const priorRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
  delete process.env.ELECTRON_RUN_AS_NODE;
  const env = { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  const checks = [];
  try {
    app = await electron.launch({
      args: [root, "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
      cwd: root,
      env,
      timeout: 30000,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(7000);

    await app.evaluate(({ ipcMain }) => {
      const control = { calls: [] };
      globalThis.__homeRefreshTest = control;
      ipcMain.removeHandler("glassnote:api");
      ipcMain.handle("glassnote:api", (_event, action, args = {}) => {
        if (action === "profile") return null;
        if (action !== "home" && action !== "discover" && action !== "playlist")
          throw new Error(`Unexpected offline API action: ${action}`);
        return new Promise((resolve, reject) => {
          control.calls.push({ action, args, resolve, reject });
        });
      });
    });
    await page.reload();

    const waitCalls = async (count) => {
      await app.evaluate(async (_electron, expected) => {
        for (let attempt = 0; attempt < 300; attempt++) {
          if (globalThis.__homeRefreshTest?.calls.length >= expected) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(`Timed out waiting for ${expected} home API calls`);
      }, count);
      return app.evaluate((_electron, index) => {
        const { action, args } = globalThis.__homeRefreshTest.calls[index];
        return { action, args };
      }, count - 1);
    };
    const resolveCall = (index, data) => app.evaluate((_electron, value) => {
      globalThis.__homeRefreshTest.calls[value.index].resolve(value.data);
    }, { index, data });
    const rejectCall = (index, message) => app.evaluate((_electron, value) => {
      globalThis.__homeRefreshTest.calls[value.index].reject(new Error(value.message));
    }, { index, message });
    const visibleCards = () => page.locator(".media-grid .media-card strong").allTextContents();
    const currentCalls = () => app.evaluate(() => globalThis.__homeRefreshTest.calls.map(({ action, args }) => ({ action, args })));

    const firstRequest = await waitCalls(1);
    assert.equal(firstRequest.action, "home");
    assert.deepEqual(firstRequest.args, {});
    const firstBatch = playlists("初始推荐", 10, 1000);
    await resolveCall(0, { playlists: firstBatch, tracks: [] });
    await page.getByRole("heading", { name: "首页", exact: true }).waitFor();
    await page.getByText("初始推荐 1", { exact: true }).waitFor();
    assert.deepEqual(await visibleCards(), firstBatch.map((item) => item.name));
    checks.push("initial ten recommendation cards load in the real Electron renderer");

    await page.getByRole("button", { name: "刷新推荐", exact: true }).click();
    const refresh = await waitCalls(2);
    assert.equal(refresh.action, "home");
    assert.equal(refresh.args.refresh, true);
    assert.deepEqual(refresh.args.excludePlaylistIds, firstBatch.map((item) => item.id));
    await page.getByText("正在换一批…", { exact: true }).waitFor();
    assert.deepEqual(await visibleCards(), firstBatch.map((item) => item.name), "pending refresh preserves the old cards");
    const refreshButton = page.getByRole("button", { name: "刷新推荐", exact: true });
    assert.equal(await refreshButton.isDisabled(), true);
    await refreshButton.click({ force: true });
    await page.waitForTimeout(100);
    assert.equal((await currentCalls()).length, 2, "a pending refresh cannot be re-entered");
    const secondBatch = playlists("新推荐", 10, 2000);
    await resolveCall(1, {
      playlists: secondBatch,
      tracks: [],
      recommendationRefresh: { changed: true, newCount: 10, source: "personalized", message: "已换入 10 个新推荐歌单" },
    });
    await page.getByText("新推荐 1", { exact: true }).waitFor();
    assert.deepEqual(await visibleCards(), secondBatch.map((item) => item.name));
    await page.getByRole("status").filter({ hasText: "已换入 10 个新推荐歌单" }).waitFor();
    checks.push("refresh passes exclusions, prevents re-entry, preserves cards while pending, then replaces cards and announces success");

    await refreshButton.click();
    const unchangedCall = await waitCalls(3);
    assert.equal(unchangedCall.args.refresh, true);
    assert.deepEqual(unchangedCall.args.excludePlaylistIds, secondBatch.map((item) => item.id));
    const reordered = [...secondBatch].reverse();
    await resolveCall(2, {
      playlists: reordered,
      tracks: [],
      recommendationRefresh: { changed: false, newCount: 0, source: "discover", message: "网易云暂时没有返回新歌单，已保留当前内容" },
    });
    await page.getByRole("status").filter({ hasText: "没有返回新歌单" }).waitFor();
    assert.deepEqual(await visibleCards(), secondBatch.map((item) => item.name), "unchanged response must retain the existing order");
    checks.push("changed:false keeps existing cards and shows the upstream no-new-results message");

    await refreshButton.click();
    await waitCalls(4);
    assert.deepEqual(await visibleCards(), secondBatch.map((item) => item.name));
    await rejectCall(3, "离线测试：刷新失败");
    await page.getByRole("status").filter({ hasText: "离线测试：刷新失败" }).waitFor();
    assert.deepEqual(await visibleCards(), secondBatch.map((item) => item.name), "network error preserves old cards");
    checks.push("failed refresh preserves cards and shows its error");

    const offset = await page.locator(".page-scroll").evaluate(el => { el.scrollTop = 175; return el.scrollTop; });
    assert.ok(offset > 0);
    await page.getByRole("button", { name: "发现", exact: true }).click();
    const discoverInitialCall = await waitCalls(5);
    assert.equal(discoverInitialCall.action, "discover");
    await resolveCall(4, { playlists: playlists("发现旧歌单", 10, 3000), tracks: [] });
    await page.getByRole("heading", { name: "发现", exact: true }).waitFor();
    await page.getByText("发现旧歌单 1", { exact: true }).waitFor();

    await page.getByRole("button", { name: "刷新推荐", exact: true }).click();
    const staleHomeRequest = await waitCalls(6);
    assert.equal(staleHomeRequest.action, "discover");
    assert.equal(staleHomeRequest.args.refresh, true);
    await page.getByRole("button", { name: "首页", exact: true }).click();
    await page.getByText("新推荐 1", { exact: true }).waitFor();
    assert.equal(await page.locator(".page-scroll").evaluate(el => el.scrollTop), offset);
    assert.equal((await currentCalls()).length, 6, "fresh feed has no second request");
    await resolveCall(5, {
      playlists: playlists("过期发现响应", 10, 4000),
      tracks: [],
      recommendationRefresh: { changed: true, newCount: 10, source: "personalized", message: "旧路由响应" },
    });
    await page.waitForTimeout(120);
    assert.deepEqual(await visibleCards(), secondBatch.map((item) => item.name), "stale home/discover response cannot overwrite the active route");
    assert.equal(await page.getByRole("status").filter({ hasText: "旧路由响应" }).count(), 0, "stale response cannot toast after route changes");
    checks.push("cached feed restores scroll position and layout, late responses never overwrite the active route");
    await page.locator(".media-card").first().click();
    const detailRequest = await waitCalls(7);
    assert.equal(detailRequest.action, "playlist");
    assert.equal(detailRequest.args.id, secondBatch[0].id, "a reused card opens the refreshed playlist");
    await resolveCall(6, { playlist: secondBatch[0], tracks: [] });
    await page.locator(".detail-hero").waitFor();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await page.locator(".media-grid").waitFor();
    await page.getByRole("button", { name: "前进", exact: true }).click();
    await page.locator(".detail-hero").waitFor();
    assert.equal((await currentCalls()).length, 7, "back and forward reuse both cached pages");
    checks.push("playlist details and home survive history navigation without reloading");

    // Age the renderer cache without delaying the test or changing the host clock.
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 301000;
    });
    await page.getByRole("button", { name: "返回", exact: true }).click();
    const revalidation = await waitCalls(8);
    assert.equal(revalidation.action, "home");
    assert.deepEqual(revalidation.args, {});
    assert.deepEqual(await visibleCards(), secondBatch.map(item => item.name));
    assert.equal(await page.locator(".skeleton-grid").count(), 0);
    assert.equal(await page.getByText("正在换一批…", { exact: true }).count(), 0);
    await refreshButton.click();
    const manual = await waitCalls(9);
    assert.equal(manual.args.refresh, true);
    const lastBatch = playlists("手动换批", 10, 5000);
    await resolveCall(8, { playlists: lastBatch, tracks: [] });
    await page.getByText("手动换批 1", { exact: true }).waitFor();
    await resolveCall(7, { playlists: firstBatch, tracks: [] });
    await page.waitForTimeout(120);
    assert.deepEqual(await visibleCards(), lastBatch.map(item => item.name));
    checks.push("stale pages refresh silently and a later explicit refresh takes priority over that response");

    console.log(JSON.stringify({ homeRefreshRenderer: "passed", productionElectronRenderer: true, outboundNetworkBlocked: true, checks }, null, 2));
  } catch (error) {
    console.error("Completed checks:", JSON.stringify(checks));
    if (app) {
      try {
        const page = await app.firstWindow();
        console.error("Renderer diagnostic:", JSON.stringify(await page.evaluate(() => ({
          route: document.querySelector(".home-heading h1")?.textContent,
          cards: [...document.querySelectorAll(".media-grid .media-card strong")].map((el) => el.textContent),
          loading: document.querySelector(".recommendation-status")?.textContent,
          toast: document.querySelector(".toast")?.textContent,
          errors: document.querySelector(".error-state")?.textContent,
        }))));
        console.error("IPC diagnostic:", JSON.stringify(await app.evaluate(() => globalThis.__homeRefreshTest?.calls.map(({ action, args }) => ({ action, args })))));
      } catch {}
    }
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
    if (priorRunAsNode !== undefined) process.env.ELECTRON_RUN_AS_NODE = priorRunAsNode;
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
