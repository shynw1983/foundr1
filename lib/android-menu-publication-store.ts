import { randomUUID } from "node:crypto";
import { sql } from "./db";
import { lockBridgeExecutionRoute } from "./bridge-execution-route";
import { nativePublicationName } from "./uber-menu-name-projection";
import { splitUberName } from "./uber-menu-authority";
import { demaeVpsConfirmedFailed, demaeVpsFullEnabledSql, shimizuDemaeVpsDeviceId } from "./demae-vps-execution";
import { androidMenuExternalId, androidMenuReceiptRule, androidMenuStoreId, androidMenuUberStoreId,
  type AndroidMenuPublication } from "./android-menu-publication";

const storeId = androidMenuStoreId;
const receiptRule = androidMenuReceiptRule;

type PlatformConfig = {
  merchantId?: string;
  menuPatternCode?: string;
  draftPatternCode?: string;
  draftCarrierItemCode?: string;
  excludedSourceKeys?: string[];
  quarantinedSourceKeys?: string[];
  androidExcludedSourceKeys?: string[];
  nameAdaptations?: Record<string, { verified?: boolean; targetId?: string; sourceName?: string; inputName?: string; name?: string }>;
};

export async function recordAndroidMenuPublication(input: AndroidMenuPublication, deviceId: string) {
  try {
    return await record(input, deviceId);
  } catch (error) {
    // Another identical request can win the transaction after this request's
    // initial read. Reconcile once so it receives the existing receipt.
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (code !== "22012" && code !== "23505") throw error;
    return record(input, deviceId);
  }
}

async function record(input: AndroidMenuPublication, deviceId: string) {
  const { platform, kind, uberId, nativeId, parentId, phase, evidence } = input;
  const parentKind = kind === "item" ? "category" : "option_group";
  const scopes = await sql`
    select s.id::text as "sourceId", s.brand_id::text as "brandId", s.revision, s.publish_config->${platform} as config,
      s.publish_config->'removalReview' as "removalReview", s.missing_keys as "missingKeys",
      p.id::text as "platformId", o.source_key as "sourceKey", o.target_id::text as "targetId",
      o.source_payload->>'name' as "sourceName", o.last_uber_price::float8 as price,
      parent.source_key as "parentKey", parent.target_id::text as "parentTargetId",
      a.status as "attemptStatus", a.external_id as "attemptExternalId", a.external_parent_id as "attemptParentId",
      receipt.id::text as "reservationId", receipt.captured_by_device_id::text as "reservationDeviceId", receipt.payload as "receipt"
    from menu_uber_sources s
    join menu_uber_objects o on o.source_id=s.id and o.kind=${kind} and o.uber_id=${uberId} and not o.archived
    join menu_uber_objects parent on parent.source_id=s.id and parent.kind=${parentKind} and not parent.archived
      and (case when o.kind='item' then
        o.source_payload->'categoryIds'=jsonb_build_array(parent.uber_id) and o.source_payload->>'attached'='true'
        else o.parent_uber_id=parent.uber_id end)
    join menu_external_platforms p on p.brand_id=s.brand_id and p.store_id is null
      and p.platform_key=${platform} and p.is_active
    left join menu_uber_creation_attempts a on a.source_id=s.id and a.platform=p.platform_key and a.source_key=o.source_key
    left join menu_platform_snapshots receipt on receipt.id=a.command_id and receipt.external_platform_id=p.id
      and receipt.store_id=s.store_id and receipt.brand_id=s.brand_id and receipt.rule_version=${receiptRule}
    where s.store_id::text=${storeId} and s.enabled and s.uber_store_uuid=${androidMenuUberStoreId}
      and not ('entity:' || o.uber_id = any(s.missing_keys))
      and not ((case when o.kind='item' then 'category:' else 'group:' end) || parent.uber_id = any(s.missing_keys))
      and not exists(
        select 1 from jsonb_array_elements(coalesce(s.publish_config->'removalReview'->'targets','[]'::jsonb)) t
        cross join lateral (select case when left(t->>'key',1)='[' then (t->>'key')::jsonb end as key) review
        where t->>'sourceKey' in (o.source_key,parent.source_key)
          or review.key=jsonb_build_array(o.source_key,o.target_id)
          or review.key=jsonb_build_array(parent.source_key,parent.target_id)
          or review.key->>0='entity' and review.key->>1=o.uber_id
          or review.key->>0=(case when o.kind='item' then 'category' else 'group' end)
            and review.key->>1=parent.uber_id and (review.key->>2 is null or review.key->>2=o.uber_id)
          or o.kind='item' and review.key->>0='section' and review.key->>2=parent.uber_id
      )
  `;
  if (scopes.length !== 1) throw Error("publication_source_conflict");
  const scope = scopes[0];
  const config = scope.config as PlatformConfig | null;
  if (!config || String(config.merchantId) !== (platform === "rocket_now" ? "118575" : "410649")
      || (platform === "demae_can" && (config.menuPatternCode !== "D8Ta" || !config.draftPatternCode
        || kind === "item" && nativeId === config.draftCarrierItemCode))
      || [config.excludedSourceKeys, config.quarantinedSourceKeys, config.androidExcludedSourceKeys]
        .some(list => list?.some(key => key === scope.sourceKey || key === scope.parentKey))
      || typeof scope.sourceName !== "string" || !scope.sourceName.trim()) throw Error("publication_source_conflict");

  const localized = splitUberName(scope.sourceName);
  const projected = nativePublicationName(platform, { kind, ...localized });
  const adaptation = config.nameAdaptations?.[scope.sourceKey];
  const expectedName = adaptation?.verified && adaptation.targetId === scope.targetId
    && adaptation.sourceName === localized.name && adaptation.inputName === projected ? adaptation.name : projected;
  // Only the first write grant needs the latest content. A recovered receipt
  // still proves the original write if source and parent identities match.
  if (phase === "reserve" && (!scope.attemptStatus || scope.attemptStatus === "rejected")
      && (evidence.name !== expectedName || evidence.price !== scope.price)) {
    throw Error("publication_source_content_changed");
  }

  const externalId = androidMenuExternalId(input);
  const prior = scope.receipt as Record<string, unknown> | null;
  const sameIntent = prior && scope.reservationDeviceId === deviceId
    && prior.sourceId === scope.sourceId && prior.sourceKey === scope.sourceKey && prior.targetId === scope.targetId
    && prior.parentTargetId === scope.parentTargetId && prior.platform === platform && prior.kind === kind
    && prior.uberId === uberId && prior.nativeId === nativeId && prior.parentId === parentId
    && prior.marker === evidence.marker && prior.name === evidence.name && prior.price === evidence.price
    && (prior.state === "aborted" || scope.attemptExternalId === externalId && scope.attemptParentId === parentId)
    && (!input.reservationId || scope.reservationId === input.reservationId);
  if (scope.attemptStatus === "identified" && (!sameIntent || prior?.state !== "completed")) {
    throw Error("publication_mapping_conflict");
  }
  if (scope.attemptStatus === "creating" && (!sameIntent || prior?.state !== "reserved")) {
    throw Error("publication_reservation_conflict");
  }
  if (phase === "abort" && sameIntent && scope.attemptStatus === "rejected" && prior?.state === "aborted") {
    return { ok: true, state: "aborted", writeGranted: false, nativeId, parentId, reservationId: scope.reservationId };
  }
  if (phase !== "reserve" && !sameIntent) throw Error("publication_reservation_required");

  const reservationId = phase === "reserve" && (!scope.attemptStatus || scope.attemptStatus === "rejected")
    ? randomUUID() : scope.reservationId;
  const result = (state: "reserved" | "completed" | "aborted", writeGranted = false) =>
    ({ ok: true, state, writeGranted, nativeId, parentId,
      ...(state !== "reserved" || writeGranted ? { reservationId } : {}) });

  const locks = [
    lockBridgeExecutionRoute(storeId),
    sql`select lock_menu_uber_revision(${scope.sourceId},${scope.revision})`,
    sql`select 1/count(*)::int from local_bridge_devices
      where id::text=${deviceId} and store_id::text=${storeId} and platform='rocket_now' and is_enabled`,
    sql`select 1/count(*)::int from menu_uber_sources s
      join menu_external_platforms p on p.brand_id=s.brand_id and p.id::text=${scope.platformId}
        and p.store_id is null and p.platform_key=${platform} and p.is_active
      where s.id::text=${scope.sourceId} and s.store_id::text=${storeId}
        and s.uber_store_uuid=${androidMenuUberStoreId} and s.publish_config->${platform}=${JSON.stringify(config)}::jsonb
        and coalesce(s.publish_config->'removalReview','null'::jsonb)=${JSON.stringify(scope.removalReview ?? null)}::jsonb
        and s.missing_keys=${scope.missingKeys}::text[]`,
  ];
  const parentGuard = sql`with parent_maps as (
      select m.target_id, m.brand_id, m.store_id, trim(token) as external_id
      from menu_platform_object_mappings m
      cross join lateral unnest(regexp_split_to_array(m.external_id, ',')) token
      where m.external_platform_id::text=${scope.platformId} and m.target_type=${parentKind}
        and (m.target_id::text=${scope.parentTargetId} or trim(token)=${parentId})
    )
    select 1/case when count(*)=1 and bool_and(target_id::text=${scope.parentTargetId}
      and brand_id::text=${scope.brandId} and (store_id is null or store_id::text=${storeId})
      and external_id=${parentId}) then 1 else 0 end from parent_maps`;
  const mappingGuard = (completed: boolean) => sql`with target_maps as (
      select m.*, trim(token) as token
      from menu_platform_object_mappings m
      cross join lateral unnest(regexp_split_to_array(m.external_id, ',')) token
      where m.external_platform_id::text=${scope.platformId} and m.target_type=${kind} and (
        m.target_id::text=${scope.targetId} or trim(token)=any(${[nativeId, externalId]}::text[])
        or (${platform === "rocket_now"} and trim(token) ~ ${"^sub_checkbox_[0-9]+_" + nativeId + "$"})
      )
    )
    select 1/case when ${completed} then case when count(*)=1 and bool_and(target_id::text=${scope.targetId}
      and brand_id::text=${scope.brandId} and (store_id is null or store_id::text=${storeId})
      and external_id=${externalId} and external_parent_id=${parentId}) then 1 else 0 end
      else case when count(*)=0 then 1 else 0 end end from target_maps`;
  const attemptGuard = (status: string) => sql`select 1/count(*)::int from menu_uber_creation_attempts
    where source_id::text=${scope.sourceId} and platform=${platform} and source_key=${scope.sourceKey}
      and status=${status} and command_id::text=${reservationId} and external_id=${externalId}
      and external_parent_id=${parentId}`;

  if (scope.attemptStatus === "identified") {
    if (phase === "abort") throw Error("publication_already_completed");
    await sql.transaction([...locks, parentGuard, mappingGuard(true), attemptGuard("identified")]);
    return result("completed");
  }
  if (phase === "abort") {
    await sql.transaction([...locks, attemptGuard("creating"),
      sql`update menu_uber_creation_attempts set status='rejected',external_id='',external_parent_id='',updated_at=now()
        where source_id::text=${scope.sourceId} and platform=${platform} and source_key=${scope.sourceKey}
          and command_id::text=${reservationId}`,
      sql`update menu_platform_snapshots set payload=payload || '{"state":"aborted"}'::jsonb
        where id::text=${reservationId}`,
    ]);
    return result("aborted");
  }
  if (phase === "reserve" && scope.attemptStatus === "creating") {
    await sql.transaction([...locks, parentGuard, mappingGuard(false), attemptGuard("creating")]);
    return result("reserved");
  }
  if (phase === "reserve") {
    const receipt = { state: "reserved", platform, kind, uberId, nativeId, parentId,
      sourceId: scope.sourceId, sourceKey: scope.sourceKey, targetId: scope.targetId,
      parentTargetId: scope.parentTargetId, reservedRevision: scope.revision, ...evidence };
    await sql.transaction([...locks, parentGuard, mappingGuard(false),
      sql`select 1/case when (
          ${platform}='demae_can' and ${demaeVpsFullEnabledSql(storeId)}
          and not exists (
            select 1 from local_bridge_commands failed
            where failed.store_id::text=${storeId} and failed.platform='demae_can'
              and failed.command_type='publish_menu_changes' and failed.status='failed'
              and failed.claimed_by_device_id::text=${shimizuDemaeVpsDeviceId} and failed.last_error=${demaeVpsConfirmedFailed}
              and failed.payload->>'sourceId'=${scope.sourceId}
              and failed.payload->>'revision'=${String(scope.revision)}
              and failed.result->'demaeVpsFailure'->>'state'='confirmed_failed'
              and not (failed.result ? 'demaeVpsWriteGrantedAt') and failed.completed_at>=now()-interval '24 hours'
              and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(failed.payload->'targets')='array'
                then failed.payload->'targets' else '[]'::jsonb end) target
                where target->>'sourceKey'=${scope.sourceKey} and target->>'targetId'=${scope.targetId}
                  and target->'archived'='false'::jsonb and target->'quarantined'='false'::jsonb)
              and not exists(select 1 from local_bridge_commands newer
                where newer.store_id=failed.store_id and newer.platform='demae_can'
                  and newer.command_type in ('publish_menu_changes','set_inventory_availability')
                  and (newer.status in ('pending','processing') or newer.completed_at>failed.completed_at))
          )) or exists(select 1 from local_bridge_commands
          where store_id::text=${storeId} and status='processing' and (
            command_type='reset_platform_connection'
            or platform=${platform} and command_type in ('publish_menu_changes','repair_menu_sync','set_inventory_availability')
          ))
          or exists(select 1 from menu_uber_creation_attempts a
            join menu_platform_snapshots r on r.id=a.command_id and r.rule_version=${receiptRule}
            where r.store_id::text=${storeId} and a.platform=${platform} and a.status='creating')
          or (${platform === "rocket_now"} and exists(select 1 from menu_uber_option_migrations m
            join menu_uber_sources s on s.id=m.source_id where s.store_id::text=${storeId}
              and m.platform='rocket_now' and m.state->>'phase'<>'complete'
              and coalesce(m.state->>'androidDeviceId','')<>'')) then 0 else 1 end`,
      sql`with saved as (
        insert into menu_uber_creation_attempts(source_id,platform,source_key,status,external_id,external_parent_id,command_id)
        values(${scope.sourceId},${platform},${scope.sourceKey},'creating',${externalId},${parentId},${reservationId})
        on conflict(source_id,platform,source_key) do update
          set status='creating',external_id=excluded.external_id,external_parent_id=excluded.external_parent_id,
            command_id=excluded.command_id,updated_at=now()
          where menu_uber_creation_attempts.status='rejected'
        returning 1
      ) select 1/count(*)::int from saved`,
      sql`insert into menu_platform_snapshots(id,brand_id,store_id,external_platform_id,snapshot_type,rule_version,
        payload,captured_by_device_id) values(${reservationId},${scope.brandId},${storeId},${scope.platformId},
        'pre_publish',${receiptRule},${JSON.stringify(receipt)}::jsonb,${deviceId})`,
    ]);
    return result("reserved", true);
  }

  const observation = { method: receiptRule, reservationId, nativeId, parentId,
    sourceId: scope.sourceId, sourceKey: scope.sourceKey, parentTargetId: scope.parentTargetId,
    name: evidence.name, price: evidence.price, stock: evidence.stock };
  await sql.transaction([...locks, parentGuard, mappingGuard(false), attemptGuard("creating"),
    sql`insert into menu_platform_object_mappings(brand_id,external_platform_id,target_type,target_id,
        external_id,external_parent_id,external_name,last_observed_state,last_verified_at)
      values(${scope.brandId},${scope.platformId},${kind},${scope.targetId},${externalId},${parentId},
        ${evidence.name},${JSON.stringify(observation)}::jsonb,now())`,
    sql`update menu_uber_creation_attempts set status='identified',updated_at=now()
      where source_id::text=${scope.sourceId} and platform=${platform} and source_key=${scope.sourceKey}
        and command_id::text=${reservationId}`,
    sql`update menu_platform_snapshots set snapshot_type='verification',captured_at=now(),
        payload=payload || jsonb_build_object('state','completed','readback',${JSON.stringify(observation)}::jsonb,
          'completedRevision',${Number(scope.revision)}::int)
      where id::text=${reservationId}`,
  ]);
  return result("completed");
}
