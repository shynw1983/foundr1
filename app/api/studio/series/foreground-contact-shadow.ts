import type { StudioSeriesForegroundSurface } from '../../../../lib/studio-series-policy.ts';

type Canvas = { width: number; height: number };
type Bounds = { left: number; top: number; right: number; bottom: number };
type Shadow = { radius: number; dx: number; dy: number; opacity: number };

export function createForegroundContactMask(bounds: Bounds, canvas: Canvas, surface?: StudioSeriesForegroundSurface) {
  const plate = surface && surface.radiusX > 0 && Number.isFinite(surface.radiusX)
    && surface.radiusY > 0 && Number.isFinite(surface.radiusY)
    && (surface.shape === 'round' || surface.shape === 'rectangular') ? surface : undefined;
  const scale = Math.min(canvas.width, canvas.height) / 1024;
  const near: Shadow = plate
    ? { radius: Math.max(1, Math.round(3 * scale)), dx: Math.round(1.5 * scale), dy: Math.max(1, Math.round(3 * scale)), opacity: .22 }
    : { radius: Math.max(1, Math.round(2 * scale)), dx: 0, dy: Math.max(1, Math.round(1.5 * scale)), opacity: .12 };
  const far: Shadow | undefined = plate && {
    radius: Math.max(near.radius + 1, Math.round(8 * scale)),
    dx: Math.round(3 * scale), dy: Math.max(2, Math.round(7 * scale)), opacity: .11,
  };
  const reach = far ?? near;
  const halo = 2 * reach.radius + Math.max(reach.dx, reach.dy);
  const left = Math.max(0, Math.floor(bounds.left) - halo), top = Math.max(0, Math.floor(bounds.top) - halo);
  const width = Math.min(canvas.width, Math.ceil(bounds.right) + halo) - left;
  const height = Math.min(canvas.height, Math.ceil(bounds.bottom) + halo) - top;
  return { left, top, width, height, near, far, plate, coverage: new Float32Array(width * height) };
}

type ContactMask = ReturnType<typeof createForegroundContactMask>;

function blurLines(input: Float32Array, output: Float32Array, length: number, lines: number, step: number, stride: number, radius: number) {
  const denominator = 2 * radius + 1;
  for (let line = 0; line < lines; line++) {
    const start = line * stride;
    let sum = 0;
    for (let p = 0; p <= radius && p < length; p++) sum += input[start + p * step];
    for (let p = 0; p < length; p++) {
      output[start + p * step] = Math.max(0, sum / denominator);
      if (p + radius + 1 < length) sum += input[start + (p + radius + 1) * step];
      if (p >= radius) sum -= input[start + (p - radius) * step];
    }
  }
}

function blurCoverage(mask: ContactMask, radius: number, scratch: Float32Array) {
  const { coverage, width, height } = mask;
  const result = new Float32Array(coverage.length);
  // Two separable box passes form a bounded soft kernel in linear time.
  blurLines(coverage, scratch, width, height, 1, width, radius);
  blurLines(scratch, result, height, width, width, 1, radius);
  blurLines(result, scratch, width, height, 1, width, radius);
  blurLines(scratch, result, height, width, width, 1, radius);
  return result;
}

function shadowAt(data: Float32Array, width: number, x: number, y: number, shadow: Shadow) {
  return x >= shadow.dx && y >= shadow.dy ? data[(y - shadow.dy) * width + x - shadow.dx] * shadow.opacity : 0;
}

export function applyForegroundContactShadow(
  image: Uint8Array, master: Uint8Array, canvas: Canvas, mask: ContactMask, centerX: number, centerY: number,
) {
  const { left, top, width, height, coverage, near, far, plate } = mask;
  const scratch = new Float32Array(coverage.length);
  const contact = blurCoverage(mask, near.radius, scratch);
  const cast = far ? blurCoverage(mask, far.radius, scratch) : undefined;
  const edgeFade = Math.max(2, far?.radius ?? near.radius);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const subject = coverage[y * width + x];
      if (subject >= 1 - 1e-6) continue;
      const nearStrength = shadowAt(contact, width, x, y, near);
      const farStrength = cast && far ? shadowAt(cast, width, x, y, far) : 0;
      if (Math.max(nearStrength, farStrength) < 1 / 510) continue;
      const px = x + left, py = y + top;
      let strength = nearStrength;
      if (plate) {
        const rx = Math.abs((px + .5 - centerX) / plate.radiusX), ry = Math.abs((py + .5 - centerY) / plate.radiusY);
        const distance = plate.shape === 'round' ? Math.hypot(rx, ry) : Math.max(rx, ry);
        const transition = Math.max(0, Math.min(1, (distance - .86) / .28));
        const blend = transition * transition * (3 - 2 * transition);
        strength = nearStrength * (1 - blend) + farStrength * blend;
      }
      const clearance = Math.min(px, py, canvas.width - 1 - px, canvas.height - 1 - py);
      const at = (py * canvas.width + px) * 4;
      if (!image[at + 3] || !master[at + 3]) continue;
      // Only the master contribution is darkened. Opaque food and output alpha stay untouched.
      const darkening = strength * Math.min(1, clearance / edgeFade) * (1 - subject) * master[at + 3] / image[at + 3];
      for (let channel = 0; channel < 3; channel++) {
        image[at + channel] = Math.max(0, Math.round(image[at + channel] - master[at + channel] * darkening));
      }
    }
  }
}
