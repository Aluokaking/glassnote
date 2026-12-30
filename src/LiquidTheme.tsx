import { memo, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { controlGlass, trackMenuGlass, type GlassPreset } from "./glass-presets";
import { LiquidGlider } from "./LiquidGlider";
import type { Preferences } from "./types";
import { onVisibilityChange, windowHidden } from "./window-visibility";
import { GlassLayer } from "./vendor/liquid-glass/glass-layer";
import { rowsInRange } from "./vendor/liquid-glass/dom-snapshot";
import "./liquid-theme.css";

type SurfaceKind = keyof typeof controlGlass;
type Surface = { host: HTMLElement; id: number; kind: SurfaceKind };

// Lyrics and track names remain typography. Their surrounding playback actions,
// navigation, cards, sliders, switches and window controls receive the actual lens.
const POPOVERS = ".quality-select-menu, .context-menu";
const CANDIDATES = `.app-shell button:not(.track-row button, .queue-row button, .text-link, .lyric-line), .app-shell .sidebar, .app-shell .liquid-range-host, ${POPOVERS}`;
const ROW_ACTIONS = ".row-number, .row-heart, .row-more";
const EXCLUDED = ".glass-mode-switch, .lyric-line, .text-link, [data-liquid-exclude], [data-glass-drop], [role='separator']";
const SELECTED = ".selected, .active, .toggle-switch.on, [aria-pressed='true'], [aria-checked='true'], [aria-selected='true']";
const GLIDER_NAV = ".sidebar .nav-item, .settings-sidebar .nav-item";
// A liked track still gets its three lenses together, only while its row is active.
const PINNED = `.sidebar, .bottom-metadata, .play-toggle, .liquid-range-host, ${POPOVERS},
  .quick-card, .queue-row.is-current, button:is(${SELECTED}):not(.track-row button, .queue-row button, .glass-mode-button, ${GLIDER_NAV})`;
let nextId = 0;

// Local screen changes (settings tabs and portals) don't change the app route.
// Notify after layout, once a newly opened menu has been positioned.
const layoutEvent = "glassnote:liquid-layout";
export function useLiquidLayout(key: string | boolean) {
  const previous = useRef(key);
  useLayoutEffect(() => {
    if (key === previous.current) return;
    previous.current = key;
    document.dispatchEvent(new Event(layoutEvent));
  }, [key]);
}

function kindOf(host: HTMLElement): SurfaceKind {
  if (host.classList.contains("sidebar")) return "sidebar";
  if (host.classList.contains("liquid-range-host")) return "slider";
  if (host.matches(POPOVERS)) return "popover";
  if (host.matches(".media-card, .queue-row")) return "card";
  if (host.matches(".quick-card.daily")) return "daily";
  if (host.matches(".quick-card.roaming")) return "radio";
  if (host.matches(".quick-card.favorites")) return "liked";
  if (host.matches(".primary-button, .play-toggle")) return "accent";
  if (host.matches(SELECTED)) return "selected";
  return "button";
}

function surfaceFor(host: HTMLElement, old?: Surface): Surface {
  const kind = kindOf(host);
  return old && old.kind === kind ? old : { host, kind, id: old?.id ?? ++nextId };
}

function interactionTarget(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const target = node.closest<HTMLElement>(".track-row, .queue-row") ?? node.closest("button");
  if (target?.matches(GLIDER_NAV)) return null;
  return target?.closest(".app-shell") && !target.closest(EXCLUDED + ", [hidden], [inert], [aria-hidden='true']") ? target : null;
}

// Pointer/focus changes only reconcile the two active targets and the small
// list of already visible, pinned surfaces. No document scan or row measures.
function trackInteractions(commit: (surfaces: Surface[]) => void, reduceMotion: boolean) {
  let pinned: Surface[] = [];
  const hovered = () => interactionTarget(document.querySelector(".app-shell :is(.track-row, .queue-row, button):hover"));
  const focused = () => interactionTarget(document.activeElement?.matches(":focus-visible") ? document.activeElement : null);
  let pointer = windowHidden() ? null : hovered();
  let focus = windowHidden() ? null : focused();
  const transient = new Map<HTMLElement, Surface>();
  const leaving = new Set<HTMLElement>();
  let exitTimer = 0;
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };

  function release(host: HTMLElement) {
    leaving.delete(host);
    delete host.dataset.liquidLeaving;
    transient.delete(host);
  }
  function reconcile() {
    const active = new Set<HTMLElement>();
    for (const target of [pointer, focus]) {
      if (!target?.isConnected || target.closest("[hidden], [inert]")) continue;
      if (target.matches(".track-row")) {
        for (const action of target.querySelectorAll<HTMLElement>(ROW_ACTIONS)) active.add(action);
      } else active.add(target);
    }
    for (const { host } of pinned) {
      active.delete(host);
      if (transient.has(host)) release(host);
    }
    const exiting: HTMLElement[] = [];
    for (const host of transient.keys()) {
      if (active.has(host)) continue;
      if (reduceMotion || !host.isConnected || windowHidden() || host.closest("[inert], [hidden]")) release(host);
      else if (!leaving.has(host)) exiting.push(host);
    }
    if (exiting.length) {
      // Keep just the most recent exit. A wheel gesture can cross dozens of
      // rows in one fade, and re-entering a lens must preserve its spring.
      clearTimeout(exitTimer);
      for (const host of leaving) if (!active.has(host)) release(host);
      exitTimer = window.setTimeout(() => {
        for (const host of leaving) release(host);
        commit([...pinned, ...transient.values()]);
      }, 150);
      for (const host of exiting) {
        leaving.add(host);
        host.dataset.liquidLeaving = "";
      }
    }
    for (const host of active) {
      if (leaving.delete(host)) delete host.dataset.liquidLeaving;
      transient.set(host, surfaceFor(host, transient.get(host)));
    }
    commit([...pinned, ...transient.values()]);
  }
  function point(event: PointerEvent) {
    if (event.pointerType === "touch" || windowHidden()) return;
    const next = interactionTarget(event.type === "pointerout" ? event.relatedTarget : event.target);
    if (next === pointer) return;
    pointer = next;
    // Register the native spring before pointerenter, and let the engine
    // draw its first frame in the commit microtask before the next paint.
    flushSync(reconcile);
  }
  function refocus() {
    // React can move focus during a layout effect. Wait for focusin after
    // focusout before testing keyboard modality or flushing the portals.
    queueMicrotask(() => {
      if (listeners.signal.aborted || windowHidden()) return;
      const next = focused();
      if (next === focus) return;
      focus = next;
      flushSync(reconcile);
    });
  }
  function clear() {
    pointer = focus = null;
    reconcile();
  }
  document.addEventListener("pointerover", point, options);
  document.addEventListener("pointerout", point, options);
  document.addEventListener("focusin", refocus, options);
  document.addEventListener("focusout", refocus, options);
  window.addEventListener("blur", clear, { signal: listeners.signal });
  window.addEventListener("focus", refocus, { signal: listeners.signal });
  return {
    reconcile,
    visibilityChanged() {
      if (windowHidden()) {
        clearTimeout(exitTimer);
        clear();
      } else {
        // Focus can return before Electron reports the window as visible.
        // Restore both targets in the upcoming membership scan.
        pointer = hovered();
        focus = focused();
      }
    },
    update(next: Surface[]) {
      pinned = next;
      if (windowHidden() || !pointer?.isConnected) pointer = null;
      if (windowHidden() || !focus?.isConnected) focus = null;
      reconcile();
    },
    dispose() {
      listeners.abort();
      clearTimeout(exitTimer);
      for (const host of transient.keys()) release(host);
    },
  };
}

// Siblings share clipping ancestors. Keep metrics for this scan only, so no
// resize, scroll or font-scale change can be served a previous frame's bounds.
function visibilityCheck(immersive: Element | null) {
  const clips = /hidden|clip|auto|scroll/;
  const metrics = new Map<HTMLElement, {
    hidden: boolean; clipX: boolean; clipY: boolean; rect?: DOMRect;
  }>();
  const width = innerWidth, height = innerHeight;
  return (host: HTMLElement) => {
    if (!host.isConnected || host.closest(EXCLUDED + ", [hidden], [inert], [aria-hidden='true']")) return false;
    if (host.hasAttribute("data-glass-host") && !host.hasAttribute("data-liquid-control")) return false;
    // Settings is translucent. Only an opaque full player hides the page beneath.
    if (immersive && !immersive.contains(host) && !host.closest(`.window-controls, .modal-backdrop, ${POPOVERS}`)) return false;
    const area = host.getBoundingClientRect();
    const buffer = host.matches(".media-card") ? ROW_BUFFER : 0;
    let left = Math.max(0, area.left), top = Math.max(-buffer, area.top);
    let right = Math.min(width, area.right), bottom = Math.min(height + buffer, area.bottom);
    if (area.width < 4 || area.height < 4 || right <= left || bottom <= top) return false;
    for (let node: HTMLElement | null = host; node; node = node.parentElement) {
      let info = metrics.get(node);
      if (!info) {
        const style = getComputedStyle(node);
        info = {
          hidden: style.display === "none" || style.visibility === "hidden" ||
            (Number(style.opacity) === 0 && style.animationName === "none"),
          clipX: clips.test(style.overflowX),
          clipY: clips.test(style.overflowY),
        };
        metrics.set(node, info);
      }
      if (info.hidden) return false;
      if (node === host) info.rect = area;
      else if (info.clipX || info.clipY) {
        const clip = info.rect ??= node.getBoundingClientRect();
        if (info.clipX) { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
        if (info.clipY) { top = Math.max(top, clip.top - buffer); bottom = Math.min(bottom, clip.bottom + buffer); }
        if (right <= left || bottom <= top) return false;
      }
    }
    return true;
  };
}

// The track list keeps its DOM for keyboard navigation. Locate the small range
// of lenses to keep warm without measuring every row in a long playlist.
const ROW_BUFFER = 220;
function trackControls(scroller: HTMLElement, lists: Element[], buffer: number): HTMLElement[] {
  const clip = scroller.getBoundingClientRect();
  const controls: HTMLElement[] = [];
  for (const list of lists) {
    for (const row of rowsInRange(list, clip.top - buffer, clip.bottom + buffer)) {
      controls.push(...row.querySelectorAll<HTMLElement>(ROW_ACTIONS));
    }
  }
  return controls;
}

const LiquidSurface = memo(function LiquidSurface({ surface, glassPreset, reduceMotion }: {
  surface: Surface; glassPreset: GlassPreset; reduceMotion: boolean;
}) {
  const { host, kind } = surface;
  // Clear lenses pick up the live cover behind the transport and lyric tools.
  const neutral = (kind === "accent" || kind === "selected") && host.closest(".immersive-player");
  const trackMenu = host.classList.contains("context-menu");
  const material = (trackMenu ? trackMenuGlass : controlGlass[neutral ? "button" : kind])[glassPreset];
  useLayoutEffect(() => {
    const owned = {
      glassHost: host.getAttribute("data-glass-host"),
      webgl: host.getAttribute("data-webgl-glass"),
    };
    host.dataset.glassHost = "";
    host.dataset.webglGlass = kind === "sidebar" ? "sidebar" : "control";
    host.dataset.liquidControl = kind;
    let expired = false;
    let timeout = 0;
    const status = () => {
      const ready = host.hasAttribute("data-glass-ready");
      if (ready) { clearTimeout(timeout); expired = true; }
      host.dataset.webglState = reduceMotion ? "reduced-motion" : ready ? "ready" : expired ? "fallback" : "loading";
      if (ready) host.dataset.webglEngine = "bilalgursen-webgl2";
      else delete host.dataset.webglEngine;
    };
    const observer = new MutationObserver(status);
    observer.observe(host, { attributes: true, attributeFilter: ["data-glass-ready"] });
    status();
    if (!reduceMotion && !expired) timeout = window.setTimeout(() => { expired = true; status(); }, 1500);
    return () => {
      clearTimeout(timeout);
      observer.disconnect();
      if (owned.glassHost === null) delete host.dataset.glassHost;
      else host.setAttribute("data-glass-host", owned.glassHost);
      if (owned.webgl === null) delete host.dataset.webglGlass;
      else host.setAttribute("data-webgl-glass", owned.webgl);
      delete host.dataset.liquidControl;
      delete host.dataset.webglState;
      delete host.dataset.webglEngine;
    };
  }, [host, kind, reduceMotion]);

  // Shell lenses can mount underneath a moving player or fading dialog.
  // Neither foreground layer belongs in the shell's cached background.
  const overlays = ".immersive-player, .modal-backdrop";
  const inRow = host.matches(ROW_ACTIONS);
  // The play glyph stays visible when the cursor leaves the disc for the title.
  // Grow just the lens so the small SVG never changes raster scale mid-hover.
  const fixedGlyph = host.classList.contains("row-number");
  // Exclude foreground content from queue lenses. The outgoing lyrics
  // coexist with the first draw of the immersive queue during its crossfade.
  const queueRow = host.matches(".queue-row");
  // Keep adjacent settings choices separate when the hover and press springs overlap.
  const settingsOption = host.matches(".theme-options > button, .material-options > button, .glass-presets > button");
  // Its progress input shares the same space but has its own pointer target.
  const songInfo = host.classList.contains("bottom-metadata");
  // Keep small icons and labels on their original pixels as the lens swells.
  // Cards still zoom as a whole, and ordinary buttons retain press and pull.
  const scaleContent = fixedGlyph || songInfo ? false
    : host.matches(".media-card, .quick-card") ? true : "press";
  // Don't freeze the trigger's press glow into the menu's first snapshot.
  const except = trackMenu ? ".modal-backdrop, .immersive-player.is-closing, [data-liquid-leaving], .row-more[aria-expanded=true]"
    : host.closest(".window-controls") ? ".desktop-body, .modal-backdrop, .immersive-player.is-closing"
    : queueRow ? ".immersive-right, .queue-scroll"
    // A track button reflects the sleeve and stripe, not neighbouring
    // buttons or glyphs. This also avoids reading newly inserted canvases.
    : inRow ? ".track-row > :not(.track-main), .track-main > .truncate"
    : host.closest(overlays) ? undefined
    : kind === "card" ? `${overlays}, .player-dock, .inspector, .media-grid`
    : host.closest(".page-scroll") ? `${overlays}, .player-dock, .inspector` : overlays;
  // The track menu is a sibling of #root. Sample the shell and any player
  // through body, keeping artwork and row fills without duplicating type.
  // The settings listbox still needs its own opaque local base.
  const backdrop = trackMenu ? "body" : kind === "popover" ? ".quality-select-menu"
    : queueRow ? ".inspector, .immersive-player"
    : inRow ? ".track-row" : kind === "sidebar" ? ".app-shell"
    : host.closest(".settings-scroll") ? ".settings-scroll"
    : ".sidebar, .bottom-player, .settings-modal, .immersive-player, .app-shell";
  const fixed = queueRow || kind === "sidebar" || kind === "popover" || kind === "slider";
  return <GlassLayer
    material="clear"
    backdrop={backdrop}
    backdropOnly={trackMenu}
    except={except}
    disabled={reduceMotion}
    swell={!fixed && !host.matches(".quality-select-trigger")}
    scaleContent={scaleContent}
    maxPressGrowth={settingsOption ? 2 : undefined}
    maxHoverGrowth={settingsOption ? 2 : kind === "card" ? 9 : songInfo ? 5 : undefined}
    pull={!fixed && !fixedGlyph && !songInfo && !host.closest(".window-controls, .quality-selector")}
    tint={material.tint}
    blur={material.blur}
    optics={material.optics}
  />;
});

/**
 * Adds the upstream WebGL2 lens to existing controls without replacing their DOM,
 * event handlers or accessible names. Only visible controls and a small buffer
 * of track rows use the engine's single shared native context.
 */
export const LiquidTheme = memo(function LiquidTheme({ mode, glassPreset, reduceMotion, viewKey, pageData }: {
  mode: Preferences["materialTheme"]; glassPreset: GlassPreset; reduceMotion: boolean; viewKey: string; pageData: unknown;
}) {
  const [surfaces, setSurfaces] = useState<Surface[]>([]);
  const [gliders, setGliders] = useState<{ container: HTMLElement; backdrop: string; key: string }[]>([]);
  const current = useRef<Surface[]>([]);
  const currentGliders = useRef<{ container: HTMLElement; backdrop: string; key: string }[]>([]);
  const scanNow = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (mode === "classic") {
      current.current = [];
      currentGliders.current = [];
      setSurfaces([]);
      setGliders([]);
      return;
    }
    if (mode !== "hover-liquid" && currentGliders.current.length) {
      currentGliders.current = [];
      setGliders([]);
    }
    let disposed = false;
    let timer = 0;
    const observed = new Set<HTMLElement>();
    let pageScroller: HTMLElement | null = null;
    let trackLists: Element[] = [];
    let trackScroller: HTMLElement | null = null;
    let queueScroller: HTMLElement | null = null;
    let queuePreparedAt = 0;
    let preparedAt = 0;
    let preparedBuffer = ROW_BUFFER;
    const commit = (next: Surface[]) => {
      if (next.length === current.current.length && next.every((surface, i) => surface === current.current[i])) return;
      current.current = next;
      setSurfaces(next);
    };
    const hover = mode === "hover-liquid" ? trackInteractions(commit, reduceMotion) : null;
    const appendRows = (next: Surface[], previous: Map<HTMLElement, Surface>, buffer = ROW_BUFFER) => {
      if (!trackScroller) return;
      preparedAt = trackScroller.scrollTop;
      preparedBuffer = buffer;
      for (const host of trackControls(trackScroller, trackLists, buffer)) {
        next.push(surfaceFor(host, previous.get(host)));
      }
    };
    // One lens surrounds both queue actions. Keep the same overscan as the song list.
    const appendQueue = (next: Surface[], previous: Map<HTMLElement, Surface>) => {
      if (!queueScroller) return;
      queuePreparedAt = queueScroller.scrollTop;
      const clip = queueScroller.getBoundingClientRect();
      for (const host of rowsInRange(queueScroller, clip.top - ROW_BUFFER, clip.bottom + ROW_BUFFER)) {
        if (host instanceof HTMLElement) next.push(previous.get(host) ?? { host, kind: "card", id: ++nextId });
      }
    };
    const onScroll = (event: Event) => {
      if (queueScroller && event.target === queueScroller && !windowHidden() &&
          Math.abs(queueScroller.scrollTop - queuePreparedAt) >= ROW_BUFFER / 2) {
        const next = current.current.filter(surface => !surface.host.matches(".queue-row"));
        appendQueue(next, new Map(current.current.map(surface => [surface.host, surface])));
        flushSync(() => commit(next));
        return;
      }
      if (!trackScroller || event.target !== trackScroller || windowHidden()) return;
      const distance = Math.abs(trackScroller.scrollTop - preparedAt);
      if (distance < preparedBuffer / 2) return;
      const previous = new Map(current.current.map(surface => [surface.host, surface]));
      const next = current.current.filter(surface => !surface.host.matches(ROW_ACTIONS));
      // During a scrollbar scrub the previous viewport can be entirely gone.
      // Only warm the immediate edges until ordinary wheel travel resumes.
      appendRows(next, previous, distance >= trackScroller.clientHeight ? 32 : ROW_BUFFER);
      // Scrollbar jumps can cross the entire buffer. Commit the new lenses
      // during the scroll event, before the browser paints the new position.
      flushSync(() => commit(next));
    };
    const refresh = (event: Event) => {
      if (disposed || windowHidden() || !(event.target instanceof Element)) return;
      // The snapshotter subscribes to the actual images a lens samples.
      // These thumbnails have fixed bounds. Lazy loads far down a playlist
      // must not invalidate every visible button and sidebar surface.
      if (event.type === "load" && event.target.closest(".track-row, .media-card, .queue-row, .bottom-metadata")) return;
      const player = event.target.closest(".immersive-player");
      if (event.type === "glassnote:backdrop-frame" && !player) return;
      // The transparent title bar also samples the player. Controls behind
      // the player and the settings dialog have their own backdrop.
      for (const { host } of current.current) {
        if (!host.isConnected || (player && !player.contains(host) && !host.closest(".window-controls, .context-menu"))) continue;
        host.dispatchEvent(new Event("glass-measure"));
      }
    };
    const scan = (nodes: Set<HTMLElement> = observed) => {
      clearTimeout(timer);
      timer = 0;
      if (disposed || windowHidden()) return;
      for (const host of observed) if (!nodes.has(host)) { intersection.unobserve(host); cardIntersection.unobserve(host); observed.delete(host); }
      for (const host of nodes) if (!observed.has(host)) {
        (host.matches(".media-card") ? cardIntersection : intersection).observe(host);
        observed.add(host);
      }
      const immersive = document.querySelector(".immersive-player:not(.is-closing)");
      const visible = visibilityCheck(immersive);
      const entering = immersive?.getAnimations().some(animation => animation.playState === "running");
      const previous = new Map(current.current.map(surface => [surface.host, surface]));
      const next: Surface[] = [];
      for (const host of nodes) {
        const old = previous.get(host);
        // Keep the existing lenses until their covering layer has faded in.
        // A closing layer is inert, but remains visible during its exit.
        if (old && ((entering && !immersive?.contains(host)) || host.closest(".is-closing[inert]"))) {
          next.push(old);
          continue;
        }
        if (!visible(host)) continue;
        next.push(surfaceFor(host, old));
      }
      if (hover) {
        const nextGliders: { container: HTMLElement; backdrop: string; key: string }[] = [];
        for (const [selector, key] of [[".sidebar", "sidebar"], [".settings-sidebar", "settings"]] as const) {
          const container = document.querySelector<HTMLElement>(selector);
          if (container && visible(container)) {
            nextGliders.push({ container, backdrop: selector, key });
          }
        }
        if (
          nextGliders.length !== currentGliders.current.length ||
          nextGliders.some((g, i) => g.container !== currentGliders.current[i]?.container)
        ) {
          currentGliders.current = nextGliders;
          setGliders(nextGliders);
        }
        hover.update(next);
        return;
      }
      trackScroller = !immersive || entering ? pageScroller : null;
      appendRows(next, previous);
      queueScroller = (immersive ?? document).querySelector<HTMLElement>(
        immersive ? ".immersive-layer:not(.is-closing) .queue-scroll" : ".inspector:not(.is-closing) .queue-scroll",
      );
      appendQueue(next, previous);
      commit(next);
    };
    // Navigation and structural changes refresh membership. Scrolling uses the
    // same list handles and binary-searches only the live row geometry.
    let membershipChanged = false;
    const refreshStripe = (host: HTMLElement) => {
      if (reduceMotion || !host.matches(".track-row")) return;
      for (const action of host.querySelectorAll("[data-liquid-control]")) action.dispatchEvent(new Event("glass-measure"));
      // Playback can advance under an open menu without any pointer motion.
      const menu = current.current.find(surface => surface.kind === "popover" && surface.host.matches(".context-menu"));
      menu?.host.dispatchEvent(new Event("glass-measure"));
    };
    const discover = () => {
      if (disposed || windowHidden()) return;
      // The full read includes membership and selection changes. The current
      // stripe is a backdrop change even when the same controls stay mounted.
      for (const record of observer.takeRecords()) {
        if (record.type === "attributes" && record.target instanceof HTMLElement) refreshStripe(record.target);
      }
      membershipChanged = false;
      if (!hover) {
        const scroller = document.querySelector<HTMLElement>(".page-scroll");
        trackLists = scroller ? [...scroller.querySelectorAll(".track-list")] : [];
        pageScroller = trackLists.length ? scroller : null;
      }
      scan(new Set(document.querySelectorAll<HTMLElement>(hover ? PINNED : CANDIDATES)));
    };
    const schedule = () => {
      if (disposed || windowHidden() || timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        if (membershipChanged) discover();
        else scan();
      }, 35);
    };
    const intersection = new IntersectionObserver(schedule);
    // Chromium's scrollMargin expands the inner .page-scroll clip as well.
    const margin = `${ROW_BUFFER}px 0px`;
    const cardObserverOptions = { rootMargin: margin, scrollMargin: margin };
    const cardIntersection = new IntersectionObserver(schedule, cardObserverOptions);
    const structure = `button, .sidebar, .liquid-range-host, ${POPOVERS}, .track-list, .queue-scroll`;
    const observer = new MutationObserver(records => {
      if (disposed || windowHidden()) return;
      let rowChanged = false;
      const changed = records.filter(record => {
        // Portal turnover during a scroll only adds/removes lens canvases.
        // Text, lazy images and lyric word highlights cannot add controls.
        if (record.type === "childList" && ![...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof HTMLElement && !(node instanceof HTMLCanvasElement || node instanceof HTMLStyleElement ||
            node instanceof HTMLImageElement || node.matches(".lyric-line, .lyric-bubble")))) return false;
        const host = record.target;
        if (!(host instanceof HTMLElement) || host.closest(".lyric-line, .lyric-bubble, .mini-lyrics")) return false;
        if (host.closest(".track-row")) {
          if (record.type === "attributes") {
            if (host.matches(ROW_ACTIONS) && host.hasAttribute("data-liquid-control")) rowChanged = true;
            // The stripe beneath these three buttons changed with playback.
            refreshStripe(host);
          }
          return false;
        }
        if (host.closest(".queue-row")) return !!hover && host.matches(".queue-row") && record.type === "attributes";
        return true;
      });
      if (rowChanged) {
        if (hover) hover.reconcile();
        else commit(current.current.map(surface => surface.host.matches(ROW_ACTIONS) ? surfaceFor(surface.host, surface) : surface));
      }
      if (!changed.length) return;
      if (hover) {
        const nodes = new Set(observed);
        for (const record of changed) {
          if (record.type === "attributes") {
            const host = record.target as HTMLElement;
            if (host.matches(PINNED)) nodes.add(host);
            else nodes.delete(host);
            if (host.matches(".immersive-player, .player-dock, .immersive-layer, .inspector")) schedule();
          } else for (const child of record.addedNodes) {
            if (!(child instanceof HTMLElement) || child.matches("canvas, style, img, .track-row, .lyric-line, .liquid-nav-glider")) continue;
            if (child.matches(PINNED)) nodes.add(child);
            if (child.childElementCount && !child.matches(".queue-row, .track-list")) {
              for (const host of child.querySelectorAll<HTMLElement>(PINNED)) nodes.add(host);
            }
          }
        }
        for (const host of nodes) if (!host.isConnected) nodes.delete(host);
        if (nodes.size !== observed.size || [...nodes].some(host => !observed.has(host)) ||
            current.current.some(({ host, kind }) => !host.isConnected || kind !== kindOf(host))) scan(nodes);
        return;
      }
      // Class, selected-state and row changes generally only affect existing
      // hosts. A new/removed control subtree needs a fresh membership scan.
      membershipChanged ||= changed.some(record => {
        const host = record.target as HTMLElement;
        if (record.type === "attributes") return host.matches(CANDIDATES) !== observed.has(host);
        if (host.hasAttribute("data-glass-rows")) return false;
        return [...record.addedNodes, ...record.removedNodes].some(node => node instanceof HTMLElement &&
          (node.matches(structure) || !!node.querySelector(structure)));
      });
      schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "inert", "aria-hidden", "disabled", "aria-pressed", "aria-checked"] });
    scanNow.current = discover;
    const onAnimationEnd = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(".context-menu:not(.is-closing)")) {
        // The opening row has now lost its hover and the menu is at full size.
        event.target.dispatchEvent(new Event("glass-measure"));
        return;
      }
      if (event.target instanceof Element && event.target.closest(".track-row, .queue-row, .lyric-line, .lyric-bubble")) return;
      if (hover && !(event.target instanceof Element && event.target.matches(".immersive-player, .immersive-layer, .modal-backdrop, .inspector"))) return;
      schedule();
      if (!reduceMotion && event.target instanceof Element &&
          event.target.classList.contains("immersive-player") &&
          !event.target.classList.contains("is-closing")) {
        refresh(event);
      }
    };
    const onLayout = scanNow.current;
    const onTransitionEnd = (event: TransitionEvent) => {
      // Colour and shadow changes cannot move a lens or reveal another row.
      if (event.propertyName.endsWith("color") || event.propertyName === "box-shadow" || event.propertyName === "filter") return;
      if (event.target instanceof Element && event.target.closest(".track-row, .queue-row, .lyric-line, .lyric-bubble")) return;
      schedule();
    };
    document.addEventListener(layoutEvent, onLayout);
    if (!hover) document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    const unsubscribe = onVisibilityChange(() => {
      clearTimeout(timer);
      timer = 0;
      hover?.visibilityChanged();
      if (!windowHidden()) discover();
    });
    if (!reduceMotion) document.addEventListener("load", refresh, true);
    if (!hover) document.addEventListener("transitionend", onTransitionEnd, true);
    document.addEventListener("animationend", onAnimationEnd, true);
    window.addEventListener("resize", schedule, { passive: true });
    if (!reduceMotion) document.addEventListener("glassnote:backdrop-frame", refresh);
    return () => {
      disposed = true;
      scanNow.current = null;
      clearTimeout(timer);
      hover?.dispose();
      observer.disconnect();
      intersection.disconnect();
      cardIntersection.disconnect();
      document.removeEventListener(layoutEvent, onLayout);
      document.removeEventListener("scroll", onScroll, true);
      unsubscribe();
      document.removeEventListener("load", refresh, true);
      document.removeEventListener("transitionend", onTransitionEnd, true);
      document.removeEventListener("animationend", onAnimationEnd, true);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("glassnote:backdrop-frame", refresh);
    };
  }, [mode, reduceMotion]);

  // Scan immediately on navigation, before the browser paints the new page.
  // Scroll, resize and other incremental mutations keep their batched path.
  useLayoutEffect(() => { scanNow.current?.(); }, [mode, reduceMotion, viewKey, pageData]);

  return mode === "classic" ? null : (
    <>
      {surfaces.map(surface => createPortal(<LiquidSurface surface={surface} glassPreset={glassPreset} reduceMotion={reduceMotion} />, surface.host, String(surface.id)))}
      {mode === "hover-liquid" && gliders.map(glider => (
        <LiquidGlider
          key={glider.key}
          container={glider.container}
          backdrop={glider.backdrop}
          glassPreset={glassPreset}
          reduceMotion={reduceMotion}
          viewKey={viewKey}
        />
      ))}
    </>
  );
});
