type Canvas = { width: number; height: number };
type Region = { left: number; top: number; right: number; bottom: number };
type ColorShift = [number, number, number];

const MAX_PIXELS = 1536 * 1024;
const CORE_CHANGE = 23;
const PALE_CORE_CHANGE = 14;
const SOFT_CHANGE = 7;
const MAX_COLOR_SHIFT = 12;
const CORE_EDGE_GUARD = 2;

/** Estimate only small, common exposure or JPEG shifts just outside the edit window. */
function colorShift(source: Buffer, generated: Buffer, canvas: Canvas, region: Region): ColorShift {
  const samples: [number[], number[], number[]] = [[], [], []];
  let considered = 0;

  function sample(x: number, y: number) {
    if (x < 0 || x >= canvas.width || y < 0 || y >= canvas.height) return;
    const index = (y * canvas.width + x) * 4;
    if (source[index + 3] !== 255 || generated[index + 3] !== 255) return;
    considered++;
    const red = generated[index] - source[index];
    const green = generated[index + 1] - source[index + 1];
    const blue = generated[index + 2] - source[index + 2];
    if (Math.max(Math.abs(red), Math.abs(green), Math.abs(blue)) > MAX_COLOR_SHIFT) return;
    samples[0].push(red);
    samples[1].push(green);
    samples[2].push(blue);
  }

  for (let x = region.left; x < region.right; x++) {
    sample(x, region.top - 1);
    sample(x, region.bottom);
  }
  for (let y = region.top; y < region.bottom; y++) {
    sample(region.left - 1, y);
    sample(region.right, y);
  }

  if (samples[0].length < Math.max(12, considered / 2)) return [0, 0, 0];
  return samples.map(values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]) as ColorShift;
}

function changedBy(source: Buffer, generated: Buffer, offset: number, shift: ColorShift) {
  const sourceAlpha = source[offset + 3];
  const generatedAlpha = generated[offset + 3];
  let difference = Math.abs(sourceAlpha - generatedAlpha);
  for (let channel = 0; channel < 3; channel++) {
    const original = source[offset + channel] * sourceAlpha;
    const edited = Math.max(0, Math.min(255, generated[offset + channel] - shift[channel])) * generatedAlpha;
    difference = Math.max(difference, Math.abs(edited - original) / 255);
  }
  return Math.round(difference);
}

function looksPasted(changes: Uint8Array, width: number, height: number, box: Region, count: number, coreChange: number) {
  const spanX = box.right - box.left;
  const spanY = box.bottom - box.top;
  if (spanX < 10 || spanY < 10 || count < spanX * spanY * 0.78
    || box.left < 2 || box.top < 2 || box.right > width - 2 || box.bottom > height - 2) return false;

  const topLeft = box.top * width + box.left;
  const topRight = topLeft + spanX - 1;
  const bottomLeft = topLeft + (spanY - 1) * width;
  const bottomRight = bottomLeft + spanX - 1;

  function sharpEdge(at: number, outward: number) {
    const inside = changes[at];
    const outside = changes[at + outward];
    return inside >= coreChange && (outside <= SOFT_CHANGE
      || (outside < coreChange && inside - outside >= coreChange && changes[at + 2 * outward] <= SOFT_CHANGE));
  }
  if (!sharpEdge(topLeft, -1) || !sharpEdge(topLeft, -width)
    || !sharpEdge(topRight, 1) || !sharpEdge(topRight, -width)
    || !sharpEdge(bottomLeft, -1) || !sharpEdge(bottomLeft, width)
    || !sharpEdge(bottomRight, 1) || !sharpEdge(bottomRight, width)) return false;

  let top = 0, bottom = 0, left = 0, right = 0;
  for (let x = 0; x < spanX; x++) {
    if (sharpEdge(topLeft + x, -width)) top++;
    if (sharpEdge(bottomLeft + x, width)) bottom++;
  }
  for (let y = 0; y < spanY; y++) {
    if (sharpEdge(topLeft + y * width, -1)) left++;
    if (sharpEdge(topRight + y * width, 1)) right++;
  }
  return Math.min(top, bottom) >= spanX * 0.9 && Math.min(left, right) >= spanY * 0.9;
}

type Rejection = 'invalid_frame' | 'edit_boundary' | 'opacity_loss' | 'rectangular_patch' | 'no_subject';
type CompositeResult = { image: Buffer } | { rejection: Rejection };

/** Detect an opaque black fill that follows the selection border on a light master. */
export function hasBlackSeriesPatch(source: Buffer, generated: Buffer, { width }: Canvas, region: Region) {
  const { left, top, right, bottom } = region;
  const inset = Math.min(4, Math.floor(Math.min(right - left, bottom - top) / 8));
  function turnedBlack(x: number, y: number) {
    const at = (y * width + x) * 4;
    return source[at + 3] === 255 && generated[at + 3] >= 248
      && Math.min(source[at], source[at + 1], source[at + 2]) >= 105
      && Math.max(generated[at], generated[at + 1], generated[at + 2]) <= 25;
  }
  function coverage(horizontal: boolean, fixed: number) {
    const start = horizontal ? left + inset : top + inset;
    const end = horizontal ? right - inset : bottom - inset;
    let black = 0;
    for (let sample = 0; sample < 48; sample++) {
      const variable = Math.floor(start + (end - start) * (sample + .5) / 48);
      if (horizontal ? turnedBlack(variable, fixed) : turnedBlack(fixed, variable)) black++;
    }
    return black >= 40;
  }
  return coverage(true, top + inset) && coverage(true, bottom - 1 - inset)
    && (coverage(false, left + inset) || coverage(false, right - 1 - inset));
}

function findCore(
  changes: Uint8Array, width: number, height: number, coreChange: number,
  opacityLost: (x: number, y: number) => boolean, paleSupport?: Uint8Array,
): { marks: Uint8Array; queue: Int32Array; count: number } | { rejection: Rejection } {
  const area = changes.length;
  // Marks: 0 unseen, 1 visited core too small to use, 2 accepted core, 3+ nearby soft changes.
  const marks = new Uint8Array(area);
  const queue = new Int32Array(area);
  const minCoreSize = Math.max(paleSupport ? 20 : 6, Math.min(24, Math.ceil(area / 25_000)));
  const isCore = (index: number) => changes[index] >= coreChange && (!paleSupport || paleSupport[index] !== 0);
  for (let start = 0; start < area; start++) {
    if (marks[start] || !isCore(start)) continue;
    let count = 1;
    let touchesEdge = false;
    let losesOpacity = false;
    const box = { left: width, top: height, right: 0, bottom: 0 };
    queue[0] = start;
    marks[start] = 1;
    for (let cursor = 0; cursor < count; cursor++) {
      const index = queue[cursor];
      const x = index % width;
      const y = Math.floor(index / width);
      box.left = Math.min(box.left, x);
      box.top = Math.min(box.top, y);
      box.right = Math.max(box.right, x + 1);
      box.bottom = Math.max(box.bottom, y + 1);
      touchesEdge ||= Math.min(x, y, width - 1 - x, height - 1 - y) <= CORE_EDGE_GUARD;
      losesOpacity ||= opacityLost(x, y);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
          const neighbor = yy * width + xx;
          if (marks[neighbor] || !isCore(neighbor)) continue;
          marks[neighbor] = 1;
          queue[count++] = neighbor;
        }
      }
    }
    if (count < minCoreSize) continue;
    if (touchesEdge) return { rejection: 'edit_boundary' };
    if (losesOpacity) return { rejection: 'opacity_loss' };
    if (looksPasted(changes, width, height, box, count, coreChange)) return { rejection: 'rectangular_patch' };
    for (let cursor = 0; cursor < count; cursor++) marks[queue[cursor]] = 2;
  }

  let count = 0;
  for (let index = 0; index < area; index++) {
    if (marks[index] === 2) queue[count++] = index;
  }
  return { marks, queue, count };
}

/**
 * Blend only supported local changes. The edit window is a hard safety limit.
 * A fallback lets a localized ivory subject seed the blend without treating
 * a faint neutral shadow or small exposure changes as new food.
 */
export function composeSeriesReference(source: Buffer, generated: Buffer, canvas: Canvas, region: Region): CompositeResult {
  const pixels = canvas.width * canvas.height;
  const { left, top, right, bottom } = region;
  const width = right - left;
  const height = bottom - top;
  if (![canvas.width, canvas.height, left, top, right, bottom].every(Number.isInteger)
    || width < 8 || height < 8 || left < 0 || top < 0 || right > canvas.width || bottom > canvas.height
    || pixels > MAX_PIXELS || source.length !== pixels * 4 || generated.length !== source.length) return { rejection: 'invalid_frame' };

  const area = width * height;
  const shift = colorShift(source, generated, canvas, region);
  const changes = new Uint8Array(area);
  const offset = (x: number, y: number) => ((top + y) * canvas.width + left + x) * 4;
  const opacityLost = (x: number, y: number) => {
    const alpha = offset(x, y) + 3;
    return source[alpha] - generated[alpha] >= CORE_CHANGE;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) changes[y * width + x] = changedBy(source, generated, offset(x, y), shift);
  }

  let coreChange = CORE_CHANGE;
  let core = findCore(changes, width, height, coreChange, opacityLost);
  if ('rejection' in core) return { rejection: core.rejection };
  if (!core.count) {
    const paleSupport = new Uint8Array(area);
    for (let index = 0; index < area; index++) {
      if (changes[index] < PALE_CORE_CHANGE) continue;
      const at = offset(index % width, Math.floor(index / width));
      if (source[at + 3] !== 255 || generated[at + 3] !== 255) continue;
      const red = generated[at] - source[at] - shift[0];
      const green = generated[at + 1] - source[at + 1] - shift[1];
      const blue = generated[at + 2] - source[at + 2] - shift[2];
      if (Math.max(red, green, blue) - Math.min(red, green, blue) >= 6) paleSupport[index] = 1;
    }
    coreChange = PALE_CORE_CHANGE;
    core = findCore(changes, width, height, coreChange, opacityLost, paleSupport);
    if ('rejection' in core) return { rejection: core.rejection };
  }
  let { count } = core;
  const { marks, queue } = core;
  if (!count) return { rejection: 'no_subject' };

  // Grow through nearby low-contrast pixels only, to retain contact shadows without tinting the plate.
  const radius = Math.max(3, Math.min(16, Math.round(Math.min(width, height) * 0.045)));
  for (let cursor = 0; cursor < count; cursor++) {
    const index = queue[cursor];
    if (marks[index] >= 2 + radius) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    for (let yy = Math.max(1, y - 1); yy <= Math.min(height - 2, y + 1); yy++) {
      for (let xx = Math.max(1, x - 1); xx <= Math.min(width - 2, x + 1); xx++) {
        const neighbor = yy * width + xx;
        if (marks[neighbor] >= 2 || changes[neighbor] <= SOFT_CHANGE) continue;
        marks[neighbor] = marks[index] + 1;
        queue[count++] = neighbor;
      }
    }
  }

  const output = Buffer.from(source);
  for (let cursor = 0; cursor < count; cursor++) {
    const index = queue[cursor];
    const at = offset(index % width, Math.floor(index / width));
    const strength = Math.min(1, (changes[index] - SOFT_CHANGE) / (coreChange - SOFT_CHANGE));
    const support = Math.min(1, (radius + 3 - marks[index]) / 3);
    const amount = strength * strength * (3 - 2 * strength) * support;
    const originalAlpha = source[at + 3] * (1 - amount);
    const editedAlpha = generated[at + 3] * amount;
    const alpha = originalAlpha + editedAlpha;
    if (alpha > 0) {
      for (let channel = 0; channel < 3; channel++) {
        const edited = Math.max(0, Math.min(255, generated[at + channel] - shift[channel]));
        output[at + channel] = Math.round((source[at + channel] * originalAlpha + edited * editedAlpha) / alpha);
      }
    }
    output[at + 3] = Math.round(alpha);
  }
  return { image: output };
}
