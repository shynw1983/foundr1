import { storeMenuPublicationCommandCurrentSql } from "../../../../../lib/uber-store-publication";
import { COMPETITOR_BRIDGE_SCHEDULE_MODULE } from "../../../../../lib/module-settings";
import { sql } from "../../../../../lib/db";
import { after } from "next/server";
import { notifyBridgeInventorySync, notifyBridgeMenuSync, notifyDemaeMenuOrderFallback, notifyDemaeVpsFallback } from "../../../../../lib/bridge-menu-sync-notifications";
import { notifyInventorySyncAttention } from "../../../../../lib/inventory-sync-notifications";
import { notifyUberItemsOutage, uberItemsOutageAck, uberItemsOutageAckPayloadSql } from "../../../../../lib/uber-items-outage-alert";
import { reconcileInventoryCommandsSql } from "../../../../../lib/inventory-command-supersession";
import { applyUberAvailabilitySync } from "../../../../../lib/inventory-manual-sync";
import { menuSyncIssue } from "../../../../../lib/menu-sync-status";
import { findRejectedMenuNameTargets } from "../../../../../lib/menu-name-adaptation";
import { mergePlatformSnapshotEntries } from "../../../../../lib/menu-platform-snapshot-merge";
import { ingestUberMenuSource } from "../../../../../lib/uber-menu-source-sync";
import { publishPublicMenuUpdatedEvent } from "../../../../../lib/order-realtime";
import { vpsBridgeWorkExists } from "../../../../../lib/bridge-idle-work";
import { lockBridgeExecutionRoute } from "../../../../../lib/bridge-execution-route";
import { demaeDesktopSyncCommands, demaeManualOnlySql, retirePendingDemaeCommands } from "../../../../../lib/bridge-manual-platform";
import { demaeMenuOrderCommand, demaeMenuOrderVersion, demaeMenuOrderV2, isDemaeMenuOrderClaimWindowSql, tokyoDemaeOrderDeviceId,
  demaeOrderWriteGrant, mayClaimDemaeMenuOrderSql, verifyDemaeMenuOrderResult, type DemaeMenuOrderPayload } from "../../../../../lib/demae-menu-order-command";
import { acknowledgeRocketOrder, mayClaimRocketOrderSql, rocketMenuOrderCommand, rocketMenuOrderVersion,
  rocketOrderNoConcurrentWorkSql, sweepRocketMenuOrders, tokyoRocketOrderDeviceId } from "../../../../../lib/rocket-menu-order-command";
import type { RocketMenuOrderPayload } from "../../../../../lib/rocket-menu-order-plan";
import { demaeFullVersion, demaeVpsScope, demaeVpsFullEnabledSql, demaeVpsProbeEvidence, demaeVpsProbeEvidenceSql,
  demaeVpsFullTypes, demaeVpsConfirmedFailed, demaeVpsFailure, demaeVpsWriteResultUnknown, mayClaimDemaeVpsSql, noUnresolvedDemaeVpsWriteSql,
  currentDemaeVpsInventoryIntentSql, shimizuDemaeVpsDeviceId } from "../../../../../lib/demae-vps-execution";
import { applyShimizuDemaePublicPriceEvidence } from "../../../../../desktop-bridge/src/demae-public-price-policy.mjs";
import { androidMenuReceiptRule } from "../../../../../lib/android-menu-publication";
import { authorizeLocalBridge } from "../../../../../lib/local-bridge-auth";
import { annotateTraffic, withTrafficDiagnostics } from "../../../../../lib/foundr1-traffic-diagnostics";
import { applyCompetitorBridgeSnapshot } from "../../../../../lib/competitor-bridge-snapshot";
import {
  publishBridgeCommandAvailable,
  publishBridgeCommandUpdated,
  publishBridgeInventoryUpdated
} from "../../../../../lib/local-bridge-realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const vpsPlatforms = ["uber_eats", "rocket_now"];
const vpsSyncCommands = ["set_inventory_availability", "audit_inventory", "publish_menu_changes", "capture_menu_snapshot"];
const vpsWriteCommands = ["set_inventory_availability", "publish_menu_changes"];

function verifiedExecutionProbe() {
  return sql`probe.id = route.probe_command_id
    and probe.store_id = route.store_id and probe.platform = route.platform
    and probe.command_type = 'bridge_read_probe' and probe.status = 'succeeded'
    and probe.claimed_by_device_id = route.device_id
    and probe.payload->>'deviceId' = route.device_id::text
    and probe.completed_at is not null`;
}

function commandForWorker(row: Record<string,unknown> | undefined, capable: boolean) {
  if (!row || row.platform!=='demae_can' || !capable
    || ![...demaeVpsFullTypes,'bridge_read_probe'].includes(String(row.type))) return row ?? null;
  return {...row,payload:{...row.payload as Record<string,unknown>,demaeFullVersion}};
}

function cleanText(value: unknown, maxLength = 1000) {
  return String(value ?? "").trim().slice(0, maxLength);
}

async function authorize(request: Request) {
  const params = new URL(request.url).searchParams;
  const storeId = cleanText(params.get("storeId"), 80);
  const authorization = await authorizeLocalBridge(request, storeId, [
    "uber_eats", "rocket_now", "demae_can", "desktop", "desktop_vps"
  ]);
  const isVps = authorization.devicePlatform === "desktop_vps";
  const platformMode = cleanText(params.get("platformMode"), 20);
  const isDesktop = authorization.devicePlatform === "desktop" || isVps;
  return {
    storeId,
    isDesktop,
    isVps,
    supportsUber: isDesktop || ["", "uber_eats", "dual", "all"].includes(platformMode),
    supportsRocket: isDesktop || ["rocket_now", "dual", "all"].includes(platformMode),
    supportsDemae: isDesktop && !isVps,
    supportsDemaeFull: isVps && storeId===demaeVpsScope.storeId && authorization.deviceId===shimizuDemaeVpsDeviceId
      && params.get("demaeFullVersion")===String(demaeFullVersion),
    supportsDemaeOrder: authorization.devicePlatform === 'desktop_vps' && authorization.deviceId===tokyoDemaeOrderDeviceId
      && params.get('demaeMenuOrderVersion') === String(demaeMenuOrderVersion),
    supportsDemaeOrderV2: authorization.devicePlatform === 'desktop_vps' && authorization.deviceId===tokyoDemaeOrderDeviceId
      && params.get('demaeMenuOrderV2') === String(demaeMenuOrderV2),
    supportsRocketOrder: isVps && authorization.deviceId===tokyoRocketOrderDeviceId
      && params.get('rocketMenuOrderVersion') === String(rocketMenuOrderVersion),
    ...authorization
  };
}


async function updateMenuPublishBatch(batchId: string) {
  if (!batchId) return;
  await sql`
    update menu_publish_batches batches
    set
      status = case
        when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status in ('queued', 'pending', 'processing', 'retrying')) then 'processing'
        when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status = 'failed')
          and exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status = 'succeeded') then 'partially_succeeded'
        when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status = 'failed') then 'failed'
        else 'succeeded'
      end,
      completed_at = case
        when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status in ('queued', 'pending', 'processing', 'retrying')) then null
        else now()
      end,
      updated_at = now()
    where batches.id = ${batchId}
  `;
}

async function reconcileMenuPublishBatches(storeId: string) {
  await sql`
    update menu_publish_batches batches
    set status = case
      when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status in ('queued', 'pending', 'processing', 'retrying')) then 'processing'
      when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status = 'failed')
        and exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status = 'succeeded') then 'partially_succeeded'
      when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status = 'failed') then 'failed'
      else 'succeeded'
    end,
    completed_at = case
      when exists (select 1 from menu_change_sync_tasks tasks where tasks.publish_batch_id = batches.id and tasks.status in ('queued', 'pending', 'processing', 'retrying')) then null
      else now()
    end,
    updated_at = now()
    where batches.store_id::text = ${storeId}
      and batches.status in ('queued', 'processing')
  `;
}

async function applyMenuPublishResult(input: {
  commandId: string;
  storeId: string;
  platform: string;
  payload: Record<string, unknown>;
  result: Record<string, unknown>;
}) {
  const batchId = cleanText(input.payload.batchId, 80);
  const brandId = cleanText(input.payload.brandId, 80);
  const ruleVersion = cleanText(input.payload.ruleVersion, 80);
  const platformRows = await sql`
    select id::text
    from menu_external_platforms
    where brand_id::text = ${brandId} and store_id is null and platform_key = ${input.platform}
    limit 1
  `;
  const externalPlatformId = String(platformRows[0]?.id ?? "");
  const snapshot = input.result.snapshot && typeof input.result.snapshot === "object"
    ? input.result.snapshot as Record<string, unknown>
    : {};
  if (externalPlatformId && (Array.isArray(snapshot.items) || Array.isArray(snapshot.options))) {
    await sql`
      insert into menu_platform_snapshots (
        brand_id, store_id, external_platform_id, snapshot_type, rule_version, payload, captured_at
      ) values (
        ${brandId}, null, ${externalPlatformId}, 'verification', ${ruleVersion}, ${JSON.stringify(snapshot)}::jsonb, now()
      )
    `;
    const baselineRows = await sql`
      select payload
      from menu_platform_snapshots
      where brand_id = ${brandId} and store_id is null and external_platform_id = ${externalPlatformId}
        and snapshot_type = 'baseline'
      order by captured_at desc
      limit 1
    `;
    const previous = baselineRows[0]?.payload && typeof baselineRows[0].payload === "object"
      ? baselineRows[0].payload as Record<string, unknown>
      : {};
    const mergedSnapshot = {
      ...previous,
      items: mergePlatformSnapshotEntries(previous.items, snapshot.items),
      options: mergePlatformSnapshotEntries(previous.options, snapshot.options),
      complete: previous.complete !== false,
      missingTargets: Array.isArray(previous.missingTargets) ? previous.missingTargets : []
    };
    await sql`
      insert into menu_platform_snapshots (
        brand_id, store_id, external_platform_id, snapshot_type, rule_version, payload, captured_at
      ) values (
        ${brandId}, null, ${externalPlatformId}, 'baseline', ${ruleVersion}, ${JSON.stringify(mergedSnapshot)}::jsonb, now()
      )
    `;
    const observed = [
      ...(Array.isArray(snapshot.items) ? snapshot.items.map((entry) => ({ targetType: "item", entry })) : []),
      ...(Array.isArray(snapshot.options) ? snapshot.options.map((entry) => ({ targetType: "option", entry })) : [])
    ];
    for (const value of observed) {
      const entry = value.entry && typeof value.entry === "object" ? value.entry as Record<string, unknown> : {};
      const targetId = cleanText(entry.targetId, 80);
      const externalId = cleanText(entry.externalId, 240);
      if (!targetId || !externalId) continue;
      await sql`
        insert into menu_platform_object_mappings (
          brand_id, store_id, external_platform_id, target_type, target_id,
          external_id, external_parent_id, external_name, last_observed_state, last_verified_at, updated_at
        ) values (
          ${brandId}, null, ${externalPlatformId}, ${value.targetType}, ${targetId},
          ${externalId}, ${cleanText(entry.externalParentId, 240)}, ${cleanText(entry.name, 500)},
          ${JSON.stringify(entry)}::jsonb, now(), now()
        )
        on conflict (external_platform_id, target_type, external_id) do update set
          target_id = case when menu_platform_object_mappings.target_id = excluded.target_id
            then excluded.target_id else null end,
          external_parent_id = excluded.external_parent_id,
          external_name = excluded.external_name,
          last_observed_state = excluded.last_observed_state,
          last_verified_at = now(),
          updated_at = now()
      `;
    }
  }
  await sql`
    update menu_change_sync_tasks
    set status = 'succeeded', phase = 'verified', verified_at = now(), completed_at = now(),
      completion_note = 'Bridge で反映・回読検証済み', error_code = '', error_detail = '', updated_at = now()
    where command_id = ${input.commandId}
  `;
  const publishedChanges = Array.isArray(input.payload.changes) ? input.payload.changes : [];
  for (const value of publishedChanges) {
    const change = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const targetId = cleanText(change.targetId, 80);
    if (!targetId || !externalPlatformId) continue;
    await sql`
      update menu_change_sync_tasks
      set status = 'completed', completed_at = now(), verified_at = now(),
        completion_note = 'Bridge 配信で解消済み', updated_at = now()
      where brand_id = ${brandId} and store_id is null and external_platform_id = ${externalPlatformId}
        and target_id::text = ${targetId} and status = 'pending'
    `;
  }
  await updateMenuPublishBatch(batchId);
}

async function applyMenuSnapshotResult(input: {
  storeId: string;
  platform: string;
  payload: Record<string, unknown>;
  result: Record<string, unknown>;
}) {
  const brandId = cleanText(input.payload.brandId, 80);
  const ruleVersion = cleanText(input.payload.ruleVersion, 80);
  const snapshot = input.result.snapshot && typeof input.result.snapshot === "object"
    ? input.result.snapshot as Record<string, unknown>
    : {};
  if (!brandId || (!Array.isArray(snapshot.items) && !Array.isArray(snapshot.options))) {
    throw new Error("menu_snapshot_result_invalid");
  }
  const platformRows = await sql`
    select id::text
    from menu_external_platforms
    where brand_id::text = ${brandId} and store_id is null and platform_key = ${input.platform}
    limit 1
  `;
  const externalPlatformId = String(platformRows[0]?.id ?? "");
  if (!externalPlatformId) throw new Error("menu_snapshot_platform_missing");
  await sql`
    insert into menu_platform_snapshots (
      brand_id, store_id, external_platform_id, snapshot_type, rule_version, payload, captured_at
    ) values (
      ${brandId}, null, ${externalPlatformId}, 'baseline', ${ruleVersion}, ${JSON.stringify(snapshot)}::jsonb, now()
    )
  `;
  const observed = [
    ...(Array.isArray(snapshot.items) ? snapshot.items.map((entry) => ({ targetType: "item", entry })) : []),
    ...(Array.isArray(snapshot.options) ? snapshot.options.map((entry) => ({ targetType: "option", entry })) : [])
  ];
  await sql`
    update menu_platform_import_candidates
    set status = 'not_seen', updated_at = now()
    where external_platform_id = ${externalPlatformId} and status = 'pending'
  `;
  for (const value of observed) {
    const entry = value.entry && typeof value.entry === "object" ? value.entry as Record<string, unknown> : {};
    const targetId = cleanText(entry.targetId, 80);
    const externalId = cleanText(entry.externalId, 240);
    if (!externalId) continue;
    if (!targetId) {
      await sql`
        insert into menu_platform_import_candidates (
          brand_id, store_id, external_platform_id, target_type, external_id,
          external_parent_id, observed_name, observed_payload, status, last_seen_at, updated_at
        ) values (
          ${brandId}, null, ${externalPlatformId}, ${value.targetType}, ${externalId},
          ${cleanText(entry.externalParentId, 240)}, ${cleanText(entry.name, 500)},
          ${JSON.stringify(entry)}::jsonb, 'pending', now(), now()
        )
        on conflict (external_platform_id, target_type, external_id) do update set
          external_parent_id = excluded.external_parent_id,
          observed_name = excluded.observed_name,
          observed_payload = excluded.observed_payload,
          status = case when menu_platform_import_candidates.status = 'not_seen' then 'pending' else menu_platform_import_candidates.status end,
          last_seen_at = now(),
          updated_at = now()
      `;
      continue;
    }
    await sql`
      insert into menu_platform_object_mappings (
        brand_id, store_id, external_platform_id, target_type, target_id,
        external_id, external_parent_id, external_name, last_observed_state, last_verified_at, updated_at
      ) values (
        ${brandId}, null, ${externalPlatformId}, ${value.targetType}, ${targetId},
        ${externalId}, ${cleanText(entry.externalParentId, 240)}, ${cleanText(entry.name, 500)},
        ${JSON.stringify(entry)}::jsonb, now(), now()
      )
      on conflict (external_platform_id, target_type, external_id) do update set
        target_id = case when menu_platform_object_mappings.target_id = excluded.target_id
          then excluded.target_id else null end,
        external_parent_id = excluded.external_parent_id,
        external_name = excluded.external_name,
        last_observed_state = excluded.last_observed_state,
        last_verified_at = now(),
        updated_at = now()
    `;
  }
}

async function handleGet(request: Request) {
  const authorization = await authorize(request);
  if (!authorization.authorized || !authorization.storeId) {
    return Response.json({ error: "Unauthorized bridge token." }, { status: 401 });
  }
  annotateTraffic({ storeId: authorization.deviceId ? authorization.storeId : undefined, action: "claim" });
  const mayClaimDemaeOrder = mayClaimDemaeMenuOrderSql(authorization.deviceId,authorization.supportsDemaeOrder,authorization.supportsDemaeOrderV2);
  const mayClaimDemaeVps = mayClaimDemaeVpsSql(authorization.storeId,authorization.deviceId,authorization.supportsDemaeFull);
  const scopedRocketReadbackAvailable=sql`(platform<>'rocket_now'
    or payload->'storePublication'->'rocketReadbackVersion' is distinct from '1'::jsonb
    or exists(select 1 from local_bridge_devices d where d.id::text=${authorization.deviceId}
      and d.store_id=local_bridge_commands.store_id and d.is_enabled and d.health_status->'storePublicationReadbackVersion'='1'::jsonb))`;
  const activeDemaeVps = demaeVpsFullEnabledSql(authorization.storeId);
  const scopedDemaeOrder = sql`(command_type=${demaeMenuOrderCommand} and ${mayClaimDemaeOrder})`;
  const mayClaimRocketOrder=mayClaimRocketOrderSql(authorization.deviceId,authorization.supportsRocketOrder);
  const scopedRocketOrder=sql`(command_type=${rocketMenuOrderCommand} and ${mayClaimRocketOrder})`;

  if (authorization.deviceId) {
    const touchDevice = sql`
      update local_bridge_devices
      set last_seen_at = now(), updated_at = now()
      where id::text = ${authorization.deviceId}
        and (
          last_seen_at is null
          or last_seen_at < now() - interval '5 minutes'
        )
    `;
    if (authorization.isVps) {
      // A fresh, store-scoped snapshot can prove that neither a claim nor any
      // reconciliation below has work. A subsequent enqueue still wakes the worker.
      const [queue] = await sql`
        with seen as (${touchDevice})
        select ${vpsBridgeWorkExists(authorization.storeId)} as "needsReconciliation"
      `;
      if (queue?.needsReconciliation === false) {
        annotateTraffic({ result: "empty", jobs: 0 });
        return Response.json({ command: null }, { headers: { "Cache-Control": "no-store" } });
      }
    } else {
      await touchDevice;
    }
  }

  const vpsSweepPlatforms = authorization.isVps ? (await sql`
    select route.platform from local_bridge_execution_routes route
    join local_bridge_commands probe on ${verifiedExecutionProbe()}
    where route.store_id::text = ${authorization.storeId}
      and route.device_id::text = ${authorization.deviceId} and route.execution_enabled
      and (route.platform = any(${vpsPlatforms}::text[]) or (
        route.platform='demae_can' and ${authorization.supportsDemaeFull}
        and ${activeDemaeVps} and ${demaeVpsProbeEvidenceSql()}))
  `).map(row => String(row.platform)) : [];

  await sql`update local_bridge_commands
      set status='failed', last_error='bridge_probe_expired', completed_at=now(), updated_at=now()
      where store_id::text=${authorization.storeId} and command_type='bridge_read_probe'
        and (not ${authorization.isVps} or ((platform = any(${vpsPlatforms}::text[]) or platform='demae_can' and ${authorization.supportsDemaeFull}) and payload->>'deviceId' = ${authorization.deviceId}))
        and ((status='pending' and created_at<now()-interval '5 minutes')
          or (status='processing' and claim_expires_at<now()))`;

  if (!authorization.isVps || vpsSweepPlatforms.length) {

    if (!authorization.isVps) await sql`update local_bridge_commands set status='failed',last_error=case when command_type='reset_platform_connection' then 'connection_recovery_expired' else 'menu_sync_recovery_expired' end,completed_at=now(),updated_at=now()
      where store_id::text=${authorization.storeId} and command_type in ('inspect_menu_sync','repair_menu_sync','reset_platform_connection')
        and ((status='pending' and created_at<now()-interval '5 minutes') or (status='processing' and claim_expires_at<now()))`;

    // Inventory synchronization belongs exclusively to the desktop bridge. The
    // tablet bridges remain dedicated to order operations so inventory changes
    // can never navigate an order-taking tablet away from its operational page.

    const expiredMenuCommands = await sql`
      update local_bridge_commands
      set
        status = 'failed',
        claimed_by_device_id = null,
        claimed_at = null,
        claim_expires_at = null,
        completed_at = coalesce(completed_at, now()),
        last_error = case when platform='demae_can' and status='processing' and result ? 'demaeVpsWriteGrantedAt'
          then ${demaeVpsWriteResultUnknown} else 'Bridge command expired before execution.' end,
        updated_at = now()
      where store_id::text = ${authorization.storeId}
        and (not ${authorization.isVps} or (platform = any(${vpsSweepPlatforms}::text[]) and command_type = any(${vpsSyncCommands}::text[])))
        and (
          (platform = 'uber_eats' and ${authorization.supportsUber})
          or (platform = 'rocket_now' and ${authorization.supportsRocket})
          or (platform = 'demae_can' and (${authorization.supportsDemae} or ${authorization.supportsDemaeFull}))
        )
        and (
          (${authorization.isDesktop} and command_type in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe'))
          or (${authorization.isDesktop} = false and command_type not in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe', ${demaeMenuOrderCommand}, ${rocketMenuOrderCommand}))
        )
        and status in ('pending', 'processing')
        and command_type not in (${demaeMenuOrderCommand},${rocketMenuOrderCommand})
        -- Only server-validated manual retries renew the bounded execution
        -- window. Inventory's locked retry writes manualRetryAt; available_at,
        -- updated_at and heartbeats never renew it. Keep original created_at
        -- for exact-target intent ordering and business-day/history membership.
        -- The same epoch guards ACK selection and progress lease renewal below.
        and greatest(created_at,case when payload->>'authoritativePublication'='true'
          then (payload->'manualRetryHistory'->-1->>'at')::timestamptz
          else null end,case when command_type='set_inventory_availability'
            and jsonb_typeof(payload->'manualRetryAt')='string'
            and payload->>'manualRetryAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
            and pg_input_is_valid(payload->>'manualRetryAt','timestamp with time zone')
          then case when (payload->>'manualRetryAt')::timestamptz between created_at and now()
            then (payload->>'manualRetryAt')::timestamptz else null end
          else null end) < now() - interval '2 hours'
      returning id::text, command_type, status
    `;

    const unknownVpsWrite = sql`command_type = any(${vpsWriteCommands}::text[]) and exists (
      select 1 from local_bridge_devices device
      where device.id = local_bridge_commands.claimed_by_device_id and device.platform = 'desktop_vps'
    )`;
    const timedOutMenuCommands = await sql`
      update local_bridge_commands
      set
        status = case when (${unknownVpsWrite}) or (command_type in ('publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot') and attempts >= 3) or attempts >= 5 then 'failed' else 'pending' end,
        available_at = case when (command_type in ('publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot') and attempts >= 3) or attempts >= 5 then available_at else now() end,
        claimed_by_device_id = null,
        claimed_at = null,
        claim_expires_at = null,
        last_error = case
          when (${unknownVpsWrite}) and platform='demae_can' and result ? 'demaeVpsWriteGrantedAt'
            then ${demaeVpsWriteResultUnknown}
          when (${unknownVpsWrite}) then 'bridge_vps_write_result_unknown'
          when (command_type in ('publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot') and attempts >= 3) or attempts >= 5 then coalesce(nullif(last_error, ''), 'Bridge command timed out.')
          else last_error
        end,
        completed_at = case when (${unknownVpsWrite}) then now() else completed_at end,
        updated_at = now()
      where store_id::text = ${authorization.storeId}
        and (not ${authorization.isVps} or (platform = any(${vpsSweepPlatforms}::text[]) and command_type = any(${vpsSyncCommands}::text[])))
        and (
          (platform = 'uber_eats' and ${authorization.supportsUber})
          or (platform = 'rocket_now' and ${authorization.supportsRocket})
          or (platform = 'demae_can' and (${authorization.supportsDemae} or ${authorization.supportsDemaeFull}))
        )
        and (
          (${authorization.isDesktop} and command_type in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe'))
          or (${authorization.isDesktop} = false and command_type not in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe', ${demaeMenuOrderCommand}, ${rocketMenuOrderCommand}))
        )
        and status = 'processing'
        and command_type <> 'reset_platform_connection'
        and command_type not in (${demaeMenuOrderCommand},${rocketMenuOrderCommand})
        and claim_expires_at < now()
      returning id::text, command_type, status
    `;

    await sql`
      update menu_change_sync_tasks tasks
      set
        status = case commands.status when 'pending' then case when commands.attempts > 0 then 'retrying' else 'queued' end when 'processing' then 'processing' when 'failed' then 'failed' else tasks.status end,
        phase = case commands.status when 'pending' then case when commands.attempts > 0 then 'retrying' else 'queued' end when 'processing' then 'processing' when 'failed' then 'failed' else tasks.phase end,
        attempts = commands.attempts,
        error_detail = commands.last_error,
        completed_at = case when commands.status = 'failed' then coalesce(tasks.completed_at, now()) else tasks.completed_at end,
        updated_at = now()
      from local_bridge_commands commands
      where tasks.command_id = commands.id
        and commands.store_id::text = ${authorization.storeId}
        and (not ${authorization.isVps} or commands.platform = any(${vpsSweepPlatforms}::text[]))
        and commands.command_type in ('publish_menu_changes', 'capture_menu_snapshot')
        and tasks.status in ('queued', 'pending', 'processing', 'retrying')
        and commands.status in ('pending', 'processing', 'failed')
    `;
    await reconcileMenuPublishBatches(authorization.storeId);
    const failedMenuCommands = [...expiredMenuCommands, ...timedOutMenuCommands]
      .filter(command => command.command_type === "publish_menu_changes" && command.status === "failed");
    if (failedMenuCommands.length) {
      const storeId = authorization.storeId;
      after(async () => {
        for (const command of failedMenuCommands) {
          await notifyBridgeMenuSync(storeId, String(command.id))
            .catch(() => console.error("bridge_menu_sync_timeout_notification_failed", command.id));
        }
      });
    }
    // A source-owned menu must never be overwritten by an old OS-led batch,
    // including a retry queued before authority mode was enabled.
    await sql`update local_bridge_commands c set status='failed',last_error='uber_authority_superseded_publication',completed_at=now(),updated_at=now() from menu_uber_sources s where c.store_id=s.store_id and c.store_id::text=${authorization.storeId} and s.enabled=true and c.payload->>'brandId'=s.brand_id::text and c.command_type='publish_menu_changes' and c.status='pending' and (not ${authorization.isVps} or c.platform = any(${vpsSweepPlatforms}::text[])) and (c.payload->>'authoritativePublication' is distinct from 'true' or c.payload->>'revision' is distinct from s.revision::text)`;

    if (authorization.isDesktop) {
      await sql.query(reconcileInventoryCommandsSql, [authorization.storeId, authorization.isVps ? vpsSweepPlatforms : [
        ...(authorization.supportsUber ? ["uber_eats"] : []),
        ...(authorization.supportsRocket ? ["rocket_now"] : []),
        ...(authorization.supportsDemae ? ["demae_can"] : [])
      ]]);
    }
    await sql`
      update menu_change_sync_tasks tasks
      set status = 'failed', phase = 'timeout', error_code = 'bridge_timeout',
        error_detail = 'Bridge command expired before execution.', is_retryable = true,
        completed_at = now(), updated_at = now()
      from local_bridge_commands commands
      where tasks.command_id = commands.id
        and commands.store_id::text = ${authorization.storeId}
        and (not ${authorization.isVps} or commands.platform = any(${vpsSweepPlatforms}::text[]))
        and commands.status = 'failed'
        and commands.last_error = 'Bridge command expired before execution.'
        and tasks.status in ('queued', 'processing', 'retrying')
    `;
  }

  const existing = await sql`
    select
      id::text,
      platform,
      command_type as type,
      payload,
      attempts
    from local_bridge_commands
    where store_id::text = ${authorization.storeId}
      and (
        (platform = 'uber_eats' and ${authorization.supportsUber})
        or (platform = 'rocket_now' and ${authorization.supportsRocket})
        or (platform = 'demae_can' and ${authorization.supportsDemae} and not ${activeDemaeVps})
        or ${mayClaimDemaeVps}
      )
      and (
        (${authorization.isDesktop} and command_type in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe'))
        or (${authorization.isDesktop} = false and command_type not in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe', ${demaeMenuOrderCommand}, ${rocketMenuOrderCommand}))
      )
      and status = 'processing'
      and (command_type<>'publish_menu_changes' or not (payload ? 'storePublication')
        or (${storeMenuPublicationCommandCurrentSql(sql)} and ${scopedRocketReadbackAvailable} and (platform<>'demae_can' or ${mayClaimDemaeVps})))
      and command_type not in (${demaeMenuOrderCommand},${rocketMenuOrderCommand})
      and (not ${authorization.isVps} or command_type = 'bridge_read_probe' or command_type = any(${vpsSyncCommands}::text[]))
      and (
        claimed_by_device_id::text = ${authorization.deviceId}
        or (${authorization.deviceId} = '' and claimed_by_device_id is null)
      )
      and claim_expires_at >= now()
      and (command_type <> 'reset_platform_connection' or (
        ${authorization.isDesktop} and ${authorization.deviceId || ''} <> ''
        and payload->>'deviceId'=${authorization.deviceId || ''}
        and exists(select 1 from local_bridge_devices recovery_device
          where recovery_device.id::text=${authorization.deviceId || ''}
            and recovery_device.store_id=local_bridge_commands.store_id
            and recovery_device.platform='desktop' and recovery_device.is_enabled=true
            and recovery_device.health_status->>'connectionRecoveryVersion'='1')
        and (select count(*) from local_bridge_devices sole_device where sole_device.store_id=local_bridge_commands.store_id
          and sole_device.platform='desktop' and sole_device.is_enabled=true)=1
        and not exists(select 1 from local_bridge_commands busy where busy.store_id=local_bridge_commands.store_id
          and busy.id<>local_bridge_commands.id and busy.status='processing')
      ))
    order by claimed_at
    limit 1
  `;
  if (existing[0]) {
    annotateTraffic({ result: "work", platform: String(existing[0].platform ?? ""), jobs: 1 });
    return Response.json({ command: commandForWorker(existing[0],authorization.supportsDemaeFull) });
  }

  const [, retiredDemae, ,rows] = await sql.transaction([
    lockBridgeExecutionRoute(authorization.storeId),
    authorization.isDesktop ? retirePendingDemaeCommands(authorization.storeId) : sql`select 1 where false`,
    authorization.deviceId===tokyoRocketOrderDeviceId ? sweepRocketMenuOrders(authorization.storeId) : sql`select 1 where false`,
    sql`
    update local_bridge_commands
    set
      status = 'processing',
      attempts = attempts + 1,
      claimed_by_device_id = ${authorization.deviceId || null}::uuid,
      claimed_at = now(),
      -- A command can have been planned before Android finalized a live
      -- mapping, even if its enqueue committed later. Attach only the same
      -- verified target/parent from this source and only to an empty slot.
      payload = case when command_type = 'publish_menu_changes' and platform in ('rocket_now','demae_can')
        and payload->>'authoritativePublication' = 'true' and jsonb_typeof(payload->'targets') = 'array'
        then coalesce((
          select jsonb_set(local_bridge_commands.payload, '{targets}', jsonb_agg(case when receipt.mapping is null then target
            else jsonb_set(target, '{mappings}', jsonb_build_array(receipt.mapping)) end order by ordinal))
          from jsonb_array_elements(local_bridge_commands.payload->'targets') with ordinality as targets(target, ordinal)
          left join lateral (
            select jsonb_agg(jsonb_build_object('externalId',m.external_id,'externalParentId',m.external_parent_id))->0 as mapping
            from menu_platform_object_mappings m join menu_external_platforms p on p.id=m.external_platform_id
            where target->'mappings'='[]'::jsonb and target->>'archived'='false' and target->>'quarantined'='false'
              and m.target_id::text=target->>'targetId' and m.target_type=target->>'kind'
              and m.brand_id::text=local_bridge_commands.payload->>'brandId'
              and (m.store_id is null or m.store_id=local_bridge_commands.store_id)
              and p.is_active and p.store_id is null and p.platform_key=local_bridge_commands.platform
              and m.last_observed_state->>'method'=${androidMenuReceiptRule}
              and m.last_observed_state->>'sourceId'=local_bridge_commands.payload->>'sourceId'
              and m.last_observed_state->>'sourceKey'=target->>'sourceKey'
              and m.last_observed_state->>'parentTargetId'=target->>'parentId'
            having count(*)=1
          ) receipt on true
          having count(receipt.mapping)>0
        ), payload) else payload end,
      claim_expires_at = now() + case
        when command_type in ('inspect_menu_sync','repair_menu_sync','reset_platform_connection','bridge_read_probe') then interval '5 minutes'
        when command_type in (${demaeMenuOrderCommand},${rocketMenuOrderCommand}) then interval '5 minutes'
        when command_type in ('audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot') then interval '30 minutes'
        when command_type = 'set_inventory_availability'
          and (${authorization.isDesktop} or platform = 'rocket_now') then interval '15 minutes'
        else interval '2 minutes'
      end,
      updated_at = now()
    where id = (
      select id
      from local_bridge_commands
      where store_id::text = ${authorization.storeId}
        and (
          (platform = 'uber_eats' and ${authorization.supportsUber})
          or (platform = 'rocket_now' and ${authorization.supportsRocket})
          or (platform = 'demae_can' and ${authorization.supportsDemae} and not ${activeDemaeVps})
          or ${scopedDemaeOrder}
          or ${mayClaimDemaeVps}
        )
        and (
          (${authorization.isDesktop} and command_type in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe'))
          or (${authorization.isDesktop} = false and command_type not in ('set_inventory_availability', 'audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot', 'inspect_menu_sync', 'repair_menu_sync', 'reset_platform_connection', 'bridge_read_probe', ${demaeMenuOrderCommand}, ${rocketMenuOrderCommand}))
          or ${scopedDemaeOrder}
          or ${scopedRocketOrder}
        )
        and (not ${authorization.isVps} or command_type = 'bridge_read_probe' or command_type = any(${vpsSyncCommands}::text[]) or ${scopedDemaeOrder} or ${scopedRocketOrder})
        and (command_type <> 'bridge_read_probe' or (
          payload->>'deviceId' = ${authorization.deviceId} and created_at >= now() - interval '5 minutes'
        ))
        and (${scopedDemaeOrder} or ${scopedRocketOrder} or ${mayClaimDemaeVps} or not ${authorization.isDesktop} or coalesce((
          select case
            when local_bridge_commands.command_type = 'bridge_read_probe' then
              route.device_id::text = ${authorization.deviceId} and route.probe_command_id = local_bridge_commands.id
            when executor.platform = 'desktop_vps' and (
              not route.execution_enabled or not (local_bridge_commands.command_type = any(${vpsSyncCommands}::text[]))
            ) then not ${authorization.isVps}
            when executor.platform = 'desktop_vps' then
              route.device_id::text = ${authorization.deviceId} and probe.id is not null
            else route.device_id::text = ${authorization.deviceId}
          end
          from local_bridge_execution_routes route
          join local_bridge_devices executor on executor.id = route.device_id and executor.store_id = route.store_id
          left join local_bridge_commands probe on ${verifiedExecutionProbe()}
          where route.store_id = local_bridge_commands.store_id and route.platform = local_bridge_commands.platform
        ), not ${authorization.isVps} and command_type <> 'bridge_read_probe'))
        and status = 'pending'
        and (command_type<>'publish_menu_changes' or not (payload ? 'storePublication')
        or (${storeMenuPublicationCommandCurrentSql(sql)} and ${scopedRocketReadbackAvailable} and (platform<>'demae_can' or ${mayClaimDemaeVps})))
        and (command_type <> ${demaeMenuOrderCommand} or (attempts=0 and ${isDemaeMenuOrderClaimWindowSql()} and not exists (
          select 1 from local_bridge_commands concurrent
          where concurrent.store_id=local_bridge_commands.store_id and concurrent.platform='demae_can'
            and concurrent.status='processing' and concurrent.claim_expires_at>=now()
        )))
        and (command_type<>${rocketMenuOrderCommand} or (attempts=0
          and created_at>=now()-interval '10 minutes' and ${rocketOrderNoConcurrentWorkSql()}))
        and (platform<>'rocket_now' or not exists(select 1 from local_bridge_commands active_order
          where active_order.store_id=local_bridge_commands.store_id and active_order.platform='rocket_now'
            and active_order.command_type=${rocketMenuOrderCommand} and active_order.status='processing'
            and active_order.claim_expires_at>=now()))
        and (platform<>'demae_can' or command_type<>all(${demaeDesktopSyncCommands}::text[])
          or not ${demaeManualOnlySql(authorization.storeId)} or ${mayClaimDemaeVps})
        and (not ${mayClaimDemaeVps} or not exists (
          select 1 from local_bridge_commands concurrent
          where concurrent.store_id=local_bridge_commands.store_id and concurrent.platform='demae_can'
            and concurrent.id<>local_bridge_commands.id and concurrent.status='processing' and concurrent.claim_expires_at>=now()
        ))
        and (command_type <> 'reset_platform_connection' or (
        ${authorization.isDesktop} and ${authorization.deviceId || ''} <> ''
        and payload->>'deviceId'=${authorization.deviceId || ''}
        and exists(select 1 from local_bridge_devices recovery_device
          where recovery_device.id::text=${authorization.deviceId || ''}
            and recovery_device.store_id=local_bridge_commands.store_id
            and recovery_device.platform='desktop' and recovery_device.is_enabled=true
            and recovery_device.health_status->>'connectionRecoveryVersion'='1')
        and (select count(*) from local_bridge_devices sole_device where sole_device.store_id=local_bridge_commands.store_id
          and sole_device.platform='desktop' and sole_device.is_enabled=true)=1
        and not exists(select 1 from local_bridge_commands busy where busy.store_id=local_bridge_commands.store_id
          and busy.id<>local_bridge_commands.id and busy.status='processing')
      ))
        and (command_type not in ('inspect_menu_sync','repair_menu_sync') or (
          payload->'recovery'->>'deviceId'=${authorization.deviceId}
          and exists(select 1 from local_bridge_devices recovery_device where recovery_device.id::text=${authorization.deviceId}
            and recovery_device.is_enabled=true and recovery_device.health_status->>'menuSyncRecoveryVersion'='1')
          and not exists(select 1 from local_bridge_commands busy where busy.store_id=local_bridge_commands.store_id
            and busy.id<>local_bridge_commands.id and busy.status='processing')
        ))
        and available_at <= now()
        and attempts < 5
        and (not ${authorization.isDesktop} or not exists (
          select 1 from local_bridge_commands active_claim
          where active_claim.store_id = local_bridge_commands.store_id
            and active_claim.claimed_by_device_id::text = ${authorization.deviceId}
            and active_claim.status = 'processing' and active_claim.claim_expires_at >= now()
        ))
        and (
          command_type <> 'capture_competitor_menu_snapshot'
          or payload->>'syncSource' is distinct from 'scheduled'
          or not exists (
            select 1 from module_settings
            where scope_key = 'global' and module_key = ${COMPETITOR_BRIDGE_SCHEDULE_MODULE}
              and settings->'enabled' = 'false'::jsonb
          )
        )
        and (platform <> 'rocket_now' or command_type not in ('publish_menu_changes','set_inventory_availability','reset_platform_connection',${rocketMenuOrderCommand})
          or not exists (
            select 1 from menu_uber_option_migrations migration
            join menu_uber_sources source on source.id=migration.source_id
            where source.store_id=local_bridge_commands.store_id and migration.platform='rocket_now'
              and migration.state->>'phase'<>'complete' and coalesce(migration.state->>'androidDeviceId','')<>''
          ))
        and (platform not in ('rocket_now','demae_can')
          or command_type not in ('publish_menu_changes','repair_menu_sync','set_inventory_availability','reset_platform_connection',${demaeMenuOrderCommand},${rocketMenuOrderCommand})
          or not exists (
            select 1 from menu_uber_creation_attempts attempt
            join menu_platform_snapshots receipt on receipt.id=attempt.command_id
            where receipt.store_id=local_bridge_commands.store_id and receipt.rule_version=${androidMenuReceiptRule}
              and attempt.platform=local_bridge_commands.platform and attempt.status='creating'
              and (local_bridge_commands.command_type<>'set_inventory_availability' or exists (
                select 1 from jsonb_array_elements(case when jsonb_typeof(local_bridge_commands.payload->'targets')='array'
                  then local_bridge_commands.payload->'targets' else '[]'::jsonb end) target
                where target->>'targetId'=receipt.payload->>'targetId' and target->>'kind'=receipt.payload->>'kind'
              ))
          ))
      order by
        case when command_type='bridge_read_probe' then 0 else 1 end,
        case when command_type='reset_platform_connection' then -1 else 0 end,
        case when payload->>'syncSource' = 'scheduled' then 1 else 0 end,
        case platform
          when 'uber_eats' then 0
          when 'rocket_now' then 1
          when 'demae_can' then 2
          else 3
        end,
        case when command_type=${rocketMenuOrderCommand} then 1 else 0 end,
        created_at
      for update skip locked
      limit 1
    )
    returning
      id::text,
      platform,
      command_type as type,
      payload,
      attempts
  `]);
  if (retiredDemae.length) await reconcileMenuPublishBatches(authorization.storeId);
  if (rows[0]?.type === "publish_menu_changes") {
    const commandId = String(rows[0].id);
    const storeId = authorization.storeId;
    after(() => notifyBridgeMenuSync(storeId, commandId, authorization.isVps ? "VPS" : "Mac")
      .catch(() => console.error("bridge_menu_sync_start_notification_failed", commandId)));
  }
  annotateTraffic(rows[0] ? { result: "work", platform: String(rows[0].platform ?? ""), jobs: 1 } : { result: "empty", jobs: 0 });
  return Response.json({ command: commandForWorker(rows[0],authorization.supportsDemaeFull) }, {
    headers: { "Cache-Control": "no-store" }
  });
}

async function handlePost(request: Request) {
  const authorization = await authorize(request);
  if (!authorization.authorized || !authorization.storeId) {
    return Response.json({ error: "Unauthorized bridge token." }, { status: 401 });
  }
  annotateTraffic({ storeId: authorization.deviceId ? authorization.storeId : undefined, action: "ack" });
  if (authorization.deviceId) {
    await sql`
      update local_bridge_devices
      set last_seen_at = now(), updated_at = now()
      where id::text = ${authorization.deviceId}
        and (
          last_seen_at is null
          or last_seen_at < now() - interval '5 minutes'
        )
    `;
  }
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const commandId = cleanText(body.commandId, 80);
  let status = cleanText(body.status, 40);
  let error = cleanText(body.error, 1000);
  const result = body.result && typeof body.result === "object"
    ? { ...body.result as Record<string, unknown> }
    : {};
  // Name recovery records belong to the server. A Bridge response must never
  // replace the native rejection/identity proof used by a later manual retry.
  delete result.nameAdaptationDiagnostic;
  delete result.nameAdaptation;
  delete result.demaeOrderWriteGrantedAt;
  delete result.demaeOrderWriteGrant;
  delete result.rocketOrderGrants;
  delete result.rocketOrderVerified;
  delete result.demaeVpsWriteGrantedAt;
  delete result.demaeVpsGrantRejectedAt;
  delete result.demaeVpsPublicPriceEvidence;
  delete result.demaeVpsStagingReadbacks;
  const suppliedDemaePriceEvidence=result.demaeVpsPriceEvidence;
  delete result.demaeVpsPriceEvidence;
  const requestedDemaeVpsGrant=(result.demaeVpsWriteGuard as Record<string,unknown>|undefined)?.version===demaeFullVersion;
  delete result.demaeVpsWriteGuard;
  const suppliedDemaeVpsFailure=result.demaeVpsFailure;
  delete result.demaeVpsFailure;
  if (!commandId || !["processing", "succeeded", "failed"].includes(status)) {
    return Response.json({ error: "Invalid command acknowledgement." }, { status: 400 });
  }

  const mayClaimDemaeOrder = mayClaimDemaeMenuOrderSql(authorization.deviceId,authorization.supportsDemaeOrder,authorization.supportsDemaeOrderV2);
  const mayClaimDemaeVps = mayClaimDemaeVpsSql(authorization.storeId,authorization.deviceId,authorization.supportsDemaeFull);
  const scopedRocketReadbackAvailable=sql`(platform<>'rocket_now'
    or payload->'storePublication'->'rocketReadbackVersion' is distinct from '1'::jsonb
    or exists(select 1 from local_bridge_devices d where d.id::text=${authorization.deviceId}
      and d.store_id=local_bridge_commands.store_id and d.is_enabled and d.health_status->'storePublicationReadbackVersion'='1'::jsonb))`;
  const activeDemaeVps = demaeVpsFullEnabledSql(authorization.storeId);
  const mayClaimRocketOrder=mayClaimRocketOrderSql(authorization.deviceId,authorization.supportsRocketOrder);
  const commandRows = await sql`
    select command_type as "commandType", platform, payload, attempts,claimed_at::text as "claimedAt",
      result->'rocketOrderGrants' as "rocketOrderGrants",
      result ? 'demaeOrderWriteGrantedAt' as "writeGranted",result->'demaeOrderWriteGrant' as "writeGrant",
      result->'demaeVpsPublicPriceEvidence' as "demaeVpsPublicPriceEvidence",
      result ? 'demaeVpsWriteGrantedAt' as "demaeVpsWriteGranted",
      result ? 'demaeVpsGrantRejectedAt' as "demaeVpsGrantRejected", (${mayClaimDemaeVps}) as "isDemaeVps"
    from local_bridge_commands
    where id::text = ${commandId}
      and store_id::text = ${authorization.storeId}
      and status = 'processing'
      and claimed_at is not null
      and (command_type <> 'reset_platform_connection' or (
        ${authorization.isDesktop} and ${authorization.deviceId || ''} <> ''
        and payload->>'deviceId'=${authorization.deviceId || ''}
        and exists(select 1 from local_bridge_devices recovery_device
          where recovery_device.id::text=${authorization.deviceId || ''}
            and recovery_device.store_id=local_bridge_commands.store_id
            and recovery_device.platform='desktop' and recovery_device.is_enabled=true
            and recovery_device.health_status->>'connectionRecoveryVersion'='1')
        and (select count(*) from local_bridge_devices sole_device where sole_device.store_id=local_bridge_commands.store_id
          and sole_device.platform='desktop' and sole_device.is_enabled=true)=1
        and not exists(select 1 from local_bridge_commands busy where busy.store_id=local_bridge_commands.store_id
          and busy.id<>local_bridge_commands.id and busy.status='processing')
      ))
      and (command_type<>'reset_platform_connection' or (claim_expires_at>=now() and claimed_at>now()-interval '5 minutes'))
      and greatest(created_at,case when payload->>'authoritativePublication'='true'
        then (payload->'manualRetryHistory'->-1->>'at')::timestamptz
        else null end,case when command_type='set_inventory_availability'
          and jsonb_typeof(payload->'manualRetryAt')='string'
          and payload->>'manualRetryAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
          and pg_input_is_valid(payload->>'manualRetryAt','timestamp with time zone')
        then case when (payload->>'manualRetryAt')::timestamptz between created_at and now()
          then (payload->>'manualRetryAt')::timestamptz else null end
        else null end) + interval '2 hours' > now()
      and (command_type<>'publish_menu_changes' or not (payload ? 'storePublication')
        or (${storeMenuPublicationCommandCurrentSql(sql)} and ${scopedRocketReadbackAvailable} and (platform<>'demae_can' or ${mayClaimDemaeVps})))
      and (
        ${authorization.deviceId} = ''
        or claimed_by_device_id::text = ${authorization.deviceId}
      )
      and (command_type <> 'bridge_read_probe' or (
        claimed_by_device_id::text = ${authorization.deviceId} and claim_expires_at >= now()
      ))
      and (command_type <> ${demaeMenuOrderCommand} or (
        claimed_by_device_id::text=${authorization.deviceId} and claim_expires_at>=now()
        and ${mayClaimDemaeOrder}
      ))
      and (command_type<>${rocketMenuOrderCommand} or (
        claimed_by_device_id::text=${authorization.deviceId} and claim_expires_at>=now() and ${mayClaimRocketOrder}
      ))
      and (platform<>'demae_can' or command_type=${demaeMenuOrderCommand}
        or not ${activeDemaeVps} or ${mayClaimDemaeVps})
      and (not ${authorization.isVps} or (
        claim_expires_at >= now() and ((platform = any(${vpsPlatforms}::text[])
          and (command_type = 'bridge_read_probe' or command_type = any(${vpsSyncCommands}::text[])))
          or (command_type=${demaeMenuOrderCommand} and ${mayClaimDemaeOrder})
          or (command_type=${rocketMenuOrderCommand} and ${mayClaimRocketOrder}) or ${mayClaimDemaeVps})
      ))
    limit 1
  `;
  if (!commandRows[0]) return Response.json({ error: "Command is no longer claimable." }, { status: 409 });
  annotateTraffic({ platform: String(commandRows[0].platform ?? "") });
  if (commandRows[0].commandType===rocketMenuOrderCommand) {
    const response=await acknowledgeRocketOrder({
      commandId,storeId:authorization.storeId,deviceId:authorization.deviceId,claimedAt:String(commandRows[0].claimedAt),
      mayClaim:mayClaimRocketOrder,payload:commandRows[0].payload as RocketMenuOrderPayload,
      status,result,grants:commandRows[0].rocketOrderGrants,error
    });
    if (response.ok && status!=="processing") {
      const receipt=await response.clone().json() as { status:string;error:string };
      await publishBridgeCommandUpdated(authorization.storeId,{id:commandId,platform:"rocket_now",status:receipt.status,error:receipt.error})
        .catch(() => undefined);
    }
    return response;
  }
  const isDemaeVps=commandRows[0].isDemaeVps===true && commandRows[0].commandType!=='bridge_read_probe';
  if (suppliedDemaePriceEvidence!==undefined) {
    if (!isDemaeVps || status!=='processing' || commandRows[0].commandType!=='publish_menu_changes' || requestedDemaeVpsGrant)
      return Response.json({error:'demae_vps_price_evidence_denied'},{status:409});
    try {applyShimizuDemaePublicPriceEvidence(commandRows[0].payload,suppliedDemaePriceEvidence,{now:Date.now(),write:true});}
    catch {return Response.json({error:'demae_vps_price_evidence_unverified'},{status:409});}
    const proof=JSON.stringify(suppliedDemaePriceEvidence);
    const updated=await sql`update local_bridge_commands
      set result=result || jsonb_build_object('demaeVpsPublicPriceEvidence',${proof}::jsonb),updated_at=now()
      where id::text=${commandId} and store_id::text=${authorization.storeId} and status='processing'
        and claimed_at=${String(commandRows[0].claimedAt)}::timestamptz and attempts=${Number(commandRows[0].attempts)}
        and claimed_by_device_id::text=${authorization.deviceId} and claim_expires_at>=now()
        and ${mayClaimDemaeVps}
        and (not (result ? 'demaeVpsPublicPriceEvidence') or result->'demaeVpsPublicPriceEvidence'=${proof}::jsonb)
        and not (result ? 'demaeVpsWriteGrantedAt') and not (result ? 'demaeVpsGrantRejectedAt')
      returning id`;
    return updated.length===1 ? Response.json({ok:true,priceEvidenceAccepted:true})
      : Response.json({error:'demae_vps_price_evidence_changed'},{status:409});
  }
  if (requestedDemaeVpsGrant) {
    if (!isDemaeVps || status!=='processing' || !vpsWriteCommands.includes(String(commandRows[0].commandType)))
      return Response.json({error:'demae_vps_write_grant_denied'},{status:409});
    if (commandRows[0].commandType==='publish_menu_changes') {
      try {applyShimizuDemaePublicPriceEvidence(commandRows[0].payload,commandRows[0].demaeVpsPublicPriceEvidence,{now:Date.now(),write:true});}
      catch {
        const evidence=commandRows[0].demaeVpsPublicPriceEvidence;
        const proof=evidence==null ? null : JSON.stringify(evidence);
        // Record a conclusive denial for this claim. A concurrent or duplicate
        // request cannot turn the same denied claim into a merchant write.
        const [,denied]=await sql.transaction([
          lockBridgeExecutionRoute(authorization.storeId),
          sql`update local_bridge_commands set result=result||jsonb_build_object('demaeVpsGrantRejectedAt',
            coalesce(result->'demaeVpsGrantRejectedAt',to_jsonb(now()))),updated_at=now()
            where id::text=${commandId} and store_id::text=${authorization.storeId} and status='processing'
              and claimed_at=${String(commandRows[0].claimedAt)}::timestamptz and attempts=${Number(commandRows[0].attempts)}
              and claimed_by_device_id::text=${authorization.deviceId} and claim_expires_at>=now()
              and ${mayClaimDemaeVps} and not (result ? 'demaeVpsWriteGrantedAt')
              and result->'demaeVpsPublicPriceEvidence' is not distinct from ${proof}::jsonb
            returning id`
        ]);
        return Response.json(denied.length===1
          ? {error:'demae_vps_price_evidence_unverified',writeGranted:false}
          : {error:'demae_vps_write_grant_denied'}, {status:409});
      }
    }
    const [, granted]=await sql.transaction([
      lockBridgeExecutionRoute(authorization.storeId),
      sql`update local_bridge_commands set result=result || jsonb_build_object('demaeVpsWriteGrantedAt',now()),updated_at=now()
        where id::text=${commandId} and store_id::text=${authorization.storeId} and status='processing'
          and claimed_at=${String(commandRows[0].claimedAt)}::timestamptz and attempts=${Number(commandRows[0].attempts)}
          and claimed_by_device_id::text=${authorization.deviceId} and claim_expires_at>=now()
          and not (result ? 'demaeVpsWriteGrantedAt' or result ? 'demaeVpsGrantRejectedAt') and ${mayClaimDemaeVps}
          and ${noUnresolvedDemaeVpsWriteSql()}
          and ${currentDemaeVpsInventoryIntentSql()}
          and not exists(select 1 from menu_uber_creation_attempts attempt
            join menu_platform_snapshots receipt on receipt.id=attempt.command_id and receipt.rule_version=${androidMenuReceiptRule}
            where receipt.store_id=local_bridge_commands.store_id and attempt.platform='demae_can' and attempt.status='creating')
        returning id`
    ]);
    return granted.length===1 ? Response.json({ok:true,writeGranted:true})
      : Response.json({error:'demae_vps_write_grant_denied'},{status:409});
  }
  if (commandRows[0].commandType==='bridge_read_probe' && commandRows[0].isDemaeVps===true
      && status==='succeeded' && !demaeVpsProbeEvidence(result)) {
    return Response.json({error:'demae_vps_probe_scope_invalid'},{status:409});
  }
  if (commandRows[0].commandType === 'bridge_read_probe' && status === 'succeeded'
    && (!Number.isSafeInteger(result.itemCount) || Number(result.itemCount) < 1
      || !Number.isSafeInteger(result.optionCount) || Number(result.optionCount) < 0)) {
    return Response.json({ error: "Invalid bridge probe result." }, { status: 400 });
  }

  if (String(commandRows[0].commandType)==='reset_platform_connection') {
    if(!authorization.isDesktop||!authorization.deviceId)return Response.json({error:'Desktop recovery required.'},{status:403});
    const recovered=result.connectionRecovered===true&&result.inventoryChanged===false;
    const verifiedAt=typeof result.verifiedAt==='string'?result.verifiedAt:'';
    const verifiedTime=Date.parse(verifiedAt),claimedTime=Date.parse(String(commandRows[0].claimedAt??'')),now=Date.now();
    if(status==='succeeded'&&(!recovered||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[.]\d{3}Z$/.test(verifiedAt)
      ||!Number.isFinite(verifiedTime)||new Date(verifiedTime).toISOString()!==verifiedAt
      ||!Number.isFinite(claimedTime)||verifiedTime<claimedTime||verifiedTime>now+30000||verifiedTime<now-300000)) {
      return Response.json({error:'connection_recovery_verification_missing'},{status:409});
    }
    // A connection check cannot persist arbitrary native payloads or imply an
    // inventory write. Only independently reported connection proof is saved.
    for(const key of Object.keys(result))delete result[key];
    if(status==='succeeded')Object.assign(result,{connectionRecovered:true,inventoryChanged:false,verifiedAt});
    else if(status==='processing')result.progress={phase:'recovering_connection'};
  }

  if (['inspect_menu_sync','repair_menu_sync'].includes(String(commandRows[0].commandType))) {
    if(!authorization.isDesktop)return Response.json({error:'Desktop recovery required.'},{status:403});
    const {guardMenuRecoveryCommand,acknowledgeMenuRecovery}=await import('../../../../../lib/menu-sync-recovery-store');
    try {
      if(status==='processing') {
        await guardMenuRecoveryCommand({commandId,storeId:authorization.storeId,deviceId:authorization.deviceId},
          (result.progress as Record<string,unknown>|undefined)?.recoveryGuard===true);
        await sql`update local_bridge_commands set result=result||${JSON.stringify(result)}::jsonb,updated_at=now()
          where id::text=${commandId} and status='processing' and claimed_by_device_id::text=${authorization.deviceId}`;
        return Response.json({ok:true});
      }
      return Response.json(await acknowledgeMenuRecovery({commandId,storeId:authorization.storeId,deviceId:authorization.deviceId,status,result,error}));
    }catch(failure){return Response.json({error:failure instanceof Error?failure.message:'menu_sync_recovery_failed'},{status:409});}
  }

  const isDemaeOrder = commandRows[0].commandType === demaeMenuOrderCommand;
  let demaeOrderWritten = false;
  if (isDemaeOrder && status !== 'processing') {
    const succeeded=status==='succeeded';
    try {
      const verified = verifyDemaeMenuOrderResult(commandRows[0].payload as DemaeMenuOrderPayload, result,
        String(commandRows[0].claimedAt ?? ''),commandRows[0].writeGrant);
      demaeOrderWritten = verified.version===2 ? verified.target.status==='verified' : verified.groups.some(group=>group.status==='verified');
      if (succeeded && demaeOrderWritten !== commandRows[0].writeGranted) throw Error('demae_order_readback_grant_mismatch');
      for (const key of Object.keys(result)) delete result[key];
      Object.assign(result, verified);
      if (succeeded && verified.blocked) {
        status = 'failed';
        error = verified.version===2 && 'reason' in verified.target ? String(verified.target.reason) : 'demae_order_groups_blocked';
      }
    } catch (failure) {
      status = 'failed';
      if (succeeded) error = 'demae_order_result_unknown';
      for (const key of Object.keys(result)) delete result[key];
      result.verificationError = failure instanceof Error ? failure.message : 'demae_order_readback_mismatch';
    }
  }

  if (status === "processing") {
    const progress = result.progress as Record<string,unknown> | undefined;
    const grantDemaeOrderWrite = isDemaeOrder && progress?.phase === 'demae_order_write_guard';
    let writeGrant:ReturnType<typeof demaeOrderWriteGrant>=null;
    if (grantDemaeOrderWrite) {
      try { writeGrant=demaeOrderWriteGrant(commandRows[0].payload as DemaeMenuOrderPayload,progress); }
      catch(failure) {return Response.json({error:failure instanceof Error?failure.message:'demae_order_write_target_mismatch'},{status:409});}
    }
    if ((commandRows[0].payload as Record<string,unknown>)?.authoritativePublication===true) {
      if(!authorization.isDesktop)return Response.json({error:'Desktop publication required.'},{status:403});
      const {recordUberPublicationProgress}=await import('../../../../../lib/uber-menu-publication-store');
      try {await recordUberPublicationProgress({commandId,storeId:authorization.storeId,platform:String(commandRows[0].platform),progress:(result.progress??{}) as Record<string,unknown>});}
      catch(failure){return Response.json({error:failure instanceof Error?failure.message:'uber_publication_progress_failed'},{status:409});}
    }
    const progressRows = await sql`
      update local_bridge_commands
      set
        result = result || ${JSON.stringify(result)}::jsonb || case when ${grantDemaeOrderWrite}
          then jsonb_build_object('demaeOrderWriteGrantedAt',now(),'demaeOrderWriteGrant',${JSON.stringify(writeGrant)}::jsonb) else '{}'::jsonb end,
        last_error = ${error},
        -- Progress renews only this captured claim, never a requeued/reclaimed
        -- one. An expired lease can still be renewed while its ownership has
        -- not changed; this keeps already-running legacy workers compatible.
        -- Heartbeats cannot move the absolute execution-window deadline.
        claim_expires_at = case when command_type='reset_platform_connection' or command_type=${demaeMenuOrderCommand} then claim_expires_at else least(
          now() + case
            when command_type in ('audit_inventory', 'publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot') then interval '30 minutes'
            when command_type = 'set_inventory_availability'
              and (${authorization.isDesktop} or platform = 'rocket_now') then interval '15 minutes'
            else interval '2 minutes'
          end,
          greatest(created_at,case when payload->>'authoritativePublication'='true'
        then (payload->'manualRetryHistory'->-1->>'at')::timestamptz
        else null end,case when command_type='set_inventory_availability'
          and jsonb_typeof(payload->'manualRetryAt')='string'
          and payload->>'manualRetryAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
          and pg_input_is_valid(payload->>'manualRetryAt','timestamp with time zone')
        then case when (payload->>'manualRetryAt')::timestamptz between created_at and now()
          then (payload->>'manualRetryAt')::timestamptz else null end
        else null end) + interval '2 hours'
        ) end,
        updated_at = now()
      where id::text = ${commandId}
        and store_id::text = ${authorization.storeId}
        and status = 'processing'
        and (not ${grantDemaeOrderWrite} or (not (result ? 'demaeOrderWriteGrantedAt')
          and (not ${activeDemaeVps} or ${noUnresolvedDemaeVpsWriteSql()})))
        and (command_type <> ${demaeMenuOrderCommand} or (
          claimed_at=${String(commandRows[0].claimedAt ?? '')}::timestamptz and claim_expires_at>=now()
          and ${mayClaimDemaeOrder}
        ))
        and claimed_at = ${String(commandRows[0].claimedAt ?? '')}::timestamptz
        and attempts = ${Number(commandRows[0].attempts)}
        and greatest(created_at,case when payload->>'authoritativePublication'='true'
        then (payload->'manualRetryHistory'->-1->>'at')::timestamptz
        else null end,case when command_type='set_inventory_availability'
          and jsonb_typeof(payload->'manualRetryAt')='string'
          and payload->>'manualRetryAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
          and pg_input_is_valid(payload->>'manualRetryAt','timestamp with time zone')
        then case when (payload->>'manualRetryAt')::timestamptz between created_at and now()
          then (payload->>'manualRetryAt')::timestamptz else null end
        else null end) + interval '2 hours' > now()
        and (not ${authorization.isVps} or claim_expires_at >= now())
        and (
          ${authorization.deviceId} = ''
          or claimed_by_device_id::text = ${authorization.deviceId}
        )
      returning id::text, platform
    `;
    if (!progressRows[0]) return Response.json({ error: "Command is no longer claimable." }, { status: 409 });
    if (["publish_menu_changes", "capture_menu_snapshot"].includes(String(commandRows[0].commandType))) {
      const progress = result.progress && typeof result.progress === "object" ? result.progress as Record<string, unknown> : {};
      await sql`
        update menu_change_sync_tasks
        set status = 'processing', phase = ${cleanText(progress.phase || "processing", 60)},
          attempts = ${Number(commandRows[0].attempts ?? 1)}, error_detail = ${error}, updated_at = now()
        where command_id = ${commandId}
      `;
      await updateMenuPublishBatch(cleanText((commandRows[0].payload as Record<string, unknown>)?.batchId, 80));
    }
    await publishBridgeCommandUpdated(authorization.storeId, {
      id: commandId,
      platform: String(progressRows[0].platform ?? commandRows[0].platform ?? "uber_eats"),
      status: "processing",
      error,
      result
    }).catch(() => undefined);
    return Response.json({ ok: true });
  }

  let auditSummary: { updatedCount: number; missingCount: number } | null = null;
  if (status === "succeeded" && String(commandRows[0].commandType) === "audit_inventory") {
    const payload = commandRows[0].payload as Record<string,unknown>;
    try {
      if(authorization.isDesktop&&payload.creationHoldAuditForCommandId!==undefined) {
        const {validateCreationHoldAuditAcknowledgement}=await import('../../../../../lib/uber-creation-hold-releases');
        await validateCreationHoldAuditAcknowledgement({commandId,storeId:authorization.storeId,platform:String(commandRows[0].platform),payload,result});
      }else {
        if (!authorization.isDesktop || payload.availabilityAuthority !== 'uber_eats' || (commandRows[0].platform !== 'uber_eats' && payload.comparisonAudit !== true)) {
        throw new Error('旧形式の読取は無効です。Store から全店同期を実行してください。');
        }
        if (commandRows[0].platform === 'uber_eats') auditSummary = await applyUberAvailabilitySync(authorization.storeId, payload, result);
        await publishPublicMenuUpdatedEvent(authorization.storeId).catch(()=>undefined);
      }
    } catch (failure) {
      status = 'failed';
      error = failure instanceof Error ? failure.message : 'uber_availability_sync_failed';
    }
  }
  if (status === "succeeded" && String(commandRows[0].commandType) === "capture_competitor_menu_snapshot") {
    await applyCompetitorBridgeSnapshot(result);
  }
  const commandPayload = commandRows[0].payload as Record<string, unknown>;
  const authoritativeCapture = commandRows[0].commandType === 'capture_menu_snapshot' && commandPayload?.authoritativeSource === true;
  if(status==='succeeded' && commandPayload?.authoritativePublication===true) {
    const {recordUberPublicationProgress}=await import('../../../../../lib/uber-menu-publication-store');
    try {await recordUberPublicationProgress({commandId,storeId:authorization.storeId,platform:String(commandRows[0].platform),progress:{},result,
      ...(isDemaeVps?{demaeVpsPublicPriceEvidence:commandRows[0].demaeVpsPublicPriceEvidence??null}:{})});}
    catch(failure){return Response.json({error:failure instanceof Error?failure.message:'uber_publication_verification_failed'},{status:409});}
  }
  if (status === 'succeeded' && authoritativeCapture) {
    if (!authorization.isDesktop || commandRows[0].platform !== 'uber_eats') return Response.json({error:'Desktop Uber source required.'},{status:403});
    try {
      const snapshot = result.snapshot as Record<string, unknown>;
      const {retainUberOsReadReview}=await import('../../../../../lib/uber-os-read-review-store');
      const retainReview=()=>retainUberOsReadReview(String(commandPayload.sourceId),authorization.storeId,snapshot?.sourceCatalog)
        .catch(()=>console.error('uber_os_read_review_retention_failed',commandId));
      const imported=await ingestUberMenuSource({sourceId:String(commandPayload.sourceId),commandId,storeId:authorization.storeId,catalog:snapshot?.sourceCatalog});
      result.sourceImport=imported;
      if((imported as Record<string,unknown>).removalApprovalRequired) await retainReview();
      if(!(imported as Record<string,unknown>).removalApprovalRequired)
        await publishPublicMenuUpdatedEvent(authorization.storeId).catch(()=>undefined);
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : 'uber_source_import_failed';
      const {retainUberOsReadReview}=await import('../../../../../lib/uber-os-read-review-store');
      await retainUberOsReadReview(String(commandPayload.sourceId),authorization.storeId,
        (result.snapshot as Record<string,unknown>|undefined)?.sourceCatalog)
        .catch(()=>console.error('uber_os_read_review_retention_failed',commandId));
      await sql`update menu_uber_sources set last_error=${detail},updated_at=now() where id::text=${String(commandPayload.sourceId)} and store_id::text=${authorization.storeId}`;
      return Response.json({error:detail},{status:409});
    }
  }

  if (status==='failed' && isDemaeVps) {
    const writeGranted=commandRows[0].demaeVpsWriteGranted===true;
    const outcome=commandRows[0].demaeVpsGrantRejected===true&&!writeGranted
      ? demaeVpsFailure(demaeVpsConfirmedFailed,{
        version:demaeFullVersion,state:'confirmed_failed',reason:'demae_vps_price_evidence_unverified'
      },false)
      : demaeVpsFailure(error,suppliedDemaeVpsFailure,writeGranted);
    error=outcome.error;
    result.demaeVpsFailure=outcome.evidence;
  }
  let nameAdapted=false;
  if(status==='failed'&&!isDemaeVps&&!commandPayload.storePublication&&commandPayload.authoritativePublication===true&&authorization.isDesktop
    &&Number(commandRows[0].attempts)<3&&findRejectedMenuNameTargets(commandPayload,error).length) {
    const {adaptRejectedUberMenuName,MenuNameAdaptationConflict,MenuNameAdaptationFailure}=await import('../../../../../lib/uber-menu-name-adaptation-store');
    try {
      const adaptation=await adaptRejectedUberMenuName({commandId,storeId:authorization.storeId,
        platform:String(commandRows[0].platform),error,status:'processing',result,
        claim:{deviceId:authorization.deviceId,claimedAt:String(commandRows[0].claimedAt??'')}});
      nameAdapted=Boolean(adaptation);
      if(adaptation) {
        result.nameAdaptation=adaptation;
        error=`menu_name_ai_retry_prepared:${JSON.stringify(adaptation)}`;
      }
    }
    catch(failure) {
      if(failure instanceof MenuNameAdaptationConflict)return Response.json({error:'Command changed while preparing its name.'},{status:409});
      if(failure instanceof MenuNameAdaptationFailure)result.nameAdaptationDiagnostic=failure.diagnostic;
      error=failure instanceof Error?failure.message:'menu_name_ai_invalid';
    }
  }
  const stopAuthorityRetry = !nameAdapted&&(commandPayload.authoritativePublication===true||commandPayload.authoritativeSource===true)
    && menuSyncIssue(error)?.kind!=='network';
  const stopVpsWriteRetry = authorization.isVps && vpsWriteCommands.includes(String(commandRows[0].commandType));
  const uberOutageAck = authorization.isVps && commandRows[0].platform === "uber_eats" ? uberItemsOutageAck({
    storeId: authorization.storeId, deviceId: authorization.deviceId, isVps: authorization.isVps,
    platform: String(commandRows[0].platform), commandType: String(commandRows[0].commandType),
    attempts: Number(commandRows[0].attempts), payload: commandPayload, status, result, error,
  }) : undefined;
  const terminalPayload = uberOutageAck ? uberItemsOutageAckPayloadSql(uberOutageAck) : sql`payload`;
  // Name repairs were persisted and requeued atomically with their claim guard.
  const rows = nameAdapted ? [{id:commandId,status:'pending',platform:commandRows[0].platform,commandType:commandRows[0].commandType}] : status === "succeeded" ? await sql`
    update local_bridge_commands
    set
      status = 'succeeded',
      completed_at = now(),
      payload = ${terminalPayload},
      result = ${JSON.stringify(result)}::jsonb || case when result ? 'nameAdaptationDiagnostic'
        then jsonb_build_object('nameAdaptationDiagnostic',result->'nameAdaptationDiagnostic') else '{}'::jsonb end
        || case when ${isDemaeOrder} and result ? 'demaeOrderWriteGrantedAt'
          then jsonb_build_object('demaeOrderWriteGrantedAt',result->'demaeOrderWriteGrantedAt',
            'demaeOrderWriteGrant',result->'demaeOrderWriteGrant') else '{}'::jsonb end
        || case when ${isDemaeVps} and result ? 'demaeVpsWriteGrantedAt'
          then jsonb_build_object('demaeVpsWriteGrantedAt',result->'demaeVpsWriteGrantedAt') else '{}'::jsonb end
        || case when ${isDemaeVps} and result ? 'demaeVpsPublicPriceEvidence'
          then jsonb_build_object('demaeVpsPublicPriceEvidence',result->'demaeVpsPublicPriceEvidence') else '{}'::jsonb end,
      last_error = '',
      claim_expires_at = null,
      updated_at = now()
    where id::text = ${commandId}
      and store_id::text = ${authorization.storeId}
      and status = 'processing'
      and (not ${isDemaeOrder} or (result ? 'demaeOrderWriteGrantedAt')=${demaeOrderWritten})
      and (command_type <> ${demaeMenuOrderCommand} or ${mayClaimDemaeOrder})
      and (not ${isDemaeVps} or (${mayClaimDemaeVps}
        and not (result ? 'demaeVpsGrantRejectedAt')
        and (result ? 'demaeVpsWriteGrantedAt')=${commandRows[0].demaeVpsWriteGranted===true}))
      and claimed_at = ${String(commandRows[0].claimedAt ?? '')}::timestamptz
      and attempts = ${Number(commandRows[0].attempts)}
      and (not ${authorization.isVps || isDemaeOrder} or claim_expires_at >= now())
      and (
        ${authorization.deviceId} = ''
        or claimed_by_device_id::text = ${authorization.deviceId}
      )
    returning id::text, status, platform, command_type as "commandType"
  ` : await sql`
    update local_bridge_commands
    set
      status = case
        when ${stopAuthorityRetry || stopVpsWriteRetry || isDemaeOrder || isDemaeVps} or command_type in ('mark_order_ready', 'set_inventory_availability', 'reset_platform_connection', 'bridge_read_probe')
          or (command_type in ('publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot') and attempts >= 3)
          or attempts >= 5 then 'failed'
        else 'pending'
      end,
      payload = ${terminalPayload},
      available_at = now() + (case when ${commandPayload.authoritativePublication===true||commandPayload.authoritativeSource===true} then least(120,15*power(2,greatest(0,attempts-1))) else 15 end) * interval '1 second',
      result = ${JSON.stringify(result)}::jsonb || case when result ? 'nameAdaptationDiagnostic'
        then jsonb_build_object('nameAdaptationDiagnostic',result->'nameAdaptationDiagnostic') else '{}'::jsonb end
        || case when ${isDemaeOrder} and result ? 'demaeOrderWriteGrantedAt'
          then jsonb_build_object('demaeOrderWriteGrantedAt',result->'demaeOrderWriteGrantedAt',
            'demaeOrderWriteGrant',result->'demaeOrderWriteGrant') else '{}'::jsonb end
        || case when ${isDemaeVps} and result ? 'demaeVpsWriteGrantedAt'
          then jsonb_build_object('demaeVpsWriteGrantedAt',result->'demaeVpsWriteGrantedAt') else '{}'::jsonb end
        || case when ${isDemaeVps} and result ? 'demaeVpsPublicPriceEvidence'
          then jsonb_build_object('demaeVpsPublicPriceEvidence',result->'demaeVpsPublicPriceEvidence') else '{}'::jsonb end
        || case when ${isDemaeVps} and result ? 'demaeVpsGrantRejectedAt'
          then jsonb_build_object('demaeVpsGrantRejectedAt',result->'demaeVpsGrantRejectedAt') else '{}'::jsonb end,
      last_error = case when ${isDemaeOrder} and result ? 'demaeOrderWriteGrantedAt'
        then 'demae_order_result_unknown' else ${error || "Bridge command failed."} end,
      claimed_by_device_id = case when ${isDemaeOrder||isDemaeVps} then claimed_by_device_id else null end,
      claimed_at = case when ${isDemaeOrder||isDemaeVps} then claimed_at else null end,
      claim_expires_at = null,
      completed_at = case
        when ${stopAuthorityRetry || stopVpsWriteRetry || isDemaeOrder || isDemaeVps} or command_type in ('mark_order_ready', 'set_inventory_availability', 'reset_platform_connection', 'bridge_read_probe')
          or (command_type in ('publish_menu_changes', 'capture_menu_snapshot', 'capture_competitor_menu_snapshot') and attempts >= 3)
          or attempts >= 5 then now()
        else null
      end,
      updated_at = now()
    where id::text = ${commandId}
      and store_id::text = ${authorization.storeId}
      and status = 'processing'
      and (command_type <> ${demaeMenuOrderCommand} or ${mayClaimDemaeOrder})
      and (not ${isDemaeVps} or (${mayClaimDemaeVps}
        and (result ? 'demaeVpsWriteGrantedAt')=${commandRows[0].demaeVpsWriteGranted===true}))
      and (not ${authorization.isVps || isDemaeOrder} or claim_expires_at >= now())
      and claimed_at = ${String(commandRows[0].claimedAt ?? '')}::timestamptz
      and attempts = ${Number(commandRows[0].attempts)}
      and (
        ${authorization.deviceId} = ''
        or claimed_by_device_id::text = ${authorization.deviceId}
      )
    returning id::text, status, platform, command_type as "commandType", last_error as "lastError",
      payload ? 'uberItemsOutageFailureAt' as "uberItemsOutageObserved"
  `;
  if (!rows[0]) return Response.json({ error: "Command is no longer claimable." }, { status: 409 });
  if (uberOutageAck === "failed" && rows[0].status === "failed" && "uberItemsOutageObserved" in rows[0] && rows[0].uberItemsOutageObserved === true) {
    after(() => notifyUberItemsOutage(authorization.storeId)
      .catch(() => console.error("uber_items_outage_notification_failed", commandId)));
  }
  if (isDemaeOrder && "lastError" in rows[0]) error=String(rows[0].lastError);
  if(authoritativeCapture && rows[0].status==='succeeded' && (result.sourceImport as Record<string,unknown>|undefined)?.storePublication)
    await publishBridgeCommandAvailable(authorization.storeId).catch(()=>undefined);
  if (isDemaeVps && rows[0].status === 'failed') {
    after(() => notifyDemaeVpsFallback(authorization.storeId,commandId)
      .catch(() => console.error('demae_vps_fallback_notification_failed',commandId)));
  }
  if (isDemaeOrder && rows[0].status === 'failed') {
    after(() => notifyDemaeMenuOrderFallback(authorization.storeId, commandId)
      .catch(() => console.error('demae_order_fallback_notification_failed',commandId)));
  }

  if (auditSummary) {
    await publishBridgeInventoryUpdated(authorization.storeId, {
      audit: true,
      ...auditSummary
    }).catch(() => undefined);
  }
  if (status === "succeeded" && String(rows[0].commandType) === "capture_menu_snapshot" && !authoritativeCapture) {
    const payload = commandRows[0].payload && typeof commandRows[0].payload === "object"
      ? commandRows[0].payload as Record<string, unknown>
      : {};
    try {
      await applyMenuSnapshotResult({
        storeId: authorization.storeId,
        platform: String(rows[0].platform ?? commandRows[0].platform ?? ""),
        payload,
        result
      });
      await sql`
        update menu_change_sync_tasks
        set status = 'succeeded', phase = 'verified', verified_at = now(), completed_at = now(),
          completion_note = 'Bridge で基準取込済み', error_code = '', error_detail = '', updated_at = now()
        where command_id = ${commandId}
      `;
    } catch (snapshotError) {
      const detail = snapshotError instanceof Error ? snapshotError.message : String(snapshotError);
      await sql`
        update menu_change_sync_tasks
        set status = 'failed', phase = 'failed', completed_at = now(),
          completion_note = 'Bridge の読取は完了しましたが、基準データの保存に失敗しました',
          error_code = 'snapshot_persistence_failed', error_detail = ${detail}, updated_at = now()
        where command_id = ${commandId}
      `;
    }
  }
  if (String(rows[0].commandType) === "publish_menu_changes") {
    const payload = commandRows[0].payload && typeof commandRows[0].payload === "object"
      ? commandRows[0].payload as Record<string, unknown>
      : {};
    if (String(rows[0].status) === "succeeded") {
      if(!payload.storePublication)await applyMenuPublishResult({
        commandId,
        storeId: authorization.storeId,
        platform: String(rows[0].platform ?? commandRows[0].platform ?? ""),
        payload,
        result
      });
    } else {
      const retrying = String(rows[0].status) === "pending";
      await sql`
        update menu_change_sync_tasks
        set status = ${retrying ? "retrying" : "failed"}, phase = ${retrying ? "retrying" : "failed"},
          attempts = ${Number(commandRows[0].attempts ?? 1)}, error_code = ${retrying ? "bridge_retry" : "bridge_failed"},
          error_detail = ${error || "Bridge command failed."}, updated_at = now(),
          completed_at = case when ${retrying} then null else now() end
        where command_id = ${commandId}
      `;
      await updateMenuPublishBatch(cleanText(payload.batchId, 80));
    }
  }
  if (String(rows[0].commandType) === "capture_menu_snapshot" && status !== "succeeded") {
    const retrying = String(rows[0].status) === "pending";
    await sql`
      update menu_change_sync_tasks
      set status = ${retrying ? "retrying" : "failed"}, phase = ${retrying ? "retrying" : "failed"},
        attempts = ${Number(commandRows[0].attempts ?? 1)}, error_code = ${retrying ? "bridge_retry" : "bridge_failed"},
        error_detail = ${error || "Bridge command failed."}, updated_at = now(),
        completed_at = case when ${retrying} then null else now() end
      where command_id = ${commandId}
    `;
  }
  await publishBridgeCommandUpdated(authorization.storeId, {
    id: commandId,
    platform: String(rows[0].platform ?? commandRows[0].platform ?? "uber_eats"),
    status: String(rows[0].status ?? status),
    error,
    result: auditSummary ? { ...result, ...auditSummary } : result
  }).catch(() => undefined);
  if (String(rows[0].commandType) === "publish_menu_changes" && rows[0].status !== "pending") {
    const storeId = authorization.storeId;
    after(() => notifyBridgeMenuSync(storeId, commandId)
      .catch(() => console.error("bridge_menu_sync_result_notification_failed", commandId)));
  }
  if (String(rows[0].commandType) === "set_inventory_availability" && String(rows[0].status) === "succeeded") {
    const storeId = authorization.storeId;
    after(() => notifyBridgeInventorySync(storeId, commandId)
      .catch(() => console.error("bridge_inventory_sync_result_notification_failed", commandId)));
  }
  if (String(rows[0].commandType) === "set_inventory_availability" && String(rows[0].status) === "failed") {
    // The command result is already durable. Notification outages cannot turn
    // its ACK into a failed request; the independent monitor also retries them.
    after(async () => {
      await notifyInventorySyncAttention(authorization.storeId).catch(() => undefined);
    });
  }
  return Response.json({ ok: true });
}

export const GET = withTrafficDiagnostics("bridge_commands", handleGet);
export const POST = withTrafficDiagnostics("bridge_commands", handlePost);
