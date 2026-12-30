const { _electron: electron } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const { checkFullscreen } = require("./window-geometry.cjs");
async function main() {
  const root = path.resolve(__dirname, "..");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-ui-"));
  const resultsRoot = path.join(root, "test-results");
  const runId =
    "ui-smoke-" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    process.pid +
    "-" +
    randomUUID().slice(0, 8);
  const output = path.join(resultsRoot, runId);
  await fs.mkdir(output, { recursive: true });
  console.log("UI_RUN " + JSON.stringify({ runId, output }));
  await fs.writeFile(
    path.join(profile, "state.json"),
    JSON.stringify({
      preferences: {
        theme: "dark",
        volume: 0,
        quality: "standard",
        closeToTray: false,
      },
    }),
  );
  await fs.writeFile(
    path.join(profile, "window.json"),
    JSON.stringify({ width: 1280, height: 820 }),
  );
  let app;
  let video;
  const errors = [];
  try {
    app = await electron.launch({
      args: [root],
      cwd: root,
      env: { ...process.env, NODE_ENV: "test", GLASSNOTE_TEST_USER_DATA: profile },
      recordVideo: { dir: output, size: { width: 1280, height: 820 } },
    });
    const page = await app.firstWindow({ timeout: 30000 });
    video = page.video();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.Audio = new Proxy(NativeAudio, {
        construct(target, args, newTarget) {
          const audio = Reflect.construct(target, args, newTarget);
          window.__testAudio = audio;
          return audio;
        },
      });
    });
    await page.reload();
    let stepIndex = 0;
    const screenshot = async (name) => {
      const images = await page.evaluate(async () => {
        await document.fonts.ready;
        const animations = document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
        for (const animation of animations) {
          try {
            animation.finish();
          } catch {}
        }
        const images = [...document.images].filter((img) => {
          const r = img.getBoundingClientRect();
          return (
            r.bottom > 0 && r.top < innerHeight && r.width > 0 && r.height > 0
          );
        });
        await Promise.race([
          Promise.allSettled(images.map((img) => img.decode())),
          new Promise((resolve) => setTimeout(resolve, 20000)),
        ]);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return images.map((img) => ({
          source: img.currentSrc || img.src,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
        }));
      });
      await fs.appendFile(
        path.join(output, "image-status.jsonl"),
        JSON.stringify({ name, capturedAt: new Date().toISOString(), images }) + "\n",
      );
      await page.screenshot({
        path: path.join(output, name),
        scale: "css",
        animations: "disabled",
      });
      const step = {
        runId,
        index: ++stepIndex,
        name,
        screenshot: name,
        capturedAt: new Date().toISOString(),
      };
      await fs.appendFile(
        path.join(output, "steps.jsonl"),
        JSON.stringify(step) + "\n",
      );
      if (process.env.GLASSNOTE_SHOW_TEST_STEPS === "1") {
        // Hold the real desktop app at each verified screen while the caller
        // reviews that screenshot. Each run owns its checkpoint so an old
        // marker or a parallel run cannot pause this run unexpectedly.
        const checkpoint = path.join(output, "ui-checkpoint.json");
        const checkpointData = {
          ...step,
          screenshotPath: path.join(output, name),
          checkpointPath: checkpoint,
          status: "waiting-for-review",
        };
        await fs.writeFile(checkpoint, JSON.stringify(checkpointData, null, 2));
        console.log("UI_CHECKPOINT " + JSON.stringify(checkpointData));
        const deadline = Date.now() + 180000;
        let resumed = false;
        while (Date.now() < deadline) {
          try {
            await fs.access(checkpoint);
          } catch {
            resumed = true;
            break;
          }
          await page.waitForTimeout(150);
        }
        const checkpointResult = {
          ...step,
          status: resumed ? "reviewed-and-continued" : "review-timeout",
          resumedAt: new Date().toISOString(),
        };
        await fs.appendFile(
          path.join(output, "steps.jsonl"),
          JSON.stringify(checkpointResult) + "\n",
        );
        if (!resumed) await fs.rm(checkpoint, { force: true });
      }
    };
    await page.getByRole("heading", { name: "首页", exact: true }).waitFor();
    await page.locator(".media-card").first().waitFor({ timeout: 30000 });
    await page.locator(".media-card img").first().waitFor();
    await screenshot("home-dark.png");
    assert.ok(await page.locator(".sidebar").boundingBox());
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    assert.equal(overflow, false);
    await page
      .getByRole("button", { name: "搜索", exact: true })
      .first()
      .click();
    await page.getByRole("textbox", { name: "搜索网易云音乐" }).fill("陈奕迅");
    await page
      .locator(".search-form")
      .getByRole("button", { name: "搜索", exact: true })
      .click();
    await page.locator(".track-row").first().waitFor({ timeout: 30000 });
    assert.ok((await page.locator(".track-row").count()) > 0);
    await screenshot("search-dark.png");
    await page.locator(".nav-item").filter({ hasText: "首页" }).first().click();
    await page.locator(".media-card").first().click();
    await page.locator(".detail-hero").waitFor({ timeout: 30000 });
    await screenshot("playlist-dark.png");
    await page
      .getByRole("button", { name: "设置", exact: true })
      .last()
      .click();
    await page.getByRole("button", { name: "浅色", exact: true }).click();
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();
    await page.locator(".nav-item").filter({ hasText: "首页" }).first().click();
    await page.locator(".media-card").first().waitFor({ timeout: 30000 });
    await screenshot("home-light.png");
    await page
      .getByRole("button", { name: "设置", exact: true })
      .last()
      .click();
    await page.getByRole("button", { name: "深色", exact: true }).click();
    await screenshot("settings.png");
    const typeSizes = async () =>
      page.evaluate(() => {
        const selectors = [
          ".titlebar-brand",
          ".sidebar .nav-item",
          ".settings-content > h3",
          ".settings-intro",
          ".font-scale-copy strong",
        ];
        return Object.fromEntries(
          selectors.map((selector) => [
            selector,
            parseFloat(getComputedStyle(document.querySelector(selector)).fontSize),
          ]),
        );
      });
    const baselineType = await typeSizes();
    const fontSlider = page.getByRole("slider", { name: "全局字体大小" });
    await fontSlider.focus();
    await fontSlider.press("End");
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130");
    assert.equal(await fontSlider.inputValue(), "130");
    assert.equal(await page.locator(".font-scale-value").textContent(), "130%");
    const enlargedType = await typeSizes();
    for (const [selector, baseline] of Object.entries(baselineType)) {
      assert.ok(
        Math.abs(enlargedType[selector] - baseline * 1.3) < 0.05,
        `${selector} must scale from ${baseline}px to ${baseline * 1.3}px, got ${enlargedType[selector]}px`,
      );
    }
    await screenshot("settings-font-130.png");
    await page.waitForFunction(async () =>
      (await window.glassnote.loadState()).preferences?.fontScale === 130,
    );
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();
    await page.locator(".nav-item").filter({ hasText: "首页" }).first().click();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(980, 640);
    });
    await screenshot("home-font-130-small.png");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "130");
    await page.getByRole("heading", { name: "首页", exact: true }).waitFor();
    assert.ok(
      Math.abs(await page.locator("h1").evaluate((el) => parseFloat(getComputedStyle(el).fontSize)) - 57.2) < 0.05,
      "130% font preference must survive a renderer reload",
    );
    await page.getByRole("button", { name: "设置", exact: true }).last().click();
    await screenshot("settings-font-130-small-reloaded.png");
    await page.getByRole("button", { name: "重置", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === "100");
    assert.deepEqual(await typeSizes(), baselineType);
    await page.waitForFunction(async () =>
      (await window.glassnote.loadState()).preferences?.fontScale === 100,
    );
    await screenshot("settings-font-reset.png");
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1280, 820);
    });
    await page
      .getByRole("button", { name: "搜索", exact: true })
      .first()
      .click();
    await page.getByRole("textbox", { name: "搜索网易云音乐" }).fill("陈奕迅");
    await page
      .locator(".search-form")
      .getByRole("button", { name: "搜索", exact: true })
      .click();
    await page.locator(".track-row").first().waitFor({ timeout: 30000 });
    const search = await page.evaluate(() =>
      window.glassnote.api("search", { keywords: "陈奕迅", type: "songs", limit: 50 }),
    );
    const names = await page.locator(".track-name").allTextContents();
    console.log(JSON.stringify({ searchResults: names.slice(0, 15) }));
    // Choose a live source with usable lyrics, then exercise the actual UI and
    // HTMLAudioElement. Preflight only diagnoses availability; it never supplies
    // a fixture URL or replaces the player's own stream request.
    const rows = page.locator(".track-row");
    const playbackAttempts = [];
    let playbackTrack;
    let seekLyricIndex = 4;
    let played = false;
    for (let i = 0; i < Math.min(await rows.count(), 15); i++) {
      const name = await rows.nth(i).locator(".track-name").textContent();
      const artist = await rows.nth(i).locator(".track-artist").textContent();
      const track = search.tracks.find((t) => t.name === name && t.artist === artist);
      const attempt = { index: i, name, artist, id: track?.id };
      try {
        assert.ok(track, "UI result must match live metadata");
        const preflight = await page.evaluate(async (id) => {
          const [stream, lyrics] = await Promise.all([
            window.glassnote.api("stream", { id, quality: "standard" }),
            window.glassnote.api("lyrics", { id }),
          ]);
          const start = stream.startOffset || 0;
          const end = stream.trial ? start + stream.duration : Infinity;
          const eligible = lyrics
            .map((line, index) => ({ ...line, index }))
            .filter((line) => line.time > start + 1 && line.time < end - 4);
          return {
            trial: !!stream.trial,
            sourceHost: new URL(stream.url).host,
            seekIndex: eligible[Math.min(3, eligible.length - 1)]?.index,
            lyricCount: lyrics.length,
          };
        }, track.id);
        Object.assign(attempt, preflight);
        assert.ok(Number.isInteger(preflight.seekIndex), "Source must contain a seekable lyric inside the playable interval");
        const previousSource = await page.evaluate(() => window.__testAudio?.currentSrc || "");
        await rows.nth(i).locator(".row-number").click();
        await page.waitForFunction(
          (previous) => {
            const audio = window.__testAudio;
            return (
              audio && !audio.paused && !audio.error && audio.currentTime > 0.1 &&
              audio.readyState >= 3 && audio.currentSrc !== previous
            );
          },
          previousSource,
          { timeout: 15000 },
        );
        const firstTime = await page.evaluate(() => window.__testAudio.currentTime);
        await page.waitForTimeout(300);
        assert.ok(
          await page.evaluate((first) => window.__testAudio.currentTime > first, firstTime),
          "The native media clock must advance during playback",
        );
        attempt.status = "playing";
        playbackAttempts.push(attempt);
        playbackTrack = track;
        seekLyricIndex = preflight.seekIndex;
        played = true;
        break;
      } catch (error) {
        attempt.status = "unavailable";
        attempt.error = error.message;
        attempt.media = await page.evaluate(() => {
          const audio = window.__testAudio;
          return {
            toast: document.querySelector(".toast")?.textContent,
            paused: audio?.paused,
            currentTime: audio?.currentTime,
            readyState: audio?.readyState,
            networkState: audio?.networkState,
            error: audio?.error ? { code: audio.error.code, message: audio.error.message } : null,
            sourceHost: audio?.currentSrc ? new URL(audio.currentSrc).host : null,
          };
        });
        playbackAttempts.push(attempt);
        console.log("PLAYBACK_CANDIDATE " + JSON.stringify(attempt));
      }
    }
    await fs.writeFile(path.join(output, "playback-attempts.json"), JSON.stringify(playbackAttempts, null, 2));
    assert.equal(
      played,
      true,
      "At least one live official source must play through the UI; see playback-attempts.json",
    );
    await page.locator(".bottom-metadata").click();
    await page.getByTestId("immersive-player").waitFor();
    await page
      .locator(".immersive-player .lyric-line")
      .first()
      .waitFor({ timeout: 30000 });
    await page.locator(".immersive-player .lyric-line").nth(seekLyricIndex).click();
    await page.waitForFunction(
      () => {
        const lyric = document
          .querySelector(".immersive-player .lyric-line.focused")
          ?.getBoundingClientRect();
        const cover = document
          .querySelector(".big-artwork-space")
          ?.getBoundingClientRect();
        const audio = window.__testAudio;
        return (
          lyric &&
          cover &&
          audio &&
          !audio.paused &&
          !audio.seeking &&
          audio.readyState >= 3 &&
          Math.abs(
            lyric.top + lyric.height / 2 - cover.top - cover.height / 2,
          ) < 8
        );
      },
      undefined,
      { timeout: 20000 },
    );
    await screenshot("player-dark.png");
    // Real playback and lyric seeking are already verified above. Keep that
    // source paused while recording layout interactions so a 30-second preview
    // cannot expire and move the queue into a different song mid-check.
    await page.locator(".immersive-player .play-toggle").click();
    await page.waitForFunction(() => window.__testAudio.paused);
    await screenshot("player-paused.png");
    await page.waitForFunction(() => document.querySelector('.mode-switch')?.dataset.webglState === 'ready');
    const modeLeft = await page.getByRole("button", { name: "沉浸歌词", exact: true }).boundingBox();
    const modeRight = await page.getByRole("button", { name: "沉浸队列", exact: true }).boundingBox();
    await page.mouse.move(modeLeft.x + modeLeft.width / 2, modeLeft.y + modeLeft.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(180);
    await screenshot("glass-mode-pressed.png");
    await page.mouse.move(modeRight.x + modeRight.width / 2, modeRight.y + modeRight.height / 2, { steps: 24 });
    await page.waitForTimeout(200);
    await screenshot("glass-mode-drag.png");
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('.mode-switch')?.dataset.mode === 'queue');
    await page.waitForTimeout(700);
    await screenshot("glass-mode-released.png");
    await page.getByRole("button", { name: "沉浸歌词", exact: true }).click();
    await page.waitForTimeout(700);
    const metadataSizes = async () => page.evaluate(() => ({
      title: parseFloat(getComputedStyle(document.querySelector(".immersive-metadata h2")).fontSize),
      artist: parseFloat(getComputedStyle(document.querySelector(".immersive-metadata p")).fontSize),
      width: innerWidth,
    }));
    const windowedMetadata = await metadataSizes();
    const titlebarBottom = () => page.locator(".titlebar").evaluate(el => el.getBoundingClientRect().bottom);
    const assertPlayerGeometry = async () => {
      const geometry = await page.evaluate(() => {
        const root = document.querySelector(".immersive-player");
        const chrome = document
          .querySelector(".immersive-chrome")
          .getBoundingClientRect();
        const cover = document
          .querySelector(".big-artwork")
          .getBoundingClientRect();
        const footer = document
          .querySelector(".immersive-footer")
          .getBoundingClientRect();
        return {
          x: root.scrollLeft,
          y: root.scrollTop,
          chromeX: chrome.x,
          coverX: cover.x,
          coverRight: cover.right,
          coverY: cover.y,
          footerBottom: footer.bottom,
          w: innerWidth,
          h: innerHeight,
        };
      });
      assert.equal(
        geometry.x,
        0,
        "lyric focus must not scroll the whole player horizontally",
      );
      assert.equal(
        geometry.y,
        0,
        "lyric focus must not scroll the whole player vertically",
      );
      assert.equal(geometry.chromeX, 0);
      assert.ok(
        geometry.coverX > 0 &&
          geometry.coverRight <= geometry.w &&
          geometry.coverY >= await titlebarBottom(),
      );
      assert.ok(geometry.footerBottom <= geometry.h);
    };
    await assertPlayerGeometry();
    await page.locator(".immersive-chrome").getByRole("button", { name: "进入全屏", exact: true }).click();
    await page.locator(".app-shell.is-fullscreen").waitFor();
    await checkFullscreen(app, page, true);
    assert.equal(await page.locator(".titlebar").isVisible(), false);
    assert.equal(await page.getByTestId("immersive-player").evaluate((el) => el.getBoundingClientRect().top), 0);
    assert.equal(await page.locator(".immersive-chrome").evaluate(el => el.getBoundingClientRect().top), 0);
    const fullscreenMetadata = await metadataSizes();
    if (fullscreenMetadata.width > windowedMetadata.width + 80) {
      assert.ok(fullscreenMetadata.title > windowedMetadata.title, "A wider native fullscreen must enlarge the song title");
      assert.ok(fullscreenMetadata.artist > windowedMetadata.artist, "A wider native fullscreen must enlarge the artist");
    }
    await screenshot("player-fullscreen.png");
    await page.locator(".immersive-chrome").getByRole("button", { name: "退出全屏", exact: true }).click();
    await page.locator(".app-shell.is-fullscreen").waitFor({ state: "hidden" });
    await checkFullscreen(app, page, false);
    assert.equal(await page.locator(".titlebar").isVisible(), true);
    // The backdrop extends behind the titlebar. Only the controls are inset.
    assert.equal(await page.getByTestId("immersive-player").evaluate(el => el.getBoundingClientRect().top), 0);
    assert.equal(await page.locator(".immersive-chrome").evaluate(el => el.getBoundingClientRect().top), await titlebarBottom());
    await screenshot("player-fullscreen-exit.png");
    await assertPlayerGeometry();
    await page.getByRole("button", { name: "沉浸队列", exact: true }).click();
    await screenshot("player-queue.png");
    await page.getByRole("button", { name: "收起播放器", exact: true }).click();
    await page
      .locator(".bottom-player")
      .getByRole("button", { name: "播放队列", exact: true })
      .click();
    await screenshot("queue-sidebar.png");
    if (await page.evaluate(() => !window.__testAudio.paused))
      await page.locator(".bottom-player .play-toggle").click();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(980, 640);
    });
    await screenshot("small-window.png");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      ),
      false,
    );
    await page.locator(".bottom-metadata").click();
    await page.locator(".immersive-player .lyric-line.focused").waitFor();
    await screenshot("player-small.png");
    await assertPlayerGeometry();
    await page.keyboard.press("Escape");
    await page.locator(".immersive-player").waitFor({ state: "hidden" });
    await page.evaluate(() => window.glassnote.window("mini"));
    await page.locator(".mini-window").waitFor();
    await screenshot("mini-player.png");
    await page.evaluate(() => window.glassnote.window("mini"));
    await page.locator(".mini-window").waitFor({ state: "detached" });
    await page.locator(".bottom-metadata").click();
    const artistLink = page.locator(".immersive-metadata button.artist-name").first();
    const artistName = await artistLink.innerText();
    await artistLink.click();
    await page.locator('main[data-page="artist"] .detail-hero').getByRole("heading", {name:artistName, exact:true}).waitFor();
    await page.locator(".immersive-player").waitFor({ state: "detached" });
    await screenshot("artist-page.png");
    assert.deepEqual(errors, []);
    const report = {
          ui: "passed",
          screenshots: output,
          home: "live",
          search: "live",
          playlist: "live",
          artistPage: artistName,
          playback: "real audio at volume 0",
          playbackTrack,
          playbackAttempts,
          typography: { baselineType, enlargedType, persistedAt130: true, resetAt100: true },
          nativeFullscreen: "enter and exit passed",
          glassInteractions: "real WebGL2, pointer press, captured drag and release",
          immersiveMetadata: { windowedMetadata, fullscreenMetadata },
          themes: "passed",
          windowSizes: "passed",
          errors,
          video: "ui-walkthrough.webm",
        };
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (app) await app.close();
    if (video) await video.saveAs(path.join(output, "ui-walkthrough.webm"));
    await fs.rm(profile, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
