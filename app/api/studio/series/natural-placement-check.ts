import type { StudioSeriesNaturalPlacement } from '../../../../lib/studio-series-policy.ts';

type Canvas = { width: number; height: number };
type Region = { left: number; top: number; right: number; bottom: number };
type Bounds = StudioSeriesNaturalPlacement['vessel']['bounds'];
type RimPoint = { x: number; y: number; nx: number; ny: number };
type Moments = { weight: number; count: number; x: number; y: number; xx: number; xy: number; yy: number };

const DEGREE = Math.PI / 180;

function axisDistance(first: number, second: number) {
  return Math.abs(Math.atan2(Math.sin(2 * (first - second)), Math.cos(2 * (first - second))) / 2);
}

function principalDirection(moment: Moments, minSamples: number, minSpread: number) {
  if (moment.count < minSamples) return null;
  const meanX = moment.x / moment.weight;
  const meanY = moment.y / moment.weight;
  const xx = moment.xx / moment.weight - meanX * meanX;
  const xy = moment.xy / moment.weight - meanX * meanY;
  const yy = moment.yy / moment.weight - meanY * meanY;
  const spread = Math.hypot(xx - yy, 2 * xy);
  const major = (xx + yy + spread) / 2;
  const minor = Math.max(0, (xx + yy - spread) / 2);
  if (major < minSpread ** 2 || major < 4 * minor) return null;
  return Math.atan2(2 * xy, xx - yy) / 2;
}

function addMoment(moment: Moments, x: number, y: number, weight: number) {
  moment.count++;
  moment.weight += weight;
  moment.x += x * weight;
  moment.y += y * weight;
  moment.xx += x * x * weight;
  moment.xy += x * y * weight;
  moment.yy += y * y * weight;
}

function directionMismatch(source: Buffer, generated: Buffer, canvas: Canvas, region: Region, angle: number) {
  const moment = (): Moments => ({ weight: 0, count: 0, x: 0, y: 0, xx: 0, xy: 0, yy: 0 });
  const full = moment();
  const strong = moment();
  for (let y = region.top; y < region.bottom; y += 2) {
    for (let x = region.left; x < region.right; x += 2) {
      const offset = (y * canvas.width + x) * 4;
      if (source[offset + 3] !== 255 || generated[offset + 3] !== 255) continue;
      const red = generated[offset] - source[offset];
      const green = generated[offset + 1] - source[offset + 1];
      const blue = generated[offset + 2] - source[offset + 2];
      const change = Math.max(red, green, blue) - Math.min(red, green, blue);
      const chroma = Math.max(generated[offset], generated[offset + 1], generated[offset + 2])
        - Math.min(generated[offset], generated[offset + 1], generated[offset + 2]);
      if (change < 12 || chroma < 16 || Math.max(Math.abs(red), Math.abs(green), Math.abs(blue)) < 19) continue;
      const weight = Math.min(change, 38);
      // Plate edges and neutral shadows offer little chromatic evidence. Two
      // strengths must identify the same axis before it can veto the render.
      addMoment(full, x, y, weight);
      if (change >= 20 && chroma >= 24) addMoment(strong, x, y, weight);
    }
  }
  const area = (region.right - region.left) * (region.bottom - region.top);
  const minSamples = Math.max(24, Math.ceil(area / 1800));
  const minSpread = Math.max(10, Math.min(canvas.width, canvas.height) * .035);
  const fullAxis = principalDirection(full, minSamples, minSpread);
  const strongAxis = principalDirection(strong, Math.max(14, Math.ceil(minSamples * .6)), minSpread);
  if (fullAxis === null || strongAxis === null || axisDistance(fullAxis, strongAxis) > 6 * DEGREE) return false;
  const expected = angle * DEGREE;
  // Pixels establish the slope of an elongated subject, without reliably
  // establishing which end is the head of that subject.
  return axisDistance(fullAxis, expected) > 14 * DEGREE && axisDistance(strongAxis, expected) > 14 * DEGREE;
}

function rimSectors(bounds: Bounds, shape: StudioSeriesNaturalPlacement['vessel']['shape'], canvas: Canvas) {
  const rx = bounds.width * canvas.width / 2;
  const ry = bounds.height * canvas.height / 2;
  const cx = bounds.x * canvas.width + rx;
  const cy = bounds.y * canvas.height + ry;
  const sectors = Array.from({ length: shape === 'round' ? 8 : 4 }, (_, sector) =>
    Array.from({ length: 8 }, (_, index): RimPoint => {
      if (shape === 'round') {
        const angle = (sector + (index + .5) / 8) * Math.PI / 4;
        const x = Math.cos(angle), y = Math.sin(angle);
        const normal = Math.hypot(x / rx, y / ry);
        return { x: cx + x * rx, y: cy + y * ry, nx: x / rx / normal, ny: y / ry / normal };
      }
      // Skip corners. The rectangular calibration includes rounded plates.
      const along = ((index + .5) / 8 - .5) * 1.5;
      const side = sector < 2 ? -1 : 1;
      return sector % 2 === 0
        ? { x: cx + along * rx, y: cy + side * ry, nx: 0, ny: side }
        : { x: cx + side * rx, y: cy + along * ry, nx: side, ny: 0 };
    }));
  return { sectors, radius: Math.min(rx, ry) };
}

function rimPixel(pixels: Buffer, canvas: Canvas, point: RimPoint, distance: number, tangent: number) {
  const x = Math.round(point.x + distance * point.nx - tangent * point.ny);
  const y = Math.round(point.y + distance * point.ny + tangent * point.nx);
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null;
  const offset = (y * canvas.width + x) * 4;
  if (pixels[offset + 3] !== 255) return null;
  return pixels.subarray(offset, offset + 3);
}

function rimContrast(pixels: Buffer, canvas: Canvas, point: RimPoint, distance: number, half: number) {
  let contrast = 0;
  for (const tangent of [-2, 0, 2]) {
    const inside = rimPixel(pixels, canvas, point, distance - half, tangent);
    const outside = rimPixel(pixels, canvas, point, distance + half, tangent);
    if (!inside || !outside) return 0;
    contrast += .2126 * (outside[0] - inside[0]) + .7152 * (outside[1] - inside[1]) + .0722 * (outside[2] - inside[2]);
  }
  return contrast / 3;
}

function alignedRimColors(source: Buffer, generated: Buffer, canvas: Canvas, point: RimPoint, from: number, to: number, half: number) {
  for (const side of [-half, half]) {
    const original = rimPixel(source, canvas, point, from + side, 0);
    const edited = rimPixel(generated, canvas, point, to + side, 0);
    if (!original || !edited) return false;
    const red = edited[0] - original[0];
    const green = edited[1] - original[1];
    const blue = edited[2] - original[2];
    if (Math.max(red, green, blue) - Math.min(red, green, blue) > 10
      || Math.max(Math.abs(red), Math.abs(green), Math.abs(blue)) > 29) return false;
  }
  return true;
}

function rimMovement(source: Buffer, generated: Buffer, canvas: Canvas, point: RimPoint, radius: number) {
  const near = Math.max(4, Math.min(22, Math.round(radius * .075)));
  const far = Math.max(10, Math.min(68, Math.round(radius * .26)));
  const minShift = Math.max(4, Math.round(radius * .043));
  const half = Math.max(2, Math.min(5, Math.round(radius * .026)));
  let original = 0;
  let contrast = 0;
  for (let d = -near; d <= near; d++) {
    const candidate = rimContrast(source, canvas, point, d, half);
    if (Math.abs(candidate) > Math.abs(contrast)) {
      original = d;
      contrast = candidate;
    }
  }
  if (Math.abs(contrast) < 8) return null;
  const sign = Math.sign(contrast);
  const minimum = Math.max(6, Math.abs(contrast) * .58);
  for (let d = -Math.floor(minShift / 2); d <= Math.floor(minShift / 2); d++) {
    if (sign * rimContrast(generated, canvas, point, original + d, half) >= minimum
      && alignedRimColors(source, generated, canvas, point, original, original + d, half)) return 0;
  }
  let movement: number | null = null;
  let strongest = minimum;
  for (let shift = -far; shift <= far; shift++) {
    if (Math.abs(shift) < minShift) continue;
    const d = original + shift;
    const candidate = sign * rimContrast(generated, canvas, point, d, half);
    if (candidate <= strongest || sign * rimContrast(source, canvas, point, d, half) >= candidate * .7
      || !alignedRimColors(source, generated, canvas, point, original, d, half)) continue;
    movement = shift;
    strongest = candidate;
  }
  return movement;
}

function vesselChanged(source: Buffer, generated: Buffer, canvas: Canvas, vessel: StudioSeriesNaturalPlacement['vessel']) {
  const { sectors, radius } = rimSectors(vessel.bounds, vessel.shape, canvas);
  if (radius < 20) return false;
  let changedSectors = 0;
  let movedPoints = 0;
  for (const points of sectors) {
    const movements = points.map(point => rimMovement(source, generated, canvas, point, radius));
    const matched = movements.filter(movement => movement !== null).length;
    // Occlusion is unknown evidence. A plate has moved only when several
    // neighboring visible normals independently find its rim somewhere else.
    for (const sign of [-1, 1]) {
      const shifted = movements.filter((movement): movement is number => movement !== null && sign * movement > 0);
      if (shifted.length < Math.max(3, Math.ceil(matched * .65))) continue;
      const sorted = shifted.toSorted((a, b) => a - b);
      const middle = sorted[Math.floor(sorted.length / 2)];
      const coherent = shifted.filter(shift => Math.abs(shift - middle) <= Math.max(4, Math.abs(middle) * .45)).length;
      if (coherent < Math.max(3, Math.ceil(shifted.length * .7))) continue;
      changedSectors++;
      movedPoints += coherent;
      break;
    }
  }
  return changedSectors >= 2 && movedPoints >= 8;
}

export function checkNaturalSeriesPlacement(
  source: Buffer, generated: Buffer, canvas: Canvas, region: Region, placement: StudioSeriesNaturalPlacement,
): 'direction_mismatch' | 'vessel_changed' | null {
  if (vesselChanged(source, generated, canvas, placement.vessel)) return 'vessel_changed';
  if (placement.direction && directionMismatch(source, generated, canvas, region, placement.direction.angle)) return 'direction_mismatch';
  return null;
}
