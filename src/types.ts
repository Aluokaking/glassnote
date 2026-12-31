export interface Track {
  id: number | string;
  name: string;
  artist: string;
  album: string;
  artwork: string;
  duration: number;
  albumId?: number;
  artistId?: number;
  artists?: { name: string; id?: number }[];
  localPath?: string;
  url?: string;
  fee?: number;
}
export interface Playlist {
  id: number | string;
  name: string;
  artwork: string;
  description?: string;
  creator?: string;
  trackCount?: number;
  playCount?: number;
}
export interface Profile {
  userId: number;
  nickname: string;
  avatarUrl: string;
  signature?: string;
  vip?: boolean;
}
export interface LyricWord {
  text: string;
  start: number;
  duration: number;
}
export interface LyricLine {
  time: number;
  end?: number;
  text: string;
  translation?: string;
  romanization?: string;
  words?: LyricWord[];
}
export interface HomeData {
  playlists: Playlist[];
  tracks: Track[];
  daily?: Track[];
  recommendationRefresh?: {
    changed: boolean;
    newCount: number;
    source: "personalized" | "mixed" | "discover";
    message: string;
  };
}
export interface SearchResult {
  tracks: Track[];
  playlists: Playlist[];
  total: number;
}
export interface PlaylistDetail {
  playlist: Playlist;
  tracks: Track[];
  total?: number;
}
export interface StreamResult {
  url: string;
  unavailable?: boolean;
  allowAudioCapture?: boolean;
  quality?: string;
  trial?: boolean;
  message?: string;
  duration?: number;
  startOffset?: number;
}
export interface Preferences {
  theme: "dark" | "light" | "system";
  materialTheme: "classic" | "hover-liquid" | "liquid";
  glassPreset: "clear" | "balanced" | "frosted";
  sidebarWidth: number;
  fontScale: number;
  volume: number;
  quality: string;
  lyricTranslation: boolean;
  lyricRomanization: boolean;
  lyricGlass: boolean;
  desktopLyrics: boolean;
  desktopLyricsLocked: boolean;
  desktopLyricsFontSize: number;
  desktopLyricsTheme: "dark" | "light" | "follow";
  reduceMotion: boolean;
  closeToTray: boolean;
}
export type RepeatMode = "off" | "all" | "one";
export interface SavedState {
  preferences?: Partial<Preferences>;
  queue?: Track[];
  currentId?: string | number;
  currentIndex?: number;
  position?: number;
  shuffle?: boolean;
  repeat?: RepeatMode;
  liked?: Track[];
  recent?: Track[];
  local?: Track[];
  localRestorePending?: boolean;
}
export interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
  mini: boolean;
  minimized?: boolean;
  visible?: boolean;
}
export type DesktopLyricsCommand = "previous" | "play-pause" | "next" | "font-down" | "font-up";
export interface DesktopLyricsState {
  open: boolean;
  locked: boolean;
}
export interface DesktopLyricsFrame {
  theme: "dark" | "light";
  text: string;
  secondary: string;
  words?: LyricWord[];
  position: number;
  progress: number;
  duration: number;
  playing: boolean;
  reduceMotion: boolean;
  fontSize: number;
}
export interface GlassNoteBridge {
  desktopLyrics: {
    state(): Promise<DesktopLyricsState>;
    toggle(open?: boolean): Promise<DesktopLyricsState>;
    setLocked(locked: boolean): Promise<DesktopLyricsState>;
    resetPosition(): Promise<DesktopLyricsState>;
    update(payload: DesktopLyricsFrame): void;
    onState(handler: (state: DesktopLyricsState) => void): () => void;
    onCommand(handler: (action: DesktopLyricsCommand) => void): () => void;
  };
  api<T = unknown>(action: string, args?: Record<string, unknown>): Promise<T>;
  loadState(waitForLocal?: boolean): Promise<SavedState>;
  saveState(state: SavedState): Promise<void>;
  savePosition(position: number): Promise<void>;
  login(): Promise<Profile | null>;
  logout(): Promise<void>;
  importFiles(): Promise<Track[]>;
  window(
    action:
      | "minimize"
      | "maximize"
      | "close"
      | "fullscreen"
      | "restore"
      | "mini"
      | "state",
    fullscreen?: boolean,
  ): Promise<WindowState>;
  onMediaKey(handler: (action: string) => void): () => void;
  onWindowState(handler: (state: WindowState) => void): () => void;
  onStateFlush(handler: () => Promise<boolean>): () => void;
  openExternal(url: string): Promise<void>;
  version: string;
}
declare global {
  interface Window {
    glassnote?: GlassNoteBridge;
  }
}
