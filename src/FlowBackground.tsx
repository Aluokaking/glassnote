import { useLayoutEffect, useRef } from "react";
import { useAudioEnergy } from "./audio-energy";
import { usePlaybackClock } from "./player";
import { onVisibilityChange, windowHidden } from "./window-visibility";
import {
  DEFAULT_ATMOSPHERE,
  extractCoverAtmosphere,
  lerpAtmosphere,
  type CoverAtmosphere,
} from "./cover-palette";

type FlowState = {
  artwork: string | undefined;
  playing: boolean;
  reduceMotion: boolean;
  onAtmosphere?: (atmosphere: CoverAtmosphere) => void;
};

const CROSSFADE_MS = 900;
const FRAME_MS = 1000 / 30;

// Subtle tileable optical film-grain dither (baked once per mount) to prevent
// visible 8-bit colour banding across deep atmospheric fluid gradients.
function createFilmGrainPattern(context: CanvasRenderingContext2D) {
  const tile = document.createElement("canvas");
  tile.width = 128;
  tile.height = 128;
  const brush = tile.getContext("2d");
  if (!brush) return null;
  const img = brush.createImageData(128, 128);
  const data = img.data;
  let seed = 0x9e3779b9;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = (seed >>> 24) & 0xff;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 9; // ~3.5% opacity micro-dither
  }
  brush.putImageData(img, 0, 0);
  return context.createPattern(tile, "repeat");
}

/** The displayed canvas is also the WebGL glass's clean backdrop source. */
export function FlowBackground({
  artwork,
  playing,
  reduceMotion,
  onAtmosphere,
}: FlowState) {
  const { audio } = usePlaybackClock();
  const meter = useAudioEnergy(audio, playing && !reduceMotion);
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef({ artwork, playing, reduceMotion, onAtmosphere });
  const repaint = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    state.current = { artwork, playing, reduceMotion, onAtmosphere };
    repaint.current?.();
  }, [artwork, playing, reduceMotion, onAtmosphere]);

  useLayoutEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const context = target.getContext("2d", { alpha: false });
    if (!context) return;
    let grain: CanvasPattern | null | undefined;

    let disposed = false;
    let hasArea = false;
    let paintWidth = 0;
    let paintHeight = 0;
    let frame = 0;
    let timer = 0;
    let lastTime = 0;
    let nextPaint = 0;
    let dirty = true;
    let phase = 0.6;
    let painted = 0;
    let requestedArtwork: string | undefined | null = null;
    let image: HTMLImageElement | null = null;
    // undefined means no new image. null selects the default atmosphere.
    let pending: HTMLImageElement | null | undefined;
    let current: Uint8ClampedArray | null = null;
    let previous: Uint8ClampedArray | null = null;
    let currentPalette: CoverAtmosphere = DEFAULT_ATMOSPHERE;
    let previousPalette: CoverAtmosphere = DEFAULT_ATMOSPHERE;
    let crossfadeStart = 0;
    let transitioning = false;
    let smoothBreath = 0;
    let smoothWarmth = 0;

    // Keep spatial colours in a small, softened texture. The full-size canvas
    // remains the only source sampled by the glass lenses.
    const side = 32;
    const soften = (source: HTMLImageElement) => {
      const tile = document.createElement("canvas");
      tile.width = tile.height = side;
      const brush = tile.getContext("2d", { willReadFrequently: true });
      if (!brush) return null;
      brush.imageSmoothingQuality = "high";
      brush.filter = "saturate(1.65) blur(1.35px)";
      try {
        brush.drawImage(source, -4, -4, side + 8, side + 8);
        return brush.getImageData(0, 0, side, side).data;
      } catch {
        return null;
      }
    };

    // Distort texture coordinates, not text. Two slow currents carry broad
    // areas of the actual cover across the frame. Work at a fixed low cost.
    const field = document.createElement("canvas");
    field.width = 144;
    field.height = 90;
    const brush = field.getContext("2d", { alpha: false });
    if (!brush) return;
    const pixels = brush.createImageData(field.width, field.height);
    const { width: columns, height: rows, data } = pixels;
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    const base = [0, 0, 0];
    const sample = (texture: Uint8ClampedArray, index: number, dx: number, dy: number) => {
      const below = index + side * 4;
      return (texture[index] * (1 - dx) + texture[index + 4] * dx) * (1 - dy)
        + (texture[below] * (1 - dx) + texture[below + 4] * dx) * dy;
    };

    const draw = (mix: number) => {
      const width = paintWidth;
      const height = paintHeight;
      const pal = transitioning ? lerpAtmosphere(previousPalette, currentPalette, mix) : currentPalette;
      const t = phase * 0.21;
      const light = 0.94 + 0.06 * smoothWarmth;
      for (let j = 0, p = 0; j < rows; j++) {
        const y = j / (rows - 1);
        const drift = Math.sin(y * 5.4 + t) * 0.13;
        const shadeY = 4 * (y - 0.47) ** 2;
        for (let c = 0; c < 3; c++) base[c] = pal.ground[c] * (1 - y) + pal.groundDeep[c] * y;
        for (let i = 0; i < columns; i++) {
          const x = i / (columns - 1);
          const wave = Math.sin(x * 4.2 - t * 0.8 + drift * 3);
          const u = 0.5 + 0.33 * (x - 0.5) * 2 + drift + 0.09 * Math.sin(y * 8 - t + wave);
          const v = 0.5 + 0.31 * (y - 0.5) * 2 + 0.16 * wave + 0.09 * Math.cos(u * 7 + t);
          const tx = Math.max(0, Math.min(0.999, u)) * (side - 1);
          const ty = Math.max(0, Math.min(0.999, v)) * (side - 1);
          const ix = Math.floor(tx), iy = Math.floor(ty);
          const index = (iy * side + ix) * 4;
          const dx = tx - ix, dy = ty - iy;
          const daylight = Math.max(0, 1 - 1.4 * v) * (0.83 + smoothBreath * 0.07);
          const counter = Math.max(0, 1 - Math.abs(u - 0.86) * 2 - Math.abs(v - 0.76));
          // Leave a quiet area for white lyrics, with brighter colour at the edges.
          const shade = 0.68 + 0.32 * Math.min(1, shadeY + 1.8 * (x - 0.64) ** 2);
          for (let c = 0; c < 3; c++) {
            const a = previous ? sample(previous, index + c, dx, dy) : base[c];
            const b = current ? sample(current, index + c, dx, dy) : base[c];
            const art = a + (b - a) * mix;
            const colour = base[c] * 0.64 + pal.bloomA[c] * (0.17 + 0.56 * daylight)
              + pal.bloomB[c] * counter * 0.40 + art * 0.34;
            data[p++] = shade * light * colour;
          }
          p++;
        }
      }
      brush.putImageData(pixels, 0, 0);
      // Resizing clears the canvas. Keep the previous frame intact until the
      // new pixels are ready, including while the window is in the tray.
      if (target.width !== width) target.width = width;
      if (target.height !== height) target.height = height;
      context.drawImage(field, 0, 0, width, height);

      // Dither the enlarged gradient to reduce colour banding.
      if (grain === undefined) grain = createFilmGrainPattern(context);
      if (grain) {
        context.globalCompositeOperation = "overlay";
        context.globalAlpha = 0.72;
        context.fillStyle = grain;
        context.fillRect(0, 0, width, height);
        context.globalCompositeOperation = "source-over";
        context.globalAlpha = 1;
      }

      target.dataset.frame = String(++painted);
    };

    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
      timer = frame = lastTime = nextPaint = 0;
    };
    const canAnimate = () => state.current.playing && !state.current.reduceMotion && (!!current || transitioning);
    const queueFrame = () => {
      timer = 0;
      if (!disposed && !windowHidden() && hasArea && canAnimate()) frame = requestAnimationFrame(tick);
    };
    const tick = (now: number) => {
      frame = 0;
      if (disposed || windowHidden() || !hasArea) return;
      const moving = canAnimate();
      const mix = transitioning && moving
        ? Math.min(1, Math.max(0, now - crossfadeStart) / CROSSFADE_MS) : 1;
      const coverReady = transitioning && mix === 1;
      if (dirty || coverReady || (moving && now >= nextPaint - 1)) {
        const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.1) : 0;
        if (dt > 0 && moving && current) {
          const energy = meter.current?.sample();
          smoothBreath += ((energy?.bass ?? 0) - smoothBreath) * (1 - Math.exp(-dt / 0.22));
          smoothWarmth += ((energy?.warmth ?? 0) - smoothWarmth) * (1 - Math.exp(-dt / 0.34));
          phase += dt * (1 + smoothBreath * 0.38);
        }
        lastTime = moving && current ? now : 0;
        nextPaint = dirty || now - nextPaint >= FRAME_MS ? now + FRAME_MS : nextPaint + FRAME_MS;
        dirty = false;
        if (coverReady) {
          previous = null;
          previousPalette = currentPalette;
          transitioning = false;
        }
        draw(mix);
        target.dispatchEvent(new Event(coverReady || !moving ? "glassnote:backdrop-frame" : "glassnote:flow-paint", { bubbles: true }));
      }
      if (!canAnimate() || disposed || windowHidden() || !hasArea) return;
      // At 120/144 Hz, wait through the intermediate refreshes. Keep the
      // actual paint on RAF and carry the deadline forward to avoid drift.
      const wait = nextPaint - performance.now() - 4;
      if (wait > 0) timer = window.setTimeout(queueFrame, wait);
      else queueFrame();
    };

    const requestCover = (src: string | undefined) => {
      requestedArtwork = src;
      if (image) image.onload = image.onerror = null;
      image = null;
      pending = undefined;
      if (!src) {
        pending = null;
        return;
      }
      const next = image = new Image();
      next.crossOrigin = "anonymous";
      next.decoding = "async";
      const complete = (source: HTMLImageElement | null) => {
        if (disposed || image !== next) return;
        next.onload = next.onerror = null;
        image = null;
        pending = source;
        wake();
      };
      next.onload = () => complete(next);
      next.onerror = () => complete(null);
      target.dataset.cover = "loading";
      next.src = src;
    };

    const wake = () => {
      if (disposed) return;
      if (windowHidden() || !hasArea) { stop(); return; }
      if (requestedArtwork !== state.current.artwork) requestCover(state.current.artwork);
      // A load that completes in the tray is sampled only on return, and only
      // if it still represents the current song.
      if (pending !== undefined) {
        const source = pending;
        pending = undefined;
        const texture = source && soften(source);
        target.dataset.cover = texture ? "ready" : requestedArtwork ? "unavailable" : "empty";
        if (texture || current) {
          previous = current;
          current = texture;
          previousPalette = currentPalette;
          currentPalette = (texture && source && extractCoverAtmosphere(source)) ?? DEFAULT_ATMOSPHERE;
          state.current.onAtmosphere?.(currentPalette);
          crossfadeStart = performance.now();
          transitioning = true;
          dirty = true;
        }
      }
      if (!canAnimate()) {
        stop();
        // Freeze a settled frame untouched. Only a resize or an unfinished
        // cover change needs a final static paint and a fresh glass sample.
        if (dirty || transitioning) {
          if (state.current.reduceMotion) smoothBreath = smoothWarmth = 0;
          dirty = true;
          tick(performance.now());
        }
        return;
      }
      if (!frame && !timer) queueFrame();
    };

    const observer = new ResizeObserver(([{ contentRect: box }]) => {
      const wasVisible = hasArea;
      hasArea = box.width > 0 && box.height > 0;
      if (!hasArea) { stop(); return; }
      const ratio = Math.min(1, 960 / Math.max(box.width, box.height));
      const width = Math.max(1, Math.round(box.width * ratio));
      const height = Math.max(1, Math.round(box.height * ratio));
      if (paintWidth !== width || paintHeight !== height) {
        paintWidth = width;
        paintHeight = height;
        dirty = true;
      } else if (wasVisible) return;
      wake();
    });
    observer.observe(target);
    const unsubscribe = onVisibilityChange(wake);
    repaint.current = wake;
    return () => {
      disposed = true;
      stop();
      if (image) image.onload = image.onerror = null;
      pending = undefined;
      observer.disconnect();
      unsubscribe();
      repaint.current = null;
      current = previous = null;
    };
  }, []);

  return <canvas ref={canvas} className="flow-background flow-canvas" aria-hidden="true" />;
}
