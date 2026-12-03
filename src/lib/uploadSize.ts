/**
 * Size of the photo sent for scanning. Limits the short side (for an upright
 * receipt its width, which decides how readable small print is) rather than
 * the longest side, so long receipts stay legible. The pixel cap keeps the
 * JPEG clearly below 4 MB (Vercel rejects requests above about 4.5 MB).
 * A normal 3:4 photo becomes 1200 x 1600. Never enlarges.
 */
const MAX_SHORT_SIDE = 1200;
const MAX_PIXELS = 4_000_000;

export function uploadSize(width: number, height: number) {
  const scale = Math.min(1, MAX_SHORT_SIDE / Math.min(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
