import {
  createContext,
  useContext,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
  type ReactNode,
  type RefObject,
} from "react";
import { bridge, messageOf, sameTrack } from "./bridge";
import { afterStablePlayback, createPlayback, isLocalTrack, QueueOrder, UnavailableTrack, warmTrack } from "./preload-cache";
import { onVisibilityChange, windowHidden } from "./window-visibility";
import type { DesktopLyricsState, Track, Preferences, RepeatMode, SavedState, StreamResult } from "./types";
export const defaultPreferences: Preferences = {
  theme: "system",
  materialTheme: "hover-liquid",
  glassPreset: "balanced",
  sidebarWidth: 213,
  fontScale: 100,
  volume: 0.7,
  quality: "exhigh",
  lyricTranslation: true,
  lyricRomanization: false,
  lyricGlass: true,
  desktopLyrics: false,
  desktopLyricsLocked: false,
  desktopLyricsFontSize: 28,
  desktopLyricsTheme: "dark",
  reduceMotion: false,
  closeToTray: false,
};
const MIN_FONT_SCALE = 85;
const MAX_FONT_SCALE = 130;
const FONT_SCALE_STEP = 5;
const MAX_UNAVAILABLE = 5;

function normalizeFontScale(value: unknown): number {
  const scale = Number(value);
  if (!Number.isFinite(scale)) return defaultPreferences.fontScale;
  const bounded = Math.max(MIN_FONT_SCALE, Math.min(MAX_FONT_SCALE, scale));
  return MIN_FONT_SCALE + Math.round((bounded - MIN_FONT_SCALE) / FONT_SCALE_STEP) * FONT_SCALE_STEP;
}
export { isLocalTrack };

// Older main processes discard playback modes when sanitizing the snapshot.
const MODES_KEY = "glassnote.playbackModes";
function readModes(state: SavedState) {
  let fallback: Pick<SavedState, "shuffle" | "repeat"> | null = null;
  try {
    fallback = JSON.parse(localStorage.getItem(MODES_KEY) ?? "null");
  } catch {}
  const repeat = state.repeat ?? fallback?.repeat;
  return {
    shuffle: (state.shuffle ?? fallback?.shuffle) === true,
    repeat: repeat === "one" || repeat === "off" ? repeat : "all",
  } as const;
}

function repairLocal(track: Track, imports: Map<string, Track>) {
  const restored = imports.get(String(track.id));
  if (!restored?.url || !isLocalTrack(restored) || (track.url && track.localPath)) return track;
  return { ...track, localPath: restored.localPath, url: restored.url };
}

function repairList(list: Track[], imports: Map<string, Track>) {
  const updated = list.map(track => repairLocal(track, imports));
  return updated.some((track, i) => track !== list[i]) ? updated : list;
}

function appendUnique(list: Track[], additions: Track[]) {
  if (!additions.length) return list;
  const imports = new Map(additions.filter(isLocalTrack).map(track => [String(track.id), track]));
  if (imports.size) list = repairList(list, imports);
  const ids = new Set(list.map((track) => String(track.id)));
  const added = additions.filter(({ id }) => {
    if (ids.has(String(id))) return false;
    ids.add(String(id));
    return true;
  });
  return added.length ? [...list, ...added] : list;
}

interface PlaybackClock {
  position: number;
  duration: number;
  clock(): number;
  audio: RefObject<HTMLAudioElement | null>;
}
const PlaybackClockContext = createContext<PlaybackClock | null>(null);
export function usePlaybackClock() {
  const value = useContext(PlaybackClockContext);
  if (!value) throw new Error("Playback clock unavailable");
  return value;
}

type ToastKind = "info" | "liked" | "unliked" | "queue" | "local";

interface Player {
  ready: boolean;
  current: Track | null;
  queue: Track[];
  queueIndex: number;
  liked: Track[];
  isLiked(id: Track["id"]): boolean;
  recent: Track[];
  local: Track[];
  preferences: Preferences;
  resolvedTheme: "dark" | "light";
  reduceMotion: boolean;
  playing: boolean;
  buffering: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  trial: boolean;
  toast: { message: string; kind: ToastKind } | null;
  play(track: Track, queue?: Track[], index?: number): Promise<void>;
  toggle(): void;
  pause(): void;
  resume(): void;
  next(): void;
  previous(): void;
  seek(time: number): void;
  seekBy(seconds: number): void;
  seekLyric(time: number): void;
  setVolume(n: number): void;
  toggleMute(): void;
  setPreferences(p: Partial<Preferences>): void;
  desktopLyrics: DesktopLyricsState;
  toggleDesktopLyrics(): void;
  lockDesktopLyrics(locked: boolean): void;
  adjustDesktopLyricsFont(delta: number): void;
  resetDesktopLyrics(): void;
  toggleShuffle(): void;
  cycleRepeat(): void;
  addQueue(tracks: Track[], next?: boolean): void;
  removeQueue(index: number): void;
  clearQueue(): void;
  toggleLike(track: Track): Promise<void>;
  importMusic(): Promise<Track[]>;
  removeLocal(track: Track): void;
  notify(message: string, kind?: ToastKind): void;
  setRemoteLiked(tracks: Track[], before?: Track[]): void;
}
const PlayerContext = createContext<Player | null>(null);
export function usePlayer() {
  const p = useContext(PlayerContext);
  if (!p) throw new Error("Player unavailable");
  return p;
}
export function PlayerProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [current, setCurrent] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueIndex, setQueueIndex] = useState(-1);
  const queueIndexRef = useRef(-1);
  const playback = useRef<ReturnType<typeof createPlayback> | null>(null);
  const startOffset = useRef(0);
  const [liked, setLiked] = useState<Track[]>([]);
  const likedIdSet = useMemo(() => new Set(liked.map((track) => String(track.id))), [liked]);
  const isLiked = useCallback((id: Track["id"]) => likedIdSet.has(String(id)), [likedIdSet]);
  const likedIds = useRef(likedIdSet);
  likedIds.current = likedIdSet;
  const [recent, setRecent] = useState<Track[]>([]);
  const [local, setLocal] = useState<Track[]>([]);
  const [localRestorePending, setLocalRestorePending] = useState(false);
  const savedLocal = useRef<Track[] | null>(local);
  const initialLocal = useRef<Track[]>(local);
  const removedDuringRestore = useRef(new Set<string>());
  const dirty = useRef(false);
  const [preferences, updatePreferences] = useState(defaultPreferences);
  const [desktopLyrics, setDesktopLyrics] = useState<DesktopLyricsState>({ open: false, locked: false });
  const [systemReducedMotion, setSystemReducedMotion] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const reduceMotion = preferences.reduceMotion || systemReducedMotion;
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [order] = useState(() => new QueueOrder());
  const [repeat, setRepeat] = useState<RepeatMode>("all");
  const [trial, setTrial] = useState(false);
  const [toast, setToast] = useState<Player["toast"]>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const positionRef = useRef(0);
  const nextRef = useRef<(skipped: number) => boolean>(() => false);
  const automatic = useRef<number | undefined>(undefined);
  const playNextSlot = useRef<number | undefined>(undefined);
  const currentRef = useRef<Track | null>(null);
  const queueRef = useRef<Track[]>([]);
  const prefsRef = useRef(preferences);
  const previousVolume = useRef(defaultPreferences.volume);
  const repeatRef = useRef(repeat);
  const shuffleRef = useRef(shuffle);
  currentRef.current = current;
  queueRef.current = queue;
  prefsRef.current = preferences;
  repeatRef.current = repeat;
  shuffleRef.current = shuffle;
  const notify = useCallback((message: string, kind: ToastKind = "info") => {
    setToast(message ? { message, kind } : null);
  }, []);
  const updatePosition = useCallback((time: number) => {
    if (time === positionRef.current) return;
    positionRef.current = time;
    dirty.current = true;
    setPosition(time);
  }, []);
  const samplePosition = useCallback(() => {
    const a = audio.current;
    // No position is available while a source is being replaced or while
    // its initial seek is waiting for metadata.
    if (a?.src && a.readyState > 0 && !a.onloadedmetadata && !a.error && Number.isFinite(a.currentTime))
      updatePosition(a.currentTime);
  }, [updatePosition]);
  const cancelPreloads = useCallback((playback = false) => {
    void bridge.api("cancelPreloads", { playback }).catch(() => {});
  }, []);
  useLayoutEffect(() => {
    const a = audio.current;
    if (!a || !playing || buffering || !current || queue.length < 2 || queueIndex < 0 || repeat === "one") return;
    return afterStablePlayback(a, (signal) => {
      if (!playback.current?.requested || queueRef.current !== queue ||
          queueIndexRef.current !== queueIndex || currentRef.current !== current) return;
      const slot = order.peek(queue.length, queueIndex, shuffle, repeat);
      const candidate = queue[slot];
      if (!candidate) return;
      return warmTrack(candidate, preferences.quality, bridge.api, signal, () => {
        // The next selection can take over both outstanding requests. Keep
        // them alive until its audio and lyrics consumers have joined.
        if (!sameTrack(currentRef.current, candidate) && playback.current?.requested &&
            !windowHidden() && navigator.onLine) cancelPreloads();
      });
    });
  }, [playing, buffering, current, queue, queueIndex, shuffle, repeat, preferences.quality, order, cancelPreloads]);
  useEffect(() => {
    const a = new Audio();
    a.preload = "metadata";
    audio.current = a;
    const source = createPlayback(a, {
      async resolve(track, fresh) {
        if (!navigator.onLine) throw new Error("网络连接已断开，请联网后重试。");
        return bridge.api<StreamResult>("stream", {
          id: track.id,
          quality: prefsRef.current.quality,
          playback: true,
          ...(fresh ? { fresh: true } : {}),
        });
      },
      position: () => positionRef.current,
      starting(resumePosition) {
        if (resumePosition !== undefined) updatePosition(resumePosition);
        setPlaying(false);
        setBuffering(true);
      },
      loaded(stream) {
        startOffset.current = stream.startOffset ?? 0;
        setTrial(!!stream.trial);
        setDuration(stream.duration || currentRef.current?.duration || 0);
      },
      started(track) {
        automatic.current = undefined;
        setRecent((items) => items[0] === track ? items :
          [track, ...items.filter((t) => !sameTrack(t, track))].slice(0, 200));
      },
      failed(error) {
        const skipped = automatic.current;
        automatic.current = undefined;
        if (skipped !== undefined && error instanceof UnavailableTrack && navigator.onLine) {
          const count = skipped + 1;
          if (count < Math.min(MAX_UNAVAILABLE, queueRef.current.length - 1) && nextRef.current(count)) return;
          if (count > 1) error = new Error(`连续 ${count} 首歌曲无法播放，已暂停。`);
        }
        setPlaying(false);
        setBuffering(false);
        cancelPreloads();
        notify(messageOf(error));
      },
    });
    playback.current = source;
    const metadata = () => {
      if (a.src && a.readyState > 0 && Number.isFinite(a.duration)) setDuration(a.duration);
    };
    const onPlay = () => {
      if (a.paused || !a.src || !source.requested) return;
      setPlaying(true);
      setBuffering(false);
    };
    const onPause = () => { if (a.paused) setPlaying(false); };
    const ended = () => {
      if (!a.ended || !source.requested || !currentRef.current) return;
      if ((repeatRef.current === "one" && playNextSlot.current === undefined) ||
          (repeatRef.current === "all" && queueRef.current.length === 1)) {
        a.currentTime = 0;
        updatePosition(0);
        void source.resume(currentRef.current);
      } else nextRef.current(0);
    };
    const waiting = () => { if (!a.paused && a.src && source.requested && a.readyState < 3) setBuffering(true); };
    const canPlay = () => { if (a.src && a.readyState >= 3) setBuffering(false); };
    a.addEventListener("timeupdate", samplePosition);
    a.addEventListener("loadedmetadata", metadata);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("ended", ended);
    const offline = () => {
      // Leave an attached, buffered source alone. Retire an unresolved
      // selection immediately, even if its IPC response is already en route.
      if (source.pending && !a.src) {
        source.pause();
        setPlaying(false);
        setBuffering(false);
        notify("网络连接已断开，请联网后重试。");
      }
      cancelPreloads(true);
    };
    window.addEventListener("offline", offline);
    const stopVisibility = onVisibilityChange(() => { if (windowHidden()) cancelPreloads(); });
    a.addEventListener("waiting", waiting);
    a.addEventListener("canplay", canPlay);
    let mounted = true;
    bridge
      .loadState()
      .then((s: SavedState) => {
        if (!mounted) return;
        const pref: Preferences = {
          ...defaultPreferences,
          ...s.preferences,
          fontScale: normalizeFontScale(s.preferences?.fontScale),
          // Profiles saved before the material picker used the classic layout.
          materialTheme: s.preferences?.materialTheme ??
            (s.preferences && Object.keys(s.preferences).length ? "classic" : defaultPreferences.materialTheme),
          sidebarWidth: Number.isFinite(s.preferences?.sidebarWidth)
            ? Math.max(184, Math.min(420, s.preferences!.sidebarWidth!)) : 213,
        };
        updatePreferences(pref);
        const modes = readModes(s);
        setShuffle(modes.shuffle);
        setRepeat(modes.repeat);
        a.volume = Math.max(0, Math.min(1, pref.volume));
        const restored = s.queue ?? [];
        setQueue(restored);
        const savedIndex = s.currentIndex ?? -1;
        const selected = restored[savedIndex];
        const index = selected && (s.currentId == null || String(selected.id) === String(s.currentId))
          ? savedIndex : restored.findIndex((t) => s.currentId != null && String(t.id) === String(s.currentId));
        const c = restored[index];
        setQueueIndex(index);
        queueIndexRef.current = index;
        if (c) {
          setCurrent(c);
          setDuration(c.duration);
          setPosition(s.position ?? 0);
          positionRef.current = s.position ?? 0;
        }
        setLiked(s.liked ?? []);
        setRecent(s.recent ?? []);
        savedLocal.current = s.local ?? [];
        if (s.localRestorePending) initialLocal.current = savedLocal.current;
        setLocal(savedLocal.current);
        setLocalRestorePending(!!s.localRestorePending);
        setReady(true);
      })
      .catch(() => {
        if (mounted) {
          const modes = readModes({});
          setShuffle(modes.shuffle);
          setRepeat(modes.repeat);
          setReady(true);
        }
      });
    return () => {
      mounted = false;
      playback.current = null;
      audio.current = null;
      a.removeEventListener("timeupdate", samplePosition);
      a.removeEventListener("loadedmetadata", metadata);
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("ended", ended);
      window.removeEventListener("offline", offline);
      stopVisibility();
      a.removeEventListener("waiting", waiting);
      a.removeEventListener("canplay", canPlay);
      source.dispose();
      cancelPreloads(true);
    };
  }, [cancelPreloads, notify, samplePosition, updatePosition]);
  const finishRestore = useCallback((state: SavedState) => {
    // Only enrich the live lists. A late snapshot must not undo playback,
    // queue edits, likes, or imports/removals made while files were checked.
    const files = new Map<string, Track>();
    for (const list of [state.local, state.queue, state.liked, state.recent]) {
      for (const track of list ?? []) {
        if (isLocalTrack(track) && (track.localPath || !files.has(String(track.id))))
          files.set(String(track.id), track);
      }
    }
    const hydrate = (track: Track) => {
      const restored = files.get(String(track.id));
      if (!track.localPath && track.url && restored && !restored.url) {
        const { url, ...metadata } = track;
        return metadata;
      }
      return repairLocal(track, files);
    };
    const hydrateList = (list: Track[]) => {
      const updated = list.map(hydrate);
      return updated.some((track, i) => track !== list[i]) ? updated : list;
    };
    const initial = initialLocal.current;
    initialLocal.current = [];
    const initialIds = new Set(initial.map((track) => String(track.id)));
    const additions = (state.local ?? []).filter((track) =>
      !initialIds.has(String(track.id)) && !removedDuringRestore.current.has(String(track.id)));
    removedDuringRestore.current.clear();
    const restored = appendUnique(hydrateList(initial), additions);
    savedLocal.current = restored;
    setLocal((list) => list === initial ? restored : appendUnique(hydrateList(list), additions));
    setQueue(hydrateList);
    setLiked(hydrateList);
    setRecent(hydrateList);
    setCurrent((track) => track && hydrate(track));
    setLocalRestorePending(false);
  }, []);
  useEffect(() => {
    if (!localRestorePending) return;
    let cancelled = false;
    void bridge.loadState(true).then(state => {
      if (!cancelled && !state.localRestorePending) finishRestore(state);
    }).catch(() => { if (!cancelled) setLocalRestorePending(false); });
    return () => { cancelled = true; };
  }, [localRestorePending, finishRestore]);
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(MODES_KEY, JSON.stringify({ shuffle, repeat }));
    } catch {}
  }, [ready, shuffle, repeat]);
  useEffect(() => {
    if (audio.current) audio.current.volume = preferences.volume;
    if (preferences.volume > 0) previousVolume.current = preferences.volume;
  }, [preferences.volume]);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setSystemReducedMotion(media.matches);
    change();
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.materialTheme = preferences.materialTheme;
    return () => { delete document.documentElement.dataset.materialTheme; };
  }, [preferences.materialTheme]);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--type-scale", String(preferences.fontScale / 100));
    root.dataset.fontScale = String(preferences.fontScale);
    return () => {
      root.style.removeProperty("--type-scale");
      delete root.dataset.fontScale;
    };
  }, [preferences.fontScale]);
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const resolvedTheme = preferences.theme === "system" ? (systemDark ? "dark" : "light") : preferences.theme;
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const change = () => setSystemDark(media.matches);
    change();
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.dataset.motion = reduceMotion ? "reduce" : "full";
  }, [resolvedTheme, reduceMotion]);
  const snapshot = useMemo(() => ({
    preferences, queue, currentId: current?.id, currentIndex: queueIndex,
    liked, recent, shuffle, repeat,
  }), [preferences, queue, current?.id, queueIndex, liked, recent, shuffle, repeat]);
  const savedSnapshot = useRef<typeof snapshot | null>(null);
  const saveFailed = useRef(false);
  const writeSnapshot = useEffectEvent(async () => {
    const includeLocal = savedLocal.current !== local;
    const structural = savedSnapshot.current !== snapshot || includeLocal;
    if (!dirty.current && !structural) return true;
    // Consume changes before the IPC so edits made during a write remain dirty.
    dirty.current = false;
    try {
      if (!structural && current) {
        await bridge.savePosition(positionRef.current);
      } else {
        await bridge.saveState({
          ...snapshot,
          position: positionRef.current,
          ...(includeLocal ? { local } : {}),
          ...(includeLocal && localRestorePending ? {
            localRestorePending: true, removedLocalIds: [...removedDuringRestore.current],
          } : {}),
        });
        savedSnapshot.current = snapshot;
        if (includeLocal) savedLocal.current = local;
      }
      saveFailed.current = false;
      return true;
    } catch {
      dirty.current = true;
      if (!saveFailed.current) notify("无法保存播放状态，请检查磁盘空间和写入权限。");
      saveFailed.current = true;
      return false;
    }
  });
  // Coalesce rapid slider/queue edits during a write. A shutdown flush waits
  // for the latest snapshot too, without keeping a debounce timer alive.
  const preferenceSave = useRef<number | undefined>(undefined);
  const writing = useRef<Promise<boolean> | null>(null);
  const saveAgain = useRef(false);
  const save = useEffectEvent(() => {
    window.clearTimeout(preferenceSave.current);
    preferenceSave.current = undefined;
    if (writing.current) {
      saveAgain.current = true;
      return writing.current;
    }
    writing.current = (async () => {
      let success;
      do {
        saveAgain.current = false;
        success = await writeSnapshot();
      } while (saveAgain.current);
      writing.current = null;
      return success;
    })();
    return writing.current;
  });
  // Coalesce a foreground slider gesture, even when the user is adjusting
  // settings without music. Playback itself never schedules a wakeup.
  const pausedPosition = playing ? null : position;
  const lastPreferences = useRef(preferences);
  useLayoutEffect(() => {
    const previous = lastPreferences.current;
    lastPreferences.current = preferences;
    if (!ready) return;
    if (!savedSnapshot.current) {
      savedSnapshot.current = snapshot;
      return;
    }
    if (!windowHidden() && navigator.onLine && (previous.volume !== preferences.volume ||
        previous.fontScale !== preferences.fontScale || previous.sidebarWidth !== preferences.sidebarWidth)) {
      preferenceSave.current = window.setTimeout(() => void save(), 500);
      return () => window.clearTimeout(preferenceSave.current);
    }
    void save();
  }, [ready, snapshot, local, localRestorePending, pausedPosition, preferences]);
  useEffect(() => {
    if (!ready) return;
    const flush = () => {
      samplePosition();
      return save();
    };
    const stopFlush = bridge.onStateFlush(flush);
    const a = audio.current;
    let last = performance.now();
    const periodic = () => {
      if (a?.paused || windowHidden() || !navigator.onLine) return;
      const now = performance.now();
      if (now - last < 15000) return;
      last = now;
      void save();
    };
    a?.addEventListener("timeupdate", periodic);
    const stopVisibility = onVisibilityChange(() => { if (windowHidden()) void flush(); });
    window.addEventListener("offline", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      a?.removeEventListener("timeupdate", periodic);
      stopVisibility();
      stopFlush();
      window.removeEventListener("offline", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, [ready, samplePosition]);
  const play = useCallback(
    async (
      track: Track,
      newQueue?: Track[],
      selectedIndex?: number,
      { autoplay = true, step = false, skipped }: { autoplay?: boolean; step?: boolean; skipped?: number } = {},
    ) => {
      const source = playback.current;
      if (!source) return;
      automatic.current = skipped;
      if (newQueue || !sameTrack(currentRef.current, track)) playNextSlot.current = undefined;
      startOffset.current = 0;
      setTrial(false);
      const resume = sameTrack(currentRef.current, track) && !newQueue ? positionRef.current : 0;
      if (!step && (newQueue || !sameTrack(currentRef.current, track))) order.reset();
      currentRef.current = track;
      setCurrent(track);
      updatePosition(resume);
      setDuration(track.duration);
      let nextQueue = newQueue ?? queueRef.current;
      if (!newQueue && !nextQueue.some((t) => sameTrack(t, track)))
        nextQueue = [...nextQueue, track];
      const index =
        selectedIndex != null && sameTrack(nextQueue[selectedIndex], track)
          ? selectedIndex
          : !newQueue && sameTrack(nextQueue[queueIndexRef.current], track)
            ? queueIndexRef.current
            : nextQueue.findIndex((t) => sameTrack(t, track));
      queueRef.current = nextQueue;
      setQueue(nextQueue);
      queueIndexRef.current = index;
      setQueueIndex(index);
      if (source.pending && (!autoplay || track.url || isLocalTrack(track))) cancelPreloads(true);
      if (autoplay) return source.start(track);
      source.clear();
      setPlaying(false);
      setBuffering(false);
    },
    [cancelPreloads, order, updatePosition],
  );
  const pause = useCallback(() => {
    automatic.current = undefined;
    samplePosition();
    playback.current?.pause();
    cancelPreloads(true);
    setPlaying(false);
    setBuffering(false);
  }, [cancelPreloads, samplePosition]);
  const advance = useCallback((skipped?: number) => {
    const q = queueRef.current;
    if (!q.length) return false;
    const nextIndex = order.advance(q.length, queueIndexRef.current, shuffleRef.current, repeatRef.current);
    if (nextIndex < 0) {
      pause();
      if (audio.current?.src) audio.current.currentTime = 0;
      updatePosition(0);
      return false;
    }
    void play(q[nextIndex], q, nextIndex, { step: true, skipped });
    return true;
  }, [order, pause, play, updatePosition]);
  nextRef.current = advance;
  const next = useCallback(() => { advance(); }, [advance]);
  const previous = useCallback(() => {
    const q = queueRef.current;
    const previousIndex = shuffleRef.current ? order.previous(queueIndexRef.current) : undefined;
    if (previousIndex != null && q[previousIndex]) {
      void play(q[previousIndex], q, previousIndex, { step: true });
      return;
    }
    const a = audio.current;
    if (a && a.currentTime > 3) {
      a.currentTime = 0;
      updatePosition(0);
      return;
    }
    if (q.length) {
      const index = queueIndexRef.current < 0 ? q.length - 1 : (queueIndexRef.current - 1 + q.length) % q.length;
      void play(q[index], q, index);
    }
  }, [order, play, updatePosition]);
  const resume = useCallback(() => {
    automatic.current = undefined;
    if (currentRef.current) void playback.current?.resume(currentRef.current);
  }, []);
  const toggle = useCallback(() => {
    if (playback.current?.pending || (audio.current && !audio.current.paused)) pause();
    else resume();
  }, [pause, resume]);
  const seek = useCallback((time: number) => {
    const a = audio.current;
    const n = Math.max(0, Number.isFinite(time) ? time : 0);
    const limit = a?.src && Number.isFinite(a.duration) ? a.duration : currentRef.current?.duration;
    const actual = limit ? Math.min(n, limit) : n;
    if (a?.src && Number.isFinite(a.duration)) a.currentTime = actual;
    updatePosition(actual);
  }, [updatePosition]);
  const seekBy = useCallback((seconds: number) => {
    if (!currentRef.current) return;
    const a = audio.current;
    seek((a?.src ? a.currentTime : positionRef.current) + seconds);
  }, [seek]);
  const seekLyric = useCallback(
    (time: number) => {
      const mediaTime = time - startOffset.current;
      const a = audio.current;
      if (
        mediaTime < 0 ||
        (a?.src && Number.isFinite(a.duration) && mediaTime > a.duration)
      ) {
        notify("当前试听片段不包含这句歌词。");
        return;
      }
      seek(mediaTime);
    },
    [seek, notify],
  );
  const clock = useCallback(
    () =>
      (audio.current?.src ? audio.current.currentTime : positionRef.current) +
      startOffset.current,
    [],
  );
  useEffect(
    () =>
      bridge.onMediaKey((action) => {
        if (
          action === "play-pause" ||
          action === "playPause" ||
          action === "toggle"
        )
          toggle();
        else if (action === "pause") pause();
        else if (action === "play") resume();
        else if (action === "next") next();
        else if (action === "previous") previous();
      }),
    [toggle, pause, resume, next, previous],
  );
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = current
      ? new MediaMetadata({
          title: current.name,
          artist: current.artist,
          album: current.album,
          artwork: current.artwork ? [{ src: current.artwork }] : [],
        })
      : null;
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", resume],
      ["pause", pause],
      ["previoustrack", previous],
      ["nexttrack", next],
      [
        "seekto",
        (d) => {
          if (d.seekTime != null) seek(d.seekTime);
        },
      ],
    ];
    handlers.forEach(([key, fn]) => {
      try {
        navigator.mediaSession.setActionHandler(key, fn);
      } catch {}
    });
  }, [current, playing, pause, resume, previous, next, seek]);
  const setPreferences = useCallback(
    (patch: Partial<Preferences>) => {
      if (patch.quality !== undefined && patch.quality !== prefsRef.current.quality) {
        prefsRef.current = { ...prefsRef.current, quality: patch.quality };
        void bridge.api("clearStreams").catch(() => {});
        // Replace an unresolved URL request. An already playing track keeps
        // its source and position until the next selection.
        if (playback.current?.pending && !audio.current?.src && currentRef.current)
          void playback.current.start(currentRef.current);
      }
      updatePreferences((p) => ({
        ...p,
        ...patch,
        ...(patch.fontScale === undefined
          ? {}
          : { fontScale: normalizeFontScale(patch.fontScale) }),
        ...(patch.sidebarWidth === undefined ? {} : {
          sidebarWidth: Number.isFinite(patch.sidebarWidth)
            ? Math.max(184, Math.min(420, patch.sidebarWidth)) : 213,
        }),
      }));
    },
    [],
  );
  const adjustDesktopLyricsFont = useCallback((delta: number) => {
    updatePreferences(p => ({
      ...p, desktopLyricsFontSize: Math.min(48, Math.max(18, p.desktopLyricsFontSize + delta)),
    }));
  }, []);
  // The native window also changes from its own controls and the tray.
  // Only confirmed state is allowed to start the desktop lyric publisher.
  useEffect(() => {
    if (!ready) return;
    let received = false;
    const sync = (state: DesktopLyricsState) => {
      received = true;
      setDesktopLyrics(state);
      updatePreferences(p => p.desktopLyrics === state.open && p.desktopLyricsLocked === state.locked
        ? p : { ...p, desktopLyrics: state.open, desktopLyricsLocked: state.locked });
    };
    const offState = bridge.desktopLyrics.onState(sync);
    void bridge.desktopLyrics.state().then(state => {
      if (!received) sync(state);
    }).catch(error => notify(messageOf(error)));
    const offCommand = bridge.desktopLyrics.onCommand(action => {
      if (action === "previous") previous();
      else if (action === "play-pause") toggle();
      else if (action === "next") next();
      else if (action === "font-up") adjustDesktopLyricsFont(2);
      else if (action === "font-down") adjustDesktopLyricsFont(-2);
    });
    return () => {
      received = true;
      offState();
      offCommand();
    };
  }, [ready, previous, toggle, next, notify, adjustDesktopLyricsFont]);
  const toggleDesktopLyrics = useCallback(() => {
    void bridge.desktopLyrics.toggle().catch(error => notify(messageOf(error)));
  }, [notify]);
  const lockDesktopLyrics = useCallback((locked: boolean) => {
    void bridge.desktopLyrics.setLocked(locked).catch(error => notify(messageOf(error)));
  }, [notify]);
  const resetDesktopLyrics = useCallback(() => {
    void bridge.desktopLyrics.resetPosition().then(() => notify("已重置桌面歌词位置"))
      .catch(error => notify(messageOf(error)));
  }, [notify]);
  const setVolume = useCallback((n: number) => {
    setPreferences({ volume: Math.max(0, Math.min(1, n)) });
  }, [setPreferences]);
  const toggleMute = useCallback(() => {
    setVolume(prefsRef.current.volume ? 0 : previousVolume.current);
  }, [setVolume]);
  const toggleShuffle = useCallback(() => {
    order.reset();
    cancelPreloads();
    shuffleRef.current = !shuffleRef.current;
    if (shuffleRef.current && playNextSlot.current !== undefined)
      order.insert(queueRef.current.length - 1, queueIndexRef.current, 1, true);
    setShuffle(shuffleRef.current);
  }, [cancelPreloads, order]);
  const cycleRepeat = useCallback(() => {
    const mode = repeatRef.current;
    repeatRef.current = mode === "off" ? "all" : mode === "all" ? "one" : "off";
    if (repeatRef.current === "one") cancelPreloads();
    setRepeat(repeatRef.current);
  }, [cancelPreloads]);
  const addQueue = useCallback((tracks: Track[], insertNext = false) => {
    if (!tracks.length) return;
    const q = queueRef.current;
    const i = queueIndexRef.current;
    if (insertNext && i >= 0) playNextSlot.current = i + 1;
    const updated = insertNext
      ? [...q.slice(0, i + 1), ...tracks, ...q.slice(i + 1)]
      : [...q, ...tracks];
    if (shuffleRef.current) order.insert(q.length, i, tracks.length, insertNext);
    queueRef.current = updated;
    setQueue(updated);
    notify(
      insertNext ? "已设为下一首播放" : `已添加 ${tracks.length} 首到播放队列`,
      "queue",
    );
  }, [notify, order]);
  const removeQueue = useCallback((index: number) => {
    if (!Number.isInteger(index) || index < 0 || index >= queueRef.current.length) return;
    const currentIndex = queueIndexRef.current;
    const updated = queueRef.current.filter((_, i) => i !== index);
    const wasPlaying = !!playback.current?.requested;
    // Removing a playing item follows the same slot we predicted for Next.
    // A paused sequential queue keeps the nearest surviving selection.
    const planned = index === currentIndex && updated.length && (wasPlaying || shuffleRef.current)
      ? order.advance(queueRef.current.length, currentIndex, shuffleRef.current, repeatRef.current) : -1;
    order.remove(index);
    if (playNextSlot.current === index) playNextSlot.current = undefined;
    else if (playNextSlot.current !== undefined && index < playNextSlot.current) playNextSlot.current--;
    queueRef.current = updated;
    setQueue(updated);
    if (index === currentIndex) {
      if (updated.length) {
        const nextIndex = planned < 0 ? Math.min(index, updated.length - 1) : planned > index ? planned - 1 : planned;
        void play(updated[nextIndex], updated, nextIndex, {
          autoplay: wasPlaying && planned >= 0,
          step: planned >= 0,
        });
      } else {
        pause();
        playback.current?.clear();
        startOffset.current = 0;
        currentRef.current = null;
        setCurrent(null);
        setDuration(0);
        updatePosition(0);
        setTrial(false);
        queueIndexRef.current = -1;
        setQueueIndex(-1);
      }
      return;
    }
    if (index < currentIndex) {
      queueIndexRef.current--;
      setQueueIndex(queueIndexRef.current);
    }
  }, [order, pause, play, updatePosition]);
  const clearQueue = useCallback(() => {
    playNextSlot.current = undefined;
    order.reset();
    cancelPreloads();
    const current = currentRef.current;
    const updated = current ? [current] : [];
    queueRef.current = updated;
    setQueue(updated);
    queueIndexRef.current = current ? 0 : -1;
    setQueueIndex(queueIndexRef.current);
  }, [cancelPreloads, order]);
  const setRemoteLiked = useCallback((tracks: Track[], before?: Track[]) => {
    setLiked(items => {
      if (!before || items === before) return appendUnique(items.filter(isLocalTrack), tracks);
      // A like or unlike may have completed while the batches were loading.
      const old = new Set(before.map(track => String(track.id)));
      const live = new Set(items.map(track => String(track.id)));
      const retained = items.filter(track => isLocalTrack(track) || !old.has(String(track.id)));
      return appendUnique(retained, tracks.filter(({ id }) => !old.has(String(id)) || live.has(String(id))));
    });
  }, []);
  const toggleLike = useCallback(async (track: Track) => {
    const exists = likedIds.current.has(String(track.id));
    if (!isLocalTrack(track)) {
      try {
        await bridge.api("like", { id: track.id, like: !exists });
      } catch (e) {
        notify(messageOf(e));
        return;
      }
    }
    setLiked((items) => {
      const rest = items.filter((t) => !sameTrack(t, track));
      return exists ? rest : [track, ...rest];
    });
    notify(exists ? "已从喜欢的歌曲移除" : "已添加到喜欢的歌曲", exists ? "unliked" : "liked");
  }, [notify]);
  const importMusic = useCallback(async () => {
    try {
      const tracks = await bridge.importFiles();
      if (tracks.length) {
        for (const track of tracks) removedDuringRestore.current.delete(String(track.id));
        setLocal((list) => appendUnique(list, tracks));
        const imports = new Map(tracks.map(track => [String(track.id), track]));
        const repair = (list: Track[]) => repairList(list, imports);
        setQueue(repair);
        setLiked(repair);
        setRecent(repair);
        setCurrent(track => track && repairLocal(track, imports));
        notify(`已导入 ${tracks.length} 首本地音乐`, "local");
      }
      return tracks;
    } catch (e) {
      notify(messageOf(e));
      return [];
    }
  }, [notify]);
  const removeLocal = useCallback((track: Track) => {
    if (localRestorePending) removedDuringRestore.current.add(String(track.id));
    setLocal((list) => list.filter((item) => !sameTrack(item, track)));
    notify("已从本地音乐移除，原文件已保留", "local");
  }, [localRestorePending, notify]);
  const playbackClock = useMemo(() => ({ position, duration, clock, audio }), [position, duration, clock]);
  const player = useMemo<Player>(() => ({
    ready, current, queue, queueIndex, liked, isLiked, recent, local,
    preferences, resolvedTheme, reduceMotion, playing, buffering, shuffle, repeat, trial, toast,
    desktopLyrics, toggleDesktopLyrics, lockDesktopLyrics, adjustDesktopLyricsFont, resetDesktopLyrics,
    play, toggle, pause, resume, next, previous, seek, seekBy, seekLyric,
    setVolume, toggleMute, setPreferences, toggleShuffle, cycleRepeat,
    addQueue, removeQueue, clearQueue, toggleLike, importMusic, removeLocal, notify, setRemoteLiked,
  }), [
    ready, current, queue, queueIndex, liked, isLiked, recent, local,
    preferences, resolvedTheme, reduceMotion, playing, buffering, shuffle, repeat, trial, toast,
    desktopLyrics, toggleDesktopLyrics, lockDesktopLyrics, adjustDesktopLyricsFont, resetDesktopLyrics,
    play, toggle, pause, resume, next, previous, seek, seekBy, seekLyric,
    setVolume, toggleMute, setPreferences, toggleShuffle, cycleRepeat,
    addQueue, removeQueue, clearQueue, toggleLike, importMusic, removeLocal, notify, setRemoteLiked,
  ]);
  return (
    <PlayerContext.Provider value={player}>
      <PlaybackClockContext.Provider value={playbackClock}>
        {children}
      </PlaybackClockContext.Provider>
    </PlayerContext.Provider>
  );
}
