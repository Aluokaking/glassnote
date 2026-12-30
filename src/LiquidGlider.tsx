import { memo, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { gliderGlass, type GlassPreset } from "./glass-presets";
import { clamp, getGlassEngine, stepSpring, type Spring } from "./vendor/liquid-glass/engine";
import { GlassLayer, lightGlass } from "./vendor/liquid-glass/glass-layer";

type Box = { x: number; y: number; w: number; h: number };
type GliderMode = "rest" | "glide";

const ITEM_SELECTOR = ".nav-item";
const POS_X_SPRING = { omega: 28, zeta: 0.94 };
const POS_Y_SPRING = { omega: 28, zeta: 0.94 };
const SIZE_SPRING = { omega: 28, zeta: 0.94 };
// Critically damped bulge prevents press/click release from shivering the magnified text.
const BULGE_SPRING = { omega: 24, zeta: 1.0 };

function navItemIn(node: EventTarget | null, container: HTMLElement): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const item = node.closest<HTMLElement>(ITEM_SELECTOR);
  if (!item || !container.contains(item) || item.closest("[hidden], [inert], [aria-hidden='true']")) return null;
  return item;
}

function measureItem(item: HTMLElement | null, container: HTMLElement): Box | null {
  if (!item || !item.isConnected || !container.isConnected) return null;
  const cr = container.getBoundingClientRect();
  const ir = item.getBoundingClientRect();
  if (ir.width < 4 || ir.height < 4 || cr.width < 4 || cr.height < 4) return null;
  const scroller = item.closest<HTMLElement>(".sidebar-playlists");
  if (scroller && container.contains(scroller)) {
    const sr = scroller.getBoundingClientRect();
    const midY = (ir.top + ir.bottom) / 2;
    if (midY < sr.top + 2 || midY > sr.bottom - 2) return null;
  }
  return {
    x: ir.left - cr.left,
    y: ir.top - cr.top,
    w: ir.width,
    h: ir.height,
  };
}

/**
 * Single shared Apple-style flowing liquid-glass magnifying droplet for vertical
 * navigation sidebars in hover-liquid mode. Driven by the shared WebGL2 engine
 * loop (`engine.drive`) so geometry updates align 1:1 with glass refraction and
 * settle to strictly 0 RAF callbacks / 0 GPU draws at rest.
 */
export const LiquidGlider = memo(function LiquidGlider({
  container,
  backdrop,
  glassPreset,
  reduceMotion,
  viewKey,
}: {
  container: HTMLElement;
  backdrop: string;
  glassPreset: GlassPreset;
  reduceMotion: boolean;
  viewKey: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [gliderMode, setGliderMode] = useState<GliderMode>("rest");

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !container.isConnected) return;

    let disposed = false;
    let stopDriver: (() => void) | null = null;
    let leaveTimer = 0;
    let measureQueued = false;
    let initialized = false;
    let pointerItem = navItemIn(container.querySelector(`${ITEM_SELECTOR}:hover`), container);
    let focusItem = navItemIn(document.activeElement?.matches(":focus-visible") ? document.activeElement : null, container);
    let pressed = false;
    let currentMode: GliderMode | null = null;

    const sx: Spring = { x: 0, v: 0 };
    const sy: Spring = { x: 0, v: 0 };
    const sw: Spring = { x: 0, v: 0 };
    const sh: Spring = { x: 0, v: 0 };
    const bulge: Spring = { x: 0, v: 0 };
    let goal: Box | null = null;
    let goalBulge = 0;

    const queueMeasure = () => {
      if (disposed || measureQueued) return;
      measureQueued = true;
      queueMicrotask(() => {
        measureQueued = false;
        if (disposed || host.dataset.gliderState === "hidden") return;
        host.dispatchEvent(new Event("glass-measure"));
      });
    };

    const applyBox = (x: number, y: number, w: number, h: number, b: number, vy: number) => {
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const snapPx = (value: number) => Math.round(value * dpr) / dpr;
      const stretchY = clamp(Math.abs(vy) * 0.006, 0, 5);
      const squashX = clamp(Math.abs(vy) * 0.0015, 0, 1.5);
      const protrudeX = b * 2.4;
      const protrudeY = b * 3.8;
      const bx = snapPx(x - protrudeX + squashX);
      const by = snapPx(y - protrudeY - stretchY * 0.5);
      const bw = Math.max(16, snapPx(w + protrudeX * 2 - squashX * 2));
      const bh = Math.max(16, snapPx(h + protrudeY * 2 + stretchY));
      host.style.transform = `translate3d(${bx}px, ${by}px, 0)`;
      host.style.width = `${bw}px`;
      host.style.height = `${bh}px`;
    };

    const setHostState = (state: "rest" | "hover" | "press" | "hidden", target: HTMLElement | null) => {
      if (host.dataset.gliderState !== state) host.dataset.gliderState = state;
      const label = target?.getAttribute("aria-label") || target?.textContent?.trim() || "";
      if (host.dataset.gliderTarget !== label) host.dataset.gliderTarget = label;
    };

    const syncReadyFlag = () => {
      const ready = !reduceMotion && host.hasAttribute("data-glass-ready");
      if (ready) {
        container.dataset.navGliderReady = "";
        host.dataset.webglState = "ready";
        host.dataset.webglEngine = "bilalgursen-webgl2";
      } else {
        delete container.dataset.navGliderReady;
        host.dataset.webglState = reduceMotion ? "reduced-motion" : "loading";
        delete host.dataset.webglEngine;
      }
    };

    const stopMotion = () => {
      stopDriver?.();
      stopDriver = null;
    };

    const setMode = (nextMode: GliderMode) => {
      if (nextMode === currentMode) return;
      currentMode = nextMode;
      setGliderMode(nextMode);
    };

    const driveMotion = () => {
      if (disposed || !goal) return;
      const engine = getGlassEngine();
      if (reduceMotion || !engine) {
        sx.x = goal.x; sx.v = 0;
        sy.x = goal.y; sy.v = 0;
        sw.x = goal.w; sw.v = 0;
        sh.x = goal.h; sh.v = 0;
        bulge.x = goalBulge; bulge.v = 0;
        applyBox(sx.x, sy.x, sw.x, sh.x, bulge.x, 0);
        host.dispatchEvent(new Event("glass-reposition"));
        return;
      }
      if (stopDriver) {
        engine.wake();
        return;
      }
      stopDriver = engine.drive((dt) => {
        if (disposed || !goal) {
          stopDriver = null;
          return false;
        }
        const inFlight = Math.abs(sy.x - goal.y) > 2.5 || Math.abs(sy.v) > 45;
        const activeTarget = Boolean(pointerItem || focusItem || pressed);
        const liveBulge = activeTarget ? goalBulge : inFlight ? 0.9 : 0;
        setMode(activeTarget || inFlight ? "glide" : "rest");
        const mx = stepSpring(sx, goal.x, POS_X_SPRING, dt, 0.004);
        const my = stepSpring(sy, goal.y, POS_Y_SPRING, dt, 0.004);
        const mw = stepSpring(sw, goal.w, SIZE_SPRING, dt, 0.004);
        const mh = stepSpring(sh, goal.h, SIZE_SPRING, dt, 0.004);
        const mb = stepSpring(bulge, liveBulge, BULGE_SPRING, dt, 0.015);
        applyBox(sx.x, sy.x, sw.x, sh.x, bulge.x, sy.v);
        host.dispatchEvent(new Event("glass-reposition"));
        const moving = mx || my || mw || mh || mb;
        if (!moving) {
          stopDriver = null;
          if (!activeTarget) setMode("rest");
        }
        return moving;
      });
    };

    const updateTarget = (snap = false, refreshBackdrop = false) => {
      if (disposed) return;
      if (pointerItem && !pointerItem.isConnected) pointerItem = null;
      if (focusItem && !focusItem.isConnected) focusItem = null;
      const selectedItem = container.querySelector<HTMLElement>(`${ITEM_SELECTOR}.selected`);
      const target = pointerItem ?? focusItem ?? selectedItem;
      const active = Boolean(pointerItem || focusItem || pressed);
      const box = measureItem(target, container);

      if (!box) {
        goal = null;
        stopMotion();
        setMode("rest");
        setHostState("hidden", null);
        return;
      }

      const wasHidden = goal === null;
      const traveling = initialized && !snap && !wasHidden && !reduceMotion && Math.abs(sy.x - box.y) > 2.5;
      goal = box;
      goalBulge = active ? 1 : 0;
      setMode(active || traveling ? "glide" : "rest");
      setHostState(pressed ? "press" : active ? "hover" : "rest", target);

      if (snap || !initialized || wasHidden || reduceMotion) {
        initialized = true;
        stopMotion();
        sx.x = box.x; sx.v = 0;
        sy.x = box.y; sy.v = 0;
        sw.x = box.w; sw.v = 0;
        sh.x = box.h; sh.v = 0;
        bulge.x = goalBulge; bulge.v = 0;
        applyBox(sx.x, sy.x, sw.x, sh.x, bulge.x, 0);
        if (refreshBackdrop) queueMeasure();
        else host.dispatchEvent(new Event("glass-reposition"));
        return;
      }

      if (refreshBackdrop) queueMeasure();
      const atGoal =
        !stopDriver &&
        Math.abs(sx.x - box.x) < 0.25 &&
        Math.abs(sy.x - box.y) < 0.25 &&
        Math.abs(sw.x - box.w) < 0.25 &&
        Math.abs(sh.x - box.h) < 0.25 &&
        Math.abs(bulge.x - goalBulge) < 0.02;
      if (!atGoal) driveMotion();
    };

    const ac = new AbortController();
    const { signal } = ac;

    const clearLeaveTimer = () => {
      if (leaveTimer) {
        window.clearTimeout(leaveTimer);
        leaveTimer = 0;
      }
    };
    const releasePointer = () => {
      clearLeaveTimer();
      if (!pointerItem && !pressed) return;
      pointerItem = null;
      pressed = false;
      updateTarget(false, false);
    };
    const scheduleRelease = () => {
      if (!pointerItem || leaveTimer) return;
      leaveTimer = window.setTimeout(() => {
        leaveTimer = 0;
        releasePointer();
      }, 180);
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const targetEl = event.target instanceof Element ? event.target : null;
      if (targetEl?.closest(".sidebar-footer")) {
        releasePointer();
        return;
      }
      const next = navItemIn(targetEl, container);
      if (next) {
        clearLeaveTimer();
        if (next === pointerItem) return;
        pointerItem = next;
        updateTarget(false, false);
        return;
      }
      scheduleRelease();
    };
    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      if (!related || !container.contains(related) || related.closest(".sidebar-footer")) {
        releasePointer();
        return;
      }
      const next = navItemIn(related, container);
      if (next) {
        clearLeaveTimer();
        if (next === pointerItem) return;
        pointerItem = next;
        updateTarget(false, false);
        return;
      }
      pressed = false;
      scheduleRelease();
    };
    const onPointerLeave = () => {
      releasePointer();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType === "touch") return;
      const item = navItemIn(event.target, container);
      if (!item) return;
      clearLeaveTimer();
      pointerItem = item;
      pressed = true;
      updateTarget(false, false);
      if (!reduceMotion) lightGlass(host);
    };
    const onPointerUp = () => {
      if (!pressed) return;
      pressed = false;
      updateTarget(false, false);
    };
    const onFocusChange = () => {
      queueMicrotask(() => {
        if (disposed) return;
        const activeEl = document.activeElement;
        const next = activeEl?.matches(":focus-visible") ? navItemIn(activeEl, container) : null;
        if (next === focusItem) return;
        focusItem = next;
        updateTarget(false, false);
      });
    };
    const onWindowBlur = () => {
      clearLeaveTimer();
      if (!pointerItem && !focusItem && !pressed) return;
      pointerItem = null;
      focusItem = null;
      pressed = false;
      updateTarget(false, false);
    };
    const onScroll = () => {
      updateTarget(true, true);
    };

    container.addEventListener("pointerover", onPointerOver, { capture: true, signal });
    container.addEventListener("pointerout", onPointerOut, { capture: true, signal });
    container.addEventListener("pointerleave", onPointerLeave, { signal });
    container.addEventListener("pointerdown", onPointerDown, { capture: true, signal });
    window.addEventListener("pointerup", onPointerUp, { signal });
    window.addEventListener("pointercancel", onPointerUp, { signal });
    container.addEventListener("focusin", onFocusChange, { capture: true, signal });
    container.addEventListener("focusout", onFocusChange, { capture: true, signal });
    window.addEventListener("blur", onWindowBlur, { signal });
    container.addEventListener("scroll", onScroll, { capture: true, passive: true, signal });

    const readyObserver = new MutationObserver(syncReadyFlag);
    readyObserver.observe(host, { attributes: true, attributeFilter: ["data-glass-ready"] });

    // Re-snapshot when selection, theme, font scale or parent sidebar glass readiness changes.
    const containerObserver = new MutationObserver((records) => {
      const relevant = records.some((record) => {
        if (record.target === host) return false;
        if (record.type === "attributes") {
          return record.target === container || (record.target instanceof Element && record.target.matches(ITEM_SELECTOR));
        }
        return [...record.addedNodes, ...record.removedNodes].some(
          (node) => node instanceof Element && !node.matches("canvas, style, .liquid-nav-glider"),
        );
      });
      if (relevant) updateTarget(false, true);
    });
    containerObserver.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "data-glass-ready"],
    });

    const themeObserver = new MutationObserver(() => updateTarget(true, true));
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-font-scale", "data-material-theme"],
    });

    const resizeObserver = new ResizeObserver(() => updateTarget(true, true));
    resizeObserver.observe(container);

    syncReadyFlag();
    updateTarget(true, true);

    return () => {
      disposed = true;
      clearLeaveTimer();
      stopMotion();
      ac.abort();
      readyObserver.disconnect();
      containerObserver.disconnect();
      themeObserver.disconnect();
      resizeObserver.disconnect();
      delete container.dataset.navGliderReady;
    };
  }, [container, reduceMotion]);

  // Refresh snapshot when route/view or preset changes (skip when hidden).
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || host.dataset.gliderState === "hidden") return;
    host.dispatchEvent(new Event("glass-measure"));
  }, [viewKey, glassPreset]);

  const material = gliderGlass[gliderMode][glassPreset];

  return createPortal(
    <div
      ref={hostRef}
      className="liquid-nav-glider"
      aria-hidden="true"
      data-glass-host=""
      data-webgl-glass="glider"
      data-glider-state="hidden"
    >
      <GlassLayer
        material="clear"
        backdrop={backdrop}
        except=".liquid-nav-glider"
        disabled={reduceMotion}
        swell={false}
        pull={false}
        slack={{ x: 24, y: 760 }}
        tint={material.tint}
        blur={material.blur}
        optics={material.optics}
      />
    </div>,
    container,
  );
});
