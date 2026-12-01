import type { StudioSeriesForegroundSurface } from '../../../../lib/studio-series-policy.ts';
import { applyForegroundContactShadow, createForegroundContactMask } from './foreground-contact-shadow.ts';

type Canvas = { width: number; height: number };
type Foreground = Canvas & { pixels: Uint8Array };
type Placement = {
  centerX: number;
  centerY: number;
  angle: number;
  targetSpanPx: number;
};
type Rejection = 'invalid_input' | 'no_subject' | 'unreliable_axis' | 'source_clip' | 'canvas_clip';
type Result = { image: Uint8Array; angleMode: 'axis' } | { rejection: Rejection };

const MAX_PIXELS = 1536 * 1024;
const MIN_ALPHA = 8;
const EDGE_CLEARANCE = 2;

function validRaster(pixels: Uint8Array, { width, height }: Canvas) {
  return Number.isInteger(width) && Number.isInteger(height) && width >= 8 && height >= 8
    && width * height <= MAX_PIXELS && pixels.length === width * height * 4;
}

function principalAxis({ pixels, width, height }: Foreground): { axis: number } | { rejection: Rejection } {
  let weight = 0, sumX = 0, sumY = 0, sumXX = 0, sumXY = 0, sumYY = 0;
  let clear = 0, solid = 0, clipped = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = pixels[(y * width + x) * 4 + 3];
      if (alpha <= 2) clear++;
      if (alpha < MIN_ALPHA) continue;
      if (alpha >= 128) solid++;
      clipped ||= x === 0 || y === 0 || x === width - 1 || y === height - 1;
      weight += alpha;
      sumX += x * alpha;
      sumY += y * alpha;
      sumXX += x * x * alpha;
      sumXY += x * y * alpha;
      sumYY += y * y * alpha;
    }
  }
  if (clear < Math.max(8, width * height * .02) || solid < 8) return { rejection: 'no_subject' };
  if (clipped) return { rejection: 'source_clip' };

  const meanX = sumX / weight, meanY = sumY / weight;
  const xx = sumXX / weight - meanX * meanX;
  const xy = sumXY / weight - meanX * meanY;
  const yy = sumYY / weight - meanY * meanY;
  const spread = Math.hypot(xx - yy, 2 * xy);
  const major = (xx + yy + spread) / 2;
  const minor = Math.max(0, (xx + yy - spread) / 2);
  if (major < 1 || major < 4 * minor) return { rejection: 'unreliable_axis' };
  return { axis: Math.atan2(2 * xy, xx - yy) / 2 };
}

/** Place isolated RGBA food and its local contact shadow. Angles are undirected, clockwise from image right. */
export function placeSeriesForeground(
  master: Uint8Array, canvas: Canvas, foreground: Foreground, placement: Placement, surface?: StudioSeriesForegroundSurface,
): Result {
  const { centerX, centerY, angle, targetSpanPx } = placement;
  if (!validRaster(master, canvas) || !validRaster(foreground.pixels, foreground)
    || ![centerX, centerY, angle, targetSpanPx].every(Number.isFinite)
    || centerX <= 0 || centerY <= 0 || centerX >= canvas.width || centerY >= canvas.height
    || angle < 0 || angle >= 360 || targetSpanPx < 2) {
    return { rejection: 'invalid_input' };
  }

  const measurement = principalAxis(foreground);
  if ('rejection' in measurement) return { rejection: measurement.rejection };
  const { axis } = measurement;
  const alongX = Math.cos(axis), alongY = Math.sin(axis);
  // Doubling the angle identifies both ends of the same axis and chooses the shortest rotation.
  const difference = (angle % 180) * Math.PI / 180 - axis;
  const rotation = Math.atan2(Math.sin(2 * difference), Math.cos(2 * difference)) / 2;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let y = 0; y < foreground.height; y++) {
    for (let x = 0; x < foreground.width; x++) {
      if (foreground.pixels[(y * foreground.width + x) * 4 + 3] < MIN_ALPHA) continue;
      const u = x * alongX + y * alongY, v = y * alongX - x * alongY;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
      const rotatedX = x * cos - y * sin, rotatedY = x * sin + y * cos;
      minX = Math.min(minX, rotatedX);
      maxX = Math.max(maxX, rotatedX);
      minY = Math.min(minY, rotatedY);
      maxY = Math.max(maxY, rotatedY);
    }
  }

  // Include the original pixel footprint when measuring the longitudinal span.
  const pixelSpan = Math.abs(alongX) + Math.abs(alongY);
  const span = maxU - minU + pixelSpan;
  if (span < 2.2 * (maxV - minV + pixelSpan)) return { rejection: 'unreliable_axis' };
  const scale = targetSpanPx / span;
  const midU = (minU + maxU) / 2, midV = (minV + maxV) / 2;
  const anchorX = midU * alongX - midV * alongY, anchorY = midU * alongY + midV * alongX;
  const rotatedAnchorX = anchorX * cos - anchorY * sin, rotatedAnchorY = anchorX * sin + anchorY * cos;
  // Bilinear support extends one source pixel center in each axis. Include supersampling offsets.
  const support = scale * (Math.abs(cos) + Math.abs(sin)) + .5;
  const bounds = {
    left: centerX + scale * (minX - rotatedAnchorX) - support,
    right: centerX + scale * (maxX - rotatedAnchorX) + support,
    top: centerY + scale * (minY - rotatedAnchorY) - support,
    bottom: centerY + scale * (maxY - rotatedAnchorY) + support,
  };
  if (bounds.left < EDGE_CLEARANCE || bounds.top < EDGE_CLEARANCE
    || bounds.right > canvas.width - EDGE_CLEARANCE || bounds.bottom > canvas.height - EDGE_CLEARANCE) {
    return { rejection: 'canvas_clip' };
  }

  const image = new Uint8Array(master);
  const contact = createForegroundContactMask(bounds, canvas, surface);
  const samples = Math.min(4, Math.ceil(.75 / scale));
  const source = foreground.pixels;
  let visible = false;
  for (let y = Math.floor(bounds.top); y < Math.ceil(bounds.bottom); y++) {
    for (let x = Math.floor(bounds.left); x < Math.ceil(bounds.right); x++) {
      let alpha = 0, red = 0, green = 0, blue = 0;
      for (let dy = 0; dy < samples; dy++) {
        for (let dx = 0; dx < samples; dx++) {
          const targetX = x + (dx + .5) / samples - centerX;
          const targetY = y + (dy + .5) / samples - centerY;
          const sourceX = anchorX + (targetX * cos + targetY * sin) / scale;
          const sourceY = anchorY + (targetY * cos - targetX * sin) / scale;
          const x0 = Math.floor(sourceX), y0 = Math.floor(sourceY);
          for (let sy = Math.max(0, y0); sy <= Math.min(y0 + 1, foreground.height - 1); sy++) {
            for (let sx = Math.max(0, x0); sx <= Math.min(x0 + 1, foreground.width - 1); sx++) {
              const offset = (sy * foreground.width + sx) * 4;
              if (source[offset + 3] < MIN_ALPHA) continue;
              const contribution = source[offset + 3] / 255 * (1 - Math.abs(sx - sourceX)) * (1 - Math.abs(sy - sourceY));
              alpha += contribution;
              red += source[offset] * contribution;
              green += source[offset + 1] * contribution;
              blue += source[offset + 2] * contribution;
            }
          }
        }
      }
      if (alpha < samples * samples / 510) continue;
      visible = true;
      contact.coverage[(y - contact.top) * contact.width + x - contact.left] = alpha / (samples * samples);
      const at = (y * canvas.width + x) * 4;
      const uncovered = image[at + 3] / 255 * Math.max(0, samples * samples - alpha);
      const total = alpha + uncovered;
      image[at] = Math.round((red + image[at] * uncovered) / total);
      image[at + 1] = Math.round((green + image[at + 1] * uncovered) / total);
      image[at + 2] = Math.round((blue + image[at + 2] * uncovered) / total);
      image[at + 3] = Math.round(total * 255 / (samples * samples));
    }
  }
  if (!visible) return { rejection: 'no_subject' };
  applyForegroundContactShadow(image, master, canvas, contact, centerX, centerY);
  return { image, angleMode: 'axis' };
}
