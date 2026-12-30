import type { WindowState } from "./types";

// Electron on Windows can throttle a minimized document to 1 Hz while
// reporting it as visible. Only resume when both sources agree.
let nativeHidden = false;
const native = new EventTarget();

export function windowHidden() {
  return nativeHidden || document.hidden;
}

export function syncWindowVisibility(state: WindowState) {
  const next = !!state.minimized || state.visible === false;
  if (nativeHidden === next) return;
  nativeHidden = next;
  native.dispatchEvent(new Event("visibilitychange"));
}

export function onVisibilityChange(callback: () => void, signal?: AbortSignal) {
  document.addEventListener("visibilitychange", callback, { signal });
  native.addEventListener("visibilitychange", callback, { signal });
  return () => {
    document.removeEventListener("visibilitychange", callback);
    native.removeEventListener("visibilitychange", callback);
  };
}
