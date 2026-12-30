"use strict";
// Time the same UI milestones on fresh, isolated profiles, with no account.
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { verifyStandalone } = require("./windows-package.cjs");
const { version } = require("../package.json");

async function measure() {
  const release = path.resolve(__dirname, "../release");
  const targets = process.argv.slice(2).map(file => path.resolve(file));
  if (!targets.length) targets.push(
    path.join(release, "GlassNote-Windows-" + version + "-portable.exe"),
    path.join(release, "win-unpacked", "GlassNote.exe"),
  );
  for (const exe of targets) {
    await fs.access(exe);
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), "glassnote-startup-"));
    try {
      await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({
        preferences: { fontScale: 85, volume: 0, materialTheme: "liquid", closeToTray: false, reduceMotion: false },
      }));
      await verifyStandalone(exe, profile);
    } finally {
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    }
  }
}
measure().catch(error => { console.error(error); process.exitCode = 1; });
