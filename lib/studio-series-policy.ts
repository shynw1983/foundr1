import { validAiQuality, type AiQuality } from './studio-ai-policy.ts';

export const STUDIO_SERIES_REVISION = 'series-v1';
export const STUDIO_SERIES_REFERENCE_REVISION = 'series-reference-v1';
export const STUDIO_SERIES_DRAFT_REASONS = ['edit_boundary', 'opacity_loss', 'rectangular_patch', 'no_subject',
  'direction_mismatch', 'vessel_changed', 'guide_visible'] as const;
export type StudioSeriesDraftReason = typeof STUDIO_SERIES_DRAFT_REASONS[number];
export function validStudioSeriesDraftReason(value: unknown): value is StudioSeriesDraftReason {
  return STUDIO_SERIES_DRAFT_REASONS.some(reason => value === reason);
}
export const STUDIO_SERIES_MAX_REFERENCE_BYTES = 900_000;
export const STUDIO_SERIES_MAX_REFERENCE_EDGE = 1024;
export const STUDIO_SERIES_MAX_COMBINED_IMAGE_BYTES = 2_900_000;
export const STUDIO_SERIES_MAX_DESCRIPTION = 800;
export const STUDIO_SERIES_MODELS = {
  precise: 'gpt-image-2.6-sunburst',
  fast: 'gpt-image-2.6-flare',
  seedream: 'seedream-5.5',
} as const;
export const STUDIO_SERIES_SIZES = {
  '1280x1024': { width: 1280, height: 1024 },
  '1024x1024': { width: 1024, height: 1024 },
  '1024x1280': { width: 1024, height: 1280 },
  '1536x1024': { width: 1536, height: 1024 },
  '1024x1536': { width: 1024, height: 1536 },
} as const;

export type StudioSeriesModel = typeof STUDIO_SERIES_MODELS[keyof typeof STUDIO_SERIES_MODELS];
export type StudioSeriesQuality = AiQuality | 'default';
export type StudioSeriesSize = keyof typeof STUDIO_SERIES_SIZES;
export type StudioSeriesOperation = 'master' | 'variant';
export type StudioSeriesRegion = { x: number; y: number; width: number; height: number };
export type StudioSeriesForegroundSurface = {
  radiusX: number;
  radiusY: number;
  shape: 'round' | 'rectangular';
};
export type StudioSeriesForegroundPlacement = {
  centerX: number;
  centerY: number;
  angle: number;
  targetSpanPx: number;
  surface?: StudioSeriesForegroundSurface;
};
export type StudioSeriesNaturalPlacement = {
  vessel: { shape: 'round' | 'rectangular'; bounds: StudioSeriesRegion };
  direction?: { angle: number; directed: boolean };
};
export type StudioSeriesOptions = {
  version: 1;
  model: StudioSeriesModel;
  size: StudioSeriesSize;
  quality: StudioSeriesQuality;
  description: string;
} & ({ operation: 'master' } | {
  operation: 'variant';
  region: StudioSeriesRegion;
  foregroundPlacement?: StudioSeriesForegroundPlacement;
  naturalPlacement?: StudioSeriesNaturalPlacement;
});

/** Quantize once so the preview, provider mask and pixel lock use identical boundaries. */
export function studioSeriesPixelRegion(value: unknown, size: StudioSeriesSize) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const region = value as Record<string, unknown>;
  if (Object.keys(region).length !== 4) return null;
  const { x, y, width, height } = region;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null;
  if (![x, y, width, height].every(v => Number.isFinite(v) && v >= 0 && v <= 1)
    || x + width > 1 + 1e-9 || y + height > 1 + 1e-9) return null;

  const canvas = STUDIO_SERIES_SIZES[size];
  const left = Math.round(x * canvas.width);
  const top = Math.round(y * canvas.height);
  const right = Math.round((x + width) * canvas.width);
  const bottom = Math.round((y + height) * canvas.height);
  const pixelWidth = right - left;
  const pixelHeight = bottom - top;
  if (pixelWidth < 8 || pixelHeight < 8 || pixelWidth * pixelHeight > canvas.width * canvas.height * 0.9) return null;
  return { left, top, right, bottom };
}

export function validStudioSeriesRegion(value: unknown, size: StudioSeriesSize): value is StudioSeriesRegion {
  return studioSeriesPixelRegion(value, size) !== null;
}

export function validStudioSeriesModel(value: unknown): value is StudioSeriesModel {
  return value === STUDIO_SERIES_MODELS.precise || value === STUDIO_SERIES_MODELS.fast || value === STUDIO_SERIES_MODELS.seedream;
}

export function validStudioSeriesQuality(model: StudioSeriesModel, value: unknown): value is StudioSeriesQuality {
  return model === STUDIO_SERIES_MODELS.seedream ? value === 'default' : validAiQuality(value);
}

function validForegroundPlacement(value: unknown, region: NonNullable<ReturnType<typeof studioSeriesPixelRegion>>, size: StudioSeriesSize) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { centerX, centerY, angle, targetSpanPx, surface } = value as Partial<StudioSeriesForegroundPlacement>;
  if (Object.keys(value).length !== (surface === undefined ? 4 : 5)
    || typeof centerX !== 'number' || !(centerX > region.left && centerX < region.right)
    || typeof centerY !== 'number' || !(centerY > region.top && centerY < region.bottom)
    || typeof angle !== 'number' || !(angle >= 0 && angle < 360)
    || typeof targetSpanPx !== 'number' || !(targetSpanPx >= 2
      && targetSpanPx <= Math.hypot(region.right - region.left, region.bottom - region.top))) return false;
  if (surface === undefined) return true;
  if (!surface || typeof surface !== 'object' || Array.isArray(surface) || Object.keys(surface).length !== 3) return false;
  const { radiusX, radiusY, shape } = surface;
  const { width, height } = STUDIO_SERIES_SIZES[size];
  return (shape === 'round' || shape === 'rectangular')
    && typeof radiusX === 'number' && radiusX >= 4 && radiusX <= Math.min(centerX, width - centerX) + 1e-6
    && typeof radiusY === 'number' && radiusY >= 4 && radiusY <= Math.min(centerY, height - centerY) + 1e-6;
}

function validNaturalPlacement(value: unknown, region: NonNullable<ReturnType<typeof studioSeriesPixelRegion>>, size: StudioSeriesSize) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { vessel, direction } = value as Partial<StudioSeriesNaturalPlacement>;
  if (Object.keys(value).length !== (direction === undefined ? 1 : 2)
    || !vessel || typeof vessel !== 'object' || Array.isArray(vessel) || Object.keys(vessel).length !== 2
    || (vessel.shape !== 'round' && vessel.shape !== 'rectangular')) return false;
  const { bounds } = vessel;
  if (!bounds || typeof bounds !== 'object' || Array.isArray(bounds) || Object.keys(bounds).length !== 4) return false;
  const { x, y, width, height } = bounds;
  const canvas = STUDIO_SERIES_SIZES[size];
  if (![x, y, width, height].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
    || width * canvas.width < 8 || height * canvas.height < 8 || x + width > 1 + 1e-9 || y + height > 1 + 1e-9) return false;
  if (direction === undefined) return true;
  const centerX = (x + width / 2) * canvas.width;
  const centerY = (y + height / 2) * canvas.height;
  const inset = Math.max(2, Math.round(Math.min(canvas.width, canvas.height) / 256)) + 1;
  return direction !== null && typeof direction === 'object' && !Array.isArray(direction)
    && Object.keys(direction).length === 2 && typeof direction.angle === 'number'
    && direction.angle >= 0 && direction.angle < 360 && typeof direction.directed === 'boolean'
    && centerX >= region.left + inset && centerX <= region.right - inset
    && centerY >= region.top + inset && centerY <= region.bottom - inset;
}

export function validStudioSeriesOptions(value: unknown): value is StudioSeriesOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { version, operation, model, size, quality, description, region, foregroundPlacement, naturalPlacement, ...extra } = value as Record<string, unknown>;
  if (Object.keys(extra).length > 0 || version !== 1
    || !validStudioSeriesModel(model) || !validStudioSeriesQuality(model, quality)
    || typeof size !== 'string' || !Object.hasOwn(STUDIO_SERIES_SIZES, size)
    || typeof description !== 'string' || !description.trim() || description.length > STUDIO_SERIES_MAX_DESCRIPTION
    || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(description)) return false;

  if (operation === 'master') return region === undefined && foregroundPlacement === undefined && naturalPlacement === undefined;
  const pixels = studioSeriesPixelRegion(region, size as StudioSeriesSize);
  return operation === 'variant' && pixels !== null
    && (foregroundPlacement === undefined || (naturalPlacement === undefined
      && model !== STUDIO_SERIES_MODELS.seedream && validForegroundPlacement(foregroundPlacement, pixels, size as StudioSeriesSize)))
    && (naturalPlacement === undefined || validNaturalPlacement(naturalPlacement, pixels, size as StudioSeriesSize));
}
