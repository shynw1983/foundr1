import { sql } from './db.ts';
import { rocketMenuOrderScope, type RocketMenuOrderPayload } from './rocket-menu-order-plan.ts';
import { tokyoDemaeOrderDeviceId } from './demae-menu-order-command.ts';

export const rocketMenuOrderCommand = 'sync_rocket_menu_order';
export const rocketMenuOrderVersion = 1;
export const tokyoRocketOrderDeviceId = tokyoDemaeOrderDeviceId;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function rocketScheduledOrderPolicy(config: unknown, source: {
  sourceId: string; storeId: string; uberStoreId: string; autoPublish: boolean;
}) {
  const policy = record(record(config).rocket_now);
  const autoOrder = record(policy.autoOrder);
  const scope = rocketMenuOrderScope;
  if (!source.autoPublish || source.sourceId !== scope.sourceId || source.storeId !== scope.storeId
    || source.uberStoreId !== scope.uberStoreId || policy.merchantId !== scope.merchantId
    || policy.manualOnly === true || autoOrder.scope !== 'full_menu'
    || autoOrder.deviceId !== tokyoRocketOrderDeviceId) return null;
  const excludedSourceKeys = policy.excludedSourceKeys ?? [];
  const quarantinedSourceKeys = policy.quarantinedSourceKeys ?? [];
  if (!Array.isArray(excludedSourceKeys) || !Array.isArray(quarantinedSourceKeys)
    || [...excludedSourceKeys, ...quarantinedSourceKeys].some(key => typeof key !== 'string')) return null;
  return { merchantId: scope.merchantId, excludedSourceKeys: excludedSourceKeys as string[], quarantinedSourceKeys: quarantinedSourceKeys as string[] };
}

type SqlFragment = ReturnType<typeof sql>;

function rocketOrderMappingSnapshotSql(brandId: SqlFragment, storeId: SqlFragment) {
  // Hash only identity tuples, so a stock/content observation updating metadata
  // doesn't invalidate an otherwise unchanged ordering plan.
  return sql`select bindings,encode(sha256(convert_to(bindings::text,'UTF8')),'hex') as fingerprint from (
    select coalesce(jsonb_agg(to_jsonb(binding) order by kind,"targetId","externalId","externalParentId"),'[]'::jsonb) as bindings
    from (
      select m.target_type as kind,m.target_id::text as "targetId",
        m.external_id as "externalId",m.external_parent_id as "externalParentId"
      from menu_platform_object_mappings m join menu_external_platforms p on p.id=m.external_platform_id
      where m.brand_id=${brandId} and p.brand_id=m.brand_id and p.is_active and p.store_id is null and p.platform_key='rocket_now'
        and (m.store_id is null or m.store_id=${storeId})
    ) binding
  ) manifest`;
}

export function readRocketOrderMappings(brandId: string, storeId: string) {
  return rocketOrderMappingSnapshotSql(sql`${brandId}::uuid`,sql`${storeId}::uuid`);
}

export function rocketOrderSourceCurrentSql() {
  const scope = rocketMenuOrderScope;
  return sql`exists (
    select 1 from menu_uber_sources s
    join local_bridge_commands capture on capture.id::text = local_bridge_commands.payload->>'captureCommandId'
    join menu_uber_sync_runs run on run.command_id=capture.id and run.source_id=s.id and run.revision=s.revision
    where s.id::text=${scope.sourceId}
      and s.id::text=local_bridge_commands.payload->>'sourceId'
      and s.store_id=local_bridge_commands.store_id and s.store_id::text=${scope.storeId}
      and s.store_id::text=local_bridge_commands.payload->>'storeId'
      and s.uber_store_uuid=${scope.uberStoreId}
      and s.enabled and s.auto_publish and s.revision::text=local_bridge_commands.payload->>'revision'
      and nullif(s.publish_config->'removalReview','null'::jsonb) is null
      and s.publish_config->'rocket_now'->>'merchantId'=${scope.merchantId}
      and s.publish_config->'rocket_now'->'manualOnly' is distinct from 'true'::jsonb
      and s.publish_config->'rocket_now'->'autoOrder'->>'scope'='full_menu'
      and s.publish_config->'rocket_now'->'autoOrder'->>'deviceId'=${tokyoRocketOrderDeviceId}
      and coalesce(nullif(s.publish_config->'rocket_now'->'excludedSourceKeys','null'::jsonb),'[]'::jsonb)=local_bridge_commands.payload->'rocketPolicy'->'excludedSourceKeys'
      and coalesce(nullif(s.publish_config->'rocket_now'->'quarantinedSourceKeys','null'::jsonb),'[]'::jsonb)=local_bridge_commands.payload->'rocketPolicy'->'quarantinedSourceKeys'
      and local_bridge_commands.payload->>'merchantId'=${scope.merchantId}
      and local_bridge_commands.payload->'version'='1'::jsonb
      and capture.store_id=s.store_id and capture.platform='uber_eats'
      and capture.command_type='capture_menu_snapshot' and capture.status='succeeded'
      and capture.payload->>'sourceId'=s.id::text and capture.payload->>'trigger'='scheduled'
      and capture.payload->'authoritativeSource'='true'::jsonb
      and capture.payload->>'expectedUberStoreUuid'=s.uber_store_uuid
      and run.summary->'noChanges'='true'::jsonb and run.summary ? 'rocketOrderPlan'
      and local_bridge_commands.payload->>'mappingFingerprint'=(
        select fingerprint from (${rocketOrderMappingSnapshotSql(sql`s.brand_id`,sql`s.store_id`)}) current_bindings)
      and run.summary->>'rocketOrderMappingFingerprint'=local_bridge_commands.payload->>'mappingFingerprint'
      and run.summary->>'sourceCapturedAt'=s.last_catalog->>'capturedAt'
      and not exists(select 1 from menu_uber_sync_runs newer where newer.source_id=s.id
        and (newer.created_at,newer.id)>(run.created_at,run.id))
  )`;
}

export function mayClaimRocketOrderSql(deviceId: string, capability: boolean) {
  return sql`(${capability && deviceId===tokyoRocketOrderDeviceId}
    and local_bridge_commands.platform='rocket_now'
    and ${rocketOrderSourceCurrentSql()}
    and exists(select 1 from local_bridge_devices device
      join local_bridge_execution_routes route on route.device_id=device.id and route.store_id=device.store_id
      join local_bridge_commands probe on probe.id=route.probe_command_id
      where device.id::text=${tokyoRocketOrderDeviceId} and device.store_id=local_bridge_commands.store_id
        and device.platform='desktop_vps' and device.is_enabled and device.health_status->'rocketMenuOrderVersion'='1'::jsonb
        and route.platform='rocket_now' and route.execution_enabled
        and probe.store_id=device.store_id and probe.platform='rocket_now'
        and probe.command_type='bridge_read_probe' and probe.status='succeeded'
        and probe.claimed_by_device_id=device.id and probe.payload->>'deviceId'=device.id::text and probe.completed_at is not null
    ))`;
}

export function enqueueRocketMenuOrder(payload: RocketMenuOrderPayload, policy: NonNullable<ReturnType<typeof rocketScheduledOrderPolicy>>, mappingFingerprint: string) {
  const key = `rocket-order:${payload.sourceId}:${payload.captureCommandId}`;
  const { excludedSourceKeys, quarantinedSourceKeys } = policy;
  return sql`insert into local_bridge_commands (store_id,platform,command_type,idempotency_key,payload)
    select ${payload.storeId}::uuid,'rocket_now',${rocketMenuOrderCommand},${key},
      ${JSON.stringify({ ...payload, mappingFingerprint, rocketPolicy:{excludedSourceKeys,quarantinedSourceKeys} })}::jsonb
    where exists(select 1 from local_bridge_commands capture
      where capture.id::text=${payload.captureCommandId} and capture.store_id::text=${payload.storeId}
        and capture.platform='uber_eats' and capture.command_type='capture_menu_snapshot' and capture.status='processing'
        and capture.payload->>'sourceId'=${payload.sourceId} and capture.payload->>'trigger'='scheduled'
        and capture.payload->'authoritativeSource'='true'::jsonb
        and capture.payload->>'expectedUberStoreUuid'=${rocketMenuOrderScope.uberStoreId})
      and exists(select 1 from local_bridge_devices device where device.id::text=${tokyoRocketOrderDeviceId}
        and device.store_id::text=${payload.storeId} and device.platform='desktop_vps'
        and device.is_enabled and device.health_status->'rocketMenuOrderVersion'='1'::jsonb)
    on conflict(idempotency_key) do nothing returning id::text,status`;
}

export function sweepRocketMenuOrders(storeId?: string) {
  return sql`update local_bridge_commands set status='failed', completed_at=now(), updated_at=now(), claim_expires_at=null,
    last_error=case when status='processing' and coalesce(result->'rocketOrderGrants','{}'::jsonb)<>'{}'::jsonb
      then 'rocket_order_result_unknown' else 'rocket_order_expired' end
    where platform='rocket_now' and command_type=${rocketMenuOrderCommand}
      and store_id::text=${storeId ?? rocketMenuOrderScope.storeId}
      and ((status='pending' and created_at < now()-interval '10 minutes')
        or (status='processing' and claim_expires_at < now()))`;
}

function nativeSequence(value: unknown): value is string[] {
  return Array.isArray(value) && value.length<=1000 && new Set(value).size===value.length
    && value.every(id=>typeof id==='string' && /^[1-9][0-9]{0,15}$/.test(id));
}

function targetKey(target: RocketMenuOrderPayload['targets'][number]) {
  return `${target.kind}:${target.nativeId ?? '-'}`;
}

function readbackPair(target: RocketMenuOrderPayload['targets'][number], raw: Record<string, unknown>) {
  const expected=target.order;
  const { beforeOrder, order } = raw;
  if (!nativeSequence(expected) || !nativeSequence(beforeOrder) || !nativeSequence(order)) return null;
  const known = new Set(expected);
  if (beforeOrder.filter(id=>known.has(id)).length!==expected.length || beforeOrder.length!==order.length) return null;
  const projected=[...expected];
  if (target.sameRank!==undefined) {
    if (target.kind!=='options' || !Array.isArray(target.sameRank)) return null;
    const assigned=new Set<string>();
    for (const band of target.sameRank) {
      if (!nativeSequence(band) || band.length<2 || band.some(id=>assigned.has(id))) return null;
      const start=expected.indexOf(band[0]);
      if (start<0 || band.some((id,index)=>expected[start+index]!==id)) return null;
      for (const id of band) assigned.add(id);
      const ids=new Set(band);
      projected.splice(start,band.length,...beforeOrder.filter(id=>ids.has(id)));
    }
  }
  let next=0;
  if (beforeOrder.some((id,index)=>order[index] !== (known.has(id) ? projected[next++] : id))) return null;
  return {beforeOrder,order,changed:beforeOrder.some((id,index)=>id!==order[index])};
}

export function verifyRocketMenuOrderGrant(payload: RocketMenuOrderPayload, value: unknown) {
  const raw=record(value);
  const targetIndex=raw.targetIndex;
  if (typeof targetIndex!=='number'||!Number.isSafeInteger(targetIndex)||targetIndex<0) return null;
  const target=payload.targets?.[targetIndex];
  if (!target) return null;
  const pair=readbackPair(target, raw);
  return pair?.changed ? {key:targetKey(target),beforeOrder:pair.beforeOrder,order:pair.order} : null;
}

export function verifyRocketMenuOrderResult(payload: RocketMenuOrderPayload, value: unknown, grants: Record<string, unknown>, complete=true) {
  const raw=record(value);
  if (!Array.isArray(raw.targets) || raw.targets.length>payload.targets.length
    || complete && raw.targets.length!==payload.targets.length) return null;
  const targets=[];
  const verified: Record<string, boolean>={};
  let writes=0, blocked=0;
  for (const [index,rowValue] of raw.targets.entries()) {
    const target=payload.targets[index];
    const row=record(rowValue),key=targetKey(target),grant=record(grants[key]);
    if (row.kind!==target.kind || (row.nativeId??null)!==(target.nativeId??null)) return null;
    const identity={kind:target.kind,...(target.nativeId ? {nativeId:target.nativeId}: {})};
    if (row.status==='blocked' && (!grants[key] || !complete)) {
      const reason=typeof row.reason==='string' && /^[a-z0-9_]{1,128}$/.test(row.reason) ? row.reason : 'rocket_order_target_blocked';
      targets.push({...identity,status:'blocked',reason});
      blocked++;
      continue;
    }
    const pair=readbackPair(target,row);
    if (!pair || (pair.changed ? row.status!=='applied' : row.status!=='unchanged')) return null;
    // A worker must prove that the exact move it received permission for was
    // observed after the native write. A no-op needs no write grant.
    if (pair.changed && (JSON.stringify(grant.beforeOrder)!==JSON.stringify(pair.beforeOrder)
      || JSON.stringify(grant.order)!==JSON.stringify(pair.order))) return null;
    if (!pair.changed && grants[key]) return null;
    if (pair.changed) writes++;
    verified[key]=true;
    targets.push({...identity,status:row.status,beforeOrder:pair.beforeOrder,order:pair.order});
  }
  const outcome=blocked ? 'partial' : writes ? 'applied' : 'unchanged';
  if (complete && (raw.writes!==writes || raw.outcome!==outcome)) return null;
  return {outcome,writes,targets,rocketOrderVerified:verified};
}

export function rocketOrderNoConcurrentWorkSql() {
  return sql`not exists (
    select 1 from local_bridge_commands other
    where other.id<>local_bridge_commands.id and other.store_id=local_bridge_commands.store_id
      and other.platform='rocket_now' and other.status='processing' and other.claim_expires_at>=now()
  )`;
}

type OrderClaim = {commandId:string;storeId:string;deviceId:string;claimedAt:string;mayClaim:ReturnType<typeof mayClaimRocketOrderSql>};

function orderClaimSql(claim:OrderClaim) {
  return sql`id::text=${claim.commandId} and store_id::text=${claim.storeId} and platform='rocket_now'
    and command_type=${rocketMenuOrderCommand} and status='processing' and attempts=1
    and claimed_by_device_id::text=${claim.deviceId} and claimed_at=${claim.claimedAt}::timestamptz
    and claim_expires_at>=now() and ${claim.mayClaim}`;
}

function priorResultUnknownSql(key:string) {
  return sql`exists (
    select 1 from local_bridge_commands previous
    where previous.store_id=local_bridge_commands.store_id and previous.platform='rocket_now'
      and previous.command_type=${rocketMenuOrderCommand} and previous.status='failed'
      and previous.payload->>'sourceId'=local_bridge_commands.payload->>'sourceId'
      and previous.result->'rocketOrderGrants' ? ${key}
      and not coalesce(previous.result->'rocketOrderVerified' ? ${key},false)
  )`;
}

export async function acknowledgeRocketOrder(input: OrderClaim & {
  payload: RocketMenuOrderPayload; status:string; result:Record<string,unknown>;
  grants:unknown; error: string;
}) {
  const grants=record(input.grants);
  const grantValue=input.result.menuOrderWriteGrant ?? record(input.result.progress).menuOrderWriteGrant;
  if (input.status==='processing' && grantValue!==undefined) {
    const grant=verifyRocketMenuOrderGrant(input.payload,grantValue);
    if (!grant) return Response.json({error:'rocket_order_grant_invalid'},{status:409});
    const {key,beforeOrder,order}=grant;
    const [row]=await sql`update local_bridge_commands
      set result=jsonb_set(result,'{rocketOrderGrants}',coalesce(result->'rocketOrderGrants','{}'::jsonb)
        || jsonb_build_object(${key}::text,${JSON.stringify({beforeOrder,order})}::jsonb),true),
        updated_at=now()
      where ${orderClaimSql(input)} and ${rocketOrderNoConcurrentWorkSql()}
        and not coalesce(result->'rocketOrderGrants' ? ${key},false) and not ${priorResultUnknownSql(key)}
      returning id`;
    if (row) return Response.json({ok:true,writeGranted:true});
    const [current]=await sql`select coalesce(result->'rocketOrderGrants' ? ${key},false) as duplicate,
      ${priorResultUnknownSql(key)} as unknown
      from local_bridge_commands where ${orderClaimSql(input)} and ${rocketOrderNoConcurrentWorkSql()}`;
    const error=current?.duplicate ? 'rocket_order_write_grant_already_issued'
      : current?.unknown ? 'rocket_order_prior_result_unknown' : 'rocket_order_claim_invalid';
    return Response.json({error},{status:409});
  }
  if (input.status==='processing') {
    const progress=record(input.result.progress);
    const completed=Number.isSafeInteger(progress.completed)?Number(progress.completed):0;
    const observed={phase:'verifying_order',completed:Math.min(Math.max(completed,0),input.payload.targets.length),total:input.payload.targets.length};
    const [row]=await sql`update local_bridge_commands set result=result||${JSON.stringify({progress:observed})}::jsonb,updated_at=now()
      where ${orderClaimSql(input)} returning id`;
    return row ? Response.json({ok:true}) : Response.json({error:'rocket_order_claim_invalid'},{status:409});
  }

  const complete=input.status==='succeeded';
  const verified=verifyRocketMenuOrderResult(input.payload,input.result,grants,complete);
  const status=complete && verified && verified.outcome!=='partial' ? 'succeeded' : 'failed';
  const unknown=Object.keys(grants).some(key=>!verified?.rocketOrderVerified[key]);
  // Once a grant is issued, only readback can prove a resulting save. Keep the
  // grant journal even if the worker loses the native response or the result is invalid.
  const error=unknown ? 'rocket_order_result_unknown'
    : complete && verified ? (status==='succeeded' ? '' : 'rocket_order_targets_blocked')
      : complete ? 'rocket_order_readback_mismatch'
        : input.error.match(/^rocket_[a-z0-9_]{1,120}$/)?.[0] ?? 'rocket_order_read_failed';
  const result={...(verified??{}),...(!complete ? {outcome:'failed'} : {}),rocketOrderGrants:grants};
  const [row]=await sql`update local_bridge_commands
    set status=${status},completed_at=now(),updated_at=now(),claim_expires_at=null,
      result=${JSON.stringify(result)}::jsonb,last_error=${error}
    where ${orderClaimSql(input)} and coalesce(result->'rocketOrderGrants','{}'::jsonb)=${JSON.stringify(grants)}::jsonb
    returning id`;
  if (!row) return Response.json({error:'rocket_order_claim_invalid'},{status:409});
  return Response.json({ok:true,status,error});
}
