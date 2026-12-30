import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import "./shell-refinements.css";

const MIN_WIDTH = 184;
const DEFAULT_WIDTH = 213;
const maximumWidth = () => Math.max(MIN_WIDTH, Math.min(420, window.innerWidth - 600));
const fitWidth = (width: number) => Math.round(Math.max(MIN_WIDTH, Math.min(maximumWidth(), width)));

/** Keeps drag updates local; writes the preference once the gesture finishes. */
export function SidebarResizeHandle({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  const currentWidth = useRef(fitWidth(width));
  const [displayWidth, setDisplayWidth] = useState(currentWidth.current);
  const [maxWidth, setMaxWidth] = useState(maximumWidth);

  const apply = (value: number) => {
    const bounded = fitWidth(value);
    currentWidth.current = bounded;
    handle.current?.closest<HTMLElement>(".app-shell")?.style.setProperty("--sidebar-width", `${bounded}px`);
    setDisplayWidth(bounded);
    return bounded;
  };
  useEffect(() => {
    const resize = () => {
      setMaxWidth(maximumWidth());
      apply(drag.current ? currentWidth.current : width);
    };
    resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      handle.current?.closest<HTMLElement>(".app-shell")?.removeAttribute("data-sidebar-resizing");
    };
  }, [width]);

  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    event.currentTarget.closest(".app-shell")?.removeAttribute("data-sidebar-resizing");
    onChange(currentWidth.current);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 8;
    let next: number;
    if (event.key === "ArrowLeft") next = currentWidth.current - step;
    else if (event.key === "ArrowRight") next = currentWidth.current + step;
    else if (event.key === "Home") next = MIN_WIDTH;
    else if (event.key === "End") next = maximumWidth();
    else return;
    event.preventDefault();
    onChange(apply(next));
  };
  return <div
    ref={handle}
    className="sidebar-resizer"
    role="separator"
    aria-label="调整侧栏宽度"
    aria-orientation="vertical"
    aria-valuemin={MIN_WIDTH}
    aria-valuemax={maxWidth}
    aria-valuenow={displayWidth}
    aria-valuetext={`${displayWidth} 像素`}
    tabIndex={0}
    title="拖动调整侧栏宽度；双击恢复默认"
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus();
      drag.current = { pointer: event.pointerId, x: event.clientX, width: currentWidth.current };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.closest(".app-shell")?.setAttribute("data-sidebar-resizing", "");
    }}
    onPointerMove={(event) => {
      const gesture = drag.current;
      if (gesture?.pointer === event.pointerId) apply(gesture.width + event.clientX - gesture.x);
    }}
    onPointerUp={finish}
    onPointerCancel={finish}
    onLostPointerCapture={finish}
    onKeyDown={keyboard}
    onDoubleClick={() => onChange(apply(DEFAULT_WIDTH))}
  />;
}
