/*
 * GlassNote — direct NetEase client.
 * Ported from youshen2/MeloX MeloXDesktop/Core/Networking (GPL-3.0-only).
 * All requests go directly to NetEase; credentials never enter the renderer.
 */
"use strict";
const crypto = require("node:crypto");

const EAPI_KEY = Buffer.from("e82ckenh8dichen8");
const WEAPI_KEY = Buffer.from("0CoJUm6Qyw8W8jud");
const WEAPI_IV = Buffer.from("0102030405060708");
const WEAPI_PUBLIC_KEY =
  "-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB\n-----END PUBLIC KEY-----";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";
const QUALITIES = new Set([
  "standard",
  "higher",
  "exhigh",
  "lossless",
  "hires",
  "jyeffect",
  "sky",
]);
const QUALITY_ALIASES = {
  high: "exhigh",
  normal: "standard",
  flac: "lossless",
};

class NeteaseError extends Error {
  constructor(message, code = "API_ERROR") {
    super(message);
    this.name = "NeteaseError";
    this.code = code;
  }
}

function aes(data, key, mode, iv = null) {
  const cipher = crypto.createCipheriv(`aes-128-${mode}`, key, iv);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function encryptEapi(uri, data) {
  const json = JSON.stringify(data);
  const digest = crypto
    .createHash("md5")
    .update(`nobody${uri}use${json}md5forencrypt`)
    .digest("hex");
  const payload = `${uri}-36cd479b6b5-${json}-36cd479b6b5-${digest}`;
  return {
    params: aes(Buffer.from(payload), EAPI_KEY, "ecb")
      .toString("hex")
      .toUpperCase(),
  };
}

function encryptWeapi(
  data,
  secret = crypto.randomBytes(12).toString("base64"),
) {
  if (Buffer.byteLength(secret) !== 16)
    throw new TypeError("weapi secret must contain 16 ASCII bytes");
  const pass1 = aes(
    Buffer.from(JSON.stringify(data)),
    WEAPI_KEY,
    "cbc",
    WEAPI_IV,
  ).toString("base64");
  const params = aes(
    Buffer.from(pass1),
    Buffer.from(secret),
    "cbc",
    WEAPI_IV,
  ).toString("base64");
  const padded = Buffer.alloc(128);
  Buffer.from([...secret].reverse().join("")).copy(padded, 112);
  const encSecKey = crypto
    .publicEncrypt(
      { key: WEAPI_PUBLIC_KEY, padding: crypto.constants.RSA_NO_PADDING },
      padded,
    )
    .toString("hex");
  return { params, encSecKey };
}

function parseCookies(raw = "") {
  if (!raw.trim()) return {};
  if (!raw.includes("=")) return { MUSIC_U: raw.trim() };
  const values = {};
  for (const pair of raw.split(";")) {
    const equals = pair.indexOf("=");
    if (equals > 0) {
      const name = pair.slice(0, equals).trim();
      const value = pair.slice(equals + 1).trim();
      try {
        values[name] = decodeURIComponent(value);
      } catch {
        values[name] = value;
      }
    }
  }
  return values;
}

function cookieString(values) {
  return Object.entries(values)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
    )
    .join("; ");
}

function secureUrl(value) {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value.replace(/^http:/i, "https:"));
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function normalizeTrack(raw) {
  const song = raw?.song || raw?.data || raw || {};
  const rawArtists = song.ar || song.artists;
  const artists = (Array.isArray(rawArtists) ? rawArtists : [])
    .filter((artist) => typeof artist?.name === "string" && artist.name.trim())
    .map(({ name, id }) => {
      const artistId = Number(id);
      return Number.isSafeInteger(artistId) && artistId > 0 ? { name, id: artistId } : { name };
    });
  const album = song.al || song.album || {};
  return {
    id: Number(song.id),
    name: String(song.name || "未知歌曲"),
    artist: artists.map((a) => a.name).join(" / ") || "未知歌手",
    album: String(album.name || ""),
    artwork: secureUrl(album.picUrl || song.picUrl || album.artist?.picUrl),
    duration: Math.max(0, Number(song.dt ?? song.duration ?? 0) / 1000),
    ...(Number(album.id) > 0 ? { albumId: Number(album.id) } : {}),
    ...(artists[0]?.id ? { artistId: artists[0].id } : {}),
    ...(artists.length > 1 ? { artists } : {}),
    ...(song.fee !== undefined ? { fee: Number(song.fee) } : {}),
  };
}

function normalizePlaylist(raw = {}) {
  return {
    id: Number(raw.id),
    name: String(raw.name || "未命名歌单"),
    artwork: secureUrl(raw.coverImgUrl || raw.picUrl || raw.blurPicUrl),
    description: String(
      raw.description || raw.copywriter || raw.briefDesc || "",
    ),
    creator: String(raw.creator?.nickname || raw.artist?.name || ""),
    trackCount: Number(raw.trackCount ?? raw.size ?? raw.songCount ?? 0),
    playCount: Number(raw.playCount ?? raw.playcount ?? 0),
  };
}

function uniquePlaylists(items, excluded = new Set()) {
  const seen = new Set(excluded);
  return items.filter((item) => {
    if (!Number.isSafeInteger(item.id) || item.id <= 0 || seen.has(item.id))
      return false;
    seen.add(item.id);
    return true;
  });
}

// The Mac client's homepage refresh endpoint returns playlist resources inside
// recommendation blocks, rather than the legacy personalized endpoint's result.
function homePagePlaylists(payload = {}) {
  const blocks = Array.isArray(payload.data?.blocks) ? payload.data.blocks : [];
  const playlists = [];
  for (const block of blocks) {
    const code = String(block.blockCode || "").toUpperCase();
    if (!["HOMEPAGE_BLOCK_PLAYLIST_RCMD", "HOMEPAGE_BLOCK_MGC_PLAYLIST"].includes(code))
      continue;
    for (const creative of Array.isArray(block.creatives) ? block.creatives : []) {
      for (const resource of Array.isArray(creative.resources) ? creative.resources : []) {
        if (!["list", "playlist"].includes(String(resource.resourceType || "").toLowerCase()))
          continue;
        const ui = resource.uiElement || {};
        playlists.push(normalizePlaylist({
          id: resource.resourceId,
          name: ui.mainTitle?.title,
          picUrl: ui.image?.imageUrl,
          copywriter: ui.subTitle?.title,
          playCount: resource.resourceExtInfo?.playCount,
          trackCount: resource.resourceExtInfo?.trackCount,
        }));
      }
    }
  }
  return uniquePlaylists(playlists);
}

function tracks(items) {
  return (Array.isArray(items) ? items : [])
    .map(normalizeTrack)
    .filter((s) => Number.isSafeInteger(s.id) && s.id > 0);
}

// LRC supports multiple timestamps, arbitrary fractional precision and [offset].
function parseLrc(source = "") {
  const rows = [];
  const offset =
    Number(source.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0) / 1000;
  for (const raw of source.split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d+):(\d{1,2})(?:[.:](\d+))?\]/g)];
    if (!tags.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    if (!text) continue;
    for (const tag of tags) {
      rows.push({
        time: Math.max(
          0,
          Number(tag[1]) * 60 +
            Number(tag[2]) +
            Number(`0.${tag[3] || 0}`) +
            offset,
        ),
        text,
      });
    }
  }
  rows.sort((a, b) => a.time - b.time);
  return rows.map((row, i) => ({
    ...row,
    ...(rows[i + 1] ? { end: rows[i + 1].time } : {}),
  }));
}

// NetEase's older karaoke format uses offsets from the start of the line.
// YRC uses absolute timestamps with the same marker syntax.
function parseYrc(source = "", relative = false) {
  const rows = [];
  for (const raw of source.split(/\r?\n/)) {
    const timing = raw.match(/^\[(\d+),(\d+)\]/);
    if (!timing) continue;
    const startMs = Number(timing[1]);
    const content = raw.slice(timing[0].length);
    const markers = [...content.matchAll(/\((\d+),(\d+),[+-]?\d+\)/g)];
    const words = markers
      .map((m, i) => ({
        start: ((relative ? startMs : 0) + Number(m[1])) / 1000,
        duration: Number(m[2]) / 1000,
        text: content.slice(
          m.index + m[0].length,
          markers[i + 1]?.index ?? content.length,
        ),
      }))
      .filter((word) => word.text);
    const text = words.length
      ? words.map((word) => word.text).join("")
      : content.trim();
    if (text.trim())
      rows.push({
        time: startMs / 1000,
        end: (startMs + Number(timing[2])) / 1000,
        text,
        ...(words.some(word => word.duration > 0) ? { words } : {}),
      });
  }
  return rows.sort((a, b) => a.time - b.time);
}

const LYRIC_CREDIT_RE =
  /^\s*(作词|作曲|词|曲|编曲|制作人?|混音|录音|演唱|和声|母带|吉他|贝斯|鼓|弦乐|监制|出品|翻译|歌词|lyrics?|composer|arranger|vocals?|mixed|mastered)\s*[:：]/i;
const KANA_OR_HANGUL_RE = /[\u3040-\u30ff\uac00-\ud7af]/;
const LATIN_WORD_RE = /[A-Za-z]{2,}/;
const HAN_CHAR_RE = /[\u4e00-\u9fff]/g;

function hasForeignScript(text = "") {
  return KANA_OR_HANGUL_RE.test(text) || LATIN_WORD_RE.test(text);
}

function isChineseTranslationCandidate(text = "") {
  if (KANA_OR_HANGUL_RE.test(text) || LATIN_WORD_RE.test(text)) return false;
  return (text.match(HAN_CHAR_RE) || []).length >= 2;
}

function refreshLineEnds(rows) {
  return rows.map((row, i) => {
    const next = rows[i + 1];
    if (next) return { ...row, end: next.time };
    const { end: _end, ...rest } = row;
    return rest;
  });
}

// Some community-uploaded NetEase LRC tracks embed both original foreign lyrics
// and Chinese translations inside lrc.lyric (either sharing the same timestamp
// or alternating line-by-line) without providing a separate tlyric track.
function foldEmbeddedTranslations(rows) {
  if (rows.length < 2) return rows;

  // Pass 1: fold exact/near-identical timestamp bilingual pairs (e.g. [01:12.00]JP + [01:12.00]ZH).
  const sameTime = [];
  let foldedSameTime = false;
  for (let i = 0; i < rows.length; i++) {
    const cur = rows[i];
    const next = rows[i + 1];
    if (
      next &&
      Math.abs(next.time - cur.time) <= 0.05 &&
      cur.text !== next.text &&
      !LYRIC_CREDIT_RE.test(cur.text) &&
      !LYRIC_CREDIT_RE.test(next.text)
    ) {
      if (hasForeignScript(cur.text) && isChineseTranslationCandidate(next.text)) {
        sameTime.push({ ...cur, translation: next.text });
        foldedSameTime = true;
        i++;
        continue;
      }
      if (isChineseTranslationCandidate(cur.text) && hasForeignScript(next.text)) {
        sameTime.push({ ...next, translation: cur.text });
        foldedSameTime = true;
        i++;
        continue;
      }
    }
    sameTime.push(cur);
  }
  if (foldedSameTime) return refreshLineEnds(sameTime);

  // Pass 2: detect strictly alternating Foreign -> Chinese-only bilingual LRC tracks.
  let bodyCount = 0;
  let foreignCount = 0;
  let chineseCount = 0;
  let pairCount = 0;
  for (let i = 0; i < rows.length; i++) {
    const text = rows[i].text;
    if (LYRIC_CREDIT_RE.test(text)) continue;
    bodyCount++;
    if (hasForeignScript(text)) foreignCount++;
    else if (isChineseTranslationCandidate(text)) chineseCount++;
  }
  if (bodyCount < 6 || foreignCount < 3 || chineseCount < 3) return rows;
  if (Math.min(foreignCount, chineseCount) / Math.max(foreignCount, chineseCount) < 0.55) {
    return rows;
  }

  const folded = [];
  for (let i = 0; i < rows.length; i++) {
    const cur = rows[i];
    const next = rows[i + 1];
    if (
      next &&
      !LYRIC_CREDIT_RE.test(cur.text) &&
      !LYRIC_CREDIT_RE.test(next.text) &&
      hasForeignScript(cur.text) &&
      isChineseTranslationCandidate(next.text) &&
      next.time - cur.time <= 12
    ) {
      pairCount++;
      folded.push({ ...cur, translation: next.text });
      i++;
      continue;
    }
    folded.push(cur);
  }
  if (pairCount < 3 || pairCount * 2 < bodyCount * 0.65) return rows;
  return refreshLineEnds(folded);
}

function parseLyrics(payload = {}) {
  const yrc = parseYrc(payload.yrc?.lyric || "");
  let lines = yrc;
  let fromPlainLrc = false;
  if (!yrc.some(line => line.words)) {
    const karaoke = parseYrc(payload.klyric?.lyric || "", true);
    if (karaoke.some(line => line.words)) lines = karaoke;
    else {
      const plain = parseLrc(payload.lrc?.lyric || "");
      if (plain.length) {
        lines = plain;
        fromPlainLrc = true;
      }
    }
  }
  const translation = parseLrc(
    (lines === yrc && payload.ytlrc?.lyric) || payload.tlyric?.lyric || "",
  );
  const romanization = parseLrc(
    (lines === yrc && payload.yromalrc?.lyric) || payload.romalrc?.lyric || "",
  );
  if (fromPlainLrc && !translation.length) {
    lines = foldEmbeddedTranslations(lines);
  }
  // Both sources are sorted. Never rescan the entire translation for each line.
  const matchText = (list) => {
    let cursor = 0;
    return (time) => {
      while (cursor < list.length && list[cursor].time <= time - 0.75) cursor++;
      let best, distance = 0.75;
      for (let i = cursor; i < list.length && list[i].time < time + 0.75; i++) {
        const delta = Math.abs(list[i].time - time);
        if (delta < distance) {
          best = list[i].text;
          distance = delta;
        }
      }
      return best;
    };
  };
  const translated = matchText(translation);
  const romanized = matchText(romanization);
  return lines.map((line) => ({
    ...line,
    translation: line.translation || translated(line.time),
    romanization: romanized(line.time),
  }));
}

function positiveId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new NeteaseError("无效的网易云音乐 ID", "INVALID_ARGUMENT");
  return id;
}

function bounded(value, fallback, max) {
  const number = Number(value);
  return Number.isFinite(number)
    ? Math.min(Math.max(Math.trunc(number), 1), max)
    : fallback;
}

function responseError(code, message) {
  if ([301, 302, -462].includes(Number(code)))
    return new NeteaseError("请先登录网易云音乐后再试", "LOGIN_REQUIRED");
  if ([401, 403, 460].includes(Number(code)))
    return new NeteaseError(
      message || "网易云拒绝了这次请求，请稍后重试或重新登录",
      String(code),
    );
  return new NeteaseError(
    message || `网易云服务返回错误（${code}）`,
    String(code),
  );
}

// The promise itself is the cache entry. Completing an evicted request must
// never reinsert it or remove its replacement (e.g. after a quality change).
function requestCache(limit, ttl = Infinity) {
  const entries = new Map();
  function remove(key, entry, cancel = false) {
    if (entries.get(key) !== entry) return;
    entries.delete(key);
    if (cancel || entry.background) entry.controller.abort();
  }
  return {
    clear(backgroundOnly = false) {
      for (const [key, entry] of entries) {
        if (!backgroundOnly || entry.background) remove(key, entry, true);
      }
    },
    get(key, load, { prefetch = false, consume = false, fresh = false } = {}) {
      const now = Date.now();
      let entry = entries.get(key);
      if (entry && (now < entry.at || now - entry.at >= ttl || (fresh && !entry.fresh))) {
        remove(key, entry);
        entry = undefined;
      }
      const hit = !!entry;
      if (entry) {
        // A foreground consumer takes ownership of a pending warmup. Pausing
        // speculative work must not interrupt that consumer's network request.
        if (!prefetch) entry.background = false;
        entries.delete(key);
      } else {
        const controller = new AbortController();
        const promise = load(controller.signal);
        entry = { at: now, promise, controller, background: prefetch, fresh };
        promise.then(() => { entry.background = false; }, () => remove(key, entry));
      }
      entries.set(key, entry);
      if (entries.size > limit) remove(...entries.entries().next().value);
      // Signed URLs are single-use in the foreground. Evict on handoff, so
      // failed playback, including an interrupted retry, cannot poison a replay.
      if (consume) entry.promise.then(() => remove(key, entry), () => {});
      return {
        promise: entry.promise,
        hit,
        expiresAt: entry.at + ttl,
        cancel() {
          remove(key, entry);
          entry.controller.abort();
        },
      };
    },
  };
}

function newFeed() {
  return { seen: new Set(), offset: 0, previous: [] };
}

function createNeteaseClient(options = {}) {
  const getCookie = options.getCookie || (async () => "");
  const fetchRequest = options.fetch || globalThis.fetch;
  const deviceId = crypto.randomBytes(26).toString("hex").toUpperCase();
  const nuid = crypto.randomBytes(16).toString("hex");
  const wnmcid = `${crypto.randomBytes(3).toString("hex")}.${Date.now()}.01.0`;
  const lyrics = requestCache(60);
  const streams = requestCache(8, 8 * 60 * 1000);
  const reads = requestCache(64);
  let account = new AbortController();
  let accountKey;
  let pendingCookies;
  let cachedProfile = null;
  let feeds = { home: newFeed(), discover: newFeed() };
  let qualityRevision = 0;
  let selection;

  function cancelSelection() {
    selection?.cancel?.();
    selection = undefined;
  }

  function invalidateSession() {
    account.abort(new NeteaseError("登录状态已变化，请重试", "ACCOUNT_CHANGED"));
    account = new AbortController();
    accountKey = pendingCookies = undefined;
    cachedProfile = null;
    feeds = { home: newFeed(), discover: newFeed() };
    streams.clear();
    lyrics.clear();
    reads.clear();
  }

  function resetAccount() {
    invalidateSession();
    cancelSelection();
  }
  // Electron notifies us on session changes. A hot media hit then
  // needs no trip to its cookie store. Other clients recheck identity on access.
  options.onAccountChange?.(resetAccount);

  function recommendationFeed(page, args) {
    // A manual refresh may overtake a stale page's background validation.
    // Give each request its own cursor so the older completion cannot rewind it.
    const feed = { ...feeds[page], seen: new Set(feeds[page].seen) };
    feeds[page] = feed;
    const excluded = Array.isArray(args.excludePlaylistIds) ? args.excludePlaylistIds : [];
    for (const value of excluded.slice(0, 500)) {
      const id = Number(value);
      if (Number.isSafeInteger(id) && id > 0) feed.seen.add(id);
    }
    return feed;
  }

  function rememberRecommendations(feed, playlists) {
    feed.previous = playlists;
    for (const playlist of playlists) feed.seen.add(playlist.id);
    // Keep repeat avoidance bounded during very long listening sessions.
    while (feed.seen.size > 1000) feed.seen.delete(feed.seen.values().next().value);
  }

  function cookies() {
    if (pendingCookies) return pendingCookies;
    const { signal } = account;
    const request = Promise.resolve(getCookie()).then((raw) => {
      signal.throwIfAborted();
      const values = parseCookies(raw);
      const identity = values.MUSIC_U ? "user:" + values.MUSIC_U : "guest:" + (values.MUSIC_A || "");
      // This read belongs to the new user. Abort the old session's network
      // traffic, but keep the selection that is still waiting for this read.
      if (accountKey !== undefined && identity !== accountKey) invalidateSession();
      accountKey = identity;
      return { values, signal: account.signal };
    }).finally(() => {
      if (pendingCookies === request) pendingCookies = undefined;
    });
    pendingCookies = request;
    return request;
  }

  function requireLogin(auth) {
    if (!auth.values.MUSIC_U)
      throw new NeteaseError("请先登录网易云音乐", "LOGIN_REQUIRED");
  }

  function processedCookies(values) {
    return {
      __remember_me: "true",
      ntes_kaola_ad: "1",
      _ntes_nuid: nuid,
      _ntes_nnid: `${nuid},${Date.now()}`,
      WNMCID: wnmcid,
      WEVNSM: "1.0.0",
      os: "pc",
      appver: "3.1.17.204416",
      osver: "Microsoft-Windows-10-Professional-build-19045-64bit",
      deviceId,
      channel: "netease",
      ...values,
    };
  }

  async function send(url, form, values, signal) {
    // Node fetch pools connections. Read successful bodies completely and
    // release failed ones. The deadline covers the body, not only headers.
    signal.throwIfAborted();
    const deadline = new AbortController();
    const timeout = setTimeout(() => deadline.abort(), options.timeout ?? 20000);
    timeout.unref?.();
    const clearDeadline = () => clearTimeout(timeout);
    signal.addEventListener("abort", clearDeadline, { once: true });
    let body;
    try {
      const response = await fetchRequest(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          "User-Agent": USER_AGENT,
          Referer: "https://music.163.com/",
          Cookie: cookieString(values),
        },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.any([signal, deadline.signal]),
      });
      if (!response.ok) {
        try { await response.body?.cancel(); } catch {}
        throw responseError(response.status, `网易云请求失败（HTTP ${response.status}）`);
      }
      body = await response.text();
      deadline.signal.throwIfAborted();
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof NeteaseError) throw error;
      const timedOut = deadline.signal.aborted ||
        error?.name === "TimeoutError" || error?.name === "AbortError";
      throw new NeteaseError(
        timedOut
          ? "连接网易云超时，请检查网络后重试"
          : "无法连接网易云音乐，请检查网络连接",
        timedOut ? "TIMEOUT" : "NETWORK_ERROR",
      );
    } finally {
      signal.removeEventListener("abort", clearDeadline);
      clearDeadline();
    }
    signal.throwIfAborted();
    if (!body.trim())
      throw new NeteaseError(
        "网易云返回了空响应，请稍后重试",
        "EMPTY_RESPONSE",
      );
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw new NeteaseError(
        "网易云响应格式异常，请稍后重试",
        "INVALID_RESPONSE",
      );
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new NeteaseError("网易云响应格式异常", "INVALID_RESPONSE");
    if (data.code !== undefined && Number(data.code) !== 200)
      throw responseError(data.code, data.message || data.msg);
    return data;
  }

  async function eapi(auth, uri, data = {}) {
    const values = processedCookies(auth.values);
    const header = {
      os: values.os,
      appver: values.appver,
      osver: values.osver,
      deviceId: values.deviceId,
      channel: values.channel,
      buildver: String(Math.floor(Date.now() / 1000)),
      versioncode: "140",
      resolution: "1920x1080",
      __csrf: values.__csrf || "",
      requestId: `${Date.now()}_${crypto.randomInt(1000, 10000)}`,
      ...(values.MUSIC_U ? { MUSIC_U: values.MUSIC_U } : {}),
      ...(values.MUSIC_A ? { MUSIC_A: values.MUSIC_A } : {}),
    };
    return send(
      `https://interface.music.163.com${uri.replace(/^\/api\//, "/eapi/")}`,
      encryptEapi(uri, { ...data, header, e_r: false }),
      values, auth.signal,
    );
  }

  async function weapi(auth, uri, data = {}) {
    const values = processedCookies(auth.values);
    return send(
      `https://music.163.com${uri.replace(/^\/api\//, "/weapi/")}`,
      encryptWeapi({ ...data, csrf_token: values.__csrf || "" }),
      values, auth.signal,
    );
  }

  async function compatible(auth, uri, data = {}, preferred = "eapi") {
    const first = preferred === "eapi" ? eapi : weapi;
    const second = preferred === "eapi" ? weapi : eapi;
    try {
      return await first(auth, uri, data);
    } catch (error) {
      if (!["EMPTY_RESPONSE", "INVALID_RESPONSE"].includes(error.code))
        throw error;
      return second(auth, uri, data);
    }
  }

  async function profile(auth) {
    if (!auth.values.MUSIC_U) {
      cachedProfile = null;
      return null;
    }
    let response;
    try {
      response = await eapi(auth, "/api/w/nuser/account/get");
    } catch (error) {
      auth.signal.throwIfAborted();
      if (["NETWORK_ERROR", "TIMEOUT"].includes(error.code)) throw error;
    }
    if (!response?.profile) {
      try {
        response = await eapi(auth, "/api/nuser/account/get");
      } catch (error) {
        auth.signal.throwIfAborted();
        if (error.code === "LOGIN_REQUIRED") {
          cachedProfile = null;
          return null;
        }
        throw error;
      }
    }
    auth.signal.throwIfAborted();
    const raw = response.profile;
    if (!raw?.userId) {
      cachedProfile = null;
      return null;
    }
    cachedProfile = {
      userId: Number(raw.userId),
      nickname: String(raw.nickname || "网易云用户"),
      avatarUrl: secureUrl(raw.avatarUrl),
      signature: String(raw.signature || ""),
      vip: Number(raw.vipType || 0) > 0,
    };
    return cachedProfile;
  }

  async function userId(auth, args) {
    requireLogin(auth);
    return positiveId(
      args.uid || cachedProfile?.userId || (await profile(auth))?.userId,
    );
  }

  async function songDetails(auth, ids) {
    if (!ids.length) return [];
    const response = await compatible(auth,
      "/api/v3/song/detail",
      { c: JSON.stringify(ids.map((id) => ({ id }))) },
      "weapi",
    );
    return tracks(response.songs);
  }

  async function morePlaylists(auth, feed, count) {
    const fresh = [];
    // Fetch real subsequent pages, never shuffle an unchanged recommendation
    // list to make a refresh appear successful. Bound retries for fixed pages.
    for (let attempt = 0; attempt < 3 && fresh.length < count; attempt++) {
      const offset = feed.offset;
      const result = await compatible(auth, "/api/playlist/list", {
        cat: "全部", order: "hot", offset, limit: 30, total: true,
      });
      feed.offset = offset >= 9990 ? 0 : offset + 30;
      const page = uniquePlaylists((Array.isArray(result.playlists) ? result.playlists : []).map(normalizePlaylist));
      fresh.push(...uniquePlaylists(page, new Set([...feed.seen, ...fresh.map((item) => item.id)])));
      if (result.more === false || !page.length) {
        feed.offset = 0;
        break;
      }
    }
    return fresh.slice(0, count);
  }

  const actions = {
    async discover(auth, args) {
      const feed = recommendationFeed("discover", args);
      const refresh = args.refresh === true;
      const results = await Promise.allSettled([
        compatible(auth, "/api/playlist/list", {
          cat: "全部",
          order: "hot",
          offset: refresh ? feed.offset : 0,
          limit: 30,
          total: true,
        }),
        compatible(auth,
          "/api/v1/discovery/new/songs",
          { areaId: 0, total: true },
          "weapi",
        ),
      ]);
      let playlists =
        results[0].status === "fulfilled"
          ? uniquePlaylists((results[0].value.playlists || []).map(normalizePlaylist))
          : [];
      let recommendationRefresh;
      if (refresh) {
        if (results[0].status === "fulfilled") feed.offset = feed.offset >= 9990 ? 0 : feed.offset + 30;
        playlists = uniquePlaylists(playlists, feed.seen);
        if (playlists.length < 30 && results[0].status === "fulfilled" && results[0].value.more !== false) {
          try {
            const extraFeed = { ...feed, seen: new Set([...feed.seen, ...playlists.map((item) => item.id)]) };
            playlists.push(...await morePlaylists(auth, extraFeed, 30 - playlists.length));
            feed.offset = extraFeed.offset;
          } catch { /* The first fresh page remains useful if later pages fail. */ }
        }
        recommendationRefresh = {
          changed: playlists.length > 0,
          newCount: playlists.length,
          source: "discover",
          message: playlists.length ? `已换入 ${playlists.length} 个新歌单` : "网易云暂时没有返回新歌单，已保留当前内容",
        };
        if (!playlists.length) playlists = feed.previous;
      } else {
        feed.offset = 30;
      }
      const songs =
        results[1].status === "fulfilled"
          ? tracks(results[1].value.data).slice(0, 24)
          : [];
      if (
        !playlists.length &&
        !songs.length &&
        results[0].status === "rejected"
      )
        throw results[0].reason;
      rememberRecommendations(feed, playlists);
      return { playlists, tracks: songs, ...(recommendationRefresh ? { recommendationRefresh } : {}) };
    },
    async home(auth, args) {
      const { values } = auth;
      const feed = recommendationFeed("home", args);
      const refresh = args.refresh === true;
      const tasks = [
        compatible(auth, "/api/personalized/playlist", {
          limit: 24,
          total: true,
          n: 1000,
        }),
        compatible(auth,
          "/api/personalized/newsong",
          { type: "recommend", limit: 12, areaId: 0 },
          "weapi",
        ),
        values.MUSIC_U ? actions.daily(auth) : Promise.resolve([]),
        refresh && values.MUSIC_U
          ? compatible(auth, "/api/homepage/block/page", { refresh: true })
          : Promise.resolve(null),
      ];
      const results = await Promise.allSettled(tasks);
      let playlists =
        results[0].status === "fulfilled"
          ? uniquePlaylists((results[0].value.result || []).map(normalizePlaylist))
          : [];
      let recommendationRefresh;
      if (refresh) {
        const previous = playlists;
        const homepage = results[3].status === "fulfilled" && results[3].value
          ? homePagePlaylists(results[3].value)
          : [];
        const target = Math.min(24, Math.max(feed.previous.length, previous.length, 10));
        playlists = uniquePlaylists([...homepage, ...playlists], feed.seen).slice(0, target);
        const personalizedCount = playlists.length;
        // The legacy service often fixes personalized recommendations for the
        // day. Supplement with actual unseen discovery results and label that
        // source in the response instead of pretending personalization changed.
        if (playlists.length < target) {
          try {
            const extraFeed = { ...feed, seen: new Set([...feed.seen, ...playlists.map((item) => item.id)]) };
            playlists.push(...await morePlaylists(auth, extraFeed, target - playlists.length));
            feed.offset = extraFeed.offset;
          } catch { /* Keep any fresh recommendations when discovery is down. */ }
        }
        const source = playlists.length === personalizedCount
          ? "personalized"
          : personalizedCount ? "mixed" : "discover";
        recommendationRefresh = {
          changed: playlists.length > 0,
          newCount: playlists.length,
          source,
          message: !playlists.length
            ? "网易云暂时没有返回新推荐，已保留当前内容"
            : source === "personalized"
              ? `已换入 ${playlists.length} 个新推荐歌单`
              : source === "mixed"
                ? `已换入 ${playlists.length} 个新歌单，包含网易云发现歌单`
                : `个性推荐暂未更新，已换入 ${playlists.length} 个网易云发现歌单`,
        };
        if (!playlists.length) playlists = feed.previous.length ? feed.previous : previous;
      }
      const songs =
        results[1].status === "fulfilled"
          ? tracks(results[1].value.result)
          : [];
      const daily = results[2].status === "fulfilled" ? results[2].value : [];
      if (
        !playlists.length &&
        !songs.length &&
        !daily.length &&
        results[0].status === "rejected"
      )
        throw results[0].reason;
      rememberRecommendations(feed, playlists);
      return { playlists, tracks: songs, daily, ...(recommendationRefresh ? { recommendationRefresh } : {}) };
    },
    async search(auth, args) {
      const keywords = String(args.keywords || "")
        .trim()
        .slice(0, 200);
      if (!keywords) return { tracks: [], playlists: [], total: 0 };
      const type =
        Number(args.type) === 1000 || args.type === "playlists" ? 1000 : 1;
      const limit = bounded(args.limit, 50, 100);
      const offset = Math.max(0, Math.min(Number(args.offset) || 0, 10000));
      const response = await compatible(auth, "/api/cloudsearch/pc", {
        s: keywords,
        type,
        limit,
        offset,
        total: true,
      });
      const result = response.result || {};
      let songs = tracks(result.songs);
      // Some search routes omit covers. Fetch complete metadata only when needed.
      if (songs.some((song) => !song.artwork)) {
        try {
          const detail = await songDetails(auth, songs.map((song) => song.id));
          const byId = new Map(detail.map((song) => [song.id, song]));
          songs = songs.map((song) => byId.get(song.id) || song);
        } catch {
          /* Search text is still useful if metadata enrichment fails. */
        }
      }
      return {
        tracks: songs,
        playlists: (result.playlists || []).map(normalizePlaylist),
        total: Number(
          type === 1000 ? result.playlistCount || 0 : result.songCount || 0,
        ),
      };
    },
    async playlist(auth, args) {
      const id = positiveId(args.id);
      const response = await compatible(auth, "/api/v6/playlist/detail", {
        id,
        n: 100,
        s: 8,
      });
      const raw = response.playlist;
      if (!raw)
        throw new NeteaseError(
          "未找到这个歌单，可能已被删除或设为私密",
          "NOT_FOUND",
        );
      const prefetched = tracks(raw.tracks);
      const allIds = Array.isArray(raw.trackIds)
        ? raw.trackIds.map((track) => Number(track.id)).filter((id) => id > 0)
        : prefetched.map((track) => track.id);
      const start = Math.max(0, Number(args.offset) || 0);
      const wanted = allIds.slice(
        start,
        start + bounded(args.limit, 500, 2000),
      );
      const byId = new Map(prefetched.map((track) => [track.id, track]));
      const missing = wanted.filter((id) => !byId.has(id));
      for (let i = 0; i < missing.length; i += 100) {
        const page = await songDetails(auth, missing.slice(i, i + 100));
        for (const track of page) byId.set(track.id, track);
      }
      return {
        playlist: normalizePlaylist(raw),
        tracks: wanted.map((id) => byId.get(id)).filter(Boolean),
      };
    },
    async album(auth, args) {
      const response = await compatible(auth, `/api/v1/album/${positiveId(args.id)}`);
      if (!response.album)
        throw new NeteaseError("未找到这张专辑", "NOT_FOUND");
      return {
        playlist: normalizePlaylist(response.album),
        tracks: tracks(response.songs),
      };
    },
    async artist(auth, args) {
      const response = await compatible(auth,
        `/api/v1/artist/${positiveId(args.id)}`,
      );
      if (!response.artist)
        throw new NeteaseError("未找到这位歌手", "NOT_FOUND");
      return {
        playlist: {
          ...normalizePlaylist(response.artist),
          artwork: secureUrl(
            response.artist.picUrl || response.artist.img1v1Url,
          ),
          description: String(response.artist.briefDesc || ""),
        },
        tracks: tracks(response.hotSongs),
      };
    },
    async lyrics(auth, { id }) {
      const response = await compatible(auth, "/api/song/lyric/v1", {
        id, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0,
      });
      return parseLyrics(response);
    },
    async stream(auth, { id, quality }) {
      const response = await eapi(auth, "/api/song/enhance/player/url/v1", {
        ids: JSON.stringify([id]),
        level: quality,
        encodeType: "flac",
      });
      const source = Array.isArray(response.data)
        ? response.data.find((item) => Number(item?.id) === id) : null;
      const url = secureUrl(source?.url);
      if (!url)
        throw new NeteaseError(
          "这首歌暂时无法播放，可能需要会员、登录或没有当前地区版权",
          "NO_PLAYABLE_SOURCE",
        );
      // NetEase freeTrialInfo.start/end use original-song seconds. The supplied
      // URL is already trimmed: media.currentTime=0 corresponds to start, and
      // lyric time therefore equals media.currentTime + startOffset.
      // In contrast source.time is the actual encoded media length in ms.
      const trialInfo = source.freeTrialInfo;
      const start = Number(trialInfo?.start);
      const end = Number(trialInfo?.end);
      const startOffset =
        trialInfo && Number.isFinite(start) && start >= 0 ? start : 0;
      const encodedDuration = Number(source.time) / 1000;
      const excerptDuration =
        Number.isFinite(end) && end > startOffset ? end - startOffset : 0;
      const duration =
        Number.isFinite(encodedDuration) && encodedDuration > 0
          ? encodedDuration
          : excerptDuration;
      return {
        url,
        quality: String(source.level || quality),
        trial: !!trialInfo,
        ...(duration > 0 ? { duration } : {}),
        ...(trialInfo
          ? { startOffset, message: "当前账号仅可试听此歌曲" }
          : {}),
      };
    },
    profile,
    async library(auth, args) {
      const uid = await userId(auth, args);
      const response = await compatible(auth,
        "/api/user/playlist",
        { uid, limit: 2000, offset: 0, includeVideo: true },
        "weapi",
      );
      return (response.playlist || []).map(normalizePlaylist);
    },
    async daily(auth) {
      requireLogin(auth);
      const response = await compatible(auth, "/api/v3/discovery/recommend/songs");
      return tracks(response.data?.dailySongs || response.recommend);
    },
    async fm(auth) {
      requireLogin(auth);
      const response = await compatible(auth, "/api/v1/radio/get", {
        mode: "EXPLORE",
        limit: 30,
      });
      return tracks(response.data);
    },
    async like(auth, args) {
      requireLogin(auth);
      await eapi(auth, "/api/radio/like", {
        alg: "itembased",
        trackId: positiveId(args.id),
        like: args.like !== false,
        time: "3",
      });
      return true;
    },
    async likes(auth, args) {
      const uid = await userId(auth, args);
      const response = await eapi(auth, "/api/song/like/get", { uid });
      return (response.ids || []).map(Number).filter((id) => id > 0);
    },
    async songs(auth, args) {
      const ids = (Array.isArray(args.ids) ? args.ids : [])
        .slice(0, 500)
        .map(positiveId);
      const result = [];
      for (let i = 0; i < ids.length; i += 100)
        result.push(...(await songDetails(auth, ids.slice(i, i + 100))));
      return result;
    },
  };

  let preloadRevision = 0;
  function cancelPreloads() {
    preloadRevision++;
    streams.clear(true);
    lyrics.clear(true);
  }

  async function media(action, args) {
    const id = positiveId(args.id);
    const stream = action === "stream";
    const prefetch = args.prefetch === true;
    const requested = QUALITY_ALIASES[args.quality] || args.quality;
    const quality = QUALITIES.has(requested) ? requested : "exhigh";
    const key = stream ? id + ":" + quality : id;
    // There is one audio element. Coalesce duplicate selections, but stop a
    // superseded player's lookup so fast skips cannot fill the connection pool.
    const playback = stream && !prefetch && args.playback === true;
    if (playback && selection?.key !== key) {
      cancelSelection();
      selection = { key };
    }
    const owner = playback ? selection : undefined;
    const revision = qualityRevision;
    const warmup = preloadRevision;
    const auth = options.onAccountChange ? null : await cookies();
    auth?.signal.throwIfAborted();
    if (prefetch && (warmup !== preloadRevision || (stream && revision !== qualityRevision))) return;
    function checkSelection() {
      if ((stream && revision !== qualityRevision) || (owner && owner !== selection))
        throw new DOMException("播放请求已取消", "AbortError");
    }
    checkSelection();
    const { signal } = account;
    const cache = stream ? streams : lyrics;
    const request = cache.get(key, async (cancel) => {
      const session = auth ?? await cookies();
      signal.throwIfAborted();
      cancel.throwIfAborted();
      return actions[action]({
        values: session.values,
        signal: AbortSignal.any([signal, cancel]),
      }, { id, quality });
    }, { prefetch, consume: stream && !prefetch, fresh: stream && args.fresh === true && !prefetch });
    if (owner) owner.cancel = request.cancel;
    try {
      const result = await request.promise;
      signal.throwIfAborted();
      checkSelection();
      if (stream && prefetch) return { ...result, expiresAt: request.expiresAt };
      return stream && request.hit ? { ...result, cached: true } : result;
    } finally {
      // A duplicate may still be reading cookies or may already own another
      // request for the same key. Release only this request's references.
      if (owner && owner.cancel === request.cancel) owner.cancel = undefined;
    }
  }

  return {
    resetAccount,
    cancelPreloads,
    async call(action, args = {}) {
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new NeteaseError("无效的请求参数", "INVALID_ARGUMENT");
      if (action === "logout") {
        resetAccount();
        return true;
      }
      if (action === "clearStreams") {
        qualityRevision++;
        cancelSelection();
        streams.clear();
        return;
      }
      if (action === "cancelPreloads") {
        if (args.playback === true) cancelSelection();
        return cancelPreloads();
      }
      if (!Object.hasOwn(actions, action))
        throw new NeteaseError("不支持的音乐操作", "INVALID_ACTION");
      if (action === "stream" || action === "lyrics") return media(action, args);

      const auth = await cookies();
      auth.signal.throwIfAborted();
      const load = () => actions[action](auth, args);
      // Mutations, radio and explicit recommendation refreshes are distinct
      // operations. Other identical reads can share work only while in flight.
      const result = await (action === "like" || action === "fm" || args.refresh === true
        ? load() : reads.get(action + ":" + JSON.stringify(args), load, { consume: true }).promise);
      auth.signal.throwIfAborted();
      return result;
    },
  };
}

module.exports = {
  createNeteaseClient,
  NeteaseError,
  encryptEapi,
  encryptWeapi,
  parseCookies,
  normalizeTrack,
  normalizePlaylist,
  parseLrc,
  parseYrc,
  parseLyrics,
  secureUrl,
};
