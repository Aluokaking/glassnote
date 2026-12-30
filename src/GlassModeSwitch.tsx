import { useLayoutEffect, useRef } from "react";
import { ListMusic, Mic2 } from "lucide-react";
import type { GlassPreset } from "./glass-presets";
import { WebGLGlass } from "./WebGLGlass";

const views = [
  { id: "lyrics", label: "沉浸歌词", icon: <Mic2 size={18} /> },
  { id: "queue", label: "沉浸队列", icon: <ListMusic size={20} /> },
] as const;
type Mode = typeof views[number]["id"] | null;

export function GlassModeSwitch({ mode, onChange, glassPreset, artwork, reduceMotion }: {
  mode: Mode;
  onChange: (mode: Mode) => void;
  glassPreset: GlassPreset;
  artwork?: string;
  reduceMotion: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const dot = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ id: number; origin: number; dragged: boolean } | null>(null);
  const ignoreClick = useRef(false);
  const selected = useRef(mode);
  const snapBack = useRef(() => {});
  selected.current = mode;

  useLayoutEffect(() => {
    const root = host.current!, disc = dot.current!;
    const buttons = root.querySelectorAll("button");
    let last = 0;
    let motion: Animation | undefined;
    const place = (animate = false) => {
      const choice = selected.current;
      const item = buttons[choice === "queue" ? 1 : 0];
      const x = choice ? item.offsetLeft : last;
      const from = getComputedStyle(disc).transform;
      const alpha = Number(getComputedStyle(disc).opacity);
      const start = from === "none" ? x : new DOMMatrix(from).m41;
      motion?.cancel();
      disc.style.transform = "translateX(" + x + "px)";
      disc.style.opacity = choice ? "1" : "0";
      last = x;
      if (!animate || reduceMotion || document.hidden) return;
      if (!choice || alpha < .03) {
        motion = disc.animate([
          { opacity: alpha, scale: choice ? .66 : 1 },
          { opacity: choice ? 1 : 0, scale: choice ? 1 : .66 },
        ], { duration: 165, easing: "ease-out" });
      } else if (Math.abs(start - x) > .1) {
        // Keep the first frame continuous when a second click reverses the flight.
        const distance = x - start;
        root.dataset.gliding = "";
        motion = disc.animate([
          { transform: from, offset: 0, easing: "ease-in" },
          { transform: "translateX(" + (start + distance * .45) + "px) scale(1.25,.84)", offset: .32, easing: "ease-out" },
          { transform: "translateX(" + (x + distance * .065) + "px) scale(.95,1.04)", offset: .65, easing: "ease-in-out" },
          { transform: disc.style.transform },
        ], 355);
        const clearGlide = () => {
          if (motion && motion.playState === "running") return;
          delete root.dataset.gliding;
        };
        motion.onfinish = clearGlide;
        motion.oncancel = clearGlide;
      } else {
        delete root.dataset.gliding;
      }
    };
    const release = () => {
      if (!pointer.current) return;
      pointer.current = null;
      delete root.dataset.dragging;
      place(true);
    };
    const resize = new ResizeObserver(() => place());
    resize.observe(root);
    window.addEventListener("blur", release);
    place();
    snapBack.current = () => place(true);
    return () => {
      window.removeEventListener("blur", release);
      resize.disconnect();
      motion?.cancel();
    };
  }, [reduceMotion]);
  useLayoutEffect(() => { snapBack.current(); }, [mode]);

  return (
    <div ref={host} className="mode-switch glass-mode-switch" data-glass-host data-webgl-glass="mode"
      role="group" aria-label="沉浸视图" data-mode={mode ?? "artwork"}
      onPointerMove={event => {
        const active = pointer.current;
        if (active?.id !== event.pointerId) return;
        active.dragged ||= Math.abs(event.clientX - active.origin) > 4;
        if (!active.dragged) return;
        const group = event.currentTarget;
        const [a,b] = group.querySelectorAll("button");
        const edge = event.clientX - group.getBoundingClientRect().left - a.offsetWidth / 2;
        const x = Math.max(a.offsetLeft, Math.min(b.offsetLeft, edge));
        const disc = dot.current!;
        for (const animation of disc.getAnimations()) if (animation instanceof Animation && !(animation instanceof CSSTransition)) animation.cancel();
        disc.style.transform = "translateX(" + x + "px)";
        disc.style.opacity = "1";
      }}
      onPointerUp={event => {
        const active = pointer.current;
        if (active?.id !== event.pointerId) return;
        pointer.current = null;
        delete event.currentTarget.dataset.dragging;
        if (!active.dragged) return;
        ignoreClick.current = true;
        const box = event.currentTarget.getBoundingClientRect();
        const next = views[Number(event.clientX > box.left + box.width / 2)].id;
        if (mode === next) snapBack.current();
        else onChange(next);
      }}
      onLostPointerCapture={event => {
        if (pointer.current?.id !== event.pointerId) return;
        pointer.current = null;
        delete event.currentTarget.dataset.dragging;
        snapBack.current();
      }}>
      <WebGLGlass host={host} variant="mode" glassPreset={glassPreset} reduceMotion={reduceMotion} refreshKey={artwork} />
      <div ref={dot} className="glass-mode-glider" aria-hidden="true" />
      {views.map(({ id, label, icon }) => (
        <button type="button" key={id} className="icon-button glass-mode-button" title={label} aria-label={label}
          aria-pressed={mode === id} data-glass-item
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            ignoreClick.current = false;
            pointer.current = { id: event.pointerId, origin: event.clientX, dragged: false };
            host.current!.dataset.dragging = "";
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onClick={event => {
            if (event.detail && ignoreClick.current) { ignoreClick.current = false; return; }
            onChange(mode === id ? null : id);
          }}>{icon}</button>
      ))}
    </div>
  );
}
