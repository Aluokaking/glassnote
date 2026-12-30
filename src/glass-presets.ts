import type { Preferences } from "./types";
import type { GlassOptics } from "./vendor/liquid-glass/glass-layer";

export type GlassPreset = Preferences["glassPreset"];
type Optics = GlassOptics & Required<Pick<GlassOptics, "frostMix" | "refraction" | "dispersion" | "rimShine">>;
type Material = { tint: number; blur: number; optics: Optics };

// Build once so unrelated renders keep the same optics reference. GlassLayer
// redraws an existing lens when its tuning changes, without replacing its canvas.
function presets(
  tint: number,
  blur: number,
  optics: Optics,
  { keepTint = false, flatPanel = false }: { keepTint?: boolean; flatPanel?: boolean } = {},
): Record<GlassPreset, Material> {
  // Neutral glass drops its milky tint in "clear" to match Atrium's ~95% transparent
  // crystal liquid glass; coloured action buttons keep their brand tint constant.
  const clearTint = keepTint ? tint : Number((tint * (flatPanel ? 0.55 : 0.45)).toFixed(3));
  const clearDark = optics.dark
    ? keepTint
      ? optics.dark
      : {
          ...optics.dark,
          tint: optics.dark.tint !== undefined ? Number((optics.dark.tint * (flatPanel ? 0.6 : 0.5)).toFixed(3)) : undefined,
        }
    : undefined;
  return {
    balanced: { tint, blur, optics },
    clear: {
      tint: clearTint,
      blur: flatPanel ? Math.min(2, blur * 0.4) : 0,
      optics: {
        ...optics,
        dark: clearDark,
        frostMix: flatPanel ? 0.24 : 0,
        clearBlur: flatPanel ? 0.16 : 0,
        clearBlurEdge: flatPanel ? 0.45 : 0.32,
        refraction: optics.refraction * (flatPanel ? 1.22 : 1.35),
        dispersion: optics.dispersion * (flatPanel ? 1.25 : 1.65),
        zoom: flatPanel ? 1 : 1.075,
        saturation: flatPanel ? 1.22 : Math.max(optics.saturation ?? 1.4, 1.46),
        rimShine: Math.min(flatPanel ? 0.72 : 1, optics.rimShine + (flatPanel ? 0.16 : 0.24)),
        fresnel: flatPanel ? 0.45 : 1.55,
        inner: flatPanel ? 0.03 : 0.05,
        reflection: flatPanel ? 0.04 : 0.07,
        caustic: flatPanel ? 0.2 : 1.35,
        borderAlpha: Math.min(0.72, (optics.borderAlpha ?? 0.36) + 0.12),
      },
    },
    frosted: {
      // Preserve the opaque local backdrop of menus. Strong frost can use
      // the engine's downsampled blur pass on large surfaces.
      tint: keepTint ? tint : Math.min(flatPanel ? 0.34 : 0.24, Number((tint * 1.45).toFixed(3))),
      blur: blur ? Math.min(14, blur * 3 + 4) : 0,
      optics: {
        ...optics,
        frostMix: 1,
        frostEdge: 0.85,
        refraction: optics.refraction * 0.38,
        dispersion: 0.03,
        zoom: 1,
        rimShine: optics.rimShine * 0.48,
        fresnel: flatPanel ? 0.25 : 0.68,
        inner: flatPanel ? 0.08 : 0.24,
        reflection: flatPanel ? 0.1 : 0.28,
        caustic: flatPanel ? 0.1 : 0.45,
        mirror: (optics.mirror ?? 1) * 0.35,
      },
    },
  };
}

// Atrium-inspired crystal bezel defaults: keep inner darkening and top-half dimming
// very low so glass reads transparent and luminous instead of smoky grey, and define
// the lens contour with crisp specular rim highlights.
const bezel = {
  bendMode: "bezel",
  frostEdge: 0.45,
  clearBlur: 0.08,
  clearBlurEdge: 0.72,
  inner: 0.12,
  reflection: 0.16,
  borderColor: "#ffffff",
  borderWidth: 1,
} satisfies GlassOptics;

// A light surface needs a white inner line and a separate cool silhouette.
const lightRim = {
  borderColor: "#ffffff",
  borderWidth: 1,
  borderAlpha: 0.86,
  outlineColor: "#141826",
  outlineAlpha: 0.13,
  shadowFlush: true,
  rimShine: 0.86,
  inner: 0.08,
  reflection: 0.11,
} satisfies GlassOptics["lightSurface"];

export const playbackGlass = {
  dock: presets(0.11, 2.8, {
    // Keep the centre legible behind the song title while letting covers breathe
    // transparently through the glass; crisp outer bezel holds the silhouette.
    ...bezel,
    frostMix: 0.42,
    frostEdge: 0.32,
    clearBlur: 1.05,
    clearBlurEdge: 0.58,
    refraction: 2.35,
    dispersion: 0.52,
    zoom: 1.03,
    saturation: 1.42,
    rimShine: 0.8,
    fresnel: 1.35,
    inner: 0.1,
    reflection: 0.14,
    caustic: 1.2,
    light: 0.86,
    borderAlpha: 0.44,
    outlineAlpha: 0.05,
    lightSurface: { ...lightRim, borderAlpha: 0.9, outlineAlpha: 0.15, shadow: 0.62 },
    shadow: 0.52,
    shadowSoftness: 1.2,
    shadowOffset: 0.65,
    dark: { tint: 0.16, tintColor: "#1d1f26", borderAlpha: 0.28, outlineAlpha: 0.12 },
  }),
  lyric: presets(0.075, 1.2, {
    ...bezel,
    frostMix: 0.22,
    bendDepth: 0.32,
    prism: 0.42,
    refraction: 2.3,
    dispersion: 0.5,
    zoom: 1.03,
    saturation: 1.28,
    rimShine: 0.82,
    fresnel: 1.3,
    caustic: 1.12,
    light: 0.84,
    borderAlpha: 0.42,
    outlineAlpha: 0.06,
    shadow: 0.34,
    maxShadowHeight: 56,
    mirror: 0,
    cursorLight: false,
    pointerLight: false,
  }),
  mode: presets(0.05, 0.9, {
    ...bezel,
    frostMix: 0.16,
    refraction: 2.45,
    dispersion: 0.58,
    zoom: 1.04,
    saturation: 1.38,
    rimShine: 0.82,
    fresnel: 1.35,
    inner: 0.08,
    reflection: 0.12,
    caustic: 1.2,
    light: 0.82,
    borderAlpha: 0.42,
    outlineAlpha: 0.05,
    shadow: 0.3,
    dark: { tint: 0.06, tintColor: "#ffffff", borderAlpha: 0.28 },
  }),
};

const button = {
  ...bezel,
  frostMix: 0.22,
  refraction: 2.3,
  dispersion: 0.5,
  zoom: 1.024,
  saturation: 1.4,
  rimShine: 0.78,
  fresnel: 1.32,
  inner: 0.11,
  reflection: 0.14,
  light: 0.82,
  borderWidth: 0.85,
  borderAlpha: 0.42,
  outlineAlpha: 0.05,
  shadow: 0.16,
  shadowSoftness: 1.1,
  shadowOffset: 0.45,
  maxShadowHeight: 72,
  dark: { tint: 0.09, tintColor: "#383a45", borderAlpha: 0.26 },
} satisfies Optics;

function colored(tint: number, tintColor: string, light = button.light) {
  return presets(
    tint,
    3.6,
    {
      ...button,
      tintColor,
      light,
      dark: { tint, tintColor },
      shadow: 0.32,
      frostMix: 0.44,
      refraction: 1.95,
      dispersion: 0.4,
      rimShine: 0.72,
      inner: 0.16,
      reflection: 0.2,
      saturation: 1.34,
    },
    { keepTint: true },
  );
}

export const controlGlass = {
  button: presets(0.065, 0.8, {
    ...button,
    lightSurface: { ...lightRim, shadow: 0.28 },
  }),
  // Keep neighbouring artwork out of the caption's lower rim.
  card: presets(0.075, 0.9, {
    ...button,
    mirror: 0,
    shadow: 0,
    lightSurface: { ...lightRim, outlineAlpha: 0.06, rimWidth: 0.5, rimShine: 0.5 },
  }),
  selected: presets(0.09, 0.8, {
    ...button,
    tintColor: "#ff3c50",
    lightSurface: { ...lightRim, outlineAlpha: 0.11, shadow: 0.24 },
    dark: { tint: 0.14, borderAlpha: 0.24 },
  }),
  accent: colored(0.56, "#ee334d", 0.95),
  daily: colored(0.54, "#923649"),
  radio: colored(0.5, "#28494c"),
  liked: colored(0.54, "#655173"),
  // Apple macOS 26 Tahoe floating Liquid Glass navigation sheet: thin ~8px edge chamfer,
  // zero side-mirroring halo, flat distortion-free pane, crisp hairline rim and calm frost.
  sidebar: presets(
    0.22,
    4.2,
    {
      ...button,
      mirror: 0,
      bendDepth: 0.07,
      zoom: 1,
      frostMix: 0.56,
      frostEdge: 0.5,
      clearBlur: 0.4,
      clearBlurEdge: 0.72,
      refraction: 0.68,
      dispersion: 0.08,
      saturation: 1.16,
      rimShine: 0.5,
      fresnel: 0.32,
      inner: 0.04,
      reflection: 0.05,
      caustic: 0.16,
      light: 0.5,
      cursorLight: false,
      borderWidth: 1,
      borderAlpha: 0.68,
      outlineAlpha: 0.1,
      // The studio highlight otherwise scales to the full height of the sheet.
      lightSurface: { ...lightRim, rimWidth: 0.18, rimShine: 0.68, inner: 0.04, reflection: 0.05, shadow: 0.34 },
      shadow: 0.28,
      shadowSoftness: 1.35,
      shadowOffset: 0.45,
      dark: { tint: 0.22, tintColor: "#1d1f29", borderAlpha: 0.26, outlineAlpha: 0.2 },
    },
    { flatPanel: true },
  ),
  slider: presets(0.075, 1.0, {
    ...button,
    refraction: 1.95,
    dispersion: 0.34,
    rimShine: 0.68,
    inner: 0.1,
    reflection: 0.14,
    mirror: 0,
    cursorLight: false,
    pointerLight: false,
    lightSurface: { ...lightRim, outlineAlpha: 0.12, shadow: 0.22 },
    shadow: 0.12,
  }),
  popover: presets(0.11, 0, {
    ...button,
    mirror: 0,
    inner: 0.14,
    reflection: 0.16,
    refraction: 2.0,
    dispersion: 0.36,
    rimShine: 0.74,
    lightSurface: { ...lightRim, shadow: 0.36 },
    shadow: 0.26,
    dark: { tint: 0.14, tintColor: "#30313b", borderAlpha: 0.24 },
  }),
};

// A track menu can sit over a striped list or a saturated album sleeve.
// Keep the tint in clear mode and confine the bend to the outer bevel.
export const trackMenuGlass = presets(0.28, 6, {
  ...button,
  mirror: 0,
  bendDepth: 0.17,
  zoom: 1.015,
  frostMix: 0.84,
  frostEdge: 0.42,
  refraction: 1.45,
  dispersion: 0.2,
  saturation: 1.2,
  inner: 0.06,
  reflection: 0.08,
  fresnel: 0.56,
  caustic: 0.42,
  rimWidth: 0.36,
  rimShine: 0.68,
  lightSurface: { ...lightRim, outlineAlpha: 0.09, rimWidth: 0.36, shadow: 0.68 },
  shadow: 0.84,
  shadowSoftness: 1.35,
  shadowOffset: 0.8,
  maxShadowHeight: 112,
  dark: { tint: 0.36, tintColor: "#22242e", borderAlpha: 0.32, outlineAlpha: 0.12 },
}, { keepTint: true, flatPanel: true });

// Shared flowing magnifying droplet for sidebar navigation in hover-liquid mode.
// Low `inner` and `reflection` avoid the dark grey shading used on flat buttons so
// the active droplet reads as bright, crystal-clear Apple liquid glass with a
// prismatic rainbow rim during hover, drag and tab switches.
const gliderBase = {
  ...bezel,
  tintColor: "#ffffff",
  mirror: 0,
  frostMix: 0,
  frostEdge: 0.18,
  clearBlur: 0,
  clearBlurEdge: 0.35,
  bendDepth: 0.34,
  refraction: 2.75,
  dispersion: 1.45,
  prism: 0.92,
  zoom: 1.036,
  saturation: 1.48,
  rimShine: 0.98,
  fresnel: 1.65,
  inner: 0.09,
  reflection: 0.14,
  caustic: 1.35,
  light: 0.95,
  borderWidth: 1.1,
  borderAlpha: 0.72,
  outlineAlpha: 0.05,
  lightSurface: { ...lightRim, rimShine: 1, borderAlpha: 0.92, outlineAlpha: 0.15, shadow: 0.44 },
  shadow: 0.34,
  shadowSoftness: 1.25,
  shadowOffset: 0.65,
  maxShadowHeight: 56,
  dark: { tint: 0.04, tintColor: "#ffffff", borderAlpha: 0.44, outlineAlpha: 0.12 },
} satisfies Optics;

const gliderRestBase = {
  ...gliderBase,
  tintColor: "#ff3c50",
  frostMix: 0.12,
  clearBlur: 0.04,
  clearBlurEdge: 0.28,
  bendDepth: 0.14,
  refraction: 0.72,
  dispersion: 0.1,
  prism: 0,
  zoom: 1,
  saturation: 1.18,
  rimShine: 0.38,
  fresnel: 0.42,
  inner: 0.04,
  reflection: 0.05,
  caustic: 0.18,
  light: 0.46,
  borderWidth: 0.9,
  borderAlpha: 0.36,
  outlineAlpha: 0.04,
  lightSurface: { ...lightRim, rimShine: 0.72, borderAlpha: 0.8, outlineAlpha: 0.11, shadow: 0.23 },
  shadow: 0.08,
  dark: { tint: 0.16, tintColor: "#ff4d62", borderAlpha: 0.24, outlineAlpha: 0.1 },
} satisfies Optics;

export const gliderGlass: Record<"rest" | "glide", Record<GlassPreset, Material>> = {
  rest: {
    balanced: { tint: 0.11, blur: 0.3, optics: gliderRestBase },
    clear: {
      tint: 0.09,
      blur: 0,
      optics: {
        ...gliderRestBase,
        frostMix: 0,
        clearBlur: 0,
        clearBlurEdge: 0.24,
        refraction: 0.92,
        dispersion: 0.16,
        prism: 0,
        zoom: 1,
        rimShine: 0.48,
      },
    },
    frosted: {
      tint: 0.13,
      blur: 1.8,
      optics: {
        ...gliderRestBase,
        frostMix: 0.45,
        refraction: 0.45,
        dispersion: 0.05,
        prism: 0,
        zoom: 1,
        rimShine: 0.28,
      },
    },
  },
  glide: {
    balanced: { tint: 0.025, blur: 0, optics: gliderBase },
    clear: {
      tint: 0.015,
      blur: 0,
      optics: {
        ...gliderBase,
        clearBlur: 0,
        clearBlurEdge: 0.28,
        refraction: 3.05,
        dispersion: 1.7,
        prism: 1,
        zoom: 1.045,
        rimShine: 1,
        fresnel: 1.75,
      },
    },
    frosted: {
      tint: 0.045,
      blur: 1.2,
      optics: {
        ...gliderBase,
        frostMix: 0.24,
        refraction: 1.85,
        dispersion: 0.72,
        prism: 0.52,
        zoom: 1.022,
        rimShine: 0.78,
      },
    },
  },
};
