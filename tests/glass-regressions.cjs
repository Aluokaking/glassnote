"use strict";
// Real Electron, deterministic offline API, temporary profile and local audio.
// Run after npm run build: node tests/glass-regressions.cjs
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { localUrl } = require("../main/shell-utils.cjs");

async function silentWav(file) {
  const rate = 8000, length = rate * 120 * 2, wav = Buffer.alloc(44 + length);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(length, 40);
  await fs.writeFile(file, wav);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  await fs.access(path.join(root, "dist", "index.html"));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-glass-regressions-"));
  const boot = path.join(profile, "offline-boot.html"), file = path.join(profile, "Glass Artist - Glass Fixture.wav");
  await Promise.all([silentWav(file), fs.writeFile(boot, "<!doctype html><meta charset=utf-8><title>Offline glass fixture</title>")]);
  const artwork = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#526e85"/><circle cx="64" cy="64" r="36" fill="#dfa3ba"/></svg>').toString("base64");
  const local = { id: "glass-local", name: "Glass Fixture", artist: "Glass Artist", album: "Glass Fixtures", duration: 120, artwork: "", localPath: file, url: localUrl(file) };
  const track = { id: 992201, name: "Glass Track", artist: "Glass Artist", album: "Glass Fixtures", duration: 120, artwork };
  await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({ preferences: { theme: "dark", volume: 0, reduceMotion: false, closeToTray: false }, local: [local], queue: [], currentIndex: -1, liked: [], recent: [] }));
  await fs.writeFile(path.join(profile, "window.json"), JSON.stringify({ width: 1280, height: 820 }));
  const checks = [], idleMeasurements = [], liveMeasurements = [], modeMeasurements = [], errors = [];
  let app;
  try {
    app = await electron.launch({ args: [root], cwd: root, env: { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot }, timeout: 30000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      const nativeRAF = window.requestAnimationFrame.bind(window), nativeCancel = window.cancelAnimationFrame.bind(window);
      const pending = new Set();
      const callers = new Map();
      window.__glassRAF = { callbacks: 0, pending, callers };
      // Follow the display clock without counting the test's own samples as
      // animation work performed by the application.
      window.__glassRAF.sampleMode = (element, button, duration) => new Promise(resolve => {
        const glider = element.querySelector(".glass-mode-glider");
        const start = performance.now(), frames = [];
        const sample = () => {
          const ms = performance.now() - start;
          const r = glider.getBoundingClientRect(), target = button.getBoundingClientRect();
          const dx = r.x + r.width / 2 - target.x - target.width / 2;
          const dy = r.y + r.height / 2 - target.y - target.height / 2;
          frames.push({ ms, dx, distance: Math.hypot(dx, dy), aspect: r.width / r.height,
            square: Math.abs(r.width - r.height), opacity: Number(getComputedStyle(glider).opacity) });
          if (ms >= duration) resolve(frames);
          else nativeRAF(sample);
        };
        nativeRAF(sample);
      });
      window.requestAnimationFrame = callback => {
        const caller = callback.toString().slice(0, 160);
        const id = nativeRAF(time => { pending.delete(id); window.__glassRAF.callbacks++; callers.set(caller, (callers.get(caller) ?? 0) + 1); callback(time); });
        pending.add(id);
        return id;
      };
      window.cancelAnimationFrame = id => { pending.delete(id); nativeCancel(id); };
      // The shared renderer is deliberately off DOM. Observe real native
      // contexts and GPU-to-2D copies before the production bundle starts.
      const nativeContext = HTMLCanvasElement.prototype.getContext;
      const instrumented = new WeakSet();
      window.__glassGPU = { contexts: [], copies: new Map(), requests: 0 };
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        if (kind === "webgl2") {
          window.__glassGPU.requests++;
          if (window.__glassForceNoWebGL) return null;
        }
        const context = nativeContext.call(this, kind, ...args);
        if (!context || instrumented.has(context)) return context;
        instrumented.add(context);
        if (kind === "webgl2") {
          const record = { canvas: this, context, draws: 0, uploads: 0, lost: 0 };
          window.__glassGPU.contexts.push(record);
          this.addEventListener("webglcontextlost", () => record.lost++);
          const draw = context.drawArrays.bind(context), upload = context.texSubImage2D.bind(context);
          context.drawArrays = (...values) => { record.draws++; return draw(...values); };
          context.texSubImage2D = (...values) => { record.uploads++; return upload(...values); };
        } else if (kind === "2d") {
          const draw = context.drawImage.bind(context);
          context.drawImage = (source, ...values) => {
            if (window.__glassGPU.contexts.some(record => record.canvas === source)) {
              const copies = window.__glassGPU.copies;
              copies.set(this, (copies.get(this) || 0) + 1);
            }
            return draw(source, ...values);
          };
        }
        return context;
      };
      const NativeAudio = window.Audio;
      window.__glassAudio = [];
      window.Audio = new Proxy(NativeAudio, { construct(target, args, newTarget) { const audio = Reflect.construct(target, args, newTarget); window.__glassAudio.push(audio); return audio; } });
    });
    await app.evaluate(({ ipcMain, session }, fixtures) => {
      globalThis.__glassExternalRequests = [];
      session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => { globalThis.__glassExternalRequests.push(details.url); callback({ cancel: true }); });
      ipcMain.removeHandler("glassnote:api");
      ipcMain.handle("glassnote:api", async (_event, action) => {
        if (action === "home" || action === "discover") return { playlists: [], tracks: [fixtures.track] };
        if (action === "profile") return null;
        if (action === "library") return [];
        if (action === "lyrics") return [{ time: 0, text: "A glass fixture line", translation: "玻璃歌词测试" }, { time: 10, text: "A second glass fixture line" }];
        if (action === "stream") return { url: fixtures.url, duration: 120, quality: "Fixture WAV" };
        throw new Error(`Unexpected glass fixture API action: ${action}`);
      });
    }, { track, url: local.url });
    await page.goto(pathToFileURL(path.join(root, "dist", "index.html")).href);
    await page.getByRole("button", { name: `播放 ${track.name}`, exact: true }).click();
    await page.waitForFunction(() => window.__glassAudio[0] && !window.__glassAudio[0].paused && window.__glassAudio[0].currentTime > 0);
    await page.locator(".bottom-player .play-toggle").click();
    await page.waitForFunction(() => window.__glassAudio[0].paused);

    const delay = async milliseconds => page.evaluate(ms => new Promise(resolve => setTimeout(resolve, ms)), milliseconds);
    const settle = async () => {
      await page.waitForFunction(() => !document.getAnimations().some(animation => { const target = animation.effect?.target; return target instanceof Element && !target.closest(".flow-background") && Number.isFinite(animation.effect?.getComputedTiming().iterations) && animation.playState === "running"; }));
      await page.evaluate(() => document.fonts.ready);
    };
    const assertIdle = async (label, reduced = false) => {
      assert.equal(await page.evaluate(() => window.__glassAudio[0].paused), true, `${label}: fixture must be paused while counting animation callbacks`);
      // A bounded warmup allows springs to finish; the measurement itself uses
      // timers so the test does not add its own requestAnimationFrame callbacks.
      await delay(reduced ? 120 : 1400);
      const observed = await page.evaluate(async () => {
        const before = window.__glassRAF.callbacks, callers = new Map(window.__glassRAF.callers);
        const draws = window.__glassGPU.contexts.reduce((sum, record) => sum + record.draws, 0);
        const flow = document.querySelector(".flow-canvas")?.dataset.frame ?? null;
        await new Promise(resolve => setTimeout(resolve, 700));
        return { callbacks: window.__glassRAF.callbacks - before, pending: window.__glassRAF.pending.size, gpuDraws: window.__glassGPU.contexts.reduce((sum, record) => sum + record.draws, 0) - draws, flowBefore: flow, flowAfter: document.querySelector(".flow-canvas")?.dataset.frame ?? null, callers: [...window.__glassRAF.callers].map(([caller, count]) => ({ caller, count: count - (callers.get(caller) ?? 0) })).filter(caller => caller.count) };
      });
      assert.ok(observed.callbacks <= 2 && observed.pending === 0, `${label}: paused interaction must stop scheduling animation frames ${JSON.stringify(observed)}`);
      assert.ok(observed.gpuDraws <= 2 && observed.flowBefore === observed.flowAfter, `${label}: paused GPU and displayed background must rest ${JSON.stringify(observed)}`);
      idleMeasurements.push({ label, reduced, ...observed });
    };
    const shape = async selector => {
      const values = await page.locator(selector).evaluateAll(elements => elements.filter(element => element.getClientRects().length).map(element => { const r = element.getBoundingClientRect(), css = getComputedStyle(element); return { label: element.getAttribute("aria-label") || element.className, width: r.width, height: r.height, corners: [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomLeftRadius, css.borderBottomRightRadius] }; }));
      assert.ok(values.length, `${selector}: expected visible circular controls`);
      for (const value of values) {
        assert.ok(Math.abs(value.width - value.height) < 0.8, `${value.label}: control must be square at rest ${JSON.stringify(value)}`);
        for (const corner of value.corners) assert.ok(parseFloat(corner) * (corner.includes("%") ? value.width / 100 : 1) >= value.width / 2 - 0.8, `${value.label}: control must have circular corners`);
      }
    };
    const auditGlass = async label => {
      const audit = await page.evaluate(() => {
        const roots = [...document.querySelectorAll("[data-glass-surface]")];
        const nested = [], filters = [];
        for (const root of roots) {
          const rootStyle = getComputedStyle(root), before = getComputedStyle(root, "::before");
          filters.push({ label: root.className, optic: root.getAttribute("data-glass-optic"), variable: rootStyle.getPropertyValue("--glass-filter").trim(), backdrop: before.backdropFilter || before.webkitBackdropFilter, rootBackdrop: rootStyle.backdropFilter || rootStyle.webkitBackdropFilter });
          for (const element of root.querySelectorAll("*")) for (const pseudo of [null, "::before", "::after"]) {
            const style = getComputedStyle(element, pseudo);
            const filter = style.backdropFilter || style.webkitBackdropFilter;
            if (filter && filter !== "none") nested.push({ root: root.className, element: element.className?.baseVal ?? element.className, pseudo, filter });
          }
        }
        const hosts = [...document.querySelectorAll("svg[data-glass-defs]")], defs = [...document.querySelectorAll("filter[data-glass-filter]")];
        const referenced = new Set();
        for (const surface of filters) for (const text of [surface.variable, surface.backdrop]) {
          if (!text) continue;
          const expression = /url\(["']?(?:[^"')]*#)([^"')]+)["']?\)/g;
          let match; while ((match = expression.exec(text))) referenced.add(match[1]);
        }
        return { filters, nested, hostCount: hosts.length, definitions: defs.map(def => ({ id: def.id, referenced: referenced.has(def.id), connected: def.isConnected })), missing: [...referenced].filter(id => !document.getElementById(id)) };
      });
      assert.ok(audit.filters.every(surface => surface.label.includes("context-menu")), `${label}: only portal menus may use a CSS glass backdrop`);
      assert.deepEqual(audit.nested, [], `${label}: a glass surface cannot contain a second backdrop-filter`);
      assert.deepEqual(audit.missing, [], `${label}: all SVG filter references must resolve`);
      for (const surface of audit.filters) {
        assert.ok(!surface.rootBackdrop || surface.rootBackdrop === "none", `${label}: the glass root itself cannot duplicate its pseudo-element's backdrop`);
        assert.ok(surface.backdrop && surface.backdrop !== "none" && surface.backdrop.includes("blur("), `${label}: glass must render its blur on the surface pseudo-element ${JSON.stringify(surface)}`);
        if (surface.optic === "active") assert.ok(surface.variable.includes("url("), `${label}: an active optic must reference its live SVG filter`);
      }
      assert.equal(audit.hostCount, audit.definitions.length, `${label}: each SVG host owns exactly one filter`);
      assert.equal(audit.hostCount, audit.filters.filter(surface => surface.optic === "active").length, `${label}: every active surface owns exactly one scoped SVG host`);
      assert.ok(audit.definitions.every(def => def.connected && def.referenced), `${label}: detached or unreferenced SVG filter leaked ${JSON.stringify(audit)}`);
      return audit;
    };
    const auditWebGL = async (label, expected = "ready") => {
      await page.waitForFunction(state => {
        const hosts = [...document.querySelectorAll("[data-webgl-glass]")];
        return hosts.length && hosts.every(host => host.dataset.webglState === state);
      }, expected);
      const audit = await page.evaluate(() => {
        const sample = canvas => {
          if (!canvas?.width || !canvas.height) return { opaque: 0, colors: 0, checksum: 0 };
          const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
          let opaque = 0, checksum = 2166136261;
          const colors = new Set();
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3] > 8) {
              opaque++;
              colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
            }
            checksum = Math.imul(checksum ^ pixels[i], 16777619);
            checksum = Math.imul(checksum ^ pixels[i + 1], 16777619);
            checksum = Math.imul(checksum ^ pixels[i + 2], 16777619);
            checksum = Math.imul(checksum ^ pixels[i + 3], 16777619);
          }
          return { opaque, colors: colors.size, checksum: checksum >>> 0 };
        };
        return {
          gpu: window.__glassGPU.contexts.map(record => ({ connected: record.canvas.isConnected, draws: record.draws, uploads: record.uploads, lost: record.lost })),
          requests: window.__glassGPU.requests,
          surfaces: [...document.querySelectorAll("[data-webgl-glass]")].map(host => {
            const style = getComputedStyle(host), canvas = host.querySelector(":scope > canvas");
            return { variant: host.dataset.webglGlass, state: host.dataset.webglState, ready: host.hasAttribute("data-glass-ready"), engine: host.dataset.webglEngine, legacy: host.hasAttribute("data-glass-surface"), backdrop: style.backdropFilter || style.webkitBackdropFilter, fill: style.backgroundColor, canvases: host.querySelectorAll(":scope > canvas").length, copies: window.__glassGPU.copies.get(canvas) || 0, pixels: sample(canvas), nested: [...host.querySelectorAll("*")].flatMap(element => [null, "::before", "::after"].map(pseudo => { const css = getComputedStyle(element, pseudo); return css.backdropFilter || css.webkitBackdropFilter; }).filter(filter => filter && filter !== "none")) };
          }),
        };
      });
      assert.ok(audit.surfaces.length, `${label}: expected production WebGL hosts`);
      for (const surface of audit.surfaces) {
        assert.equal(surface.legacy, false, `${label}: WebGL cannot retain the old SVG pseudo material`);
        assert.equal(surface.canvases, 1, `${label}: each host owns exactly one output canvas`);
        assert.deepEqual(surface.nested, [], `${label}: foreground controls cannot carry nested backdrop filters`);
        if (expected === "ready") {
          assert.equal(surface.ready, true);
          assert.equal(surface.engine, "bilalgursen-webgl2");
          assert.equal(surface.backdrop, "none", `${label}: a ready host cannot retain CSS backdrop blur`);
          assert.ok(surface.copies > 0 && surface.pixels.opaque > 40 && surface.pixels.colors > 2, `${label}: real GPU output must reach the host's readable 2D canvas ${JSON.stringify(surface)}`);
        } else {
          assert.equal(surface.ready, false, `${label}: unavailable glass cannot claim a rendered frame`);
          assert.ok(surface.backdrop.includes("blur(") && surface.fill !== "rgba(0, 0, 0, 0)", `${label}: static fallback must remain visibly readable ${JSON.stringify(surface)}`);
        }
      }
      if (expected === "ready") {
        const active = audit.gpu.filter(context => context.lost === 0);
        assert.equal(active.length, 1, `${label}: all hosts must share one active native WebGL2 context`);
        assert.ok(active[0].draws > 0 && active[0].uploads > 0 && !active[0].connected, `${label}: shared offscreen renderer must shade uploaded textures`);
      }
      return audit;
    };
    const gliderState = async () => page.locator(".mode-switch").evaluate(element => {
      const slider = element.querySelector(".glass-mode-glider"), selected = element.querySelector('button[aria-pressed="true"]');
      if (!slider) return { missing: true };
      const r = slider.getBoundingClientRect(), target = selected?.getBoundingClientRect();
      return { selected: selected?.getAttribute("aria-label") ?? null, opacity: Number(getComputedStyle(slider).opacity), width: r.width, height: r.height, x: r.x + r.width / 2, y: r.y + r.height / 2, target: target ? { x: target.x + target.width / 2, y: target.y + target.height / 2 } : null };
    });
    const gliderAt = async label => {
      await page.waitForFunction(expected => { const root = document.querySelector(".mode-switch"), glider = root?.querySelector(".glass-mode-glider"), selected = root?.querySelector('button[aria-pressed="true"]'); if (!glider) return false; const style = getComputedStyle(glider), r = glider.getBoundingClientRect(); if (!expected) return !selected && Number(style.opacity) < 0.02; if (!selected || selected.getAttribute("aria-label") !== expected || Number(style.opacity) < 0.98) return false; const s = selected.getBoundingClientRect(); return Math.abs(r.x + r.width / 2 - s.x - s.width / 2) < 0.8 && Math.abs(r.y + r.height / 2 - s.y - s.height / 2) < 0.8 && Math.abs(r.width - r.height) < 0.8; }, label);
      // A velocity-retaining spring may pass through the target before settling.
      // Wait through its documented 900ms cap before asserting resting geometry.
      await delay(1000);
      const first = await gliderState();
      await delay(180);
      const second = await gliderState();
      assert.equal(second.selected, label);
      if (label) assert.ok(second.target && Math.hypot(second.x - second.target.x, second.y - second.target.y) < 0.8 && Math.abs(second.width - second.height) < 0.8, `mode glider must finish square and aligned ${JSON.stringify(second)}`);
      assert.ok(Math.abs(first.x - second.x) < 0.8 && Math.abs(first.y - second.y) < 0.8, "mode glider must remain at its final selection");
    };
    const immediateMode = async (label, source) => {
      const observed = await page.locator(".mode-switch").evaluate(async (element, expected) => {
        const before = window.__glassRAF.callbacks;
        const button = element.querySelector(`button[aria-label="${expected}"]`);
        button.click();
        const frames = await window.__glassRAF.sampleMode(element, button, 80);
        const selected = element.querySelector('button[aria-pressed="true"]');
        return { selected: selected?.getAttribute("aria-label"), callbacks: window.__glassRAF.callbacks - before, pending: window.__glassRAF.pending.size,
          frames: frames.length, durationMs: frames.at(-1).ms, minOpacity: Math.min(...frames.map(f => f.opacity)),
          maxSquareErrorPx: Math.max(...frames.map(f => f.square)), maxDistancePx: Math.max(...frames.map(f => f.distance)) };
      }, label);
      assert.equal(observed.selected, label, "reduced motion retarget must select the requested mode");
      assert.ok(observed.minOpacity > 0.98 && observed.maxSquareErrorPx < 0.8 && observed.maxDistancePx < 0.8 && observed.callbacks <= 2 && observed.pending === 0, `reduced motion glider must update immediately without a spring ${JSON.stringify(observed)}`);
      modeMeasurements.push({ source, ...observed });
    };
    const moveAcross = async selector => {
      const isWebGL = await page.locator(selector).evaluate(element => element.hasAttribute("data-webgl-glass"));
      const bounds = await page.locator(selector).boundingBox();
      assert.ok(bounds, `${selector}: pointer target must exist`);
      const y = bounds.y + bounds.height * 0.45;
      await page.mouse.move(bounds.x + bounds.width * 0.2, y);
      await delay(120);
      if (isWebGL) {
        await page.mouse.move(bounds.x + bounds.width * 0.8, y);
        await delay(120);
        const motion = await page.evaluate(() => document.documentElement.dataset.motion);
        await auditWebGL(`${selector} pointer interaction`, motion === "reduce" ? "reduced-motion" : "ready");
        return;
      }
      const read = () => page.locator(selector).evaluate(element => { const css = getComputedStyle(element); return { x: css.getPropertyValue("--glass-x").trim(), y: css.getPropertyValue("--glass-y").trim(), light: css.getPropertyValue("--glass-light").trim() }; });
      const start = await read();
      await page.mouse.move(bounds.x + bounds.width * 0.8, y);
      await delay(120);
      const end = await read();
      assert.ok(start.x && start.y && end.x && end.y && Number.isFinite(parseFloat(end.light)), `${selector}: glass pointer variables must be finite`);
      assert.notEqual(start.x, end.x, `${selector}: pointer movement must update the highlight position`);
      assert.ok(parseFloat(end.light) > 0, `${selector}: pointer entry must light the glass`);
    };
    const viewport = async width => {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height: width === 980 ? 640 : 820 });
      await page.waitForFunction(value => Math.abs(innerWidth - value) < 2, width);
      await settle();
    };
    const openImmersive = async () => { await page.locator(".bottom-metadata").click(); await page.getByTestId("immersive-player").waitFor(); await settle(); };
    const closeImmersive = async () => { await page.keyboard.press("Escape"); await page.locator(".immersive-player").waitFor({ state: "detached" }); };

    await settle();
    const baseAudit = await auditGlass("paused player dock");
    const baseHosts = baseAudit.hostCount;
    assert.equal(baseHosts, 0, "the WebGL dock cannot allocate legacy SVG filters");
    const dockGPU = await auditWebGL("paused player dock");
    assert.equal(dockGPU.surfaces.length, 1);
    assert.equal(dockGPU.gpu.length, 1, "startup creates exactly one native context");
    await shape(".bottom-player .transport > .icon-button");
    const dockSurface = '.bottom-player[data-webgl-glass="dock"]';
    await moveAcross(dockSurface);
    await assertIdle("paused dock after pointer movement");
    await page.mouse.move(30, 45);
    await assertIdle("paused dock after pointer leave");
    checks.push("dock uses one shared offscreen WebGL2 renderer, uploads textures, copies real pixels to its 2D surface and rests after pointer movement");

    await openImmersive();
    await page.locator(".glass-mode-glider").waitFor();
    const immersiveAudit = await auditGlass("immersive mode switch");
    assert.equal(immersiveAudit.filters.length, 0, "the mode switch cannot allocate a legacy SVG filter");
    const immersiveGPU = await auditWebGL("immersive lyrics and mode switch");
    assert.deepEqual(immersiveGPU.surfaces.map(s => s.variant).sort(), ["lyric", "mode"]);
    assert.equal(await page.evaluate(() => window.__glassGPU.contexts.length), 1, "switching views must reuse the original native context");
    assert.equal(await page.locator(".player-dock").isVisible(), false, "the covered dock must be hidden");
    assert.equal(await page.locator(".bottom-player > canvas").count(), 0, "the covered dock must release its GL output and backdrop subscription");
    checks.push("opening immersive mode releases the covered dock renderer and reuses one native WebGL2 context");
    await gliderAt("沉浸歌词");
    await shape(".mode-switch button");
    await shape(".immersive-player .transport > .icon-button");
    await moveAcross(".mode-switch");
    await page.waitForFunction(() => document.querySelector(".flow-canvas")?.dataset.cover === "ready");
    await assertIdle("before controlled backdrop sampling");
    // Change the canvas that the product actually displays, not an engine-only
    // texture. Opposite colours must be visible in the real GL output, proving
    // that the material samples its current HTML backdrop rather than a fixture.
    const sourceChecksums = { lyric: [], mode: [] };
    // Scan the inside of the left rim, where the normal crosses atan's ±π
    // branch. A seam changes RGB abruptly even on a flat, solid backdrop.
    const rimStep = () => page.locator(".lyric-bubble").evaluate(host => {
      const canvas = host.querySelector("canvas");
      const w = canvas.width, h = canvas.height;
      const ratio = w / canvas.offsetWidth;
      const left = -canvas.offsetLeft, top = -canvas.offsetTop;
      const start = Math.round((left + 3.5) * ratio);
      const end = Math.round((left + 7) * ratio);
      // The translated cue keeps the crossover in the central 40%,
      // clear of the specular highlight on the two rounded corners.
      const y0 = Math.round((top + host.offsetHeight * 0.3) * ratio);
      const y1 = Math.round((top + host.offsetHeight * 0.7) * ratio);
      const stride = 4 * w;
      const pixels = canvas.getContext("2d").getImageData(0, 0, w, h).data;
      let largest = 0, count = 0;
      for (let x = start; x <= end; x++) {
        for (let y = y0; y < y1; y++) {
          const pos = (y * w + x) * 4;
          if (pixels[pos + 3] !== 255 || pixels[pos + stride + 3] !== 255) continue;
          count++;
          for (let c = 0; c < 3; c++) largest = Math.max(largest, Math.abs(pixels[pos + c] - pixels[pos + stride + c]));
        }
      }
      return { largest, count };
    });
    await page.evaluate(() => {
      const canvas = document.querySelector(".flow-canvas");
      window.__glassSavedField = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    });
    for (const color of ["#f12b38", "#1643e9"]) {
      await page.evaluate(value => {
        const canvas = document.querySelector(".flow-canvas"), context = canvas.getContext("2d");
        context.globalCompositeOperation = "source-over"; context.globalAlpha = 1;
        context.fillStyle = value; context.fillRect(0, 0, canvas.width, canvas.height);
        canvas.dispatchEvent(new Event("glassnote:backdrop-frame", { bubbles: true }));
      }, color);
      await delay(360);
      const audit = await auditWebGL("displayed canvas backdrop change");
      const rim = await rimStep();
      console.log("lyric rim", color, rim);
      assert.ok(rim.count > 30 && rim.largest < 14, "the prismatic rim must be continuous " + JSON.stringify(rim));
      for (const { variant, pixels } of audit.surfaces) sourceChecksums[variant].push(pixels.checksum);
    }
    for (const [name, values] of Object.entries(sourceChecksums)) {
      assert.equal(values.length, 2);
      assert.notEqual(values[0], values[1], name + " glass must respond to the displayed canvas");
    }
    await page.evaluate(() => {
      const canvas = document.querySelector(".flow-canvas");
      canvas.getContext("2d").putImageData(window.__glassSavedField, 0, 0);
      delete window.__glassSavedField;
      canvas.dispatchEvent(new Event("glassnote:backdrop-frame", { bubbles: true }));
    });
    await delay(360);
    checks.push("lyric and mode shader outputs change with the same canvas backdrop displayed on screen");

    await page.locator(".immersive-player .play-toggle").click();
    await page.waitForFunction(() => !window.__glassAudio[0].paused);
    const liveBefore = await page.evaluate(() => ({ frame: Number(document.querySelector(".flow-canvas").dataset.frame), draws: window.__glassGPU.contexts[0].draws, uploads: window.__glassGPU.contexts[0].uploads }));
    await delay(700);
    const liveAfter = await page.evaluate(() => ({ frame: Number(document.querySelector(".flow-canvas").dataset.frame), draws: window.__glassGPU.contexts[0].draws, uploads: window.__glassGPU.contexts[0].uploads }));
    assert.ok(liveAfter.frame > liveBefore.frame + 2 && liveAfter.draws > liveBefore.draws + 2 && liveAfter.uploads > liveBefore.uploads + 2, `playing background must feed real GL draws ${JSON.stringify({ liveBefore, liveAfter })}`);
    liveMeasurements.push({ sourceChecksums, before: liveBefore, after: liveAfter });
    // Hiding the real BrowserWindow must suspend painting without pausing
    // the audio or losing the displayed position on return.
    const activity = () => page.evaluate(() => ({
      frame: Number(document.querySelector(".flow-canvas").dataset.frame),
      draws: window.__glassGPU.contexts[0].draws,
      time: window.__glassAudio[0].currentTime,
    }));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    try {
      await page.waitForTimeout(500);
      const start = await activity();
      await page.waitForTimeout(1250);
      const end = await activity();
      assert.ok(end.time - start.time > .8, "background audio continues in the tray");
      assert.equal(end.frame, start.frame, "hidden artwork stops");
      assert.equal(end.draws, start.draws, "hidden glass stops");
      liveMeasurements.push({ hidden: { start, end } });
    } finally {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    }
    const shown = await activity();
    await page.waitForFunction(frame => Number(document.querySelector(".flow-canvas").dataset.frame) > frame + 1, shown.frame);
    checks.push("hidden window suspends artwork and WebGL while audio advances, then resumes");
    await page.locator(".immersive-player .play-toggle").click();
    await page.waitForFunction(() => window.__glassAudio[0].paused);
    await assertIdle("paused live canvas and mode renderer");
    const pausedFrame = await page.locator(".flow-canvas").getAttribute("data-frame");
    await delay(240);
    assert.equal(await page.locator(".flow-canvas").getAttribute("data-frame"), pausedFrame, "paused displayed background must stop repainting");
    checks.push("playing artwork feeds the shader, and pausing stops both the canvas and GL frame scheduling");
    // Start at the actual click so even the fastest part of the spring is
    // captured. Use elapsed time instead of assuming a particular refresh rate.
    await page.locator(".mode-switch").evaluate(element => {
      const queue = element.querySelector('button[aria-label="沉浸队列"]');
      queue.addEventListener("click", () => {
        window.__glassModeFrames = window.__glassRAF.sampleMode(element, queue, 1050);
      }, { capture: true, once: true });
    });
    await page.getByRole("button", { name: "沉浸队列", exact: true }).click();
    await gliderAt("沉浸队列");
    const frames = await page.evaluate(() => window.__glassModeFrames);
    const tail = frames.filter(f => f.ms >= 900);
    const motion = {
      source: "lyrics-to-queue", frames: frames.length, durationMs: frames.at(-1).ms,
      peakAspect: Math.max(...frames.filter(f => f.dx < 0).map(f => f.aspect)),
      overshootPx: Math.max(...frames.map(f => f.dx)),
      tailFrames: tail.length, maxRestDistancePx: Math.max(...tail.map(f => f.distance)),
      maxRestSquareErrorPx: Math.max(...tail.map(f => f.square)),
    };
    assert.ok(motion.peakAspect > 1.25, `glider must stretch on its way to the queue ${JSON.stringify(motion)}`);
    assert.ok(motion.overshootPx > 0.5 && motion.overshootPx < 4.5, `glider must rebound slightly past the target ${JSON.stringify(motion)}`);
    assert.ok(motion.tailFrames >= 2 && motion.maxRestDistancePx < 0.8 && motion.maxRestSquareErrorPx < 0.8, `glider must stay centered and round after settling ${JSON.stringify(motion)}`);
    modeMeasurements.push(motion);
    checks.push("lyrics-to-queue glider stretches in flight, overshoots and settles on the queue button");
    await page.getByRole("button", { name: "沉浸队列", exact: true }).click();
    await gliderAt(null);
    await page.getByRole("button", { name: "沉浸歌词", exact: true }).click();
    await gliderAt("沉浸歌词");
    await viewport(980);
    await gliderAt("沉浸歌词");
    await page.getByRole("button", { name: "沉浸队列", exact: true }).click();
    await gliderAt("沉浸队列");
    await viewport(1280);
    await gliderAt("沉浸队列");
    // Retarget before a spring can finish, then verify the final target remains.
    await page.locator(".mode-switch").evaluate(async element => { const lyric = element.querySelector('[aria-label="沉浸歌词"]'), queue = element.querySelector('[aria-label="沉浸队列"]'); lyric.click(); setTimeout(() => queue.click(), 30); setTimeout(() => lyric.click(), 65); await new Promise(resolve => setTimeout(resolve, 90)); });
    await gliderAt("沉浸歌词");
    await shape(".mode-switch .glass-mode-glider");
    await assertIdle("paused mode switch after rapid retarget");
    checks.push("shared mode glider aligns with lyrics/queue, hides when deselected and survives resize/rapid retarget");
    const leftMode = page.locator(".mode-switch button").nth(0);
    const rightMode = page.locator(".mode-switch button").nth(1);
    const labels = [await leftMode.getAttribute("aria-label"), await rightMode.getAttribute("aria-label")];
    const leftBox = await leftMode.boundingBox(), rightBox = await rightMode.boundingBox();
    const restingPress = await gliderState();
    await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + leftBox.height / 2);
    await page.mouse.down();
    await delay(150);
    const heldPress = await gliderState();
    assert.ok(heldPress.height < restingPress.height - 0.2 && heldPress.width < restingPress.width - 0.2, `holding a mode compresses its one selection surface ${JSON.stringify({ restingPress, heldPress })}`);
    await page.mouse.move(rightBox.x + rightBox.width / 2, rightBox.y + rightBox.height / 2, { steps: 8 });
    await delay(110);
    assert.ok((await gliderState()).x > restingPress.x + 5, "captured pointer drag must preview the next choice");
    await page.mouse.up();
    await gliderAt(labels[1]);
    assert.equal(await rightMode.getAttribute("aria-pressed"), "true", "drag release commits once without a following click toggling it off");
    await leftMode.focus();
    await page.keyboard.press("Space");
    await gliderAt(labels[0]);
    await page.keyboard.press("Enter");
    await gliderAt(null);
    await page.keyboard.press("Enter");
    await gliderAt(labels[0]);
    await shape(".mode-switch .glass-mode-glider");
    await assertIdle("mode pressure/drag and keyboard release");
    checks.push("mode pressure compresses one glider; pointer capture previews and commits a drag once; Space/Enter preserve selection and settle");
    await closeImmersive();
    assert.equal((await auditGlass("after immersive unmount")).hostCount, baseHosts, "unmounted mode switch leaves no SVG definitions");
    assert.equal((await auditWebGL("after immersive unmount")).surfaces.length, 1, "unmounting removes the mode output canvas");
    await assertIdle("after immersive unmount");
    checks.push("unmounting immersive mode switch removes its output canvas and frame work");

    for (const width of [1280, 980]) {
      await viewport(width);
      for (let round = 0; round < 2; round++) {
        const size = await page.evaluate(() => ({ x: innerWidth - 2, y: innerHeight - 2 }));
        await page.locator(".track-row").first().dispatchEvent("contextmenu", { bubbles: true, button: 2, clientX: size.x, clientY: size.y });
        await page.locator(".context-menu").waitFor();
        await settle();
        const placement = await page.locator(".context-menu").evaluate(element => { const r = element.getBoundingClientRect(); return { directBody: element.parentElement === document.body, filter: getComputedStyle(element).filter, x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height, viewport: { width: innerWidth, height: innerHeight } }; });
        assert.equal(placement.directBody, true, "track context menu must portal directly to body");
        assert.equal(placement.filter, "none", "a resting menu cannot retain a filtered backdrop root");
        assert.ok(placement.width > 100 && placement.height > 80 && placement.x >= 0 && placement.y >= 0 && placement.right <= placement.viewport.width + 1 && placement.bottom <= placement.viewport.height + 1, `bottom-right menu must fit the current viewport ${JSON.stringify(placement)}`);
        const menuAudit = await auditGlass("portal context menu");
        assert.equal(menuAudit.filters.length, baseAudit.filters.length + 1, "context menu owns one scoped glass surface");
        assert.equal(menuAudit.hostCount, 0, "menu must not allocate SVG filters");
        assert.equal(await page.locator(".context-menu canvas").count(), 0, "menu items share their parent material");
        await page.mouse.move(placement.x + placement.width * 0.5, placement.y + placement.height * 0.5);
        await delay(80);
        await page.mouse.click(25, 45);
        await page.locator(".context-menu").waitFor({ state: "detached" });
        assert.equal((await auditGlass("after menu unmount")).hostCount, baseHosts, "closing a menu removes its scoped SVG definitions");
      }
    }
    await assertIdle("after repeated portal menu open/close");
    checks.push("bottom-right context menus portal to body, fit 1280/980 windows and use a single frosted background");
    const more = page.getByRole("button", { name: `${track.name} 更多操作`, exact: true });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menu", { name: "歌曲操作", exact: true }).waitFor();
    const focusedMenuItem = () => page.locator(".context-menu").evaluate(element => [...element.querySelectorAll('[role="menuitem"]')].indexOf(document.activeElement));
    assert.equal(await focusedMenuItem(), 0, "keyboard menu entry focuses its first item");
    await page.keyboard.press("ArrowUp");
    assert.equal(await focusedMenuItem(), 3, "ArrowUp wraps menu focus to its last item");
    await page.keyboard.press("Home");
    assert.equal(await focusedMenuItem(), 0, "Home returns focus to the first menu item");
    await page.keyboard.press("ArrowDown");
    assert.equal(await focusedMenuItem(), 1, "ArrowDown moves to the next menu item");
    await page.keyboard.press("End");
    assert.equal(await focusedMenuItem(), 3, "End moves focus to the last menu item");
    await page.keyboard.press("Escape");
    await page.locator(".context-menu").waitFor({ state: "detached" });
    assert.ok(await more.evaluate(element => element === document.activeElement), "Escape restores keyboard focus to the more button");
    assert.equal(await page.evaluate(() => window.__glassAudio[0].paused), true, "opening a row's more menu with Enter cannot restart playback");
    checks.push("keyboard more menu supports arrows/Home/End/Escape, restores focus and preserves paused playback");

    await viewport(1280);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => document.documentElement.dataset.motion === "reduce");
    const osReducedAudit = await auditGlass("OS reduced motion dock");
    await auditWebGL("OS reduced motion dock", "reduced-motion");
    assert.ok(osReducedAudit.filters.every(surface => surface.optic === "fallback" && !surface.variable.includes("url(")), "OS reduced motion must disable refraction without changing the app preference");
    await moveAcross(dockSurface);
    await assertIdle("OS reduced motion dock pointer", true);
    await openImmersive();
    await assertIdle("OS reduced motion mode initial", true);
    const reducedRow = page.locator(".lyrics-scroll .lyric-line").nth(1);
    await reducedRow.click();
    await reducedRow.evaluate(row => {
      if (!row.classList.contains("focused")) throw Error("reduced click did not seek");
    });
    const immediate = await reducedRow.evaluate(row => {
      const lens = document.querySelector(".lyric-bubble");
      const copy = row.querySelector(".lyric-copy").getBoundingClientRect();
      const r = lens.getBoundingClientRect();
      return !lens.style.width && Math.abs(r.top - copy.top) < 1 && Math.abs(r.width - copy.width) < 1;
    });
    assert.ok(immediate, "reduced-motion clicks must use the stationary CSS glass at the new cue");
    await assertIdle("reduced lyric click", true);
    await immediateMode("沉浸队列", "OS reduced motion");
    await closeImmersive();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => document.documentElement.dataset.motion === "full");
    await auditGlass("normal motion restored");
    await auditWebGL("normal motion restored");
    checks.push("OS reduced motion switches live to static blur and immediate glider motion");

    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "设置", exact: true });
    await settings.waitFor();
    await settings.getByRole("switch", { name: "减少动态效果", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.motion === "reduce");
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });
    await auditGlass("reduced motion dock");
    await moveAcross(dockSurface);
    await assertIdle("reduced motion dock pointer", true);
    await page.mouse.move(25, 45);
    await delay(25);
    assert.equal(await page.locator(dockSurface).getAttribute("data-webgl-state"), "reduced-motion", "reduced motion cannot resume GPU animation after pointer leave");
    await openImmersive();
    await auditGlass("reduced motion mode switch");
    await auditWebGL("reduced motion mode switch", "reduced-motion");
    await immediateMode("沉浸队列", "app reduced motion");
    await moveAcross(".mode-switch");
    await shape(".mode-switch button,.mode-switch .glass-mode-glider");
    await assertIdle("reduced motion mode retarget/pointer", true);
    await closeImmersive();
    await assertIdle("reduced motion unmount", true);
    const reducedAudit = await auditGlass("reduced motion cleanup");
    assert.ok(reducedAudit.filters.every(surface => surface.optic === "fallback" && !surface.variable.includes("url(")), "reduced motion uses a static blur fallback");
    checks.push("reduced motion glass updates highlights without idle springs and uses a static blur fallback");

    await page.evaluate(() => window.glassnote.window("mini"));
    await page.locator(".mini-window").waitFor();
    await settle();
    await shape(".mini-window .transport > .icon-button");
    await auditGlass("mini player glass");
    await auditWebGL("mini player reduced glass", "reduced-motion");
    await assertIdle("paused mini player", true);
    await page.evaluate(() => window.glassnote.window("mini"));
    await page.locator(".mini-window").waitFor({ state: "detached" });
    checks.push("paused mini player preserves circular controls without nested glass or idle animation callbacks");

    // Restore the application preference before testing a real native context
    // loss. The original upstream response is a static CSS fallback, not a
    // pretend restored GL frame; the mounted surface must lose readiness.
    await page.keyboard.press("Control+,");
    const normalSettings = page.getByRole("dialog", { name: "设置", exact: true });
    await normalSettings.waitFor();
    await normalSettings.getByRole("switch", { name: "减少动态效果", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.motion === "full");
    await page.keyboard.press("Escape");
    await normalSettings.waitFor({ state: "detached" });
    await auditWebGL("normal motion before context loss");
    await openImmersive();
    await auditWebGL("immersive surface before context loss");
    await assertIdle("before context loss");
    const nativeLoss = await page.evaluate(() => {
      const record = window.__glassGPU.contexts[0];
      const extension = record.context.getExtension("WEBGL_lose_context");
      if (!extension) return false;
      extension.loseContext();
      return true;
    });
    assert.equal(nativeLoss, true, "Chromium must expose a real context-loss extension for this GPU test");
    await page.waitForFunction(() => window.__glassGPU.contexts[0].lost > 0);
    const lostAudit = await auditWebGL("native shared WebGL2 context lost", "fallback");
    assert.deepEqual(lostAudit.surfaces.map(s => s.variant).sort(), ["lyric", "mode"]);
    assert.ok(lostAudit.surfaces.every(surface => surface.pixels.opaque === 0), "context loss must clear stale rendered pixels before CSS fallback");
    await assertIdle("native context loss fallback");
    await shape(".mode-switch button,.mode-switch .glass-mode-glider");
    await closeImmersive();
    const recoveredDock = await auditWebGL("dock remount after context loss");
    assert.equal(recoveredDock.gpu.length, 2, "remounting after native context loss creates one replacement renderer");
    assert.equal(recoveredDock.gpu[0].lost, 1, "the lost renderer is never reused");
    await assertIdle("replacement renderer at rest");
    checks.push("real WEBGL_lose_context clears output to a readable fallback, and remounting creates one working replacement renderer");

    // A fresh renderer with WebGL2 genuinely unavailable must also start and
    // retain usable native controls, without claiming GPU output.
    await page.addInitScript(() => { window.__glassForceNoWebGL = true; });
    await page.reload();
    await page.locator(dockSurface).waitFor();
    await settle();
    const unsupported = await auditWebGL("WebGL2 unavailable on startup", "fallback");
    assert.equal(unsupported.gpu.length, 0, "unsupported startup cannot create a successful native GL context");
    assert.ok(unsupported.requests > 0, "the test must intercept an actual WebGL2 request");
    await shape(".bottom-player .transport > .icon-button");
    await assertIdle("WebGL2 unavailable startup");
    checks.push("unavailable WebGL2 starts with readable CSS material and usable circular controls");
    assert.deepEqual(errors, [], "glass interactions emit no uncaught renderer errors");
    assert.deepEqual(await app.evaluate(() => globalThis.__glassExternalRequests), [], "glass fixtures must not request the network");
    console.log(JSON.stringify({ glassRegressions: "passed", productionRenderer: true, sharedWebGL2: true, networkRequired: false, checks, idleMeasurements, liveMeasurements, modeMeasurements }, null, 2));
  } catch (error) {
    console.error("Completed glass checks:", JSON.stringify(checks));
    if (app) try {
      const page = await app.firstWindow();
      console.error("Glass diagnostic:", JSON.stringify(await page.evaluate(() => ({
        size: { width: innerWidth, height: innerHeight }, motion: document.documentElement.dataset.motion,
        raf: { callbacks: window.__glassRAF?.callbacks, pending: window.__glassRAF?.pending.size },
        gpu: window.__glassGPU?.contexts.map(record => ({ connected: record.canvas.isConnected, draws: record.draws, uploads: record.uploads, lost: record.lost })),
        audioPaused: window.__glassAudio?.[0]?.paused, flow: document.querySelector(".flow-canvas")?.dataset,
        surfaces: [...document.querySelectorAll("[data-glass-surface],[data-webgl-glass]")].map(element => ({ className: element.className, optic: element.getAttribute("data-glass-optic"), state: element.dataset.webglState, ready: element.hasAttribute("data-glass-ready"), engine: element.dataset.webglEngine, inline: element.getAttribute("style"), canvases: [...element.querySelectorAll(":scope > canvas")].map(canvas => ({ width: canvas.width, height: canvas.height, copies: window.__glassGPU?.copies.get(canvas) || 0 })) })),
        filters: [...document.querySelectorAll("filter[data-glass-filter]")].map(element => element.id),
      }))));
    } catch {}
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
