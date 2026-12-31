import type { GlassNoteBridge, PlaylistDetail, Track } from "./types";

type Api = GlassNoteBridge["api"];
const pageSize = 500;

// Advance by ID slots, not by the number of song records the service returned.
// Deleted tracks can leave gaps in an otherwise complete page.
export async function loadPlaylist(api: Api, id: Track["id"]): Promise<PlaylistDetail> {
  type Page = PlaylistDetail & { nextOffset?: number | null };
  const first = await api<Page>("playlist", { id, offset: 0, limit: pageSize });
  const tracks = [...first.tracks];
  const total = first.total ?? (first.playlist.trackCount || tracks.length);
  let page = first;
  let offset = 0;
  while (offset < total) {
    const next = page.nextOffset === undefined ? offset + pageSize : page.nextOffset;
    if (next === null || next >= total) break;
    if (!Number.isSafeInteger(next) || next <= offset) throw new Error("歌单分页异常，请重试。");
    offset = next;
    page = await api<Page>("playlist", { id, offset, limit: pageSize });
    tracks.push(...page.tracks);
  }
  return { playlist: first.playlist, tracks, total };
}

// Publish only after the entire membership list has been hydrated. A failed
// batch must never turn a cached collection into a partial one.
export async function loadLikedTracks(api: Api, uid: number, previous: Track[], active: () => boolean) {
  const ids = [...new Set(await api<number[]>("likes", { uid }))];
  const songs = new Map(previous.map(track => [String(track.id), track]));
  for (let i = 0; i < ids.length; i += pageSize) {
    if (!active()) return;
    const batch = await api<Track[]>("songs", { ids: ids.slice(i, i + pageSize) });
    for (const track of batch) songs.set(String(track.id), track);
  }
  return ids.map(id => {
    const song = songs.get(String(id));
    if (!song) throw new Error("部分歌曲信息暂时无法获取。");
    return song;
  });
}
