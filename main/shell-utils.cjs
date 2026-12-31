"use strict";
const path = require("node:path");
const crypto = require("node:crypto");
const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".flac",
  ".ogg",
  ".wav",
  ".m4a",
  ".aac",
  ".opus",
  ".aiff",
  ".aif",
]);
const API_ACTIONS = new Set([
  "home",
  "discover",
  "search",
  "playlist",
  "album",
  "artist",
  "lyrics",
  "stream",
  "clearStreams",
  "cancelPreloads",
  "profile",
  "library",
  "daily",
  "fm",
  "like",
  "likes",
  "songs",
]);
const MAX_TRACKS = 5000;
const TRACK_LISTS = ["queue", "liked", "recent", "local"];
const AUDIO_URL = "glassnote-local://audio/";
const text = (value, length = 1000) =>
  typeof value === "string" ? value.slice(0, length) : "";
const finite = (value, fallback = 0) =>
  Number.isFinite(value) ? value : fallback;
const id = (value) =>
  typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : text(value, 200);

function isAudioPath(filePath) {
  return (
    typeof filePath === "string" &&
    path.isAbsolute(filePath) &&
    AUDIO_EXTENSIONS.has(path.extname(filePath).toLowerCase())
  );
}
function localToken(filePath) {
  return crypto
    .createHash("sha256")
    .update(path.resolve(filePath))
    .digest("hex");
}
function localUrl(filePath) {
  return AUDIO_URL + localToken(filePath);
}
function validExternalUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      ["github.com", "music.163.com"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}
function validLoginUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      [
        "163.com",
        "126.com",
        "netease.com",
        "weibo.com",
        "weibo.cn",
        "qq.com",
        "wechat.com",
      ].some(
        (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
      )
    );
  } catch {
    return false;
  }
}
function sanitizeTrack(track, localFiles = new Map(), { pending, fromDisk } = {}) {
  if (
    !track ||
    typeof track !== "object" ||
    !["string", "number"].includes(typeof track.id)
  )
    return null;
  const result = {
    id: id(track.id),
    name: text(track.name, 500) || "未知歌曲",
    artist: text(track.artist, 500),
    album: text(track.album, 500),
    artwork:
      typeof track.artwork === "string" && track.artwork.startsWith("https://")
        ? text(track.artwork, 3000)
        : "",
    duration: Math.max(0, Math.min(24 * 3600, finite(track.duration))),
  };
  for (const key of ["albumId", "artistId", "fee"])
    if (Number.isSafeInteger(track[key])) result[key] = track[key];
  // Keep collaborators paired with their names after the queue is restored.
  if (Array.isArray(track.artists) && track.artists.length > 1) {
    const artists = track.artists.slice(0, 64).map((artist) => {
      const name = text(artist?.name, 500);
      return Number.isSafeInteger(artist?.id) && artist.id > 0 ? { name, id: artist.id } : { name };
    });
    if (artists.every((a) => a.name) && artists.map((a) => a.name).join(" / ") === result.artist)
      result.artists = artists;
  }
  let file = track.localPath;
  // A startup snapshot can contain an opaque playback URL without a path.
  // Resolve it only against files already known to this process.
  if (
    pending && !fromDisk && file == null &&
    typeof track.url === "string" && track.url.startsWith(AUDIO_URL)
  ) {
    const token = track.url.slice(AUDIO_URL.length);
    file = localFiles.get(token) ?? pending.get(token);
  }
  if (isAudioPath(file)) {
    const token = localToken(file);
    if (fromDisk) pending.set(token, file);
    if (localFiles.get(token) === file || pending?.get(token) === file) {
      result.localPath = file;
      result.url = AUDIO_URL + token;
    }
  }
  return result;
}
function sanitizeState(value, localFiles = new Map(), restore) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const state = {};
  let selected = Number.isSafeInteger(value.currentIndex) ? value.currentIndex : -1;
  const queue = Array.isArray(value.queue) ? value.queue : [];
  if (value.currentId != null && String(queue[selected]?.id) !== String(value.currentId))
    selected = queue.findIndex(track => String(track?.id) === String(value.currentId));
  // Keep a contiguous window around a late selection, including duplicate IDs.
  const start = selected >= MAX_TRACKS && selected < queue.length
    ? Math.min(queue.length - MAX_TRACKS, selected - Math.floor(MAX_TRACKS / 2)) : 0;
  for (const key of TRACK_LISTS) {
    if (!Array.isArray(value[key])) continue;
    const offset = key === "queue" ? start : 0;
    const list = [];
    for (let i = offset; i < Math.min(value[key].length, offset + MAX_TRACKS); i++) {
      const track = sanitizeTrack(value[key][i], localFiles, restore);
      if (!track) continue;
      if (key === "queue" && i === selected) state.currentIndex = list.length;
      list.push(track);
    }
    state[key] = list;
  }
  if (["number", "string"].includes(typeof value.currentId))
    state.currentId = id(value.currentId);
  if (Number.isSafeInteger(value.currentIndex) && state.currentIndex === undefined)
    state.currentIndex = -1;
  if (Number.isFinite(value.position))
    state.position = Math.max(0, Math.min(24 * 3600, value.position));
  if (typeof value.shuffle === "boolean") state.shuffle = value.shuffle;
  if (["off", "all", "one"].includes(value.repeat)) state.repeat = value.repeat;
  if (value.preferences && typeof value.preferences === "object") {
    const p = value.preferences;
    state.preferences = {};
    if (["dark", "light", "system"].includes(p.theme))
      state.preferences.theme = p.theme;
    if (["dark", "light", "follow"].includes(p.desktopLyricsTheme))
      state.preferences.desktopLyricsTheme = p.desktopLyricsTheme;
    if (["classic", "hover-liquid", "liquid"].includes(p.materialTheme))
      state.preferences.materialTheme = p.materialTheme;
    if (["clear", "balanced", "frosted"].includes(p.glassPreset))
      state.preferences.glassPreset = p.glassPreset;
    if (Number.isFinite(p.sidebarWidth))
      state.preferences.sidebarWidth = Math.max(184, Math.min(420, Math.round(p.sidebarWidth)));
    if (Number.isFinite(p.fontScale)) {
      const bounded = Math.max(85, Math.min(130, p.fontScale));
      state.preferences.fontScale = 85 + Math.round((bounded - 85) / 5) * 5;
    }
    if (Number.isFinite(p.volume))
      state.preferences.volume = Math.max(0, Math.min(1, p.volume));
    if (["auto", "ethereal", "drum", "majestic", "minimal"].includes(p.lyricStage))
      state.preferences.lyricStage = p.lyricStage;
    if (Number.isFinite(p.desktopLyricsFontSize))
      state.preferences.desktopLyricsFontSize = Math.max(18, Math.min(48, p.desktopLyricsFontSize));
    if (
      [
        "standard",
        "higher",
        "exhigh",
        "lossless",
        "hires",
        "jyeffect",
        "sky",
        "jymaster",
      ].includes(p.quality)
    )
      state.preferences.quality = p.quality;
    for (const key of [
      "lyricGlass",
      "lyricTranslation",
      "lyricRomanization",
      "desktopLyrics",
      "desktopLyricsLocked",
      "reduceMotion",
      "closeToTray",
    ])
      if (typeof p[key] === "boolean") state.preferences[key] = p[key];
  }
  return state;
}

/** Keep the private disk snapshot separate from the files authorized for playback. */
function restoreState(raw, { localFiles, stat, write, writePosition, checkpoint }) {
  const pending = new Map();
  const checking = new Map();
  let state = sanitizeState(raw, localFiles, { pending, fromDisk: true });
  let snapshotId = text(raw?.snapshotId, 64);
  if (checkpoint?.snapshotId === snapshotId && Number.isFinite(checkpoint.position) &&
      checkpoint.currentId != null && checkpoint.currentId === state.queue?.[state.currentIndex]?.id)
    state.position = sanitizeState({ position: checkpoint.position }).position;

  // Playback can overtake the background scan. Both paths check the file type,
  // including on subsequent range requests if the file has since changed.
  async function checkFile(token, file) {
    try {
      const info = await stat(file);
      if (!info.isFile()) return null;
      localFiles.set(token, file);
      return { file, stat: info };
    } catch {
      return null;
    }
  }

  function statAudio(token) {
    const file = localFiles.get(token) ?? pending.get(token);
    if (!file) return null;
    if (!checking.has(token)) {
      const check = checkFile(token, file).finally(() => {
        pending.delete(token);
        checking.delete(token);
      });
      checking.set(token, check);
    }
    return checking.get(token);
  }

  let restoration;
  function restoreRemaining() {
    if (restoration) return restoration;
    // A slow disk or network path shouldn't hold up the other seven slots.
    // Share the same scan between ready-to-show and the renderer's next read.
    const current = state.queue?.[state.currentIndex];
    const first = current?.localPath && current.url.slice(AUDIO_URL.length);
    function* orderedTokens() {
      if (first && pending.has(first)) yield first;
      for (const token of pending.keys()) if (token !== first) yield token;
    }
    const tokens = orderedTokens();
    async function worker() {
      for (const token of tokens) await statAudio(token);
    }
    restoration = Promise.all(Array.from({ length: Math.min(8, pending.size) }, worker));
    return restoration;
  }

  function load() {
    const snapshot = { ...state };
    if (pending.size) snapshot.localRestorePending = true;
    for (const key of TRACK_LISTS) {
      if (!state[key]) continue;
      snapshot[key] = state[key].map((track) => {
        if (!track.localPath) return track;
        const token = track.url.slice(AUDIO_URL.length);
        if (localFiles.get(token) === track.localPath) return track;
        const { localPath, url, ...metadata } = track;
        // Older renderers load just once. Give them an opaque URL so they can
        // still play a pending track via statAudio, never the unchecked path.
        if (pending.get(token) === localPath) metadata.url = url;
        return metadata;
      });
    }
    return snapshot;
  }

  function save(input) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("Invalid saved state");
    let local = input.local;
    if (Array.isArray(local) && state.local && (pending.size || input.localRestorePending === true)) {
      // Missing entries in a partial startup snapshot need to survive. Only
      // explicit removals may delete them before the scan has completed.
      const removed = new Set(Array.isArray(input.removedLocalIds)
        ? input.removedLocalIds.slice(0, MAX_TRACKS).map(value => String(id(value))) : []);
      const imports = new Map(local.slice(0, MAX_TRACKS)
        .filter(track => isAudioPath(track?.localPath) && localFiles.get(localToken(track.localPath)) === track.localPath)
        .map(track => [String(track.id), track]));
      const retained = state.local.filter(track => !removed.has(String(track.id)))
        .map(track => imports.get(String(track.id)) ?? track);
      const ids = new Set(retained.map((track) => String(track.id)));
      const added = local.slice(0, MAX_TRACKS).filter((track) => {
        const key = String(id(track?.id));
        if (ids.has(key) || removed.has(key)) return false;
        ids.add(key);
        return true;
      });
      local = [...retained, ...added];
    }
    const next = sanitizeState({ ...input, local }, localFiles, { pending });
    // A position/volume-only save needn't sanitize and hash every path again.
    // The private in-memory library has already passed the same validation.
    if (!Array.isArray(local) && state.local) next.local = state.local;
    const revision = writePosition ? crypto.randomUUID() : "";
    const saved = write(revision ? { ...next, snapshotId: revision } : next);
    snapshotId = revision;
    state = next;
    return saved;
  }

  function savePosition(position) {
    const currentId = state.queue?.[state.currentIndex]?.id;
    if (currentId == null || !Number.isFinite(position)) throw new Error("Invalid playback position");
    const bounded = sanitizeState({ position }).position;
    const saved = writePosition({ snapshotId, currentId, position: bounded });
    state.position = bounded;
    return saved;
  }

  return {
    get preferences() { return state.preferences; },
    load, save, savePosition, statAudio, restoreRemaining,
  };
}

function parseRange(value, size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]))
    throw new RangeError("Invalid byte range");
  let start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  let end = match[1] ? (match[2] ? Number(match[2]) : size - 1) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start
  )
    throw new RangeError("Unsatisfiable byte range");
  return { start, end: Math.min(end, size - 1) };
}
function restoreBounds(bounds, displays, {
  minWidth = 980,
  minHeight = 640,
  maxWidth = 2400,
  maxHeight = 1800,
  defaultWidth = 1280,
  defaultHeight = 820,
} = {}) {
  const display =
    displays.find(
      ({ workArea: area }) =>
        Number.isFinite(bounds?.x) &&
        Number.isFinite(bounds?.y) &&
        bounds.x >= area.x &&
        bounds.x < area.x + area.width &&
        bounds.y >= area.y &&
        bounds.y < area.y + area.height,
    ) || displays[0];
  const width = Math.min(
    Math.max(minWidth, (display?.workArea.width || maxWidth) - 16),
    maxWidth,
    Math.max(minWidth, Math.round(finite(bounds?.width, defaultWidth))),
  );
  const height = Math.min(
    Math.max(minHeight, (display?.workArea.height || maxHeight) - 16),
    maxHeight,
    Math.max(minHeight, Math.round(finite(bounds?.height, defaultHeight))),
  );
  const result = { width, height };
  if (
    display &&
    Number.isFinite(bounds?.x) &&
    Number.isFinite(bounds?.y) &&
    displays.some(
      ({ workArea: area }) =>
        bounds.x + width > area.x + 100 &&
        bounds.x < area.x + area.width - 100 &&
        bounds.y >= area.y &&
        bounds.y <= area.y + area.height - Math.min(100, height),
    )
  ) {
    result.x = Math.max(
      display.workArea.x,
      Math.min(Math.round(bounds.x), display.workArea.x + display.workArea.width - width),
    );
    result.y = Math.max(
      display.workArea.y,
      Math.min(Math.round(bounds.y), display.workArea.y + display.workArea.height - height),
    );
  }
  return result;
}
module.exports = {
  AUDIO_EXTENSIONS,
  API_ACTIONS,
  isAudioPath,
  localToken,
  localUrl,
  validExternalUrl,
  validLoginUrl,
  sanitizeTrack,
  sanitizeState,
  restoreState,
  parseRange,
  restoreBounds,
};
