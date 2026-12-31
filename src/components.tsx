import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Music2,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Volume1,
  Volume2,
  VolumeX,
  ListMusic,
  Mic2,
  Heart,
  MoreHorizontal,
  X,
  ChevronDown,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Plus,
  AudioLines,
  Captions,
  LockKeyhole,
  PanelLeftClose,
  PanelLeftOpen,
  LocateFixed,
  LoaderCircle,
} from "lucide-react";
import type { Track, LyricLine, LyricWord } from "./types";
import { isLocalTrack, usePlaybackClock, usePlayer } from "./player";
import { estimateLyricProgress, lineDuration, lyricIndexAt, useLyricTimeline, useLyricFollow } from "./lyric-motion";
import { usePresence } from "./motion";
import { useLiquidLayout } from "./LiquidTheme";
import { LyricBubble } from "./LyricBubble";
import { GlassModeSwitch } from "./GlassModeSwitch";
import { WebGLGlass } from "./WebGLGlass";
import { FlowBackground } from "./FlowBackground";
import { fitCover } from "./cover-frame";
import { DEFAULT_ATMOSPHERE, type CoverAtmosphere } from "./cover-palette";
import { bridge, durationLabel, messageOf, sameTrack } from "./bridge";
import "./player-refinements.css";
export function IconButton({
  label,
  children,
  active,
  className = "",
  ...props
}: {
  label: string;
  children: ReactNode;
  active?: boolean;
  className?: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`icon-button ${active ? "active" : ""} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
export const Artwork = memo(function Artwork({
  src,
  name = "",
  className = "",
  style,
  eager = false,
  thumbnail = false,
}: {
  src?: string;
  name?: string;
  className?: string;
  style?: CSSProperties;
  eager?: boolean;
  thumbnail?: boolean;
}) {
  const [failure, setFailure] = useState<{ src: string; retry: boolean }>();
  const failed = failure?.src === src ? failure : undefined;
  const inspect = !failed && className !== "artist-cover";
  return (
    <div className={`artwork ${className}`} style={style}>
      {src && (!failed || failed.retry) ? (
        <img
          key={inspect ? "cover" : "plain"}
          crossOrigin={inspect ? "anonymous" : undefined}
          src={src}
          alt={name}
          decoding="async"
          onLoad={inspect ? event => fitCover(event.currentTarget, thumbnail) : undefined}
          onError={() => setFailure({ src, retry: inspect && src.startsWith("https:") })}
          draggable={false}
          loading={eager ? "eager" : "lazy"}
        />
      ) : (
        <Music2 aria-hidden="true" />
      )}
    </div>
  );
});
export function EmptyState({
  icon,
  title,
  description,
  children,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon ?? <Music2 />}</div>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {children}
    </div>
  );
}
export function Loading({ label = "正在加载音乐" }: { label?: string }) {
  return (
    <div className="loading-state" role="status">
      <LoaderCircle className="spin" size={24} />
      <span>{label}</span>
    </div>
  );
}
interface TrackListProps {
  tracks: Track[];
  onAlbum?: (id: number) => void;
  onArtist?: (id: number) => void;
  compact?: boolean;
  onRemoveLocal?: (track: Track) => void;
}
type RowPlayback = "paused" | "buffering" | "playing" | null;
interface RowState {
  track: Track;
  index: number;
  playback: RowPlayback;
}
interface TrackRowProps extends RowState, Pick<TrackListProps, "onArtist" | "onAlbum" | "compact"> {
  liked: boolean;
  menuOpen: boolean;
  openMenu: (track: Track, index: number, event: React.MouseEvent<HTMLElement>) => void;
  closeMenu: (restoreFocus?: boolean) => void;
  play: (index: number) => void;
  toggle: () => void;
  toggleLike: (track: Track) => Promise<void>;
}
// Appending search results must update the queue used by existing rows without
// changing their props. Read only the list from the last committed render.
function usePlayAt(tracks: Track[], play: ReturnType<typeof usePlayer>["play"]) {
  const list = useRef(tracks);
  useLayoutEffect(() => { list.current = tracks; }, [tracks]);
  return useCallback((index: number) => {
    const items = list.current;
    if (items[index]) void play(items[index], items, index);
  }, [play]);
}

// React-only groups keep every row a direct DOM child for keyboard navigation,
// CSS striping and rowsInRange. One 32-bit mask holds each group's likes, so a
// change only rebuilds the elements in that group. Individual rows are memoized.
const groupSize = 32;
type RowEntry = { track: Track; index: number; key: string };
type RenderRow = (key: string, row: RowState, liked: boolean, menuOpen: boolean) => ReactNode;
function groupRows(tracks: Track[], slots?: Map<string, number>) {
  const groups: RowEntry[][] = [];
  const occurrences = new Map<string, number>();
  for (const [index, track] of tracks.entries()) {
    const id = String(track.id);
    const occurrence = occurrences.get(id) ?? 0;
    occurrences.set(id, occurrence + 1);
    const key = `${id}:${occurrence}`;
    if (index % groupSize === 0) groups.push([]);
    groups[groups.length - 1].push({ track, index, key });
    slots?.set(key, index);
  }
  return groups;
}

const RowGroup = memo(function RowGroup({ entries, current, playback, likes, menu, render }: {
  entries: RowEntry[];
  current: number;
  playback: RowPlayback;
  likes: number;
  menu: number;
  render: RenderRow;
}) {
  return entries.map(({ track, index, key }, i) => {
    const row = { track, index, playback: current === index ? playback : null };
    return render(key, row, !!(likes & (1 << i)), index === menu);
  });
}, (a, b) => {
  if (a.current !== b.current || a.playback !== b.playback || a.likes !== b.likes ||
      a.menu !== b.menu || a.render !== b.render) return false;
  // Appended pages retain the same track objects in all complete groups.
  return a.entries === b.entries || (a.entries.length === b.entries.length && a.entries.every((entry, i) => {
    const next = b.entries[i];
    return entry.track === next.track && entry.index === next.index && entry.key === next.key;
  }));
});

function useRows(groups: RowEntry[][], current: number, render: RenderRow,
  { playing, buffering }: Pick<ReturnType<typeof usePlayer>, "playing" | "buffering">,
  isLiked?: ReturnType<typeof usePlayer>["isLiked"], menu = -1) {
  const likes = useMemo(() => isLiked && groups.map(entries => entries.reduce(
    (mask, { track }, i) => isLiked(track.id) ? mask | (1 << i) : mask, 0,
  )), [groups, isLiked]);
  const playback = buffering ? "buffering" : playing ? "playing" : "paused";
  return useMemo(() => groups.map((entries, i) => {
    const active = Math.floor(current / groupSize) === i;
    return <RowGroup key={i} entries={entries} render={render} likes={likes?.[i] ?? 0}
      current={active ? current : -1} playback={active ? playback : null}
      menu={Math.floor(menu / groupSize) === i ? menu : -1} />;
  }), [groups, render, current, playback, likes, menu]);
}

export function TrackList({
  tracks, onAlbum, onArtist, compact = false, onRemoveLocal,
}: TrackListProps) {
  const p = usePlayer();
  const playAt = usePlayAt(tracks, p.play);
  const [menu, setMenu] = useState<{
    track: Track;
    index: number;
    x: number;
    y: number;
    focusFirst: boolean;
  } | null>(null);
  const [menuVisible, setMenuVisible] = useState(false);
  const menuAnchor = useRef<HTMLElement | null>(null);
  const menuPresence = usePresence(menuVisible, 160, p.reduceMotion);
  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuVisible(false);
    if (restoreFocus && menuAnchor.current?.isConnected)
      menuAnchor.current.focus({ preventScroll: true });
  }, []);
  const openMenu = useCallback<TrackRowProps["openMenu"]>((track, index, event) => {
    menuAnchor.current = event.currentTarget;
    // Chromium assigns coordinates even to Shift+F10. A right-click, like
    // a keyboard contextmenu, can have zero click count.
    const focusFirst = event.type === "contextmenu" ? event.button !== 2 : event.detail === 0;
    const bounds = focusFirst ? event.currentTarget.getBoundingClientRect() : null;
    setMenu({ track, index, x: bounds?.right ?? event.clientX, y: bounds?.bottom ?? event.clientY, focusFirst });
    setMenuVisible(true);
  }, []);
  const menuValid = menu && tracks[menu.index] === menu.track;
  useLiquidLayout(!!menuValid && menuPresence.mounted);
  useEffect(() => {
    if (menuVisible && !menuValid) closeMenu();
  }, [menuVisible, menuValid, closeMenu]);
  useEffect(() => {
    if (!menuVisible) return;
    const close = () => closeMenu();
    window.addEventListener("blur", close);
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menuVisible, closeMenu]);
  const { current, queueIndex, isLiked, toggle, toggleLike } = p;
  const groups = useMemo(() => groupRows(tracks), [tracks]);
  const currentIndex = useMemo(() => {
    if (!current) return -1;
    if (sameTrack(tracks[queueIndex], current)) return queueIndex;
    return tracks.findIndex(track => sameTrack(current, track));
  }, [tracks, current, queueIndex]);
  const renderRow = useCallback<RenderRow>((key, row, liked, menuOpen) => (
    <TrackRow
      key={key}
      {...row}
      compact={compact}
      onAlbum={onAlbum}
      onArtist={onArtist}
      liked={liked}
      menuOpen={menuOpen}
      openMenu={openMenu}
      closeMenu={closeMenu}
      play={playAt}
      toggle={toggle}
      toggleLike={toggleLike}
    />
  ), [compact, onAlbum, onArtist, openMenu, closeMenu, playAt, toggle, toggleLike]);
  const rows = useRows(groups, currentIndex, renderRow, p, isLiked, menuVisible && menuValid ? menu.index : -1);
  return (
    <>
      <div
        className={`track-list ${compact ? "compact" : ""}`}
        data-glass-rows=""
        role="table"
        aria-label="歌曲列表"
      >
        {!compact && (
          <div className="track-head" role="row">
            <span>#</span>
            <span>歌曲</span>
            <span>专辑</span>
            <span />
            <span>时长</span>
            <span />
          </div>
        )}
        {rows}
      </div>
      {menuValid && menuPresence.mounted && (
        <TrackContextMenu
          x={menu.x}
          y={menu.y}
          focusFirst={menu.focusFirst}
          closing={menuPresence.closing}
          onClose={closeMenu}
        >
          <button
            role="menuitem"
            onClick={() => playAt(menu.index)}
          >
            <Play size={15} />
            立即播放
          </button>
          <button
            role="menuitem"
            onClick={() => p.addQueue([menu.track], true)}
          >
            <ListMusic size={15} />
            下一首播放
          </button>
          <button
            role="menuitem"
            onClick={() => p.addQueue([menu.track])}
          >
            <Plus size={15} />
            加入播放队列
          </button>
          <button
            role="menuitem"
            onClick={() => void p.toggleLike(menu.track)}
          >
            <Heart size={15} />
            {p.isLiked(menu.track.id) ? "取消喜欢" : "喜欢"}
          </button>
          {onRemoveLocal && (
            <button
              role="menuitem"
              className="remove-local"
              onClick={() => onRemoveLocal(menu.track)}
            >
              <X size={15} />
              从本地音乐移除
            </button>
          )}
        </TrackContextMenu>
      )}
    </>
  );
}
function PlayingBars({ playing }: { playing: boolean }) {
  return (
    <svg
      className="playing-bars"
      data-playing={playing}
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="currentColor"
    >
      <rect x="1" y="5" width="2" height="6" rx="1" />
      <rect x="5" y="1" width="2" height="14" rx="1" />
      <rect x="9" y="3" width="2" height="10" rx="1" />
      <rect x="13" y="4" width="2" height="8" rx="1" />
    </svg>
  );
}
function moveRowFocus(event: React.KeyboardEvent<HTMLElement>) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  const target = event.currentTarget;
  const queue = target.classList.contains("queue-track");
  const row = queue ? target.parentElement : target;
  if (!row) return;
  const next = event.key === "ArrowDown" ? row.nextElementSibling
    : event.key === "ArrowUp" ? row.previousElementSibling
    : event.key === "Home" ? row.parentElement?.querySelector(queue ? ".queue-row" : ".track-row")
    : event.key === "End" ? row.parentElement?.lastElementChild : undefined;
  if (next === undefined) return;
  event.preventDefault();
  const focus = queue ? next?.querySelector(".queue-track") : next;
  if (focus instanceof HTMLElement && focus.matches(".track-row, .queue-track")) {
    focus.focus({ preventScroll: true });
    focus.scrollIntoView({ block: "nearest" });
  }
}
const TrackRow = memo(function TrackRow({
  track, index, playback, liked, compact, onArtist, onAlbum,
  play, toggle, toggleLike, menuOpen, closeMenu, openMenu,
}: TrackRowProps) {
  const active = playback !== null;
  const canPause = playback === "playing" || playback === "buffering";
  return (
    <div
      role="row"
      tabIndex={0}
      className={`track-row ${active ? "is-current" : ""}`}
      aria-current={active || undefined}
      onDoubleClick={(e) => {
        if (!(e.target instanceof Element && e.target.closest("button"))) play(index);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "Enter") {
          e.preventDefault();
          if (!e.repeat) play(index);
        } else moveRowFocus(e);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(track, index, e);
      }}
    >
      <button
        className="row-number"
        aria-label={`${canPause ? "暂停" : "播放"} ${track.name}`}
        onClick={() => active ? toggle() : play(index)}
      >
        <span className="index-number" data-digits={index >= 9999 ? 5 : index >= 999 ? 4 : undefined}>
          {active ? <PlayingBars playing={playback === "playing"} /> : index + 1}
        </span>
        <span className="row-play">
          {canPause ? (
            <Pause size={14} fill="currentColor" />
          ) : (
            <Play size={14} fill="currentColor" />
          )}
        </span>
      </button>
      <div className="track-main">
        <Artwork src={track.artwork} thumbnail />
        <div className="truncate">
          <span className="track-name" title={track.name}>
            {track.name}
          </span>
          <span className="track-artist"><ArtistCredits track={track} onArtist={onArtist} /></span>
        </div>
      </div>
      {!compact && (
        <button
          className="text-link track-album"
          disabled={!track.albumId || !onAlbum}
          onClick={() => track.albumId && onAlbum?.(track.albumId)}
          title={track.album}
        >
          {track.album || "—"}
        </button>
      )}
      <IconButton
        label={liked ? `取消喜欢 ${track.name}` : `喜欢 ${track.name}`}
        className="row-heart"
        active={liked}
        onClick={() => void toggleLike(track)}
      >
        <Heart size={15} fill={liked ? "currentColor" : "none"} />
      </IconButton>
      <span className="track-duration">
        {durationLabel(track.duration)}
      </span>
      <IconButton
        label={`${track.name} 更多操作`}
        className="row-more"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => {
          e.stopPropagation();
          if (menuOpen) closeMenu(true);
          else openMenu(track, index, e);
        }}
      >
        <MoreHorizontal size={18} />
      </IconButton>
    </div>
  );
});

function TrackContextMenu({
  x,
  y,
  focusFirst,
  closing,
  onClose,
  children,
}: {
  x: number;
  y: number;
  focusFirst: boolean;
  closing: boolean;
  onClose: (restoreFocus?: boolean) => void;
  children: ReactNode;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const { preferences } = usePlayer();
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element || closing) return;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const left = Math.max(8, Math.min(x, innerWidth - width - 8));
    const top = Math.max(8, Math.min(y, innerHeight - height - 8));
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    element.style.transformOrigin = `${Math.max(0, Math.min(width, x - left))}px ${Math.max(0, Math.min(height, y - top))}px`;
    const target = focusFirst ? element.querySelector<HTMLButtonElement>("button:not(:disabled)") : element;
    target?.focus({ preventScroll: true });
    // A second right-click can move an already mounted lens.
    element.dispatchEvent(new Event("glass-measure"));
  }, [x, y, closing, focusFirst]);
  return createPortal(
    <div
      ref={surface}
      data-glass-skip=""
      data-glass-surface={preferences.materialTheme === "classic" ? "menu" : undefined}
      className={`context-menu ${closing ? "is-closing" : ""}`}
      style={{ left: x, top: y }}
      role="menu"
      tabIndex={-1}
      aria-label="歌曲操作"
      inert={closing}
      onClick={(event) => {
        event.stopPropagation();
        if ((event.target as HTMLElement).closest("button")) onClose(true);
      }}
      onKeyDown={(event) => {
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        if (["Escape", "Tab"].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : event.key === "ArrowDown" ? (current + 1) % items.length
            : current <= 0 ? items.length - 1 : current - 1;
          items[index]?.focus({ preventScroll: true });
        }
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
// Chromium maps the input's range between the two thumb centres. Use the
// same inset for the colour boundary and the time under the pointer.
const seekThumb = 10;
function seekPoint(fraction: number) {
  return `calc(${fraction * 100}% + ${(0.5 - fraction) * seekThumb}px)`;
}

export function SeekBar({ large = false }: { large?: boolean }) {
  const p = usePlayer();
  const { position, duration } = usePlaybackClock();
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const value = Math.max(0, Math.min(drag ?? position, duration));
  const fraction = value / (duration || 1);
  const preview = drag !== null ? fraction : hover ?? fraction;
  const time = Math.round(preview * duration * 10) / 10;
  const updatePreview = (event: React.PointerEvent<HTMLInputElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    setHover(Math.min(1, Math.max(0, (event.clientX - left - seekThumb / 2) / Math.max(1, width - seekThumb))));
  };
  const cancel = () => { setDrag(null); setHover(null); };
  useEffect(cancel, [p.current?.id]);
  return (
    <div
      className={`seek-container ${large ? "large" : ""}`}
      style={{
        "--seek-thumb": `${seekThumb}px`,
        "--progress": seekPoint(fraction),
        "--preview": seekPoint(preview),
      } as CSSProperties}
    >
      <input
        type="range"
        aria-label="播放进度"
        aria-valuetext={`${durationLabel(value)} / ${durationLabel(duration)}`}
        min={0}
        max={duration || 1}
        step={0.1}
        value={value}
        disabled={!p.current || !duration}
        onPointerEnter={updatePreview}
        onPointerMove={updatePreview}
        onPointerLeave={() => setHover(null)}
        onPointerCancel={cancel}
        onBlur={cancel}
        onChange={(e) => setDrag(Number(e.target.value))}
        onPointerUp={(e) => {
          if (e.button !== 0) return;
          p.seek(Number(e.currentTarget.value));
          setDrag(null);
        }}
        onKeyUp={(e) => {
          if (
            [
              "ArrowLeft",
              "ArrowRight",
              "ArrowDown",
              "ArrowUp",
              "Home",
              "End",
              "PageUp",
              "PageDown",
            ].includes(e.key)
          ) {
            p.seek(Number(e.currentTarget.value));
            setDrag(null);
          }
        }}
      />
      <div className="seek-times" aria-hidden="true">
        {large && <span>{durationLabel(value)}</span>}
        <span className="seek-preview">{durationLabel(time)}{!large && <span> / {durationLabel(duration)}</span>}</span>
        {large && <span>-{durationLabel(Math.max(0, duration - value))}</span>}
      </div>
    </div>
  );
}
export function Transport({ large = false }: { large?: boolean }) {
  const p = usePlayer();
  const RepeatIcon = p.repeat === "one" ? Repeat1 : Repeat;
  return (
    <div className={`transport ${large ? "large" : ""}`}>
      <IconButton label="随机播放" active={p.shuffle} onClick={p.toggleShuffle}>
        <Shuffle size={large ? 20 : 14} />
      </IconButton>
      <IconButton label="上一首" disabled={!p.current} onClick={p.previous}>
        <SkipBack size={large ? 27 : 18} fill="currentColor" />
      </IconButton>
      <IconButton
        label={p.playing || p.buffering ? "暂停" : "播放"}
        className="play-toggle"
        disabled={!p.current}
        onClick={p.toggle}
      >
        {p.buffering ? (
          <LoaderCircle className="spin" size={large ? 32 : 21} />
        ) : p.playing ? (
          <Pause size={large ? 38 : 23} fill="currentColor" />
        ) : (
          <Play size={large ? 38 : 23} fill="currentColor" />
        )}
      </IconButton>
      <IconButton label="下一首" disabled={!p.queue.length} onClick={p.next}>
        <SkipForward size={large ? 27 : 18} fill="currentColor" />
      </IconButton>
      <IconButton
        label={`循环模式：${p.repeat === "off" ? "关闭" : p.repeat === "one" ? "单曲循环" : "列表循环"}`}
        active={p.repeat !== "off"}
        onClick={p.cycleRepeat}
      >
        <RepeatIcon size={large ? 20 : 14} />
      </IconButton>
    </div>
  );
}
export function VolumeSlider({ settings = false }: { settings?: boolean }) {
  const p = usePlayer();
  const level = Math.round(p.preferences.volume * 100) + "%";
  return (
    <div
      className={`liquid-range-host ${settings ? "settings-volume-slider" : "volume-slider-host"}`}
      style={{ "--range-value": level } as CSSProperties}
    >
      <input
        type="range"
        aria-label={settings ? "设置音量" : "音量"}
        aria-valuetext={level}
        min={0}
        max={1}
        step={0.01}
        value={p.preferences.volume}
        onChange={(e) => p.setVolume(Number(e.target.value))}
      />
    </div>
  );
}
export function Volume() {
  const p = usePlayer();
  const Speaker = p.preferences.volume === 0 ? VolumeX : p.preferences.volume < 0.5 ? Volume1 : Volume2;
  return (
    <div className="volume-control">
      <IconButton
        label={p.preferences.volume ? "静音" : "取消静音"}
        onClick={p.toggleMute}
      >
        <Speaker size={18} />
      </IconButton>
      <VolumeSlider />
      <span className="volume-level" aria-hidden="true">{Math.round(p.preferences.volume * 100)}%</span>
    </div>
  );
}
export function BottomPlayer({
  onExpand,
  panel,
  setPanel,
  mini = false,
  covered = false,
}: {
  onExpand: () => void;
  panel: string | null;
  setPanel: (p: string | null) => void;
  mini?: boolean;
  covered?: boolean;
}) {
  const p = usePlayer();
  const surface = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={surface}
      data-glass-host
      data-webgl-glass={covered ? undefined : "dock"}
      className={`bottom-player ${mini ? "mini" : ""}`}
      data-testid="bottom-player"
    >
      {!covered && <WebGLGlass host={surface} variant="dock" glassPreset={p.preferences.glassPreset} reduceMotion={p.reduceMotion} refreshKey={p.current?.id} />}
      <Transport />
      <button
        className="bottom-metadata"
        onClick={mini ? () => void bridge.window("mini") : onExpand}
        disabled={!mini && !p.current}
        title={mini ? "退出迷你模式" : "打开沉浸式播放器"}
      >
        <Artwork src={p.current?.artwork} />
        <span className="truncate">
          <strong title={p.current?.name}>{p.current?.name || "GlassNote"}</strong>
          <span title={p.current?.artist}>{p.current?.artist || "让音乐，回到音乐。"}</span>
        </span>
        {p.trial && <span className="trial-badge">试听</span>}
      </button>
      {mini && <MiniLyrics />}
      <div className="bottom-actions">
        <IconButton
          label="歌词侧栏"
          active={panel === "lyrics"}
          onClick={() => setPanel(panel === "lyrics" ? null : "lyrics")}
        >
          <Mic2 size={17} />
        </IconButton>
        <IconButton
          label="播放队列"
          active={panel === "queue"}
          onClick={() => setPanel(panel === "queue" ? null : "queue")}
        >
          <ListMusic size={18} />
        </IconButton>
        <Volume />
      </div>
      <SeekBar />
    </div>
  );
}
const lyricRequests = new Map<string, Promise<LyricLine[]>>();
const lyricCacheListeners = new Set<() => void>();
let lyricCacheRevision = 0;
const emptyLyrics: LyricLine[] = [];
export function clearLyricsCache() {
  lyricRequests.clear();
  lyricCacheRevision++;
  for (const listener of lyricCacheListeners) listener();
}
function loadLyrics(id: Track["id"]) {
  const key = String(id);
  const existing = lyricRequests.get(key);
  if (existing) return existing;
  const revision = lyricCacheRevision;
  const request = bridge.api<LyricLine[]>("lyrics", { id }).catch((error) => {
    if (lyricRequests.get(key) === request) lyricRequests.delete(key);
    throw error;
  });
  if (revision === lyricCacheRevision) {
    lyricRequests.set(key, request);
    if (lyricRequests.size > 80)
      lyricRequests.delete(lyricRequests.keys().next().value!);
  }
  return request;
}
export function useLyrics(track: Track | null) {
  const [cacheVersion, setCacheVersion] = useState(lyricCacheRevision);
  useEffect(() => {
    const sync = () => setCacheVersion(lyricCacheRevision);
    lyricCacheListeners.add(sync);
    return () => { lyricCacheListeners.delete(sync); };
  }, []);
  const id = track && !isLocalTrack(track) ? track.id : null;
  // Returning to a failed song starts a new request, even after a quick A → B → A.
  const request = useMemo(() => ({ id, cacheVersion }), [id, cacheVersion]);
  const [result, setResult] = useState<{ request: typeof request; lines: LyricLine[]; error: string }>();
  useEffect(() => {
    if (request.id == null) return;
    let live = true;
    loadLyrics(request.id).then(
      lines => { if (live) setResult({ request, lines, error: "" }); },
      error => { if (live) setResult({ request, lines: emptyLyrics, error: messageOf(error) }); },
    );
    return () => { live = false; };
  }, [request]);
  // The desktop window publishes in a layout effect. Never expose the previous
  // song's cues during the commit before the new request starts.
  const ready = result?.request === request ? result : undefined;
  return { lines: ready?.lines ?? emptyLyrics, loading: id != null && !ready, error: ready?.error ?? "" };
}

export function DesktopLyricsControls() {
  const p = usePlayer();
  const { open, locked } = p.desktopLyrics;
  return (
    <>
      <IconButton label="桌面歌词" active={open} onClick={p.toggleDesktopLyrics}
        title={open ? "关闭桌面歌词" : "打开桌面歌词"}>
        <Captions size={19} />
      </IconButton>
      {open && locked && (
        <IconButton label="解锁桌面歌词" active onClick={() => p.lockDesktopLyrics(false)}>
          <LockKeyhole size={16} />
        </IconButton>
      )}
    </>
  );
}

/** Audio timeupdate events keep arriving in the tray. The transparent window
 * interpolates between them, so this window needs no background timer or RAF. */
export function DesktopLyricsSync() {
  const { current, playing, buffering, preferences, reduceMotion, resolvedTheme } = usePlayer();
  const theme = preferences.desktopLyricsTheme === "follow" ? resolvedTheme : preferences.desktopLyricsTheme;
  const { clock, position } = usePlaybackClock();
  const { lines, loading, error } = useLyrics(current);
  const { desktopLyricsFontSize, lyricTranslation, lyricRomanization } = preferences;
  const mediaPosition = lines.length ? position : null;
  const cue = useRef<{ line: LyricLine; words: LyricWord[] } | null>(null);
  useLayoutEffect(() => {
    const time = clock();
    const index = lyricIndexAt(lines, time);
    const line = lines[index];
    const next = lines[index + 1];
    const duration = line ? lineDuration(line, next?.time) : 0;
    // Reuse this cue across audio timeupdate events, including in the tray.
    if (!line) cue.current = null;
    else if (cue.current?.line !== line) {
      cue.current = { line, words: line.words?.length ? line.words : estimateLyricProgress(line, next?.time) };
    }
    bridge.desktopLyrics.update({
      theme,
      text: line?.text || current?.name || "GlassNote",
      secondary: (lyricTranslation && line?.translation) ||
        (lyricRomanization && line?.romanization) || next?.text ||
        (line ? "" : loading ? "正在加载歌词" : error ? "暂时无法获取歌词" : current?.artist || "播放音乐，跟随歌词"),
      words: cue.current?.words,
      position: time,
      progress: duration ? Math.min(1, Math.max(0, (time - line.time) / duration)) : 0,
      duration,
      playing: playing && !buffering,
      reduceMotion,
      fontSize: desktopLyricsFontSize,
    });
  }, [current, clock, mediaPosition, lines, loading, error, playing, buffering, reduceMotion,
    desktopLyricsFontSize, lyricTranslation, lyricRomanization, theme]);
  return null;
}

function MiniLyrics() {
  const p = usePlayer();
  const { position, clock } = usePlaybackClock();
  const { lines, loading, error } = useLyrics(p.current);
  const container = useRef<HTMLDivElement>(null);
  const active = useLyricTimeline({
    container,
    lines,
    clock,
    horizontal: true,
    playing: p.playing && !p.buffering,
    reduceMotion: p.reduceMotion,
    position,
  });
  const line = p.current && !loading ? lines[active] : undefined;
  let original = line?.text || "前奏";
  let secondary =
    (p.preferences.lyricTranslation && line?.translation) ||
    (p.preferences.lyricRomanization && line?.romanization) ||
    lines[active + 1]?.text ||
    "";
  if (!p.current) {
    original = "歌词，随音乐而来";
    secondary = "播放一首喜欢的歌";
  } else if (loading) {
    original = "正在加载歌词";
    secondary = p.current.artist;
  } else if (!lines.length) {
    original = isLocalTrack(p.current) ? "本地音乐" : "此刻，听音乐就好";
    secondary = error ? "暂时无法获取歌词" : "这首歌曲暂时没有歌词";
  }
  return (
    <div
      ref={container}
      className="mini-lyrics"
      aria-label="迷你同步歌词"
      data-active-line={active}
      data-loading={loading || undefined}
      title={error || [original, secondary].filter(Boolean).join("\n")}
    >
      <span className="mini-lyric-original" title={original} data-line={line ? active : undefined}>
        <span className="mini-lyric-content">{line
          ? <LyricText line={line} active nextTime={lines[active + 1]?.time} />
          : original}</span>
      </span>
      {secondary && <span className="mini-lyric-secondary" title={secondary}>
        <span className="mini-lyric-content">{secondary}</span>
      </span>}
    </div>
  );
}
const LyricText = memo(function LyricText({ line, active, nextTime }: {
  line: LyricLine;
  active: boolean;
  nextTime?: number;
}) {
  const timed = !!line.words?.length;
  const units = timed ? line.words : active ? estimateLyricProgress(line, nextTime) : null;
  if (!units) return <span className="lyric-plain">{line.text}</span>;
  return units.map((word, index) => (
    <span
      key={index}
      className={timed ? "lyric-unit lyric-word" : "lyric-unit lyric-estimate"}
      data-word-start={word.start}
      data-word-duration={word.duration}
    >
      {word.text}
    </span>
  ));
});

interface LyricDisplay {
  translation: boolean;
  romanization: boolean;
  seek: (time: number) => void;
}
const LyricButton = memo(function LyricButton({ line, index, offset, nextTime, translation, romanization, seek }: LyricDisplay & {
  line: LyricLine;
  index: number;
  offset: number;
  nextTime?: number;
}) {
  return (
    <button
      data-line={index}
      className={`lyric-line ${offset === 0 ? "focused" : ""} ${offset < 0 ? "passed" : ""}`}
      aria-current={offset === 0 || undefined}
      style={{ "--distance": Math.abs(offset) } as CSSProperties}
      onClick={() => seek(line.time)}
    >
      <span className="lyric-copy">
        <span className="lyric-original">
          <LyricText line={line} active={offset === 0} nextTime={nextTime} />
        </span>
        {translation && line.translation && <span className="lyric-translation">{line.translation}</span>}
        {romanization && line.romanization && <span className="lyric-romanization">{line.romanization}</span>}
      </span>
    </button>
  );
});

// Clock updates reach only the timeline. When the cue advances, the signed
// distance keeps the same props for all lines outside the four-line fade.
const LyricLines = memo(function LyricLines({ lines, active, ...display }: LyricDisplay & {
  lines: LyricLine[];
  active: number;
}) {
  return lines.map((line, i) => (
    <LyricButton key={`${line.time}-${i}`} line={line} index={i} nextTime={lines[i + 1]?.time}
      offset={Math.max(-4, Math.min(4, i - active))} {...display} />
  ));
});

export function Lyrics({
  immersive = false,
  stageFocus = false,
  onToggleFocus,
}: {
  immersive?: boolean;
  stageFocus?: boolean;
  onToggleFocus?: () => void;
}) {
  const p = usePlayer();
  const { position, clock } = usePlaybackClock();
  const { lines, loading, error } = useLyrics(p.current);
  const container = useRef<HTMLDivElement>(null);
  const followTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [focusOffset, setFocusOffset] = useState(0);
  const [following, setFollowing] = useState(true);
  const { seekLyric } = p;
  const seekLine = useCallback((time: number) => {
    clearTimeout(followTimer.current);
    seekLyric(time);
    setFollowing(true);
  }, [seekLyric]);
  const layoutKey = `${p.preferences.lyricTranslation}|${p.preferences.lyricRomanization}|${stageFocus}`;
  const active = useLyricTimeline({
    container,
    lines,
    clock,
    playing: p.playing && !p.buffering,
    position,
    reduceMotion: p.reduceMotion,
  });
  useLayoutEffect(() => {
    const scroll = container.current;
    if (!scroll) return;
    const artwork = immersive && !stageFocus
      ? scroll.closest(".immersive-layout")?.querySelector(".big-artwork-space")
      : null;
    const measure = () => {
      const bounds = scroll.getBoundingClientRect();
      const cover = artwork?.getBoundingClientRect();
      const offset = stageFocus
        ? scroll.clientHeight * 0.47
        : cover
          ? cover.top + cover.height / 2 - bounds.top
          : scroll.clientHeight * 0.4;
      const focus = Math.max(50, Math.min(scroll.clientHeight - 50, offset));
      scroll.style.setProperty("--lyrics-focus", `${focus}px`);
      setFocusOffset(focus);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    if (artwork) observer.observe(artwork);
    return () => observer.disconnect();
  }, [immersive, stageFocus, lines.length, loading]);
  useLyricFollow({
    container,
    active,
    lines,
    following,
    focusOffset,
    reduceMotion: p.reduceMotion,
    layoutKey,
  });
  useEffect(() => {
    setFollowing(true);
    return () => clearTimeout(followTimer.current);
  }, [p.current?.id]);
  const browse = () => {
    setFollowing(false);
    clearTimeout(followTimer.current);
    followTimer.current = setTimeout(() => setFollowing(true), 6000);
  };
  if (!p.current)
    return (
      <EmptyState
        icon={<Mic2 />}
        title="歌词，随音乐而来"
        description="播放一首歌曲，在这里跟随每一句。"
      />
    );
  if (loading) return <Loading label="正在加载歌词" />;
  if (!lines.length)
    return (
      <EmptyState
        icon={<AudioLines />}
        title={isLocalTrack(p.current) ? "本地音乐" : "此刻，听音乐就好"}
        description={error || "这首歌曲暂时没有歌词。"}
      />
    );
  const hasTranslation = lines.some((line) => !!line.translation);
  const hasRomanization = lines.some((line) => !!line.romanization);
  return (
    <div
      className={`lyrics-wrap ${immersive ? "immersive-lyrics" : ""} ${stageFocus ? "is-stage-focus" : ""}`}
      style={{ paddingTop: 46 }}
    >
      <div className="lyrics-right-tools">
        {immersive && onToggleFocus && (
          <button
            type="button"
            className={`lyric-stage-focus-btn${stageFocus ? " active" : ""}`}
            aria-pressed={stageFocus}
            aria-label={stageFocus ? "退出专注歌词" : "专注歌词"}
            title={stageFocus ? "回到分栏视图 (Esc)" : "隐藏封面，居中显示歌词"}
            onClick={onToggleFocus}
          >
            {stageFocus ? <PanelLeftOpen size={14} aria-hidden /> : <PanelLeftClose size={14} aria-hidden />}
            <span>{stageFocus ? "分栏" : "专注歌词"}</span>
          </button>
        )}
        <div className="lyrics-quick-toggles" role="group" aria-label="歌词显示">
          <button
            type="button"
            className={`lyrics-toggle-chip${p.preferences.lyricTranslation ? " active" : ""}`}
            data-unavailable={!hasTranslation || undefined}
            aria-pressed={p.preferences.lyricTranslation}
            aria-label="显示翻译"
            title={hasTranslation ? "显示翻译" : "当前歌曲暂无翻译（点击仍可切换全局开关）"}
            onClick={() => {
              const next = !p.preferences.lyricTranslation;
              p.setPreferences({ lyricTranslation: next });
              if (next && !hasTranslation) p.notify("当前歌曲暂无翻译，已开启全局翻译");
            }}
          >译</button>
          <button
            type="button"
            className={`lyrics-toggle-chip${p.preferences.lyricRomanization ? " active" : ""}`}
            data-unavailable={!hasRomanization || undefined}
            aria-pressed={p.preferences.lyricRomanization}
            aria-label="显示音译"
            title={hasRomanization ? "显示音译（罗马音）" : "当前歌曲暂无音译（点击仍可切换全局开关）"}
            onClick={() => {
              const next = !p.preferences.lyricRomanization;
              p.setPreferences({ lyricRomanization: next });
              if (next && !hasRomanization) p.notify("当前歌曲暂无音译，已开启全局音译");
            }}
          >音</button>
        </div>
      </div>
      <div
        ref={container}
        className="lyrics-scroll"
        data-browsing={!following || undefined}
        onWheel={browse}
        onKeyDown={(e) => {
          if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"].includes(e.key)) browse();
        }}
        onFocus={(e) => {
          if (stageFocus && e.target.matches(".lyric-line:focus-visible")) browse();
        }}
        onTouchMove={browse}
        onDoubleClick={(e) => {
          if (!immersive || !onToggleFocus) return;
          if (e.target === e.currentTarget || (e.target instanceof Element && e.target.classList.contains("lyrics-spacer"))) {
            onToggleFocus();
          }
        }}
        tabIndex={0}
        aria-label="同步歌词"
      >
        <div className="lyrics-spacer" />
        <LyricLines
          lines={lines}
          active={active}
          translation={p.preferences.lyricTranslation}
          romanization={p.preferences.lyricRomanization}
          seek={seekLine}
        />
        {immersive && p.preferences.lyricGlass && lines[active] && (
          <LyricBubble
            active={active}
            interval={lines[active + 1] ? lines[active + 1].time - lines[active].time : 4}
            layoutKey={layoutKey}
            glassPreset={p.preferences.glassPreset}
            reduceMotion={p.reduceMotion}
          />
        )}
        <div className="lyrics-spacer" />
      </div>
      {!following && (
        <button className="follow-lyrics" onClick={() => setFollowing(true)}>
          <AudioLines size={14} />
          回到当前歌词
        </button>
      )}
    </div>
  );
}
const QueueRow = memo(function QueueRow({ track, slot, playback, play, remove }: {
  track: Track;
  slot: string;
  playback: RowPlayback;
  play: (slot: string) => void;
  remove: (slot: string, keyboard: boolean) => void;
}) {
  const active = playback !== null;
  return (
    <div className={`queue-row ${active ? "is-current" : ""}`}>
      <button className="queue-track" aria-current={active || undefined}
        onKeyDown={moveRowFocus} onClick={() => play(slot)}>
        <Artwork src={track.artwork} thumbnail />
        <span className="truncate" title={`${track.name} · ${track.artist}`}>
          <strong>{track.name}</strong>
          <small>{track.artist}</small>
        </span>
        {active && <PlayingBars playing={playback === "playing"} />}
      </button>
      <IconButton label={`移除 ${track.name}`} className="queue-remove" onClick={e => remove(slot, e.detail === 0)}>
        <X size={16} />
      </IconButton>
    </div>
  );
});

export function QueuePanel({
  onClose,
  immersive = false,
  open = true,
}: {
  onClose?: () => void;
  immersive?: boolean;
  open?: boolean;
}) {
  const p = usePlayer();
  const list = useRef<HTMLDivElement>(null);
  const { queue, queueIndex, removeQueue } = p;
  const playAt = usePlayAt(queue, p.play);
  // Removing an earlier entry changes the position of every following song.
  // Resolve its occurrence key on activation, using the last committed queue.
  const { groups, slots } = useMemo(() => {
    const slots = new Map<string, number>();
    return { groups: groupRows(queue, slots), slots };
  }, [queue]);
  const positions = useRef(slots);
  useLayoutEffect(() => { positions.current = slots; }, [slots]);
  const heading = useRef<HTMLDivElement>(null);
  const restoreIndex = useRef<number | null>(null);
  const play = useCallback((slot: string) => {
    const index = positions.current.get(slot);
    if (index !== undefined) playAt(index);
  }, [playAt]);
  const remove = useCallback((slot: string, keyboard: boolean) => {
    const index = positions.current.get(slot);
    if (index === undefined) return;
    if (keyboard) restoreIndex.current = index;
    removeQueue(index);
  }, [removeQueue]);
  const renderRow = useCallback<RenderRow>((key, { track, playback }) => (
    <QueueRow key={key} slot={key} track={track} playback={playback} play={play} remove={remove} />
  ), [play, remove]);
  const rows = useRows(groups, queueIndex, renderRow, p);
  const hasCurrent = queueIndex >= 0 && queueIndex < queue.length;
  const locateCurrent = useCallback((keyboard = false) => {
    const row = list.current?.querySelector<HTMLElement>(".queue-row.is-current");
    row?.scrollIntoView({ block: "center" });
    if (keyboard) row?.querySelector<HTMLButtonElement>(".queue-track")?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (open && hasCurrent) locateCurrent();
  }, [open, hasCurrent, locateCurrent]);
  useLayoutEffect(() => {
    const index = restoreIndex.current;
    restoreIndex.current = null;
    if (!open || index === null) return;
    const row = list.current?.children.item(Math.min(index, queue.length - 1));
    const control = row?.querySelector<HTMLButtonElement>(".queue-remove") ??
      heading.current?.querySelector<HTMLButtonElement>("button") ?? heading.current;
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: "nearest" });
  }, [open, queue]);
  return (
    <div className={`queue-panel ${immersive ? "immersive-queue" : ""}`}>
      <div className="panel-heading" ref={heading} tabIndex={-1}>
        <div>
          <h3>待播清单</h3>
          <span>{p.queue.length} 首歌曲</span>
        </div>
        <div>
          {hasCurrent && queue.length > 1 && (
            <IconButton label="定位当前歌曲" onClick={e => locateCurrent(e.detail === 0)}>
              <LocateFixed size={16} />
            </IconButton>
          )}
          {queue.length > 1 && (
            <button className="text-link" onClick={p.clearQueue}>
              清空
            </button>
          )}
          {onClose && (
            <IconButton label="关闭队列" onClick={onClose}>
              <X size={18} />
            </IconButton>
          )}
        </div>
      </div>
      {p.queue.length ? (
        <div className="queue-scroll" ref={list} data-glass-rows="">
          {rows}
        </div>
      ) : (
        <EmptyState
          icon={<ListMusic />}
          title="队列空空的"
          description="从歌单中选首歌开始吧。"
        />
      )}
    </div>
  );
}
function ArtistCredits({ track, onArtist }: { track: Track; onArtist?: (id: number) => void }) {
  // Older saved queues have the combined credits and only the first artist's ID.
  if (!onArtist || (!track.artists?.length && !track.artistId)) {
    return <span className="artist-name" title={track.artist}>{track.artist || "未知艺人"}</span>;
  }
  const artists = track.artists?.length ? track.artists : track.artist.split(" / ").map((name, i) => ({
    name, id: i === 0 ? track.artistId : undefined,
  }));
  return (
    <span className="artist-credits">
      {artists.map(({ name, id }, index) => (
        <span className="artist-credit" key={index}>
          {index > 0 && <span aria-hidden="true"> / </span>}
          {id !== undefined && id > 0 && Number.isSafeInteger(id) ? (
            <button
              type="button"
              className="text-link artist-name"
              title={`查看 ${name} 的艺人主页`}
              onClick={() => onArtist(id)}
            >
              {name}
            </button>
          ) : <span className="artist-name" title={name}>{name}</span>}
        </span>
      ))}
    </span>
  );
}

function StageMiniBar({ onExitFocus }: { onExitFocus: () => void }) {
  const p = usePlayer();
  const { position, duration } = usePlaybackClock();
  const liked = !!p.current && p.isLiked(p.current.id);
  const progress = duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0;
  return (
    <div
      className="stage-mini-bar"
      style={{ "--mini-progress": `${progress.toFixed(2)}%` } as CSSProperties}
      role="region"
      aria-label="专注歌词播放控制"
    >
      <button
        type="button"
        className="stage-mini-track"
        data-liquid-exclude=""
        onClick={onExitFocus}
        title="返回封面分栏视图"
      >
        <Artwork src={p.current?.artwork} name={p.current?.name} className="stage-mini-art" />
        <span className="truncate">
          <strong>{p.current?.name || "GlassNote"}</strong>
          <small>{p.current?.artist || ""}</small>
        </span>
      </button>
      <div className="stage-mini-controls">
        <IconButton label="上一首" disabled={!p.current} onClick={p.previous}>
          <SkipBack size={15} fill="currentColor" />
        </IconButton>
        <IconButton
          label={p.playing || p.buffering ? "暂停" : "播放"}
          className="stage-mini-play"
          disabled={!p.current}
          onClick={p.toggle}
        >
          {p.buffering ? (
            <LoaderCircle className="spin" size={16} />
          ) : p.playing ? (
            <Pause size={17} fill="currentColor" />
          ) : (
            <Play size={17} fill="currentColor" />
          )}
        </IconButton>
        <IconButton label="下一首" disabled={!p.queue.length} onClick={p.next}>
          <SkipForward size={15} fill="currentColor" />
        </IconButton>
        <IconButton
          label={liked ? "取消喜欢" : "喜欢歌曲"}
          disabled={!p.current}
          active={liked}
          onClick={() => p.current && void p.toggleLike(p.current)}
        >
          <Heart size={15} fill={liked ? "currentColor" : "none"} />
        </IconButton>
      </div>
      <div className="stage-mini-progress" aria-hidden="true">
        <span />
      </div>
    </div>
  );
}

export function ImmersivePlayer({
  surface,
  settingsOpen,
  onClose,
  onArtist,
  closing = false,
  fullscreenExit = false,
  fullscreen = false,
  onToggleFullscreen,
}: {
  surface: RefObject<HTMLDivElement | null>;
  settingsOpen: boolean;
  onClose: () => void;
  onArtist: (id: number) => void;
  closing?: boolean;
  fullscreenExit?: boolean;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}) {
  const p = usePlayer();
  const [mode, setMode] = useState<"lyrics" | "queue" | null>("lyrics");
  const [stageFocus, setStageFocus] = useState(false);
  const [chromeIdle, setChromeIdle] = useState(false);
  const [atmosphere, setAtmosphere] = useState<CoverAtmosphere>(DEFAULT_ATMOSPHERE);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lyricPresence = usePresence(
    mode === "lyrics",
    180,
    p.reduceMotion,
  );
  const queuePresence = usePresence(
    mode === "queue",
    180,
    p.reduceMotion,
  );
  const liked = !!p.current && p.isLiked(p.current.id);
  const focusActive = stageFocus && mode === "lyrics";

  useEffect(() => {
    if (mode !== "lyrics" && stageFocus) setStageFocus(false);
  }, [mode, stageFocus]);

  useEffect(() => {
    if (!focusActive || settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setStageFocus(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [focusActive, settingsOpen]);

  useEffect(() => {
    clearTimeout(idleTimer.current);
    if (!focusActive || !p.playing || p.reduceMotion) {
      setChromeIdle(false);
      return;
    }
    const arm = () => {
      setChromeIdle(false);
      clearTimeout(idleTimer.current);
      idleTimer.current = setTimeout(() => setChromeIdle(true), 2800);
    };
    arm();
    const host = surface.current;
    host?.addEventListener("pointermove", arm, { passive: true });
    host?.addEventListener("pointerdown", arm, { passive: true });
    host?.addEventListener("keydown", arm);
    return () => {
      clearTimeout(idleTimer.current);
      host?.removeEventListener("pointermove", arm);
      host?.removeEventListener("pointerdown", arm);
      host?.removeEventListener("keydown", arm);
    };
  }, [focusActive, p.playing, p.reduceMotion, surface]);

  const handleModeChange = useCallback((next: "lyrics" | "queue" | null) => {
    if (next !== "lyrics") setStageFocus(false);
    setMode(next);
  }, []);

  return (
    <div
      className={`immersive-player ${mode ? "split" : ""} ${focusActive ? "stage-focus" : ""} ${focusActive && chromeIdle ? "stage-chrome-idle" : ""} ${p.playing ? "is-playing" : ""} ${closing ? "is-closing" : ""} ${fullscreenExit ? "is-fullscreen-exit" : ""}`}
      ref={surface}
      style={atmosphere.cssVars as CSSProperties}
      data-testid="immersive-player"
      inert={closing}
    >
      <FlowBackground
        artwork={p.current?.artwork}
        reduceMotion={p.reduceMotion}
        playing={p.playing && !p.buffering}
        onAtmosphere={setAtmosphere}
      />
      <div className="immersive-shade" />
      <div className="immersive-chrome">
        <div>
          <IconButton label="收起播放器" onClick={onClose}>
            <ChevronDown size={21} />
          </IconButton>
          <IconButton
            label="迷你播放器"
            onClick={() => void bridge.window("mini")}
          >
            <PictureInPicture2 size={17} />
          </IconButton>
        </div>
        <div>
          <Volume />
          <IconButton
            label={fullscreen ? "退出全屏" : "进入全屏"}
            onClick={onToggleFullscreen ?? (() => void bridge.window("fullscreen", !fullscreen))}
          >
            {fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </IconButton>
        </div>
      </div>
      <div className="immersive-layout">
        <div className="player-column" inert={focusActive} aria-hidden={focusActive || undefined}>
          <div className="big-artwork-space">
            <Artwork
              src={p.current?.artwork}
              name={p.current?.name}
              className="big-artwork"
            />
          </div>
          <div className="immersive-metadata">
            <div className="truncate">
              <h2>{p.current?.name || "还没有正在播放的歌曲"}</h2>
              <p>
                {p.current?.artist ? <ArtistCredits track={p.current} onArtist={onArtist} /> : "选一首喜欢的音乐"}
                {p.trial && <span className="trial-note">试听片段</span>}
              </p>
            </div>
            <IconButton
              label={liked ? "取消喜欢" : "喜欢歌曲"}
              disabled={!p.current}
              active={liked}
              onClick={() => p.current && void p.toggleLike(p.current)}
            >
              <Heart size={22} fill={liked ? "currentColor" : "none"} />
            </IconButton>
          </div>
          <SeekBar large />
          <Transport large />
          <div className="immersive-album">{p.current?.album}</div>
        </div>
        {(lyricPresence.mounted || queuePresence.mounted) && (
          <div className="immersive-right">
            {lyricPresence.mounted && (
              <div
                className={`immersive-layer ${lyricPresence.closing ? "is-closing" : ""}`}
                inert={lyricPresence.closing}
              >
                <Lyrics
                  immersive
                  stageFocus={focusActive}
                  onToggleFocus={() => setStageFocus((v) => !v)}
                />
              </div>
            )}
            {queuePresence.mounted && (
              <div
                className={`immersive-layer ${queuePresence.closing ? "is-closing" : ""}`}
                inert={queuePresence.closing}
              >
                <QueuePanel immersive open={mode === "queue" && !closing} />
              </div>
            )}
          </div>
        )}
      </div>
      {focusActive && <StageMiniBar onExitFocus={() => setStageFocus(false)} />}
      <div className="immersive-footer">
        <DesktopLyricsControls />
        <GlassModeSwitch mode={mode} glassPreset={p.preferences.glassPreset} onChange={handleModeChange} reduceMotion={p.reduceMotion} artwork={p.current?.artwork} />
      </div>
    </div>
  );
}
