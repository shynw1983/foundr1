import {storeMenuPublicationScopeSql} from './uber-store-publication';
import { randomUUID } from 'node:crypto';
import { sql } from './db.ts';
import { shimizuDemaeOrderGroup, shimizuDemaeOrderSource } from './demae-order-only-references.ts';
import { lockBridgeExecutionRoute } from './bridge-execution-route';
import { androidMenuReceiptRule } from './android-menu-publication';

export const demaeFullVersion = 1;
export const shimizuDemaeVpsDeviceId = 'aacb9146-27e3-45cc-a0f6-102a7d99fb28';
export const demaeVpsScope = { ...shimizuDemaeOrderSource, shopId: shimizuDemaeOrderGroup.shopId, draftPatternCode: '0001' };
export const demaeVpsFullTypes = ['publish_menu_changes', 'set_inventory_availability', 'audit_inventory'];

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function hasDemaeVpsFullPolicy(policy: Record<string, unknown>) {
  const full = record(policy.vpsFull);
  return policy.manualOnly === false && full.version === demaeFullVersion && full.deviceId === shimizuDemaeVpsDeviceId;
}

// The one supported source and native account. Do not let one flag enable this
// path for another account, another store, or a desktop URI copied elsewhere.
export function demaeVpsSourceSql(storeId: string, enabled: boolean) {
  const scope = demaeVpsScope;
  return sql`exists (
    select 1 from menu_uber_sources s
    where s.id::text=${scope.sourceId} and s.store_id::text=${scope.storeId} and s.store_id::text=${storeId}
      and s.uber_store_uuid=${scope.uberStoreId} and s.enabled and s.auto_publish
      and s.publish_config->'demae_can'->>'merchantId'=${scope.merchantId}
      and s.publish_config->'demae_can'->>'menuPatternCode'=${scope.menuPatternCode}
      and s.publish_config->'demae_can'->>'draftPatternCode'=${scope.draftPatternCode}
      and s.publish_config->'demae_can'->>'selectionPolicy'=${scope.selectionPolicy}
      and s.publish_config->'demae_can'->'autoOrder'->>'shopId'=${scope.shopId}
      and (${!enabled} and s.publish_config->'demae_can'->'manualOnly'='true'::jsonb
        or s.publish_config->'demae_can'->'manualOnly'='false'::jsonb
        and s.publish_config->'demae_can'->'vpsFull'->'version'='1'::jsonb
        and s.publish_config->'demae_can'->'vpsFull'->>'deviceId'=${shimizuDemaeVpsDeviceId})
  )`;
}

export function demaeVpsFullEnabledSql(storeId: string) {
  return demaeVpsSourceSql(storeId, true);
}

export async function isShimizuDemaeVpsFull(storeId: string) {
  if (storeId !== demaeVpsScope.storeId) return false;
  const [row] = await sql`select ${demaeVpsFullEnabledSql(storeId)} as enabled`;
  return row?.enabled === true;
}

export function demaeVpsProbeEvidence(value: unknown) {
  const result = record(value);
  const scope = demaeVpsScope;
  return result.demaeFullVersion === demaeFullVersion && result.merchantId === scope.merchantId
    && result.shopId === scope.shopId && result.menuPatternCode === scope.menuPatternCode && result.draftPatternCode === scope.draftPatternCode
    && Number.isSafeInteger(result.itemCount) && Number(result.itemCount) > 0
    && Number.isSafeInteger(result.optionCount) && Number(result.optionCount) >= 0;
}

export function demaeVpsProbeEvidenceSql() {
  const scope = demaeVpsScope;
  return sql`probe.result->'demaeFullVersion'='1'::jsonb
    and probe.result->>'merchantId'=${scope.merchantId} and probe.result->>'shopId'=${scope.shopId}
    and probe.result->>'menuPatternCode'=${scope.menuPatternCode} and probe.result->>'draftPatternCode'=${scope.draftPatternCode}
    and jsonb_typeof(probe.result->'itemCount')='number' and probe.result->>'itemCount' ~ '^[1-9][0-9]*$'
    and jsonb_typeof(probe.result->'optionCount')='number' and probe.result->>'optionCount' ~ '^[0-9]+$'`;
}

export async function queueShimizuDemaeProbe() {
  const probeId=randomUUID();
  const storeId=demaeVpsScope.storeId;
  const [,rows]=await sql.transaction([
    lockBridgeExecutionRoute(storeId),
    sql`with eligible as (
      select executor.id from local_bridge_devices executor
      where executor.id::text=${shimizuDemaeVpsDeviceId}
        and executor.store_id::text=${storeId} and executor.platform='desktop_vps' and executor.is_enabled
        and executor.health_status->'demaeFullVersion'='1'::jsonb and executor.last_seen_at>=now()-interval '6 minutes'
        and ${demaeVpsSourceSql(storeId,false)}
        and not exists (select 1 from local_bridge_execution_routes where store_id::text=${storeId}
          and platform='demae_can' and execution_enabled)
        and not exists (select 1 from local_bridge_commands where store_id::text=${storeId}
          and platform='demae_can' and (status='processing'
            or status='pending' and command_type='bridge_read_probe' and created_at>=now()-interval '5 minutes'))
    ), queued as (
      insert into local_bridge_commands(id,store_id,platform,command_type,idempotency_key,payload)
      select ${probeId}::uuid,${storeId}::uuid,'demae_can','bridge_read_probe',${'bridge-read-probe:'+probeId},
        jsonb_build_object('deviceId',id::text) from eligible returning id
    )
    insert into local_bridge_execution_routes(store_id,platform,device_id,probe_command_id,execution_enabled)
    select ${storeId}::uuid,'demae_can',eligible.id,queued.id,false from eligible cross join queued
    on conflict(store_id,platform) do update set device_id=excluded.device_id,
      probe_command_id=excluded.probe_command_id,execution_enabled=false
    returning device_id::text,probe_command_id::text,execution_enabled`
  ]);
  return rows[0] ?? null;
}

export async function enableShimizuDemaeVps(probeId:string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(probeId)) return null;
  const scope=demaeVpsScope,storeId=scope.storeId;
  const [,rows]=await sql.transaction([
    lockBridgeExecutionRoute(storeId),
    sql`with eligible as materialized (
      select route.store_id,route.device_id,probe.id as probe_id
      from local_bridge_execution_routes route
      join local_bridge_devices executor on executor.id=route.device_id and executor.store_id=route.store_id
      join local_bridge_commands probe on probe.id=route.probe_command_id and probe.store_id=route.store_id and probe.platform=route.platform
      where route.store_id::text=${storeId} and route.platform='demae_can' and not route.execution_enabled
        and route.device_id::text=${shimizuDemaeVpsDeviceId} and executor.platform='desktop_vps' and executor.is_enabled
        and executor.health_status->'demaeFullVersion'='1'::jsonb and executor.last_seen_at>=now()-interval '6 minutes'
        and probe.id::text=${probeId} and probe.command_type='bridge_read_probe' and probe.status='succeeded'
        and probe.payload->>'deviceId'=executor.id::text and probe.claimed_by_device_id=executor.id
        and probe.completed_at>=now()-interval '30 minutes' and ${demaeVpsProbeEvidenceSql()}
        and ${demaeVpsSourceSql(storeId,false)}
        and not exists (select 1 from local_bridge_commands c where c.store_id=route.store_id
          and (c.platform='demae_can' or c.command_type='capture_menu_snapshot' and c.payload->>'sourceId'=${scope.sourceId})
          and (c.status='processing' or c.status='pending' and c.attempts>0))
        and not exists (select 1 from menu_uber_creation_attempts attempt
          join menu_platform_snapshots receipt on receipt.id=attempt.command_id and receipt.rule_version=${androidMenuReceiptRule}
          where receipt.store_id=route.store_id and attempt.platform='demae_can' and attempt.status='creating')
    ), cutover as (
      update menu_uber_sources s
      set publish_config=jsonb_set(s.publish_config,'{demae_can}',s.publish_config->'demae_can'
        || jsonb_build_object('manualOnly',false,'vpsFull',
          jsonb_build_object('version',${demaeFullVersion}::int,'deviceId',${shimizuDemaeVpsDeviceId}::text))),updated_at=now()
      from eligible
      where s.id::text=${scope.sourceId} and s.store_id=eligible.store_id and s.enabled and s.auto_publish
        and s.publish_config->'demae_can'->'manualOnly'='true'::jsonb
        and nullif(s.publish_config->'removalReview','null'::jsonb) is null
      returning s.store_id
    )
    update local_bridge_execution_routes route set execution_enabled=true
    from eligible,cutover where route.store_id=eligible.store_id and route.store_id=cutover.store_id
      and route.platform='demae_can' and route.device_id=eligible.device_id and route.probe_command_id=eligible.probe_id
    returning route.device_id::text,route.probe_command_id::text,route.execution_enabled`
  ]);
  return rows[0] ?? null;
}

export function mayClaimDemaeVpsSql(storeId: string, deviceId: string, capable: boolean) {
  const scope = demaeVpsScope;
  return sql`(${capable && deviceId === shimizuDemaeVpsDeviceId && storeId === scope.storeId}
    and local_bridge_commands.platform='demae_can'
    and exists (
      select 1 from local_bridge_execution_routes route
      join local_bridge_devices executor on executor.id=route.device_id and executor.store_id=route.store_id
      join local_bridge_commands probe on probe.id=route.probe_command_id and probe.store_id=route.store_id
        and probe.platform=route.platform and probe.command_type='bridge_read_probe'
        and probe.payload->>'deviceId'=executor.id::text
      where route.store_id=local_bridge_commands.store_id and route.platform='demae_can'
        and executor.id::text=${deviceId} and executor.platform='desktop_vps' and executor.is_enabled
        and executor.health_status->'demaeFullVersion'='1'::jsonb
        and (
          local_bridge_commands.command_type='bridge_read_probe' and probe.id=local_bridge_commands.id
            and not route.execution_enabled and ${demaeVpsSourceSql(storeId,false)}
          or local_bridge_commands.command_type=any(${demaeVpsFullTypes}::text[])
            and route.execution_enabled and ${demaeVpsFullEnabledSql(storeId)}
            and probe.status='succeeded' and probe.claimed_by_device_id=executor.id and probe.completed_at is not null
            and ${demaeVpsProbeEvidenceSql()}
        )
    )
    and (local_bridge_commands.command_type<>'publish_menu_changes' or (
      local_bridge_commands.payload->'authoritativePublication'='true'::jsonb
      and local_bridge_commands.payload->>'sourceId'=${scope.sourceId}
      and local_bridge_commands.payload->>'storeId'=${scope.storeId}
      and local_bridge_commands.payload->>'merchantId'=${scope.merchantId}
      and local_bridge_commands.payload->>'menuPatternCode'=${scope.menuPatternCode}
      and local_bridge_commands.payload->>'draftPatternCode'=${scope.draftPatternCode}
      and local_bridge_commands.payload->>'selectionPolicy'=${scope.selectionPolicy}
      and exists(select 1 from menu_uber_sources s where s.id::text=${scope.sourceId}
        and s.revision::text=local_bridge_commands.payload->>'revision'
        and (
          not (local_bridge_commands.payload ? 'storePublication')
            and nullif(s.publish_config->'removalReview','null'::jsonb) is null
          or ${storeMenuPublicationScopeSql(sql,{source:sql`s`,command:sql`local_bridge_commands`})}
        ))
    ))
  )`;
}

export const demaeVpsConfirmedFailed = 'demae_vps_confirmed_failed';
export const demaeVpsWriteResultUnknown = 'demae_vps_write_result_unknown';

function inventoryTargetOverlapSql(priorTargets: ReturnType<typeof sql>, nextTargets: ReturnType<typeof sql>) {
  const wrappedId=`^itemList_${demaeVpsScope.merchantId}([0-9A-Za-z_-]+)(?:true|false)$`;
  return sql`exists (
    select 1
    from jsonb_array_elements(case when jsonb_typeof(${priorTargets})='array' then ${priorTargets} else '[]'::jsonb end) prior
    join lateral jsonb_array_elements(case when jsonb_typeof(${nextTargets})='array' then ${nextTargets} else '[]'::jsonb end) next
      on prior->>'kind'=next->>'kind' and (prior->>'targetId'=next->>'targetId' or exists (
        select 1
        from jsonb_array_elements_text(case when jsonb_typeof(prior->'knownExternalIds')='array'
          then prior->'knownExternalIds' else '[]'::jsonb end) p(raw)
        cross join lateral unnest(string_to_array(p.raw,',')) p_id(native)
        cross join lateral jsonb_array_elements_text(case when jsonb_typeof(next->'knownExternalIds')='array'
          then next->'knownExternalIds' else '[]'::jsonb end) n(raw)
        cross join lateral unnest(string_to_array(n.raw,',')) n_id(native)
        where nullif(btrim(p_id.native),'') is not null and nullif(btrim(n_id.native),'') is not null
          and regexp_replace(btrim(p_id.native),${wrappedId},chr(92)||'1')
            =regexp_replace(btrim(n_id.native),${wrappedId},chr(92)||'1')
      ))
  )`;
}

// The pending-queue reconciler cannot supersede a claimed command. A newly
// accepted exact target intent therefore also fences its older pre-write grant.
export function currentDemaeVpsInventoryIntentSql() {
  return sql`(local_bridge_commands.command_type<>'set_inventory_availability' or not exists (
    select 1 from local_bridge_commands newer
    where newer.store_id=local_bridge_commands.store_id and newer.platform='demae_can'
      and newer.command_type='set_inventory_availability' and newer.id<>local_bridge_commands.id
      and newer.status in ('pending','processing','succeeded','failed')
      and newer.created_at>=local_bridge_commands.created_at
      and ${inventoryTargetOverlapSql(sql`newer.payload->'targets'`,sql`local_bridge_commands.payload->'targets'`)}
  ))`;
}

// A failed terminal ACK with an issued write grant and an expired claimed
// write are both ambiguous. A new run may read, but cannot write again while
// the earlier affected merchant write has no independent resolution.
export function noUnresolvedDemaeVpsWriteSql() {
  return sql`not exists (
    select 1 from local_bridge_commands unresolved
    where unresolved.store_id=local_bridge_commands.store_id and unresolved.platform='demae_can'
      and unresolved.id<>local_bridge_commands.id
      and unresolved.command_type in ('publish_menu_changes','set_inventory_availability')
      and unresolved.status='failed'
      and unresolved.last_error in (${demaeVpsWriteResultUnknown},'bridge_vps_write_result_unknown')
      and unresolved.result ? 'demaeVpsWriteGrantedAt'
      and (
        unresolved.command_type='publish_menu_changes'
        or local_bridge_commands.command_type<>'set_inventory_availability'
        or ${inventoryTargetOverlapSql(sql`unresolved.payload->'targets'`,sql`local_bridge_commands.payload->'targets'`)}
      )
  )`;
}

function scopedDemaePriceRetrySql() {
  const command=sql`local_bridge_commands`;
  const proof=sql`(${command}.result->'demaeVpsPublicPriceEvidence')`;
  const observed=sql`(${proof}->>'observedAt')`;
  // Older workers reported a denied grant as unknown. Allow one retry only
  // for an ungranted publication with an expired, all-held receipt.
  return sql`(
    not (${command}.payload ? 'scopedDemaePriceRetryAt')
    and exists (select 1 from local_bridge_devices executor
      where executor.id=${command}.claimed_by_device_id and executor.store_id=${command}.store_id
        and executor.is_enabled and executor.health_status->'demaeVpsGrantRecoveryVersion'='1'::jsonb
        and executor.last_seen_at>=now()-interval '6 minutes')
    and (
      (${command}.result ? 'demaeVpsGrantRejectedAt'
        and ${command}.last_error=${demaeVpsConfirmedFailed}
        and ${command}.result->'demaeVpsFailure'->>'state'='confirmed_failed'
        and ${command}.result->'demaeVpsFailure'->>'reason'='demae_vps_price_evidence_unverified')
      or (
        ${command}.last_error=${demaeVpsWriteResultUnknown}
        and ${command}.result->'demaeVpsFailure'->>'state'='write_result_unknown'
        and ${proof}->'version'='1'::jsonb and ${proof}->>'basis'='uber_public_delivery_card_base'
        and ${proof}->>'sourceId'=${command}.payload->>'sourceId' and ${proof}->>'storeId'=${command}.store_id::text
        and ${proof}->>'revision'=${command}.payload->>'revision'
        and case when pg_input_is_valid(${observed},'timestamp with time zone')
          then ${observed}::timestamptz between ${command}.claimed_at and ${command}.completed_at-interval '5 minutes'
          else false end
        and (select count(*)>0 and bool_and(coalesce(entry->>'status'='held',false))
          from jsonb_array_elements(case when jsonb_typeof(${proof}->'entries')='array'
            then ${proof}->'entries' else '[]'::jsonb end) entry)
      )
    )
  )`;
}

export function scopedDemaeVpsRetryReasonSql(storeId: string) {
  const command=sql`local_bridge_commands`;
  // The runtime still enforces its persisted merchant login cooldown.
  return sql`(case when
    ${command}.store_id::text=${storeId} and ${command}.platform='demae_can'
    and ${command}.command_type='publish_menu_changes' and ${command}.status='failed'
    and ${command}.result->'demaeVpsFailure'->'version'='1'::jsonb
    and not (${command}.result ? 'demaeVpsWriteGrantedAt')
    and ${command}.claimed_by_device_id::text=${shimizuDemaeVpsDeviceId}
    and ${command}.attempts>0 and ${command}.claimed_at is not null and ${command}.claim_expires_at is null
    and ${command}.completed_at between now()-interval '24 hours' and now()-interval '1 minute'
    and coalesce(${command}.payload->'pendingRemovals','[]'::jsonb)='[]'::jsonb
    and ${command}.payload ? 'storePublication'
    and ${mayClaimDemaeVpsSql(storeId,shimizuDemaeVpsDeviceId,true)}
    and ${noUnresolvedDemaeVpsWriteSql()}
    and not exists (
      select 1 from local_bridge_commands other
      where other.store_id=${command}.store_id and other.id<>${command}.id
        and (
          other.status in ('pending','processing')
            and (other.platform='demae_can' or other.payload->>'sourceId'=${command}.payload->>'sourceId')
          or other.platform='demae_can' and other.command_type='publish_menu_changes'
            and other.payload->>'sourceId'=${command}.payload->>'sourceId'
            and (other.created_at,other.id)>(${command}.created_at,${command}.id)
        )
    )
    then case
      when ${command}.last_error=${demaeVpsConfirmedFailed}
        and ${command}.result->'demaeVpsFailure'->>'state'='confirmed_failed'
        and ${command}.result->'demaeVpsFailure'->>'reason'='demae_can_login_cooldown'
        then 'demae_login_cooldown'
      when ${scopedDemaePriceRetrySql()} then 'demae_price_hold'
    end
  end)`;
}

export function demaeVpsFailure(error: string, value: unknown, granted: boolean) {
  const evidence = record(value);
  const confirmed = !granted && error === demaeVpsConfirmedFailed && evidence.version === demaeFullVersion
    && evidence.state === 'confirmed_failed' && typeof evidence.reason === 'string'
    && /^[a-z0-9_]{2,96}$/.test(evidence.reason);
  return confirmed
    ? { error: demaeVpsConfirmedFailed, evidence: { version:demaeFullVersion, state:'confirmed_failed', reason:evidence.reason } }
    : { error: demaeVpsWriteResultUnknown, evidence: { version:demaeFullVersion, state:'write_result_unknown' } };
}
