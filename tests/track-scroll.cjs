"use strict";
// Offline Electron test. Set GLASSNOTE_RECORD_SCROLL=1 to also record this test window.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { _electron: electron } = require("playwright");

async function main() {
  const root = path.resolve(__dirname, "..");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-scroll-"));
  const theme = process.argv.includes("--dark") ? "dark" : "light";
  const dir = path.join(root, "test-results", "track-scroll", theme);
  const boot = path.join(profile, "boot.html");
  let app, video;
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(boot, "<!doctype html><title>GlassNote</title>");
    await fs.writeFile(path.join(profile, "window.json"), JSON.stringify({ width: 1280, height: 820 }));
    await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({
      preferences: { theme, materialTheme: "liquid", volume: 0.46, closeToTray: false, fontScale: theme === "dark" ? 130 : 100 },
      queue: [{ id: 1001, name: "月亮与潮汐", artist: "晚风乐队", duration: 205 }], currentId: 1001, currentIndex: 0,
    }));
    const env = { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot, GLASSNOTE_DEV_URL: "" };
    delete env.ELECTRON_RUN_AS_NODE;
    const recordVideo = process.env.GLASSNOTE_RECORD_SCROLL ? { dir, size: { width: 1280, height: 820 } } : undefined;
    app = await electron.launch({ args: [root], cwd: root, env, recordVideo });
    const page = await app.firstWindow();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    video = page.video();
    page.setDefaultTimeout(15000);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await app.evaluate(({ ipcMain, session }) => {
      session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, cb) => cb({ cancel: true }));
      ipcMain.removeHandler("glassnote:api");
      const covers = Array.from({ length: 16 }, (_, i) => "data:image/svg+xml," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(' + i*43 + ',38%,40%)"/><circle cx="40" cy="26" r="14" fill="#fff2bf"/><path d="M0 28L18 23L50 49L64 30V64H0Z" fill="#172034"/></svg>'));
      const playlist = { id: 33, name: "城市漫游", artwork: covers[6] };
      const tracks = Array.from({ length: 500 }, (_, i) => ({
        id: 1001+i, duration: 205+i%60, artist: ["晚风乐队", "林间", "木棉", "小野川"][i%4], album: "日落时分",
        artwork: covers[i%16], name: ["月亮与潮汐", "周末来信", "夏日列车", "雨声", "浅蓝", "海岸线", "转角", "晨光"][i%8] + " · " + (i+1),
      }));
      ipcMain.handle("glassnote:api", (_, action) => {
        if (action === "home") return { playlists: [playlist], tracks: tracks.slice(0, 12) };
        if (action === "playlist") return { playlist, tracks };
        if (action === "lyrics") return [{ time: 0, text: "月亮与潮汐" }];
        return null;
      });
    });
    await page.goto(pathToFileURL(path.join(root, "dist", "index.html")).href);
    await page.locator(".media-card").first().click();
    await page.mouse.move(5, 5);
    await page.locator(".track-row").nth(499).waitFor({ state: "attached" });
    await page.locator(".track-row").first().evaluate(row => {
      const box = row.closest(".page-scroll");
      box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    });
    await page.waitForTimeout(650);
    // The compositor can expose a distant row before JS sees the new
    // scrollTop. The offscreen control must already have a painted rim.
    const resting = await page.locator(".row-number").nth(420).evaluate(button => ({
      canvas: !!button.querySelector("canvas"),
      rim: getComputedStyle(button).boxShadow,
      fill: getComputedStyle(button).backgroundImage,
    }));
    assert.equal(resting.canvas, false);
    assert.notEqual(resting.rim, "none");
    assert.notEqual(resting.fill, "none");
    // Chromium lazily loads many fixed-size covers below the fold. A load
    // event there must not trigger a full repaint of all visible controls.
    const invalidated = await page.locator(".track-row img").nth(420).evaluate(image => {
      let count = 0;
      const measure = () => { count++; };
      document.addEventListener("glass-measure", measure, true);
      image.dispatchEvent(new Event("load"));
      document.removeEventListener("glass-measure", measure, true);
      return count;
    });
    assert.equal(invalidated, 0, "a far away thumbnail cannot wake unrelated glass");
    await page.screenshot({ path: path.join(dir, "list.png") });
    const report = await page.evaluate(async () => {
      const box = document.querySelector(".page-scroll");
      const title = document.querySelector(".titlebar");
      if (getComputedStyle(title).backgroundColor !== "rgba(0, 0, 0, 0)" || title.getBoundingClientRect().top !== 0)
        throw new Error("The title bar must continue the page background at the top of the window");
      const rows = [...box.querySelectorAll(".track-row")];
      const start = box.scrollTop, bounds = box.getBoundingClientRect();
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const numbers = rows.map(row => row.querySelector(".row-number"));
      const top = numbers.map(el => el.getBoundingClientRect().top + start);
      const tones = new Set(), samples = [], intervals = [];
      let missingFrames = 0, missing = 0, checked = 0, maxMounted = 0, maxJump = 0;
      const previousPixel = new Map();
      let previous = await frame();
      const offsets = Array.from({ length: 180 }, (_, i) => 3200 * (1 - Math.abs(90 - i) / 90));
      offsets.push(16000, 5000, 24000, 0);
      for (const offset of offsets) {
        box.scrollTop = start + offset;
        const now = await frame();
        intervals.push(now - previous);
        previous = now;
        let incomplete = false;
        const y = box.scrollTop;
        for (let i = 0; i < rows.length; i++) {
          if (top[i] - y >= bounds.bottom) break;
          if (top[i] - y + 32 <= bounds.top) continue;
          const number = numbers[i];
          checked++;
          if (rows[i].querySelectorAll(":is(.row-number,.row-heart,.row-more)[data-glass-ready] > canvas").length !== 3) {
            missing++;
            incomplete = true;
          }
          tones.add(number.dataset.glassTone || "absent");
          if ((offset === 0 && samples.length < 10) || i % 6 === 0) {
            const canvas = number.querySelector("canvas");
            if (!canvas) continue;
            const pixel = [...canvas.getContext("2d").getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
            if (offset === 0 && samples.length < 10) samples.push(pixel);
            const prev = previousPixel.get(i);
            if (prev) maxJump = Math.max(maxJump, ...pixel.map((v,c) => Math.abs(v - prev[c])));
            previousPixel.set(i, pixel);
          }
        }
        if (incomplete) missingFrames++;
        maxMounted = Math.max(maxMounted, box.querySelectorAll(".row-number[data-liquid-control]").length);
      }
      intervals.sort((a,b) => a - b);
      return { frames: offsets.length, checked, missing, missingFrames, tones: [...tones], samples, maxMounted, maxJump,
        p50: intervals[Math.floor(intervals.length/2)], p95: intervals[Math.floor(intervals.length*0.95)],
        max: intervals.at(-1), over33ms: intervals.filter(ms => ms > 1000/30).length };
    });
    console.log(theme, JSON.stringify(report));
    // Keep real colours in the refraction, but never write a second copy of
    // labels/icons over the foreground controls, even on an extreme cover.
    const dockOptics = await page.evaluate(async () => {
      const host = document.querySelector(".bottom-player");
      const canvas = host.querySelector(":scope > canvas");
      const bounds = host.getBoundingClientRect();
      const content = document.querySelector(".page-content");
      const layer = document.createElement("div");
      const oldPosition = content.style.position;
      content.style.position = "relative";
      const y = bounds.top - content.getBoundingClientRect().top - 40;
      layer.style.cssText = "position:absolute;inset-inline:0;height:140px;z-index:9;top:" + y + "px;display:grid;place-items:center;pointer-events:none;overflow:hidden";
      const label = document.createElement("span");
      label.style.cssText = "font:900 29px/1 sans-serif;white-space:nowrap;color:#111";
      layer.append(label);
      content.append(layer);
      const sample = async (color, text = "") => {
        layer.style.background = color;
        label.textContent = text;
        host.dispatchEvent(new Event("glass-measure"));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const r = canvas.getBoundingClientRect();
        const sx = canvas.width / r.width, sy = canvas.height / r.height;
        return canvas.getContext("2d").getImageData((bounds.left + bounds.width * .35 - r.left) * sx,
          (bounds.top + bounds.height / 2 - r.top - 8) * sy, Math.round(bounds.width * .3 * sx), Math.round(16 * sy)).data;
      };
      const luma = pixels => {
        let sum = 0;
        for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] * .2126 + pixels[i+1] * .7152 + pixels[i+2] * .0722;
        return Math.round(4 * sum / pixels.length);
      };
      try {
        const black = luma(await sample("#000"));
        const white = luma(await sample("#fff"));
        const plain = await sample("#bdd3ef");
        const withText = await sample("#bdd3ef", "GlassNote 歌曲信息 ".repeat(5));
        let maxDelta = 0;
        for (let i = 0; i < plain.length; i++) maxDelta = Math.max(maxDelta, Math.abs(plain[i] - withText[i]));
        return { black, white, maxDelta };
      } finally {
        layer.remove();
        content.style.position = oldPosition;
        host.dispatchEvent(new Event("glass-measure"));
      }
    });
    console.log("Dock optics", theme, dockOptics);
    assert.ok(dockOptics.maxDelta <= 2, "page letters must not appear over the player controls");
    assert.ok(dockOptics.white - dockOptics.black > 25, "the dock must still transmit the background");
    assert.ok(theme === "light" ? dockOptics.black > 160 : dockOptics.white < 108,
      "a contrasting cover cannot invert the colour behind the controls");
    await fs.writeFile(path.join(dir, "report.json"), JSON.stringify({ ...report, dockOptics }, null, 2));
    await page.locator(".bottom-player .volume-slider-host[data-glass-ready] > canvas").waitFor({ state: "attached" });
    await page.locator(".volume-control").hover();
    await page.waitForTimeout(350);
    const slider = page.locator(".volume-slider-host input");
    const r = await slider.boundingBox();
    await page.mouse.click(r.x + r.width * 0.37, r.y + r.height / 2);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(dir, "volume.png") });
    const outline = await slider.evaluate(el => getComputedStyle(el.parentElement).outlineStyle);
    await slider.press("ArrowRight");
    const keyboardOutline = await slider.evaluate(el => getComputedStyle(el.parentElement).outlineStyle);
    await page.locator(".bottom-metadata").click();
    await page.waitForTimeout(850);
    await page.screenshot({ path: path.join(dir, "player.png") });
    const chrome = await page.evaluate(() => [...document.querySelectorAll(".window-controls button, .immersive-chrome .icon-button")].map(el =>
      [el.offsetWidth, el.offsetHeight, getComputedStyle(el).borderRadius, el.dataset.glassTone]));
    console.log("Chrome", JSON.stringify(chrome), "focus", outline, keyboardOutline);
    assert.deepEqual(errors, []);
    assert.equal(chrome.length, 7);
    assert.equal(report.missingFrames, 0);
    assert.deepEqual(report.tones, [theme]);
    assert.ok(report.maxJump < 24, "a moving row must retain its material");
    assert.ok(report.checked > 1500 && report.maxMounted < 36);
    assert.ok(report.samples.length === 10 && report.samples.every(p => p[3] > 240));
    const levels = report.samples.map(p => (p[0] + p[1] + p[2])/3);
    assert.ok(Math.max(...levels) - Math.min(...levels) < 23);
    assert.equal(outline, "none");
    assert.equal(keyboardOutline, "solid");
    assert.ok(chrome.every(([w,h,r,t]) => w === h && w === chrome[0][0] && r === "50%" && t === "dark"));
  } finally {
    await app?.close();
    if (video) {
      await video.saveAs(path.join(dir, "scroll.webm"));
      await video.delete();
    }
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
