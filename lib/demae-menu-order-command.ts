import { createHash } from 'node:crypto';
import { sql } from './db.ts';
import { buildDemaeOrderOnlyGroups, demaeOrderComponentReferences, planDemaeOptionGroups, shimizuDemaeOrderGroup, shimizuDemaeOrderSource } from './demae-order-only-references.ts';
import { demaeOrderKinds, planDemaeMenuComponents, type DemaeOrderMapping, type DemaeOrderNode, type DemaeOrderTarget } from './demae-menu-component-plan.ts';
import { resolveUberOptionPlacement } from './uber-option-placement.ts';
import type { UberSourceCatalog } from './uber-menu-authority.ts';
import { authorityPhysicalId } from '../desktop-bridge/src/uber-authority-parents.mjs';
import { planDemaeGroupOrder, preserveDemaeOrderSlots } from '../desktop-bridge/src/demae-order-plan.mjs';
import { hasDemaeVpsFullPolicy, shimizuDemaeVpsDeviceId } from './demae-vps-execution.ts';

export const demaeMenuOrderCommand = 'sync_demae_menu_order';
export const demaeMenuOrderVersion = 1;
export const demaeMenuOrderV2 = 2;
export const tokyoDemaeOrderDeviceId = 'aacb9146-27e3-45cc-a0f6-102a7d99fb28';
export const demaeMenuOrderClaimWindowMinutes = 10;

const nativeCode = /^[A-Za-z0-9_-]{1,64}$/u;
const digest = /^[a-f0-9]{64}$/u;
const exclusionKeys=['excludedSourceKeys','quarantinedSourceKeys','androidExcludedSourceKeys'] as const;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function demaeMenuOrderScope(value: unknown, source: {sourceId:unknown;storeId:unknown;uberStoreId:unknown}) {
  const policy = record(record(value).demae_can);
  const auto = record(policy.autoOrder);
  const deviceId = String(auto.deviceId ?? '');
  const shopId = String(auto.shopId ?? '');
  const merchantId = String(policy.merchantId ?? '');
  const menuPatternCode = String(policy.menuPatternCode ?? '');
  const draftPatternCode = String(policy.draftPatternCode ?? '');
  const groupUberId = String(auto.groupUberId ?? '');
  const scope=auto.scope==='full_menu'?'full_menu':auto.scope===undefined||auto.scope==='option_group'?'option_group':null;
  if ((policy.manualOnly !== true && !hasDemaeVpsFullPolicy(policy)) || policy.selectionPolicy !== shimizuDemaeOrderSource.selectionPolicy
    || source.sourceId !== shimizuDemaeOrderSource.sourceId || source.storeId !== shimizuDemaeOrderSource.storeId
    || source.uberStoreId !== shimizuDemaeOrderSource.uberStoreId || merchantId !== shimizuDemaeOrderSource.merchantId
    || menuPatternCode !== shimizuDemaeOrderSource.menuPatternCode || shopId !== shimizuDemaeOrderGroup.shopId
    || !scope || (scope==='option_group'||groupUberId) && groupUberId !== shimizuDemaeOrderGroup.uberId
    || deviceId !== tokyoDemaeOrderDeviceId
    || !nativeCode.test(draftPatternCode) || menuPatternCode === draftPatternCode) return null;
  return { deviceId, groupUberId, shopId, merchantId, menuPatternCode, draftPatternCode, scope } as const;
}

export type DemaeMenuOrderGroup = {id: string; sourceKey: string; optionCodes: string[]};
type OrderIdentity = Omit<NonNullable<ReturnType<typeof demaeMenuOrderScope>>, 'scope'|'groupUberId'> & {
  sourceId: string; brandId: string; storeId: string; revision: number;
  exclusions: Record<string,string[]>;
};
type DemaeGroupOrderPayload = OrderIdentity & {
  version: typeof demaeMenuOrderVersion; groupUberId:string;
  groups: DemaeMenuOrderGroup[]; blockedGroups: {sourceKey: string; reason: string}[];
};
export type DemaeComponentOrderPayload = OrderIdentity & {
  version:typeof demaeMenuOrderV2; captureCommandId:string; target:DemaeOrderTarget; orderFingerprint:string;
};
export type DemaeMenuOrderPayload = DemaeGroupOrderPayload|DemaeComponentOrderPayload;

type OrderPlanInput = {
  config:unknown; sourceId:string; brandId:string; storeId:string; uberStoreId:string; revision:number;
  missingKeys:string[]; nodes:DemaeOrderNode[]; mappings:DemaeOrderMapping[];
};

function demaeOrderExclusions(config:unknown) {
  const policy=record(record(config).demae_can);
  const exclusions: Record<string,string[]> = {};
  for (const key of exclusionKeys) {
    const value=policy[key]??[];
    if (!Array.isArray(value) || value.some(entry=>typeof entry!=='string')) return null;
    exclusions[key]=value;
  }
  return exclusions;
}

export function buildDemaeMenuOrderPayload(input:OrderPlanInput): DemaeGroupOrderPayload | null {
  const scope=demaeMenuOrderScope(input.config,input);
  const exclusions=demaeOrderExclusions(input.config);
  if(scope?.scope!=='option_group'||!exclusions) return null;
  const excluded=new Set(Object.values(exclusions).flat());
  try {
    const nodes=input.nodes.map(node=>({...node,optionIds:node.payload.optionIds}));
    for(const alias of resolveUberOptionPlacement(nodes.filter(node=>!excluded.has(node.sourceKey)),input.mappings)) {
      excluded.add(alias.sourceKey);
    }
    const rows=nodes.map(node=>{
      const refs=input.mappings.filter(row=>row.kind===node.kind&&row.targetId===node.targetId);
      const ids=[...new Set(refs.flatMap(ref=>ref.externalId.split(',').map(id=>id.trim()).filter(Boolean)
        .map(id=>authorityPhysicalId('demae_can',node.kind,id,scope.merchantId))))];
      const staged=refs.some(ref=>/^(stage|draft):/u.test(ref.externalParentId??''));
      const stagedOption=node.kind==='option'&&!node.archived&&!excluded.has(node.sourceKey)&&refs.length===1&&ids.length===1
        && /^stage:[A-Za-z0-9_-]+$/u.test(refs[0].externalParentId??'')&&refs[0].externalParentId!=='stage:__creating__';
      return {kind:node.kind,uberId:node.uberId,parentUberId:node.parentUberId,ids,
        blocked:node.archived||excluded.has(node.sourceKey)||staged,
        ...(stagedOption?{blockReason:'staged_option_mapping'}:{})};
    });
    const orderOnlyGroups=buildDemaeOrderOnlyGroups({...scope,...input,selectionPolicy:'preserve_native'},nodes,input.mappings,rows)
      .filter(group=>group.uberId===scope.groupUberId);
    if (orderOnlyGroups.length!==1) return null;
    const group=nodes.find(node=>node.kind==='option_group'&&node.uberId===scope.groupUberId&&!node.archived);
    if (!Array.isArray(group?.optionIds)) return null;
    const {groupId,order}=planDemaeGroupOrder({selectionPolicy:'preserve_native',orderOnlyGroups,rows},
      {id:scope.groupUberId,members:group.optionIds});
    return {...scope,version:demaeMenuOrderVersion,sourceId:input.sourceId,brandId:input.brandId,storeId:input.storeId,revision:input.revision,
      groups:[{id:groupId,sourceKey:group.sourceKey,optionCodes:order}],blockedGroups:[],exclusions};
  } catch {
    // An unverifiable downstream scope must never block a normal Uber import.
    return null;
  }
}

export function buildDemaeMenuOrderBatch(input:OrderPlanInput & {catalog:UberSourceCatalog;captureCommandId:string}) {
  const scope=demaeMenuOrderScope(input.config,input);
  const exclusions=demaeOrderExclusions(input.config);
  if(scope?.scope!=='full_menu'||!exclusions) return {payloads:[] as DemaeComponentOrderPayload[],summary:[]};
  const {deviceId,shopId,merchantId,menuPatternCode,draftPatternCode}=scope;
  const excludedKeys=new Set(Object.values(exclusions).flat());
  const args={...input,...scope,excludedKeys,selectionPolicy:'preserve_native'};
  const main=planDemaeMenuComponents({...args,mappings:[...args.mappings,...demaeOrderComponentReferences(args)]});
  const options=planDemaeOptionGroups(args);
  const targets=[...main.targets,...options.targets];
  const blocked=[...main.blocked,...options.blocked];
  const payloads=targets.map((target):DemaeComponentOrderPayload=>({
    version:demaeMenuOrderV2,deviceId,shopId,merchantId,menuPatternCode,draftPatternCode,
    sourceId:input.sourceId,brandId:input.brandId,storeId:input.storeId,revision:input.revision,
    captureCommandId:input.captureCommandId,exclusions,target,
    orderFingerprint:createHash('sha256').update(JSON.stringify(target.order)).digest('hex'),
  }));
  const summary=demaeOrderKinds.map(kind=>({
    kind,planned:targets.filter(target=>target.kind===kind).length,
    blocked:blocked.filter(target=>target.kind===kind&&!target.partial).length,
    partial:blocked.filter(target=>target.kind===kind&&target.partial).length,
    blockedScopes:blocked.filter(target=>target.kind===kind),
    targets:payloads.filter(row=>row.target.kind===kind).map(({target,orderFingerprint})=>
      ({id:target.id,sourceKey:target.sourceKey,orderFingerprint})),
  }));
  return {payloads,summary};
}

// All three claim paths (new, resumed and ACK) recheck the same immutable
// source identity and approved ordering scope against the current server row.
export function demaeMenuOrderSourceCurrentSql() {
  return sql`exists (
    select 1 from menu_uber_sources s
    where s.id::text=local_bridge_commands.payload->>'sourceId'
      and s.brand_id::text=local_bridge_commands.payload->>'brandId'
      and s.store_id=local_bridge_commands.store_id
      and s.store_id::text=local_bridge_commands.payload->>'storeId'
      and s.id::text=${shimizuDemaeOrderSource.sourceId}
      and s.store_id::text=${shimizuDemaeOrderSource.storeId}
      and s.uber_store_uuid::text=${shimizuDemaeOrderSource.uberStoreId}
      and s.enabled and s.revision::text=local_bridge_commands.payload->>'revision'
      and (not (s.publish_config ? 'removalReview') or s.publish_config->'removalReview'='null'::jsonb)
      and (s.publish_config->'demae_can'->'manualOnly'='true'::jsonb
        or s.publish_config->'demae_can'->'manualOnly'='false'::jsonb
          and s.publish_config->'demae_can'->'vpsFull'->'version'='1'::jsonb
          and s.publish_config->'demae_can'->'vpsFull'->>'deviceId'=${shimizuDemaeVpsDeviceId})
      and s.publish_config->'demae_can'->>'selectionPolicy'='preserve_native'
      and s.publish_config->'demae_can'->>'merchantId'=local_bridge_commands.payload->>'merchantId'
      and s.publish_config->'demae_can'->>'menuPatternCode'=local_bridge_commands.payload->>'menuPatternCode'
      and s.publish_config->'demae_can'->>'draftPatternCode'=local_bridge_commands.payload->>'draftPatternCode'
      and s.publish_config->'demae_can'->'autoOrder'->>'shopId'=local_bridge_commands.payload->>'shopId'
      and s.publish_config->'demae_can'->'autoOrder'->>'deviceId'=local_bridge_commands.payload->>'deviceId'
      and local_bridge_commands.payload->>'merchantId'=${shimizuDemaeOrderSource.merchantId}
      and local_bridge_commands.payload->>'menuPatternCode'=${shimizuDemaeOrderSource.menuPatternCode}
      and local_bridge_commands.payload->>'shopId'=${shimizuDemaeOrderGroup.shopId}
      and (
        (local_bridge_commands.payload->'version'='1'::jsonb
          and coalesce(s.publish_config->'demae_can'->'autoOrder'->>'scope','option_group')='option_group'
          and s.publish_config->'demae_can'->'autoOrder'->>'groupUberId'=${shimizuDemaeOrderGroup.uberId}
          and local_bridge_commands.payload->>'groupUberId'=${shimizuDemaeOrderGroup.uberId})
        or (local_bridge_commands.payload->'version'='2'::jsonb
          and s.publish_config->'demae_can'->'autoOrder'->>'scope'='full_menu'
          and coalesce(nullif(s.publish_config->'demae_can'->'autoOrder'->>'groupUberId',''),${shimizuDemaeOrderGroup.uberId})=${shimizuDemaeOrderGroup.uberId}
          and local_bridge_commands.payload->>'captureCommandId'<>''
          and local_bridge_commands.payload->'target'->>'kind'=any(${[...demaeOrderKinds]}::text[])
          and exists (
            select 1 from lateral (
              select summary->'demaeOrderPlan' as plan from menu_uber_sync_runs r where r.source_id=s.id and r.revision=s.revision
              order by r.created_at desc,r.id desc limit 1
            ) latest,
            lateral jsonb_array_elements(case when jsonb_typeof(latest.plan)='array' then latest.plan else '[]'::jsonb end) scope,
            lateral jsonb_array_elements(case when jsonb_typeof(scope->'targets')='array' then scope->'targets' else '[]'::jsonb end) planned
            where scope->>'kind'=local_bridge_commands.payload->'target'->>'kind'
              and planned->>'id'=local_bridge_commands.payload->'target'->>'id'
              and planned->>'sourceKey'=local_bridge_commands.payload->'target'->>'sourceKey'
              and planned->>'orderFingerprint'=local_bridge_commands.payload->>'orderFingerprint'
          ))
      )
      and coalesce(nullif(s.publish_config->'demae_can'->'excludedSourceKeys','null'::jsonb),'[]'::jsonb)=local_bridge_commands.payload->'exclusions'->'excludedSourceKeys'
      and coalesce(nullif(s.publish_config->'demae_can'->'quarantinedSourceKeys','null'::jsonb),'[]'::jsonb)=local_bridge_commands.payload->'exclusions'->'quarantinedSourceKeys'
      and coalesce(nullif(s.publish_config->'demae_can'->'androidExcludedSourceKeys','null'::jsonb),'[]'::jsonb)=local_bridge_commands.payload->'exclusions'->'androidExcludedSourceKeys'
  )`;
}

function componentOrderPriorResultUnknownSql() {
  return sql`exists (
    select 1 from local_bridge_commands previous
    where previous.id<>local_bridge_commands.id and previous.store_id=local_bridge_commands.store_id
      and previous.platform='demae_can' and previous.command_type=${demaeMenuOrderCommand}
      and previous.payload->>'sourceId'=local_bridge_commands.payload->>'sourceId'
      and previous.payload->>'revision'=local_bridge_commands.payload->>'revision'
      and previous.last_error='demae_order_result_unknown'
      and ((previous.payload->'target'->>'kind'=local_bridge_commands.payload->'target'->>'kind'
            and previous.payload->'target'->>'id'=local_bridge_commands.payload->'target'->>'id')
        or (previous.payload->'version'='1'::jsonb and local_bridge_commands.payload->'target'->>'kind'='options'
            and previous.payload->'groups'->0->>'id'=local_bridge_commands.payload->'target'->>'id'))
  )`;
}

// Only an authenticated claim or actual order progress on the same approved
// revision advances the tail's deadline. Identical targets can survive a repeat
// capture, so the capture ID is not an activity boundary.
export function isDemaeMenuOrderClaimWindowSql() {
  return sql`greatest(local_bridge_commands.created_at, case when local_bridge_commands.payload->'version'='2'::jsonb then (
      select max(activity.updated_at) from local_bridge_commands activity
      where activity.store_id=local_bridge_commands.store_id and activity.platform='demae_can'
        and activity.command_type=${demaeMenuOrderCommand} and activity.attempts>0
        and activity.claimed_by_device_id::text=local_bridge_commands.payload->>'deviceId'
        and activity.payload->'version'='2'::jsonb
        and activity.payload->>'sourceId'=local_bridge_commands.payload->>'sourceId'
        and activity.payload->>'revision'=local_bridge_commands.payload->>'revision'
    ) end) > now()- (${demaeMenuOrderClaimWindowMinutes} * interval '1 minute')`;
}

export async function sweepDemaeMenuOrderDeadlines() {
  const rows=await sql`update local_bridge_commands
    set status='failed',completed_at=now(),updated_at=now(),claim_expires_at=null,
      last_error=case when status='processing' then 'demae_order_result_unknown'
        when ${demaeMenuOrderSourceCurrentSql()} then case
          when payload->'version'='2'::jsonb and ${componentOrderPriorResultUnknownSql()} then 'demae_order_result_unknown'
          else 'demae_order_worker_unavailable' end
        else 'demae_order_superseded' end
    where platform='demae_can' and command_type=${demaeMenuOrderCommand}
      and payload->>'deviceId'=${tokyoDemaeOrderDeviceId}
      and ((status='pending' and attempts=0 and claimed_by_device_id is null and not (${isDemaeMenuOrderClaimWindowSql()}))
        or (status='processing' and claim_expires_at<now()))
    returning id::text`;
  return rows.length;
}

export function mayClaimDemaeMenuOrderSql(deviceId: string, capable: boolean, capableV2=false) {
  return sql`(${(capable||capableV2) && deviceId===tokyoDemaeOrderDeviceId} and local_bridge_commands.platform='demae_can'
    and local_bridge_commands.payload->>'deviceId'=${deviceId}
    and ${demaeMenuOrderSourceCurrentSql()}
    and (local_bridge_commands.payload->'version'<>'2'::jsonb or not ${componentOrderPriorResultUnknownSql()})
    and exists (
      select 1 from local_bridge_devices device
      where device.id::text=${deviceId} and device.store_id=local_bridge_commands.store_id
        and device.platform='desktop_vps' and device.is_enabled
        and ((${capable} and local_bridge_commands.payload->'version'='1'::jsonb and device.health_status->'demaeMenuOrderVersion'='1'::jsonb)
          or (${capableV2} and local_bridge_commands.payload->'version'='2'::jsonb and device.health_status->'demaeMenuOrderV2'='2'::jsonb))
    ))`;
}

export function enqueueDemaeMenuOrder(payload: DemaeMenuOrderPayload, captureCommandId: string) {
  const key=`demae-order:${payload.sourceId}:${payload.revision}:${captureCommandId}`;
  return sql`insert into local_bridge_commands (store_id,platform,command_type,idempotency_key,payload)
    select ${payload.storeId}::uuid,'demae_can',${demaeMenuOrderCommand},${key},${JSON.stringify(payload)}::jsonb
    where exists (
      select 1 from local_bridge_devices device
      where device.id::text=${payload.deviceId} and device.store_id::text=${payload.storeId}
        and device.platform='desktop_vps'
    ) and not exists (
      select 1 from local_bridge_commands previous
      where previous.store_id::text=${payload.storeId} and previous.platform='demae_can'
        and previous.command_type=${demaeMenuOrderCommand}
        and previous.payload->>'sourceId'=${payload.sourceId}
        and (previous.status='processing' or (previous.payload->>'revision'=${String(payload.revision)} and
          (previous.status='pending' or previous.last_error='demae_order_result_unknown')))
    )
    on conflict (idempotency_key) do nothing returning id::text,status`;
}

export function enqueueDemaeMenuOrderBatch(payloads:DemaeComponentOrderPayload[]) {
  const batch=payloads.map(payload=>({
    key:`demae-order:${payload.sourceId}:${payload.revision}:${payload.captureCommandId}:${payload.target.kind}:${payload.target.id}`,
    payload,
  }));
  return sql`insert into local_bridge_commands(store_id,platform,command_type,idempotency_key,payload)
    select (incoming.payload->>'storeId')::uuid,'demae_can',${demaeMenuOrderCommand},incoming.key,incoming.payload
    from jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) incoming(key text,payload jsonb)
    where exists (
      select 1 from local_bridge_devices d where d.id::text=incoming.payload->>'deviceId'
        and d.store_id::text=incoming.payload->>'storeId' and d.platform='desktop_vps'
    ) and not exists (
      select 1 from local_bridge_commands previous
      where previous.store_id::text=incoming.payload->>'storeId' and previous.platform='demae_can'
        and previous.command_type=${demaeMenuOrderCommand} and previous.payload->>'sourceId'=incoming.payload->>'sourceId'
        and ((previous.payload->'target'->>'kind'=incoming.payload->'target'->>'kind'
              and previous.payload->'target'->>'id'=incoming.payload->'target'->>'id')
          or (previous.payload->'version'='1'::jsonb and incoming.payload->'target'->>'kind'='options'
              and previous.payload->'groups'->0->>'id'=incoming.payload->'target'->>'id'))
        and (previous.status='processing' or (previous.payload->>'revision'=incoming.payload->>'revision'
          and (previous.last_error='demae_order_result_unknown' or (previous.status='pending'
            and previous.payload->'target'->>'sourceKey'=incoming.payload->'target'->>'sourceKey'
            and previous.payload->>'orderFingerprint'=incoming.payload->>'orderFingerprint'))))
    ) on conflict(idempotency_key) do nothing returning id::text,status`;
}

function componentOrderPair(target:DemaeOrderTarget,value:Record<string,unknown>) {
  const {beforeOrder,order}=value;
  if(!Array.isArray(beforeOrder)||!Array.isArray(order)||beforeOrder.length>1000||order.length>1000
    ||![...beforeOrder,...order].every(id=>typeof id==='string'&&nativeCode.test(id))) {
    throw Error('demae_order_readback_mismatch');
  }
  const expected=preserveDemaeOrderSlots(beforeOrder,target.order);
  if(JSON.stringify(expected)!==JSON.stringify(order)) throw Error('demae_order_readback_mismatch');
  const changed=beforeOrder.some((id,index)=>id!==order[index]);
  return {beforeOrder,order,changed};
}

export function demaeOrderWriteGrant(payload:DemaeMenuOrderPayload,progress:Record<string,unknown>|undefined) {
  if(payload.version===1) {
    if(!payload.groups?.some(group=>group.id===progress?.groupId&&group.sourceKey===progress?.sourceKey)) {
      throw Error('demae_order_write_target_mismatch');
    }
    return null;
  }
  const {target}=payload;
  if(!target||target.kind!==progress?.kind||target.id!==progress?.id||target.sourceKey!==progress?.sourceKey) {
    throw Error('demae_order_write_target_mismatch');
  }
  const {beforeOrder,order,changed}=componentOrderPair(target,progress);
  if(!changed)throw Error('demae_order_already_in_order');
  return {beforeOrder,order};
}

function verifyDemaeComponentResult(payload:DemaeComponentOrderPayload,value:unknown,claimedAt:string,valueAtGrant:unknown) {
  const result=record(value);
  const row=record(result.target);
  const target=payload.target;
  const base={kind:target.kind,id:target.id,sourceKey:target.sourceKey};
  if(result.version!==payload.version||result.revision!==payload.revision
    ||row.kind!==base.kind||row.id!==base.id||row.sourceKey!==base.sourceKey) throw Error('demae_order_readback_identity');
  if(row.status==='blocked'&&typeof row.reason==='string'&&/^demae_[a-z0-9_]{1,70}$/u.test(row.reason)) {
    return {version:payload.version,revision:payload.revision,target:{...base,status:'blocked',reason:row.reason},blocked:1};
  }
  const proof=record(row.readback);
  const activeSize=record(proof.activeSize);
  const captured=Date.parse(String(proof.capturedAt));
  const claim=Date.parse(claimedAt);
  if((row.status!=='verified'&&row.status!=='unchanged')||proof.version!==2||proof.state!=='verified'
    ||proof.kind!==base.kind||proof.id!==base.id||proof.chainId!==payload.merchantId
    ||proof.pattern!==payload.menuPatternCode||proof.shopId!==payload.shopId
    ||!Number.isFinite(captured)||!Number.isFinite(claim)||captured<claim-30000||captured>Date.now()+30000
    ||![proof.detailHash,proof.membersHash,proof.stockHash,proof.scopeHash].every(hash=>typeof hash==='string'&&digest.test(hash))
    ||(target.kind==='item_groups'&&(typeof activeSize.sizeCode!=='string'||!nativeCode.test(activeSize.sizeCode)
      ||typeof activeSize.applyStartDate!=='string'||typeof activeSize.applyEndDate!=='string'))) {
    throw Error('demae_order_readback_mismatch');
  }
  const {beforeOrder,order,changed}=componentOrderPair(target,proof);
  const recommendationId=proof.recommendationId;
  if(target.kind==='categories'&&recommendationId!=null&&(
    typeof recommendationId!=='string'||beforeOrder.at(-1)!==recommendationId||order.at(-1)!==recommendationId)) {
    throw Error('demae_order_readback_mismatch');
  }
  const grant=record(valueAtGrant);
  if((row.status==='verified')!==changed||(changed&&(
    JSON.stringify(grant.beforeOrder)!==JSON.stringify(beforeOrder)||JSON.stringify(grant.order)!==JSON.stringify(order)))) {
    throw Error('demae_order_readback_grant_mismatch');
  }
  return {version:payload.version,revision:payload.revision,target:{
    ...base,status:row.status,order,beforeOrder,detailHash:proof.detailHash,membersHash:proof.membersHash,
    stockHash:proof.stockHash,scopeHash:proof.scopeHash,capturedAt:proof.capturedAt,
    ...(target.kind==='item_groups'?{activeSize}:{}),
    ...(target.kind==='categories'&&typeof recommendationId==='string'?{recommendationId}:{}),
  },blocked:0};
}

export function verifyDemaeMenuOrderResult(payload: DemaeMenuOrderPayload, value: unknown, claimedAt: string,valueAtGrant?:unknown) {
  if(payload.version===2) return verifyDemaeComponentResult(payload,value,claimedAt,valueAtGrant);
  const result = record(value);
  const claimed=Date.parse(claimedAt);
  if (!Array.isArray(payload.groups) || !payload.groups.length || result.version !== payload.version
    || result.revision !== payload.revision || !Array.isArray(result.groups)
    || result.groups.length !== payload.groups.length || !Number.isFinite(claimed)) throw Error('demae_order_readback_missing');
  let blocked = 0;
  const groups = payload.groups.map(group => {
    const matches = result.groups as unknown[];
    const candidates = matches.map(record).filter(row => row.id === group.id && row.sourceKey === group.sourceKey);
    if (candidates.length !== 1) throw Error('demae_order_readback_identity');
    const row = candidates[0];
    if (row.status === 'blocked' && /^demae_[a-z0-9_]{1,70}$/u.test(String(row.reason ?? ''))) {
      blocked++;
      return {id:group.id, sourceKey:group.sourceKey, status:'blocked', reason:String(row.reason)};
    }
    const proof = record(row.readback);
    const captured=Date.parse(String(proof.capturedAt));
    const observedOrder=proof.order;
    if ((row.status !== 'verified' && row.status !== 'unchanged') || proof.version !== 1 || proof.state !== 'verified'
      || proof.chainId !== payload.merchantId || proof.pattern !== payload.menuPatternCode || proof.shopId !== payload.shopId
      || proof.groupId !== group.id || !Array.isArray(observedOrder)
      || observedOrder.length !== group.optionCodes.length || !group.optionCodes.every((id,index)=>observedOrder[index]===id)
      || !Array.isArray(proof.links) || !proof.links.length || proof.links.some(link=>{
        const row=record(link);
        return typeof row.itemCode!=='string'||!nativeCode.test(row.itemCode)
          ||typeof row.sizeCode!=='string'||!nativeCode.test(row.sizeCode);
      })
      || ![proof.detailHash,proof.optionsHash,proof.stockHash,proof.scopeHash].every(hash=>typeof hash==='string'&&digest.test(hash))
      || !Number.isFinite(captured) || captured<claimed-30000 || captured>Date.now()+30000) throw Error('demae_order_readback_mismatch');
    return {id:group.id, sourceKey:group.sourceKey, status:row.status, order:group.optionCodes,
      detailHash:proof.detailHash, optionsHash:proof.optionsHash, stockHash:proof.stockHash, scopeHash:proof.scopeHash,
      capturedAt:proof.capturedAt};
  });
  return {version:payload.version,revision:payload.revision,groups,blocked:blocked+payload.blockedGroups.length};
}
