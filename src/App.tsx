import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Search,
  House,
  Compass,
  Radio,
  Heart,
  ListMusic,
  LocateFixed,
  Clock3,
  FolderOpen,
  Settings2,
  ChevronLeft,
  ChevronRight,
  Play,
  Shuffle,
  Plus,
  LogIn,
  LogOut,
  Check,
  Sun,
  Moon,
  Monitor,
  X,
  Minus,
  Square,
  Copy,
  Calendar,
  PictureInPicture2,
  AudioLines,
  ArrowUpRight,
  RefreshCw,
  Disc3,
  Users,
  Music2,
  WifiOff,
  Headphones,
  Keyboard,
  Info,
  LoaderCircle,
  ChevronDown,
  Sparkles,
  Droplet,
  PanelLeft,
} from "lucide-react";
import { bridge, countLabel, durationLabel, messageOf } from "./bridge";
import { usePlayer } from "./player";
import { usePresence } from "./motion";
import { syncWindowVisibility } from "./window-visibility";
import { usePageCache } from "./usePageCache";
import { loadLikedTracks, loadPlaylist } from "./library";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import { QualitySelect } from "./QualitySelect";
import { LiquidTheme, useLiquidLayout } from "./LiquidTheme";
import { playbackGlass, type GlassPreset } from "./glass-presets";
import { GlassLayer } from "./vendor/liquid-glass/glass-layer";
import { refreshGlassPlane } from "./vendor/liquid-glass/engine";
import {
  Artwork,
  BottomPlayer,
  clearLyricsCache,
  DesktopLyricsControls,
  DesktopLyricsSync,
  EmptyState,
  IconButton,
  ImmersivePlayer,
  Loading,
  Lyrics,
  QueuePanel,
  TrackList,
  VolumeSlider,
} from "./components";
import type {
  HomeData,
  Playlist,
  PlaylistDetail,
  Profile,
  SearchResult,
  Track,
} from "./types";
type Route = {
  page:
    | "home"
    | "discover"
    | "search"
    | "liked"
    | "playlists"
    | "recent"
    | "local"
    | "radio"
    | "playlist"
    | "album"
    | "artist";
  id?: number | string;
  title?: string;
};
const navItems: { page: Route["page"]; label: string; icon: ReactNode }[] = [
  { page: "search", label: "搜索", icon: <Search /> },
  { page: "home", label: "首页", icon: <House /> },
  { page: "discover", label: "发现", icon: <Compass /> },
  { page: "radio", label: "私人漫游", icon: <Radio /> },
];
const libraryItems: typeof navItems = [
  { page: "liked", label: "喜欢的歌曲", icon: <Heart /> },
  { page: "playlists", label: "我的歌单", icon: <ListMusic /> },
  { page: "recent", label: "最近播放", icon: <Clock3 /> },
  { page: "local", label: "本地音乐", icon: <FolderOpen /> },
];
function Shortcut({ children, ctrl, alternate }: { children: string; ctrl?: boolean; alternate?: string }) {
  const chord = (key: string) => (
    <kbd className="shortcut-chord">
      {ctrl && <><kbd>Ctrl</kbd><span>+</span></>}
      <kbd>{key}</kbd>
    </kbd>
  );
  return (
    <span className="shortcut-hint">
      {chord(children)}
      {alternate && <><span>/</span>{chord(alternate)}</>}
    </span>
  );
}

type SearchType = "songs" | "playlists";
interface SearchPage extends SearchResult {
  offset: number;
}

function mergeResults<T extends { id: string | number }>(existing: T[], page: T[]) {
  const seen = new Set(existing.map(item => String(item.id)));
  const merged = existing.slice();
  for (const item of page) {
    const key = String(item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

function useSearch(notify: (message: string) => void) {
  const [term, setTerm] = useState("");
  const [searchType, setSearchType] = useState<SearchType>("songs");
  const [results, setResults] = useState<SearchPage | null>(null);
  const [searchError, setSearchError] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [moreLoading, setMoreLoading] = useState(false);
  // Even an A → B → A tab switch is a new request. Invalidate the previous
  // page synchronously, before another click or a late response can append it.
  const revision = useRef(0);
  const paging = useRef(false);
  useEffect(() => () => { revision.current++; }, []);
  const search = async (keywords: string, type = searchType, previous?: SearchPage) => {
    if (previous && paging.current) return;
    const request = ++revision.current;
    paging.current = !!previous;
    setMoreLoading(!!previous);
    if (!previous) {
      setTerm(keywords);
      setSearchType(type);
      setSearchError("");
      setResults(null);
      setSearchLoading(!!keywords);
    }
    if (!keywords) return;
    const offset = previous?.offset ?? 0;
    try {
      const data = await bridge.api<SearchResult>("search", { keywords, type, limit: 50, offset });
      if (revision.current !== request) return;
      // The endpoint counts raw entries, including overlap between pages.
      // An empty page is terminal even if the reported total is stale.
      const count = type === "songs" ? data.tracks.length : data.playlists.length;
      setResults({
        total: data.total,
        offset: count ? offset + count : data.total,
        tracks: mergeResults(previous?.tracks ?? [], data.tracks),
        playlists: mergeResults(previous?.playlists ?? [], data.playlists),
      });
    } catch (error) {
      if (revision.current !== request) return;
      if (previous) notify(messageOf(error));
      else setSearchError(messageOf(error));
    } finally {
      if (revision.current === request) {
        paging.current = false;
        setSearchLoading(false);
        setMoreLoading(false);
      }
    }
  };
  return { term, searchType, results, searchLoading, moreLoading, searchError, search };
}

export default function App() {
  const p = usePlayer();
  const [history, setHistory] = useState<Route[]>([{ page: "home" }]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const route = history[historyIndex];
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileReady, setProfileReady] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [settings, setSettings] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const closeSettings = useCallback(() => setSettings(false), []);
  const [panel, setPanel] = useState<string | null>(null);
  const [retainedPanel, setRetainedPanel] = useState<string | null>(null);
  const settingsPresence = usePresence(
    settings,
    180,
    p.reduceMotion,
  );
  const immersiveSurface = useRef<HTMLDivElement>(null);
  const [fullscreenExit, setFullscreenExit] = useState(false);
  const immersivePresence = usePresence(
    immersive,
    fullscreenExit ? 220 : 300,
    p.reduceMotion,
    immersiveSurface,
  );
  const panelPresence = usePresence(!!panel, 220, p.reduceMotion);
  const visiblePanel = panel ?? retainedPanel;
  useEffect(() => {
    if (panel) setRetainedPanel(panel);
  }, [panel]);
  const [windowState, setWindowState] = useState({
    maximized: false,
    fullscreen: false,
    mini: false,
  });
  const windowStateRevision = useRef(0);
  const immersiveOpen = immersive && !windowState.mini;
  // The title bar stays mounted while the player slides away. Its buttons
  // need the restored background in this commit, before the first exit frame.
  useLayoutEffect(() => {
    refreshGlassPlane(document.querySelector(".titlebar"));
  }, [immersiveOpen]);
  const fullscreenRequest = useRef(false);
  const closeImmersive = useCallback(() => {
    const leavingFullscreen = windowState.fullscreen || fullscreenRequest.current;
    setFullscreenExit(leavingFullscreen);
    setImmersive(false);
    if (leavingFullscreen) {
      // Exit native fullscreen in lockstep with the short full-bleed dissolve
      // so shrinking the window and leaving the player read as one gesture.
      void bridge.window("fullscreen", false).catch(error => p.notify(messageOf(error)));
    }
  }, [windowState.fullscreen, p.notify]);
  useEffect(() => {
    if (immersive || !immersivePresence.mounted) setFullscreenExit(false);
  }, [immersive, immersivePresence.mounted]);
  const [query, setQuery] = useState("");
  const { term, searchType, results, searchLoading, moreLoading, searchError, search } = useSearch(p.notify);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearchOnMount = useRef(false);
  const feed = route.page === "home" || route.page === "discover" ? route.page : "";
  const pageKey = route.page + ":" + (route.id ?? "");
  const detailKey = ["playlist", "album", "artist"].includes(route.page) && route.id != null && route.id !== "daily" ? pageKey : "";
  const { data: home, error: homeError, loading: homeLoading, load: fetchFeed, reset: resetFeeds } = usePageCache<HomeData>(feed, 2);
  const homeTracks = useMemo(() => home?.tracks.slice(0, 12) ?? [], [home?.tracks]);
  const { data: cachedDetail, error: detailError, loading: detailLoading, load: fetchDetail, reset: resetDetails } = usePageCache<PlaylistDetail>(detailKey, 12);
  const [library, setLibrary] = useState<Playlist[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [likesLoading, setLikesLoading] = useState(false);
  const [libraryError, setLibraryError] = useState("");
  const [radioTracks, setRadioTracks] = useState<Track[]>([]);
  const [radioLoading, setRadioLoading] = useState(false);
  const [radioError, setRadioError] = useState("");
  const [libraryGeneration, setLibraryGeneration] = useState(0);
  const [daily, setDaily] = useState<PlaylistDetail | null>(null);
  const detail = route.id === "daily" ? daily : cachedDetail;
  const detailMinutes = useMemo(() => Math.round(
    (detail?.tracks.reduce((sum, track) => sum + track.duration, 0) ?? 0) / 60,
  ), [detail?.tracks]);
  const visibleTracks = {
    home: homeTracks, discover: homeTracks, radio: radioError ? undefined : radioTracks,
    search: searchType === "songs" ? results?.tracks : undefined, playlists: undefined,
    liked: p.liked, local: p.local, recent: p.recent,
    playlist: detail?.tracks, album: detail?.tracks, artist: detail?.tracks,
  }[route.page];
  const currentId = p.current?.id;
  const canLocate = useMemo(() => currentId != null && visibleTracks?.some(track =>
    String(track.id) === String(currentId)), [currentId, visibleTracks]);
  const pageData = {
    home, discover: home, search: results, radio: radioTracks, playlists: library,
    liked: p.liked, local: p.local, recent: p.recent,
    playlist: detail, album: detail, artist: detail,
  }[route.page];
  useLayoutEffect(() => {
    refreshGlassPlane(document.querySelector(".bottom-player"));
  }, [pageKey, pageData]);
  const scrollOffsets = useRef(new Map<string, number>());
  const pageScroller = useRef<HTMLElement | null>(null);
  const pageRef = useCallback((node: HTMLElement | null) => {
    pageScroller.current = node;
    // Explicit search opens at the field. Avoid preparing lenses for the old
    // results viewport only to throw them away as soon as the field focuses.
    if (node) node.scrollTop = focusSearchOnMount.current ? 0 : scrollOffsets.current.get(pageKey) ?? 0;
  }, [pageKey]);
  const rememberScroll = useCallback(() => {
    if (!pageScroller.current) return;
    const offsets = scrollOffsets.current;
    offsets.delete(pageKey);
    offsets.set(pageKey, pageScroller.current.scrollTop);
    if (offsets.size > 24) offsets.delete(offsets.keys().next().value!);
  }, [pageKey]);
  const enterMini = useEffectEvent(() => {
    if (windowState.mini) return;
    rememberScroll();
    setImmersive(false);
  });
  const currentRoute = useRef(route);
  currentRoute.current = route;
  const [accountRevision, setAccountRevision] = useState(0);
  const resetPages = () => {
    resetFeeds();
    resetDetails();
    clearLyricsCache();
    scrollOffsets.current.clear();
    setRadioTracks([]);
    setAccountRevision(n => n + 1);
  };
  const [dailyLoading, setDailyLoading] = useState(false);
  const navigate = useCallback(
    (next: Route) => {
      if (next.page === route.page && next.id === route.id) return;
      rememberScroll();
      setHistory((h) => [...h.slice(0, historyIndex + 1), next]);
      setHistoryIndex((i) => i + 1);
    },
    [historyIndex, rememberScroll, route.page, route.id],
  );
  const stepHistory = (step: number) => {
    rememberScroll();
    setHistoryIndex(historyIndex + step);
  };
  const openPlaylist = (item: Playlist) =>
    navigate({ page: "playlist", id: item.id, title: item.name });
  const openAlbum = useCallback((id: number) => navigate({ page: "album", id }), [navigate]);
  const openArtist = useCallback((id: number) => navigate({ page: "artist", id }), [navigate]);
  const loadHome = useCallback(async (refresh = false) => {
    if (!feed) return;
    let announcement = "";
    const result = await fetchFeed(async (previous) => {
      const data = await bridge.api<HomeData>(feed, refresh ? {
        refresh: true,
        excludePlaylistIds: previous?.playlists.map(item => item.id) ?? [],
      } : undefined);
      announcement = data.recommendationRefresh?.message ?? "";
      return previous && data.recommendationRefresh?.changed === false ? previous : data;
    }, refresh);
    if (result && refresh && currentRoute.current === route && (result.error || announcement)) {
      p.notify(result.error || announcement);
    }
  }, [feed, fetchFeed, route, p.notify]);
  useEffect(() => {
    bridge
      .api<Profile | null>("profile")
      .then(setProfile)
      .catch(() => {})
      .finally(() => setProfileReady(true));
  }, []);
  useEffect(() => {
    void loadHome();
  }, [loadHome, accountRevision]);
  useEffect(() => {
    let live = true;
    let eventRevision = 0;
    const unsubscribe = bridge.onWindowState((state) => {
      eventRevision += 1;
      windowStateRevision.current += 1;
      syncWindowVisibility(state);
      if (state.mini) enterMini();
      setWindowState(state);
    });
    void bridge.window("state").then((state) => {
      if (live && eventRevision === 0) {
        syncWindowVisibility(state);
        setWindowState(state);
      }
    }).catch(() => {});
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  const toggleFullscreen = useCallback(async () => {
    if (fullscreenRequest.current) return;
    fullscreenRequest.current = true;
    try {
      const revision = windowStateRevision.current;
      const current = await bridge.window("state");
      if (windowStateRevision.current === revision) {
        windowStateRevision.current += 1;
        setWindowState(current);
      }
      const requestRevision = windowStateRevision.current;
      const state = await bridge.window("fullscreen", !current.fullscreen);
      if (windowStateRevision.current === requestRevision) {
        windowStateRevision.current += 1;
        setWindowState(state);
      }
    } catch {
      // The main process remains the source of truth if a transition fails.
      const revision = windowStateRevision.current;
      void bridge.window("state").then((state) => {
        if (windowStateRevision.current === revision) {
          windowStateRevision.current += 1;
          setWindowState(state);
        }
      }).catch(() => {});
    } finally {
      fullscreenRequest.current = false;
    }
  }, []);
  const login = async () => {
    if (loggingIn) return;
    setLoggingIn(true);
    try {
      const result = await bridge.login();
      if (result) {
        setProfile(result);
        setLibraryGeneration((g) => g + 1);
        resetPages();
        p.notify(`晚上好，${result.nickname}`);
      }
    } catch (e) {
      p.notify(messageOf(e));
    } finally {
      setLoggingIn(false);
    }
  };
  const logout = async () => {
    try {
      await bridge.logout();
      setProfile(null);
      resetPages();
      setLibrary([]);
      setDaily(null);
      p.setRemoteLiked([]);
      setLibraryGeneration((g) => g + 1);
      p.notify("已退出网易云账号");
    } catch (e) {
      p.notify(messageOf(e));
    }
  };
  useEffect(() => {
    if (!p.ready) return;
    if (!profile) {
      setLibrary([]);
      setLibraryLoading(false);
      setLikesLoading(false);
      setLibraryError("");
      return;
    }
    let active = true;
    setLibraryLoading(true);
    setLikesLoading(true);
    setLibraryError("");
    const before = p.liked;
    // A large favorites collection can need many batches. Show playlists as
    // soon as their own request finishes, independent of those batches.
    void bridge.api<Playlist[]>("library", { uid: profile.userId })
      .then(items => { if (active) setLibrary(items); })
      .catch(e => { if (active) setLibraryError(messageOf(e)); })
      .finally(() => { if (active) setLibraryLoading(false); });
    void loadLikedTracks(bridge.api, profile.userId, before, () => active)
      .then(tracks => { if (active && tracks) p.setRemoteLiked(tracks, before); })
      .catch(() => { if (active) p.notify("喜欢的歌曲同步失败，已保留本地收藏。"); })
      .finally(() => { if (active) setLikesLoading(false); });
    return () => {
      active = false;
    };
  }, [profile?.userId, libraryGeneration, p.ready, p.setRemoteLiked]);
  const loadDetail = useCallback(() => {
    const id = route.id;
    if (detailKey && id != null) void fetchDetail(() => route.page === "playlist"
      ? loadPlaylist(bridge.api, id) : bridge.api<PlaylistDetail>(route.page, { id }));
  }, [detailKey, fetchDetail, route.page, route.id]);
  useEffect(loadDetail, [loadDetail, accountRevision]);
  const clearSearch = () => {
    setQuery("");
    void search("");
    searchRef.current?.focus();
  };
  const focusSearch = useCallback(() => {
    const field = searchRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.select();
    field.scrollIntoView({ block: "nearest" });
  }, []);
  // Only explicit search commands should move focus. History and mini-player
  // returns restore the previous page position, even deep in the results.
  const openSearch = () => {
    if (searchRef.current) return focusSearch();
    focusSearchOnMount.current = true;
    if (windowState.mini) void bridge.window("mini");
    navigate({ page: "search" });
  };
  const firstResult = () => pageScroller.current?.querySelector<HTMLElement>(".track-row, .media-card");
  const returnToSearch = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowUp" || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey ||
      e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.target !== firstResult()) return;
    e.preventDefault();
    e.stopPropagation();
    focusSearch();
  };
  useLayoutEffect(() => {
    if (!focusSearchOnMount.current || windowState.mini || route.page !== "search") return;
    focusSearchOnMount.current = false;
    focusSearch();
  }, [route.page, windowState.mini, focusSearch]);
  const handleShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey) return;
    const target = e.target;
    if (target instanceof HTMLElement && (
      target.isContentEditable || target.closest("input:not([type=range]), textarea, select, [role=menu], [role=listbox]")
    )) return;
    // Leave native slider stepping to Chromium even when a modifier is held.
    if (target instanceof HTMLInputElement && e.key.startsWith("Arrow")) return;
    const command = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (command && key === ",") {
      e.preventDefault();
      if (e.repeat) return;
      if (windowState.mini) {
        void bridge.window("restore").then(state => {
          if (state.mini) return;
          setWindowState(state);
          setSettings(true);
        }).catch(error => p.notify(messageOf(error)));
      } else setSettings(v => !v);
      return;
    }
    if (settings) return;
    if (key === "escape") {
      // One keypress dismisses one layer, including during the dialog's exit.
      if (e.repeat || settingsPresence.mounted) return;
      if (immersive) closeImmersive();
      else if (!windowState.mini) setPanel(null);
      return;
    }
    if (e.shiftKey) return;
    if (command && (key === "k" || key === "f")) {
      e.preventDefault();
      if (e.repeat) return;
      if (immersive) closeImmersive();
      openSearch();
    } else if (e.ctrlKey && (key === "arrowup" || key === "arrowdown")) {
      e.preventDefault();
      const percent = Math.round(p.preferences.volume * 100);
      p.setVolume((percent + (key === "arrowup" ? 5 : -5)) / 100);
    } else if (e.ctrlKey && key === "l") {
      e.preventDefault();
      if (p.current && !e.repeat) void p.toggleLike(p.current);
    } else if (!e.metaKey && (key === "arrowleft" || key === "arrowright")) {
      e.preventDefault();
      const forward = key === "arrowright";
      if (e.ctrlKey) (forward ? p.next : p.previous)();
      else p.seekBy(forward ? 5 : -5);
    } else if (!command && key === "m") {
      e.preventDefault();
      if (!e.repeat) p.toggleMute();
    } else if (!command && e.code === "Space" && !(target instanceof HTMLButtonElement)) {
      e.preventDefault();
      if (!e.repeat) p.toggle();
    }
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleShortcut(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const playDaily = async () => {
    if (!profile) {
      void login();
      return;
    }
    setDailyLoading(true);
    try {
      const tracks = await bridge.api<Track[]>("daily");
      if (tracks.length) {
        const dailyDetail = {
          playlist: {
            id: "daily",
            name: "每日推荐",
            artwork: tracks[0].artwork,
            description: "每天，为你而来。",
          },
          tracks,
        };
        setDaily(dailyDetail);
        navigate({ page: "playlist", id: "daily", title: "每日推荐" });
        void p.play(tracks[0], tracks);
      } else p.notify("今天的推荐还没有准备好，稍后再来。");
    } catch (e) {
      p.notify(messageOf(e));
    } finally {
      setDailyLoading(false);
    }
  };
  const loadRadio = async (play = false) => {
    if (!profile) {
      void login();
      return;
    }
    setRadioLoading(true);
    setRadioError("");
    try {
      const tracks = await bridge.api<Track[]>("fm");
      setRadioTracks(tracks);
      if (play && tracks.length) void p.play(tracks[0], tracks);
    } catch (e) {
      setRadioError(messageOf(e));
    } finally {
      setRadioLoading(false);
    }
  };
  useEffect(() => {
    if (route.page === "radio" && profile && !radioLoading && !radioTracks.length) void loadRadio();
  }, [route.page, profile?.userId]);
  const playAll = (tracks: Track[], random = false) => {
    if (!tracks.length) return;
    if (random && !p.shuffle) p.toggleShuffle();
    const index = random ? Math.floor(Math.random() * tracks.length) : 0;
    void p.play(tracks[index], tracks, index);
  };
  const collectionHeading = (
    title: string,
    subtitle: string,
    tracks: Track[],
    icon?: ReactNode,
  ) => (
    <>
      <div className="collection-header">
        <div>
          <div className="eyebrow">你的音乐资料库</div>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </div>
        {icon && <div className="collection-emblem">{icon}</div>}
      </div>
      {tracks.length > 0 && (
        <div className="page-actions">
          <button className="primary-button" onClick={() => playAll(tracks)}>
            <Play size={16} fill="currentColor" />
            播放
          </button>
          <button
            className="secondary-button"
            onClick={() => playAll(tracks, true)}
          >
            <Shuffle size={16} />
            随机播放
          </button>
          <span className="muted">{tracks.length} 首歌曲</span>
        </div>
      )}
    </>
  );
  const errorView = (error: string, retry: () => void) => (
    <EmptyState icon={<WifiOff />} title="暂时没能连接上" description={error}>
      <button className="secondary-button" onClick={retry}>
        <RefreshCw size={15} />
        重试
      </button>
    </EmptyState>
  );
  const cards = (items: Playlist[], className = "") => (
    <div className={`media-grid ${className}`}>
      {items.map((item, index) => (
        <button
          // Both feeds share the same grid. Keep its glass and springs in
          // place while the image, caption and click target change together.
          key={feed ? index : item.id}
          className="media-card"
          title={item.name}
          onClick={() => openPlaylist(item)}
        >
          <div className="media-art">
            <Artwork key={item.artwork} src={item.artwork} name={item.name} eager={index < 10} />
            {!!item.playCount && (
              <span className="play-count">
                <Headphones size={11} />
                {countLabel(item.playCount)}
              </span>
            )}
            <span className="card-play">
              <Play size={20} fill="currentColor" />
            </span>
          </div>
          <strong>{item.name}</strong>
          <small>
            {item.creator ||
              (item.trackCount ? `${item.trackCount} 首歌曲` : "精选歌单")}
          </small>
        </button>
      ))}
    </div>
  );
  let content: ReactNode;
  if (route.page === "home" || route.page === "discover") {
    content = (
      <>
        <div className="home-heading">
          <h1>{route.page === "home" ? "首页" : "发现"}</h1>
          <IconButton
            label="刷新推荐"
            disabled={homeLoading}
            onClick={() =>
              void loadHome(true)
            }
          >
            <RefreshCw size={17} className={homeLoading ? "spin" : ""} />
          </IconButton>
        </div>
        <div className="quick-grid">
          <button
            className="quick-card daily"
            onClick={() => void playDaily()}
            disabled={dailyLoading}
          >
            <div className="quick-label">每天，都有新期待</div>
            <span className="calendar-icon-wrap">
              <Calendar size={46} strokeWidth={1.2} />
              <span className="calendar-number">{new Date().getDate()}</span>
            </span>
            <div className="quick-bottom">
              <div>
                <h3>每日推荐</h3>
                <p>{profile ? "为你的品味而来" : "登录，遇见今天的好音乐"}</p>
              </div>
              {dailyLoading ? (
                <LoaderCircle className="spin" size={25} />
              ) : (
                <Play size={25} fill="currentColor" />
              )}
            </div>
          </button>
          <button
            className="quick-card roaming"
            onClick={() => navigate({ page: "radio" })}
          >
            {home?.tracks[0]?.artwork && (
              <img
                src={home.tracks[0].artwork}
                alt=""
                className="quick-backdrop"
              />
            )}
            <div className="quick-label">不期而遇，刚好喜欢</div>
            <Radio size={45} strokeWidth={1.2} />
            <div className="quick-bottom">
              <div>
                <h3>私人漫游</h3>
                <p>让下一首，带你去远方</p>
              </div>
              <Play size={25} fill="currentColor" />
            </div>
          </button>
          <button
            className="quick-card favorites"
            onClick={() => navigate({ page: "liked" })}
          >
            <div className="quick-label">属于你的心动收藏</div>
            <Heart size={45} strokeWidth={1.2} />
            <div className="quick-bottom">
              <div>
                <h3>喜欢的音乐</h3>
                <p>
                  {p.liked.length
                    ? `${p.liked.length} 首，都是你的偏爱`
                    : "把每一次心动，留在这里"}
                </p>
              </div>
              <ChevronRight size={25} />
            </div>
          </button>
        </div>
        {homeLoading && !home ? (
          <>
            <div className="section-heading">
              <h2>为你精选</h2>
            </div>
            <div className="media-grid skeleton-grid">
              {Array.from({ length: 5 }, (_, i) => (
                <div className="skeleton-card" key={i}>
                  <div />
                  <span />
                  <span />
                </div>
              ))}
            </div>
          </>
        ) : homeError && !home ? (
          errorView(
            homeError,
            () =>
              void loadHome(),
          )
        ) : (
          <>
            {home?.playlists.length ? (
              <section>
                <div className="section-heading">
                  <h2>
                    {route.page === "home" ? "为你精选" : "值得一听的歌单"}
                  </h2>
                  <span className="recommendation-status">{homeLoading ? "正在换一批…" : "发现下一份喜欢"}</span>
                </div>
                {cards(
                  home.playlists.slice(0, route.page === "home" ? 10 : 30),
                )}
              </section>
            ) : null}
            {home?.tracks.length ? (
              <section>
                <div className="section-heading">
                  <h2>此刻，正流行</h2>
                  <button
                    className="text-link accent"
                    onClick={() => playAll(home.tracks)}
                  >
                    播放全部
                    <ChevronRight size={14} />
                  </button>
                </div>
                <TrackList
                  tracks={homeTracks}
                  onAlbum={openAlbum}
                  onArtist={openArtist}
                />
              </section>
            ) : null}
            {p.recent.length ? (
              <section>
                <div className="section-heading">
                  <h2>再听一遍</h2>
                  <button
                    className="text-link accent"
                    onClick={() => navigate({ page: "recent" })}
                  >
                    全部
                    <ChevronRight size={14} />
                  </button>
                </div>
                <div className="media-grid">
                  {p.recent.slice(0, 5).map((track) => (
                    <button
                      className="media-card"
                      title={track.name}
                      key={track.id}
                      onClick={() => void p.play(track, p.recent)}
                    >
                      <div className="media-art">
                        <Artwork src={track.artwork} name={track.name} />
                        <span className="card-play">
                          <Play fill="currentColor" size={20} />
                        </span>
                      </div>
                      <strong>{track.name}</strong>
                      <small>{track.artist}</small>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )}
      </>
    );
  } else if (route.page === "search") {
    content = (
      <>
        <h1>搜索</h1>
        <form
          className="search-form"
          onSubmit={(e) => {
            e.preventDefault();
            const keywords = query.trim();
            if (keywords) void search(keywords);
          }}
        >
          <Search size={21} />
          <input
            ref={searchRef}
            inputMode="search"
            enterKeyHint="search"
            maxLength={200}
            autoComplete="off"
            placeholder="歌曲、艺人、专辑或歌单"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!e.target.value && term) void search("");
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.altKey || e.shiftKey) return;
              if (e.ctrlKey || e.metaKey) {
                if (["k", "f"].includes(e.key.toLowerCase())) {
                  e.preventDefault();
                  focusSearch();
                }
              } else if (e.key === "Escape") {
                e.preventDefault();
                if (query) clearSearch();
                else e.currentTarget.blur();
              } else if (e.key === "ArrowDown" && results && query.trim() === term) {
                const first = firstResult();
                if (!first) return;
                e.preventDefault();
                first.focus({ preventScroll: true });
                first.scrollIntoView({ block: "nearest" });
              }
            }}
            aria-label="搜索网易云音乐"
            aria-keyshortcuts="Control+K Control+F"
          />
          {query && (
            <IconButton
              label="清空搜索"
              aria-keyshortcuts="Escape"
              onClick={clearSearch}
            >
              <X size={17} />
            </IconButton>
          )}
          <button
            type="submit"
            className="search-submit"
            disabled={!query.trim()}
          >
            搜索
          </button>
        </form>
        {term ? (
          <>
            <div className="search-tabs">
              <button
                className={searchType === "songs" ? "selected" : ""}
                aria-pressed={searchType === "songs"}
                onClick={() => { if (searchType !== "songs") void search(term, "songs"); }}
              >
                歌曲
              </button>
              <button
                className={searchType === "playlists" ? "selected" : ""}
                aria-pressed={searchType === "playlists"}
                onClick={() => { if (searchType !== "playlists") void search(term, "playlists"); }}
              >
                歌单
              </button>
              <span role="status" aria-atomic="true" title={term}>
                <span className="search-term">“{term}”</span>
                {results && <span className="search-count"> · {results.total} 个结果</span>}
              </span>
            </div>
            {searchLoading ? (
              <Loading label="正在寻找你的音乐" />
            ) : searchError ? (
              errorView(searchError, () => void search(term))
            ) : results &&
              (searchType === "songs"
                ? results.tracks.length
                : results.playlists.length) > 0 ? (
              <>
                {searchType === "songs" ? (
                  <>
                    <div className="page-actions">
                      <button
                        className="primary-button"
                        onClick={() => playAll(results.tracks)}
                      >
                        <Play size={15} fill="currentColor" />
                        播放全部
                      </button>
                    </div>
                    <TrackList
                      tracks={results.tracks}
                      onAlbum={openAlbum}
                      onArtist={openArtist}
                    />
                  </>
                ) : (
                  cards(results.playlists)
                )}
                {results.offset < results.total && results.offset <= 10000 && (
                  <button
                    className="load-more secondary-button"
                    disabled={moreLoading}
                    onClick={() => void search(term, searchType, results)}
                  >
                    {moreLoading ? "正在加载…" : "显示更多"}
                    <ChevronDown size={16} />
                  </button>
                )}
              </>
            ) : (
              <EmptyState
                icon={<Search />}
                title="没有找到相关音乐"
                description="换个关键词试试，或搜索艺人的名字。"
              />
            )}
          </>
        ) : (
          <EmptyState
            icon={<Search />}
            title="你想听的，都从这里开始"
            description="输入一首歌、一位艺人，或一段记忆。"
          >
            <div className="search-hints">
              <span><Shortcut>Enter</Shortcut>开始搜索</span>
              <span><Shortcut>↓</Shortcut>跳到结果</span>
              <span><Shortcut ctrl>K</Shortcut>随时唤起</span>
            </div>
          </EmptyState>
        )}
      </>
    );
  } else if (["playlist", "album", "artist"].includes(route.page)) {
    content = detailLoading && !detail ? (
      <Loading />
    ) : detailError && !detail ? (
      errorView(detailError, loadDetail)
    ) : detail ? (
      <>
        <div className="detail-hero">
          <Artwork
            src={detail.playlist.artwork}
            name={detail.playlist.name}
            eager
            className={route.page === "artist" ? "artist-cover" : ""}
          />
          <div className="detail-info">
            <div className="eyebrow">
              {route.page === "album"
                ? "专辑"
                : route.page === "artist"
                  ? "艺人 · 热门歌曲"
                  : "歌单"}
            </div>
            <h1 title={detail.playlist.name}>{detail.playlist.name}</h1>
            {detail.playlist.creator && (
              <p className="detail-creator" title={detail.playlist.creator}>{detail.playlist.creator}</p>
            )}
            <p className="detail-description" title={detail.playlist.description}>
              {detail.playlist.description ||
                (route.page === "artist"
                  ? "用音乐，认识这位艺人。"
                  : "每一首，都值得用心听。")}
            </p>
            <div className="detail-stats">
              {detail.total ?? detail.tracks.length} 首歌曲
              {detail.total != null && detail.total > detail.tracks.length && `（可读取 ${detail.tracks.length} 首）`} ·{" "}
              {detailMinutes}{" "}
              分钟
              {detail.playlist.playCount
                ? ` · ${countLabel(detail.playlist.playCount)} 次播放`
                : ""}
            </div>
            <div className="page-actions">
              <button
                className="primary-button"
                disabled={!detail.tracks.length}
                onClick={() => playAll(detail.tracks)}
              >
                <Play size={16} fill="currentColor" />
                播放
              </button>
              <button
                className="secondary-button"
                disabled={!detail.tracks.length}
                onClick={() => playAll(detail.tracks, true)}
              >
                <Shuffle size={16} />
                随机播放
              </button>
              <IconButton
                label="全部加入队列"
                disabled={!detail.tracks.length}
                onClick={() => p.addQueue(detail.tracks)}
              >
                <Plus size={21} />
              </IconButton>
            </div>
          </div>
        </div>
        <TrackList
          tracks={detail.tracks}
          onAlbum={openAlbum}
          onArtist={openArtist}
        />
        {!detail.tracks.length && <EmptyState title="这里还没有歌曲" />}
      </>
    ) : null;
  } else if (route.page === "liked") {
    content = (
      <>
        {collectionHeading(
          "喜欢的歌曲",
          "每一次心动，都值得被收藏。",
          p.liked,
          <Heart size={66} strokeWidth={1} />,
        )}
        {p.liked.length ? (
          <TrackList
            tracks={p.liked}
            onAlbum={openAlbum}
            onArtist={openArtist}
          />
        ) : likesLoading ? (
          <Loading />
        ) : (
          <EmptyState
            icon={<Heart />}
            title={profile ? "你的心动，尚待收藏" : "让喜欢，跟着你"}
            description={
              profile
                ? "播放音乐时，点一下爱心，就能在这里找到。"
                : "登录网易云音乐，同步你喜欢的每一首歌。"
            }
          >
            {!profile && (
              <button className="primary-button" onClick={() => void login()}>
                <LogIn size={16} />
                登录网易云音乐
              </button>
            )}
          </EmptyState>
        )}
      </>
    );
  } else if (route.page === "playlists") {
    content = (
      <>
        <div className="collection-header">
          <div>
            <div className="eyebrow">你的音乐资料库</div>
            <h1>我的歌单</h1>
            <p>把音乐，整理成自己的模样。</p>
          </div>
          <ListMusic className="header-symbol" size={58} />
        </div>
        {libraryLoading ? (
          <Loading />
        ) : libraryError ? (
          errorView(libraryError, () => setLibraryGeneration((g) => g + 1))
        ) : library.length ? (
          cards(library)
        ) : (
          <EmptyState
            icon={<ListMusic />}
            title={profile ? "这里还没有歌单" : "你的歌单，都在等你"}
            description={
              profile
                ? "在网易云音乐创建或收藏歌单后，点击刷新即可同步。"
                : "登录网易云音乐，同步你创建和收藏的歌单。"
            }
          >
            <button
              className="primary-button"
              onClick={() =>
                profile ? setLibraryGeneration((g) => g + 1) : void login()
              }
            >
              {profile ? <RefreshCw size={16} /> : <LogIn size={16} />}{" "}
              {profile ? "刷新歌单" : "登录网易云音乐"}
            </button>
          </EmptyState>
        )}
      </>
    );
  } else if (route.page === "recent") {
    content = (
      <>
        {collectionHeading(
          "最近播放",
          "那些刚刚陪伴过你的旋律。",
          p.recent,
          <Clock3 size={64} strokeWidth={1} />,
        )}
        {p.recent.length ? (
          <TrackList
            tracks={p.recent}
            onAlbum={openAlbum}
            onArtist={openArtist}
          />
        ) : (
          <EmptyState
            icon={<Clock3 />}
            title="故事，从第一首开始"
            description="听过的音乐会留在这里，随时回来重温。"
          />
        )}
      </>
    );
  } else if (route.page === "local") {
    content = (
      <>
        {collectionHeading(
          "本地音乐",
          "你的收藏，离线也能随心听。",
          p.local,
          <FolderOpen size={64} strokeWidth={1} />,
        )}
        {p.local.length ? (
          <>
            <button
              className="secondary-button import-button"
              onClick={() => void p.importMusic()}
            >
              <Plus size={16} />
              导入音乐
            </button>
            <TrackList tracks={p.local} onRemoveLocal={p.removeLocal} />
          </>
        ) : (
          <EmptyState
            icon={<FolderOpen />}
            title="把你的音乐带进来"
            description="支持 MP3、FLAC、WAV、M4A、AAC 和 OGG。"
          >
            <button
              className="primary-button"
              onClick={() => void p.importMusic()}
            >
              <FolderOpen size={16} />
              选择音乐文件
            </button>
          </EmptyState>
        )}
      </>
    );
  } else {
    content = (
      <>
        <div className="radio-hero">
          <div className="radio-orbit">
            <Radio size={80} strokeWidth={0.8} />
          </div>
          <div className="eyebrow">为你而播</div>
          <h1>私人漫游</h1>
          <p>不必想下一首。音乐，自有方向。</p>
          <button
            className="primary-button"
            onClick={() => void loadRadio(true)}
            disabled={radioLoading}
          >
            {radioLoading ? (
              <LoaderCircle className="spin" size={16} />
            ) : (
              <Play size={16} fill="currentColor" />
            )}
            {profile ? "开始漫游" : "登录，开启漫游"}
          </button>
        </div>
        {radioError ? (
          errorView(radioError, () => void loadRadio())
        ) : radioTracks.length ? (
          <>
            <div className="section-heading">
              <h2>这一站，为你</h2>
              <button
                className="text-link accent"
                onClick={() => void loadRadio()}
              >
                <RefreshCw size={14} />
                换一组
              </button>
            </div>
            <TrackList
              tracks={radioTracks}
              onAlbum={openAlbum}
              onArtist={openArtist}
            />
          </>
        ) : null}
      </>
    );
  }
  return (
    <div
      data-material-theme={p.preferences.materialTheme}
      data-glass-preset={p.preferences.glassPreset}
      data-windowed={!windowState.maximized && !windowState.fullscreen ? "" : undefined}
      className={`app-shell ${windowState.mini ? "mini-window" : ""} ${windowState.fullscreen ? "is-fullscreen" : ""} ${immersiveOpen ? "immersive-open" : ""}`}
    >
      {p.desktopLyrics.open && <DesktopLyricsSync key={p.current?.id} />}
      <div className="titlebar">
        <div className="titlebar-brand">
          <img src="./glassnote.png" alt="" />
          <span>GlassNote</span>
          <span className="platform-tag">DESKTOP</span>
        </div>
        <div className="titlebar-center">
          {p.playing && p.current ? (
            <>
              <AudioLines size={12} />
              {p.current.name}
            </>
          ) : (
            "音乐，恰如其分。"
          )}
        </div>
        <div className="window-controls">
          <button
            title="最小化"
            aria-label="最小化"
            onClick={() => void bridge.window("minimize")}
          >
            <Minus size={15} />
          </button>
          <button
            title={
              windowState.mini
                ? "退出迷你模式"
                : windowState.maximized
                  ? "向下还原"
                  : "最大化"
            }
            aria-label="最大化或还原"
            onClick={() =>
              void bridge.window(windowState.mini ? "mini" : "maximize")
            }
          >
            {windowState.maximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button
            className="window-close"
            title="关闭窗口"
            aria-label="关闭窗口"
            onClick={() => void bridge.window("close")}
          >
            <X size={16} />
          </button>
        </div>
      </div>
      {!windowState.mini && (
        <div className="desktop-body" inert={immersiveOpen}>
          <aside className="sidebar">
            <div className="sidebar-top">
              <span className="sidebar-label">GlassNote 音乐</span>
              {navItems.map((item) => (
                <button
                  key={item.page}
                  aria-label={item.label}
                  aria-current={route.page === item.page ? "page" : undefined}
                  aria-keyshortcuts={item.page === "search" ? "Control+K Control+F" : undefined}
                  className={`nav-item ${route.page === item.page ? "selected" : ""}`}
                  onClick={() => item.page === "search" ? openSearch() : navigate({ page: item.page })}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.page === "search" && <Shortcut ctrl>K</Shortcut>}
                </button>
              ))}
            </div>
            <div className="sidebar-library">
              <span className="sidebar-label">资料库</span>
              {libraryItems.map((item) => (
                <button
                  key={item.page}
                  aria-label={item.label}
                  aria-current={route.page === item.page ? "page" : undefined}
                  className={`nav-item ${route.page === item.page ? "selected" : ""}`}
                  onClick={() => navigate({ page: item.page })}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.page === "liked" && p.liked.length > 0 && (
                    <small>{p.liked.length}</small>
                  )}
                </button>
              ))}
            </div>
            {library.length > 0 && (
              <div className="sidebar-playlists">
                <span className="sidebar-label">我的歌单</span>
                {library.slice(0, 12).map((item) => (
                  <button
                    key={item.id}
                    aria-current={route.page === "playlist" && String(route.id) === String(item.id) ? "page" : undefined}
                    className={`nav-item ${route.page === "playlist" && String(route.id) === String(item.id) ? "selected" : ""}`}
                    onClick={() => openPlaylist(item)}
                  >
                    <ListMusic size={15} />
                    <span title={item.name}>{item.name}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="sidebar-footer">
              <button
                className="account-button"
                onClick={() => (profile ? setSettings(true) : void login())}
                disabled={loggingIn}
              >
                {profile?.avatarUrl ? (
                  <img src={profile.avatarUrl} alt="" />
                ) : (
                  <div className="avatar-placeholder">
                    {loggingIn ? (
                      <LoaderCircle className="spin" size={17} />
                    ) : (
                      <Users size={17} />
                    )}
                  </div>
                )}
                <span>
                  <strong>
                    {loggingIn
                      ? "正在登录…"
                      : profile?.nickname || "登录网易云"}
                  </strong>
                  <small>
                    {profile
                      ? "让喜欢与你相伴"
                      : profileReady
                        ? "同步你的音乐资料库"
                        : "正在连接…"}
                  </small>
                </span>
              </button>
              <IconButton label="设置" onClick={() => setSettings(true)}>
                <Settings2 size={17} />
              </IconButton>
            </div>
          </aside>
          <SidebarResizeHandle width={p.preferences.sidebarWidth} onChange={(sidebarWidth) => p.setPreferences({ sidebarWidth })} />
          <div className={`main-region ${panel ? "has-panel" : ""}`}>
            <header className="content-toolbar">
              <div className="history-controls">
                <IconButton
                  label="返回"
                  disabled={historyIndex === 0}
                  onClick={() => stepHistory(-1)}
                >
                  <ChevronLeft size={20} />
                </IconButton>
                <IconButton
                  label="前进"
                  disabled={historyIndex === history.length - 1}
                  onClick={() => stepHistory(1)}
                >
                  <ChevronRight size={20} />
                </IconButton>
              </div>
              <span className="truncate" title={route.title}>
                {route.title ||
                  [...navItems, ...libraryItems].find(
                    (x) => x.page === route.page,
                  )?.label ||
                  ""}
              </span>
              <div className="toolbar-trailing">
                {canLocate && (
                  <IconButton
                    label="在列表中定位当前歌曲"
                    onClick={e => {
                      const row = pageScroller.current?.querySelector<HTMLElement>(".track-row.is-current");
                      row?.scrollIntoView({ block: "center" });
                      if (e.detail === 0) row?.focus({ preventScroll: true });
                    }}
                  >
                    <LocateFixed size={17} />
                  </IconButton>
                )}
                {!immersivePresence.mounted && <DesktopLyricsControls />}
                {route.page !== "search" && (
                  <IconButton
                    label="搜索音乐"
                    onClick={openSearch}
                  >
                    <Search size={18} />
                  </IconButton>
                )}
                {!immersivePresence.mounted && (
                  <IconButton label="迷你播放器" onClick={() => void bridge.window("mini")}>
                    <PictureInPicture2 size={17} />
                  </IconButton>
                )}
                <IconButton label="设置" onClick={() => setSettings(true)}>
                  <Settings2 size={17} />
                </IconButton>
              </div>
            </header>
            <main
              className={`page-scroll ${["playlist", "album", "artist"].includes(route.page) ? "detail-page" : ""}`}
              key={feed ? "recommendations" : pageKey}
              data-page={route.page}
              ref={pageRef}
              onKeyDownCapture={route.page === "search" ? returnToSearch : undefined}
            >
              <div className="page-content">
                {content}
                <footer className="page-footer">
                  <span>GlassNote</span>
                  <span>把时间，交给音乐。</span>
                </footer>
              </div>
            </main>
            {panelPresence.mounted && (
              <aside
                className={`inspector ${panelPresence.closing ? "is-closing" : ""}`}
                inert={panelPresence.closing}
              >
                {visiblePanel === "queue" ? (
                  <QueuePanel open={panel === "queue"} onClose={() => setPanel(null)} />
                ) : (
                  <>
                    <div className="panel-heading">
                      <h3>歌词</h3>
                      <IconButton
                        label="关闭歌词"
                        onClick={() => setPanel(null)}
                      >
                        <X size={18} />
                      </IconButton>
                    </div>
                    {!immersivePresence.mounted && <Lyrics />}
                  </>
                )}
              </aside>
            )}
          </div>
        </div>
      )}
      <div className="player-dock" hidden={immersivePresence.mounted && !fullscreenExit && !windowState.mini} inert={immersivePresence.mounted && !fullscreenExit && !windowState.mini}>
        <BottomPlayer
          onExpand={() => setImmersive(true)}
          panel={panel}
          setPanel={setPanel}
          mini={windowState.mini}
          covered={immersivePresence.mounted && !fullscreenExit && !windowState.mini}
        />
      </div>
      {immersivePresence.mounted && !windowState.mini && (
        <ImmersivePlayer
          surface={immersiveSurface}
          settingsOpen={settingsPresence.mounted}
          onClose={closeImmersive}
          onArtist={(id) => {
            closeImmersive();
            openArtist(id);
          }}
          closing={immersivePresence.closing}
          fullscreenExit={fullscreenExit && immersivePresence.closing}
          fullscreen={windowState.fullscreen}
          onToggleFullscreen={() => void toggleFullscreen()}
        />
      )}
      {settingsPresence.mounted && (
        <SettingsModal
          onClose={closeSettings}
          closing={settingsPresence.closing}
          profile={profile}
          login={login}
          logout={logout}
          loggingIn={loggingIn}
        />
      )}
      <LiquidTheme
        glassPreset={p.preferences.glassPreset}
        mode={p.ready ? p.preferences.materialTheme : "classic"}
        reduceMotion={p.reduceMotion}
        viewKey={`${pageKey}:${settings}:${immersive}:${immersivePresence.mounted}:${panel}:${windowState.mini}`}
        pageData={pageData}
      />
      <PlayerToast />
    </div>
  );
}

const toastIcons = { info: Info, liked: Heart, unliked: Heart, queue: ListMusic, local: Music2 };

function PlayerToast() {
  const { toast, notify } = usePlayer();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!toast || hovered || focused) return;
    const timer = setTimeout(() => notify(""), toast.kind === "info" ? 5500 : 2800);
    return () => clearTimeout(timer);
  }, [toast, hovered, focused, notify]);

  const close = () => {
    if (focused) previousFocus.current?.focus({ preventScroll: true });
    setFocused(false);
    setHovered(false);
    notify("");
  };
  const Icon = toast && toastIcons[toast.kind];
  // The live region exists before the message arrives and never takes focus.
  // Keep this floating layer out of the cached background of the mini player.
  return (
    <div
      className={toast ? "toast" : undefined}
      data-kind={toast?.kind}
      data-liquid-exclude
      data-glass-skip
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {Icon && (
        <span className="toast-badge" key={toast.kind} aria-hidden="true">
          <Icon size={16} fill={toast.kind === "liked" ? "currentColor" : "none"} />
        </span>
      )}
      <span role="status" aria-atomic="true" title={toast?.message}>{toast?.message}</span>
      {toast && (
        <button
          aria-label="关闭提示"
          onClick={close}
          onMouseDown={(e) => e.preventDefault()}
          onFocus={(e) => {
            previousFocus.current = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null;
            setFocused(true);
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            }
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

// Give the player lens a fixed, detailed backdrop even if no track is loaded.
const previewWave = [
  0, 8, 14, 6, 20, 32, 42, 24, 12, 26, 14, 8, 16, 36, 28, 48, 32, 16, 10, 24, 16, 12, 30, 20, 10, 12, 26, 18, 34, 46, 26, 38, 28, 18,
  26, 12, 8, 16, 26, 14, 20, 36, 24, 16, 12, 32, 22, 38, 44, 24, 32, 16, 12, 26, 16, 10, 14, 8, 24, 38, 26, 30, 16, 8, 14, 6, 0,
].map((height, index) => `M${6 + index * 8} ${36 - height / 2}v${height}`).join(" ");

function GlassPreview({ preset, reduceMotion }: { preset: GlassPreset; reduceMotion: boolean }) {
  const material = playbackGlass.dock[preset];
  return (
    <div className="glass-preview" aria-hidden="true">
      <svg viewBox="0 0 540 72" preserveAspectRatio="none">
        <path d={previewWave} fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      </svg>
      <div className="glass-preview-lens" data-glass-host>
        <GlassLayer {...material} backdrop=".glass-preview" disabled={reduceMotion} swell={false} pull={false} />
      </div>
    </div>
  );
}

function SettingsModal({
  onClose,
  closing,
  profile,
  login,
  logout,
  loggingIn,
}: {
  onClose: () => void;
  closing: boolean;
  profile: Profile | null;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  loggingIn: boolean;
}) {
  const p = usePlayer();
  const [tab, setTab] = useState<"general" | "playback" | "lyrics" | "about">(
    "general",
  );
  const tabs = [
    { key: "general", label: "通用", icon: <Settings2 /> },
    { key: "playback", label: "播放", icon: <Music2 /> },
    { key: "lyrics", label: "歌词", icon: <AudioLines /> },
    { key: "about", label: "关于", icon: <Info /> },
  ] as const;
  useLiquidLayout(tab);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (closing) return;
    const prev = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab") {
        const nodes = dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),select,input,[tabindex="0"]',
        );
        if (!nodes?.length) return;
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first ||
            document.activeElement === dialogRef.current)
        ) {
          e.preventDefault();
          last.focus();
        } else if (
          !e.shiftKey &&
          (document.activeElement === last ||
            document.activeElement === dialogRef.current)
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      prev?.focus();
    };
  }, [onClose, closing]);
  const toggle = (
    label: string,
    description: string,
    key:
      "lyricTranslation" | "lyricRomanization" | "lyricGlass" | "reduceMotion" | "closeToTray" |
      "desktopLyrics" | "desktopLyricsLocked",
    change = () => p.setPreferences({ [key]: !p.preferences[key] }),
  ) => (
    <div className="settings-row">
      <div>
        <strong>{label}</strong>
        <p>{description}</p>
      </div>
      <button
        className={`toggle-switch ${p.preferences[key] ? "on" : ""}`}
        role="switch"
        aria-label={label}
        aria-checked={p.preferences[key]}
        onClick={change}
      >
        <span />
      </button>
    </div>
  );
  return (
    <div
      className={`modal-backdrop ${closing ? "is-closing" : ""}`}
      inert={closing}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="settings-sidebar">
          <h2 id="settings-title">设置</h2>
          {tabs.map((t) => (
            <button
              key={t.key}
              className={`nav-item ${tab === t.key ? "selected" : ""}`}
              onClick={() => setTab(t.key)}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
          <span className="settings-version">GlassNote {bridge.version}</span>
        </div>
        <div className="settings-content">
          <h3>{tabs.find((t) => t.key === tab)?.label}</h3>
          <IconButton
            label="关闭设置"
            className="modal-close"
            onClick={onClose}
          >
            <X size={19} />
          </IconButton>
          <div className="settings-scroll" key={tab}>
            {tab === "general" ? (
              <>
                <p className="settings-intro">让 GlassNote 更像你的音乐空间。</p>
                <h4>网易云账号</h4>
                <div className="settings-account">
                  {profile?.avatarUrl ? (
                    <img src={profile.avatarUrl} alt="" />
                  ) : (
                    <div className="avatar-placeholder">
                      <Users size={24} />
                    </div>
                  )}
                  <div>
                    <strong>{profile?.nickname || "尚未登录"}</strong>
                    <p>{profile ? "账号已连接" : "通过网易云官方页面安全登录"}</p>
                  </div>
                  <button
                    className="secondary-button"
                    disabled={loggingIn}
                    onClick={() => void (profile ? logout() : login())}
                  >
                    {loggingIn ? "正在登录…" : profile ? "退出登录" : "登录"}
                  </button>
                </div>
                <h4>外观</h4>
                <div className="theme-options">
                  {(
                    [
                      { value: "light", label: "浅色", icon: <Sun /> },
                      { value: "dark", label: "深色", icon: <Moon /> },
                      { value: "system", label: "跟随系统", icon: <Monitor /> },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.value}
                      className={
                        p.preferences.theme === t.value ? "selected" : ""
                      }
                      onClick={() => p.setPreferences({ theme: t.value })}
                    >
                      {t.icon}
                      <span>{t.label}</span>
                      {p.preferences.theme === t.value && <Check size={14} />}
                    </button>
                  ))}
                </div>
                <h4>界面材质</h4>
                <div className="material-options" role="group" aria-label="界面材质" data-glass-skip="">
                  {([
                    { value: "classic", label: "经典", description: <>清爽简约的布局<br />底栏保留局部玻璃</>, icon: <PanelLeft size={17} /> },
                    { value: "hover-liquid", label: "轻盈液态", description: <>浮层常驻，按钮与列表项<br />悬停或选中时浮现玻璃</>, icon: <Droplet size={17} /> },
                    { value: "liquid", label: "全面液态", description: <>所有可见控件<br />始终呈现液态玻璃</>, icon: <Sparkles size={17} /> },
                  ] as const).map((option) => <button
                    key={option.value}
                    data-material-choice={option.value}
                    className={p.preferences.materialTheme === option.value ? "selected" : ""}
                    aria-pressed={p.preferences.materialTheme === option.value}
                    onClick={() => p.setPreferences({ materialTheme: option.value })}
                  >
                    {option.icon}
                    <strong>{option.label}{option.value === "hover-liquid" && <span>推荐</span>}</strong>
                    {p.preferences.materialTheme === option.value && <Check size={14} />}
                    <small>{option.description}</small>
                  </button>)}
                </div>
                <div className="glass-presets" role="group" aria-label="玻璃质感">
                  <strong>玻璃质感</strong>
                  {([
                    { value: "clear", label: "清透" },
                    { value: "balanced", label: "均衡" },
                    { value: "frosted", label: "柔和" },
                  ] as const).map(({ value, label }) => (
                    <button
                      type="button"
                      key={value}
                      aria-pressed={p.preferences.glassPreset === value}
                      onClick={() => p.setPreferences({ glassPreset: value })}
                    >
                      {label}
                      {p.preferences.glassPreset === value && <Check size={14} />}
                    </button>
                  ))}
                </div>
                <GlassPreview preset={p.preferences.glassPreset} reduceMotion={p.reduceMotion} />
                <h4>文字大小</h4>
                <div className="font-scale-setting">
                  <label className="font-scale-copy" htmlFor="font-scale-slider">
                    <strong>界面文字</strong>
                    <p>调整侧栏、歌曲详情与沉浸式播放器的文字。</p>
                  </label>
                  <output className="font-scale-value" htmlFor="font-scale-slider">
                    {p.preferences.fontScale}%
                  </output>
                  <span className={p.preferences.materialTheme === "hover-liquid" ? "liquid-range-host font-scale-host" : "font-scale-host"}>
                    <input
                      id="font-scale-slider"
                      className="font-scale-slider"
                      type="range"
                      min={85}
                      max={130}
                      step={5}
                      value={p.preferences.fontScale}
                      aria-label="全局字体大小"
                      style={{ "--range-value": ((p.preferences.fontScale - 85) / 45) * 100 + "%" } as CSSProperties}
                      aria-valuetext={String(p.preferences.fontScale) + "%"}
                      onChange={(e) =>
                        p.setPreferences({ fontScale: Number(e.target.value) })
                      }
                    />
                  </span>
                  <button
                    type="button"
                    className="text-link font-scale-reset"
                    disabled={p.preferences.fontScale === 100}
                    onClick={() => p.setPreferences({ fontScale: 100 })}
                  >
                    重置
                  </button>
                </div>
                {toggle(
                  "减少动态效果",
                  "降低界面过渡、歌词模糊和背景运动；同时遵循系统的减少动态效果设置。",
                  "reduceMotion",
                )}
                {toggle(
                  "关闭后留在托盘",
                  "点击关闭时继续在后台播放音乐。",
                  "closeToTray",
                )}
              </>
            ) : tab === "playback" ? (
              <>
                <p className="settings-intro">好音乐，值得好好听。</p>
                <div className="settings-row">
                  <div>
                    <strong>在线播放音质</strong>
                    <p>实际可用音质以你的网易云账号权限为准。</p>
                  </div>
                  <QualitySelect
                    ariaLabel="在线播放音质"
                    value={p.preferences.quality}
                    onChange={(quality) => p.setPreferences({ quality })}
                    options={[
                      { value: "standard", label: "标准" },
                      { value: "higher", label: "较高" },
                      { value: "exhigh", label: "极高" },
                      { value: "lossless", label: "无损 FLAC" },
                      { value: "hires", label: "Hi-Res" },
                    ]}
                  />
                </div>
                <div className="settings-row">
                  <div>
                    <strong>播放音量</strong>
                    <p>{Math.round(p.preferences.volume * 100)}%</p>
                  </div>
                  <VolumeSlider settings />
                </div>
                <h4>键盘快捷键</h4>
                <dl className="shortcut-list">
                  <dt>播放 / 暂停</dt>
                  <dd><Shortcut>Space</Shortcut></dd>
                  <dt>上一首 / 下一首</dt>
                  <dd><Shortcut ctrl alternate="→">←</Shortcut></dd>
                  <dt>快退 / 快进 5 秒</dt>
                  <dd><Shortcut alternate="→">←</Shortcut></dd>
                  <dt>音量加减 5%</dt>
                  <dd><Shortcut ctrl alternate="↓">↑</Shortcut></dd>
                  <dt>静音 / 取消静音</dt>
                  <dd><Shortcut>M</Shortcut></dd>
                  <dt>喜欢 / 取消喜欢</dt>
                  <dd><Shortcut ctrl>L</Shortcut></dd>
                  <dt>搜索</dt>
                  <dd><Shortcut ctrl alternate="F">K</Shortcut></dd>
                  <dt>设置</dt>
                  <dd><Shortcut ctrl>,</Shortcut></dd>
                  <dt>收起播放器或侧栏</dt>
                  <dd><Shortcut>Esc</Shortcut></dd>
                </dl>
              </>
            ) : tab === "lyrics" ? (
              <>
                {toggle(
                  "液态玻璃歌词",
                  "在沉浸播放器中，用一个玻璃气泡标出当前唱到的整句。",
                  "lyricGlass",
                )}
                {toggle(
                  "显示翻译",
                  "在原文下方显示歌曲翻译。",
                  "lyricTranslation",
                )}
                {toggle(
                  "显示音译",
                  "有音译数据时，显示罗马音歌词。",
                  "lyricRomanization",
                )}
                <h4>桌面歌词</h4>
                {toggle("显示桌面歌词", "窗口最小化或收至托盘后，歌词仍会同步。", "desktopLyrics", p.toggleDesktopLyrics)}
                <h4>桌面歌词外观</h4>
                <div className="theme-options lyric-themes" role="group" aria-label="桌面歌词外观">
                  {([
                    { value: "dark", label: "深色", icon: <Moon /> },
                    { value: "light", label: "珍珠浅色", icon: <Sun /> },
                    { value: "follow", label: "跟随应用", icon: <Monitor /> },
                  ] as const).map(({ value, label, icon }) => {
                    const selected = p.preferences.desktopLyricsTheme === value;
                    return <button key={value} aria-pressed={selected} className={selected ? "selected" : ""}
                      onClick={() => p.setPreferences({ desktopLyricsTheme: value })}>
                      {icon}<span>{label}</span>{selected && <Check size={14} />}
                    </button>;
                  })}
                </div>
                {toggle("锁定桌面歌词", "鼠标穿透歌词窗口。可从顶栏或托盘解锁。", "desktopLyricsLocked",
                  () => p.lockDesktopLyrics(!p.desktopLyrics.locked))}
                <div className="settings-row">
                  <strong>桌面歌词字号</strong>
                  <div className="desktop-font">
                    <IconButton label="减小桌面歌词字号" disabled={p.preferences.desktopLyricsFontSize <= 18}
                      onClick={() => p.adjustDesktopLyricsFont(-2)}>
                      <Minus size={16} />
                    </IconButton>
                    <output aria-label="桌面歌词字号">{p.preferences.desktopLyricsFontSize} px</output>
                    <IconButton label="增大桌面歌词字号" disabled={p.preferences.desktopLyricsFontSize >= 48}
                      onClick={() => p.adjustDesktopLyricsFont(2)}>
                      <Plus size={16} />
                    </IconButton>
                  </div>
                </div>
                <div className="settings-row">
                  <button className="text-link accent" onClick={p.resetDesktopLyrics}>重置桌面歌词位置</button>
                </div>
                <div className="settings-note">
                  <AudioLines size={22} />
                  <p>
                    优先按逐字时间点亮原文。只有逐行歌词时，按句长估算进度，拖音和停顿可能有偏差。点击歌词可跳到该句。
                  </p>
                </div>
              </>
            ) : (
              <div className="about-content">
                <img src="./glassnote.png" alt="GlassNote" />
                <p>GlassNote</p>
                <span className="version-pill">
                  Windows · {bridge.version}
                </span>
                <p className="about-copy">
                  GlassNote 的桌面架构与网易云直连逻辑源自 MeloX。
                </p>
                <button
                  className="text-link accent"
                  onClick={() =>
                    void bridge.openExternal("https://github.com/Aluokaking/glassnote")
                  }
                >
                  GlassNote 项目主页
                  <ArrowUpRight size={14} />
                </button>
                <p className="license-note">
                  非官方应用 · GPL-3.0-only
                  <br />
                  youshen2/MeloX 原作者及贡献者保留相应版权。
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
