"use strict";
// Run after npm run dist. Never use the current Windows user's GlassNote profile.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { _electron: electron, chromium } = require("playwright");
const { version } = require("../package.json");
const root = path.resolve(__dirname, "..");
const portable = "GlassNote-Windows-" + version + "-portable.exe";

async function verifyBrand(page) {
  assert.equal(await page.title(), "GlassNote");
  assert.equal(await page.locator(".titlebar-brand span").first().textContent(), "GlassNote");
  const icon = page.locator(".titlebar-brand img");
  assert.equal(await icon.getAttribute("src"), "./glassnote.png");
  assert.deepEqual(await icon.evaluate(async image => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }), [512, 512]);
}

async function verify(profile, executablePath, expectedScale, nextScale) {
  const packaged = !!executablePath;
  const env = {
    ...process.env,
    NODE_ENV: "test",
    GLASSNOTE_TEST_USER_DATA: packaged ? path.join(profile, "unused") : profile,
    GLASSNOTE_TEST_RENDERER_ENTRY: "",
    GLASSNOTE_DEV_URL: packaged ? "http://127.0.0.1:1/" : "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const instance = await electron.launch({
    executablePath,
    args: packaged ? ["--user-data-dir=" + profile] : [root],
    cwd: packaged ? path.dirname(executablePath) : root,
    env,
    timeout: 45000,
  });
  try {
    const page = await instance.firstWindow({ timeout: 20000 });
    page.setDefaultTimeout(15000);
    const info = await instance.evaluate(({ app, session }) => ({
      packaged: app.isPackaged,
      version: app.getVersion(),
      profile: app.getPath("userData"),
      session: app.getPath("sessionData"),
      partition: session.fromPartition("persist:glassnote-netease").getStoragePath(),
      resources: process.resourcesPath,
    }));
    assert.equal(info.packaged, packaged);
    assert.equal(info.version, version);
    assert.equal(info.profile, profile);
    assert.equal(info.session, profile);
    assert.equal(path.dirname(path.dirname(info.partition)), profile);
    if (packaged) {
      await page.waitForURL(/\/resources\/app\.asar\/dist\/index\.html$/i);
      assert.match(page.url(), /\/resources\/app\.asar\/dist\/index\.html$/i);
      for (const name of ["glassnote.png", "licenses/NOTICE.md", "licenses/LICENSE", "licenses/liquid-glass.txt"])
        await fs.access(path.join(info.resources, name));
    }
    await page.waitForFunction(scale => document.documentElement.dataset.fontScale === String(scale), expectedScale);
    await page.locator(".bottom-player").waitFor();
    await verifyBrand(page);
    const state = await page.evaluate(() => window.glassnote.loadState());
    assert.equal(state.preferences.quality, "lossless");
    assert.equal(state.preferences.closeToTray, false);
    assert.equal(state.local[0].name, "测试音乐");
    assert.match(state.local[0].url, /^glassnote-local:\/\/audio\//);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator(".bottom-player[data-webgl-state=ready] > canvas").waitFor();
    await page.keyboard.press("Control+,");
    const slider = page.getByRole("slider", { name: "全局字体大小" });
    assert.equal(await slider.inputValue(), String(expectedScale));
    await slider.press(nextScale === 130 ? "End" : "Home");
    await page.waitForFunction(scale => document.documentElement.dataset.fontScale === String(scale), nextScale);
    console.log(packaged ? "Packaged app" : "Development build", "loaded", expectedScale, "->", nextScale);
    return info.partition;
  } finally {
    await instance.close();
  }
}

// NSIS does not forward Electron's stderr to Playwright. Use the renderer
// endpoint created for this temporary profile only, then close through the UI.
async function verifyStandalone(exe, profile) {
  const endpoint = path.join(profile, "DevToolsActivePort");
  await fs.rm(endpoint, { force: true });
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(GLASSNOTE_|ELECTRON_|NODE_)/i.test(key)) delete env[key];
  }
  // Desktop tools can leak this flag into their child processes.
  env.ELECTRON_RUN_AS_NODE = "1";
  const launchTime = Date.now();
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const child = spawn(exe, ["--user-data-dir=" + profile, "--remote-debugging-port=0"], {
    cwd: path.dirname(exe), env, windowsHide: true, stdio: "ignore",
  });
  const exit = once(child, "exit");
  let browser, page;
  try {
    const deadline = Date.now() + 45000;
    let port;
    do {
      assert.equal(child.exitCode, null, "Launcher exited early");
      await delay(25);
      port = (await fs.readFile(endpoint, "utf8").catch(() => "")).split(/\r?\n/)[0];
    } while (!port && Date.now() < deadline);
    assert.match(port, /^\d+$/);
    const endpointMs = elapsed();
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 10000 });
    const context = browser.contexts()[0];
    page = context.pages()[0] || await context.waitForEvent("page", { timeout: 10000 });
    page.setDefaultTimeout(15000);
    await page.waitForURL(/\/resources\/app\.asar\/dist\/index\.html$/i);
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "85");
    await page.waitForFunction(() => !document.hidden && document.querySelector(".sidebar .nav-item")?.offsetWidth > 0);
    const shellMs = elapsed();
    await verifyBrand(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator(".bottom-player[data-webgl-state=ready] > canvas").waitFor();
    assert.equal(await page.evaluate(() => window.glassnote.version), version);
    const glassMs = elapsed();
    const paintTime = await page.evaluate(() => {
      const paint = performance.getEntriesByName("first-contentful-paint")[0];
      return paint && Math.round(performance.timeOrigin + paint.startTime);
    });
    console.log(path.basename(exe), { endpointMs, paintMs: paintTime && paintTime - launchTime, shellMs, glassMs });
  } finally {
    if (page && !page.isClosed())
      await page.evaluate(() => { void window.glassnote.window("close"); }).catch(() => {});
    await browser?.close();
    const timer = setTimeout(() => child.kill(), 15000);
    try {
      const [code] = await exit;
      assert.equal(code, 0, "Launcher must exit cleanly");
    } finally {
      clearTimeout(timer);
    }
  }
}

async function main() {
  assert.equal(process.platform, "win32");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-win-"));
  const profile = path.join(dir, "测试 用户");
  const exe = path.join(dir, portable);
  try {
    await fs.copyFile(path.join(root, "release", portable), exe);
    await fs.mkdir(profile);
    const localPath = path.join(profile, "测试音乐.wav");
    await fs.writeFile(localPath, Buffer.alloc(44));
    const stateFile = path.join(profile, "state.json");
    await fs.writeFile(stateFile, JSON.stringify({
      preferences: {
        fontScale: 105, volume: 0, materialTheme: "liquid",
        closeToTray: false, quality: "lossless", reduceMotion: false,
      },
      local: [{ id: "fixture", name: "测试音乐", localPath }],
    }));
    const partition = await verify(profile, undefined, 105, 130);
    const unpacked = path.join(root, "release", "win-unpacked", "GlassNote.exe");
    assert.equal(await verify(profile, unpacked, 130, 85), partition);
    assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).preferences.fontScale, 85);
    await verifyStandalone(exe, profile);
    console.log("Shared profile, NetEase partition path, local library, WebGL and settings persistence passed.");
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}

module.exports = { verifyStandalone };
if (require.main === module) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
