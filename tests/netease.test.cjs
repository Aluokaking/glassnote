"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { loadLikedTracks, loadPlaylist } = require("../src/library.ts");
const {
  createNeteaseClient,
  encryptEapi,
  encryptWeapi,
  parseCookies,
  normalizeTrack,
  normalizePlaylist,
  parseLrc,
  parseYrc,
  parseLyrics,
  secureUrl,
} = require("../main/netease.cjs");

function decryptEapi(params) {
  const decipher = crypto.createDecipheriv(
    "aes-128-ecb",
    Buffer.from("e82ckenh8dichen8"),
    null,
  );
  const text = Buffer.concat([
    decipher.update(Buffer.from(params, "hex")),
    decipher.final(),
  ]).toString();
  const [uri, json, md5] = text.split("-36cd479b6b5-");
  assert.equal(
    crypto
      .createHash("md5")
      .update("nobody" + uri + "use" + json + "md5forencrypt")
      .digest("hex"),
    md5,
  );
  return { uri, data: JSON.parse(json) };
}
function response(data, status = 200) {
  return new Response(typeof data === "string" ? data : JSON.stringify(data), {
    status,
  });
}
function mockApi(handler, options = {}) {
  return createNeteaseClient({
    ...options,
    fetch: async (url, init) => {
      const params = new URLSearchParams(init.body);
      const request = url.includes("/eapi/")
        ? decryptEapi(params.get("params"))
        : {
            uri: new URL(url).pathname.replace("/weapi/", "/api/"),
            data: null,
          };
      return handler(request, { url, init, params });
    },
  });
}

test("eapi produces AES-ECB encrypted MD5 authenticated payload including unicode", () => {
  const input = { id: 123, s: "陈奕迅 & music", e_r: false };
  const encoded = encryptEapi("/api/search/get", input);
  assert.match(encoded.params, /^[0-9A-F]+$/);
  assert.deepEqual(decryptEapi(encoded.params), {
    uri: "/api/search/get",
    data: input,
  });
});

test("weapi double AES-CBC round trip and fixed 1024-bit RSA block", () => {
  const input = { c: '[{"id":42}]', csrf_token: "test", message: "中文" };
  const secret = "0123456789abcdef";
  const first = encryptWeapi(input, secret);
  const decrypt = (buffer, key) => {
    const decipher = crypto.createDecipheriv(
      "aes-128-cbc",
      Buffer.from(key),
      Buffer.from("0102030405060708"),
    );
    return Buffer.concat([
      decipher.update(buffer),
      decipher.final(),
    ]).toString();
  };
  const pass1 = decrypt(Buffer.from(first.params, "base64"), secret);
  assert.deepEqual(
    JSON.parse(decrypt(Buffer.from(pass1, "base64"), "0CoJUm6Qyw8W8jud")),
    input,
  );
  assert.equal(first.encSecKey.length, 256);
  assert.deepEqual(first, encryptWeapi(input, secret));
  assert.throws(() => encryptWeapi(input, "short"), /16 ASCII/);
});

test("cookie parser preserves equals and decodes safely", () => {
  assert.deepEqual(parseCookies("MUSIC_U=abc%3D%3D; __csrf=xyz; empty="), {
    MUSIC_U: "abc==",
    __csrf: "xyz",
    empty: "",
  });
  assert.deepEqual(parseCookies("plain-token"), { MUSIC_U: "plain-token" });
  assert.deepEqual(parseCookies(""), {});
});

test("legacy and current schemas normalize to renderer seconds and HTTPS artwork", () => {
  const modern = normalizeTrack({
    id: 1,
    name: "歌",
    ar: [{ id: 7, name: "A" }, { name: "B" }],
    al: { id: 9, name: "专辑", picUrl: "http://p1.music.126.net/image.jpg" },
    dt: 221500,
    fee: 8,
  });
  assert.deepEqual(modern, {
    id: 1,
    name: "歌",
    artist: "A / B",
    album: "专辑",
    artwork: "https://p1.music.126.net/image.jpg",
    duration: 221.5,
    albumId: 9,
    artistId: 7,
    artists: [{ name: "A", id: 7 }, { name: "B" }],
    fee: 8,
  });
  const legacy = normalizeTrack({
    song: {
      id: 2,
      name: "Old",
      artists: [{ id: 1, name: "Singer" }],
      album: { id: 5, name: "Album", picUrl: "https://p3.music.126.net/a.jpg" },
      duration: 60000,
    },
  });
  assert.equal(legacy.duration, 60);
  assert.equal(legacy.artist, "Singer");
  assert.equal(legacy.artistId, 1);
});

test("collaborator names keep their own IDs when some credits are missing", () => {
  const track = normalizeTrack({ id: 12, ar: [null, { id: 4 }, { id: 0, name: "A" }, { id: "91", name: "B" }, { id: 92, name: "C" }] });
  assert.equal(track.artist, "A / B / C");
  assert.equal(track.artistId, undefined);
  assert.deepEqual(track.artists, [{ name: "A" }, { name: "B", id: 91 }, { name: "C", id: 92 }]);
});

test("playlist normalization handles personalized and library schemas", () => {
  assert.deepEqual(
    normalizePlaylist({
      id: 1,
      name: "测试",
      picUrl: "http://p1.music.126.net/a.jpg",
      copywriter: "简介",
      trackCount: 100,
      creator: { nickname: "用户" },
      playcount: 99,
    }),
    {
      id: 1,
      name: "测试",
      artwork: "https://p1.music.126.net/a.jpg",
      description: "简介",
      creator: "用户",
      trackCount: 100,
      playCount: 99,
    },
  );
});

test("LRC supports repeated timestamps, offsets, sorting and fractional precision", () => {
  const lines = parseLrc(
    '[ar:artist]\n[offset:100]\n[01:02.345][00:01.5]same\n[00:03.05]next\n[00:07.100]\n{"t":0}',
  );
  assert.equal(lines.length, 3);
  assert.deepEqual(
    lines.map((line) => line.text),
    ["same", "next", "same"],
  );
  assert.ok(Math.abs(lines[0].time - 1.6) < 1e-9);
  assert.ok(Math.abs(lines[1].time - 3.15) < 1e-9);
  assert.equal(lines[0].end, lines[1].time);
});

test("YRC preserves punctuation and absolute word timing in seconds", () => {
  const [line] = parseYrc(
    '{"t":0}\n[12000,3000](12000,500,0)你(12500,700,0)好 (hello)(13200,1800,0)世界',
  );
  assert.equal(line.time, 12);
  assert.equal(line.end, 15);
  assert.equal(line.text, "你好 (hello)世界");
  assert.deepEqual(line.words[1], {
    start: 12.5,
    duration: 0.7,
    text: "好 (hello)",
  });
});

test("zero-duration YRC punctuation survives parsing between timed syllables", () => {
  const [line] = parseLyrics({ yrc: { lyric: "[0,1000](0,500,0)甲(500,0,0)！(500,500,0)乙" } });
  assert.equal(line.text, "甲！乙");
  assert.equal(line.words.map(word => word.text).join(""), line.text);
  assert.deepEqual(line.words.map(word => word.duration), [.5, 0, .5]);
});

test("mixed LRC folds independent alternating sections around exact pairs and partial translation", () => {
  const lines = parseLyrics({
    lrc: { lyric: [
      "[00:01]First", "[00:02]第一句", "[00:03]Second", "[00:04]第二句",
      "[00:05]同时", "[00:05]Together", "[00:06]作词：测试",
      "[00:07]Third", "[00:08]第三句", "[00:09]Fourth", "[00:10]第四句",
    ].join("\n") },
    tlyric: { lyric: "[00:03]官方译文" },
  });
  assert.deepEqual(lines.map(line => line.translation), ["第一句", "官方译文", "同时", undefined, "第三句", "第四句"]);
  assert.deepEqual(lines.map(line => line.end), [3, 5, 6, 7, 9, undefined]);
});

test("translation and romanization cues are spent once on the nearer of two lines", () => {
  const lines = parseLyrics({
    lrc: { lyric: "[00:01]First\n[00:01.4]Second\n[00:01.6]Third" },
    tlyric: { lyric: "[00:01.39]唯一译文" },
    romalrc: { lyric: "[00:01.05]One\n[00:01.60]Three" },
  });
  assert.deepEqual(lines.map(line => line.translation), [undefined, "唯一译文", undefined]);
  assert.deepEqual(lines.map(line => line.romanization), ["One", undefined, "Three"]);
});

test("older karaoke offsets become real word times, with YRC taking priority", () => {
  const lyric = {
    lrc: { lyric: "[00:12.0]整句" },
    klyric: { lyric: "[12000,1700](0,400,0)一(450,1250,0)句" },
    tlyric: { lyric: "[00:12.0]Translation" },
  };
  const [line] = parseLyrics(lyric);
  assert.equal(line.translation, "Translation");
  assert.deepEqual(line.words, [
    { text: "一", start: 12, duration: .4 },
    { text: "句", start: 12.45, duration: 1.25 },
  ]);
  assert.equal(parseLyrics({ ...lyric, yrc: { lyric: "[12000,800](12100,400,0)原" } })[0].words[0].start, 12.1);
  assert.equal(parseLyrics({ ...lyric, klyric: { lyric: "[12000,0](0,0,0)?" } })[0].text, "整句");
  const emptyTiming = { lyric: "[12000,0](12000,0,0)空" };
  assert.deepEqual(parseLyrics({ ...lyric, yrc: emptyTiming })[0], line);
  assert.deepEqual(parseYrc(emptyTiming.lyric), [{ time: 12, end: 12, text: "空" }]);
});

test("translation and romanization merge nearest timestamps without unrelated lines", () => {
  const lines = parseLyrics({
    yrc: {
      lyric:
        "[1000,2000](1000,1000,0)hello(2000,1000,0) world\n[5000,1000](5000,1000,0)bye",
    },
    tlyric: { lyric: "[00:01.010]你好 世界\n[00:09]不应匹配" },
    romalrc: { lyric: "[00:01]hello world" },
  });
  assert.equal(lines[0].translation, "你好 世界");
  assert.equal(lines[0].romanization, "hello world");
  assert.equal(lines[1].translation, undefined);
  assert.equal(lines[0].words.length, 2);
});

test("embedded same-timestamp and alternating bilingual LRC folds Chinese into translation", () => {
  const alternating = parseLyrics({
    lrc: {
      lyric: [
        "[00:00.00]作词 : 测试作者",
        "[00:10.00]風の中で君を探してる",
        "[00:13.00]我在风中寻找着你",
        "[00:16.00]静かな夜に響く心",
        "[00:19.00]在寂静的夜里心在回响",
        "[00:22.00]ひとりきり歩いて行く",
        "[00:25.00]我独自一人继续前行",
        "[00:28.00]君の影を追いかけて",
        "[00:31.00]追随着你的身影",
      ].join("\n"),
    },
  });
  assert.equal(alternating.length, 5);
  assert.equal(alternating[0].text, "作词 : 测试作者");
  assert.equal(alternating[1].text, "静かな夜に響く心".replace("静かな夜に響く心", "風の中で君を探してる"));
  assert.equal(alternating[1].translation, "我在风中寻找着你");
  assert.equal(alternating[1].end, 16);
  assert.equal(alternating[2].text, "静かな夜に響く心");
  assert.equal(alternating[2].translation, "在寂静的夜里心在回响");
  assert.equal(alternating[2].end, 22);
  assert.equal(alternating[4].text, "君の影を追いかけて");
  assert.equal(alternating[4].translation, "追随着你的身影");
  assert.equal(alternating[4].end, undefined);

  const sameTime = parseLyrics({
    lrc: {
      lyric: [
        "[00:10.00]静かな夜に響く心",
        "[00:10.00]在寂静的夜里心在回响",
        "[00:16.00]ひとりきり歩いて行く",
        "[00:16.00]我独自一人继续前行",
      ].join("\n"),
    },
  });
  assert.equal(sameTime.length, 2);
  assert.equal(sameTime[0].text, "静かな夜に響く心");
  assert.equal(sameTime[0].translation, "在寂静的夜里心在回响");
  assert.equal(sameTime[0].end, 16);

  // Pure Chinese songs or Chinese songs with an occasional English line must not fold.
  const mixedChinese = parseLyrics({
    lrc: {
      lyric: [
        "[00:05.00]今天天气很好",
        "[00:10.00]Oh baby don't go",
        "[00:14.00]我们一起走吧",
        "[00:18.00]穿过那条长街",
        "[00:22.00]看着落日余晖",
        "[00:26.00]回到温暖的家",
      ].join("\n"),
    },
  });
  assert.equal(mixedChinese.length, 6);
  assert.equal(mixedChinese[1].translation, undefined);
});

test("unsafe URLs never leave the API as audio or artwork", () => {
  assert.equal(secureUrl("javascript:alert(1)"), "");
  assert.equal(secureUrl("file:///C:/Windows/secrets"), "");
  assert.equal(
    secureUrl("http://music.126.net/a.mp3"),
    "https://music.126.net/a.mp3",
  );
});

test("search encrypts request, clamps limit and returns normalized records", async () => {
  const api = mockApi(
    ({ uri, data }, { init }) => {
      assert.equal(uri, "/api/cloudsearch/pc");
      assert.equal(data.s, "test");
      assert.equal(data.limit, 100);
      assert.equal(data.type, 1);
      assert.match(init.headers.Cookie, /MUSIC_U=secret/);
      assert.equal(data.header.MUSIC_U, "secret");
      return response({
        code: 200,
        result: {
          songs: [
            {
              id: 4,
              name: "Song",
              al: { picUrl: "https://p1.music.126.net/a" },
              dt: 3000,
            },
          ],
          songCount: 11,
        },
      });
    },
    { getCookie: async () => "MUSIC_U=secret" },
  );
  const found = await api.call("search", { keywords: " test ", limit: 999 });
  assert.equal(found.total, 11);
  assert.equal(found.tracks[0].duration, 3);
});

test("search string playlist type is routed correctly", async () => {
  const api = mockApi(({ data }) => {
    assert.equal(data.type, 1000);
    return response({
      code: 200,
      result: { playlists: [{ id: 8, name: "Mix" }], playlistCount: 4 },
    });
  });
  assert.equal(
    (await api.call("search", { keywords: "mix", type: "playlists" })).total,
    4,
  );
});

test("playlist pages preserve ID order and fetch missing metadata in 100-song batches", async () => {
  const calls = [];
  const allIds = Array.from({ length: 204 }, (_, i) => i + 1);
  const api = mockApi(({ uri, data }) => {
    calls.push(uri);
    if (uri === "/api/v6/playlist/detail")
      return response({
        code: 200,
        playlist: {
          id: 9,
          name: "List",
          trackIds: allIds.map((id) => ({ id })),
          tracks: [{ id: 1, name: "first" }],
          trackCount: 204,
        },
      });
    assert.equal(uri, "/api/v3/song/detail");
    if (!data) return response(""); // Alternate official eapi transport exercises metadata fallback.
    const requested = JSON.parse(data.c);
    assert.ok(requested.length <= 100);
    return response({
      code: 200,
      songs: requested
        .toReversed()
        .map(({ id }) => ({ id, name: "Song " + id })),
    });
  });
  const result = await api.call("playlist", { id: 9 });
  assert.deepEqual(
    result.tracks.map((track) => track.id),
    allIds,
  );
  assert.equal(calls.length, 7);
  const page = await api.call("playlist", { id: 9, offset: 200, limit: 4 });
  assert.deepEqual(
    page.tracks.map((track) => track.id),
    [201, 202, 203, 204],
  );
});

test("Play All assembles all 601 playlist slots in order across offset requests", async () => {
  const ids = Array.from({ length: 601 }, (_, i) => i + 1);
  const offsets = [];
  const api = mockApi(({ uri, data }) => {
    if (uri === "/api/v6/playlist/detail")
      return response({ playlist: { id: 1, trackIds: ids.map(id => ({ id })) } });
    assert.equal(uri, "/api/v3/song/detail");
    if (!data) return response("");
    const songs = JSON.parse(data.c);
    assert.ok(songs.length <= 100);
    return response({ songs: songs.reverse() });
  });
  const detail = await loadPlaylist((action, args) => {
    offsets.push(args.offset);
    return api.call(action, args);
  }, 1);
  assert.deepEqual(offsets, [0, 500]);
  assert.equal(detail.total, 601);
  assert.equal(detail.playlist.trackCount, 601);
  assert.deepEqual(detail.tracks.map(track => track.id), ids);
});

test("playlist pagination advances past missing metadata and rejects a stuck offset", async () => {
  const seen = [];
  const detail = await loadPlaylist(async (_, { offset }) => {
    seen.push(offset);
    return { playlist: { trackCount: 1001 }, tracks: [{ id: offset + 1 }], nextOffset: offset + 500 };
  }, 1);
  assert.deepEqual(seen, [0, 500, 1000]);
  assert.deepEqual(detail.tracks.map(track => track.id), [1, 501, 1001]);
  await assert.rejects(loadPlaylist(async () => ({
    playlist: { trackCount: 1001 }, tracks: [], nextOffset: 0,
  }), 1), /分页/);
});

test("likes alone determine membership and order across metadata batches", async () => {
  const ids = Array.from({ length: 605 }, (_, i) => 700 - i);
  const api = mockApi(({ uri, data }) => {
    if (uri === "/api/song/like/get") {
      assert.equal(data.uid, 42);
      return response({ ids: [...ids, ids[2]] });
    }
    assert.equal(uri, "/api/v3/song/detail");
    if (!data) return response("");
    const songs = JSON.parse(data.c);
    assert.ok(songs.length <= 100);
    return response({ songs: songs.reverse() });
  }, { getCookie: async () => "MUSIC_U=test" });
  const requests = [];
  const result = await loadLikedTracks((action, args) => {
    requests.push([action, args.ids?.length]);
    return api.call(action, args);
  }, 42, [{ id: 999 }], () => true);
  assert.deepEqual(requests, [["likes", undefined], ["songs", 500], ["songs", 105]]);
  assert.deepEqual(result.map(track => track.id), ids);
});

test("an invalid likes response or failed second batch cannot publish a partial collection", async () => {
  const api = mockApi(() => response({ code: 200 }), { getCookie: async () => "MUSIC_U=test" });
  await assert.rejects(api.call("likes", { uid: 42 }), { code: "INVALID_RESPONSE" });
  const previous = [{ id: 17 }];
  const ids = Array.from({ length: 501 }, (_, i) => i + 1);
  await assert.rejects(loadLikedTracks(async (action, args) => {
    if (action === "likes") return ids;
    if (args.ids[0] === 501) throw new Error("offline");
    return args.ids.map(id => ({ id }));
  }, 42, previous, () => true), /offline/);
  assert.deepEqual(previous, [{ id: 17 }]);
  assert.deepEqual(await loadLikedTracks(async () => [], 42, previous, () => true), []);
});

test("stream preserves preview state and returned quality without claiming full playback", async () => {
  const api = mockApi(({ data }) => {
    assert.equal(data.level, "lossless");
    assert.equal(data.ids, "[42]");
    return response({
      code: 200,
      data: [
        {
          id: 42,
          url: "http://m8.music.126.net/sample.mp3",
          level: "standard",
          time: 30040,
          freeTrialInfo: { start: 60, end: 90 },
        },
      ],
    });
  });
  const stream = await api.call("stream", { id: 42, quality: "lossless" });
  assert.equal(stream.trial, true);
  assert.equal(stream.quality, "standard");
  assert.match(stream.message, /试听/);
  assert.match(stream.url, /^https:/);
  assert.equal(stream.startOffset, 60);
  assert.equal(stream.duration, 30.04);
  // 12 seconds into a trimmed 60–90 second excerpt means song lyric time72.
  assert.equal(12 + stream.startOffset, 72);
});

test("preview duration falls back to original end minus start when encoded duration is absent", async () => {
  const api = mockApi(() =>
    response({
      code: 200,
      data: [
        {
          id: 42,
          url: "https://m8.music.126.net/sample.mp3",
          freeTrialInfo: { start: 75, end: 120 },
        },
      ],
    }),
  );
  const stream = await api.call("stream", { id: 42 });
  assert.equal(stream.startOffset, 75);
  assert.equal(stream.duration, 45);
});

test("full streams report encoded duration in seconds and no preview offset", async () => {
  const api = mockApi(() =>
    response({
      code: 200,
      data: [
        {
          id: 42,
          url: "https://m8.music.126.net/sample.mp3",
          time: 295940,
          freeTrialInfo: null,
        },
      ],
    }),
  );
  const stream = await api.call("stream", { id: 42 });
  assert.equal(stream.trial, false);
  assert.equal(stream.duration, 295.94);
  assert.equal(stream.startOffset, undefined);
});

test("lyricless or pure instrumental songs return an empty list without claiming a request failure", async () => {
  const api = mockApi(() =>
    response({ code: 200, nolyric: true, pureMusic: true }),
  );
  assert.deepEqual(await api.call("lyrics", { id: 42 }), []);
});

test("unavailable song returns explicit rights error and no invented URL", async () => {
  const api = mockApi(() =>
    response({ code: 200, data: [{ id: 1, url: null, code: -110 }] }),
  );
  await assert.rejects(
    api.call("stream", { id: 1 }),
    (error) => error.code === "NO_PLAYABLE_SOURCE",
  );
});

test("unexpected stream payloads and service failures are never classified as rights failures", async () => {
  for (const data of [[], [{ id: 2, url: null }], [{ id: 1, code: 503, url: null }], [{ id: 1 }],
    [{ id: 1, url: false }], [{ id: 1, url: 0 }], [{ id: 1, url: "invalid" }]]) {
    const api = mockApi(() => response({ code: 200, data }));
    await assert.rejects(api.call("stream", { id: 1 }), { code: "INVALID_RESPONSE" });
  }
});

test("login-only actions reject before network calls", async () => {
  const api = mockApi(() => {
    throw new Error("must not fetch");
  });
  for (const action of ["daily", "fm", "library", "likes", "like"])
    await assert.rejects(
      api.call(action, { id: 1, uid: 2 }),
      (error) => error.code === "LOGIN_REQUIRED",
    );
  assert.equal(await api.call("profile"), null);
});

test("empty response retries only the alternate official transport", async () => {
  let count = 0;
  const api = mockApi(({ uri }, { url }) => {
    count++;
    if (count === 1) {
      assert.match(url, /interface\.music\.163\.com/);
      return response("");
    }
    assert.match(url, /https:\/\/music\.163\.com\/weapi\//);
    return response({ code: 200, result: { songs: [], songCount: 0 } });
  });
  assert.equal((await api.call("search", { keywords: "test" })).total, 0);
  assert.equal(count, 2);
});

test("service errors, malformed body and network failure remain distinguishable", async () => {
  const login = mockApi(() => response({ code: 301 }));
  await assert.rejects(
    login.call("search", { keywords: "a" }),
    (error) => error.code === "LOGIN_REQUIRED",
  );
  const malformed = mockApi(() => response("not json"));
  await assert.rejects(
    malformed.call("search", { keywords: "a" }),
    (error) => error.code === "INVALID_RESPONSE",
  );
  const offline = createNeteaseClient({
    fetch: async () => {
      throw new TypeError("failed");
    },
  });
  await assert.rejects(
    offline.call("search", { keywords: "a" }),
    (error) => error.code === "NETWORK_ERROR",
  );
});

test("home retains real partial data when one recommendation endpoint fails", async () => {
  const api = mockApi(({ uri }) => {
    if (uri === "/api/personalized/playlist")
      return response({ code: 200, result: [{ id: 1, name: "Real mix" }] });
    return response({ code: 500 });
  });
  const home = await api.call("home");
  assert.equal(home.playlists[0].name, "Real mix");
  assert.deepEqual(home.tracks, []);
  assert.deepEqual(home.daily, []);
});

test("home refresh replaces fixed personalized results with genuinely unseen discovery pages", async () => {
  const offsets = [];
  const original = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: `Personal ${i + 1}` }));
  const api = mockApi(({ uri, data }) => {
    if (uri === "/api/personalized/playlist")
      return response({ code: 200, result: original });
    if (uri === "/api/playlist/list") {
      offsets.push(data.offset);
      return response({
        code: 200,
        more: true,
        playlists: Array.from({ length: 30 }, (_, i) => ({
          id: 101 + data.offset + i, name: `Discover ${101 + data.offset + i}`,
        })),
      });
    }
    return response({ code: 200, result: [] });
  });
  const initial = await api.call("home");
  const refreshed = await api.call("home", { refresh: true, excludePlaylistIds: initial.playlists.map((p) => p.id) });
  assert.equal(refreshed.playlists.length, 10);
  assert.ok(refreshed.playlists.every((p) => !initial.playlists.some((old) => old.id === p.id)));
  assert.deepEqual(refreshed.recommendationRefresh, {
    changed: true, newCount: 10, source: "discover",
    message: "个性推荐暂未更新，已换入 10 个网易云发现歌单",
  });
  const again = await api.call("home", { refresh: true });
  assert.ok(again.playlists.every((p) => !refreshed.playlists.some((old) => old.id === p.id)));
  assert.deepEqual(offsets, [0, 30]);
});

test("signed-in refresh asks the real homepage to refresh and normalizes recommendation resources", async () => {
  let homepageCalls = 0;
  const api = mockApi(({ uri, data }) => {
    if (uri === "/api/personalized/playlist")
      return response({ code: 200, result: [{ id: 1, name: "Old" }] });
    if (uri === "/api/homepage/block/page") {
      homepageCalls++;
      assert.equal(data.refresh, true);
      return response({ code: 200, data: { blocks: [
        { blockCode: "HOMEPAGE_BLOCK_PLAYLIST_RCMD", creatives: [{ resources: [
          { resourceType: "playlist", resourceId: "900", uiElement: {
            mainTitle: { title: "新的个性歌单" }, image: { imageUrl: "http://p1.music.126.net/new.jpg" },
            subTitle: { title: "为你推荐" },
          }, resourceExtInfo: { playCount: 42 } },
          { resourceType: "list", resourceId: 900, uiElement: { mainTitle: { title: "Duplicate" } } },
          { resourceType: "song", resourceId: 901 },
          { resourceType: "playlist", resourceId: "bad" },
        ] }] },
        { blockCode: "HOMEPAGE_BLOCK_TOPLIST", creatives: [{ resources: [
          { resourceType: "playlist", resourceId: 902 },
        ] }] },
      ] } });
    }
    if (uri === "/api/playlist/list") return response({ code: 200, playlists: [], more: false });
    return response({ code: 200, result: [], data: { dailySongs: [] } });
  }, { getCookie: async () => "MUSIC_U=test-session" });
  await api.call("home");
  assert.equal(homepageCalls, 0, "ordinary loads keep the lightweight route");
  const refreshed = await api.call("home", { refresh: true });
  assert.equal(homepageCalls, 1);
  assert.deepEqual(refreshed.playlists.map((p) => p.id), [900]);
  assert.equal(refreshed.playlists[0].name, "新的个性歌单");
  assert.equal(refreshed.playlists[0].artwork, "https://p1.music.126.net/new.jpg");
  assert.equal(refreshed.playlists[0].playCount, 42);
  assert.equal(refreshed.recommendationRefresh.source, "personalized");
  assert.equal(refreshed.recommendationRefresh.newCount, 1);
});

test("refresh cannot masquerade as changed when upstream only reorders the same playlists", async () => {
  let reversed = false;
  const original = [{ id: 10, name: "One" }, { id: 20, name: "Two" }];
  const api = mockApi(({ uri }) => {
    if (uri === "/api/personalized/playlist")
      return response({ code: 200, result: reversed ? [...original].reverse() : original });
    if (uri === "/api/playlist/list") return response({ code: 200, playlists: original, more: false });
    return response({ code: 200, result: [] });
  });
  const initial = await api.call("home");
  reversed = true;
  const refreshed = await api.call("home", { refresh: true });
  assert.equal(refreshed.recommendationRefresh.changed, false);
  assert.equal(refreshed.recommendationRefresh.newCount, 0);
  assert.match(refreshed.recommendationRefresh.message, /没有返回新推荐/);
  assert.deepEqual(refreshed.playlists, initial.playlists, "retain cards and their order when no new IDs exist");
});

test("refresh retains fresh personalized records if the discovery supplement fails", async () => {
  let generation = 0;
  const api = mockApi(({ uri }) => {
    if (uri === "/api/personalized/playlist")
      return response({ code: 200, result: [{ id: ++generation, name: "Personal" }] });
    return response({ code: 503 });
  });
  await api.call("home");
  const refreshed = await api.call("home", { refresh: true });
  assert.deepEqual(refreshed.playlists.map((p) => p.id), [2]);
  assert.equal(refreshed.recommendationRefresh.changed, true);
  assert.equal(refreshed.recommendationRefresh.source, "personalized");
});

test("renderer-supplied exclusions survive a new client and prevent repeated cards", async () => {
  const api = mockApi(({ uri }) => {
    if (uri === "/api/personalized/playlist") return response({ code: 200, result: [{ id: 7 }, { id: 8 }] });
    if (uri === "/api/playlist/list") return response({ code: 200, playlists: [{ id: 7 }, { id: 8 }, { id: 9 }], more: false });
    return response({ code: 200, result: [] });
  });
  const refreshed = await api.call("home", { refresh: true, excludePlaylistIds: [7, "8", "bad", -1, null] });
  assert.deepEqual(refreshed.playlists.map((p) => p.id), [9]);
  assert.equal(refreshed.recommendationRefresh.newCount, 1);
});

test("discover refresh advances real playlist pages and removes overlaps", async () => {
  const offsets = [];
  const api = mockApi(({ uri, data }) => {
    if (uri === "/api/playlist/list") {
      offsets.push(data.offset);
      return response({ code: 200, more: true, playlists: Array.from({ length: 30 }, (_, i) => ({ id: data.offset + i + 1 })) });
    }
    return response({ code: 200, data: [] });
  });
  const initial = await api.call("discover");
  const refreshed = await api.call("discover", { refresh: true });
  assert.deepEqual(offsets, [0, 30]);
  assert.equal(refreshed.playlists.length, 30);
  assert.equal(refreshed.playlists[0].id, 31);
  assert.ok(refreshed.playlists.every((p) => !initial.playlists.some((old) => old.id === p.id)));
  assert.equal(refreshed.recommendationRefresh.changed, true);
});

test("a late discover validation cannot rewind the cursor advanced by a manual refresh", async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const offsets = [];
  const api = mockApi(async ({ uri, data }) => {
    if (uri !== "/api/playlist/list") return response({ data: [] });
    offsets.push(data.offset);
    if (offsets.length === 2) {
      started.resolve();
      await release.promise;
    }
    return response({ more: true, playlists: Array.from({ length: 30 }, (_, i) => ({ id: data.offset + i + 1 })) });
  });
  await api.call("discover");
  const late = api.call("discover");
  await started.promise;
  await api.call("discover", { refresh: true });
  release.resolve();
  await late;
  await api.call("discover", { refresh: true });
  assert.deepEqual(offsets, [0, 0, 30, 60]);
});

test("recommendation history resets on account changes", async () => {
  let cookie = "";
  const offsets = [];
  const api = mockApi(({ uri, data }) => {
    if (uri === "/api/personalized/playlist") return response({ code: 200, result: [{ id: 1 }] });
    if (uri === "/api/playlist/list") {
      offsets.push(data.offset);
      return response({ code: 200, playlists: [{ id: 100 + data.offset }], more: false });
    }
    return response({ code: 200, result: [], data: { dailySongs: [], blocks: [] } });
  }, { getCookie: async () => cookie });
  await api.call("home");
  await api.call("home", { refresh: true });
  cookie = "MUSIC_U=different-account";
  const refreshed = await api.call("home", { refresh: true });
  assert.ok(refreshed.playlists.some((p) => p.id === 1), "old account history must not remove the new account's recommendations");
  assert.deepEqual(offsets, [0, 0]);
});

test("profile uses the original account route fallback and treats an expired session as signed out", async () => {
  const api = mockApi(
    ({ uri }) => {
      if (uri === "/api/w/nuser/account/get")
        return response({ code: 200, profile: null });
      assert.equal(uri, "/api/nuser/account/get");
      return response({
        code: 200,
        profile: {
          userId: 55,
          nickname: "User",
          avatarUrl: "http://p1.music.126.net/user.jpg",
        },
      });
    },
    { getCookie: async () => "MUSIC_U=session" },
  );
  assert.deepEqual(await api.call("profile"), {
    userId: 55,
    nickname: "User",
    avatarUrl: "https://p1.music.126.net/user.jpg",
    signature: "",
    vip: false,
  });
  const expired = mockApi(() => response({ code: 301 }), {
    getCookie: async () => "MUSIC_U=expired",
  });
  assert.equal(await expired.call("profile"), null);
});

test("discover returns hot playlists and new songs using their real endpoint response shapes", async () => {
  const api = mockApi(({ uri, data }) => {
    if (uri === "/api/playlist/list")
      return response({ code: 200, playlists: [{ id: 8, name: "Hot" }] });
    assert.equal(uri, "/api/v1/discovery/new/songs");
    if (!data) return response("");
    return response({ code: 200, data: [{ id: 5, name: "New" }] });
  });
  const found = await api.call("discover");
  assert.equal(found.playlists[0].id, 8);
  assert.equal(found.tracks[0].id, 5);
});

test("unknown actions, malformed IDs and blank search cannot trigger arbitrary requests", async () => {
  const api = mockApi(() => {
    throw new Error("must not fetch");
  });
  for (const action of ["__proto__", "constructor", "https://example.com"])
    await assert.rejects(
      api.call(action),
      (error) => error.code === "INVALID_ACTION",
    );
  await assert.rejects(
    api.call("playlist", { id: "../secret" }),
    (error) => error.code === "INVALID_ARGUMENT",
  );
  assert.deepEqual(await api.call("search", { keywords: "  " }), {
    tracks: [],
    playlists: [],
    total: 0,
  });
});

function mediaFixture(options = {}) {
  const calls = [];
  const api = mockApi(({ uri, data }) => {
    const id = data.id ?? JSON.parse(data.ids)[0];
    const sequence = calls.push({ uri, id, quality: data.level });
    return uri === "/api/song/lyric/v1"
      ? response({ lrc: { lyric: "[00:01]line " + sequence } })
      : response({ data: [{ id, url: "https://cdn.example/" + sequence }] });
  }, options);
  return { calls, api };
}

test("signed warmups use the normalized id and quality, with a non-sliding eight-minute TTL", t => {
  let clock = 1000000;
  t.mock.method(Date, "now", () => clock);
  const { calls, api } = mediaFixture();
  const warm = (id, quality) => api.call("stream", { id, quality, prefetch: true });
  return (async () => {
    const first = await warm(42, "lossless");
    assert.equal(first.expiresAt, clock + 8 * 60 * 1000);
    assert.notEqual((await warm(42, "standard")).url, first.url);
    assert.notEqual((await warm(43, "lossless")).url, first.url);
    clock += 8 * 60 * 1000 - 1;
    assert.deepEqual(await warm("42", "flac"), first);
    assert.equal(calls.length, 3);
    clock++;
    assert.notEqual((await warm(42, "lossless")).url, first.url);
    assert.equal(calls.length, 4);
  })();
});

test("foreground playback joins a pending prefetch and consumes the URL before any media error", async () => {
  const { calls, api } = mediaFixture();
  const [warm, repeated, playback] = await Promise.all([
    api.call("stream", { id: 8, prefetch: true }),
    api.call("stream", { id: 8, prefetch: true }),
    api.call("stream", { id: 8 }),
  ]);
  assert.equal(calls.length, 1);
  assert.equal(playback.url, warm.url);
  assert.equal(repeated.url, warm.url);
  assert.equal(playback.cached, true);
  assert.notEqual((await api.call("stream", { id: 8 })).url, playback.url);
  const replacement = await api.call("stream", { id: 8, prefetch: true });
  const retry = await api.call("stream", { id: 8, fresh: true });
  assert.notEqual(retry.url, replacement.url);
  assert.equal(retry.cached, undefined);
});

test("stream LRU is bounded and a quality change invalidates every previous selection", async () => {
  const { api, calls } = mediaFixture();
  const warm = id => api.call("stream", { id, prefetch: true });
  const first = await warm(1);
  for (let id = 2; id <= 9; id++) await warm(id);
  assert.notEqual((await warm(1)).url, first.url);
  await api.call("clearStreams");
  await warm(9);
  assert.equal(calls.length, 11);
});

test("rights errors and transient lyric errors are evicted and can be retried", async () => {
  let streams = 0, lyrics = 0;
  const api = mockApi(({ uri }) => {
    if (uri === "/api/song/lyric/v1") {
      if (++lyrics === 1) throw new Error("offline");
      return response({ nolyric: true });
    }
    return response({ data: [{ id: 5, url: ++streams === 1 ? null : "https://cdn.example/5" }] });
  });
  const args = { id: 5, prefetch: true };
  await assert.rejects(api.call("stream", args), { code: "NO_PLAYABLE_SOURCE" });
  await assert.rejects(api.call("lyrics", args), { code: "NETWORK_ERROR" });
  assert.equal((await api.call("stream", args)).url, "https://cdn.example/5");
  assert.deepEqual(await api.call("lyrics", args), []);
  assert.deepEqual(await api.call("lyrics", args), []);
  assert.equal(lyrics, 2);
  assert.equal(streams, 2);
});

test("lyric consumers share pending and parsed lines and promote hits in a 60-entry LRU", async () => {
  const { api, calls } = mediaFixture();
  const read = id => api.call("lyrics", { id });
  const [warm, mini, desktop] = await Promise.all([
    api.call("lyrics", { id: 1, prefetch: true }), read("1"), read(1),
  ]);
  assert.equal(warm, mini);
  assert.equal(warm, desktop);
  assert.equal(calls.length, 1);
  const second = await read(2);
  for (let id = 3; id <= 60; id++) await read(id);
  assert.equal(await read(1), warm);
  await read(61);
  assert.equal(await read(1), warm);
  assert.notDeepEqual(await read(2), second);
  assert.equal(calls.length, 62);
});

test("account changes and explicit logout isolate cached lyrics and streams", async () => {
  let cookie = "MUSIC_U=one";
  const { api, calls } = mediaFixture({ getCookie: async () => cookie });
  const warm = () => Promise.all(["stream", "lyrics"].map(action => api.call(action, { id: 42, prefetch: true })));
  await warm();
  await warm();
  assert.equal(calls.length, 2);
  cookie = "MUSIC_U=two";
  await warm();
  assert.equal(calls.length, 4);
  await api.call("logout");
  await warm();
  assert.equal(calls.length, 6);
  cookie = "";
  await warm();
  assert.equal(calls.length, 8);
});

test("late playback and lyric responses cannot escape logout or repopulate a new session", async () => {
  let count = 0;
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const api = mockApi(async ({ uri }) => {
    const n = ++count;
    if (n === 2) started.resolve();
    if (n <= 2) await pending.promise;
    return uri === "/api/song/lyric/v1"
      ? response({ lrc: { lyric: "[00:01]" + n } })
      : response({ data: [{ id: 4, url: "https://cdn.example/" + n }] });
  });
  const warm = () => ["stream", "lyrics"].map(action => api.call(action, { id: 4, prefetch: true }));
  const old = warm();
  await started.promise;
  api.resetAccount();
  const [stream, lines] = await Promise.all(warm());
  pending.resolve();
  await Promise.all(old.map(request => assert.rejects(request, { code: "ACCOUNT_CHANGED" })));
  const [current, lyrics] = await Promise.all(warm());
  assert.equal(current.url, stream.url);
  assert.equal(lyrics, lines);
  assert.equal(count, 4);
});

test("Electron media hits need zero cookie-store or network reads until a session event", async () => {
  let changed, reads = 0;
  const { api, calls } = mediaFixture({
    getCookie: async () => { reads++; return "MUSIC_U=session"; },
    onAccountChange: reset => { changed = reset; },
  });
  const args = { id: 41, prefetch: true };
  const [signed, lyrics] = await Promise.all([api.call("stream", args), api.call("lyrics", args)]);
  assert.equal(reads, 1, "simultaneous misses share one cookie read");
  const stream = await api.call("stream", { id: 41 });
  assert.equal(stream.url, signed.url);
  assert.equal(stream.cached, true);
  assert.equal(await api.call("lyrics", { id: 41 }), lyrics);
  assert.equal(reads, 1);
  assert.equal(calls.length, 2);
  changed();
  assert.notEqual(await api.call("lyrics", { id: 41 }), lyrics);
  assert.equal(reads, 2);
  assert.equal(calls.length, 3);
});

test("a delayed cookie read cannot revive a logged-out account or clobber a replacement session", async () => {
  const old = Promise.withResolvers();
  let reads = 0;
  const { api, calls } = mediaFixture({
    getCookie: () => ++reads === 1 ? old.promise : Promise.resolve("MUSIC_U=new"),
    onAccountChange() {},
  });
  const first = api.call("lyrics", { id: 3, prefetch: true });
  await api.call("logout");
  const current = await api.call("lyrics", { id: 3 });
  old.resolve("MUSIC_U=old");
  await assert.rejects(first, { code: "ACCOUNT_CHANGED" });
  assert.equal(await api.call("lyrics", { id: 3 }), current);
  assert.equal(calls.length, 1);
});

test("quality change during cookie lookup retires the pending stream only", async () => {
  const pending = Promise.withResolvers();
  const { api, calls } = mediaFixture({ getCookie: () => pending.promise });
  const args = { id: 7, quality: "standard", prefetch: true };
  const warm = api.call("stream", args);
  const lines = api.call("lyrics", args);
  await api.call("clearStreams");
  pending.resolve("");
  assert.equal(await warm, undefined);
  assert.equal(await lines, await api.call("lyrics", args));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].uri, "/api/song/lyric/v1");
  assert.equal((await api.call("stream", { id: 7, quality: "lossless" })).quality, "lossless");
});

test("idle cancellation aborts speculative transport only, never a foreground join or completed hit", async () => {
  const started = Promise.withResolvers();
  const paused = Promise.withResolvers();
  const requests = [];
  const api = mockApi(async ({ uri, data }, { init }) => {
    const id = data.id ?? JSON.parse(data.ids)[0];
    requests.push({ uri, signal: init.signal });
    if (id === 5) {
      if (requests.length === 3) started.resolve();
      await paused.promise;
    }
    return uri === "/api/song/lyric/v1" ? response({ nolyric: true })
      : response({ data: [{ id, url: "https://cdn.example/" + id }] });
  }, { onAccountChange() {} });
  const completed = await api.call("lyrics", { id: 4, prefetch: true });
  const warm = api.call("stream", { id: 5, prefetch: true });
  const lyric = api.call("lyrics", { id: 5, prefetch: true });
  await started.promise;
  const playback = api.call("stream", { id: 5 });
  await api.call("cancelPreloads");
  assert.deepEqual(requests.map(r => r.signal.aborted), [false, false, true]);
  paused.resolve();
  await assert.rejects(lyric, { name: "AbortError" });
  assert.equal((await warm).url, (await playback).url);
  assert.equal(await api.call("lyrics", { id: 4 }), completed);
  assert.equal(requests.length, 3);
  await api.call("lyrics", { id: 5 });
  assert.equal(requests.length, 4, "the aborted entry was evicted");
});

test("a replaced in-flight stream cannot remove or poison the new quality cache", async () => {
  const started = Promise.withResolvers();
  const old = Promise.withResolvers();
  let calls = 0;
  const api = mockApi(async () => {
    const n = ++calls;
    if (n === 1) {
      started.resolve();
      await old.promise;
    }
    return response({ data: [{ id: 5, url: "https://cdn.example/" + n }] });
  }, { onAccountChange() {} });
  const args = { id: 5, prefetch: true };
  const first = api.call("stream", args);
  await started.promise;
  await api.call("clearStreams");
  const second = await api.call("stream", args);
  old.resolve();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal((await api.call("stream", { id: 5 })).url, second.url);
  assert.equal(calls, 2);
});

test("only the latest playback selection survives rapid skips, including a late rejection for the same id", async () => {
  const requests = [];
  const api = mockApi(async ({ data }, { init }) => {
    const id = JSON.parse(data.ids)[0];
    const gate = Promise.withResolvers();
    const n = requests.push({ id, signal: init.signal, gate });
    await gate.promise;
    return response({ data: [{ id, url: "https://cdn.example/" + n }] });
  }, { onAccountChange() {} });
  const play = id => api.call("stream", { id, playback: true });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const first = play(7);
  await turn();
  const second = play(8);
  await turn();
  const latest = play(7);
  const duplicate = play("7");
  await turn();
  assert.deepEqual(requests.map(r => r.id), [7, 8, 7]);
  assert.deepEqual(requests.map(r => r.signal.aborted), [true, true, false]);
  requests[0].gate.reject(new Error("late failure"));
  requests[1].gate.resolve();
  await Promise.all([first, second].map(request => assert.rejects(request, { name: "AbortError" })));
  const joined = play(7);
  await api.call("cancelPreloads");
  assert.equal(requests[2].signal.aborted, false, "minimizing preserves active playback");
  requests[2].gate.resolve();
  const streams = await Promise.all([latest, duplicate, joined]);
  assert.deepEqual(streams.map(s => s.url), Array(3).fill("https://cdn.example/3"));
  assert.equal(requests.length, 3);
});

test("pause and quality changes cancel active playback before and after its network request starts", async () => {
  for (const action of ["cancelPreloads", "clearStreams"]) {
    const cookies = Promise.withResolvers();
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    let calls = 0;
    const api = mockApi(async (_request, { init }) => {
      if (++calls === 1) {
        started.resolve(init.signal);
        await gate.promise;
      }
      return response({ data: [{ id: 1, url: "https://cdn.example/" + calls }] });
    }, { getCookie: () => cookies.promise });
    const play = () => api.call("stream", { id: 1, playback: true });
    const first = play();
    await api.call(action, { playback: true });
    cookies.resolve("");
    await assert.rejects(first, { name: "AbortError" });
    assert.equal(calls, 0);
    const second = play();
    const signal = await started.promise;
    await api.call(action, { playback: true });
    assert.equal(signal.aborted, true);
    const retry = await play();
    gate.resolve();
    await assert.rejects(second, { name: "AbortError" });
    assert.equal(retry.url, "https://cdn.example/2");
  }
});

test("clearing quality cancels every outstanding URL lookup and keeps completed lyrics", async () => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const signals = [];
  const api = mockApi(async ({ uri }, { init }) => {
    if (uri === "/api/song/lyric/v1") return response({ nolyric: true });
    if (signals.push(init.signal) === 2) started.resolve();
    await gate.promise;
    return response({ data: [] });
  });
  const lyrics = await api.call("lyrics", { id: 3 });
  const lookups = [api.call("stream", { id: 3 }), api.call("stream", { id: 4, prefetch: true })];
  await started.promise;
  await api.call("clearStreams");
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true]);
  gate.resolve();
  await Promise.all(lookups.map(request => assert.rejects(request, { name: "AbortError" })));
  assert.equal(await api.call("lyrics", { id: 3 }), lyrics);
});

test("detecting a cookie change during playback keeps the new user's first selection", async () => {
  let cookie = "MUSIC_U=one";
  const { api, calls } = mediaFixture({ getCookie: () => cookie });
  const previous = await api.call("stream", { id: 7, prefetch: true });
  cookie = "MUSIC_U=two";
  const play = () => api.call("stream", { id: 7, playback: true });
  const [first, duplicate] = await Promise.all([play(), play()]);
  assert.notEqual(first.url, previous.url);
  assert.equal(first.url, duplicate.url);
  assert.equal(calls.length, 2);
});

test("identical reads share only in-flight work, while mutations and radio requests remain distinct", async () => {
  const calls = [];
  const api = mockApi(({ uri }) => {
    calls.push(uri);
    return response({ result: { songs: [] } });
  }, { getCookie: async () => "MUSIC_U=one" });
  const read = () => api.call("search", { keywords: "a" });
  await Promise.all([read(), read(), read()]);
  assert.equal(calls.length, 1);
  await read();
  assert.equal(calls.length, 2);
  await Promise.all([api.call("fm"), api.call("fm"), api.call("like", { id: 1 }), api.call("like", { id: 1 })]);
  assert.equal(calls.length, 6);
});

test("HTTP error bodies are released and read failures remain distinguishable from malformed data", async () => {
  let released = 0;
  const server = createNeteaseClient({ fetch: async () => ({
    ok: false, status: 503,
    body: { async cancel() { released++; throw new Error("already closed"); } },
  }) });
  await assert.rejects(server.call("lyrics", { id: 5 }), { code: "503" });
  assert.equal(released, 1);
  for (const [name, code] of [["TypeError", "NETWORK_ERROR"], ["TimeoutError", "TIMEOUT"], ["AbortError", "TIMEOUT"]]) {
    const api = createNeteaseClient({ fetch: async () => ({
      ok: true, async text() { throw Object.assign(new Error("body"), { name }); },
    }) });
    await assert.rejects(api.call("stream", { id: 1 }), { code });
  }
});

test("canceling a warmup clears its deadline synchronously even if the transport settles late", async t => {
  const deadlines = new Set();
  t.mock.method(globalThis, "setTimeout", callback => { deadlines.add(callback); return callback; });
  t.mock.method(globalThis, "clearTimeout", callback => deadlines.delete(callback));
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const api = createNeteaseClient({ fetch: async () => {
    started.resolve();
    await gate.promise;
    return response({ nolyric: true });
  } });
  const warm = api.call("lyrics", { id: 12, prefetch: true });
  await started.promise;
  assert.equal(deadlines.size, 1);
  api.cancelPreloads();
  assert.equal(deadlines.size, 0);
  gate.resolve();
  await assert.rejects(warm, { name: "AbortError" });
});

test("a request deadline also covers a stalled body and is cleared after either outcome", async t => {
  const deadlines = new Map();
  t.mock.method(globalThis, "setTimeout", (callback, ms) => {
    const handle = { ms };
    deadlines.set(handle, callback);
    return handle;
  });
  t.mock.method(globalThis, "clearTimeout", handle => deadlines.delete(handle));
  const started = Promise.withResolvers();
  let stall = true;
  const api = createNeteaseClient({ timeout: 1234, fetch: async (_url, { signal }) => ({
    ok: true,
    text() {
      if (!stall) return '{"nolyric":true}';
      started.resolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("body interrupted")), { once: true });
      });
    },
  }) });
  const request = api.call("lyrics", { id: 42 });
  await started.promise;
  assert.equal(deadlines.size, 1);
  const [[handle, expire]] = deadlines;
  assert.equal(handle.ms, 1234);
  expire();
  await assert.rejects(request, { code: "TIMEOUT" });
  assert.equal(deadlines.size, 0);
  stall = false;
  assert.deepEqual(await api.call("lyrics", { id: 42 }), []);
  assert.equal(deadlines.size, 0);
});
