import type {NeonQueryFunction} from '@neondatabase/serverless';
import { shimizuDemaeOrderSource } from './demae-order-only-references.ts';
import { rocketMenuOrderScope } from './rocket-menu-order-plan.ts';

export type StoreMenuPublicationApproval = {
  storeId: string;
  approvedAt: string;
  approvedBy: string;
  expectedCaptureId: string;
  queuedAt?: string;
};

type Sql = NeonQueryFunction<false, false>;
type SqlFragment = ReturnType<Sql>;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function storeMenuPublicationRequired(value: unknown) {
  const source=record(value);
  return source.id === shimizuDemaeOrderSource.sourceId
    && source.store_id === shimizuDemaeOrderSource.storeId;
}

export function storeMenuPublicationEnabled(value: unknown) {
  const source = record(value);
  const config = record(source.publish_config);
  const rocket = record(config.rocket_now);
  const demae = record(config.demae_can);
  return storeMenuPublicationRequired(source)
    && source.uber_store_uuid === shimizuDemaeOrderSource.uberStoreId
    && source.enabled === true && source.auto_publish === true
    && rocket.merchantId === rocketMenuOrderScope.merchantId && rocket.manualOnly !== true
    && demae.merchantId === shimizuDemaeOrderSource.merchantId && demae.manualOnly !== true
    && demae.menuPatternCode === shimizuDemaeOrderSource.menuPatternCode
    && demae.selectionPolicy === shimizuDemaeOrderSource.selectionPolicy;
}

// The aliases are fixed SQL fragments supplied by the caller. This guard is
// used alongside the worker's native route, lease, and write-grant checks.
export function storeMenuPublicationScopeSql(sql: Sql, {source, command}: {
  source: SqlFragment;
  command: SqlFragment;
}) {
  const shimizu = shimizuDemaeOrderSource;
  const payload = sql`${command}.payload`;
  const publication = sql`(${payload}->'storePublication')`;
  const config = sql`${source}.publish_config`;
  const rocket = sql`(${config}->'rocket_now')`;
  const demae = sql`(${config}->'demae_can')`;
  const review = sql`(${config}->'removalReview')`;
  const approval = sql`(${review}->'storePublication')`;

  return sql`coalesce((
    ${source}.id=${shimizu.sourceId}::uuid and ${source}.store_id=${shimizu.storeId}::uuid
    and ${source}.uber_store_uuid=${shimizu.uberStoreId} and ${source}.enabled and ${source}.auto_publish
    and ${command}.store_id=${source}.store_id and ${command}.command_type='publish_menu_changes'
    and ${payload}->'authoritativePublication'='true'::jsonb
    and ${payload}->>'sourceId'=${source}.id::text and ${payload}->>'brandId'=${source}.brand_id::text
    and ${payload}->>'storeId'=${source}.store_id::text and ${payload}->>'platformKey'=${command}.platform
    and ${payload}->>'revision'=${source}.revision::text and ${review}->>'revision'=${source}.revision::text
    and ${rocket}->'merchantId'=to_jsonb(${rocketMenuOrderScope.merchantId}::text)
    and ${rocket}->'manualOnly' is distinct from 'true'::jsonb
    and ${demae}->'merchantId'=to_jsonb(${shimizu.merchantId}::text)
    and ${demae}->'manualOnly' is distinct from 'true'::jsonb
    and ${demae}->'menuPatternCode'=to_jsonb(${shimizu.menuPatternCode}::text)
    and ${demae}->'selectionPolicy'=to_jsonb(${shimizu.selectionPolicy}::text)
    and (
      ${command}.platform='rocket_now' and ${payload}->'merchantId'=${rocket}->'merchantId'
      or ${command}.platform='demae_can' and ${payload}->'merchantId'=${demae}->'merchantId'
        and ${payload}->'menuPatternCode'=${demae}->'menuPatternCode'
        and ${payload}->'selectionPolicy'=${demae}->'selectionPolicy'
        and ${payload}->'draftPatternCode'=${demae}->'draftPatternCode'
    )
    and nullif(${review}->>'approvedAt','') is null and nullif(${review}->>'approvedBy','') is null
    and nullif(${approval}->>'approvedAt','') is not null and nullif(${approval}->>'approvedBy','') is not null
    and ${publication}->>'storeId'=${approval}->>'storeId' and ${approval}->>'storeId'=${source}.store_id::text
    and ${publication}->>'token'=nullif(${review}->>'token','')
    and ${publication}->>'hash'=nullif(${review}->>'hash','')
    and ${publication}->>'expectedCaptureId'=nullif(${approval}->>'expectedCaptureId','')
    and ${publication}->>'queuedAt'=nullif(${approval}->>'queuedAt','')
    and exists (
      select 1 from local_bridge_commands capture
      where capture.id=case when ${approval}->>'expectedCaptureId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        then (${approval}->>'expectedCaptureId')::uuid end
        and capture.store_id=${source}.store_id
        and capture.platform='uber_eats' and capture.command_type='capture_menu_snapshot'
        and capture.status='succeeded' and capture.completed_at is not null
        and capture.payload->'authoritativeSource'='true'::jsonb
        and capture.payload->>'sourceId'=${source}.id::text
        and capture.payload->>'expectedUberStoreUuid'=${source}.uber_store_uuid
    )
  ),false)`;
}

export function storeMenuPublicationCommandCurrentSql(sql: Sql, command = sql`local_bridge_commands`,
  {allowNormal = false}: {allowNormal?: boolean} = {}) {
  return sql`(
    ${allowNormal} and not (${command}.payload ? 'storePublication') and not exists (
      select 1 from menu_uber_sources s where s.enabled and s.store_id=${command}.store_id
        and (s.id::text=${command}.payload->>'sourceId' or s.brand_id::text=${command}.payload->>'brandId')
        and nullif(s.publish_config->'removalReview','null'::jsonb) is not null
    )
    or exists (
      select 1 from menu_uber_sources s
      where ${storeMenuPublicationScopeSql(sql, {source: sql`s`, command})}
    )
  )`;
}

// This exact failed group write can be reconciled by the ordinary Rocket
// preflight and compare-before-write path. Callers must still enforce current
// approval, job ordering, idle scope, and an explicit manual retry.
export function rocketStorePublicationTimeoutRetrySql(sql: Sql, command: SqlFragment) {
  const payload = sql`${command}.payload`;
  const timeout = `^merchant_menu_operation_failed:POST:/api/v1/merchant/web/catalog/stores/${rocketMenuOrderScope.merchantId}/options/([1-9][0-9]{0,15})/update:TimeoutError: signal timed out$`;
  const timedOutGroup = sql`substring(${command}.last_error from ${timeout})`;
  const mappingId = '^(?:sub_checkbox_([1-9][0-9]{0,15})_)?([1-9][0-9]{0,15})$';
  return sql`coalesce((
    ${command}.platform='rocket_now' and ${command}.command_type='publish_menu_changes'
    and ${command}.status='failed' and ${command}.attempts>0
    and ${command}.completed_at between now()-interval '24 hours' and now()
    and ${command}.result='{}'::jsonb
    and ${payload}->'storePublication'->'rocketReadbackVersion'='1'::jsonb
    and not (${payload} ? 'scopedRocketGroupRetryAt')
    and ${timedOutGroup} is not null
    and exists (
      with targets as (
        select target,
          case when jsonb_typeof(target->'mappings')='array' then target->'mappings' else '[]'::jsonb end as mappings
        from jsonb_array_elements(case when jsonb_typeof(${payload}->'targets')='array'
          then ${payload}->'targets' else '[]'::jsonb end) as target
      ), active as (
        select target,mappings from targets
        where target->'archived' is distinct from 'true'::jsonb
          and target->'quarantined' is distinct from 'true'::jsonb
      ), mapped as (
        select target,mappings,mapping,regexp_match(mapping->>'externalId',${mappingId}) as ids
        from active cross join lateral jsonb_array_elements(active.mappings) as mapping
      )
      select 1 where not exists (
        select 1 from targets where jsonb_typeof(target) is distinct from 'object'
          or coalesce(jsonb_typeof(target->'archived'),'boolean')<>'boolean'
          or coalesce(jsonb_typeof(target->'quarantined'),'boolean')<>'boolean'
      ) and not exists (
        select 1 from active where jsonb_array_length(mappings)=0
      ) and not exists (
        select 1 from mapped where jsonb_typeof(mapping->'externalId') is distinct from 'string'
          or jsonb_typeof(mapping->'externalParentId') is distinct from 'string'
          or ids is null or ids[2]::numeric>9007199254740991 or ids[1]::numeric>9007199254740991
      ) and (select count(*)=1 and bool_and(jsonb_array_length(mappings)=1) from mapped
        where target->>'kind'='option_group' and ids[2]=${timedOutGroup})
    )
  ),false)`;
}
