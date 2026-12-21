import { createHash } from "node:crypto";
import { sql } from "./db";
import { isDemaeManualOnly, isDemaeManualOnlyConfig } from "./bridge-manual-platform";
import { demaeMenuOrderCommand, demaeMenuOrderScope, demaeMenuOrderSourceCurrentSql, sweepDemaeMenuOrderDeadlines,
  tokyoDemaeOrderDeviceId } from "./demae-menu-order-command";
import { demaeVpsFullEnabledSql, isShimizuDemaeVpsFull } from "./demae-vps-execution";
import { OrderPushTransportError, sendOrderPush, type OrderPushDevice } from "./store-order-push-transport";
import { createOsNotification } from "./web-push";
import { storeMenuPublicationScopeSql } from "./uber-store-publication";

type MenuCommand = {
  id: string; platform: string; status: string; verified: boolean;
  vps?: boolean; manualDemaeExpected?: boolean;
};
type Alert = { key: string; title: string; body: string; href?: string };

const platformNames: Record<string, string> = {
  uber_eats: "Uber Eats", rocket_now: "Rocket Now", demae_can: "出前館"
};

export function bridgeMenuSyncAlerts(commands: MenuCommand[], startedBy?: "Mac" | "VPS", manualDemae = false, demaeAutoOrder = false, demaeVpsFull = false): Alert[] {
  const alerts: Alert[] = startedBy
    ? [{ key: "started", title: "菜单同步已开始", body: `${startedBy} Bridge 已领取菜单同步任务。` }]
    : [];
  const demae = demaeVpsFull ? undefined : commands.find(command => command.platform === "demae_can");
  const other = commands.filter(command => command.platform !== "demae_can");
  const needsDemae = demae && !demae.verified && demae.status !== "processing" &&
    other.length > 0 && other.every(command => command.verified);
  for (const command of commands) {
    if (command.status !== "failed" || (needsDemae && command === demae)
      || ((manualDemae || demaeVpsFull) && command.platform === "demae_can")) continue;
    alerts.push({
      key: `failed:${command.id}`, title: "菜单同步失败",
      body: `${platformNames[command.platform] ?? command.platform} 同步失败。${command === demae ? "可打开 Android Bridge 检查并手动补同步。" : "请查看任务详情。"}`
    });
  }
  const manualCompleted = manualDemae && !demaeVpsFull && !demaeAutoOrder && other.length > 0 && other.every(command => command.verified)
    && other.some(command => command.vps) && commands.some(command => command.manualDemaeExpected);
  if (manualCompleted) alerts.push({
    key: "demae-manual", title: "VPS 菜单同步完成，请同步出前館",
    body: "VPS 已完成菜单同步。请打开 Android Bridge，以 Uber Eats 为准检查差分并手动同步出前館。"
  });
  else if (!manualDemae && needsDemae) alerts.push({
    key: demae.status === "failed" ? `failed:${demae.id}` : "demae-pending", title: "出前館需要跟进",
    body: demae.status === "failed"
      ? "其他平台已同步，出前館同步失败。可打开 Android Bridge 检查并手动补同步。"
      : "其他平台已同步，出前館尚未确认。请先检查差分，再手动补同步。"
  });
  return alerts;
}

export async function notifyBridgeMenuSync(storeId: string, commandId: string, startedBy?: "Mac" | "VPS") {
  const rows = await sql`
    select c.id::text, c.platform, c.status,
      (executor.platform = 'desktop_vps') is true as vps,
      (c.payload->'manualPlatforms' @> '["demae_can"]'::jsonb
        or c.payload->>'authoritativePublication' = 'true'
        or c.platform = 'demae_can') is true as "manualDemaeExpected",
      (c.status = 'succeeded' and (c.payload->>'authoritativePublication' = 'true' or exists (
        select 1 from menu_change_sync_tasks t where t.command_id = c.id and t.status = 'succeeded'
      ))) is true as verified,
      s.name as "storeName",
      seed.payload->>'sourceId' as "sourceId",
      coalesce(nullif(seed.payload->>'batchId', ''),
        case when seed.payload->>'sourceId' <> '' and seed.payload->>'revision' <> ''
          then concat(seed.payload->>'sourceId', ':', seed.payload->>'revision') end,
        seed.id::text) as "groupId"
    from local_bridge_commands seed
    join stores s on s.id = seed.store_id and s.status = 'active'
    join local_bridge_commands c on c.store_id = seed.store_id and c.command_type = seed.command_type
      and (c.id = seed.id
        or (seed.payload->>'batchId' <> '' and c.payload->>'batchId' = seed.payload->>'batchId')
        or (seed.payload->>'sourceId' <> '' and seed.payload->>'revision' <> ''
          and c.payload->>'sourceId' = seed.payload->>'sourceId' and c.payload->>'revision' = seed.payload->>'revision'))
    left join local_bridge_devices executor on executor.id = c.claimed_by_device_id and executor.store_id = c.store_id
    where seed.store_id::text = ${storeId} and seed.id::text = ${commandId}
      and seed.command_type = 'publish_menu_changes'
      and c.last_error is distinct from 'uber_authority_superseded_publication'
  ` as (MenuCommand & { storeName: string; groupId: string; sourceId: string | null })[];
  if (!rows.length) return;
  const activeSources=await sql`select id::text,uber_store_uuid,publish_config from menu_uber_sources where store_id::text=${storeId} and enabled`;
  const manualDemae=activeSources.some(source=>isDemaeManualOnlyConfig(source.publish_config));
  const hasDemaeOrder=activeSources.some(source=>source.id===rows[0].sourceId && demaeMenuOrderScope(source.publish_config,
    {sourceId:source.id,storeId,uberStoreId:source.uber_store_uuid})!==null);
  const alerts = bridgeMenuSyncAlerts(rows, startedBy, manualDemae, hasDemaeOrder, await isShimizuDemaeVpsFull(storeId));
  if (!alerts.length) return;
  await deliverBridgeSyncAlerts(storeId, rows[0].storeName, rows[0].groupId, alerts);
}

const safeDemaeOrderFallbacks = new Set([
  'demae_order_egress_unverified', 'demae_order_authorization_failed', 'demae_order_scope_unverified',
  'demae_order_stock_unverified', 'demae_order_members_unverified', 'demae_order_consumer_period_unverified',
  'demae_order_members_changed', 'demae_order_preview_changed', 'demae_order_preview_stale',
  'demae_order_period_unverified', 'demae_order_categories_write_unverified',
  'demae_order_recommendation_unverified', 'demae_order_recommendation_pinned',
  'demae_order_vps_not_enabled', 'demae_order_browser_unavailable',
]);

export function demaeOrderFallbackAlert(error: string, groups: unknown, noClaim = false): Alert | null {
  if (error==='demae_order_worker_unavailable' && noClaim) {
    return {key:'demae-order-manual',title:'出前館自动排序未领取',
      body:'东京 VPS 未在 10 分钟内领取基础配料排序。请打开 Android Bridge 的排序预览，核对当前顺序后再处理这一组。'};
  }
  if (error!=='demae_order_groups_blocked' && !safeDemaeOrderFallbacks.has(error)) return null;
  if (!Array.isArray(groups) || !groups.some(row=>row?.status==='blocked') || groups.some(row=>
    row?.status!=='unchanged' && !(row?.status==='blocked' && safeDemaeOrderFallbacks.has(String(row.reason))))) return null;
  return {key:'demae-order-manual',title:'出前館自动排序未完成',
    body:'东京 VPS 未能完成基础配料排序。请打开 Android Bridge 的排序预览，核对出前館实际顺序后再处理这一组。'};
}

export async function notifyDemaeMenuOrderFallback(storeId: string, commandId: string) {
  const [row]=await sql`
    select stores.name as "storeName",local_bridge_commands.last_error as error,local_bridge_commands.result->'groups' as groups,
      local_bridge_commands.attempts=0 and local_bridge_commands.claimed_by_device_id is null as "noClaim",
      local_bridge_commands.payload->>'version' as version,
      local_bridge_commands.payload->>'sourceId' as "sourceId",local_bridge_commands.payload->>'revision' as revision,
      concat(local_bridge_commands.payload->>'sourceId',':',local_bridge_commands.payload->>'revision') as "groupId"
    from local_bridge_commands
    join stores on stores.id=local_bridge_commands.store_id and stores.status='active'
    left join local_bridge_devices device on device.id=local_bridge_commands.claimed_by_device_id
      and device.store_id=local_bridge_commands.store_id and device.platform='desktop_vps'
    where local_bridge_commands.id::text=${commandId} and local_bridge_commands.store_id::text=${storeId}
      and local_bridge_commands.payload->>'deviceId'=${tokyoDemaeOrderDeviceId}
      and local_bridge_commands.command_type=${demaeMenuOrderCommand}
      and local_bridge_commands.platform='demae_can' and local_bridge_commands.status='failed'
      and local_bridge_commands.completed_at is not null and not (local_bridge_commands.result ? 'orderFallbackHandledAt')
      and ((local_bridge_commands.attempts=1 and device.id::text=${tokyoDemaeOrderDeviceId})
        or (local_bridge_commands.attempts=0 and local_bridge_commands.claimed_by_device_id is null
          and local_bridge_commands.last_error='demae_order_worker_unavailable'))
      and ${demaeMenuOrderSourceCurrentSql()}
  `;
  if(!row)return;
  const fullVps=await isShimizuDemaeVpsFull(storeId);
  if(row.version==='2') {
    // A safe failure must not interrupt other scopes. Aggregate once all
    // current targets finish, keeping unknowns in OS for readback only.
    const peers=await sql`select distinct on (payload->'target'->>'kind',payload->'target'->>'id')
        id::text,status,last_error as error,jsonb_build_array(result->'target') as groups,
        attempts=0 and claimed_by_device_id is null as "noClaim"
      from local_bridge_commands where store_id::text=${storeId} and platform='demae_can' and command_type=${demaeMenuOrderCommand}
        and payload->'version'='2'::jsonb and payload->>'deviceId'=${tokyoDemaeOrderDeviceId}
        and payload->>'sourceId'=${String(row.sourceId)} and payload->>'revision'=${String(row.revision)}
        and ${demaeMenuOrderSourceCurrentSql()}
      order by payload->'target'->>'kind',payload->'target'->>'id',created_at desc,id desc`;
    if(!peers.length||peers.some(peer=>peer.status==='pending'||peer.status==='processing'))return;
    const safe=peers.filter(peer=>peer.status==='failed'&&(!fullVps||peer.noClaim!==true)
      &&demaeOrderFallbackAlert(String(peer.error),peer.groups,peer.noClaim===true));
    if(safe.length) {
      await deliverBridgeSyncAlerts(storeId,String(row.storeName),`demae-order:${String(row.groupId)}`,[{
        key:'demae-order-manual',title:'出前館自动排序需要人工核对',
        body:`东京 VPS 已结束本次排序，有 ${safe.length} 个目标确认未写入。请在 OS 核对具体对象，再手动处理这些目标；保存结果待核实的对象请先读取后台现状。`,
      }]);
    }
    await sql`update local_bridge_commands set result=result||jsonb_build_object('orderFallbackHandledAt',now())
      where store_id::text=${storeId} and platform='demae_can' and command_type=${demaeMenuOrderCommand} and status='failed'
        and payload->'version'='2'::jsonb and payload->>'deviceId'=${tokyoDemaeOrderDeviceId}
        and payload->>'sourceId'=${String(row.sourceId)} and payload->>'revision'=${String(row.revision)}
        and id::text=any(${[commandId,...safe.map(peer=>String(peer.id))]}::text[]) and not (result ? 'orderFallbackHandledAt')
        and ${demaeMenuOrderSourceCurrentSql()}`;
    return;
  }
  const alert=fullVps&&row.noClaim===true?null:demaeOrderFallbackAlert(String(row.error),row.groups,row.noClaim===true);
  if(alert)await deliverBridgeSyncAlerts(storeId,String(row.storeName),`demae-order:${String(row.groupId)}`,[alert]);
  await sql`update local_bridge_commands
    set result=result||jsonb_build_object('orderFallbackHandledAt',now())
    where id::text=${commandId} and store_id::text=${storeId} and command_type=${demaeMenuOrderCommand} and status='failed'
      and last_error=${String(row.error)} and not (result ? 'orderFallbackHandledAt')`;
}

export async function maintainDemaeMenuOrderAttention() {
  const expired=await sweepDemaeMenuOrderDeadlines();
  const rows=await sql`select id::text,store_id::text as "storeId" from local_bridge_commands
    where platform='demae_can' and command_type=${demaeMenuOrderCommand} and status='failed'
      and payload->>'deviceId'=${tokyoDemaeOrderDeviceId}
      and last_error=any(${[...safeDemaeOrderFallbacks,'demae_order_groups_blocked','demae_order_worker_unavailable']}::text[])
      and completed_at>=now()-interval '1 day' and not (result ? 'orderFallbackHandledAt')
      and ${demaeMenuOrderSourceCurrentSql()}
    order by completed_at limit 20`;
  const full=await sql`select id::text,store_id::text as "storeId" from local_bridge_commands
    where ${confirmedDemaeVpsFallbackSql()} and ${latestDemaeVpsFallbackSql()} order by completed_at limit 20`;
  const results=await Promise.allSettled([
    ...rows.map(row=>notifyDemaeMenuOrderFallback(String(row.storeId),String(row.id))),
    ...full.map(row=>notifyDemaeVpsFallback(String(row.storeId),String(row.id))),
  ]);
  return {expired,scanned:rows.length+full.length,failed:results.filter(result=>result.status==='rejected').length};
}

function confirmedDemaeVpsFallbackSql() {
  return sql`local_bridge_commands.platform='demae_can' and local_bridge_commands.status='failed'
    and local_bridge_commands.command_type in ('publish_menu_changes','set_inventory_availability')
    and local_bridge_commands.claimed_by_device_id::text=${tokyoDemaeOrderDeviceId}
    and local_bridge_commands.claimed_at is not null and local_bridge_commands.attempts>0
    and local_bridge_commands.completed_at>=now()-interval '1 day'
    and local_bridge_commands.last_error='demae_vps_confirmed_failed'
    and local_bridge_commands.result->'demaeVpsFailure'->'version'='1'::jsonb
    and local_bridge_commands.result->'demaeVpsFailure'->>'state'='confirmed_failed'
    and not (local_bridge_commands.result ? 'demaeVpsWriteGrantedAt')
    and not (local_bridge_commands.result ? 'demaeVpsFallbackHandledAt')`;
}

function latestDemaeVpsFallbackSql() {
  return sql`(local_bridge_commands.command_type<>'publish_menu_changes' or exists (
      select 1 from menu_uber_sources s where s.enabled and s.store_id=local_bridge_commands.store_id
        and s.id::text=local_bridge_commands.payload->>'sourceId'
        and s.revision::text=local_bridge_commands.payload->>'revision'
        and (
          (not (local_bridge_commands.payload ? 'storePublication')
            and nullif(s.publish_config->'removalReview','null'::jsonb) is null)
          or ${storeMenuPublicationScopeSql(sql,{source:sql`s`,command:sql`local_bridge_commands`})}
        )
    )) and not exists (
      select 1 from local_bridge_commands newer
      where newer.store_id=local_bridge_commands.store_id and newer.platform='demae_can'
        and newer.command_type=local_bridge_commands.command_type
        and (newer.created_at,newer.id)>(local_bridge_commands.created_at,local_bridge_commands.id)
        and (newer.command_type='publish_menu_changes' or exists (
          select 1 from jsonb_array_elements(case when jsonb_typeof(newer.payload->'targets')='array'
            then newer.payload->'targets' else '[]'::jsonb end) recent
          join lateral jsonb_array_elements(case when jsonb_typeof(local_bridge_commands.payload->'targets')='array'
            then local_bridge_commands.payload->'targets' else '[]'::jsonb end) failed
            on recent->>'kind'=failed->>'kind' and recent->>'targetId'=failed->>'targetId'
        ))
    )`;
}

export async function notifyDemaeVpsFallback(storeId: string, commandId: string) {
  if (!await isShimizuDemaeVpsFull(storeId)) return;
  const [confirmed]=await sql`select s.name as "storeName",local_bridge_commands.command_type as type,
    local_bridge_commands.payload->'isAvailable' as "isAvailable",
    (select jsonb_agg(entries.label) from (
      select left(target->>'label',50) as label from jsonb_array_elements(case when jsonb_typeof(local_bridge_commands.payload->'targets')='array'
        then local_bridge_commands.payload->'targets' else '[]'::jsonb end) target
      where nullif(target->>'label','') is not null limit 3
    ) entries) as labels
    from local_bridge_commands join stores s on s.id=local_bridge_commands.store_id and s.status='active'
    where local_bridge_commands.store_id::text=${storeId} and local_bridge_commands.id::text=${commandId}
      and ${confirmedDemaeVpsFallbackSql()} and ${latestDemaeVpsFallbackSql()} and ${demaeVpsFullEnabledSql(storeId)}`;
  if (!confirmed) return;
  const inventory=confirmed.type==='set_inventory_availability';
  const work=inventory?'库存':'菜单';
  const labels=Array.isArray(confirmed.labels)?confirmed.labels.join('、'):'';
  const desired=confirmed.isAvailable===true?'恢复销售':confirmed.isAvailable===false?'停止销售':'';
  await deliverBridgeSyncAlerts(storeId,String(confirmed.storeName),`demae-vps:${commandId}`,[{
    key:'demae-vps-manual',title:`出前館${work}同步失败`,
    href:inventory?`/store/menu?storeId=${encodeURIComponent(storeId)}&syncAttention=1`:'/os/menus#uber-menu-sync',
    body:inventory
      ? `东京 VPS 已确认未写入库存。${labels&&desired?`${labels} · ${desired}。`:''}请按本次任务的目标销售状态，在商户后台核对后手动处理。`
      : '东京 VPS 已确认未写入菜单变更。请在 OS 查看失败对象，打开 Android Bridge 核对差异后手动继续。',
  }]);
  await sql`update local_bridge_commands set result=result||jsonb_build_object('demaeVpsFallbackHandledAt',now())
    where local_bridge_commands.store_id::text=${storeId} and local_bridge_commands.id::text=${commandId}
      and ${confirmedDemaeVpsFallbackSql()} and ${demaeVpsFullEnabledSql(storeId)}`;
}

export function bridgeInventorySyncAlerts(commands: MenuCommand[], manualDemae: boolean): Alert[] {
  const automated = commands.filter(command => command.platform !== "demae_can");
  if (!manualDemae || !automated.length || !automated.every(command => command.verified)
    || !automated.some(command => command.vps)) return [];
  return [{
    key: "demae-manual-inventory", title: "VPS 库存同步完成，请同步出前館",
    body: "VPS 已完成库存同步。请打开 Android Bridge，以 Uber Eats 为准检查差分并手动同步出前館。"
  }];
}

export async function notifyBridgeInventorySync(storeId: string, commandId: string) {
  if (await isShimizuDemaeVpsFull(storeId) || !await isDemaeManualOnly(storeId)) return;
  const rows = await sql`
    select c.id::text, c.platform, c.status, s.name as "storeName", r.id::text as "groupId",
      (executor.platform = 'desktop_vps' and jsonb_array_length(case
        when jsonb_typeof(c.payload->'targets') = 'array' then c.payload->'targets' else '[]'::jsonb end) > 0) is true as vps,
      (c.status = 'succeeded' and ((c.result->>'outcome' = 'not_applicable'
        and c.payload->'targets' = '[]'::jsonb) or (
        jsonb_typeof(c.payload->'targets') = 'array'
        and c.result->>'matchedTargetCount' = jsonb_array_length(case
          when jsonb_typeof(c.payload->'targets') = 'array' then c.payload->'targets' else '[]'::jsonb end)::text
        and c.result->>'missingTargetCount' = '0'
        and c.result->'missingTargets' = '[]'::jsonb
      ))) is true as verified
    from local_bridge_commands seed
    join stores s on s.id = seed.store_id and s.status = 'active'
    join menu_inventory_sync_runs r on r.store_id = seed.store_id
      and r.id::text = coalesce(nullif(seed.payload->>'fullSyncRunId', ''), nullif(seed.payload->>'syncRunId', ''))
      and (r.details->'manualPlatforms' @> '["demae_can"]'::jsonb or exists (
        select 1 from local_bridge_commands skipped
        where skipped.store_id = r.store_id and skipped.platform = 'demae_can'
          and skipped.command_type = 'set_inventory_availability'
          and skipped.last_error = 'demae_android_manual_only'
          and coalesce(nullif(skipped.payload->>'fullSyncRunId', ''), nullif(skipped.payload->>'syncRunId', '')) = r.id::text
      ))
      and (r.run_type <> 'full_sync' or r.details->>'osApplied' = 'true')
    join local_bridge_commands c on c.store_id = seed.store_id and c.command_type = 'set_inventory_availability'
      and coalesce(nullif(c.payload->>'fullSyncRunId', ''), nullif(c.payload->>'syncRunId', '')) = r.id::text
    left join local_bridge_devices executor on executor.id = c.claimed_by_device_id and executor.store_id = c.store_id
    where seed.store_id::text = ${storeId} and seed.id::text = ${commandId}
      and seed.command_type = 'set_inventory_availability'
  ` as (MenuCommand & { storeName: string; groupId: string })[];
  const alerts = bridgeInventorySyncAlerts(rows, true);
  if (alerts.length) await deliverBridgeSyncAlerts(storeId, rows[0].storeName, `inventory:${rows[0].groupId}`, alerts);
}

export async function notifyUberBridgeLogin(storeId: string, alert: { incident?: unknown; reason?: unknown }) {
  if (typeof alert.incident !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(alert.incident)) return;
  const reasons: Record<string, string> = {
    manual_verification: "Uber 要求人工验证，请打开对应 Bridge 的 Uber 页面确认。",
    credentials_unavailable: "自动登录资料没有配置齐全，请打开对应 Bridge 的 Uber 页面重新登录。",
    credentials_not_accepted: "自动登录后仍未读到菜单，请打开对应 Bridge 的 Uber 页面确认。",
    login_form_unverified: "无法安全识别 Uber 的登录表单，请打开对应 Bridge 的 Uber 页面确认。"
  };
  if (typeof alert.reason !== "string" || !Object.hasOwn(reasons, alert.reason)) return;
  const [store] = await sql`select name from stores where id::text = ${storeId} and status = 'active'`;
  if (!store?.name) return;
  await deliverBridgeSyncAlerts(storeId, String(store.name), `uber-login:${alert.incident}`, [
    { key: "uber-login", title: "Uber 需要重新登录", body: reasons[alert.reason] }
  ], true);
}

async function deliverBridgeSyncAlerts(storeId: string, storeName: string, groupId: string, alerts: Alert[], ownersOnly = false) {
  const recipients = await sql`
    select e.id::text as "employeeId"
    from employees e
    where e.status = 'active' and (not ${ownersOnly} or e.role in ('owner','store_owner')) and e.role in ('owner', 'manager', 'store_owner', 'store_manager')
      and (e.role in ('owner', 'manager') or exists (
        select 1 from employee_scopes sc where sc.employee_id = e.id and sc.scope_type = 'store' and sc.store_id::text = ${storeId}
      ))
  `;
  for (const alert of alerts) {
    const href = alert.href ?? `/store/menu?storeId=${encodeURIComponent(storeId)}`;
    const body = `${storeName} · ${alert.body}`;
    const eventId = createHash("sha256").update(JSON.stringify([storeId, groupId, alert.key])).digest("hex").slice(0, 32);
    const deliveryKey = `bridge-menu-sync:${eventId}`;
    await Promise.all(recipients.map(async recipient => {
      const employeeId = String(recipient.employeeId);
      const created = await createOsNotification({ employeeId, type: "bridge_menu_sync", title: alert.title, message: body, href, sourceKey: deliveryKey, sendPush: false });
      if (!created.created) return;
      const devices = await sql`
        select d.id::text, d.employee_id::text as "employeeId", d.session_id::text as "sessionId", d.provider, d.registration
        from store_order_push_devices d join employee_sessions es on es.id = d.session_id and es.employee_id = d.employee_id
        join employees e on e.id = d.employee_id
        where d.employee_id::text = ${employeeId} and d.provider = 'fcm' and d.revoked_at is null and coalesce(d.registration->>'token', '') <> ''
          and es.revoked_at is null and es.expires_at > now() and es.session_version = e.session_version
      ` as OrderPushDevice[];
      await Promise.all(devices.map(async device => {
        try {
          await sendOrderPush(device, { type: "bridge_menu_sync", title: alert.title, body, href, storeId, eventId, deliveryKey, expiresAt: String(Date.now() + 600_000) }, { ttlSeconds: 600 });
        } catch (error) {
          console.error("bridge_menu_sync_push_failed", device.id);
          if (error instanceof OrderPushTransportError && error.expired) {
            await sql`update store_order_push_devices set revoked_at = now() where id::text = ${device.id} and revoked_at is null`;
          }
        }
      }));
    }));
  }
}
