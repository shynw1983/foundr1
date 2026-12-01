import sharp from 'sharp';
import type { StudioSeriesNaturalPlacement } from '../../../../lib/studio-series-policy.ts';

type Canvas = { width: number; height: number };
type Region = { left: number; top: number; right: number; bottom: number };

function guideGeometry(canvas: Canvas, region: Region, { vessel, direction }: StudioSeriesNaturalPlacement) {
  if (!direction) return null;
  const { width, height } = canvas;
  const { bounds, shape } = vessel;
  const centerX = (bounds.x + bounds.width / 2) * width;
  const centerY = (bounds.y + bounds.height / 2) * height;
  const radians = direction.angle * Math.PI / 180;
  const dx = Math.cos(radians), dy = Math.sin(radians);
  const stroke = Math.max(2, Math.round(Math.min(width, height) / 256));
  const alongWidth = Math.abs(dx) / (bounds.width * width / 2);
  const alongHeight = Math.abs(dy) / (bounds.height * height / 2);
  const rim = 1 / (shape === 'round' ? Math.hypot(alongWidth, alongHeight) : Math.max(alongWidth, alongHeight));
  const room = Math.min(
    Math.min(centerX - region.left, region.right - centerX) / Math.max(Math.abs(dx), 1e-9),
    Math.min(centerY - region.top, region.bottom - centerY) / Math.max(Math.abs(dy), 1e-9),
  );
  const halfLength = Math.min(rim * .84, room - stroke);
  return halfLength < 1 ? null : { centerX, centerY, dx, dy, stroke, halfLength };
}

/** Supply a disposable annotation separately from the untouched master and the food reference. */
export async function createNaturalSeriesMarkup(canvas: Canvas, region: Region, placement: StudioSeriesNaturalPlacement): Promise<Buffer> {
  const { width, height } = canvas;
  const guide = guideGeometry(canvas, region, placement);
  if (!guide) return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();

  const { centerX, centerY, dx, dy, stroke, halfLength } = guide;
  const tipX = centerX + dx * halfLength, tipY = centerY + dy * halfLength;
  const headLength = Math.min(stroke * 4, halfLength * .35);
  const baseX = tipX - dx * headLength, baseY = tipY - dy * headLength;
  const wing = headLength * .55;
  const arrow = placement.direction?.directed
    ? `<path d="M ${baseX - dy * wing} ${baseY + dx * wing} L ${tipX} ${tipY} L ${baseX + dy * wing} ${baseY - dx * wing}"/>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <clipPath id="edit"><rect x="${region.left}" y="${region.top}" width="${region.right - region.left}" height="${region.bottom - region.top}"/></clipPath>
    <g clip-path="url(#edit)" stroke="#ff00c8" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M ${centerX - dx * halfLength} ${centerY - dy * halfLength} L ${tipX} ${tipY}"/>${arrow}
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).ensureAlpha().png().toBuffer();
}

function guideColor(pixels: Buffer, index: number) {
  if (index < 0) return false;
  const red = pixels[index], green = pixels[index + 1], blue = pixels[index + 2];
  return pixels[index + 3] >= 180 && red >= 215 && green <= 65 && blue >= 145 && blue <= 238
    && red - green >= 145 && blue - green >= 105;
}

/** Look for a new, thin magenta run aligned with the guide, allowing limited redraw or gaps. */
export function showsNaturalSeriesMarkup(source: Buffer, generated: Buffer, canvas: Canvas, region: Region, placement: StudioSeriesNaturalPlacement) {
  const guide = guideGeometry(canvas, region, placement);
  if (!guide || generated.length !== canvas.width * canvas.height * 4 || source.length !== generated.length) return false;
  const { centerX, centerY, dx, dy, stroke, halfLength } = guide;
  const sampleStep = 2;
  const minimumMatches = Math.ceil(Math.max(16, Math.min(52, halfLength * .44)) / sampleStep);
  const bankDistance = stroke * 2 + 2;

  function pixelIndex(along: number, across: number) {
    const x = Math.floor(centerX + dx * along - dy * across);
    const y = Math.floor(centerY + dy * along + dx * across);
    if (x < region.left || x >= region.right || y < region.top || y >= region.bottom) return -1;
    return (y * canvas.width + x) * 4;
  }

  for (let offset = -stroke; offset <= stroke; offset++) {
    let matches = 0, gaps = 0, gapRun = 0;
    for (let along = -halfLength; along <= halfLength; along += sampleStep) {
      const index = pixelIndex(along, offset);
      // Saturated food or decor can have the guide hue, but normally occupies a wider patch.
      const thinMatch = index >= 0 && guideColor(generated, index) && !guideColor(source, index)
        && !guideColor(generated, pixelIndex(along, offset - bankDistance))
        && !guideColor(generated, pixelIndex(along, offset + bankDistance));
      if (thinMatch) {
        matches++;
        gapRun = 0;
        if (matches >= minimumMatches && gaps <= matches * .25) return true;
      } else if (matches > 0) {
        gaps++;
        if (++gapRun > 2) matches = gaps = gapRun = 0;
      }
    }
  }
  return false;
}
