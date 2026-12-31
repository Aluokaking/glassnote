"use strict";
// node tests/desktop-lyrics.cjs — real overlay, preload and IPC, no audio or network.
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "..");
const folder = path.join(root, "test-results", "desktop-lyrics");
const wallpaper = "radial-gradient(ellipse at 18% 100%, #ffd9bf, transparent 53%), " +
  "radial-gradient(ellipse at 83% 8%, #ffacc2, transparent 55%), linear-gradient(130deg,#7e568e,#ae486f 44%,#774695 57%,#211d55)";
const text = "月のしずくを手に集めて";
const sample = {
  text, secondary: "把月光的水滴捧在手心", fontSize: 28,
  progress: .4, position: 4, duration: 10, playing: false,
  words: Array.from(text, (glyph, i) => ({
    text: glyph, start: i * 10 / text.length, duration: 10 / text.length,
  })),
};

async function main() {
  await fs.mkdir(folder, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-desktop-lyrics-"));
  let app;
  try {
    const boot = path.join(profile, "boot.html");
    await fs.writeFile(boot, "<!doctype html><title>Desktop lyric tests</title>");
    const env = { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile,
      GLASSNOTE_TEST_RENDERER_ENTRY: boot, GLASSNOTE_DEV_URL: "" };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ args: [root], cwd: root, env });
    const player = await app.firstWindow();
    await player.evaluate(() => {
      window.commands = [];
      window.glassnote.desktopLyrics.onCommand(action => window.commands.push(action));
      return window.glassnote.desktopLyrics.setLocked(true);
    });
    const [overlay] = await Promise.all([
      app.waitForEvent("window"), player.evaluate(() => window.glassnote.desktopLyrics.toggle(true)),
    ]);
    await overlay.waitForLoadState();
    assert.equal(await overlay.title(), "GlassNote 桌面歌词");
    overlay.setDefaultTimeout(5000);
    await overlay.emulateMedia({ reducedMotion: "no-preference" });
    const errors = [];
    overlay.on("pageerror", error => errors.push(error.message));
    await overlay.evaluate(() => {
      const request = requestAnimationFrame.bind(window);
      window.rafCount = 0;
      window.requestAnimationFrame = callback => request(t => { window.rafCount++; callback(t); });
    });
    const setLocked = async locked => {
      await player.evaluate(value => window.glassnote.desktopLyrics.setLocked(value), locked);
      await overlay.waitForFunction(value => document.body.classList.contains("locked") === value, locked, { polling: 20 });
    };
    const send = async (overrides, hold = false) => {
      await overlay.evaluate(hold => {
        window.updated = new Promise(resolve => {
          const off = desktopLyrics.onUpdate(() => {
            off();
            // Freeze the real effects in the IPC turn. A slow screenshot or
            // a busy CI machine must not skip the extremes of the spring.
            if (hold) {
              window.effects = document.querySelector("#lyric-glass").getAnimations({ subtree: true })
                .filter(animation => !(animation instanceof CSSTransition));
              for (const effect of window.effects) {
                effect.pause();
                effect.currentTime = 0;
              }
            }
            resolve();
          });
        });
      }, hold);
      await player.evaluate(frame => window.glassnote.desktopLyrics.update(frame), { ...sample, ...overrides });
      await overlay.evaluate(() => window.updated);
    };
    async function screenshot(name, background = "") {
      await overlay.evaluate(color => { document.body.style.background = color; }, background);
      return overlay.screenshot({ path: path.join(folder, name + ".png"), omitBackground: true });
    }
    const geometry = () => overlay.evaluate(() => {
      const rect = selector => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return { x, y, width, height };
      };
      return { window: [innerWidth, innerHeight], glass: rect("#lyric-glass"), lines: rect("#lines"), track: rect("#track"),
        primary: rect("#primary"), secondary: rect("#secondary"), controls: rect("#controls"),
        size: parseFloat(getComputedStyle(document.querySelector("#primary")).fontSize) };
    });
    async function checkFit(fontSize, hover) {
      const { window, size, glass, primary, secondary, controls } = await geometry();
      // Windows can round the fixed 700x128 DIP bounds up when the
      // monitor and Chromium scales differ. Check the art against 700x128.
      assert.ok(window[0] >= 700 && window[0] <= 703 && window[1] >= 128 && window[1] <= 131);
      assert.equal(size, fontSize);
      assert.ok(glass.x > 0 && glass.x + glass.width < 700 && glass.y > 0 && glass.y + glass.height < 128);
      assert.ok(primary.x > glass.x && primary.x + primary.width < glass.x + glass.width);
      assert.ok(primary.y > glass.y && primary.y + primary.height < glass.y + glass.height);
      if (hover) {
        assert.equal(secondary.height, 0);
        assert.ok(controls.y > glass.y + glass.height && controls.y + controls.height < 128);
      } else {
        assert.equal(controls.height, 0);
        assert.ok(secondary.y > primary.y + primary.height && secondary.y + secondary.height < glass.y + glass.height);
      }
      const name = (hover ? "hover-" : "locked-") + size;
      await checkAlpha(name);
      await screenshot((hover ? "hover-dark-" : "dark-") + size, "#0a0e19");
      await screenshot((hover ? "hover-light-" : "light-") + size, "white");
    }
    async function checkAlpha(name) {
      const png = await screenshot(name);
      const alpha = await app.evaluate(({ nativeImage }, data) => {
        const image = nativeImage.createFromDataURL(data);
        const { width, height } = image.getSize();
        const pixels = image.toBitmap();
        let border = 0, translucent = 0;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const a = pixels[(y * width + x) * 4 + 3];
          if (!x || !y || x === width - 1 || y === height - 1) border = Math.max(border, a);
          if (a > 80 && a < 240) translucent++;
        }
        return { border, translucent };
      }, "data:image/png;base64," + png.toString("base64"));
      const { glass } = await geometry();
      console.log(name, glass.width.toFixed(1), "x", glass.height.toFixed(1), alpha);
      assert.ok(alpha.translucent > 1000 && alpha.border === 0, name);
    }
    async function seekChange(fraction) {
      return overlay.evaluate(fraction => {
        for (const effect of window.effects) {
          const { duration } = effect.effect.getTiming();
          if (duration < 260 || duration > 340) throw Error("Unexpected line-change duration: " + duration);
          effect.currentTime = fraction * duration;
        }
        const style = getComputedStyle(document.querySelector("#lines"));
        return {
          y: new DOMMatrix(style.transform).m42, opacity: Number(style.opacity), filter: style.filter,
          rim: getComputedStyle(document.querySelector("#lyric-glass"), "::after").backgroundColor,
        };
      }, fraction);
    }
    async function checkMorph(fontSize, hover) {
      const name = (hover ? "hover-" : "locked-") + fontSize;
      const before = await geometry();
      await send({ playing: true, fontSize, words: undefined, text: text.repeat(4) }, true);
      const start = await seekChange(0);
      assert.ok(Math.abs((await geometry()).glass.width - before.glass.width) < .1, name);
      const entering = await seekChange(.32);
      const pressed = await geometry();
      assert.ok(pressed.glass.width > pressed.lines.width + 2 && pressed.glass.height < before.glass.height * .92, name);
      assert.ok(start.y > entering.y && entering.y > 2 && entering.opacity > .5 && entering.opacity < .95, name);
      assert.match(entering.filter, /blur\(/);
      assert.notEqual(entering.rim, start.rim);
      await checkAlpha("squish-" + name);
      const rising = await seekChange(.61);
      const rebound = await geometry();
      assert.ok(rebound.glass.width < rebound.lines.width - 2 && rebound.glass.height > before.glass.height + 1, name);
      assert.ok(rising.y < 0 && rising.opacity > .98, name);
      for (const { glass, primary, secondary } of [pressed, rebound]) {
        const last = hover ? primary : secondary;
        assert.ok(primary.y > glass.y && last.y + last.height < glass.y + glass.height, name + " text inside rim");
      }
      if (hover) assert.ok(rebound.glass.y + rebound.glass.height < rebound.controls.y, name);
      await checkAlpha("rebound-" + name);
      await send({ fontSize });
      assert.equal(await overlay.evaluate(() => document.getAnimations().length), 0, "pause interrupts the spring");
    }

    for (const fontSize of [18, 28, 48]) {
      await setLocked(true);
      await send({ fontSize });
      await delay(150);
      const sung = await overlay.locator("#primary .ink").evaluateAll(spans =>
        spans.map(span => parseFloat(span.style.getPropertyValue("--progress"))));
      assert.deepEqual(sung, [100, 100, 100, 100, 40, 0, 0, 0, 0, 0, 0]);
      await checkFit(fontSize, false);
      await checkMorph(fontSize, false);
      await setLocked(false);
      await overlay.mouse.move(289, 99);
      await overlay.waitForFunction(() => getComputedStyle(document.querySelector("#controls")).opacity === "1", null, { polling: 30 });
      await delay(220);
      await checkFit(fontSize, true);
      await checkMorph(fontSize, true);
    }
    const click = action => overlay.locator('[data-action="' + action + '"]').evaluate(button => button.click());
    await click("font-up");
    assert.deepEqual(await player.evaluate(() => window.commands), []);
    await overlay.mouse.move(220, 96);
    await overlay.mouse.down();
    assert.ok(await overlay.locator("body.dragging").count());
    await overlay.mouse.up();
    assert.equal(await overlay.locator("body.dragging").count(), 0);
    await send({});
    await overlay.locator('[data-action="font-up"]').click();
    await overlay.locator("#font-size-readout[data-visible]").waitFor();
    assert.equal(await overlay.locator("#font-size-readout").textContent(), "30px");
    await delay(300);
    await screenshot("readout", "#10131f");
    await click("font-down");
    for (const action of ["previous", "play-pause", "next", "lock"]) await click(action);
    await overlay.locator("body.locked").waitFor();
    assert.deepEqual(await player.evaluate(() => window.commands), ["font-up", "font-down", "previous", "play-pause", "next"]);
    assert.equal(await overlay.locator("#font-size-readout[data-visible]").count(), 0);
    await click("close");
    assert.deepEqual(await player.evaluate(() => window.glassnote.desktopLyrics.state()), { locked: true, open: true });

    const activity = () => overlay.evaluate(() => ({
      frames: window.rafCount, animations: document.getAnimations().length,
      progress: [...document.querySelectorAll(".ink")].map(span => span.style.getPropertyValue("--progress")),
    }));
    async function idle(name) {
      const before = await activity();
      await delay(220);
      const after = await activity();
      assert.deepEqual(after, before, name);
      assert.equal(after.animations, 0, name);
      console.log(name, "RAF", after.frames - before.frames, "animations", after.animations);
    }
    assert.equal(await overlay.locator("#caustic").count(), 0);
    await send({ playing: true });
    const before = await activity();
    await delay(180);
    const singing = await activity();
    assert.ok(singing.frames > before.frames, "locked progress");
    assert.notDeepEqual(singing.progress, before.progress);
    assert.equal(singing.animations, 0, "starting playback on the same line");

    // Mask just the text and compare the entire glass, including both rims.
    await overlay.locator("#lines").evaluate(node => { node.style.visibility = "hidden"; });
    await send({ playing: true, position: 1, progress: .1 });
    const early = await screenshot("glass-early");
    await send({ playing: true, position: 8, progress: .8 });
    assert.ok(early.equals(await screenshot("glass-late")), "only the text changes with karaoke progress");
    await overlay.locator("#lines").evaluate(node => { node.style.visibility = ""; });
    await send({ playing: true, words: [{ text, start: 0, duration: 10 }] });
    assert.equal((await activity()).animations, 0, "word regrouping");
    await send({ playing: true, words: undefined, secondary: "同一句的译文" });
    assert.equal((await activity()).animations, 0, "translation and timing mode change");

    const plain = { words: undefined, text: "月光", secondary: "" };
    await send({ ...plain, playing: true }, true);
    await seekChange(.32);
    const midway = await geometry();
    await send({ ...plain, playing: true, progress: .45 });
    assert.ok(await overlay.evaluate(() => window.effects.length > 0 &&
      window.effects.every(effect => effect.playState === "paused")), "progress must keep the same entrance");
    await send({ playing: true }, true);
    assert.ok(Math.abs((await geometry()).glass.width - midway.glass.width) < .1, "rapid cut preserves current width");
    assert.equal((await activity()).animations, 3, "only the latest spring, rim and text are active");
    await send({ playing: false });
    await idle("paused");
    await send({ ...plain, playing: true });
    await send({ playing: true, reduceMotion: true });
    await idle("reduced");
    await send({ ...plain, playing: true });
    await overlay.emulateMedia({ reducedMotion: "reduce" });
    await delay(80);
    await idle("system reduced mid-change");
    await send({ playing: true });
    await idle("system reduced");
    await overlay.emulateMedia({ reducedMotion: "no-preference" });
    await send({ ...plain, playing: true });
    assert.ok((await activity()).animations > 0);
    // Playwright keeps Chromium foregrounded. Deliver visibilitychange with
    // RAF still available, so compositor throttling cannot mask a leak.
    await overlay.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await idle("visibilitychange");
    await send({ playing: true });
    assert.ok((await geometry()).glass.width > 300);
    await idle("hidden");
    await overlay.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await send({ playing: true, position: -1 });
    await idle("word gap");
    await send({ playing: true, position: 10, progress: 1 });
    await idle("finished");
    await send({ playing: true, duration: 0 });
    await idle("no duration");
    await send({ playing: true });
    await delay(550);
    await idle("stalled");
    await send({ playing: true });
    await idle("repeated timestamp");
    await send({ ...plain, playing: true });
    await send({ ...plain, playing: true });
    await idle("stalled mid-change");

    await send({ text: "夕焼けを四つの音に折りたたむ", secondary: "把晚霞折成四个音符", words: undefined });
    await delay(100);
    await screenshot("bilingual");
    await screenshot("bilingual-dark", "#111321");
    await screenshot("bilingual-light", "white");
    await screenshot("bilingual-wallpaper", wallpaper);

    await send({ ...plain, fontSize: 32, text: "夜の向こうへ", progress: .94 });
    const frames = [await screenshot("line-change-before", wallpaper)];
    await send({ playing: true, fontSize: 32, position: .25, progress: .025 }, true);
    await seekChange(.32);
    frames.push(await screenshot("line-change-mid", wallpaper));
    await overlay.evaluate(() => window.effects.forEach(effect => effect.play()));
    await delay(500);
    await idle("settled line");
    frames.push(await screenshot("line-change-after", wallpaper));
    const strip = await app.evaluate(({ nativeImage }, frames) => {
      const images = frames.map(data => nativeImage.createFromDataURL(data));
      const { width, height } = images[0].getSize();
      return nativeImage.createFromBitmap(Buffer.concat(images.map(image => image.toBitmap())),
        { width, height: height * images.length }).toPNG().toString("base64");
    }, frames.map(png => "data:image/png;base64," + png.toString("base64")));
    await fs.writeFile(path.join(folder, "line-change-sequence.png"), Buffer.from(strip, "base64"));

    await send(plain);
    await delay(80);
    const short = await geometry();
    await send({ ...plain, playing: true, text: "星空" }, true);
    await seekChange(.32);
    const equalLength = await geometry();
    assert.ok(Math.abs(equalLength.lines.width - short.lines.width) < .1 &&
      equalLength.glass.width > short.glass.width + 2, "equal-width lines still pulse");
    await send({ ...plain, secondary: sample.secondary });
    await delay(80);
    const translated = await geometry();
    assert.ok(translated.glass.width > short.glass.width && translated.glass.height > short.glass.height);
    await send({ ...plain, text: text.repeat(5), playing: true, progress: .5 });
    await delay(100);
    assert.ok(await overlay.evaluate(() => document.getAnimations().length > 0), "long line entrance");
    await delay(500);
    const long = await geometry();
    assert.ok(long.glass.width < 700 && long.primary.width > long.track.width && long.primary.x < 0);
    await send({ ...plain, text: text.repeat(5), progress: 1 });
    const end = await geometry();
    assert.ok(Math.abs(end.primary.x + end.primary.width - end.track.x - end.track.width) < 1);
    await send({ theme: "follow", text: "甲！乙", words: [
      { text: "甲", start: 0, duration: 1 }, { text: "！", start: 1, duration: 0 },
      { text: "乙", start: 1, duration: 1 },
    ] });
    assert.equal(await overlay.locator("#primary").textContent(), "甲！乙");
    assert.equal(await overlay.locator("body").getAttribute("data-theme"), "dark");
    const pearl = { theme: "light", fontSize: 32 };
    await send(pearl);
    assert.equal(await overlay.locator("body").getAttribute("data-theme"), "light");
    await idle("pearl paused");
    await checkAlpha("pearl-light");
    await screenshot("pearl-light-wallpaper", wallpaper);
    await screenshot("pearl-light-dark", "#0a0e19");
    const longTranslation = { ...pearl, secondary: sample.secondary.repeat(8) };
    const shift = () => overlay.evaluate(() => {
      const view = document.querySelector("#secondary").getBoundingClientRect();
      const text = document.querySelector("#translation").getBoundingClientRect();
      return { offset: view.x - text.x, overflow: text.width - view.width };
    });
    for (const progress of [0, .5, 1]) {
      await send({ ...longTranslation, progress });
      await delay(60);
      const { offset, overflow } = await shift();
      assert.ok(overflow > 100 && Math.abs(offset - overflow * progress) < 1);
    }
    await idle("pearl long translation");
    await send({ ...longTranslation, playing: true, reduceMotion: true });
    await idle("pearl reduced");
    assert.equal((await shift()).offset, 0);
    await send({ ...longTranslation, fontSize: 48 });
    await checkAlpha("pearl-light-max");
    await send(pearl);
    await setLocked(false);
    await overlay.mouse.move(290, 99);
    await delay(100);
    assert.equal(await overlay.locator("#controls").evaluate(el => getComputedStyle(el).opacity), "1");
    await idle("pearl hover");
    await checkAlpha("pearl-light-toolbar");
    await screenshot("pearl-light-hover", wallpaper);
    await click("close");
    await player.waitForFunction(async () => !(await window.glassnote.desktopLyrics.state()).open);
    assert.deepEqual(errors, []);
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
