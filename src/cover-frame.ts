// Some releases include a thin square matte in the actual image. Inspect
// narrow strips once per cover, never the full-sized bitmap or a playback frame.
const scales = new Map<string, number>();
const samples = 48;

function frameScale(image: HTMLImageElement) {
  const { naturalWidth: width, naturalHeight: height } = image;
  const size = Math.min(width, height);
  if (size < 96) return 1;
  const limit = Math.floor(size * 0.035);
  const depth = limit + 3;
  const canvas = document.createElement("canvas");
  canvas.width = samples;
  canvas.height = 4 * depth;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;

  // Keep native resolution perpendicular to the edge. Transpose the two
  // vertical strips so all four sides can be read in a single small buffer.
  ctx.drawImage(image, 0, 0, width, depth, 0, 0, samples, depth);
  ctx.drawImage(image, 0, height - depth, width, depth, 0, depth, samples, depth);
  ctx.setTransform(0, 1, 1, 0, 0, 2 * depth);
  ctx.drawImage(image, 0, 0, depth, height, 0, 0, depth, samples);
  ctx.drawImage(image, width - depth, 0, depth, height, depth, 0, depth, samples);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  // Sample the actual matte colour, including transparent padding. Allow
  // small compression errors, but require the same colour on every side.
  const ref = 4 * (samples / 2);
  const coverage = (side: number, inset: number) => {
    const row = side * depth + (side % 2 ? depth - 1 - inset : inset);
    let matched = 0;
    for (let x = 0; x < samples; x++) {
      const p = (row * samples + x) * 4;
      if (pixels[ref + 3] < 12 ? pixels[p + 3] < 12 :
        Math.abs(pixels[p + 3] - pixels[ref + 3]) < 12 &&
        Math.abs(pixels[p] - pixels[ref]) < 15 &&
        Math.abs(pixels[p + 1] - pixels[ref + 1]) < 15 &&
        Math.abs(pixels[p + 2] - pixels[ref + 2]) < 15) matched++;
    }
    return matched / samples;
  };
  let thinnest = depth, thickest = 0;
  for (let side = 0; side < 4; side++) {
    if (coverage(side, 0) < 0.94) return 1;
    let inset = 1;
    while (inset <= limit && coverage(side, inset) >= 0.86) inset++;
    // A frame has a distinct inner edge. A plain background, vignette or
    // sparse marks near the margin should not trigger a zoom.
    if (inset > limit || coverage(side, inset + 2) > 0.6) return 1;
    thinnest = Math.min(thinnest, inset);
    thickest = Math.max(thickest, inset);
  }
  if (thickest - thinnest > Math.max(1, size * 0.002)) return 1;
  // Include the transition pixel left by JPEG compression and scaling.
  return size / (size - 2 * (thickest + 1));
}

export function fitCover(image: HTMLImageElement, thumbnail = false) {
  const src = image.currentSrc || image.src;
  let scale = scales.get(src);
  // Lazy list images often have full-size sources. Never decode strips or
  // populate the cache from them. A previously inspected sleeve is free.
  if (thumbnail && scale === undefined) {
    if (image.style.scale) image.style.scale = "";
    return;
  }
  if (scale === undefined) {
    try {
      scale = frameScale(image);
    } catch {
      // Leave a blocked canvas uncached so another copy can be inspected.
    }
    if (scale === undefined) {
      image.style.scale = "";
      return;
    }
    if (src && src.length < 4096) {
      if (scales.size >= 256) scales.delete(scales.keys().next().value!);
      scales.set(src, scale);
    }
  }
  const value = scale === 1 ? "" : String(scale);
  if (image.style.scale !== value) image.style.scale = value;
}
