"use strict";
// Liked tracks' real covers, LRC and YRC over a deterministic local playback clock.
// Check both layouts, single-lens reuse, seeking, scrolling and annotation changes.
// Run after npm run build: node tests/lyric-cinema.cjs
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { createNeteaseClient } = require("../main/netease.cjs");
const { localUrl } = require("../main/shell-utils.cjs");

async function rhythmicWav(file) {
  const rate = 16000;
  const seconds = 210;
  const samples = rate * seconds;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const beat = t % 0.46;
    const kick = Math.exp(-beat * 18) * Math.sin(2 * Math.PI * (55 + 70 * Math.exp(-beat * 26)) * beat);
    const pad = 0.24 * Math.sin(2 * Math.PI * 220 * t) + 0.14 * Math.sin(2 * Math.PI * 330 * t);
    const v = Math.max(-0.95, Math.min(0.95, kick * 0.72 + pad));
    wav.writeInt16LE(Math.round(v * 24000), 44 + i * 2);
  }
  await fs.writeFile(file, wav);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const outDir = path.join(root, "test-results", "lyric-cinema");
  await fs.mkdir(outDir, { recursive: true });
  await fs.access(path.join(root, "dist", "index.html"));

  const specs = [
    { id: 1850977722, key: "yorushika-matasaburo" }, // ヨルシカ - 又三郎
    { id: 2097485069, key: "mygo-mayoiuta" },        // MyGO!!!!! - 迷星叫
    { id: 1890402858, key: "msr-radiant" },          // 塞壬唱片-MSR - Radiant
    { id: 2003496380, key: "kessoku-seiza" },        // 結束バンド - 星座になれたら
  ];

  const api = createNeteaseClient();
  const metadata = await api.call("songs", { ids: specs.map((s) => s.id) });
  const byId = new Map(metadata.map((t) => [t.id, t]));
  const tracks = [];
  const lyricsById = {};
  for (const spec of specs) {
    const track = byId.get(spec.id);
    assert.ok(track, "failed to load liked track " + spec.id);
    const lyrics = await api.call("lyrics", { id: spec.id });
    assert.ok(lyrics.length > 0, "no lyrics for " + track.name);
    tracks.push(track);
    lyricsById[track.id] = lyrics;
    console.log(`Loaded liked song: ${track.name} - ${track.artist} (${lyrics.length} lines)`);
  }

  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-lyric-cinema-"));
  const wavFile = path.join(profile, "stage-audio.wav");
  const boot = path.join(profile, "boot.html");
  await Promise.all([
    rhythmicWav(wavFile),
    fs.writeFile(boot, "<!doctype html><meta charset=utf-8><title>Lyric Cinema</title>"),
  ]);
  const streamUrl = localUrl(wavFile);
  const localEntry = {
    id: "cinema-wav",
    name: "Stage Audio",
    artist: "GlassNote",
    album: "Stage",
    duration: 210,
    artwork: "",
    localPath: wavFile,
    url: streamUrl,
  };

  await fs.writeFile(
    path.join(profile, "state.json"),
    JSON.stringify({
      preferences: {
        theme: "dark",
        materialTheme: "hover-liquid",
        lyricTranslation: true,
        volume: 0,
        reduceMotion: false,
        closeToTray: false,
      },
      local: [localEntry],
      queue: [],
      currentIndex: -1,
      liked: tracks.map((t) => t.id),
      recent: [],
    }),
  );
  await fs.writeFile(path.join(profile, "window.json"), JSON.stringify({ width: 1320, height: 840 }));

  let app;
  try {
    app = await electron.launch({
      args: [root],
      cwd: root,
      env: { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile, GLASSNOTE_TEST_RENDERER_ENTRY: boot },
      timeout: 30000,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.__cinemaStats = { raf: 0, callers: {} };
      window.requestAnimationFrame = (cb) => raf((t) => {
        window.__cinemaStats.raf++;
        const k = cb.toString().slice(0, 100);
        window.__cinemaStats.callers[k] = (window.__cinemaStats.callers[k] || 0) + 1;
        cb(t);
      });
      const NativeAudio = window.Audio;
      window.Audio = new Proxy(NativeAudio, {
        construct(target, args) {
          return (window.__audio = Reflect.construct(target, args));
        },
      });
    });

    await app.evaluate(({ ipcMain }, payload) => {
      ipcMain.removeHandler("glassnote:api");
      ipcMain.handle("glassnote:api", async (_event, action, params) => {
        if (action === "home" || action === "discover") return { playlists: [], tracks: payload.tracks };
        if (action === "profile") return null;
        if (action === "library") return [];
        if (action === "lyrics") return payload.lyricsById[params.id] || [];
        if (action === "stream") return { url: payload.streamUrl, duration: 210, quality: "Stage WAV" };
        throw new Error("Unexpected action: " + action);
      });
    }, { tracks, lyricsById, streamUrl });

    await page.goto(pathToFileURL(path.join(root, "dist", "index.html")).href);
    await page.locator(".track-row").first().waitFor();
    await page.locator(".track-row .row-number").first().click();
    await page.locator(".bottom-metadata strong").filter({ hasText: tracks[0].name }).waitFor();
    await page.locator(".bottom-metadata").click();

    const player = page.locator(".immersive-player");
    await player.waitFor();

    const coverGrounds = new Set();

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const track = tracks[i];

      if (i > 0) {
        await player.getByRole("button", { name: "下一首", exact: true }).click();
        await player.locator("h2").filter({ hasText: track.name }).waitFor();
      }

      const lines = lyricsById[track.id];
      const scroll = player.locator(".lyrics-scroll");
      await player.locator('[data-lyric-live="true"]').waitFor();
      await page.waitForFunction(() => document.querySelector(".flow-canvas")?.dataset.cover === "ready");
      await page.waitForFunction(count => document.querySelectorAll(".immersive-lyrics .lyric-line").length === count, lines.length);
      assert.equal(await player.locator(".lyric-stage-badge, [data-solo]").count(), 0);
      assert.equal(await player.locator(".lyric-word").count(), lines.reduce((n, l) => n + (l.words?.length || 0), 0),
        "all original word timestamps must be preserved separately from estimates");
      const audit = async (label) => {
        await player.locator('.lyric-bubble[data-glass-ready]').waitFor();
        const result = await scroll.evaluate(el => {
          const box = el.getBoundingClientRect();
          const row = el.querySelector(".focused");
          const copy = row.querySelector(".lyric-copy").getBoundingClientRect();
          const bubble = el.querySelector(".lyric-bubble");
          const lens = bubble.getBoundingClientRect();
          const visible = node => {
            const r = node.getBoundingClientRect();
            return r.bottom > box.top + 12 && r.top < box.bottom - 12 &&
              getComputedStyle(node).visibility === "visible" && Number(getComputedStyle(node).opacity) > .2;
          };
          return {
            active: el.querySelectorAll(".lyric-line.focused").length,
            lenses: el.querySelectorAll(".lyric-bubble > canvas").length,
            delta: Math.max(...["left", "top", "width", "height"].map(key => Math.abs(copy[key] - lens[key]))),
            center: copy.top + copy.height / 2 - box.top - parseFloat(el.style.getPropertyValue("--lyrics-focus")),
            width: Math.round(lens.width), height: Math.round(lens.height),
            contained: lens.left >= box.left && lens.right <= box.right + 1,
            neighbors: [row.previousElementSibling, row.nextElementSibling].filter(node => node.matches(".lyric-line") && visible(node)).length,
            steady: [...row.querySelectorAll(".lyric-unit")].every(word => getComputedStyle(word).transform === "none"),
            ground: el.closest(".immersive-player").style.getPropertyValue("--cover-ground"),
            accent: el.closest(".immersive-player").style.getPropertyValue("--cover-accent"),
            passThrough: getComputedStyle(bubble).pointerEvents === "none",
          };
        });
        console.log(label, spec.key, JSON.stringify(result));
        assert.ok(result.ground && result.accent);
        assert.equal(result.active, 1);
        assert.equal(result.lenses, 1);
        assert.ok(result.width > 30 && result.height > 30 && result.delta < 1 && result.contained && result.passThrough);
        assert.ok(Math.abs(result.center) < 2 && result.steady, "the whole cue must stay centered without bouncing words");
        assert.equal(result.neighbors, 2, "the previous and next rows must both remain visible");
        return result;
      };
      const settled = () => page.waitForFunction(() => {
        const lens = document.querySelector(".immersive-lyrics .lyric-bubble");
        return lens && !lens.style.width && !lens.style.top;
      }, null, { timeout: 1800 });
      const go = async (index) => {
        await page.evaluate(t => { window.__audio.currentTime = t; }, lines[index].time + .15);
        await player.locator(`.focused[data-line="${index}"]`).waitFor();
        await page.waitForTimeout(420);
        await settled();
      };
      await page.waitForTimeout(980);
      if (i === 0) assert.equal(await player.locator(".lyric-bubble").count(), 0, "no lens before the first cue");
      const index = [1, 2, 5, 2][i];
      await go(index);
      await page.mouse.move(8, 300);
      await page.screenshot({ path: path.join(outDir, `split-${spec.key}.png`) });
      const split = await audit("split");
      coverGrounds.add(split.ground);
      await scroll.evaluate(el => { window.__lens = el.querySelector(".lyric-bubble > canvas"); });

      if (spec.key === "kessoku-seiza") {
        await player.locator(".play-toggle").click();
        await page.waitForFunction(() => window.__audio.paused);
        const windowHandle = await app.browserWindow(page);
        const size = await windowHandle.evaluate(win => win.getSize());
        await windowHandle.evaluate(win => win.setSize(980, 640));
        await page.waitForFunction(() => Math.abs(innerWidth - 980) <= 2);
        await page.waitForTimeout(320);
        const narrow = await audit("narrow");
        const progress = await scroll.evaluate(async (el, line) => {
          const row = el.querySelector(".focused");
          const units = [...row.querySelectorAll(".lyric-estimate")];
          const orig = row.querySelector(".lyric-original");
          const steps = [];
          for (const fraction of [0.22, 0.88, 0.22]) {
            window.__audio.currentTime = line.time + (line.end - line.time) * fraction;
            window.__audio.dispatchEvent(new Event("timeupdate"));
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const partial = units.findIndex(u => u.classList.contains("singing"));
            steps.push({
              partial,
              y: units[partial]?.getBoundingClientRect().top,
              ordered: units.every((u, i) => u.classList.contains(i === partial ? "singing" : i < partial ? "sung" : "upcoming")),
              width: orig.offsetWidth, height: orig.offsetHeight,
            });
          }
          return { text: orig.textContent, steps, other: el.querySelectorAll(".lyric-line:not(.focused) .lyric-estimate").length };
        }, lines[index]);
        assert.equal(progress.text, lines[index].text);
        assert.equal(progress.other, 0, "only the active row needs estimated timing spans");
        const [first, later, rewind] = progress.steps;
        assert.ok(first.partial > 0 && later.partial > first.partial && later.y > first.y,
          "estimated highlighting must advance to the wrapped row " + JSON.stringify(progress.steps));
        assert.ok(progress.steps.every(step => step.ordered && step.width === first.width && step.height === first.height));
        assert.deepEqual(rewind, first, "a paused backward seek restores the earlier partial word");
        assert.ok(narrow.width < split.width);
        assert.ok(await scroll.evaluate(el => {
          const row = el.querySelector(".focused .lyric-original");
          return row.clientHeight > parseFloat(getComputedStyle(row).lineHeight) * 1.5 &&
            el.scrollWidth <= el.clientWidth + 1;
        }), "a long lyric wraps inside the glass without horizontal overflow");
        await page.screenshot({ path: path.join(outDir, "split-narrow.png") });
        await go(3);
        await audit("paused seek");
        await windowHandle.evaluate((win, [w, h]) => win.setSize(w, h), size);
        await windowHandle.dispose();
        await player.locator(".play-toggle").click();
        await page.waitForFunction(() => !window.__audio.paused);
      }

      if (i === 0) {
        // Sample a natural transition in scroll coordinates. The following
        // row and the text under the lens must not be stretched with it.
        const sampleWave = time => scroll.evaluate(async (el, time) => {
          const before = el.querySelector(".lyric-line.focused");
          const after = before.nextElementSibling;
          const lens = el.querySelector(".lyric-bubble");
          const focus = parseFloat(el.style.getPropertyValue("--lyrics-focus"));
          const y = el.getBoundingClientRect().top + focus;
          const samples = [];
          // Find the actual GL silhouette at three points along the top.
          // Reading alpha excludes any brightness change from the highlight.
          const canvas = lens.querySelector("canvas");
          const edge = () => {
            const ratio = canvas.width / canvas.offsetWidth;
            const top = Math.round(-canvas.offsetTop * ratio);
            const depth = Math.ceil(10 * ratio);
            const pixels = canvas.getContext("2d").getImageData(0, top - depth, canvas.width, depth * 2).data;
            return [.2, .5, .8].map(f => {
              const x = Math.round((lens.offsetWidth * f - canvas.offsetLeft) * ratio);
              for (let y = 0; y < depth * 2; y++) {
                if (pixels[4 * (y * canvas.width + x) + 3] > 180) return (y - depth) / ratio;
              }
              return 0;
            });
          };
          let lastRead = -Infinity;
          window.__audio.currentTime = time - .35;
          const start = performance.now();
          await new Promise(resolve => requestAnimationFrame(function tick(t) {
            if (after.classList.contains("focused")) {
              const r = lens.getBoundingClientRect();
              const read = t - lastRead >= 22 && (lens.style.width || !samples.length);
              if (read) lastRead = t;
              samples.push({
                time: t - start,
                edge: read ? edge() : undefined,
                offset: r.top - after.getBoundingClientRect().top,
                drift: Math.abs(r.top + r.height / 2 - y),
                h: r.height,
              });
            }
            if (t - start > 1300) resolve();
            else requestAnimationFrame(tick);
          }));
          return samples;
        }, time);
        const paths = new Set();
        for (const line of lines.slice(index + 1, index + 4)) {
          const travel = await sampleWave(line.time);
          assert.ok(travel.filter(f => f.offset < -4 && f.offset > -95).length >= 2, "cue should glide through intermediate positions");
          assert.ok(Math.max(...travel.map(f => f.h)) > split.height + 25, "a cue stretches the glass");
          assert.ok(Math.max(...travel.map(f => f.drift)) < 18, "the list should scroll through the reading position");
          assert.ok(Math.abs(travel.at(-1).offset) < 1, "flow must settle on the next line");
          // Classify the rendered wave by crest arrival times, independent
          // of the chosen random parameters or the display's refresh rate.
          const edges = travel.filter(f => f.edge);
          const times = [0, 1, 2].map(i => {
            assert.ok(edges.some(f => f.edge[i] < -3), "crest must reach all three locations");
            const weight = f => Math.min(0, f.edge[i]) ** 2;
            return edges.reduce((s, f) => s + weight(f) * f.time, 0) / edges.reduce((s, f) => s + weight(f), 0);
          });
          assert.ok(Math.max(...times) - Math.min(...times) > 45, "a wave travels along the rim");
          const [left, middle, right] = times;
          const delay = (left + right) / 2 - middle;
          const path = Math.abs(delay) > 0.3 * Math.abs(right - left)
            ? delay > 0 ? "outward" : "inward"
            : left < right ? "left-to-right" : "right-to-left";
          console.log("wave", path, times.map(Math.round));
          paths.add(path);
        }
        assert.equal(paths.size, 3, "three successive cues should have distinct wave paths");
        await go(index + 1);
        await audit("next");
        await player.locator(".play-toggle").click();
        await page.waitForFunction(() => window.__audio.paused);
        const copy = player.locator(".lyric-line.focused .lyric-copy");
        const rest = await copy.boundingBox();
        const lens = player.locator(".lyric-bubble");
        await page.mouse.move(rest.x + rest.width * .32, rest.y + rest.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(230);
        const pressed = await lens.boundingBox();
        assert.ok(pressed.width > rest.width + 7 && pressed.height > rest.height + 5, "holding the lyric swells the lens");
        assert.deepEqual(await copy.boundingBox(), rest, "the words and hit box stay fixed under pressure");
        await page.mouse.up();
        await settled();
        await audit("released");
        const previous = player.locator(`.lyric-line[data-line="${index}"]`);
        // A cancelled press on a different line should not leave it selected.
        await previous.hover();
        await page.mouse.down();
        await page.waitForTimeout(240);
        assert.ok((await lens.boundingBox()).y < rest.y - 40, "the lens reaches the pressed line before release");
        await page.mouse.move(8, 300);
        await page.mouse.up();
        await settled();
        assert.equal(await player.locator(".lyric-line.focused").getAttribute("data-line"), String(index + 1));
        await audit("cancelled");
        await previous.click();
        await previous.evaluate(row => {
          if (!row.classList.contains("focused")) throw Error("click must still seek while paused");
        });
        await page.waitForTimeout(70);
        await player.locator(`.lyric-line[data-line="${index + 1}"]`).click();
        await settled();
        await audit("retarget");
        assert.equal(await player.locator(".lyric-line.focused").getAttribute("data-line"), String(index + 1));
        await page.keyboard.down("Space");
        await page.waitForTimeout(210);
        assert.ok((await lens.boundingBox()).width > rest.width + 7, "keyboard pressure must also reach the glass");
        await page.keyboard.up("Space");
        await settled();
        await audit("keyboard");
        await player.locator(".play-toggle").click();
        await player.getByRole("button", { name: "显示音译" }).click();
        await player.locator(".focused .lyric-romanization").waitFor();
        const expanded = await audit("romanization");
        assert.ok(expanded.height > split.height);
        await page.screenshot({ path: path.join(outDir, "split-romanization.png") });
        await player.getByRole("button", { name: "显示翻译" }).click();
        assert.ok((await audit("no translation")).height < expanded.height);
        await player.getByRole("button", { name: "显示翻译" }).click();
        await player.getByRole("button", { name: "显示音译" }).click();
      }

      await player.getByRole("button", { name: "专注歌词", exact: true }).click();
      await player.locator(".is-stage-focus").waitFor();
      await go(index);
      await page.mouse.move(8, 300);
      await page.screenshot({ path: path.join(outDir, `focus-${spec.key}.png`) });
      await audit("focus");
      await page.mouse.move(610, 390);
      await page.mouse.wheel(0, 180);
      await player.locator(".lyrics-scroll[data-browsing]").waitFor();
      await player.locator(".follow-lyrics").click();
      await player.locator(".lyrics-scroll:not([data-browsing])").waitFor();
      await audit("resume");
      await player.locator('.lyric-line[data-line="8"]').click();
      await player.locator('.focused[data-line="8"]').waitFor();
      await settled();
      await audit("seek");
      assert.ok(await scroll.evaluate(el => el.querySelector(".lyric-bubble > canvas") === window.__lens),
        "the same canvas must survive cue, layout and annotation changes");

      if (spec.key === "msr-radiant") {
        await page.waitForFunction(() => document.querySelector(".stage-chrome-idle"), null, { timeout: 5500 });
        await page.waitForTimeout(700);
        await go(26);
        await player.locator(".lyric-line.focused .lyric-word.singing").waitFor();
        await audit("idle chrome");
        await page.screenshot({ path: path.join(outDir, "focus-idle-radiant.png") });
      }

      // Esc exits Focus Stage back to Split View
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".immersive-player")?.classList.contains("stage-focus"));
      assert.equal(await player.isVisible(), true);
      await page.waitForTimeout(540);
    }

    assert.ok(coverGrounds.size >= 3, "each cover produces a distinct OKLCH atmosphere");

    // Verify strictly 0 RAF when paused
    await player.locator(".play-toggle").click();
    await page.waitForFunction(() => window.__audio.paused);
    await page.mouse.move(8, 300);
    await page.waitForTimeout(1400);
    await page.evaluate(() => { window.__cinemaStats.raf = 0; window.__cinemaStats.callers = {}; });
    await page.waitForTimeout(900);
    const pauseAudit = await page.evaluate(() => ({ raf: window.__cinemaStats.raf, callers: window.__cinemaStats.callers }));
    console.log("paused RAF audit:", pauseAudit);
    assert.equal(pauseAudit.raf, 0, "paused immersive player must schedule 0 RAF: " + JSON.stringify(pauseAudit));

    await page.keyboard.press("Escape");
    await player.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    console.log("ALL LIKED-SONG GLASS LYRIC CHECKS PASSED");
  } finally {
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
