"use strict";
const assert = require("node:assert/strict");

// Electron on Windows resizes a transparent window to the monitor and emits
// enter/leave-full-screen without setting the widget's isFullScreen() flag.
async function checkFullscreen(app, page, expected) {
  const state = await page.evaluate(() => window.glassnote.window("state"));
  assert.equal(state.fullscreen, expected);
  const { native, bounds, display } = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const bounds = win.getBounds();
    return { native: win.isFullScreen(), bounds, display: screen.getDisplayMatching(bounds).bounds };
  });
  if (process.platform !== "win32" || !expected) assert.equal(native, expected);
  if (expected) {
    assert.equal(state.maximized, false);
    for (const key of ["x", "y", "width", "height"]) {
      assert.ok(Math.abs(bounds[key] - display[key]) <= 1, "fullscreen must cover the monitor: " + key);
    }
  }
}

// Measure the composited silhouette independently of CSS. Pixel centres are at
// half-integer coordinates. Interpolate the 50% alpha contour along each ray.
async function checkWindowCorners(app, page, reference) {
  if (process.platform !== "win32") return;
  const info = await page.evaluate(selector => {
    const el = document.querySelector(".app-shell");
    const shell = getComputedStyle(el), rim = getComputedStyle(el, "::after");
    if (!selector) {
      if (shell.borderRadius !== "0px" || rim.content !== "none") throw Error("unwindowed frame is still rounded or outlined");
      return { radius: 0 };
    }
    const mini = el.classList.contains("mini-window");
    const radius = mini ? 16 : 22;
    const ref = document.querySelector(selector);
    const inner = getComputedStyle(ref);
    const close = el.querySelector(".window-close");
    const button = getComputedStyle(close);
    const frame = el.getBoundingClientRect(), control = close.getBoundingClientRect();
    const inset = mini ? 0 : 8;
    const circle = style => ["round", "superellipse(1)"].includes(style.cornerShape);
    if (!circle(shell) || shell.borderRadius !== radius + "px" ||
        !circle(inner) || inner.borderRadius !== radius - inset + "px")
      throw Error("incorrect frame or inset radius: " + [shell.borderRadius, inner.borderRadius, selector]);
    const panel = ref.getBoundingClientRect();
    if (!mini && (Math.abs(panel.left - frame.left - inset) > .05 || Math.abs(frame.bottom - panel.bottom - inset) > .05))
      throw Error("sidebar insets must match the radius difference");
    const hairline = parseFloat(rim.borderTopWidth);
    if (rim.content === "none" || rim.pointerEvents !== "none" || rim.borderRadius !== shell.borderRadius ||
        !circle(rim) || !(hairline > 0 && hairline <= 1) || rim.borderTopStyle !== "solid")
      throw Error("expected one concentric, noninteractive inner hairline");
    const cx = frame.right - control.right + control.width / 2;
    const cy = control.top - frame.top + control.height / 2;
    if (!circle(button) || button.borderRadius !== "50%" || control.width !== (mini ? 22 : 30) ||
        control.height !== control.width || Math.abs(cx - radius) > .05 || Math.abs(cy - radius) > .05)
      throw Error("close control is off centre: " + JSON.stringify({ cx, cy, radius, width: control.width }));
    return { radius, cx, cy, buttonRadius: control.width / 2, hairline };
  }, reference);
  const result = await app.evaluate(async ({ BrowserWindow }, { radius, cx, cy, buttonRadius, hairline }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const image = await win.webContents.capturePage();
    const { width, height } = image.getSize();
    const scale = width / win.getContentBounds().width;
    const pixels = image.toBitmap();
    const offset = (x, y) => 4 * (y * width + x);
    const r = radius * scale;
    const corners = [0, 1, 2, 3].map(corner => {
      let aa = 0;
      for (let i = 0; i < Math.max(1, r); i++) for (let j = 0; j < Math.max(1, r); j++) {
        const x = corner & 1 ? width - i - 1 : i;
        const y = corner & 2 ? height - j - 1 : j;
        const alpha = pixels[offset(x, y) + 3];
        const distance = Math.hypot(r - i - .5, r - j - .5) - r;
        if (radius && distance > .9 && alpha !== 0) throw Error("alpha outside frame at " + [x, y, alpha]);
        if ((!radius || distance < -1) && alpha !== 255) throw Error("gap inside frame at " + [x, y, alpha]);
        if (alpha > 0 && alpha < 255) aa++;
      }
      return aa;
    });
    if (!radius) return { corners };
    const alpha = (x, y) => x < 0 || y < 0 ? 0 : pixels[offset(width - 1 - x, y) + 3];
    function sample(x, y) {
      const i = Math.floor(x - .5), j = Math.floor(y - .5);
      const u = x - .5 - i, v = y - .5 - j;
      const line = y => alpha(i, y) * (1 - u) + alpha(i + 1, y) * u;
      return line(j) * (1 - v) + line(j + 1) * v;
    }
    const gaps = [0, 22.5, 45, 67.5, 90].map(angle => {
      const radians = angle * Math.PI / 180;
      let lo = radius - 2, hi = radius + 2;
      for (let i = 0; i < 14; i++) {
        const d = (lo + hi) / 2;
        if (sample((cx - d * Math.cos(radians)) * scale, (cy - d * Math.sin(radians)) * scale) < 127.5) hi = d;
        else lo = d;
      }
      return +((lo + hi) / 2 - buttonRadius).toFixed(3);
    });
    // Check the actual rim on the straight run just above the title bar buttons.
    const brightness = y => {
      const p = offset(width - Math.ceil(r) - 3, y);
      return (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3;
    };
    const after = Math.round(hairline * scale);
    return { corners, scale, gaps, rim: Math.abs(brightness(0) - brightness(after)), seam: Math.abs(brightness(after) - brightness(after + 1)) };
  }, info);
  if (reference) {
    assert.ok(result.corners.every(count => count > 4), "missing antialiasing: " + result.corners);
    assert.ok(result.gaps.every(gap => Math.abs(gap - (info.radius - info.buttonRadius)) < .4), "non-concentric arc: " + result.gaps);
    assert.ok(result.rim > 5 && result.rim < 64 && result.seam < 10, "missing or doubled hairline: " + JSON.stringify(result));
  }
  return result;
}

module.exports = { checkFullscreen, checkWindowCorners };

// Run this file directly for a 150% DPI check of both window sizes.
async function verifyFrames() {
  const { _electron: electron } = require("playwright");
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const os = require("node:os");
  const { pathToFileURL } = require("node:url");
  const root = path.resolve(__dirname, "..");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-frame-"));
  const boot = path.join(profile, "boot.html");
  const out = path.join(root, "test-results", "frame");
  let app;
  try {
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(boot, "<!DOCTYPE html><title>Offline frame check</title>");
    await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({
      preferences: { theme: "system", materialTheme: "liquid", volume: 0, closeToTray: false },
      queue: [{ id: 700, name: "蓝调时分", artwork: "https://fixture.invalid/blue.svg", artist: "海岸线", duration: 180 }],
      currentId: 700, currentIndex: 0,
    }));
    const env = { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot, GLASSNOTE_DEV_URL: "" };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ args: ["--force-device-scale-factor=1.5", root], cwd: root, env });
    const page = await app.firstWindow();
    await app.evaluate(({ ipcMain, session }) => {
      const cover = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#2085fa"/><circle cx="45" cy="195" r="65" fill="#2058de"/></svg>';
      session.defaultSession.protocol.handle("https", () => new Response(cover, { headers: { "Content-Type": "image/svg+xml", "Access-Control-Allow-Origin": "*" } }));
      ipcMain.removeHandler("glassnote:api");
      ipcMain.handle("glassnote:api", (_, action) => action === "home" ? { tracks: [], playlists: [] } : null);
    });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await page.goto(pathToFileURL(path.join(root, "dist", "index.html")).href);
    const capture = async (name, mini = false) => {
      await page.mouse.move(3, 3);
      await page.locator(".window-close[data-glass-ready]").waitFor();
      await page.waitForTimeout(550);
      const stats = await checkWindowCorners(app, page, mini ? ".mini-window .bottom-player" : ".sidebar");
      console.log(name, stats);
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
      await fs.writeFile(path.join(out, name + "-150.png"), Buffer.from(png, "base64"));
    };
    await capture("main-light");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator('html[data-theme="dark"]').waitFor();
    await capture("main-dark");
    await page.locator(".bottom-metadata").click();
    await page.locator(".immersive-player .big-artwork img").waitFor();
    await capture("immersive-blue");
    await page.keyboard.press("Escape");
    await page.locator(".immersive-player").waitFor({ state: "detached" });
    await page.evaluate(() => window.glassnote.window("fullscreen", true));
    await page.locator(".app-shell.is-fullscreen").waitFor();
    await checkFullscreen(app, page, true);
    // The DOM class can change before Chromium composites the new square frame.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await checkWindowCorners(app, page, null);
    await page.evaluate(() => window.glassnote.window("fullscreen", false));
    await page.locator(".app-shell[data-windowed]").waitFor();
    await page.evaluate(() => window.glassnote.window("mini"));
    await page.locator(".mini-window").waitFor();
    await capture("mini-dark", true);
  } finally {
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

if (require.main === module) verifyFrames().catch(error => { console.error(error); process.exitCode = 1; });
