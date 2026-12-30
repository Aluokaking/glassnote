/**
 * Perceptual OKLCH album-art atmosphere extractor.
 *
 * Extracts a single cohesive optical color world from each cover so the fluid
 * backdrop, specular glass rims, album halo and lyric light
 * all share the same chromatic soul — never muddy grey or clashing neon.
 */

export type Rgb = [number, number, number];

export interface CoverAtmosphere {
  ground: Rgb;
  groundDeep: Rgb;
  bloomA: Rgb;
  bloomB: Rgb;
  bloomC: Rgb;
  accent: Rgb;
  accentStrong: Rgb;
  glow: Rgb;
  rim: Rgb;
  shadow: Rgb;
  /** CSS variables derived once from the RGB channels above. */
  cssVars: Record<string, string>;
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const normalizeHue = (deg: number) => ((deg % 360) + 360) % 360;

const hueDistance = (a: number, b: number) => {
  const diff = Math.abs(normalizeHue(a) - normalizeHue(b));
  return diff > 180 ? 360 - diff : diff;
};

const srgbToLinear = (c: number) =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

const linearToSrgb = (c: number) => {
  const clamped = clamp(c, 0, 1);
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * clamped ** (1 / 2.4) - 0.055;
};

/** sRGB [0..255] -> OKLCH { L: [0..1], C: [0..~0.37], h: [0..360) } */
function rgbToOklch(r255: number, g255: number, b255: number) {
  const r = srgbToLinear(r255 / 255);
  const g = srgbToLinear(g255 / 255);
  const b = srgbToLinear(b255 / 255);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const b_ = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.hypot(a, b_);
  const h = C < 1e-4 ? 0 : normalizeHue((Math.atan2(b_, a) * 180) / Math.PI);
  return { L, C, h };
}

/** OKLCH -> clamped sRGB [0..255] with smooth chroma pullback if out of sRGB gamut. */
function oklchToRgb(L: number, C: number, h: number): Rgb {
  const rad = (normalizeHue(h) * Math.PI) / 180;
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  const tryConvert = (chroma: number): [number, number, number] => {
    const a = chroma * cosH;
    const b = chroma * sinH;
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;
    return [
      +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  };

  let lo = 0;
  let hi = Math.max(0, C);
  let rgb = tryConvert(hi);
  const inGamut = (v: [number, number, number]) =>
    v[0] >= -0.002 && v[0] <= 1.002 &&
    v[1] >= -0.002 && v[1] <= 1.002 &&
    v[2] >= -0.002 && v[2] <= 1.002;

  if (!inGamut(rgb)) {
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) * 0.5;
      const sample = tryConvert(mid);
      if (inGamut(sample)) {
        lo = mid;
        rgb = sample;
      } else {
        hi = mid;
      }
    }
  }

  return [
    Math.round(linearToSrgb(rgb[0]) * 255),
    Math.round(linearToSrgb(rgb[1]) * 255),
    Math.round(linearToSrgb(rgb[2]) * 255),
  ];
}

export function rgbCss(rgb: Rgb, alpha?: number) {
  return alpha === undefined
    ? `rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])})`
    : `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${alpha.toFixed(3)})`;
}

function buildCssVars(palette: Omit<CoverAtmosphere, "cssVars">): Record<string, string> {
  return {
    "--cover-ground": rgbCss(palette.ground),
    "--cover-ground-deep": rgbCss(palette.groundDeep),
    "--cover-bloom-a": rgbCss(palette.bloomA),
    "--cover-bloom-b": rgbCss(palette.bloomB),
    "--cover-bloom-c": rgbCss(palette.bloomC),
    "--cover-accent": rgbCss(palette.accent),
    "--cover-accent-strong": rgbCss(palette.accentStrong),
    "--cover-glow": rgbCss(palette.glow, 0.32),
    "--cover-glow-soft": rgbCss(palette.glow, 0.16),
    "--cover-rim": rgbCss(palette.rim, 0.24),
    "--cover-rim-hairline": rgbCss(palette.rim, 0.13),
    "--cover-shadow": rgbCss(palette.shadow, 0.56),
  };
}

function composeAtmosphere(
  baseHue: number,
  baseChroma: number,
  companionHue: number,
  companionChroma: number,
  accentHue: number,
  exposure = 0.5,
): CoverAtmosphere {
  // Perceptual chroma scaling: desaturated/monochrome covers stay serene and
  // silvery-slate; vivid covers bloom richly without ever turning neon.
  const vivid = clamp(baseChroma / 0.17, 0.18, 1);
  const compVivid = clamp(companionChroma / 0.16, 0.16, 1);

  // Pull warm yellow-olive hues subtly toward warm amber-gold so golden covers
  // read as sumptuous velvet-gold instead of flat olive-mustard in dark scenes.
  const refineWarmHue = (h: number) =>
    h > 78 && h < 118 ? h - (h - 70) * 0.42 : h;
  const gHue = refineWarmHue(baseHue);
  const cHue = refineWarmHue(companionHue);

  // Preserve some exposure difference between daylight and night covers.
  const exposureLift = clamp((exposure - 0.46) * 0.15, -0.045, 0.065);
  const ground = oklchToRgb(clamp(0.19 + vivid * 0.028 + exposureLift, 0.105, 0.28), 0.022 + vivid * 0.052, gHue);
  const groundDeep = oklchToRgb(clamp(0.082 + compVivid * 0.012 + exposureLift * 0.62, 0.07, 0.18), 0.012 + compVivid * 0.024, cHue);
  const bloomLift = Math.max(0, exposure - 0.5) * 0.13;
  const bloomA = oklchToRgb(0.56 + vivid * 0.12 + bloomLift, 0.055 + vivid * 0.125, gHue);
  const bloomB = oklchToRgb(0.44 + compVivid * 0.11 + bloomLift, 0.048 + compVivid * 0.11, cHue);
  const bloomC = oklchToRgb(0.50 + vivid * 0.07 + bloomLift * 0.72, 0.042 + vivid * 0.095, accentHue);

  // Single luminous cover-harmonized highlight (high L so text & rims stay crisp).
  const accent = oklchToRgb(0.90, 0.028 + vivid * 0.062, accentHue);
  const accentStrong = oklchToRgb(0.83, 0.056 + vivid * 0.108, accentHue);
  const glow = oklchToRgb(0.76, 0.044 + vivid * 0.096, gHue);
  const rim = oklchToRgb(0.92, 0.016 + vivid * 0.036, accentHue);
  const shadow = oklchToRgb(0.07, 0.014 + vivid * 0.022, gHue);

  const base = { ground, groundDeep, bloomA, bloomB, bloomC, accent, accentStrong, glow, rim, shadow };
  return { ...base, cssVars: buildCssVars(base) };
}

/** Calm obsidian-rose-slate default that harmonizes with GlassNote's dark glass shell. */
export const DEFAULT_ATMOSPHERE: CoverAtmosphere = composeAtmosphere(346, 0.065, 224, 0.06, 20);

/** Extract a harmonious OKLCH atmosphere from a CORS-clean album cover image. */
export function extractCoverAtmosphere(source: HTMLImageElement): CoverAtmosphere | null {
  const sampleSize = 40;
  const canvas = document.createElement("canvas");
  canvas.width = sampleSize;
  canvas.height = sampleSize;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  try {
    ctx.drawImage(source, 0, 0, sampleSize, sampleSize);
    const pixels = ctx.getImageData(0, 0, sampleSize, sampleSize).data;

    const SECTORS = 18;
    const bins = Array.from({ length: SECTORS }, () => ({
      weight: 0,
      sinH: 0,
      cosH: 0,
      chromaSum: 0,
    }));

    let avgL = 0;
    let avgC = 0;
    let totalCount = 0;

    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 128) continue;
      const { L, C, h } = rgbToOklch(pixels[i], pixels[i + 1], pixels[i + 2]);
      avgL += L;
      avgC += C;
      totalCount++;

      // Prefer mid-lightness chromatic pigments that carry the cover's identity;
      // ignore blown highlights and pure black borders.
      if (C < 0.018) continue;
      const midWeight = Math.max(0.04, 1 - Math.abs(L - 0.52) * 1.18);
      const chromaWeight = C ** 1.6;
      const weight = midWeight * chromaWeight;

      const sector = Math.floor(normalizeHue(h) / (360 / SECTORS)) % SECTORS;
      const rad = (h * Math.PI) / 180;
      const bin = bins[sector];
      bin.weight += weight;
      bin.sinH += Math.sin(rad) * weight;
      bin.cosH += Math.cos(rad) * weight;
      bin.chromaSum += C * weight;
    }

    if (!totalCount) return null;

    const ranked = bins
      .map((bin, idx) => ({
        idx,
        weight: bin.weight,
        hue: bin.weight > 0 ? normalizeHue((Math.atan2(bin.sinH, bin.cosH) * 180) / Math.PI) : idx * 20,
        chroma: bin.weight > 0 ? bin.chromaSum / bin.weight : 0,
      }))
      .sort((a, b) => b.weight - a.weight);

    const primary = ranked[0];
    const meanChroma = avgC / totalCount;
    const meanLuma = avgL / totalCount;

    // Monochrome / B&W cover fallback: serene warm-silver or cool-slate tint
    // instead of noise-picked random hue.
    if (!primary || primary.weight <= 0 || (primary.chroma < 0.026 && meanChroma < 0.02)) {
      const neutralHue = meanLuma > 0.55 ? 235 : 220;
      return composeAtmosphere(neutralHue, 0.028, normalizeHue(neutralHue + 32), 0.024, normalizeHue(neutralHue - 18), meanLuma);
    }

    const baseHue = primary.hue;
    const baseChroma = clamp(primary.chroma, 0.03, 0.22);

    // Keep small complementary regions, including opposing hues.
    const companionCandidate = ranked.find(
      (entry) =>
        entry.weight > primary.weight * 0.09 &&
        entry.chroma >= 0.03 &&
        hueDistance(entry.hue, baseHue) >= 28,
    );

    const companionHue = companionCandidate
      ? companionCandidate.hue
      : normalizeHue(baseHue + (baseHue > 180 ? -36 : 36));
    const companionChroma = companionCandidate
      ? clamp(companionCandidate.chroma, 0.03, 0.2)
      : baseChroma * 0.82;

    // Accent gently bridges primary & companion along the shorter arc, steered
    // slightly warmer if the hue falls into muddy yellow-olive.
    const delta = ((companionHue - baseHue + 540) % 360) - 180;
    let accentHue = normalizeHue(baseHue + clamp(delta * 0.22, -14, 14));
    if (accentHue > 92 && accentHue < 126) accentHue = 76;

    return composeAtmosphere(baseHue, baseChroma, companionHue, companionChroma, accentHue, meanLuma);
  } catch {
    return null;
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

export function lerpAtmosphere(a: CoverAtmosphere, b: CoverAtmosphere, t: number): CoverAtmosphere {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const base = {
    ground: lerpRgb(a.ground, b.ground, t),
    groundDeep: lerpRgb(a.groundDeep, b.groundDeep, t),
    bloomA: lerpRgb(a.bloomA, b.bloomA, t),
    bloomB: lerpRgb(a.bloomB, b.bloomB, t),
    bloomC: lerpRgb(a.bloomC, b.bloomC, t),
    accent: lerpRgb(a.accent, b.accent, t),
    accentStrong: lerpRgb(a.accentStrong, b.accentStrong, t),
    glow: lerpRgb(a.glow, b.glow, t),
    rim: lerpRgb(a.rim, b.rim, t),
    shadow: lerpRgb(a.shadow, b.shadow, t),
  };
  return { ...base, cssVars: b.cssVars };
}
