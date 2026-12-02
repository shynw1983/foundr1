export const shimizuDemaePublicPriceScope = Object.freeze({
  sourceId:'87e2dfe2-a0a8-4a1a-b6ab-29d552e155ff',
  storeId:'ed6c3b1f-e68a-4cbd-92e2-06a800eb7183',
  merchantId:'410649', menuPatternCode:'D8Ta',
  uberStoreUuid:'d6205da2-b809-531c-a7b2-d9cf505cf1c0'
});

const protectedSections = new Set([
  '816c2de1-72dc-4e13-8e7a-c38a150bb79a', 'e4839fee-01c0-4d29-8c0b-4f80b15f8984',
  'c618d2f2-faf3-4c26-abb1-a9814a7642bc'
]);
// Existing soups and sets keep their policy if Uber moves them to a different section.
const protectedItems = new Set([
  '93a5b7d1-df3f-4473-b7f9-7dcfbab54b21', 'd0de8191-d77a-4bfa-9766-32f544384e0e',
  'e8a92b1d-9dad-433e-a8e0-0f1a8ad400c4', 'd77446f8-a451-4b3e-8958-8d1384a9866c',
  'e0b12928-12da-495a-85e5-6e53e5d823a1', '3de9413a-6bd3-40d6-8015-33af3a806838',
  '2934054b-39eb-4435-94a7-db0ce49ca264', 'f5352c47-c8aa-4a5a-bcf4-1e75118d8ea1',
  '2948aa39-5861-41d9-8f24-7f9af01b6cf1', 'e856ae75-b0db-43f7-9a80-bbabbbe384e6',
  '88b1f7e4-89f1-4ad8-a73e-62e692d45f14', '795ec9c9-b126-486b-8f54-a3d44c6f881a',
  '2ad90250-965a-4832-a92a-2082db8478fd', '3c1dec0e-f0ea-48c8-b7b4-9e7f89b4753b',
  'ab2752f0-c56a-4501-baf8-7ef4566213b5', 'ae57de20-d8d6-4d04-8507-52691021b8b4',
  '7d66a68b-0f53-4a69-ae58-a0389bf70700', '640ac4fd-34fa-48d5-ad5d-aa137b39871a',
  'bf5545b3-f0ab-4c89-9680-24f9e370172a', 'd0a2694b-68fd-4e48-8a60-832fe3ce3bd2',
  'e63ab3e7-76a6-47c9-b4f3-e57b9a5168b5'
]);

export const publicDeliveryPriceBasis = 'uber_public_delivery_card_base';
export const publicDeliveryPriceMaxWriteAgeMs = 5 * 60_000;
const publicDeliveryPriceMaxAckAgeMs = 15 * 60_000;
const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const yen = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
const holds = new Set(['public_delivery_store_unverified', 'public_delivery_item_unavailable', 'public_delivery_price_unverified']);

export function shimizuProtectedDemaeItems(payload) {
  const scope=shimizuDemaePublicPriceScope;
  if(payload?.platformKey!=='demae_can' || payload.sourceId!==scope.sourceId || payload.storeId!==scope.storeId
    || payload.merchantId!==scope.merchantId || payload.menuPatternCode!==scope.menuPatternCode
    || !Number.isSafeInteger(payload.revision) || payload.revision<1 || !Array.isArray(payload.targets))
    throw Error('demae_public_price_scope_invalid');
  const categoriesByTarget=new Map(payload.targets.filter(target=>target.kind==='category'
    && typeof target.sourceKey==='string' && target.sourceKey.startsWith('category:'))
    .map(target=>[target.targetId,target.sourceKey.slice('category:'.length)]));
  return payload.targets.filter(target=>{
    if(target.kind!=='item'||target.archived||target.quarantined) return false;
    const uberId=typeof target.sourceKey==='string' && target.sourceKey.startsWith('item:')?target.sourceKey.slice('item:'.length):'';
    if(!id.test(uberId)) throw Error('demae_public_price_item_scope_invalid');
    if(target.source?.id!==undefined && target.source.id!==uberId) throw Error('demae_public_price_item_scope_invalid');
    const categoryIds=target.source?.categoryIds;
    return protectedItems.has(uberId) || protectedSections.has(categoriesByTarget.get(target.parentId))
      || Array.isArray(categoryIds) && categoryIds.some(category=>protectedSections.has(category));
  });
}

export function publicDeliveryPriceEvidence(payload, entries, observedAt=new Date().toISOString()) {
  const {sourceId,storeId,revision,merchantId,menuPatternCode}=payload;
  return {version:1,basis:publicDeliveryPriceBasis,sourceId,storeId,revision,merchantId,menuPatternCode,
    uberStoreUuid:shimizuDemaePublicPriceScope.uberStoreUuid,observedAt,entries};
}

export function applyShimizuDemaePublicPriceEvidence(payload,evidence,{now=Date.now(),write=false}={}) {
  const protectedTargets=shimizuProtectedDemaeItems(payload);
  const expected=new Map(protectedTargets.map(target=>[target.sourceKey,target]));
  const observedAt=Date.parse(evidence?.observedAt);
  if(evidence?.version!==1 || evidence.basis!==publicDeliveryPriceBasis || evidence.sourceId!==payload.sourceId
    || evidence.storeId!==payload.storeId || evidence.merchantId!==payload.merchantId || evidence.menuPatternCode!==payload.menuPatternCode
    || evidence.uberStoreUuid!==shimizuDemaePublicPriceScope.uberStoreUuid || evidence.revision!==payload.revision
    || !Number.isFinite(now)||!Number.isFinite(observedAt) || observedAt>now+30_000
    || now-observedAt>publicDeliveryPriceMaxAckAgeMs
    || expected.size!==protectedTargets.length || !Array.isArray(evidence.entries) || evidence.entries.length!==expected.size)
    throw Error('demae_public_price_evidence_invalid');
  const applied=new Map();
  for(const entry of evidence.entries) {
    const target=expected.get(entry?.sourceKey);
    if(!target||applied.has(entry.sourceKey)) throw Error('demae_public_price_evidence_target_invalid');
    if(entry.status==='held' && holds.has(entry.reason)) {
      applied.set(entry.sourceKey,{...target,price:null,publicPriceHold:true,
        ...(target.mappings?.length?{}:{quarantined:true})});
      continue;
    }
    if(entry.status!=='quoted'||(write&&now-observedAt>publicDeliveryPriceMaxWriteAgeMs)
      ||!yen(entry.price)||!yen(entry.originalPrice)||entry.originalPrice!==target.price
      || !['regular','discount'].includes(entry.mode)
      || (entry.mode==='regular'?entry.price!==entry.originalPrice:entry.price>=entry.originalPrice))
      throw Error('demae_public_price_evidence_value_invalid');
    applied.set(entry.sourceKey,{...target,price:entry.price,publicPriceObservedAt:evidence.observedAt});
  }
  return {...payload,targets:payload.targets.map(target=>applied.get(target.sourceKey)??target)};
}
