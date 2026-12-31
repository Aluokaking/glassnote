import type { GlassNoteBridge } from "./types";
const unavailable = async (): Promise<never> => {
  throw new Error("请从 GlassNote 桌面应用打开，以连接网易云音乐。");
};
const closed = async () => ({ open: false, locked: false });
const desktopLyrics: GlassNoteBridge["desktopLyrics"] = window.glassnote?.desktopLyrics ?? {
  state: closed,
  toggle: closed,
  setLocked: closed,
  resetPosition: closed,
  update: () => {},
  onState: () => () => {},
  onCommand: () => () => {},
};
export const bridge: GlassNoteBridge = window.glassnote ? { ...window.glassnote, desktopLyrics } : {
  desktopLyrics,
  api: unavailable,
  loadState: async () => ({}),
  saveState: async () => {},
  savePosition: async () => {},
  login: unavailable,
  logout: unavailable,
  importFiles: unavailable,
  window: async () => ({
    maximized: false,
    fullscreen: false,
    minimized: false,
    mini: false,
  }),
  onMediaKey: () => () => {},
  onWindowState: () => () => {},
  onStateFlush: () => () => {},
  openExternal: async (url) => {
    window.open(url, "_blank", "noopener,noreferrer");
  },
  version: "Dev",
};
export const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        "",
      )
    : String(error);
export const durationLabel = (seconds = 0) => {
  const n = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
};
export const countLabel = (count = 0) =>
  count >= 100000000
    ? `${(count / 100000000).toFixed(1)}亿`
    : count >= 10000
      ? `${Math.floor(count / 10000)}万`
      : String(count);
export const sameTrack = (
  a?: { id: string | number } | null,
  b?: { id: string | number } | null,
) => !!a && !!b && String(a.id) === String(b.id);
