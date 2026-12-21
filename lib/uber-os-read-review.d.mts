export type UberOsReview = {
  capturedAt: string;
  mode: 'review_only';
  renames: {kind: 'item'|'option'; nativeId: string; group: string; osId: string; oldName: string; newName: string; action: 'verify_name_metadata_only'}[];
  newItems: {nativeId: string; name: string; action: 'draft_only'; websiteEnabled: false; available: false; propagate: false}[];
  blocked: string[];
};
export function planUberOsReadReview(input: {previous: unknown; current: unknown; storeUuid: string; mappings: unknown[]}): UberOsReview;
