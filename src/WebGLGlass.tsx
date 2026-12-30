import { useEffect, type RefObject } from "react";
import { playbackGlass, type GlassPreset } from "./glass-presets";
import { GlassLayer, type GlassMotion } from "./vendor/liquid-glass/glass-layer";
import { getGlassEngine } from "./vendor/liquid-glass/engine";
import "./webgl-glass.css";

type GlassVariant = keyof typeof playbackGlass;

/** The host keeps its controls and shape; the official engine paints only its material. */
export function WebGLGlass({
  host,
  variant,
  glassPreset,
  reduceMotion,
  refreshKey,
  motion,
}: {
  host: RefObject<HTMLElement | null>;
  variant: GlassVariant;
  glassPreset: GlassPreset;
  reduceMotion: boolean;
  refreshKey?: unknown;
  motion?: GlassMotion;
}) {
  const material = playbackGlass[variant][glassPreset];

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let expired = !reduceMotion && !getGlassEngine();
    let timer = 0;
    const status = () => {
      const ready = element.hasAttribute("data-glass-ready");
      if (ready) { clearTimeout(timer); expired = true; }
      element.dataset.webglState = reduceMotion
        ? "reduced-motion"
        : ready
          ? "ready"
          : expired
            ? "fallback"
            : "loading";
      if (ready) element.dataset.webglEngine = "bilalgursen-webgl2";
      else delete element.dataset.webglEngine;
    };
    const observer = new MutationObserver(status);
    observer.observe(element, { attributes: true, attributeFilter: ["data-glass-ready"] });
    status();
    if (!reduceMotion && !expired) timer = window.setTimeout(() => { expired = true; status(); }, 1500);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      delete element.dataset.webglState;
      delete element.dataset.webglEngine;
    };
  }, [host, reduceMotion]);

  useEffect(() => {
    const element = host.current;
    if (!element || reduceMotion) return;
    // Mark the cached pixels stale now. The shared engine coalesces requests
    // before paint, so no timeout has to outlive the snapshot's cache window.
    const repaint = () => {
      if (element.isConnected && !document.hidden) element.dispatchEvent(new Event("glass-measure"));
    };
    repaint();
    const root = element.closest(".immersive-player, .app-shell") ?? document.body;
    if (variant === "lyric") {
      // Only the ambient canvas is under this lens. Text and toolbar mutations
      // must not invalidate it. Resizing the cue is handled by GlassLayer.
      let lastPaint = 0;
      const flow = () => {
        const now = performance.now();
        if (now - lastPaint < 100) return;
        lastPaint = now;
        repaint();
      };
      const scroll = element.closest(".lyrics-scroll");
      root.addEventListener("glassnote:backdrop-frame", repaint);
      root.addEventListener("glassnote:flow-paint", flow);
      scroll?.addEventListener("scrollend", repaint);
      return () => {
        root.removeEventListener("glassnote:backdrop-frame", repaint);
        root.removeEventListener("glassnote:flow-paint", flow);
        scroll?.removeEventListener("scrollend", repaint);
      };
    }
    const observer = new MutationObserver((records) => {
      if (records.some((record) => !element.contains(record.target) &&
          [...record.addedNodes, ...record.removedNodes].some(node => !(node instanceof HTMLCanvasElement || node instanceof HTMLStyleElement)))) repaint();
    });
    const settled = (event: Event) => {
      if (!(event.target instanceof Element) || element.contains(event.target)) return;
      if (event.type === "load" && variant === "dock") {
        // Lazy covers outside the player's reflection area need no resample.
        // Visible children read this same output and must change with it.
        const image = event.target.getBoundingClientRect();
        const dock = element.getBoundingClientRect();
        if (image.bottom < dock.top - dock.height || image.top > dock.bottom + dock.height ||
            image.right < dock.left - dock.height || image.left > dock.right + dock.height) return;
        element.querySelectorAll("[data-liquid-control]").forEach(host => host.dispatchEvent(new Event("glass-measure")));
      }
      repaint();
    };
    observer.observe(root, { childList: true, subtree: true });
    if (variant === "mode") {
      root.addEventListener("glassnote:backdrop-frame", repaint);
      root.addEventListener("glassnote:flow-paint", repaint);
    }
    root.addEventListener("animationend", settled);
    root.addEventListener("transitionend", settled);
    root.addEventListener("load", settled, true);
    return () => {
      observer.disconnect();
      root.removeEventListener("glassnote:backdrop-frame", repaint);
      root.removeEventListener("glassnote:flow-paint", repaint);
      root.removeEventListener("animationend", settled);
      root.removeEventListener("transitionend", settled);
      root.removeEventListener("load", settled, true);
    };
  }, [host, variant, reduceMotion, refreshKey]);

  return (
    <GlassLayer
      material="clear"
      backdrop=".immersive-player, .app-shell"
      // Refract the page and its artwork without a second set of controls
      // and album titles showing through the player.
      backdropOnly={variant === "dock" || variant === "lyric"}
      except={variant === "dock"
        ? ".modal-backdrop, .immersive-player, .track-head, .track-row > :not(.track-main), .track-main > .truncate"
        : variant === "lyric"
          ? ".immersive-layout, .immersive-chrome, .immersive-footer, .stage-mini-bar"
          : undefined}
      restHeight={variant === "lyric" ? 72 : undefined}
      slack={variant === "lyric" ? { x: 48, y: 52 } : undefined}
      motion={motion}
      swell={false}
      pull={false}
      disabled={reduceMotion}
      tint={material.tint}
      blur={material.blur}
      optics={material.optics}
    />
  );
}
