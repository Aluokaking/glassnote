import { useEffect, useState, type RefObject } from "react";

/** Retain a closing surface until its exit finishes; reopening cancels removal. */
export function usePresence(
  visible: boolean,
  duration: number,
  reduceMotion = false,
  exitElement?: RefObject<HTMLElement | null>,
) {
  const [retained, setRetained] = useState(visible);
  useEffect(() => {
    if (visible) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    if (reduceMotion) {
      setRetained(false);
      return;
    }
    // A timer can expire before the compositor has painted the final frame.
    // Surfaces that own a native window transition wait for their CSS exit.
    const exit = exitElement?.current?.getAnimations().find(a => a instanceof CSSAnimation);
    if (exit) {
      let cancelled = false;
      const finish = () => { if (!cancelled) setRetained(false); };
      void exit.finished.then(finish, finish);
      return () => { cancelled = true; };
    }
    const timer = setTimeout(() => setRetained(false), duration);
    return () => clearTimeout(timer);
  }, [visible, retained, duration, reduceMotion, exitElement]);
  return { mounted: visible || retained, closing: !visible };
}
