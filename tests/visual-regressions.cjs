"use strict";
// Offline interaction and geometry checks against the real Electron renderer.
// Run after npm run build: node tests/visual-regressions.cjs
// API fixtures and media live only in this process and its temporary profile.
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { localUrl } = require("../main/shell-utils.cjs");
const { checkWindowCorners } = require("./window-geometry.cjs");

async function silentWav(file) {
  const rate = 8000, bytes = rate * 120 * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(bytes, 40);
  await fs.writeFile(file, wav);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  await fs.access(path.join(root, "dist", "index.html"));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-visual-regressions-"));
  const boot = path.join(profile, "offline-boot.html");
  const wav = path.join(profile, "Visual Artist - Visual Fixture.wav");
  await Promise.all([silentWav(wav), fs.writeFile(boot, "<!doctype html><meta charset=utf-8><title>Offline visual fixture</title>")]);
  const image = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><linearGradient id="a"><stop stop-color="#c5638d"/><stop offset="1" stop-color="#326484"/></linearGradient></defs><rect width="256" height="256" fill="url(#a)"/><circle cx="128" cy="128" r="64" fill="#ffffff66"/></svg>').toString("base64");
  const local = { id: "visual-local", name: "Visual Fixture", artist: "Visual Artist", album: "Visual Fixtures", duration: 120, artwork: "", localPath: wav, url: localUrl(wav) };
  const a = { id: 991101, name: "在遥远的海岸听风 · Along the Distant Coast (Live at Sunset) [Extended Mix]", artist: "日落乐队 / 海风合唱团 / Visual Artist", album: "Visual Fixtures", duration: 120, artwork: image };
  const b = { ...a, id: 991102, name: "Visual Track B" };
  const playlists = [1, 2, 3, 4].map(id => ({ id, name: `Visual Playlist ${id}`, artwork: image, description: "Deterministic artwork", trackCount: 2 }));
  await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({ preferences: { theme: "dark", volume: 0, quality: "standard", reduceMotion: false, closeToTray: false }, local: [local], queue: [], currentIndex: -1, liked: [], recent: [] }));
  await fs.writeFile(path.join(profile, "window.json"), JSON.stringify({ width: 1280, height: 820 }));
  const checks = [], exits = [], errors = [];
  let app;
  try {
    // Empty boot document lets the IPC substitution and HTTP blocker precede
    // the first production-renderer request, so these tests need no network.
    app = await electron.launch({ args: [root], cwd: root, env: { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot }, timeout: 30000 });
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.__visualAudio = [];
      window.Audio = new Proxy(NativeAudio, { construct(target, args, newTarget) { const audio = Reflect.construct(target, args, newTarget); window.__visualAudio.push(audio); return audio; } });
    });
    await app.evaluate(({ ipcMain, session }, fixtures) => {
      globalThis.__visualExternalRequests = [];
      session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => { globalThis.__visualExternalRequests.push(details.url); callback({ cancel: true }); });
      ipcMain.removeHandler("glassnote:api");
      ipcMain.handle("glassnote:api", async (_event, action) => {
        if (action === "home" || action === "discover") return { playlists: fixtures.playlists, tracks: [fixtures.a, ...Array.from({length:31}, (_,i) => ({...fixtures.b, id:fixtures.b.id+i, name:["海边日落","漫游世界","Ahead of Us","夜曲"][i % 4] + " · " + (i+2)}))] };
        if (action === "profile") return { userId: 12345, nickname: "Visual User", avatarUrl: fixtures.image };
        if (action === "library") return fixtures.playlists;
        if (action === "like") return true;
        if (action === "lyrics") return [{ time: 0, text: "A line for layout" }, { time: 8, text: "A second line for layout" }, { time: 16, text: "The final fixture line" }];
        if (action === "stream") return { url: fixtures.url, duration: 120, quality: "Fixture WAV" };
        throw new Error(`Unexpected visual API action: ${action}`);
      });
    }, { a, b, playlists, image, url: local.url });
    await page.goto(pathToFileURL(path.join(root, "dist", "index.html")).href);
    await page.getByRole("heading", { name: "首页", exact: true }).waitFor();
    await page.locator(".account-button strong").filter({ hasText: "Visual User" }).waitFor();
    await page.getByRole("button", { name: `播放 ${a.name}`, exact: true }).click();
    await page.waitForFunction(() => window.__visualAudio[0] && !window.__visualAudio[0].paused && window.__visualAudio[0].currentTime > 0);

    // Exercise the shared Artwork load handler on one reused image. Only
    // the pixels inside the rounded frame may change, never the layout.
    const fitted = await page.locator(".bottom-metadata .artwork img").evaluate(async img => {
      const original = img.src;
      const frame = img.parentElement;
      const width = frame.offsetWidth;
      const read = async src => {
        await new Promise((resolve, reject) => {
          img.addEventListener("load", resolve, { once: true });
          img.onerror = reject;
          img.src = src;
        });
        img.onerror = null;
        if (frame.offsetWidth !== width || frame.offsetHeight !== width) throw Error("cover frame resized");
        return img.getBoundingClientRect().width / frame.getBoundingClientRect().width;
      };
      const results = [];
      for (const [matte, inset, left = inset, size = 400] of [
        ["white", 7], ["black", 3], ["#9ac8eb", 10], ["transparent", 5],
        ["#fffcf7", 26, 26, 1600], ["white", 0], ["white", 40],
        ["white", 6, 0], ["white", 6, 12], ["white", 200],
      ]) {
        const tile = document.createElement("canvas");
        tile.width = tile.height = size;
        const ctx = tile.getContext("2d");
        ctx.fillStyle = matte;
        ctx.fillRect(0, 0, size, size);
        ctx.fillStyle = "#486180";
        ctx.fillRect(left, inset, size - inset - left, size - 2 * inset);
        const zoom = await read(tile.toDataURL());
        results.push(Math.round((1 - 1 / zoom) * size / 2));
      }
      results.push(await read(original));
      return results;
    });
    assert.deepEqual(fitted, [8, 4, 11, 6, 27, 0, 0, 0, 0, 0, 1]);
    checks.push("thin solid and transparent cover frames are trimmed without cropping broad backgrounds, asymmetric or full-bleed art");

    const settle = async () => {
      await page.waitForFunction(() => !document.getAnimations().some(animation => {
        const target = animation.effect?.target;
        return target instanceof Element && !target.closest(".flow-background") && Number.isFinite(animation.effect?.getComputedTiming().iterations) && ["running", "pending"].includes(animation.playState);
      }));
      await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
    };
    const viewport = async (width, height) => {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height });
      await page.waitForFunction(expected => Math.abs(innerWidth - expected) <= 2, width);
      await settle();
    };
    const geometry = async (selector, expected, { circular = false, contained = false } = {}) => {
      const shapes = await page.locator(selector).evaluateAll(elements => elements.filter(element => element.getClientRects().length).map(element => {
        const r = element.getBoundingClientRect(), css = getComputedStyle(element);
        return { label: element.getAttribute("aria-label") || element.className, x: r.x, y: r.y, width: r.width, height: r.height, viewport: { width: innerWidth, height: innerHeight }, corners: [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomLeftRadius, css.borderBottomRightRadius] };
      }));
      assert.equal(shapes.length, expected, `expected ${expected} visible shapes for ${selector}`);
      for (const shape of shapes) {
        assert.ok(shape.width > 12 && shape.height > 12, `${selector}: ${shape.label} must remain usable`);
        assert.ok(Math.abs(shape.width - shape.height) <= 0.8, `${selector}: ${shape.label} must be square (${shape.width} by ${shape.height})`);
        if (circular) for (const value of shape.corners) {
          const parts = value.split(" ");
          for (let i = 0; i < parts.length; i++) {
            const radius = parseFloat(parts[i]) * (parts[i].includes("%") ? (i ? shape.height : shape.width) / 100 : 1);
            assert.ok(radius >= Math.min(shape.width, shape.height) / 2 - 0.8, `${selector}: ${shape.label} has a non-circular corner`);
          }
        }
        if (contained) assert.ok(shape.x >= -1 && shape.y >= 35 && shape.x + shape.width <= shape.viewport.width + 1 && shape.y + shape.height <= shape.viewport.height + 1, `${selector}: ${shape.label} must fit in the visible window`);
      }
      return shapes;
    };
    const noOverflow = async phase => {
      const overflow = await page.evaluate(() => ({ root: document.documentElement.scrollWidth - innerWidth, body: document.body.scrollWidth - innerWidth, scrollers: [...document.querySelectorAll(".page-scroll,.lyrics-scroll,.queue-scroll,.settings-scroll")].filter(element => element.clientWidth > 0).map(element => { const r = element.getBoundingClientRect(); return { label: element.className, overflow: element.scrollWidth - element.clientWidth, right: r.right, children: element.scrollWidth > element.clientWidth + 1 ? [...element.querySelectorAll(".page-content,.quick-grid,.quick-card,.media-grid,.media-card,.track-list,.track-row")].map(child => { const bounds = child.getBoundingClientRect(); return { label: child.className, left: bounds.left, right: bounds.right, width: bounds.width }; }).filter(child => child.right > r.right + 1) : [] }; }) }));
      assert.ok(overflow.root <= 1 && overflow.body <= 1 && overflow.scrollers.every(item => item.overflow <= 1), `${phase}: unexpected horizontal overflow ${JSON.stringify(overflow)}`);
    };
    const openImmersive = async () => { await page.locator(".bottom-metadata").click(); await page.getByTestId("immersive-player").waitFor(); await settle(); };
    const openSettings = async () => { await page.keyboard.press("Control+,"); await page.getByRole("dialog", { name: "设置", exact: true }).waitFor(); await settle(); };
    const metadataSizes = async () => page.evaluate(() => ({
      title: parseFloat(getComputedStyle(document.querySelector(".immersive-metadata h2")).fontSize),
      artist: parseFloat(getComputedStyle(document.querySelector(".immersive-metadata p")).fontSize),
    }));
    // Observe rendered text through both window-size and saved font-size changes.
    // This catches invalid calc expressions and a state sanitizer dropping fontScale.
    await openSettings();
    const fontSlider = page.getByRole("slider", { name: "全局字体大小" });
    const artifacts = path.join(root, "test-results", "queue-layout");
    await fs.mkdir(artifacts, { recursive: true });
    await page.locator('[data-material-choice="liquid"]').click();
    const settingsTitleSize = await page.locator(".settings-content > h3").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    await fontSlider.focus();
    await fontSlider.press("End");
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130");
    assert.ok(Math.abs(await page.locator(".settings-content > h3").evaluate(el => parseFloat(getComputedStyle(el).fontSize)) - settingsTitleSize * 1.3) < 0.05);
    await page.waitForFunction(async () => (await window.glassnote.loadState()).preferences?.fontScale === 130);
    const scroll = page.locator(".settings-scroll");
    await scroll.evaluate(el => el.scrollTop = 0);
    await settle();
    const header = () => page.locator(".settings-content > h3, .modal-close").evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
    const top = await header();
    await scroll.evaluate(el => el.scrollTop = el.scrollHeight);
    await settle();
    assert.ok(await scroll.evaluate(el => el.scrollTop > 0));
    assert.deepEqual(await header(), top);
    await page.locator(".settings-modal").screenshot({path: path.join(artifacts, "settings-bottom.png")});
    for (const title of ["播放", "歌词", "关于", "通用"]) {
      await page.locator(".settings-sidebar .nav-item").filter({ hasText:title }).click();
      assert.equal(await page.locator(".settings-content > h3").innerText(), title);
      assert.equal(await scroll.evaluate(el => el.scrollTop), 0);
      if (title === "播放") {
        const keys = page.locator(".shortcut-list dd");
        assert.equal(await keys.count(), 9);
        assert.ok(await keys.evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
        await page.locator(".shortcut-list").evaluate(el => el.scrollIntoView({ block: "center" }));
        await settle();
        await page.locator(".settings-modal").screenshot({path: path.join(artifacts, "shortcuts.png")});
      }
    }
    await scroll.evaluate(el => el.scrollTop = el.scrollHeight);
    await page.locator(".modal-close").click();
    await page.locator(".modal-backdrop").waitFor({ state: "detached" });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130");
    await page.getByRole("button", { name: `播放 ${a.name}`, exact: true }).click();
    await page.waitForFunction(() => window.__visualAudio[0] && !window.__visualAudio[0].paused && window.__visualAudio[0].currentTime > 0);
    const typography = {};
    const clearOfControls = async (label, selector) => {
      const collision = await label.evaluate((el, selector) => {
        const r = el.getBoundingClientRect();
        if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return "viewport";
        for (const control of document.querySelectorAll(selector)) {
          const c = control.getBoundingClientRect();
          // A translated lyric button can extend beyond its clipped scroll
          // viewport. Only its visible portion can collide with a hint.
          const clip = control.closest(".lyrics-scroll")?.getBoundingClientRect();
          if (clip && (r.bottom <= clip.top || r.top >= clip.bottom || r.right <= clip.left || r.left >= clip.right)) continue;
          if (c.width && c.height && r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top)
            return { control: control.className || control.tagName, bounds: c.toJSON(), label: r.toJSON() };
        }
        return null;
      }, selector);
      assert.equal(collision, null, "value hint overlaps " + JSON.stringify(collision));
    };
    const checkVolume = async (parent, name) => {
      await page.mouse.move(1, 1);
      await settle();
      const slider = page.locator(parent + " .volume-slider-host input");
      const level = page.locator(parent + " .volume-level");
      const atRest = await slider.evaluate(input => {
        const rect = input.getBoundingClientRect(), style = getComputedStyle(input.parentElement);
        return style.opacity === "1" && style.visibility === "visible" && rect.width >= 36 &&
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === input;
      });
      assert.ok(atRest, name + " volume must be visible and interactive before hover");
      const original = await slider.boundingBox();
      await slider.click();
      await slider.press("ArrowRight");
      await settle();
      const pct = Math.round(Number(await slider.inputValue()) * 100);
      assert.ok(Math.abs(pct - 51) < 5);
      assert.equal(await level.textContent(), pct + "%");
      assert.equal(await slider.getAttribute("aria-valuetext"), pct + "%");
      assert.equal(await level.evaluate(el => getComputedStyle(el).opacity), "1");
      await clearOfControls(level, parent + " :is(button, input, .mini-lyrics)");
      assert.deepEqual(await slider.boundingBox(), original);
      await page.screenshot({path: path.join(artifacts, name + "-volume.png"), scale:"css"});
      await slider.blur();
      await page.mouse.move(1, 1);
      await settle();
      assert.equal(await level.evaluate(el => getComputedStyle(el).opacity), "0");
      checks.push(name + " volume is always visible, clickable, keyboard adjustable and shows the percentage on interaction");
    };
    const checkToast = async () => {
      const heart = page.locator(".immersive-metadata .icon-button");
      await heart.click();
      const toast = page.locator('.toast[data-kind="liked"]');
      await toast.waitFor();
      await settle();
      assert.match(await toast.getByRole("status").textContent(), /已添加到喜欢的歌曲/);
      assert.equal(await toast.locator(".toast-badge svg").getAttribute("fill"), "currentColor");
      assert.equal(await toast.locator("[data-liquid-control],canvas").count(), 0);
      await page.screenshot({path:path.join(artifacts,"liked.png"), scale:"css"});
      await heart.focus();
      await toast.getByRole("button").press("Escape");
      await toast.waitFor({state:"detached"});
      assert.ok(await heart.evaluate(el => document.activeElement === el));
      await heart.click();
      await page.locator('.toast[data-kind="unliked"] button').click();
      await page.locator(".toast").waitFor({state:"detached"});
      checks.push("liking and unliking show the correct feedback; Escape dismisses it without closing the player");
    };
    const checkSeek = async mini => {
      const name = mini ? "mini" : "dock";
      const input = page.locator(".bottom-player > .seek-container > input");
      await page.mouse.move(2, 2);
      await settle();
      const dock = await page.locator(".bottom-player").boundingBox();
      const track = await input.boundingBox();
      assert.deepEqual(await page.locator(".app-shell").evaluate(el => [el.scrollLeft, el.scrollTop]), [0, 0],
        "centring a queue row must not shift the player outside the window");
      const x = track.x + track.width / 2, y = track.y + track.height / 2;
      const topInset = mini ? 0 : 38;
      // A cropped DevTools screenshot at fractional display scale can issue a
      // synthetic pointerleave midway through the drag. Read the compositor
      // directly so that the native range keeps pointer capture at both ends.
      const screenshot = async phase => {
        const data = await app.evaluate(async ({ BrowserWindow, nativeImage }, rect) => {
          const frame = await BrowserWindow.getAllWindows()[0].webContents.capturePage(rect);
          const image = nativeImage.createFromBuffer(frame.toPNG());
          return image.resize({ width: rect.width, height: rect.height }).toPNG().toString("base64");
        }, { x: Math.round(dock.x), y: Math.round(dock.y) - topInset,
          width: Math.round(dock.width), height: Math.round(dock.height) + topInset });
        const png = Buffer.from(data, "base64");
        await fs.writeFile(path.join(artifacts, "seek-" + name + "-" + phase + ".png"), png);
        return png;
      };
      const safe = await input.evaluate((el, mini) => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        const frame = box(mini ? ".bottom-player" : ".bottom-metadata");
        return {
          hit: [-6, 0, 6].every(dy => document.elementFromPoint(x, y + dy) === el),
          left: r.left - (mini ? frame.left : box(".bottom-metadata .artwork").right),
          right: frame.right - r.right, bottom: Math.min(frame.bottom, innerHeight) - y,
          controls: !mini || Math.max(box(".transport").bottom, box(".bottom-actions").bottom) <= r.top,
        };
      }, mini);
      assert.ok(safe.hit && safe.controls && safe.left >= 6 && safe.right >= 8 && safe.bottom >= 8,
        name + " seek must clear the glass rim and controls " + JSON.stringify(safe));
      await screenshot("rest");
      if (!mini) {
        const song = await page.locator(".bottom-metadata").boundingBox();
        await page.locator(".bottom-metadata").hover();
        await settle();
        assert.deepEqual(await page.locator(".bottom-metadata").boundingBox(), song, "the glass around the track stays put");
        assert.deepEqual(await input.boundingBox(), track, "hovering the song must not move the seek target");
      }
      // The dock drag ends halfway through this same track before entering mini.
      // Preview a different point and check the audio clock as well as the input.
      const before = await page.evaluate(() => ({ time: window.__visualAudio[0].currentTime, now: performance.now() }));
      const nearMiddle = Math.abs(before.time - 60) < 10;
      await page.mouse.move(nearMiddle ? x + (track.width - 10) / 4 : x, y);
      await settle();
      assert.deepEqual(await input.boundingBox(), track, "the seek track expands around a fixed centre");
      const preview = page.locator(".bottom-player .seek-preview");
      const controls = ".bottom-player :is(button, input, .mini-lyrics)";
      await clearOfControls(preview, controls);
      assert.ok(await preview.evaluate(el => getComputedStyle(el).opacity === "1"));
      assert.match(await preview.textContent(), nearMiddle ? /^1:(29|30) \/ 2:00$/ : /^(0:59|1:00) \/ 2:00$/);
      const after = await page.evaluate(() => ({ time: window.__visualAudio[0].currentTime, now: performance.now() }));
      assert.ok(Math.abs(after.time - before.time - (after.now - before.now) / 1000) < 1,
        "previewing must leave the media position alone");
      assert.ok(Math.abs(Number(await input.inputValue()) - after.time) < 1, "the slider must still show playback time");
      await screenshot("hover");
      await page.mouse.down();
      await settle();
      for (const end of [false, true]) {
        await page.mouse.move(end ? track.x + track.width - 1 : track.x + 1, y, { steps: 4 });
        await page.waitForFunction(end => {
          const el = document.querySelector(".bottom-player > .seek-container > input");
          return el.valueAsNumber === Number(end ? el.max : el.min);
        }, end);
        // The native thumb has no DOM box. Find red pixels on both sides of
        // the 6px track in the actual rendered frame at each drag limit.
        await clearOfControls(preview, controls);
        // The native thumb is composited after the range input updates. A
        // capture in the same turn can still show the previous drag step.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const png = await screenshot(end ? "end" : "start");
        const fullThumb = await app.evaluate(({ nativeImage }, { data, x, y }) => {
          const image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
          const pixels = image.toBitmap(), { width } = image.getSize();
          return [-4, 3].every(dy => {
            for (let dx = -3; dx <= 3; dx++) {
              const i = ((Math.round(y) + dy) * width + Math.round(x) + dx) * 4;
              const red = pixels[i + 2]; // Windows BGRA
              if (red > 180 && red - pixels[i + 1] > 85 && red - pixels[i] > 65) return true;
            }
            return false;
          });
        }, { data: png.toString("base64"), x: track.x - dock.x + (end ? track.width - 5 : 5), y: y - dock.y + topInset });
        assert.ok(fullThumb, name + " seek knob clipped at " + (end ? "end" : "start"));
      }
      // Commit away from the end so the fixture keeps playing during later checks.
      await page.mouse.move(mini ? track.x + track.width / 4 : x, y, { steps: 4 });
      const target = Number(await input.inputValue());
      assert.ok(Math.abs(target - (mini ? 30 : 60)) < 2, "drag maps to the expected part of the track");
      await page.mouse.up();
      await page.waitForFunction(time => Math.abs(window.__visualAudio[0].currentTime - time) < 2, target);
      assert.deepEqual(await input.boundingBox(), track, "dragging must not move the seek target");
      checks.push(name + " seek stays inside the glass, with both thumb extremes and a working drag at 130% type");
    };
    const checkRowMotion = async () => {
      const current = page.locator(".track-row.is-current");
      await page.mouse.move(2, 2);
      await current.evaluate(row => row.scrollIntoView({ block: "center", behavior: "instant" }));
      await current.locator(".row-number[data-glass-ready]").waitFor();
      await page.locator(".inspector .queue-row.is-current[data-glass-ready]").waitFor();
      const icons = page.locator(".track-row.is-current .row-number .playing-bars, .inspector .queue-row.is-current .queue-track > .playing-bars");
      const toggle = page.locator(".bottom-player .play-toggle");
      for (const playing of [true, false]) {
        await page.waitForFunction(playing => window.__visualAudio[0].paused !== playing, playing);
        await settle();
        const results = await icons.evaluateAll(async elements => {
          const groups = elements.map(icon => {
            const host = icon.closest(".row-number, .queue-row");
            const box = host.getBoundingClientRect(), svg = icon.getBoundingClientRect();
            const cy = svg.y + svg.height / 2;
            return { host, icon, cy, bars: [...icon.querySelectorAll("rect")], heights: [],
              error: Math.max(Math.abs(cy - box.y - box.height / 2), host.matches(".row-number")
                ? Math.abs(svg.x + svg.width / 2 - box.x - box.width / 2) : 0) };
          });
          const start = performance.now();
          do {
            await new Promise(requestAnimationFrame);
            for (const group of groups) group.heights.push(group.bars.map(bar => {
              const rect = bar.getBoundingClientRect();
              group.error = Math.max(group.error, Math.abs(rect.y + rect.height / 2 - group.cy));
              return rect.height;
            }));
          } while (performance.now() - start < 400 || groups[0]?.heights.length < 4);
          return groups.map(({ host, icon, error, bars, heights }) => ({
            name: host.className, playing: icon.dataset.playing, error,
            ranges: bars.map((_, i) => {
              const values = heights.map(frame => frame[i]);
              return Math.max(...values) - Math.min(...values);
            }),
          }));
        });
        assert.equal(results.length, 2, "track and queue must both show a playback indicator");
        for (const result of results) {
          assert.equal(result.playing, String(playing));
          assert.equal(result.ranges.length, 4);
          assert.ok(result.error < 0.5, "off-centre playback indicator " + JSON.stringify(result));
          assert.ok(result.ranges.every(range => playing ? range > 0.5 : range < 0.05),
            "unexpected bar motion " + JSON.stringify(result));
        }
        await toggle.click();
      }
      await page.waitForFunction(() => !window.__visualAudio[0].paused);
      await current.screenshot({ path: path.join(artifacts, "current-track.png") });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForFunction(() => document.documentElement.dataset.motion === "reduce");
      assert.deepEqual(await icons.evaluateAll(nodes => nodes.map(icon => icon.getAnimations({ subtree: true }).length)), [0, 0]);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.waitForFunction(() => document.documentElement.dataset.motion === "full");
      const row = page.locator(".track-row:not(.is-current)").first();
      const button = row.locator(".row-number[data-glass-ready]");
      await button.hover();
      await settle();
      // Start at pointer exit to catch any transient drift while the lens shrinks.
      await button.evaluate(el => {
        const glyph = el.querySelector(".row-play > svg");
        const box = el.getBoundingClientRect(), frames = [];
        const measure = () => {
          const r = glyph.getBoundingClientRect();
          frames.push({ dx: r.x + r.width / 2 - box.x - box.width / 2,
            dy: r.y + r.height / 2 - box.y - box.height / 2, width: r.width });
        };
        measure();
        el.addEventListener("pointerleave", () => {
          const start = performance.now();
          const frame = () => {
            measure();
            if (performance.now() - start < 450 || frames.length < 5) requestAnimationFrame(frame);
            else window.__visualPlayFrames = frames;
          };
          frame();
        }, { once: true });
      });
      await row.locator(".track-name").hover();
      const frames = await (await page.waitForFunction(() => window.__visualPlayFrames)).jsonValue();
      assert.ok(frames.every(f => Math.abs(f.dx) < 0.5 && Math.abs(f.dy) < 0.5 && f.width > 0 && Math.abs(f.width - frames[0].width) < 0.05),
        "play icon moved while leaving the disc for the title " + JSON.stringify(frames));
      await page.mouse.move(2, 2);
      checks.push("track and queue bars stay centred, move only during playback, and the play icon stays fixed on pointer exit to the title");
    };
    const checkQueue = async (selector, name) => {
      const row = page.locator(selector + " .queue-row.is-current[data-glass-ready]");
      await row.hover();
      await settle();
      const gaps = await row.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        const rect = selector => el.querySelector(selector).getBoundingClientRect();
        const art = rect(".artwork"), label = rect(".truncate"), icon = rect(".queue-track > svg"), remove = rect(".queue-remove");
        return [art.left - bounds.left, art.top - bounds.top, bounds.bottom - art.bottom,
          label.left - art.right, label.top - bounds.top, bounds.bottom - label.bottom, icon.left - label.right,
          remove.left - icon.right, bounds.right - remove.right];
      });
      assert.ok(gaps.every(n => n >= 7.9), name + JSON.stringify(gaps));
      await geometry(selector + " .queue-row.is-current .queue-remove", 1, {circular: true});
      await page.locator(selector + " .queue-panel").screenshot({ path: path.join(artifacts, name + ".png") });
      const list = page.locator(selector + " .queue-scroll");
      assert.equal(await list.locator(".queue-row").count(), 12, "home enqueues its twelve visible songs");
      await list.evaluate(el => el.scrollTop = el.scrollHeight);
      await list.locator(".queue-row:last-child[data-glass-ready]").waitFor();
      if (await list.evaluate(el => el.scrollTop > 310)) assert.equal(await row.count(), 0);
      await list.evaluate(el => el.scrollTop = 0);
      await row.waitFor();
    };
    await geometry(".history-controls .icon-button", 2, {circular:true});
    await page.locator(".history-controls").screenshot({path: path.join(artifacts, "history.png")});
    await page.getByRole("button", {name:"播放队列", exact:true}).click();
    await checkQueue(".inspector", "sidebar");
    await checkRowMotion();
    await page.getByRole("button", {name:"关闭队列", exact:true}).click();
    await page.locator(".inspector").waitFor({ state: "detached" });
    for (const [width, height] of [[980, 640], [1280, 820], [1920, 1080]]) {
      await viewport(width, height);
      if (width === 980) {
        await checkVolume(".bottom-player", "dock");
        await checkSeek(false);
        const sidebar = page.locator(".sidebar-resizer");
        await sidebar.press("End");
        await settle();
        const seek = page.locator(".bottom-player > .seek-container > input");
        const smallest = await seek.boundingBox();
        assert.ok(smallest.width >= 90, "seek control must be usable with the sidebar at its widest " + JSON.stringify(smallest));
        await seek.hover();
        await settle();
        assert.ok(await page.locator(".bottom-player .seek-times").evaluate(el =>
          [...el.children].every(time => time.clientWidth >= time.scrollWidth)), "time labels must fit above the compact seek control");
        await page.locator(".bottom-player").screenshot({ path: path.join(artifacts, "seek-compact.png"), scale: "css" });
        await page.locator(".bottom-player .volume-control").hover();
        await settle();
        assert.deepEqual(await seek.boundingBox(), smallest, "adjusting volume must preserve the compact seek control");
        await sidebar.press("Home");
        await settle();
        const search = page.locator('.sidebar [aria-label="搜索"]');
        assert.ok(await search.evaluate(el => el.querySelector(".shortcut-hint").getBoundingClientRect().right <= el.getBoundingClientRect().right));
        await search.screenshot({path:path.join(artifacts,"search-shortcut.png")});
        await sidebar.dblclick();
        await settle();
        await page.evaluate(() => window.glassnote.window("mini"));
        await page.locator(".mini-window").waitFor();
        await viewport(420, 150);
        await checkVolume(".bottom-player", "mini");
        await checkSeek(true);
        await page.evaluate(() => window.glassnote.window("mini"));
        await page.locator(".mini-window").waitFor({ state: "detached" });
        await viewport(width, height);
      }
      await openImmersive();
      if (width === 980) {
        await checkVolume(".immersive-player", "immersive");
        const timeline = page.locator(".immersive-player .seek-container");
        const largeTrack = await timeline.locator("input").boundingBox();
        for (const fraction of [0.002, 0.5, 0.998]) {
          await page.mouse.move(largeTrack.x + largeTrack.width * fraction, largeTrack.y + largeTrack.height / 2);
          await settle();
          const hint = timeline.locator(".seek-preview");
          assert.equal(await hint.evaluate(el => getComputedStyle(el).opacity), "1");
          await clearOfControls(hint, ".immersive-player :is(button, input, .seek-times > span:not(.seek-preview))");
          if (fraction === 0.5) await page.screenshot({path: path.join(artifacts, "immersive-seek.png"), scale: "css"});
        }
        await checkToast();
      }
      typography[width] = await metadataSizes();
      assert.equal(await page.locator('.immersive-player [aria-label="进入全屏"]').count(), 1);
      await page.locator('[aria-label="沉浸队列"]').click();
      await checkQueue(".immersive-player", "immersive-" + width);
      const expected = width === 980 ? { title: 23.4, artist: 15.6 } : width === 1280 ? { title: 26, artist: 18.2 } : { title: 36.4, artist: 23.4 };
      for (const key of ["title", "artist"]) assert.ok(Math.abs(typography[width][key] - expected[key]) < 0.08, `${width}px ${key} should render at ${expected[key]}px, got ${typography[width][key]}px`);
      await noOverflow(`${width}px immersive at 130% type`);
      await geometry(".immersive-player .transport > .icon-button", 5, { circular: true, contained: true });
      await page.keyboard.press("Escape");
      await page.locator(".immersive-player").waitFor({ state: "detached" });
    }
    assert.ok(typography[1920].title > typography[1280].title && typography[1280].title > typography[980].title);
    assert.ok(typography[1920].artist > typography[1280].artist && typography[1280].artist > typography[980].artist);
    await openSettings();
    await page.locator('[data-material-choice="classic"]').click();
    await page.getByRole("button", { name: "重置", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "100");
    await page.waitForFunction(async () => (await window.glassnote.loadState()).preferences?.fontScale === 100);
    assert.equal(await page.locator(".settings-content > h3").evaluate(el => parseFloat(getComputedStyle(el).fontSize)), settingsTitleSize);
    await page.keyboard.press("Escape");
    await page.locator(".modal-backdrop").waitFor({ state: "detached" });
    checks.push("130% typography scales, survives reload, adapts immersive metadata at 980/1280/1920, and resets to 100%");

    // Sample rendered frames until removal. This observes real animation motion
    // rather than asserting a CSS class or a particular keyframe name.
    const watchExit = async (selector, action, reduced, label) => {
      await settle();
      await page.evaluate(css => {
        window.__visualExitPromise = new Promise(resolve => {
          const target = document.querySelector(css), started = performance.now(), samples = [];
          if (!target) return resolve({ missingAtStart: true, samples: [] });
          const frame = () => {
            if (!target.isConnected) return resolve({ removed: true, elapsed: performance.now() - started, samples });
            const probe = target.querySelector(".settings-modal") || target;
            const r = probe.getBoundingClientRect(), style = getComputedStyle(target), probeStyle = getComputedStyle(probe);
            const active = target.getAnimations({ subtree: true }).filter(animation => Number.isFinite(animation.effect?.getComputedTiming().iterations) && ["running", "pending"].includes(animation.playState));
            samples.push({ ms: performance.now() - started, x: r.x, y: r.y, width: r.width, opacity: Number(style.opacity) * (probe === target ? 1 : Number(probeStyle.opacity)), finiteAnimations: active.length, durations: active.map(animation => animation.effect?.getComputedTiming().activeDuration).filter(Number.isFinite) });
            if (performance.now() - started > 1800) return resolve({ removed: false, elapsed: performance.now() - started, samples });
            requestAnimationFrame(frame);
          };
          frame();
        });
      }, selector);
      await action();
      const result = await page.evaluate(() => window.__visualExitPromise);
      assert.equal(result.missingAtStart, undefined, `${label}: panel must exist before closing`);
      assert.equal(result.removed, true, `${label}: closed panel must be removed`);
      if (reduced) assert.ok(result.elapsed < 750, `${label}: reduced motion must settle promptly (${result.elapsed} ms)`);
      else {
        const first = result.samples[0];
        const motion = result.samples.some(sample => sample.finiteAnimations > 0 && (Math.abs(sample.x - first.x) > 0.5 || Math.abs(sample.y - first.y) > 0.5 || Math.abs(sample.width - first.width) > 0.5 || Math.abs(sample.opacity - first.opacity) > 0.015));
        assert.ok(motion, `${label}: close must retain a moving/fading intermediate frame before removal; ${JSON.stringify(result.samples)}`);
      }
      await page.locator(selector).waitFor({ state: "detached" });
      exits.push({ label, reduced, durationMs: Math.round(result.elapsed), sampledFrames: result.samples.length });
    };
    const fastReopen = async (selector, close, reopen, label) => {
      await settle();
      await close();
      await reopen();
      await page.locator(selector).waitFor();
      await settle();
      // Exceed a normal exit duration to expose stale unmount timers after reopen.
      await page.evaluate(() => new Promise(resolve => { const start = performance.now(); const frame = () => performance.now() - start > 700 ? resolve() : requestAnimationFrame(frame); frame(); }));
      assert.equal(await page.locator(selector).count(), 1, `${label}: a reopened panel must survive the previous close`);
      assert.equal(await page.locator(selector).isVisible(), true);
      const state = await page.locator(selector).evaluate(element => ({ opacity: Number(getComputedStyle(element).opacity), animations: element.getAnimations({ subtree: true }).filter(animation => !animation.effect?.target?.closest?.(".flow-background,.lyric-line") && Number.isFinite(animation.effect?.getComputedTiming().iterations) && animation.playState === "running").length }));
      assert.ok(state.opacity > 0.98 && state.animations === 0, `${label}: reopened panel must be fully settled ${JSON.stringify(state)}`);
    };

    for (const reduced of [false, true]) {
      if (reduced) {
        await openSettings();
        const control = page.getByRole("switch", { name: "减少动态效果", exact: true });
        await control.click();
        await page.waitForFunction(() => document.documentElement.dataset.motion === "reduce");
        await page.keyboard.press("Escape");
        await page.locator(".modal-backdrop").waitFor({ state: "detached" });
      }
      for (const [width, height] of [[1280, 820], [980, 640]]) {
        await viewport(width, height);
        await geometry(".bottom-player .transport > .icon-button", 5, { circular: true });
        await geometry(".bottom-metadata > .artwork", 1);
        await geometry(".account-button > img", 1, { circular: true });
        await noOverflow(`${width} desktop, reduced=${reduced}`);
        await checkWindowCorners(app, page, ".sidebar");
        await openImmersive();
        await checkWindowCorners(app, page, ".sidebar");
        await geometry(".immersive-player .transport > .icon-button", 5, { circular: true, contained: true });
        await geometry(".mode-switch > .icon-button", 2, { circular: true, contained: true });
        await geometry(".big-artwork", 1, { contained: true });
        await noOverflow(`${width} immersive, reduced=${reduced}`);
        // The stage moves only the lyrics. Include the playing bounds so
        // an instant size jump on pause is caught too.
        const playingCover = await page.locator(".big-artwork").boundingBox();
        await page.locator(".immersive-player .play-toggle").click();
        const coverFrames = await page.evaluate(() => new Promise(resolve => {
          const values = [], start = performance.now();
          const frame = () => { const r = document.querySelector(".big-artwork").getBoundingClientRect(); values.push({ x: r.x, y: r.y, width: r.width, height: r.height }); if (performance.now() - start > 550) resolve(values); else requestAnimationFrame(frame); }; frame();
        }));
        assert.ok(coverFrames.every(frame => frame.width > 20 && Math.abs(frame.width - frame.height) <= 0.8), "cover must stay square throughout playback and pause");
        assert.ok(coverFrames.every(frame => Object.keys(frame).every(key => Math.abs(frame[key] - playingCover[key]) < 0.1)),
          "pausing must keep the cover at its exact playing position and size");
        await page.locator(".immersive-player .play-toggle").click();
        await settle();
        await watchExit(".immersive-player", () => page.getByRole("button", { name: "收起播放器", exact: true }).click(), reduced, `${width} immersive`);
        checks.push(`${width} desktop and immersive geometry, static cover and exit (reduced=${reduced})`);
      }

      await viewport(1280, 820);
      const settingsButton = page.locator(".toolbar-trailing").getByRole("button", { name: "设置", exact: true });
      await settingsButton.click();
      await settle();
      await geometry(".settings-account > img", 1, { circular: true });
      await watchExit(".modal-backdrop", () => page.getByRole("button", { name: "关闭设置", exact: true }).click(), reduced, "settings");
      await page.waitForFunction(() => document.activeElement === document.querySelector('.toolbar-trailing button[aria-label="设置"]'));
      checks.push(`settings exit restores the opening control's keyboard focus (reduced=${reduced})`);

      if (!reduced) {
        await openImmersive();
        await fastReopen(".immersive-player", () => page.keyboard.press("Escape"), () => page.locator(".bottom-metadata").evaluate(element => element.click()), "immersive");
        await page.keyboard.press("Escape");
        await page.locator(".immersive-player").waitFor({ state: "detached" });
        await openSettings();
        await fastReopen(".modal-backdrop", () => page.keyboard.press("Escape"), () => page.keyboard.press("Control+,"), "settings");
        await page.keyboard.press("Escape");
        await page.locator(".modal-backdrop").waitFor({ state: "detached" });
        checks.push("rapid immersive/settings close and reopen survives previous exit timers");
      }

      const queueToggle = page.getByRole("button", { name: "播放队列", exact: true });
      await queueToggle.click();
      await page.locator(".inspector").waitFor();
      await settle();
      if (!reduced) {
        await fastReopen(".inspector", () => queueToggle.click(), () => queueToggle.click(), "queue sidebar");
        await viewport(980, 640);
        await viewport(1280, 820);
        await noOverflow("resized reopened queue sidebar");
      }
      await watchExit(".inspector", () => queueToggle.click(), reduced, "queue sidebar");
      await page.getByRole("button", { name: "歌词侧栏", exact: true }).click();
      await page.locator(".inspector .lyric-line").first().waitFor();
      await settle();
      await watchExit(".inspector", () => page.getByRole("button", { name: "关闭歌词", exact: true }).click(), reduced, "lyrics sidebar");
      checks.push(`queue and lyrics sidebar exits settle without leftover panels (reduced=${reduced})`);

      if (!reduced) {
        await openImmersive();
        await page.locator(".immersive-player").evaluate(element => element.querySelector('[aria-label="收起播放器"]').click());
        await viewport(980, 640);
        await page.locator(".immersive-player").waitFor({ state: "detached" });
        await noOverflow("resize during immersive exit");
        await openImmersive();
        await geometry(".big-artwork", 1, { contained: true });
        await geometry(".immersive-player .transport > .icon-button", 5, { circular: true, contained: true });
        await page.keyboard.press("Escape");
        await page.locator(".immersive-player").waitFor({ state: "detached" });
        checks.push("resize during exit settles and a later immersive player opens normally");
      }

      await page.evaluate(() => window.glassnote.window("mini"));
      await page.locator(".mini-window").waitFor();
      await settle();
      await geometry(".mini-window .transport > .icon-button", 5, { circular: true });
      await geometry(".mini-window .bottom-metadata > .artwork", 1);
      await checkWindowCorners(app, page, ".mini-window .bottom-player");
      await noOverflow(`mini player, reduced=${reduced}`);
      await page.evaluate(() => window.glassnote.window("mini"));
      await page.locator(".mini-window").waitFor({ state: "detached" });
      await settle();
      checks.push(`mini player transport and artwork preserve square/circle geometry (reduced=${reduced})`);
    }
    assert.deepEqual(errors, [], "renderer emitted no uncaught errors");
    assert.deepEqual(await app.evaluate(() => globalThis.__visualExternalRequests), [], "visual fixtures must not request the network");
    console.log(JSON.stringify({ visualRegressions: "passed", productionRenderer: true, networkRequired: false, checks, exits }, null, 2));
  } catch (error) {
    console.error("Completed visual checks:", JSON.stringify(checks));
    if (app) try {
      const page = await app.firstWindow();
      console.error("Visual diagnostic:", JSON.stringify(await page.evaluate(() => ({ size: { width: innerWidth, height: innerHeight }, motion: document.documentElement.dataset.motion, focus: document.activeElement?.outerHTML.slice(0, 350), overlays: [...document.querySelectorAll(".immersive-player,.modal-backdrop,.inspector")].map(element => { const r = element.getBoundingClientRect(); return { className: element.className, x: r.x, y: r.y, width: r.width, height: r.height, opacity: getComputedStyle(element).opacity }; }), animations: document.getAnimations().map(animation => ({ target: animation.effect?.target?.className, state: animation.playState, timing: animation.effect?.getComputedTiming() })) }))));
    } catch {}
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
