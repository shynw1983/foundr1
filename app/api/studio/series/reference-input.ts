import sharp from 'sharp';
import { STUDIO_SERIES_MAX_REFERENCE_EDGE } from '../../../../lib/studio-series-policy.ts';

export async function openSeriesFoodReference(bytes: Buffer) {
  const image = sharp(bytes, { limitInputPixels: STUDIO_SERIES_MAX_REFERENCE_EDGE ** 2, failOn: 'warning' });
  const { format, width, height, pages, orientation } = await image.metadata();
  if (format !== 'jpeg' || !width || !height || Math.max(width, height) > STUDIO_SERIES_MAX_REFERENCE_EDGE
    || (pages ?? 1) !== 1 || (orientation ?? 1) !== 1) throw new Error('invalid_image');
  return image;
}
