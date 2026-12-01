export const shimizuDemaePublicPriceScope: Readonly<{
  sourceId: string;
  storeId: string;
  merchantId: string;
  menuPatternCode: string;
  uberStoreUuid: string;
}>;

export const publicDeliveryPriceBasis: 'uber_public_delivery_card_base';
export const publicDeliveryPriceMaxWriteAgeMs: number;

export type PublicDeliveryPriceEvidence = {
  version: 1;
  basis: typeof publicDeliveryPriceBasis;
  sourceId: string;
  storeId: string;
  revision: number;
  merchantId: string;
  menuPatternCode: string;
  uberStoreUuid: string;
  observedAt: string;
  entries: Array<
    { sourceKey:string; status:'quoted'; price:number; originalPrice:number; mode:'regular'|'discount' }
    | { sourceKey:string; status:'held'; reason:'public_delivery_store_unverified'|'public_delivery_item_unavailable'|'public_delivery_price_unverified' }
  >;
};

export function shimizuProtectedDemaeItems(payload: unknown): Array<{sourceKey:string;price:number}>;
export function applyShimizuDemaePublicPriceEvidence<T>(payload: T, evidence: unknown,
  options?: {now?:number;write?:boolean}): T;
