"use strict";
// Real Electron, native shared WebGL2 and deterministic offline content.
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");

async function main() {
  const root = path.resolve(__dirname, "..");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-liquid-theme-"));
  const boot = path.join(profile, "boot.html");
  await fs.writeFile(boot, "<!doctype html><title>Offline liquid theme</title>");
  await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({
    preferences: { theme: "light", materialTheme: "liquid", volume: 0, closeToTray: false },
    queue: Array.from({ length: 32 }, (_, i) => ({ id: 701 + i, name: i ? "沿途风景 · " + (i + 1) : "返程", artist: "测试音乐", duration: 180 })), currentId: 701, currentIndex: 0,
  }));
  await fs.writeFile(path.join(profile, "window.json"), JSON.stringify({ width: 1280, height: 820 }));
  const checks = [], idle = [], errors = [];
  const artifacts = path.join(root, "test-results", "liquid-theme");
  await fs.mkdir(artifacts, { recursive: true });
  let app;
  try {
    const env = { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot, GLASSNOTE_DEV_URL: "" };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ args: [root], cwd: root, env, timeout: 30000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      const raf = requestAnimationFrame.bind(window), cancel = cancelAnimationFrame.bind(window);
      const observed = { callbacks: 0, pending: new Set(), contexts: [], callers: new Map() };
      window.__liquidAudit = observed;
      window.requestAnimationFrame = callback => {
        const caller = callback.toString().slice(0, 120);
        const id = raf(now => { observed.pending.delete(id); observed.callbacks++; observed.callers.set(caller, (observed.callers.get(caller) || 0) + 1); callback(now); });
        observed.pending.add(id); return id;
      };
      window.cancelAnimationFrame = id => { observed.pending.delete(id); cancel(id); };
      const nativeContext = HTMLCanvasElement.prototype.getContext, seen = new WeakSet();
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        const context = nativeContext.call(this, kind, ...args);
        if (kind === "webgl2" && context && !seen.has(context)) {
          seen.add(context);
          const record = { context, draws: 0, lost: 0 };
          observed.contexts.push(record);
          const draw = context.drawArrays.bind(context);
          context.drawArrays = (...values) => { record.draws++; return draw(...values); };
          this.addEventListener("webglcontextlost", () => record.lost++);
        }
        return context;
      };
    });
    await app.evaluate(({ ipcMain, session }) => {
      session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => callback({ cancel: true }));
      ipcMain.removeHandler("glassnote:api");
      const cover = id => {
        const hue = (id * 47) % 360;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">
          <linearGradient id="sky" x2="0" y2="1"><stop stop-color="hsl(${hue},66%,38%)"/><stop offset="1" stop-color="hsl(${hue + 48},88%,84%)"/></linearGradient>
          <path fill="url(#sky)" d="M0 0H200V200H0z"/><circle cx="${55 + id % 90}" cy="80" r="40" fill="#fff4c7"/>
          <path fill="#121430" opacity=".65" d="M0 135 Q48 85 125 136T240 105V200H0Z"/>
          <path fill="#10122c" d="M0 151 Q70 195 155 137T220 149V200H0Z"/></svg>`;
        return "data:image/svg+xml," + encodeURIComponent(svg);
      };
      ipcMain.handle("glassnote:api", async (_event, action) => {
        if (action === "profile") return { userId: 10, nickname: "听歌的人" };
        if (action === "library") return Array.from({ length: 12 }, (_, i) => ({
          id: i + 3300, name: ["喜欢的音乐", "夜晚的钢琴曲", "公路旅行", "工作时听的纯音乐"][i % 4] + " · " + (i + 1),
        }));
        if (action === "playlist") return { tracks: [] };
        if (action === "home" || action === "discover") {
          const discover = action === "discover";
          const base = discover ? 1700 : 1100;
          const titles = discover ? ["海边日落", "漫游世界", "慢摇与爵士", "流行精选", "睡前的十分钟"] :
            ["夜曲", "安静的午后，听一首适合独自散步的歌 · 2026", "宝藏小众歌单 | 欧美", "PianoConcertosAndNocturnes", "古典乐精选"];
          return {
            playlists: Array.from({ length: 28 }, (_, i) => ({ id: i + base, name: titles[i % titles.length], artwork: cover(i + base), trackCount: 10 + i, playCount: 100 })),
            tracks: Array.from({ length: 45 }, (_, i) => ({ id: i + base + 1000, name: `Glass song ${i + 1}`, artist: "Glass artist", album: "Glass album", duration: 120, artwork: cover(i + base + 1000) })),
          };
        }
        return [];
      });
    });
    await page.goto(pathToFileURL(path.join(root, "dist", "index.html")).href);
    await page.locator('.app-shell[data-material-theme="liquid"]').waitFor();
    await page.waitForFunction(() => {
      const surfaces = [...document.querySelectorAll("[data-liquid-control]")];
      return surfaces.length > 15 && surfaces.every(host => host.dataset.webglState === "ready");
    });
    const audit = await page.evaluate(() => ({
      nativeContexts: window.__liquidAudit.contexts.length,
      controls: [...document.querySelectorAll("[data-liquid-control]")].map(host => ({ name: host.getAttribute("aria-label") || host.className, kind: host.dataset.liquidControl, width: host.offsetWidth, height: host.offsetHeight, canvas: !!host.querySelector(":scope > canvas") })),
    }));
    assert.equal(audit.nativeContexts, 1, "all controls share one native WebGL2 context");
    assert.ok(audit.controls.some(control => control.kind === "sidebar"));
    assert.ok(audit.controls.some(control => control.name.includes("nav-item") || control.name === "首页"));
    assert.ok(audit.controls.some(control => control.kind === "daily"));
    assert.ok(audit.controls.every(control => control.canvas));
    checks.push("visible navigation, sidebar, cards, playback and window actions draw with one native WebGL2 context");
    await page.locator(".bottom-metadata").click();
    // During the crossfade, the departing lyric layer must not be captured
    // in the new queue's cached glass. Use an unmistakable foreground colour.
    await page.locator(".immersive-layer").evaluate(async el => {
      await Promise.all(el.closest(".immersive-player").getAnimations({ subtree: true })
        .filter(a => Number.isFinite(a.effect.getComputedTiming().iterations)).map(a => a.finished.catch(() => {})));
      el.style.background = "#00ff00";
    });
    await page.locator('[aria-label="沉浸队列"]').click();
    const queue = page.locator(".immersive-queue .queue-scroll");
    await queue.locator(".queue-row:first-child[data-glass-ready]").waitFor();
    await page.locator(".immersive-layer.is-closing").waitFor({ state: "detached" });
    const leaked = await queue.locator(".queue-row[data-glass-ready] > canvas").evaluateAll(canvases =>
      canvases.some(canvas => {
        const box = canvas.getBoundingClientRect(), row = canvas.parentElement.getBoundingClientRect();
        const y = (row.y + row.height / 2 - box.y) * canvas.height / box.height;
        const [r, g, b] = canvas.getContext("2d").getImageData(canvas.width / 2, y, 1, 1).data;
        return g - Math.max(r, b) > 60;
      }));
    assert.equal(leaked, false, "queue lenses must not retain the previous lyric layer");
    assert.equal(await queue.locator(".queue-row").count(), 32);
    await queue.evaluate(el => el.scrollTop = el.scrollHeight);
    await queue.locator(".queue-row:last-child[data-glass-ready]").waitFor();
    assert.ok(await queue.locator(".queue-row[data-glass-ready]").count() < 18);
    await queue.evaluate(el => el.scrollTop = 0);
    await queue.locator(".queue-row:first-child[data-glass-ready]").waitFor();
    await queue.locator(".queue-row").nth(1).hover();
    await queue.locator(".queue-remove").nth(1).click();
    assert.equal(await queue.locator(".queue-row").count(), 31);
    assert.equal(await queue.locator(".queue-row.is-current strong").innerText(), "返程");
    await page.locator('.immersive-player [aria-label="收起播放器"]').click();
    await page.locator(".immersive-player").waitFor({ state: "detached" });
    checks.push("32-song queue excludes departing lyrics from its glass and removing a track leaves playback intact");

    const numberShape = await page.locator(".row-number").first().evaluate(host => ({ width: host.offsetWidth, height: host.offsetHeight, radius: getComputedStyle(host).borderRadius }));
    assert.equal(numberShape.width, numberShape.height, "track index buttons stay square");
    assert.equal(numberShape.radius, "50%", "track index buttons use a circle");
    const metadataBefore = await page.locator(".bottom-metadata").boundingBox();
    const artworkBefore = await page.locator(".bottom-metadata > .artwork").boundingBox();
    assert.ok(artworkBefore.width <= 40 && artworkBefore.height <= 40, "player artwork has a fixed square size");
    await page.locator(".volume-slider-host").waitFor({ state: "visible" });
    assert.equal(await page.locator(".volume-slider-host").evaluate(el => getComputedStyle(el).opacity), "1");
    await page.locator(".volume-control").hover();
    await page.waitForFunction(() => document.querySelector(".volume-slider-host")?.dataset.liquidControl === "slider" && document.querySelector(".volume-slider-host")?.dataset.webglState === "ready");
    assert.ok(await page.locator(".volume-slider-host > canvas").count() === 1, "player volume track receives the real WebGL liquid surface");
    const metadataAfter = await page.locator(".bottom-metadata").boundingBox();
    const artworkAfter = await page.locator(".bottom-metadata > .artwork").boundingBox();
    assert.deepEqual(metadataAfter, metadataBefore, "volume hover never reflows the song metadata surface");
    assert.deepEqual(artworkAfter, artworkBefore, "volume hover never scales or moves the cover");
    assert.ok(artworkAfter.x >= metadataAfter.x && artworkAfter.y >= metadataAfter.y && artworkAfter.x + artworkAfter.width <= metadataAfter.x + metadataAfter.width && artworkAfter.y + artworkAfter.height <= metadataAfter.y + metadataAfter.height, "cover remains inside its rounded glass metadata surface");
    await page.screenshot({ path: path.join(artifacts, "volume-slider-hover.png") });
    checks.push("always-visible volume preserves the fixed circular track index, song surface and contained square cover geometry");

    const delay = ms => page.evaluate(value => new Promise(resolve => setTimeout(resolve, value)), ms);
    const assertIdle = async label => {
      // Clear transient hover on an empty corner, then let the upstream pointer
      // sheen settle as it would when the cursor leaves the window.
      const edge = await page.evaluate(() => ({ x: Math.max(1, innerWidth - 3), y: Math.max(1, innerHeight - 3) }));
      await page.mouse.move(edge.x, edge.y);
      await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" })));
      await delay(350);
      const deadline = Date.now() + 3500;
      let result;
      while (Date.now() < deadline) {
        const start = await page.evaluate(() => ({ callbacks: window.__liquidAudit.callbacks, draws: window.__liquidAudit.contexts.reduce((sum, record) => sum + record.draws, 0), callers: Object.fromEntries(window.__liquidAudit.callers) }));
        await delay(600);
        const end = await page.evaluate(() => ({ callbacks: window.__liquidAudit.callbacks, pending: window.__liquidAudit.pending.size, draws: window.__liquidAudit.contexts.reduce((sum, record) => sum + record.draws, 0), callers: Object.fromEntries(window.__liquidAudit.callers) }));
        result = { callbacks: end.callbacks - start.callbacks, pending: end.pending, draws: end.draws - start.draws, callers: Object.entries(end.callers).map(([source, count]) => [source, count - (start.callers[source] || 0)]).filter(([, count]) => count) };
        if (result.callbacks === 0 && result.draws === 0 && result.pending === 0) {
          idle.push({ label, ...result });
          return;
        }
        await delay(100);
      }
      assert.fail(`${label}: glass animation did not become idle within the bounded settle window ${JSON.stringify(result)}`);
    };
    await assertIdle("liquid home");
    await page.screenshot({ path: path.join(artifacts, "home.png") });
    await page.locator('.sidebar [aria-label="搜索"]').evaluate(button => button.click());
    await page.locator('.page-scroll[data-page="search"]').waitFor();
    await delay(350);
    const measureExit = () => page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const rail = document.querySelector(".sidebar-playlists").getBoundingClientRect();
      const controls = [...document.querySelectorAll(".window-controls button, .sidebar-playlists button, .account-button")]
        .filter(button => {
          const r = button.getBoundingClientRect();
          return !button.closest(".sidebar-playlists") || (r.top >= rail.top && r.bottom <= rail.bottom);
        });
      const read = (hosts = controls) => hosts.map(button => {
        const canvas = button.querySelector(":scope > canvas");
        if (!canvas || !button.hasAttribute("data-glass-ready")) throw new Error("Missing glass on " + button.outerHTML.slice(0, 120));
        const r = button.getBoundingClientRect(), b = canvas.getBoundingClientRect();
        const x = (r.left + r.width / 2 - b.left) * canvas.width / b.width;
        const y = (r.top + r.height / 2 - b.top) * canvas.height / b.height;
        return [...canvas.getContext("2d").getImageData(x, y, 1, 1).data];
      });
      const baseline = read();
      const delta = hosts => read(hosts).map((pixel, i) => Math.max(...pixel.map((v, c) => Math.abs(v - baseline[i][c]))));
      const style = document.createElement("style");
      const shade = document.documentElement.dataset.theme === "dark" ? "#fff9aa" : "#90122b";
      style.textContent = ".immersive-player .immersive-shade {background:" + shade + "!important}";
      document.head.append(style);
      try {
        document.querySelector(".bottom-metadata").click();
        await new Promise(resolve => setTimeout(resolve, 650));
        const inside = delta(controls.slice(0, 3));
        document.querySelector('.immersive-player [aria-label="收起播放器"]').click();
        const samples = [];
        const start = performance.now();
        do {
          await frame();
          const closing = !!document.querySelector(".immersive-player.is-closing");
          samples.push({ closing, delta: delta() });
          if (!closing) break;
          if (performance.now() - start > 2000) throw new Error("Player did not close");
        } while (true);
        return { inside, first: samples[0], removed: samples.at(-1), count: samples.length,
          worst: baseline.map((_, i) => Math.max(...samples.map(sample => sample.delta[i]))) };
      } finally { style.remove(); }
    });
    const checkExit = async () => {
      const result = await measureExit();
      console.log("Immersive exit", JSON.stringify(result));
      assert.ok(result.inside.every(v => v > 60), "window glass sampled the contrasting player");
      assert.ok(result.first.closing && !result.removed.closing && result.worst.length >= 5);
      assert.ok(result.worst.every(v => v < 25), "outgoing player must not tint the title bar, playlists or account");
      return result;
    };
    const exitFrames = { light: await checkExit() };
    await page.screenshot({ path: path.join(artifacts, "immersive-exit.png") });
    await page.locator('.sidebar [aria-label="首页"]').evaluate(button => button.click());
    await assertIdle("after immersive exit");
    checks.push("window controls, playlists and account restore their own backdrop throughout immersive exit");
    const switchFrames = await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const samples = [];
      const rail = document.querySelector(".sidebar > canvas");
      for (const label of ["发现", "本地音乐", "首页", "发现", "首页"]) {
        const before = document.querySelector(".page-scroll").dataset.page;
        const daily = document.querySelector(".quick-card.daily > canvas");
        const surface = samples.length && document.querySelector(".media-card > canvas");
        const button = [...document.querySelectorAll(".sidebar .nav-item")].find(b => b.innerText.trim() === label);
        const start = performance.now();
        button.click();
        if (!samples.length) {
          while (!document.querySelector(".media-card[data-glass-ready]") || document.querySelector(".page-scroll").dataset.page === before) {
            if (performance.now() - start > 3000) throw new Error("Discover did not load");
            await frame();
          }
        }
        for (let i = 0; i < 5; i++) {
          await frame();
          const page = document.querySelector(".page-scroll");
          const controls = [...page.querySelectorAll("button:not(.text-link)")].filter(b => {
            const r = b.getBoundingClientRect();
            return r.width && r.height && r.bottom > page.getBoundingClientRect().top && r.top < innerHeight;
          });
          if (daily && label !== "本地音乐" && !daily.isConnected) throw new Error("Shared recommendation header was recreated");
          if (surface && label !== "本地音乐" && !surface.isConnected) throw new Error("Cached feed rebuilt the glass grid");
          const covers = [...page.querySelectorAll(".media-card img")].slice(0, 10);
          const nearCards = [...page.querySelectorAll(".media-card")].filter(card => {
            const top = card.getBoundingClientRect().top;
            return top > innerHeight && top < innerHeight + 215;
          });
          samples.push({ label, i, ms: Math.round(performance.now() - start), changed: page.dataset.page !== before, sidebar: rail.isConnected && rail.parentElement.hasAttribute("data-glass-ready"),
            buffered: nearCards.length, prepainted: nearCards.filter(card => card.hasAttribute("data-glass-ready")).length,
            title: page.querySelector(".media-card strong")?.textContent, loaded: covers.filter(img => img.complete && img.naturalWidth).length,
            cards: page.querySelectorAll(".media-card").length, skeleton: !!page.querySelector(".skeleton-grid"),
            missing: controls.filter(b => !b.hasAttribute("data-glass-ready")).map(b => b.className) });
        }
      }
      return samples;
    });
    console.log("Navigation first frames", switchFrames.filter(s => !s.i));
    assert.ok(switchFrames.every(s => s.changed && s.sidebar && !s.skeleton && !s.missing.length &&
      (s.label === "本地音乐" || (s.cards > 0 && s.loaded === 10 && s.title === (s.label === "首页" ? "夜曲" : "海边日落")))), JSON.stringify(switchFrames.filter(s => !s.i)));
    checks.push("cached navigation presents content and visible lenses together, with no skeleton or sidebar remount");
    assert.ok(switchFrames.some(s => s.buffered > 0) && switchFrames.every(s => s.buffered === s.prepainted),
      "the next row of cards has glass before scrolling into view");
    // Two solid backgrounds make it possible to detect a player that still
    // reflects the outgoing page even though its controls are already ready.
    const dockFrames = await page.evaluate(async () => {
      const style = document.createElement("style");
      style.textContent = '.page-scroll[data-page="local"] .page-content { background: #f20a16 } .page-scroll[data-page="recent"] .page-content { background: #1026f9 }';
      document.head.append(style);
      const canvas = document.querySelector(".bottom-player > canvas");
      const samples = [];
      try {
        for (const name of ["本地音乐", "最近播放", "本地音乐", "首页"]) {
          document.querySelector(`.sidebar .nav-item[aria-label="${name}"]`).click();
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (name === "首页") break;
          const bounds = canvas.getBoundingClientRect();
          const dock = canvas.parentElement.getBoundingClientRect();
          const y = (dock.top + dock.height / 2 - bounds.top) * canvas.height / bounds.height;
          const pixel = canvas.getContext("2d").getImageData(canvas.width / 2, y, 1, 1).data;
          samples.push(pixel[0] - pixel[2]);
        }
      } finally { style.remove(); }
      return samples;
    });
    assert.ok(dockFrames.every((value, i) => (i % 2 ? -1 : 1) * value > 30), JSON.stringify(dockFrames));
    checks.push("the persistent player refracts the new page on its first frame, including rapid reversals");
    const layout = await page.evaluate(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const rail = document.querySelector(".sidebar-playlists");
      const account = bounds(".account-button"), sidebar = bounds(".sidebar");
      const cards = [...document.querySelectorAll(".media-card")].slice(0, 5);
      const gaps = [".history-controls", ".sidebar-top", ".sidebar-playlists", ".sidebar-footer"].map((selector, i) => {
        const [a, b] = [...document.querySelectorAll(selector + " > button")].slice(0, 2).map(el => el.getBoundingClientRect());
        return i === 0 || i === 3 ? b.left - a.right : b.top - a.bottom;
      });
      return { gaps, scrolling: rail.scrollHeight > rail.clientHeight, xOverflow: rail.scrollWidth - rail.clientWidth,
        accountInset: Math.min(sidebar.bottom - account.bottom, account.top - rail.getBoundingClientRect().bottom),
        cards: cards.map(card => {
          const r = card.getBoundingClientRect(), title = card.querySelector("strong"), sub = card.querySelector("small");
          const t = title.getBoundingClientRect(), s = sub.getBoundingClientRect();
          return { height: r.height, inset: Math.min(t.left-r.left, r.right-t.right, r.bottom-s.bottom, s.left-r.left, r.right-s.right),
            centered: [title, sub].every(el => getComputedStyle(el).textAlign === "center") };
        }) };
    });
    assert.ok(layout.cards.every(c => c.centered && c.inset >= 9 && Math.abs(c.height - layout.cards[0].height) < 1), JSON.stringify(layout));
    assert.ok(layout.scrolling && !layout.xOverflow && layout.accountInset >= 10 && layout.gaps.every(g => g >= 9), JSON.stringify(layout));
    checks.push("centered captions have even card heights and inset edges, sidebar scrolls only vertically and controls stay separated");
    assert.equal(await page.locator(".media-art").first().evaluate(el => getComputedStyle(el).boxShadow), "none");
    const rimPixels = await page.locator(".media-card[data-glass-ready]").evaluateAll(cards =>
      cards.slice(0, 5).map(card => {
        const r = card.getBoundingClientRect(), canvas = card.querySelector(":scope > canvas");
        const box = canvas.getBoundingClientRect();
        return [...canvas.getContext("2d").getImageData(
          Math.floor((r.left + r.width / 2 - box.left) * canvas.width / box.width),
          Math.floor((r.bottom - 6 - box.top) * canvas.height / box.height), 1, 1).data];
      }));
    assert.ok(rimPixels.length >= 3 && rimPixels.every(([r,g,b,a]) =>
      a > 240 && Math.min(r,g,b) > 195 && Math.max(r,g,b) - Math.min(r,g,b) < 28), JSON.stringify(rimPixels));
    checks.push("card captions stay clear of cover shadows and coloured reflections from the next row");
    const nav = page.getByRole("button", { name: "搜索", exact: true });
    const before = await nav.boundingBox();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await delay(160);
    const pressed = await nav.boundingBox();
    assert.ok(pressed.width > before.width, "upstream pressure swells the real host");
    await page.mouse.move(before.x + before.width / 2 + 85, before.y + before.height / 2 + 30);
    await delay(160);
    const dragged = await nav.evaluate(host => ({ translate: host.style.translate, scale: host.style.scale }));
    assert.ok(dragged.translate && dragged.translate !== "none", "held glass follows the pointer through the upstream pull spring");
    await page.screenshot({ path: path.join(artifacts, "drag.png") });
    const edge = await page.evaluate(() => ({ x: Math.max(1, innerWidth - 3), y: Math.max(1, innerHeight - 3) }));
    await page.mouse.move(edge.x, edge.y);
    await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" })));
    await page.mouse.up();
    await assertIdle("released pull");
    const released = await nav.evaluate(host => ({ translate: host.style.translate, scale: host.style.scale }));
    assert.ok(!released.translate || released.translate === "none");
    checks.push("native upstream hover, pressure, drag damping and release return the host to rest");

    const firstCount = await page.locator("[data-liquid-control]").count();
    const card = await page.locator(".media-card").first().boundingBox();
    await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
    await delay(1200);
    const scroll = await page.evaluate(async () => {
      const scroller = document.querySelector(".page-scroll");
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const stats = [];
      const context = window.__liquidAudit.contexts[0].context;
      const info = context.getExtension("WEBGL_debug_renderer_info");
      const gpu = info && context.getParameter(info.UNMASKED_RENDERER_WEBGL);
      let previous = await frame();
      const travel = Math.min(1400, scroller.scrollHeight - scroller.clientHeight);
      for (let i = 1; i <= 120; i++) {
        scroller.scrollTop = travel * (1 - Math.abs(i - 60) / 60);
        const now = await frame();
        stats.push(now - previous);
        previous = now;
      }
      stats.sort((a,b) => a - b);
      return { gpu, travel, dpr: devicePixelRatio, frames: stats.length,
        p50: +stats[59].toFixed(2), p95: +stats[113].toFixed(2), max: +stats.at(-1).toFixed(2),
        over33ms: stats.filter(ms => ms > 33.4).length };
    });
    console.log("Scroll frame intervals (ms)", scroll);
    await page.mouse.move(edge.x, edge.y);
    await delay(550);
    const tracking = await page.evaluate(async () => {
      const scroller = document.querySelector(".page-scroll");
      const content = scroller.querySelector(".page-content");
      const canvas = document.querySelector(".bottom-player > canvas");
      const child = document.querySelector(".bottom-metadata > canvas");
      const fixed = [...document.querySelectorAll(".window-controls button > canvas, .toolbar-trailing button > canvas")];
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const marker = document.createElement("div");
      const position = content.style.position;
      content.style.position = "relative";
      const y = canvas.parentElement.getBoundingClientRect().top + canvas.parentElement.offsetHeight / 2;
      marker.style.cssText = "position:absolute; z-index:10; left:0; right:0; pointer-events:none";
      marker.style.top = (y - content.getBoundingClientRect().top - 40) + "px";
      for (const color of ["#f20a16", "#1026f9", "#f20a16", "#1026f9"]) {
        const band = document.createElement("div");
        band.style.cssText = "height:96px;background:" + color;
        marker.append(band);
      }
      content.append(marker);
      await new Promise(resolve => setTimeout(resolve, 350));
      const samples = [];
      try {
        for (const offset of [12, 108, 204, 300, 204, 108, 12]) {
          scroller.scrollTop = offset;
          await frame();
          await frame();
          const r = canvas.getBoundingClientRect();
          const pixel = canvas.getContext("2d").getImageData(canvas.width / 2, (y-r.top)*canvas.height/r.height, 1, 1).data;
          const childPixel = child.getContext("2d").getImageData(child.width / 2, child.height / 2, 1, 1).data;
          const lenses = [canvas, ...fixed, ...document.querySelectorAll(".page-scroll [data-glass-ready] > canvas")];
          samples.push({ offset, redBlue: pixel[0] - pixel[2], inner: childPixel[0] - childPixel[2], visible: lenses.every(c =>
            c.isConnected && c.parentElement.hasAttribute("data-glass-ready") && getComputedStyle(c).opacity === "1" &&
            getComputedStyle(c).visibility === "visible" && getComputedStyle(c.parentElement).backdropFilter === "none") });
        }
      } finally {
        marker.remove();
        content.style.position = position;
      }
      return { fixed: fixed.length, samples };
    });
    console.log("Live refraction", tracking);
    assert.ok(tracking.fixed >= 5 && tracking.samples.every(s => s.visible), "dock, buttons and moving lenses stay visible in both directions");
    assert.ok(tracking.samples.every((s, i) => (i % 2 ? -1 : 1) * s.redBlue > 30), "dock pixels track the foreground band during scroll, including reversals");
    assert.ok(tracking.samples.every((s, i) => (i % 2 ? -1 : 1) * s.inner > 15), "inner glass tracks the same frame as its parent");
    await page.locator(".page-scroll").evaluate(host => { host.scrollTop = 120; });
    await page.screenshot({ path: path.join(artifacts, "player-scroll-live.png") });
    checks.push("WebGL stays visible during scroll and refracts each moving colour band before settling");

    await page.locator(".page-scroll").evaluate(host => { host.scrollTop = host.scrollHeight; });
    await delay(500);
    const remainingDaily = await page.locator('.quick-card.daily[data-liquid-control]').count();
    assert.equal(remainingDaily, 0, "offscreen controls release their GPU view");
    assert.ok(await page.locator("[data-liquid-control]").count() < firstCount + 30);
    await assertIdle("scrolled liquid home");
    const row = page.locator(".track-row").last();
    await row.locator(".track-main").hover();
    await delay(300);
    const actions = await row.locator(".row-number, .row-heart, .row-more").evaluateAll(buttons =>
      buttons.map(b => b.hasAttribute("data-glass-ready") && !!b.querySelector(":scope > canvas") && getComputedStyle(b).opacity === "1"));
    assert.deepEqual(actions, [true, true, true], "hovering the title reveals three ready WebGL actions");
    await row.screenshot({ path: path.join(artifacts, "track-actions.png") });
    checks.push("scrolling releases offscreen canvases without leaving an animation loop");

    const underlying = await page.evaluateHandle(() => [
      document.querySelector(".sidebar > canvas"),
      document.querySelector(".track-row:last-child .row-number > canvas"),
    ]);
    await page.keyboard.press("Control+,");
    const dialog = page.getByRole("dialog", { name: "设置", exact: true });
    await dialog.waitFor();
    await delay(500);
    assert.ok(await underlying.evaluate(canvases => canvases.every(canvas =>
      canvas?.isConnected && canvas.parentElement.hasAttribute("data-glass-ready"))),
      "settings retains the original sidebar and track canvases");
    await underlying.dispose();
    await assertIdle("glass page behind settings");
    await page.screenshot({ path: path.join(artifacts, "settings-over-tracks.png") });
    const presets = dialog.getByRole("group", { name: "玻璃质感" });
    const preview = dialog.locator(".glass-preview");
    await preview.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await preview.locator(".glass-preview-lens[data-glass-ready] > canvas").waitFor();
    const detail = {};
    assert.equal(await presets.getByRole("button", { name: "均衡" }).getAttribute("aria-pressed"), "true");
    const lenses = await page.evaluateHandle(() => [
      document.querySelector('[data-webgl-glass="dock"] > canvas'),
      document.querySelector('.sidebar > canvas'),
    ]);
    const samples = [];
    for (const [value, label] of [["clear", "清透"], ["frosted", "柔和"], ["balanced", "均衡"]]) {
      const option = presets.getByRole("button", { name: label });
      await option.click();
      await page.mouse.move(2, 2);
      await page.waitForFunction(async preset => (await window.glassnote.loadState()).preferences.glassPreset === preset, value);
      assert.equal(await option.getAttribute("aria-pressed"), "true");
      await preview.screenshot({ path: path.join(artifacts, "glass-" + value + ".png") });
      // Measure the same strip across the wave in every finish. Adjacent
      // luma differences ignore colour shifts and measure fine detail.
      detail[value] = await preview.locator(".glass-preview-lens > canvas").evaluate(canvas => {
        const rect = canvas.getBoundingClientRect(), lens = canvas.parentElement.getBoundingClientRect();
        const sx = canvas.width / rect.width, sy = canvas.height / rect.height;
        const x = Math.round((lens.left + lens.width * 0.15 - rect.left) * sx);
        const y = Math.round((lens.top + lens.height / 2 - rect.top) * sy);
        const width = Math.round(lens.width * 0.7 * sx);
        const pixels = canvas.getContext("2d").getImageData(x, y, width, 1).data;
        let total = 0, previous = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const luma = pixels[i] * 0.213 + pixels[i + 1] * 0.715 + pixels[i + 2] * 0.072;
          if (i) total += Math.abs(luma - previous);
          previous = luma;
        }
        return total / (width - 1);
      });
      samples.push(await lenses.evaluate(canvases => canvases.map(canvas => {
        if (!canvas?.isConnected) throw Error("preset replaced a glass canvas");
        return canvas.getContext("2d").getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1)
          .data.reduce((sum, channel) => sum + channel, 0);
      })));
    }
    await lenses.dispose();
    console.log("Wave detail", detail);
    assert.ok(detail.clear > 5 && detail.clear > 1.2 * detail.balanced && detail.balanced > 2 * detail.frosted,
      "preset must change the visible detail of the same waveform " + JSON.stringify(detail));
    checks.push("clear, balanced and frosted transmit progressively less waveform detail");
    for (const i of [0, 1]) assert.equal(new Set(samples.map(row => row[i])).size, 3, JSON.stringify(samples));
    checks.push("three persisted presets repaint the mounted dock and sidebar in place");
    // A saturated marker directly behind the modal catches an accidental
    // application-wide snapshot even on a page without real album artwork.
    const addMarker = () => page.evaluate(() => {
      const marker = document.createElement("div");
      marker.id = "quality-backdrop-test";
      marker.style.cssText = "position:absolute;inset:20% 8% 20% 55%;background:#00ff00;z-index:39;pointer-events:none";
      document.querySelector(".app-shell").append(marker);
    });
    const removeMarker = () => page.evaluate(() => document.querySelector("#quality-backdrop-test").remove());
    await addMarker();
    const settingsFrames = await page.evaluate(async () => {
      const samples = [];
      const record = async (control, selectors) => {
        control.click();
        await new Promise(resolve => requestAnimationFrame(resolve));
        for (const selector of selectors) {
          const host = document.querySelector(selector);
          samples.push({ selector, ready: !!host?.hasAttribute("data-glass-ready") && !!host.querySelector(":scope > canvas") });
        }
      };
      const tabs = document.querySelectorAll(".settings-sidebar .nav-item");
      await record(tabs[1], [".quality-select-trigger", ".settings-volume-slider"]);
      await record(tabs[0], [".theme-options button"]);
      await record(tabs[1], [".quality-select-trigger", ".settings-volume-slider"]);
      await record(document.querySelector(".quality-select-trigger"), [".quality-select-menu"]);
      document.querySelector(".quality-select-trigger").click();
      return samples;
    });
    console.log("Settings first frames", settingsFrames);
    assert.ok(settingsFrames.every(frame => frame.ready), JSON.stringify(settingsFrames));
    checks.push("switching settings tabs and opening the quality menu show their glass on the first frame");
    await page.waitForFunction(() => document.querySelector(".settings-volume-slider")?.dataset.liquidControl === "slider" && document.querySelector(".settings-volume-slider")?.dataset.webglState === "ready");
    assert.ok(await dialog.locator(".settings-volume-slider > canvas").count() === 1, "settings volume track receives the real WebGL liquid surface");
    const quality = page.getByRole("combobox", { name: "在线播放音质", exact: true });
    await quality.click();
    const qualityMenu = page.getByRole("listbox", { name: "在线播放音质", exact: true });
    await qualityMenu.waitFor();
    await page.waitForFunction(() => {
      const menu = document.querySelector(".quality-select-menu");
      return menu?.dataset.liquidControl === "popover" && menu.dataset.webglState === "ready";
    });
    await page.waitForFunction(() => document.querySelector(".quality-select-menu")?.getAnimations().every(animation => animation.playState !== "running"));
    const qualityGeometry = await page.evaluate(() => {
      const trigger = document.querySelector(".quality-select-trigger").getBoundingClientRect();
      const menu = document.querySelector(".quality-select-menu").getBoundingClientRect();
      return { triggerRight: trigger.right, triggerBottom: trigger.bottom, menuRight: menu.right, menuTop: menu.top };
    });
    assert.ok(Math.abs(qualityGeometry.triggerRight - qualityGeometry.menuRight) < 4, "quality menu aligns to its trigger: " + JSON.stringify(qualityGeometry));
    assert.ok(qualityGeometry.menuTop >= qualityGeometry.triggerBottom && qualityGeometry.menuTop - qualityGeometry.triggerBottom <= 8, "quality menu opens directly below its trigger: " + JSON.stringify(qualityGeometry));
    assert.equal(await page.locator(".quality-select-menu > canvas").count(), 1, "quality choices receive one rounded WebGL glass surface");
    const verifyMenuBase = async () => {
      const pixels = await qualityMenu.locator(":scope > canvas").evaluate(canvas => {
        const ctx = canvas.getContext("2d");
        return [0.35, 0.5, 0.65].map(y =>
          [...ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height * y), 1, 1).data]);
      });
      assert.ok(pixels.every(([r,g,b,a]) => a > 245 && Math.max(r,g,b) - Math.min(r,g,b) < 22),
        "quality menu must isolate the page beneath settings " + JSON.stringify(pixels));
    };
    await verifyMenuBase();
    await removeMarker();
    assert.equal(await page.getByRole("option", { name: "极高", exact: true }).getAttribute("aria-selected"), "true");
    await page.screenshot({ path: path.join(artifacts, "settings-playback-quality-dropdown.png") });
    const list = qualityMenu.locator(".quality-select-options");
    assert.ok(await list.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight), "all five choices fit without either scrollbar");
    await page.keyboard.press("End");
    assert.equal(await quality.getAttribute("aria-activedescendant"), "online-quality-option-4");
    await page.keyboard.press("Escape");
    await qualityMenu.waitFor({ state: "hidden" });
    assert.ok(await dialog.isVisible() && await quality.evaluate(el => document.activeElement === el), "Escape closes only the list and keeps trigger focus");
    await page.keyboard.press("ArrowDown");
    await qualityMenu.waitFor();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    assert.equal((await quality.innerText()).trim(), "Hi-Res");
    await quality.click();
    checks.push("playback quality is a keyboard-accessible liquid-glass listbox with a custom selected state");
    await page.getByRole("option", { name: "无损 FLAC", exact: true }).click();
    assert.equal((await quality.innerText()).trim(), "无损 FLAC", "custom quality selection updates the playback preference control");
    await page.screenshot({ path: path.join(artifacts, "settings-playback-volume.png") });
    await dialog.locator(".settings-sidebar .nav-item").first().click();
    await dialog.locator(".theme-options > button").nth(1).click();
    await dialog.locator("#font-scale-slider").press("End");
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130" && document.documentElement.dataset.theme === "dark");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 640));
    await presets.evaluate(el => {
      const panel = el.closest(".settings-scroll");
      panel.scrollTop = Math.max(0, el.offsetTop - Math.round(panel.clientHeight / 2));
    });
    await delay(400);
    const presetLayout = await presets.evaluate(group => {
      const panel = group.closest(".settings-scroll");
      const bounds = panel.getBoundingClientRect();
      const buttons = [...group.querySelectorAll("button")].map(button => {
        const r = button.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
      });
      return { bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom }, buttons };
    });
    assert.ok(presetLayout.buttons.length === 3 && presetLayout.buttons.every((r, i) =>
      r.left >= presetLayout.bounds.left && r.right <= presetLayout.bounds.right &&
      r.top >= presetLayout.bounds.top && r.bottom <= presetLayout.bounds.bottom &&
      (i === 0 || r.left > presetLayout.buttons[i - 1].right)
    ), "all three preset buttons fit at 980x640 and 130% " + JSON.stringify(presetLayout));
    await page.screenshot({ path: path.join(artifacts, "glass-presets-dark-130.png") });
    await dialog.locator(".settings-sidebar .nav-item").nth(1).click();
    await addMarker();
    await quality.click();
    await qualityMenu.waitFor();
    await delay(400);
    assert.ok(await list.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight), "quality options still fit at 130% and minimum window size");
    await verifyMenuBase();
    await removeMarker();
    checks.push("neither light nor dark listboxes sample the saturated marker under the settings window");
    await page.screenshot({ path: path.join(artifacts, "quality-dark-130.png") });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.locator(".page-scroll").evaluate(el => { el.scrollTop = 300; });
    await page.locator(".sidebar-playlists").evaluate(el => { el.scrollTop = el.scrollHeight; });
    await delay(650);
    await page.mouse.move(2, 2);
    await delay(250);
    const narrow = await page.evaluate(() => {
      const rail = document.querySelector(".sidebar-playlists");
      const rect = el => el.getBoundingClientRect();
      const user = rect(document.querySelector(".account-button"));
      const last = rect(rail.lastElementChild);
      const card = document.querySelector(".media-card");
      const dock = rect(document.querySelector(".bottom-player"));
      const tools = rect(document.querySelector(".bottom-actions"));
      const info = rect(document.querySelector(".bottom-metadata"));
      const transport = rect(document.querySelector(".bottom-player .transport"));
      return { overflow: rail.scrollWidth - rail.clientWidth, gap: user.top - last.bottom,
        dockGap: Math.min(info.left - transport.right, tools.left - info.right, dock.right - tools.right),
        lastVisible: last.top >= rect(rail).top && last.bottom <= rect(rail).bottom + 1,
        bottom: rect(card).bottom - rect(card.querySelector("small")).bottom };
    });
    assert.ok(narrow.lastVisible && narrow.overflow === 0 && narrow.gap > 9 && narrow.bottom > 9 && narrow.dockGap > 9, JSON.stringify(narrow));
    await page.screenshot({ path: path.join(artifacts, "dark-130.png") });
    await page.locator(".media-card").nth(1).hover();
    await delay(450);
    await page.screenshot({ path: path.join(artifacts, "dark-hover-130.png") });
    await page.mouse.move(2, 2);
    await assertIdle("before dark immersive exit");
    exitFrames.dark = await checkExit();
    await page.screenshot({ path: path.join(artifacts, "immersive-exit-dark.png") });
    checks.push("dark theme at 980x640 and 130% keeps the last playlist, account, card captions and all five quality options inside");
    await page.keyboard.press("Control+,");
    await dialog.waitFor();
    await delay(400);
    await dialog.getByRole("switch", { name: "减少动态效果", exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll("[data-liquid-control]")].every(host => host.dataset.webglState === "reduced-motion"));
    await assertIdle("reduced motion liquid controls");
    await dialog.getByRole("switch", { name: "减少动态效果", exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll("[data-liquid-control]")].every(host => host.dataset.webglState === "ready"));
    await page.screenshot({ path: path.join(artifacts, "settings.png") });
    const lost = await page.evaluate(() => {
      const extension = window.__liquidAudit.contexts[0].context.getExtension("WEBGL_lose_context");
      if (!extension) return false;
      extension.loseContext(); return true;
    });
    assert.equal(lost, true);
    await page.waitForFunction(() => [...document.querySelectorAll("[data-liquid-control]")].every(host => host.dataset.webglState === "fallback"));
    await assertIdle("native context loss");
    checks.push("native context loss clears every affected lens to the CSS material without idle rendering");
    await dialog.locator('[data-material-choice="classic"]').click();
    await page.waitForFunction(() => document.querySelector(".app-shell")?.dataset.materialTheme === "classic" && !document.querySelector("[data-liquid-control]"));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await assertIdle("classic cleanup");
    checks.push("settings keeps the glass backdrop at rest, reduced motion and classic theme release resources");
    assert.deepEqual(errors, [], "portal and control interactions emit no renderer exceptions");
    const report = { liquidTheme: "passed", checks, detail, idle, scroll, tracking, switchFrames, dockFrames, exitFrames, settingsFrames, initialControls: audit.controls.length, sharedNativeContexts: audit.nativeContexts };
    await fs.writeFile(path.join(artifacts, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (app) try {
      const page = await app.firstWindow();
      await page.screenshot({ path: path.join(artifacts, "failure.png") });
      console.error("Liquid diagnostic", JSON.stringify(await page.evaluate(() => ({ errors: window.__liquidAudit?.contexts.map(record => ({ draws: record.draws, lost: record.lost })), theme: document.querySelector(".app-shell")?.dataset, controls: [...document.querySelectorAll("[data-liquid-control]")].map(host => ({ class: host.className, kind: host.dataset.liquidControl, state: host.dataset.webglState, ready: host.hasAttribute("data-glass-ready"), style: host.getAttribute("style") })) }))));
    } catch {}
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
