import { useLayoutEffect, useRef } from "react";
import type { GlassPreset } from "./glass-presets";
import { WebGLGlass } from "./WebGLGlass";
import { clamp, getGlassEngine, GLOW, GLOW_BRIEF, lerp, smooth, SPRINGS, stepSpring } from "./vendor/liquid-glass/engine";
import type { GlassMotion } from "./vendor/liquid-glass/glass-layer";
import { onVisibilityChange, windowHidden } from "./window-visibility";

type Box = { x: number; y: number; w: number; h: number };

// Measure each end once, relative to the list's scroll origin. No glyphs
// or hit targets move when the lens stretches.
function bounds(row: HTMLElement, scroll: HTMLElement): Box {
  const copy = row.querySelector<HTMLElement>(".lyric-copy")!.getBoundingClientRect();
  const viewport = scroll.getBoundingClientRect();
  const scale = viewport.width / scroll.offsetWidth || 1;
  return {
    x: (copy.left + copy.width / 2 - viewport.left) / scale,
    y: (copy.top + copy.height / 2 - viewport.top) / scale + scroll.scrollTop,
    w: copy.width / scale,
    h: copy.height / scale,
  };
}

const glide = { omega: SPRINGS.slide.omega * 1.4, zeta: 0.83 };
const brighten = { omega: GLOW_BRIEF.riseSpeed, zeta: 1 };
const fade = { omega: GLOW_BRIEF.fadeSpeed, zeta: 1 };
const diffuse = { omega: GLOW_BRIEF.spreadSpeed, zeta: 1 };

const paths = ["left", "right", "outward", "inward"] as const;
type Path = typeof paths[number];

// Sample a continuous wave once per change, never per frame. Avoid a repeated
// direction or a back-and-forth loop. A press starts at the actual contact.
function nextWave(recent: Path[], interval: number, contact?: number) {
  const choices = paths.filter(path => !recent.includes(path));
  const path = contact !== undefined ? "outward" : choices[Math.floor(Math.random() * choices.length)];
  if (contact === undefined) {
    recent.push(path);
    if (recent.length > 2) recent.shift();
  }
  const origin = contact ?? (path === "left" ? -1 : path === "right" ? 1 : Math.random() * 0.54 - 0.27);
  const reach = Math.abs(origin);
  const span = clamp(interval, 0.3, 4);
  return {
    duration: Math.min(span * 0.8, 0.37 + span * 0.043 + Math.random() * 0.095),
    pull: 0.035 + Math.random() * 0.032,
    stretch: 0.30 + Math.random() * 0.1,
    rim: {
      phase: 0, origin, inward: path === "inward",
      skew: (Math.random() - 0.5) * (0.34 + reach * 0.22),
      width: 0.37 + reach * 0.14 + Math.random() * 0.17,
    },
  };
}

export function LyricBubble({ active, interval, layoutKey, glassPreset, reduceMotion }: {
  active: number;
  interval: number;
  layoutKey: string;
  glassPreset: GlassPreset;
  reduceMotion: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const light = useRef<GlassMotion>({});
  const follow = useRef<(interval: number) => void>(null);

  useLayoutEffect(() => {
    const lens = host.current!;
    const scroll = lens.parentElement!;
    const current = () => scroll.querySelector<HTMLElement>(".lyric-line.focused");
    let target = current();
    if (!target || reduceMotion) return;

    const motion = light.current;
    const travel = { x: 1, v: 0 };
    const pressure = { x: 0, v: 0 };
    const flash = { x: 0, v: 0 };
    const spread = { x: 0, v: 0 };
    let focus: number | undefined;
    let startScroll = 0;
    let from: Box, to: Box;
    let shown: Box | undefined;
    let held: number | string | null = null;
    const recent: Path[] = [];
    let wave: ReturnType<typeof nextWave> | undefined;
    let contactX = 0, contactY = 0, hold = 0, elapsed = 0;
    let stop: (() => void) | undefined;

    // At rest CSS anchoring takes over again, including changes to wrapping,
    // translations, and font scale. No frame loop or inline geometry remains.
    const reset = () => {
      stop?.();
      stop = undefined;
      held = null;
      target = current();
      shown = undefined;
      travel.x = 1;
      wave = undefined;
      travel.v = pressure.v = pressure.x = hold = 0;
      flash.x = flash.v = spread.x = spread.v = 0;
      focus = undefined;
      motion.glow = motion.rimFlow = undefined;
      lens.style.removeProperty("left");
      lens.style.removeProperty("top");
      lens.style.removeProperty("width");
      lens.style.removeProperty("height");
      lens.dispatchEvent(new Event("glass-reposition"));
    };

    const place = (box: Box) => {
      // Store the unpressed shape so retargeting mid-press never adds the
      // same pressure twice. Only the glass and its light respond to touch.
      shown = box;
      const force = pressure.x;
      const w = box.w + 12 * force;
      const h = box.h + 10 * force;
      lens.style.left = `${box.x + 6 * force * contactX - w / 2}px`;
      lens.style.top = `${box.y + 5 * force * contactY - h / 2}px`;
      lens.style.width = `${w}px`;
      lens.style.height = `${h}px`;
      motion.glow = flash.x > 0 ? {
        x: contactX * w, y: contactY * h,
        // Spread like the transport buttons, with a gentler intensity and
        // bounded reach for a wide lens under white type.
        r: Math.min(52, h * 0.42) * (GLOW.reach + GLOW.spread * spread.x),
        amount: flash.x * 0.54,
      } : undefined;
      lens.dispatchEvent(new Event("glass-reposition"));
    };

    const readingPosition = () => {
      if (scroll.hasAttribute("data-browsing")) return;
      const anchor = parseFloat(scroll.style.getPropertyValue("--lyrics-focus"));
      if (Math.abs(from.y - startScroll - anchor) < 12) return anchor;
    };

    const move = (row: HTMLElement, following = false, interval = 2) => {
      const next = bounds(row, scroll);
      from = shown ?? (target?.isConnected ? bounds(target, scroll) : next);
      // At automatic cue changes the list rolls under the glass. The browser
      // picks a different scroll duration for each row height. Use its actual
      // offset to keep the lens near the reading position during the glide.
      startScroll = scroll.scrollTop;
      focus = following ? readingPosition() : undefined;
      // A seek past the viewport must not sweep across every intervening line.
      if (Math.abs(from.y - next.y) > scroll.clientHeight * 0.85) {
        from = next;
        focus = undefined;
      }
      to = next;
      target = row;
      travel.x = from === next ? 1 : 0;
      travel.v = 0;
      elapsed = 0;
      wave = nextWave(recent, interval, held !== null ? contactX * 2 : undefined);
      motion.rimFlow = wave.rim;
      place(from);
    };

    const step = (dt: number) => {
      // A release is followed by the button's normal click/seek. If it was
      // cancelled or outside the preview, return to the actual playback cue.
      if (held === null && !target?.classList.contains("focused")) {
        const cue = current();
        if (cue) move(cue);
      }
      const sliding = stepSpring(travel, 1, glide, dt, 0.002);
      const down = held !== null || hold > 0;
      const pressing = stepSpring(pressure, down ? 1 : 0, SPRINGS.press, dt, 0.009);
      const glowing = stepSpring(flash, down ? 1 : 0, down ? brighten : fade, dt, 0.007);
      if (flash.x > 0) stepSpring(spread, 1, diffuse, dt);
      hold = Math.max(0, hold - dt);
      elapsed += dt;
      if (wave) wave.rim.phase = Math.min(1, elapsed / wave.duration);
      const p = travel.x;
      // The leading edge reaches the next row before the trailing edge lets
      // go. The copy itself never participates in the stretch or the press.
      let y = lerp(from.y, to.y, p);
      if (focus !== undefined && !scroll.hasAttribute("data-browsing")) {
        const drift = y - scroll.scrollTop - focus;
        // Reading position follows the scroll, independent of the rim's speed.
        y -= (drift - 9 * Math.tanh(drift / 22)) * (1 - smooth(0.23, 0.35, elapsed));
      }
      // Pull into the next line, then let the sides relax as the wave
      // travels across the rim. Keep the stretch bounded on a long seek.
      const stretch = 4 * clamp(p) * (1 - clamp(p));
      const length = Math.min(52, Math.abs(to.y - from.y) * (wave?.stretch ?? 0));
      const width = lerp(from.w, to.w, p);
      place({
        x: lerp(from.x, to.x, p),
        y,
        w: width - Math.min(32, width * (wave?.pull ?? 0)) * stretch,
        h: lerp(from.h, to.h, p) + length * stretch,
      });
      if (sliding || pressing || glowing || hold > 0 || (wave && wave.rim.phase < 1)) return true;
      stop = undefined;
      if (held === null) reset();
      return false;
    };

    const start = () => {
      if (!stop) stop = getGlassEngine()?.drive(step);
    };
    const ready = () => lens.hasAttribute("data-glass-ready") && !windowHidden();
    follow.current = interval => {
      const row = current();
      if (!ready() || !row) return reset();
      if (held !== null) return;
      if (target === row) {
        // A quick click starts the glide before the scroll begins. A long
        // press has already landed, so just let it ride the upcoming scroll.
        if (shown && travel.x < 0.3) focus = readingPosition();
        return;
      }
      move(row, true, interval);
      start();
    };

    const press = (event: PointerEvent | KeyboardEvent) => {
      if (!ready() || held !== null || !(event.target instanceof Element)) return;
      const row = event.target.closest<HTMLElement>(".lyric-line");
      if (!row) return;
      const pointer = event instanceof PointerEvent;
      if (pointer ? event.button !== 0 || !event.isPrimary : event.repeat || ![" ", "Enter"].includes(event.key)) return;
      held = pointer ? event.pointerId : event.key;
      const box = row.querySelector<HTMLElement>(".lyric-copy")!.getBoundingClientRect();
      contactX = pointer ? clamp((event.clientX - box.left) / box.width - 0.5, -0.46, 0.46) : 0;
      contactY = pointer ? clamp((event.clientY - box.top) / box.height - 0.5, -0.46, 0.46) : 0;
      // Even a tap shorter than a display frame gets a full pressure impulse.
      hold = GLOW_BRIEF.hold + 0.035;
      spread.x = spread.v = 0;
      if (target !== row) move(row);
      else if (!shown) from = to = bounds(row, scroll);
      start();
    };
    const release = (event: PointerEvent | KeyboardEvent) => {
      if (held !== (event instanceof PointerEvent ? event.pointerId : event.key)) return;
      held = null;
      start();
    };
    const ac = new AbortController();
    const { signal } = ac;
    scroll.addEventListener("pointerdown", press, { signal });
    scroll.addEventListener("keydown", press, { signal });
    window.addEventListener("pointerup", release, { signal, capture: true });
    window.addEventListener("pointercancel", release, { signal, capture: true });
    window.addEventListener("keyup", release, { signal, capture: true });
    window.addEventListener("blur", reset, { signal });
    onVisibilityChange(reset, signal);
    const resize = new ResizeObserver(() => {
      if (shown) reset();
    });
    resize.observe(scroll);
    const readiness = new MutationObserver(() => { if (!ready()) reset(); });
    readiness.observe(lens, { attributeFilter: ["data-glass-ready"] });
    return () => {
      follow.current = null;
      ac.abort();
      resize.disconnect();
      readiness.disconnect();
      reset();
    };
  }, [layoutKey, reduceMotion]);

  useLayoutEffect(() => { follow.current?.(interval); }, [active, interval]);

  return (
    <div ref={host} className="lyric-bubble" aria-hidden="true" data-glass-host data-webgl-glass="lyric">
      <WebGLGlass
        host={host}
        variant="lyric"
        glassPreset={glassPreset}
        reduceMotion={reduceMotion}
        motion={light.current}
      />
    </div>
  );
}
