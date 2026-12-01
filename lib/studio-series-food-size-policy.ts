export const STUDIO_SERIES_FOOD_SIZE_MODEL = 'gpt-5.4-mini';
export const STUDIO_SERIES_FOOD_SIZE_MAX_OUTPUT_TOKENS = 160;

export type StudioSeriesFoodSizeEstimate = { sizeKind: 'length' | 'diameter' } & (
  | { basis: 'reference' | 'visual'; minCm: number; maxCm: number }
  | { basis: 'unknown'; minCm: null; maxCm: null }
);

export function validStudioSeriesFoodSizeEstimate(value: unknown): value is StudioSeriesFoodSizeEstimate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { basis, minCm, maxCm, sizeKind, ...extra } = value as Record<string, unknown>;
  if (Object.keys(extra).length || (sizeKind !== 'length' && sizeKind !== 'diameter')) return false;
  if (basis === 'unknown') return minCm === null && maxCm === null;
  return (basis === 'reference' || basis === 'visual')
    && typeof minCm === 'number' && typeof maxCm === 'number'
    && Number.isFinite(minCm) && Number.isFinite(maxCm) && minCm >= .01 && maxCm <= 1000
    && (basis === 'visual' ? minCm < maxCm : minCm <= maxCm);
}
