/** Scales (never enlarges) a size so that its longer side is at most `maxSide`. */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Maps a rectangle dragged on the displayed screenshot to source-pixel coordinates,
 * clamped to the image. Returns null for selections too small to be intentional.
 */
export function selectionToSource(
  sel: Rect,
  display: { w: number; h: number },
  natural: { w: number; h: number },
  minSide = 8,
): Rect | null {
  const sx = natural.w / display.w;
  const sy = natural.h / display.h;
  const x0 = Math.max(0, Math.min(natural.w, Math.min(sel.x, sel.x + sel.w) * sx));
  const y0 = Math.max(0, Math.min(natural.h, Math.min(sel.y, sel.y + sel.h) * sy));
  const x1 = Math.max(0, Math.min(natural.w, Math.max(sel.x, sel.x + sel.w) * sx));
  const y1 = Math.max(0, Math.min(natural.h, Math.max(sel.y, sel.y + sel.h) * sy));
  const rect = { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
  return rect.w < minSide || rect.h < minSide ? null : rect;
}

/** Crops a Data URL image to `rect` (source pixels) and re-encodes it within `maxSide`. */
export async function cropDataUrl(dataUrl: string, rect: Rect | null, maxSide = 1536): Promise<string> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const src = rect ?? { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
  const { width, height } = fitWithin(src.w, src.h, maxSide);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.drawImage(img, src.x, src.y, src.w, src.h, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", 0.9);
}

/**
 * Reads an image file and returns a Base64 Data URL whose longer side is at most
 * `maxSide` px (1280 by default, within the 1280-1536 px range vision encoders expect).
 * Data URLs are used instead of `file://` so the same payload works for local
 * llama-server, GenieX and remote hosts.
 */
export async function imageToDataUrl(file: File, maxSide = 1280): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, maxSide);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    // JPEG has no alpha channel: flatten transparent PNGs onto white.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.88);
  } finally {
    bitmap.close();
  }
}
