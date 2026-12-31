"use strict";
// Offline Electron comparison. Run after npm run build with npm run test:hover-liquid.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { _electron: electron } = require("playwright");

const root = path.resolve(__dirname, "..");
const dir = path.join(root, "test-results", "hover-liquid");
const scenes = ["home-light", "home-sidebar", "home-dark-130", "playlist-row", "settings"];
const actions = ".row-number, .row-heart, .row-more";

// One fixture for both materials. All covers are local, including the restored queue.
function installFixtures({ ipcMain, session }, queue) {
  const titles = ["海岸慢行", "雾里有光", "日落之后", "漫长的夏天", "蓝调时分", "穿过森林", "在云端", "夜色温柔"];
  const palettes = [
    ["#608db0", "#f6d8aa", "#2a6275"], ["#8da8a2", "#f1ebc7", "#26494e"],
    ["#bd6980", "#ffd68a", "#633e62"], ["#4f9498", "#e6ecb6", "#22526d"],
    ["#414c8e", "#b7b7e8", "#242253"], ["#8e9474", "#ede4ae", "#465b42"],
    ["#8481a7", "#ffccba", "#493f74"], ["#31466a", "#dc9e94", "#26213e"],
  ];
  const covers = palettes.map(([sky, glow, ink], i) => {
    const x = 52 + i * 37 % 125, y = 57 + i * 13 % 38;
    return "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">' +
      '<linearGradient id="a" x2="0" y2="1"><stop stop-color="' + sky + '"/><stop offset=".74" stop-color="' + glow + '"/></linearGradient>' +
      '<rect width="240" height="240" fill="url(#a)"/><circle cx="' + x + '" cy="' + y + '" r="' + (24 + i % 4 * 6) + '" fill="#fff4d7"/>' +
      '<g fill="' + ink + '"><path opacity=".54" d="M0 116Q50 ' + (50 + 22 * i) + ' 146 118T245 92V240H0Z"/>' +
      '<path d="M0 ' + (136 + i * 6) + 'Q120 98 165 142T250 128V240H0Z"/>' +
      '<path fill="' + sky + '" d="M0 175H240V240H0Z"/><path opacity=".9" d="M0 180Q54 185 108 212T250 204V240H0Z"/></g>' +
      '<path stroke="#fff5d4" opacity=".72" d="M' + x + ' 179h18m-24 4h35m-28 5h13m-16 5h30"/></svg>');
  });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, ({ url }, done) =>
    done(url.startsWith("https://fixture.invalid/") ? { redirectURL: covers[0] } : { cancel: true }));
  const playlists = Array.from({ length: 16 }, (_, i) => ({
    id: 500 + i, name: titles[i % 8], creator: ["汐岸", "林深", "浪花电台", "青空"][i % 4],
    description: "从晨光走到日暮，沿途听见风与潮汐。", artwork: covers[i % 8], playCount: 128000 + 14320 * i, trackCount: 500,
  }));
  const tracks = Array.from({ length: 500 }, (_, i) => ({
    ...queue[i % queue.length], id: 1001 + i, artwork: covers[i % 8], duration: 180 + i * 13 % 120,
  }));
  ipcMain.removeHandler("glassnote:api");
  ipcMain.handle("glassnote:api", (_event, action, payload) => {
    if (action === "profile") return { userId: 77, nickname: "小满" };
    if (action === "library") return ["喜欢的音乐", "周末慢歌", "深夜散步", "雨天听爵士", "公路旅行"].map((name, i) => ({ id: 200 + i, name }));
    if (action === "home" || action === "discover") return { playlists, tracks: tracks.slice(0, 12) };
    if (action === "likes") return [tracks[2].id];
    if (action === "songs") return tracks.filter(track => payload.ids.includes(track.id));
    if (action === "playlist") return { playlist: playlists[0], tracks };
    if (action === "lyrics") return [{ time: 0, text: "月亮与潮汐" }];
    return [];
  });
}

function audit() {
  const counts = window.audit = { callbacks: 0, draws: 0, pending: new Set(), contexts: 0, lost: 0 };
  const raf = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => {
    const id = raf(time => { counts.pending.delete(id); counts.callbacks++; callback(time); });
    counts.pending.add(id);
    return id;
  };
  window.cancelAnimationFrame = id => { counts.pending.delete(id); cancel(id); };
  const context = HTMLCanvasElement.prototype.getContext, seen = new WeakSet();
  HTMLCanvasElement.prototype.getContext = function (kind, ...options) {
    const gl = context.call(this, kind, ...options);
    if (kind === "webgl2" && gl && !seen.has(gl)) {
      seen.add(gl);
      counts.contexts++;
      this.addEventListener("webglcontextlost", () => counts.lost++);
      for (const method of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
        const draw = gl[method].bind(gl);
        gl[method] = (...args) => { counts.draws++; return draw(...args); };
      }
    }
    return gl;
  };
}

async function countLenses() {
  const hosts = [...document.querySelectorAll("[data-glass-ready]")].filter(el => el.querySelector(":scope > canvas"));
  // IntersectionObserver accounts for clipping by the nested sidebar, page and queue.
  const visible = await new Promise(resolve => {
    const io = new IntersectionObserver(entries => {
      io.disconnect();
      resolve(entries.filter(entry => entry.intersectionRatio > 0 &&
        entry.target.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map(entry => entry.target));
    });
    hosts.forEach(host => io.observe(host));
    if (!hosts.length) resolve([]);
  });
  return { visible: visible.length, mounted: hosts.length, hosts: visible.map(host => host.className.trim()) };
}

async function idle(page, label) {
  // Let springs and cached reflections settle, then audit an uninterrupted second.
  await page.waitForTimeout(1350);
  const result = await page.evaluate(async () => {
    const { callbacks, draws } = window.audit;
    await new Promise(resolve => setTimeout(resolve, 1000));
    return { callbacks: window.audit.callbacks - callbacks, draws: window.audit.draws - draws,
      pending: window.audit.pending.size, contexts: window.audit.contexts, lost: window.audit.lost };
  });
  assert.deepEqual(result, { callbacks: 0, draws: 0, pending: 0, contexts: 1, lost: 0 }, label);
  return { label, ...result };
}

// Compare all four rendered diagonals to the host's CSS profile at rest.
// A standard circle of the same radius cuts farther into the corner.
async function checkCorners(page, full) {
  const corners = await page.evaluate(full => {
    const selectors = [".sidebar", ".quick-card.daily", ".bottom-metadata"];
    if (full) selectors.push(".media-card");
    return selectors.map(selector => {
      const host = document.querySelector(selector);
      const style = getComputedStyle(host);
      const canvas = host.querySelector(":scope > canvas");
      const radius = parseFloat(style.borderTopLeftRadius);
      const scale = canvas.width / canvas.offsetWidth;
      const ctx = canvas.getContext("2d");
      const cuts = [];
      const size = Math.ceil(radius * scale);
      for (const right of [false, true]) for (const bottom of [false, true]) {
        const x = Math.round((right * host.offsetWidth - host.clientLeft - canvas.offsetLeft) * scale);
        const y = Math.round((bottom * host.offsetHeight - host.clientTop - canvas.offsetTop) * scale);
        const pixels = ctx.getImageData(x - right * size, y - bottom * size, size, size).data;
        for (let i = 0; i < size; i++) {
          const col = right ? size - 1 - i : i, row = bottom ? size - 1 - i : i;
          if (pixels[4 * (row * size + col) + 3] < 128) continue;
          cuts.push(i / scale);
          break;
        }
      }
      return { selector, shape: style.getPropertyValue("corner-shape"), radius, cuts };
    });
  }, full);
  for (const { selector, shape, radius, cuts } of corners) {
    const circular = selector === ".sidebar";
    assert.equal(shape, circular ? "superellipse(1)" : "superellipse(1.5)", selector);
    const expected = radius * (1 - (circular ? Math.SQRT1_2 : 2 ** (-1 / Math.sqrt(8))));
    assert.equal(cuts.length, 4, selector);
    assert.ok(cuts.every(value => Math.abs(value - expected) <= 1), selector + " corner mismatch " + cuts);
  }
  return corners;
}

async function checkTrackMenu(page, row, theme, mode) {
  const menu = page.locator(".context-menu");
  const trigger = row.locator(".row-more");
  const items = menu.getByRole("menuitem");
  const inspect = () => menu.evaluate(el => {
    const canvas = el.querySelector(":scope > canvas");
    return {
      focused: document.activeElement === el,
      outline: getComputedStyle(el).outlineStyle,
      fallback: getComputedStyle(el, "::before").content,
      canvases: el.querySelectorAll("canvas").length,
      glass: el.dataset.liquidControl,
      // A ready lens must actually cover the text at the centre.
      alpha: canvas?.getContext("2d").getImageData(el.offsetWidth / 2 - canvas.offsetLeft, el.offsetHeight / 2 - canvas.offsetTop, 1, 1).data[3],
    };
  });
  const shot = suffix => page.screenshot({ path: path.join(dir, mode + "-" + theme + "-menu-" + suffix + ".png") });
  await trigger.evaluate(button => {
    window.menuFirstPaint = new Promise(resolve => button.addEventListener("click", () => requestAnimationFrame(() => {
      const menu = document.querySelector(".context-menu");
      resolve(menu === document.activeElement && menu?.hasAttribute("data-glass-ready") && !menu.querySelector(":focus-visible"));
    }), { once: true }));
  });
  await trigger.click();
  assert.ok(await page.evaluate(() => window.menuFirstPaint), "first menu paint needs glass and no focused item");
  await page.locator(".context-menu[data-glass-ready]").waitFor();
  await menu.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  assert.deepEqual(await inspect(), { focused: true, outline: "none", fallback: "none", canvases: 1, glass: "popover", alpha: 255 });
  await shot("mouse");
  const lens = await menu.elementHandle();
  // Sample every paint while crossing all the items and then leaving them.
  await menu.evaluate(el => {
    const icons = [...el.querySelectorAll("button > svg")];
    const bounds = () => icons.flatMap(icon => {
      const r = icon.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    });
    const start = bounds();
    const state = window.menuMotion = { maxShift: 0, frames: 0 };
    const sample = () => {
      if (!el.isConnected || el.inert || state.done) return;
      state.maxShift = Math.max(state.maxShift, ...bounds().map((v, i) => Math.abs(v - start[i])));
      state.frames++;
      requestAnimationFrame(sample);
    };
    sample();
  });
  for (const [index, item] of (await items.all()).entries()) {
    await item.hover();
    if (index === 1) {
      await item.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
      await shot("hover");
    }
  }
  await page.mouse.move(3, 3);
  await page.waitForTimeout(180);
  const motion = await page.evaluate(() => { window.menuMotion.done = true; return window.menuMotion; });
  assert.ok(motion.frames >= 5);
  assert.equal(motion.maxShift, 0, "menu icon moved on hover or exit");
  // Change the playing stripe beneath the lens without moving the pointer.
  // Read the refracted red component relative to green, clear of the bevel.
  const stripeChange = await row.evaluate(async row => {
    const canvas = document.querySelector(".context-menu > canvas");
    const sample = () => {
      const [r, g] = canvas.getContext("2d").getImageData(48 - canvas.offsetLeft, 15 - canvas.offsetTop, 1, 1).data;
      return r - g;
    };
    const before = sample();
    row.classList.toggle("is-current");
    try {
      for (let i = 0; i < 12; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (Math.abs(sample() - before) >= 4) break;
      }
      return Math.abs(sample() - before);
    } finally {
      row.classList.toggle("is-current");
    }
  });
  assert.ok(stripeChange >= 4, "track menu must refract changes to the playing row");
  await page.keyboard.press("ArrowUp");
  assert.ok(await items.last().evaluate(el => el.matches(":focus-visible")));
  await page.keyboard.press("ArrowDown");
  assert.ok(await items.first().evaluate(el => el.matches(":focus-visible")));
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.ok(await lens.evaluate(el => !el.hasAttribute("data-glass-ready") && !el.querySelector("canvas")), "detached menu retained a lens");
  await lens.dispose();
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.locator(".context-menu[data-glass-ready]").waitFor();
  assert.ok(await items.first().evaluate(el => el.matches(":focus-visible")));
  await page.keyboard.press("Tab");
  await menu.waitFor({ state: "detached" });
  await row.locator(".track-main").click({ button: "right" });
  await page.locator(".context-menu[data-glass-ready]").waitFor();
  assert.equal((await inspect()).focused, true, "right-click should focus the container");
  await page.keyboard.press("ArrowDown");
  assert.ok(await items.first().evaluate(el => el.matches(":focus-visible")));
  await page.mouse.click(25, 45);
  await menu.waitFor({ state: "detached" });
  await page.evaluate(() => document.activeElement.blur());
  return { name: "track menu", theme, stripeChange, ...motion };
}

async function checkSelectionEdges(dialog) {
  const checkInset = await dialog.locator(".theme-options > .selected").evaluate(button =>
    button.getBoundingClientRect().right - button.querySelector("span + svg").getBoundingClientRect().right);
  assert.ok(checkInset < 16, "an appended canvas must not move the theme checkmark off the trailing edge");
  const selected = dialog.locator(":is(.theme-options, .material-options, .glass-presets) > button:is(.selected, [aria-pressed=true])");
  const edges = await selected.evaluateAll(buttons => buttons.map(button => {
    const canvas = button.querySelector(":scope > canvas");
    const x = button.offsetWidth - button.clientLeft - canvas.offsetLeft;
    const y = Math.floor(button.offsetHeight / 2) - button.clientTop - canvas.offsetTop;
    // At 1x, read from the glass fill through the last pixel on its right edge.
    const pixels = canvas.getContext("2d").getImageData(x - 5, y, 5, 1).data;
    const green = offset => pixels[4 * offset + 1];
    return {
      name: button.parentElement.className,
      outline: getComputedStyle(button).outlineStyle,
      red: pixels[16] - green(4),
      alpha: pixels[19],
      innerHighlight: Math.max(green(2), green(3)) - green(0),
    };
  }));
  assert.equal(edges.length, 3);
  for (const edge of edges) {
    assert.equal(edge.outline, "none", edge.name + " has a second selection outline");
    assert.ok(edge.red > 100 && edge.alpha > 100, edge.name + " needs a red glass edge");
    assert.ok(edge.innerHighlight < 18, edge.name + " has a white gap inside the rim");
  }
}

async function measureScroll(page, overRows) {
  const box = page.locator(".page-scroll");
  await page.locator(".track-row").first().evaluate(row => {
    const scroller = row.closest(".page-scroll");
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });
  if (overRows) await box.hover({ position: { x: 240, y: 220 } });
  else await page.mouse.move(3, 3);
  await page.waitForTimeout(650);
  const stats = await box.evaluate(async scroller => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const rows = scroller.querySelectorAll(".track-row");
    const start = scroller.scrollTop, span = scroller.scrollHeight - scroller.clientHeight - start;
    const samples = [];
    let maxRowLenses = 0, previous = await frame();
    const draws = window.audit.draws;
    // Traverse the whole list at identical offsets, sampling the same events in both modes.
    for (let i = 1; i <= 300; i++) {
      scroller.scrollTop = start + Math.round(i * span / 300);
      const now = await frame();
      samples.push(now - previous);
      previous = now;
      if (i % 10 === 0) maxRowLenses = Math.max(maxRowLenses, scroller.querySelectorAll(".track-row [data-glass-ready]").length);
    }
    samples.sort((a,b) => a - b);
    const percentile = q => +samples[Math.ceil(q * samples.length) - 1].toFixed(2);
    return { tracks: rows.length, frames: samples.length, pixels: span, p50ms: percentile(.5), p95ms: percentile(.95),
      fps: +(1000 * samples.length / samples.reduce((a,b) => a + b)).toFixed(1), maxRowLenses, draws: window.audit.draws - draws };
  });
  assert.equal(stats.tracks, 500);
  assert.ok(stats.pixels > 26000);
  await page.mouse.move(3, 3);
  return stats;
}

// Observe a real pointerover before the renderer gets a chance to paint. Read
// a pixel as well as the attribute so an empty canvas cannot pass as glass.
async function hoverProbe(page, target, name, { row = false, shot, full = false, hold = false } = {}) {
  const ready = row ? target.locator(actions) : target;
  const count = row ? 3 : 1;
  const mounted = () => ready.evaluateAll(els => els.filter(el => el.querySelector(":scope > canvas")).length);
  assert.equal(await mounted(), full ? count : 0, name + " at rest");
  await target.evaluate((el, selector) => {
    window.firstFrame = new Promise(resolve => {
      el.addEventListener("pointerover", () => {
        const entered = performance.now();
        requestAnimationFrame(() => {
          const controls = selector ? [...el.querySelectorAll(selector)] : [el];
          const drawn = controls.filter(control => {
            const canvas = control.querySelector(":scope > canvas");
            return canvas && control.hasAttribute("data-glass-ready") && Number(getComputedStyle(canvas).opacity) > 0 &&
              canvas.getContext("2d").getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3] > 0;
          }).length;
          resolve({ drawn, elapsedMs: +(performance.now() - entered).toFixed(1) });
        });
      }, { capture: true, once: true });
    });
  }, row ? actions : "");
  const rect = await target.boundingBox();
  await page.mouse.move(rect.x + rect.width * (row ? .35 : .5), rect.y + rect.height / 2);
  const firstFrame = await page.evaluate(() => Promise.race([window.firstFrame, new Promise(resolve => setTimeout(() => resolve(null), 1500))]));
  assert.equal(firstFrame?.drawn, count, name + " first frame " + JSON.stringify(firstFrame));
  await page.waitForTimeout(205);
  if (shot) await page.screenshot({ path: path.join(dir, shot + ".png") });
  const heldIdle = hold ? await idle(page, name + " held") : undefined;
  if (row && !full) assert.equal(await page.locator(".track-row canvas").count(), 3);
  await page.mouse.move(3, 3);
  await page.waitForTimeout(300);
  const after = await mounted();
  assert.equal(after, full ? count : 0, name + " after pointerout");
  return { name, firstFrame, after, heldIdle };
}

// The label is an anonymous flex item. Measure it with a Range so the probe
// itself doesn't change the button's children or gap.
async function actionProbe(page, name, full, theme) {
  const target = page.locator(".detail-hero .page-actions > ." + name);
  const capture = await target.evaluateHandle(button => {
    const svg = button.querySelector(":scope > svg");
    const text = [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    const label = document.createRange();
    if (text) label.selectNodeContents(text);
    const bounds = node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height];
    };
    const samples = [];
    let frame;
    function sample() {
      const style = getComputedStyle(button);
      const canvas = button.querySelector(":scope > canvas");
      samples.push({
        bounds: [...bounds(svg), ...(text ? bounds(label) : [])],
        hover: button.matches(":hover"), leaving: button.hasAttribute("data-liquid-leaving"),
        visible: svg.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          (!canvas || (getComputedStyle(canvas).position === "absolute" && Number(getComputedStyle(canvas).zIndex) < 0)),
        fill: style.backgroundColor, filter: style.filter, outline: style.outlineStyle,
      });
      frame = requestAnimationFrame(sample);
    }
    sample();
    return () => { cancelAnimationFrame(frame); return samples; };
  });
  const result = await hoverProbe(page, target, theme + " " + name, { full });
  const frames = await capture.evaluate(stop => stop());
  await capture.dispose();
  const rest = frames[0];
  assert.equal(rest.bounds.length, name === "icon-button" ? 4 : 8);
  assert.ok(frames.some(f => f.hover) && (full || frames.some(f => f.leaving)), result.name + " missing hover or fade");
  for (const frame of frames) {
    assert.deepEqual(frame.bounds, rest.bounds, result.name + " icon or label moved");
    assert.ok(frame.visible && frame.filter === "none" && frame.outline === "none", result.name + " foreground flash");
    assert.equal(frame.fill, rest.fill, result.name + " lost its resting fill during the lens fade");
  }
  return { ...result, frames: frames.length };
}

async function gliderProbe(page, container, target, restLabel, { shot, hold = false } = {}) {
  const glider = container.locator(":scope > .liquid-nav-glider");
  await glider.waitFor();
  assert.equal(await container.locator(".nav-item canvas").count(), 0, "nav items share one flowing glider");
  assert.equal(await glider.getAttribute("data-glider-state"), "rest");
  assert.equal(await glider.getAttribute("data-glider-target"), restLabel);
  const restBox = await glider.boundingBox();
  const rect = await target.boundingBox();
  await page.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height / 2);
  await page.waitForFunction(
    ([el, label]) => el.dataset.gliderState === "hover" && el.dataset.gliderTarget === label && el.hasAttribute("data-glass-ready"),
    [await glider.elementHandle(), await target.getAttribute("aria-label")],
  );
  await page.waitForTimeout(260);
  const hoverBox = await glider.boundingBox();
  assert.ok(Math.abs(hoverBox.y - restBox.y) > 12, "glider physically travels to hovered nav item");
  assert.ok(hoverBox.width >= rect.width + 2 && hoverBox.height >= rect.height + 1, "active glider swells like a magnifying droplet");
  const hasPixels = await glider.evaluate(el => {
    const canvas = el.querySelector(":scope > canvas");
    return Boolean(canvas && canvas.getContext("2d").getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3] > 0);
  });
  assert.equal(hasPixels, true, "glider canvas must draw real glass pixels");
  if (shot) await page.screenshot({ path: path.join(dir, shot + ".png") });
  const heldIdle = hold ? await idle(page, "sidebar glider held") : undefined;
  // Sweep across item gaps and the "资料库" section heading to "喜欢的歌曲"
  // and verify the glider never snaps back to rest/selected while crossing gaps.
  const liked = container.locator('[aria-label="喜欢的歌曲"]');
  if (await liked.count()) {
    const likedRect = await liked.boundingBox();
    const x = rect.x + rect.width * 0.5;
    const statesDuringSweep = [];
    for (let step = 1; step <= 8; step++) {
      const y = rect.y + rect.height / 2 + ((likedRect.y + likedRect.height / 2) - (rect.y + rect.height / 2)) * (step / 8);
      await page.mouse.move(x, y);
      await page.waitForTimeout(16);
      statesDuringSweep.push(await glider.getAttribute("data-glider-state"));
    }
    assert.ok(statesDuringSweep.every(s => s === "hover"), "glider must never snap back to rest across gaps: " + JSON.stringify(statesDuringSweep));
    assert.equal(await glider.getAttribute("data-glider-target"), "喜欢的歌曲");
  }
  await page.mouse.move(3, 3);
  await page.waitForFunction(
    ([el, label]) => el.dataset.gliderState === "rest" && el.dataset.gliderTarget === label,
    [await glider.elementHandle(), restLabel],
  );
  await page.waitForTimeout(350);
  const backBox = await glider.boundingBox();
  assert.ok(Math.abs(backBox.y - restBox.y) < 2, "glider smoothly returns to selected item");
  return { name: "sidebar-glider", traveledPx: +(hoverBox.y - restBox.y).toFixed(1), heldIdle };
}

async function compare(page, name) {
  const sources = await Promise.all(["hover", "liquid"].map(async prefix =>
    (await fs.readFile(path.join(dir, prefix + "-" + name + ".png"))).toString("base64")));
  const image = await page.evaluate(async sources => {
    const pictures = await Promise.all(sources.map(async data => {
      const image = new Image();
      image.src = "data:image/png;base64," + data;
      await image.decode();
      return image;
    }));
    const { width, height } = pictures[0];
    if (pictures[1].width !== width || pictures[1].height !== height) throw Error("Mismatched viewports");
    const canvas = document.createElement("canvas");
    canvas.width = 2 * width + 12;
    canvas.height = height + 52;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#22232b";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    pictures.forEach((picture, i) => {
      const x = i * (width + 12);
      ctx.drawImage(picture, x, 52);
      ctx.fillStyle = "#ffffff";
      ctx.font = '600 19px "Microsoft YaHei UI", sans-serif';
      ctx.fillText(i ? "全面液态" : "轻盈液态", x + 22, 33);
      ctx.fillStyle = "#c4c6d0";
      ctx.font = '15px "Microsoft YaHei UI", sans-serif';
      ctx.fillText(i ? "可见控件常驻玻璃" : "悬停或选中时浮现", x + 120, 32);
    });
    return canvas.toDataURL("image/png").split(",")[1];
  }, sources);
  await fs.writeFile(path.join(dir, "compare-" + name + ".png"), Buffer.from(image, "base64"));
}

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-hover-"));
  const boot = path.join(profile, "boot.html");
  let app, page;
  const report = {}, errors = [];
  try {
    await fs.mkdir(dir, { recursive: true });
    const queue = ["月亮与潮汐", "周末来信", "夏日列车", "雨声", "浅蓝", "海岸线", "转角", "晨光", "橘色黄昏", "晚风", "小岛", "烟火"].map((name, i) => ({
      id: 1001 + i, duration: 180 + 13 * i % 120, name, artist: ["晚风乐队", "林间", "木棉", "小野川"][i % 4],
      album: ["日落时分", "旅途", "晴空", "海盐汽水"][i % 4], artwork: "https://fixture.invalid/cover.svg",
    }));
    await fs.writeFile(boot, "<!doctype html><title>Offline material comparison</title>");
    await fs.writeFile(path.join(profile, "window.json"), JSON.stringify({ width: 1280, height: 820 }));
    // No saved preferences on first start. Subsequent reloads use the real state store.
    await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({ queue, currentId: 1001, currentIndex: 0 }));
    const env = { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot, GLASSNOTE_DEV_URL: "" };
    delete env.ELECTRON_RUN_AS_NODE;
    // Keep each screenshot at the requested CSS dimensions on high-DPI Windows.
    app = await electron.launch({ args: ["--force-device-scale-factor=1", root], cwd: root, env });
    page = await app.firstWindow();
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(12000);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await page.addInitScript(audit);
    await app.evaluate(installFixtures, queue);
    await page.goto(pathToFileURL(path.join(root, "dist", "index.html")).href);
    const corner = () => page.mouse.move(3, 3);
    const shot = name => page.screenshot({ path: path.join(dir, name + ".png") });
    const dialog = page.locator(".settings-modal");
    const sidebar = page.locator(".sidebar");
    const toolbar = page.locator(".toolbar-trailing");
    const openSettings = async () => {
      await page.keyboard.press("Control+,");
      await dialog.waitFor();
      await page.waitForTimeout(420);
    };
    const closeSettings = async () => {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await corner();
    };
    const changeMaterial = async mode => {
      await dialog.locator('[data-material-choice="' + mode + '"]').click();
      await corner();
      await page.waitForFunction(async mode => document.documentElement.dataset.materialTheme === mode &&
        document.querySelector(".app-shell").dataset.materialTheme === mode && (await window.glassnote.loadState()).preferences?.materialTheme === mode, mode);
    };
    const resize = async (width, height) => {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    };
    for (const mode of ["hover-liquid", "liquid"]) {
      const full = mode === "liquid", prefix = full ? "liquid-" : "hover-";
      const result = report[mode] = { idle: [], interactions: [] };
      console.log("Checking", mode);
      await corner();
      await page.locator(".sidebar-playlists .nav-item").first().waitFor();
      await page.locator(".media-card").first().waitFor();
      await page.locator(".sidebar[data-glass-ready]").waitFor();
      assert.equal(await page.locator("html").getAttribute("data-material-theme"), mode);
      assert.equal(await page.locator(".app-shell").getAttribute("data-material-theme"), mode);
      await page.waitForFunction(() => document.documentElement.dataset.theme === "light" &&
        document.documentElement.dataset.fontScale === "100" && innerWidth === 1280 && innerHeight === 820);
      const requiredHosts = full
        ? [".bottom-player", ".bottom-metadata", ".play-toggle", ".volume-slider-host", ".sidebar", ".sidebar .nav-item.selected"]
        : [".bottom-player", ".bottom-metadata", ".play-toggle", ".volume-slider-host", ".sidebar", ".sidebar > .liquid-nav-glider"];
      for (const host of requiredHosts) {
        await page.locator(host + "[data-glass-ready] > canvas").waitFor();
      }
      result.idle.push(await idle(page, "home"));
      result.home = await page.evaluate(countLenses);
      result.corners = await checkCorners(page, full);
      console.log("Home lenses", result.home.visible, result.home.mounted);
      await shot(prefix + "home-light");
      if (!full) {
        assert.equal(await page.locator(".sidebar .nav-item canvas, .media-card canvas, .content-toolbar canvas, .window-controls canvas, .track-row canvas").count(), 0);
        assert.equal(await sidebar.locator(":scope > .liquid-nav-glider").getAttribute("data-glider-target"), "首页");
        assert.ok(await page.locator(".content-toolbar button, .window-controls button").evaluateAll(buttons =>
          buttons.every(el => el.offsetWidth === 30 && el.offsetHeight === 30 && getComputedStyle(el).borderRadius === "50%" &&
            getComputedStyle(el).boxShadow === "none" && getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)")));
      }
      if (full) {
        result.interactions.push(await hoverProbe(page, sidebar.locator('[aria-label="发现"]'), "sidebar", { full, shot: prefix + "home-sidebar", hold: false }));
      } else {
        result.interactions.push(await gliderProbe(page, sidebar, sidebar.locator('[aria-label="发现"]'), "首页", { shot: prefix + "home-sidebar", hold: true }));
      }
      result.interactions.push(await hoverProbe(page, toolbar.locator('[aria-label="搜索音乐"]'), "toolbar", { full }));
      if (!full) {
        for (const selector of [".window-close", ".account-button", ".media-card"]) {
          result.interactions.push(await hoverProbe(page, page.locator(selector).first(), selector));
        }
        await sidebar.locator('[aria-label="首页"]').focus();
        await page.keyboard.press("Tab");
        await sidebar.locator('[aria-label="发现"]:focus-visible').waitFor();
        await page.waitForFunction(() => document.querySelector(".sidebar > .liquid-nav-glider")?.dataset.gliderTarget === "发现");
        await page.evaluate(() => document.activeElement.blur());
      }
      result.idle.push(await idle(page, "home after pointer and keyboard"));
      assert.equal((await page.evaluate(countLenses)).mounted, result.home.mounted);

      await openSettings();
      const options = dialog.locator(".material-options");
      const settingsLayout = () => options.evaluate(group => {
        const scroller = group.closest(".settings-scroll");
        const clip = scroller.getBoundingClientRect();
        const buttons = [...group.querySelectorAll("button")];
        const fits = buttons.every((button, i) => {
          const b = button.getBoundingClientRect();
          return b.left >= clip.left && b.right <= clip.right && b.top >= clip.top && b.bottom <= clip.bottom &&
            (!i || b.left > buttons[i - 1].getBoundingClientRect().right) &&
            [...button.querySelectorAll("strong, small, svg, strong span")].every(el => {
              const r = el.getBoundingClientRect();
              return r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom &&
                el.scrollWidth <= el.clientWidth + 1;
            });
        });
        return { choices: buttons.map(el => el.dataset.materialChoice), fits, overflow: scroller.scrollWidth - scroller.clientWidth };
      });
      await dialog.locator(full ? ".settings-sidebar .selected[data-glass-ready]" : ".settings-sidebar > .liquid-nav-glider[data-glass-ready]").waitFor();
      await options.evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(400);
      await shot(prefix + "settings");
      await checkSelectionEdges(dialog);
      if (!full) {
        await dialog.locator(".settings-sidebar button").nth(1).click();
        await dialog.locator(".settings-volume-slider[data-glass-ready]").waitFor();
        await dialog.locator(".quality-select-trigger").click();
        await page.locator(".quality-select-menu[data-glass-ready]").waitFor();
        await page.keyboard.press("Escape");
        await dialog.locator(".settings-sidebar button").first().click();
        await dialog.locator("#font-scale-slider").scrollIntoViewIfNeeded();
        await dialog.locator(".font-scale-host[data-glass-ready]").waitFor();
      }
      await dialog.locator(".theme-options button").nth(1).click();
      await dialog.locator("#font-scale-slider").press("End");
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark" && document.documentElement.dataset.fontScale === "130");
      await resize(980, 640);
      await corner();
      await dialog.locator(".settings-scroll").evaluate(el => { el.scrollTop = 0; });
      await page.waitForTimeout(550);
      result.settings980 = await settingsLayout();
      assert.deepEqual(result.settings980, { choices: ["classic", "hover-liquid", "liquid"], fits: true, overflow: 0 });
      await shot(prefix + "settings-dark-130");
      await closeSettings();
      await page.waitForTimeout(650);
      await shot(prefix + "home-dark-130");
      await resize(1280, 820);
      await openSettings();
      // Follow the emulated system palette for the playlist probes below.
      await dialog.locator(".theme-options button").nth(2).click();
      await dialog.locator(".font-scale-reset").click();
      await closeSettings();
      if (!full) {
        await page.locator('.bottom-actions [aria-label="播放队列"]').click();
        await corner();
        await page.locator(".inspector .queue-row.is-current[data-glass-ready]").waitFor();
        await page.waitForTimeout(500);
        assert.equal(await page.locator(".inspector .queue-row canvas").count(), 1);
        result.interactions.push(await hoverProbe(page, page.locator(".inspector .queue-row").nth(2), "queue"));
        assert.equal(await page.locator(".inspector .queue-row canvas").count(), 1);
        await page.locator('[aria-label="关闭队列"]').click();
        await page.locator(".inspector").waitFor({ state: "detached" });
        await page.locator(".bottom-metadata").click();
        await corner();
        await page.locator(".glass-mode-switch[data-glass-ready]").waitFor();
        await page.locator(".immersive-player .volume-slider-host[data-glass-ready]").waitFor();
        await page.waitForTimeout(800);
        assert.equal(await page.locator(".glass-mode-switch button canvas, .sidebar canvas, .bottom-player canvas").count(), 0);
        await page.keyboard.press("Escape");
        await page.locator(".immersive-player").waitFor({ state: "detached" });
      }
      await page.locator(".media-card").first().click();
      await corner();
      const rows = page.locator(".detail-page .track-row");
      await rows.nth(499).waitFor({ state: "attached" });
      result.idle.push(await idle(page, "playlist"));
      result.playlist = await page.evaluate(countLenses);
      if (!full) {
        assert.equal(await rows.locator("canvas").count(), 0);
        assert.equal(await rows.locator(".row-heart.active").count(), 1);
      }
      for (const theme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme: theme });
        await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
        // Sample the resting palette after the theme's own colour transitions.
        await page.locator(".detail-hero .page-actions").evaluate(group =>
          Promise.all(group.getAnimations({ subtree: true }).map(animation => animation.finished)));
        for (const name of ["primary-button", "secondary-button", "icon-button"]) {
          result.interactions.push(await actionProbe(page, name, full, theme));
        }
        result.interactions.push(await checkTrackMenu(page, rows.first(), theme, mode));
        result.idle.push(await idle(page, "after " + theme + " track menu"));
      }
      const row = rows.nth(3);
      result.interactions.push(await hoverProbe(page, row, "track", { full, row: true, shot: prefix + "playlist-row" }));
      if (!full) {
        await row.focus();
        await page.keyboard.press("Tab");
        await row.locator(".row-number:focus-visible[data-glass-ready]").waitFor();
        assert.equal(await rows.locator("canvas").count(), 3);
        await page.keyboard.press("Tab");
        assert.equal(await rows.locator("canvas").count(), 3);
        await page.evaluate(() => document.activeElement.blur());
      }
      result.idle.push(await idle(page, "playlist after interaction"));
      console.log("Playlist lenses", result.playlist.visible, result.playlist.mounted);
      result.scroll = await measureScroll(page, false);
      result.scrollOverRows = await measureScroll(page, true);
      console.log("500 tracks", result.scroll, result.scrollOverRows);
      result.idle.push(await idle(page, "after scroll"));
      if (!full) {
        assert.equal(result.scroll.maxRowLenses, 0);
        assert.ok(result.scrollOverRows.maxRowLenses <= 6, "only the live row and its last exit can retain glass while scrolling");
        assert.equal(await rows.locator("canvas").count(), 0);
        await openSettings();
        await changeMaterial("liquid");
        await page.reload();
      }
    }
    assert.ok(report["hover-liquid"].home.visible < report.liquid.home.visible);
    assert.ok(report["hover-liquid"].playlist.visible < report.liquid.playlist.visible);
    await openSettings();
    await changeMaterial("classic");
    assert.equal(await page.locator("[data-liquid-control], [data-liquid-leaving], .liquid-nav-glider").count(), 0);
    await changeMaterial("hover-liquid");
    await page.reload();
    await page.locator(".sidebar[data-glass-ready]").waitFor();
    assert.equal(await page.locator("html").getAttribute("data-material-theme"), "hover-liquid");
    assert.equal(await page.locator(".sidebar .nav-item:not(.selected) canvas").count(), 0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator('.quick-card.daily[data-webgl-state="reduced-motion"]').waitFor();
    assert.ok(await page.locator(".quick-card").evaluateAll(cards =>
      cards.length === 3 && cards.every(card => getComputedStyle(card).backgroundImage.includes("linear-gradient"))),
      "shortcuts must retain a coloured surface with WebGL disabled");
    await openSettings();
    const choice = dialog.locator(".material-options > .selected");
    assert.ok(await choice.evaluate(el => getComputedStyle(el).borderTopColor === getComputedStyle(el.querySelector("svg")).color),
      "the selected CSS fallback retains its accent border");
    await choice.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    assert.ok(await choice.evaluate(el => el.matches(":focus-visible") && parseFloat(getComputedStyle(el).outlineOffset) > 0),
      "keyboard focus remains outside the selection");
    await changeMaterial("liquid");
    await closeSettings();
    await page.locator(".media-card").first().click();
    const play = page.locator('.detail-hero .primary-button[data-webgl-state="reduced-motion"]');
    await play.hover();
    const [red, green] = await play.evaluate(el => getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number));
    assert.ok(red - green > 100, "the white play glyph needs its accent fill when WebGL is disabled");
    await page.locator(".detail-page .row-more").first().click();
    const fallback = page.locator('.context-menu[data-webgl-state="reduced-motion"]');
    await fallback.waitFor();
    assert.ok(await fallback.evaluate(el => !el.hasAttribute("data-glass-ready") &&
      getComputedStyle(el, "::before").backdropFilter !== "none" && document.activeElement === el));
    await page.keyboard.press("Escape");
    await fallback.waitFor({ state: "detached" });
    for (const scene of scenes) await compare(page, scene);
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
    console.log("PASS", dir);
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(dir, "failure.png") });
      console.error("Diagnostics", errors, await page.evaluate(() => ({
        mode: document.documentElement.dataset.materialTheme, viewport: [innerWidth, innerHeight],
        focus: document.activeElement.className,
        lenses: [...document.querySelectorAll("[data-webgl-glass]")].map(el => [el.className, el.dataset.webglState]),
      })));
    }
    throw error;
  } finally {
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
