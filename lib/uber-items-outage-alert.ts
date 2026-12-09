import { randomUUID } from "node:crypto";
import { sql } from "./db";
import { shimizuDemaeOrderSource } from "./demae-order-only-references";
import { shimizuDemaeVpsDeviceId } from "./demae-vps-execution";
import { publishOsNotificationEvent } from "./notification-realtime";
import { getOrderPushConfig, OrderPushTransportError, sendOrderPush, type OrderPushDevice } from "./store-order-push-transport";

const { storeId: shimizuStoreId, sourceId, uberStoreId } = shimizuDemaeOrderSource;
const deviceId = shimizuDemaeVpsDeviceId;
const failureKey = "uberItemsOutageFailureAt";
const recoveryKey = "uberItemsOutageVerifiedAt";
const itemsUrl = `https://merchants.ubereats.com/manager/menumaker/${uberStoreId}/items`;
const noticeType = "uber_items_outage";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function uberItemsOutageAck(input: {
  storeId: string; deviceId: string; isVps: boolean; platform: string; commandType: string; attempts: number;
  payload: Record<string, unknown>; status: string; result: Record<string, unknown>; error: string;
}): "failed" | "verified" | undefined {
  if (input.storeId !== shimizuStoreId || input.deviceId !== deviceId || !input.isVps || input.platform !== "uber_eats") return;
  const payload = input.payload;
  const capture = input.commandType === "capture_menu_snapshot" && payload.authoritativeSource === true
    && payload.sourceId === sourceId && payload.expectedUberStoreUuid === uberStoreId;
  const targets = Array.isArray(payload.targets) ? payload.targets : [];
  const stock = input.commandType === "set_inventory_availability" && payload.syncSource === "store"
    && typeof payload.isAvailable === "boolean" && Boolean(payload.syncRunId || payload.fullSyncRunId)
    && targets.length > 0;
  if (input.status === "succeeded" && capture && input.result.outcome === "captured"
      && input.result.sourceImport && record(record(input.result.snapshot).sourceCatalog).storeUuid === uberStoreId) return "verified";
  // The normal Uber worker opens the exact merchant items page before it
  // locates inventory targets, including already-mapped ones.
  if (input.status === "succeeded" && stock && ["applied","already_applied"].includes(String(input.result.outcome))
      && input.result.matchedTargetCount === targets.length && input.result.missingTargetCount === 0
      && Array.isArray(input.result.missingTargets) && input.result.missingTargets.length === 0) return "verified";
  if (input.status !== "failed" || (!capture && !stock) || (capture && input.attempts < 3)) return;

  const diagnostic = record(input.result.diagnostic);
  const errorCode = input.error.split(":", 1)[0];
  if (diagnostic.platform !== "uber_eats" || diagnostic.ok !== false || diagnostic.loginRequired !== false
      || diagnostic.error !== errorCode || !["current_page", "navigation", "menu_load"].includes(String(diagnostic.stage))) return;
  const exactPage = diagnostic.url === itemsUrl || diagnostic.url === `${itemsUrl}/`;
  if (errorCode === "uber_eats_page_load_failed" && exactPage && diagnostic.menuAnchorCount === 0) return "failed";
  if (errorCode === "uber_eats_page_unresponsive" && (diagnostic.url === "" || exactPage)
      && diagnostic.menuAnchorCount === 0) return "failed";
}

function authorizedRoute() {
  return sql`exists (select 1 from stores scope_store
    join menu_uber_sources source on source.store_id=scope_store.id and source.enabled
    join local_bridge_execution_routes route on route.store_id=scope_store.id and route.platform='uber_eats' and route.execution_enabled
    join local_bridge_devices executor on executor.id=route.device_id and executor.store_id=route.store_id
      and executor.platform='desktop_vps' and executor.is_enabled
    join local_bridge_commands probe on probe.id=route.probe_command_id and probe.store_id=route.store_id
      and probe.platform=route.platform and probe.command_type='bridge_read_probe' and probe.status='succeeded'
      and probe.claimed_by_device_id=executor.id and probe.payload->>'deviceId'=executor.id::text and probe.completed_at is not null
    where scope_store.id=${shimizuStoreId}::uuid and scope_store.status='active' and executor.id=${deviceId}::uuid
      and source.id=${sourceId}::uuid and source.uber_store_uuid=${uberStoreId})`;
}

function latestVerifiedRecovery() {
  // Verification is written only by an authenticated, final successful ACK.
  // Keep that evidence if the command later becomes pending on a requeue.
  return sql`coalesce((select max((verified.payload->>${recoveryKey})::timestamptz) from local_bridge_commands verified
    where verified.store_id=${shimizuStoreId}::uuid and verified.platform='uber_eats'
      and verified.command_type in ('capture_menu_snapshot','set_inventory_availability') and verified.payload ? ${recoveryKey}
  ),'-infinity'::timestamptz)`;
}

// An ordinary failed ACK releases the claim, and a manual retry can replace
// result. Keep this narrow server-written receipt with the immutable command
// identity so the watchdog can recover missed notifications and not reopen an
// existing incident each time another item fails.
export function uberItemsOutageAckPayloadSql(kind: "failed" | "verified") {
  if (kind === "verified") return sql`payload || case when ${authorizedRoute()}
    then jsonb_build_object(${recoveryKey}::text, now()) else '{}'::jsonb end`;
  // Inventory retries take place inside the worker. Its final ACK omits the
  // progress, so require the last scoped progress already recorded in SQL.
  // Capture retries are broker attempts, observed before the terminal ACK.
  return sql`payload || case when (not (payload ? ${failureKey}) or (payload->>${failureKey})::timestamptz<=${latestVerifiedRecovery()}) and ${authorizedRoute()}
    and (command_type = 'capture_menu_snapshot' and attempts >= 3 or (
      command_type='set_inventory_availability' and result->'progress'->>'phase'='locating'
      and result->'progress'->'attempt'='3'::jsonb and result->'progress'->'maxAttempts'='3'::jsonb))
    then jsonb_build_object(${failureKey}::text, now()) else '{}'::jsonb end`;
}

function openOutage() {
  // A proven read of this exact items page from the same VPS closes an
  // episode. Another platform, device or heartbeat cannot prove recovery.
  return sql`select first_failure.id, first_failure.store_id, first_failure.opened_at, stores.name
    from (
      select c.id,c.store_id,c.payload->>${failureKey} as opened_at from local_bridge_commands c where c.store_id=${shimizuStoreId}::uuid
        and c.platform='uber_eats' and c.command_type in ('capture_menu_snapshot','set_inventory_availability')
        and c.payload ? ${failureKey}
        and (c.payload->>${failureKey})::timestamptz > ${latestVerifiedRecovery()}
      order by (c.payload->>${failureKey})::timestamptz,c.id limit 1
    ) first_failure join stores on stores.id=first_failure.store_id
    where ${authorizedRoute()}
      and exists(select 1 from local_bridge_commands current_failure where current_failure.store_id=first_failure.store_id
        and current_failure.platform='uber_eats' and current_failure.payload ? ${failureKey}
        and (current_failure.payload->>${failureKey})::timestamptz >= now()-interval '1 day')`;
}

// These are the same active personal Store roles and scope as inventory
// alerts. Keep the notice out of fixed store-terminal accounts.
function eligibleEmployees() {
  return sql`select e.id,e.session_version from employees e
    where e.status='active' and e.role in ('owner','manager','store_owner')
      and (e.role in ('owner','manager') or exists(select 1 from employee_scopes sc
        where sc.employee_id=e.id and sc.scope_type='store' and sc.store_id=${shimizuStoreId}::uuid))
      and exists(select 1 from employee_sessions es where es.employee_id=e.id and es.session_version=e.session_version
        and es.revoked_at is null and es.expires_at>now())`;
}

function eligibleDevices() {
  return sql`select d.id,d.employee_id,d.session_id,d.provider,d.registration,d.language from store_order_push_devices d
    join (${eligibleEmployees()}) e on e.id=d.employee_id
    join employee_sessions es on es.id=d.session_id and es.employee_id=e.id and es.session_version=e.session_version
      and es.revoked_at is null and es.expires_at>now()
    where d.provider='fcm' and d.revoked_at is null and d.registration->>'inventorySyncVersion'='1'
      and coalesce(d.registration->>'token','')<>''`;
}

function outageText(storeName: string, language?: string) {
  if (language === "zh-Hans") return { title: "Uber 商品后台无法读取", body: `${storeName}：东京 VPS 自动重试后仍无法打开 Uber 商品页。请检查后台和未完成的销售状态同步。` };
  if (language === "zh-Hant") return { title: "Uber 商品後台無法讀取", body: `${storeName}：東京 VPS 自動重試後仍無法開啟 Uber 商品頁。請檢查後台和未完成的銷售狀態同步。` };
  return { title: "Uber の商品画面を確認してください", body: `${storeName}：東京 VPS で自動再試行後も Uber の商品画面を開けません。管理画面と未完了の販売状態同期を確認してください。` };
}

export async function notifyUberItemsOutage(storeId: string = shimizuStoreId) {
  const counts = { scanned: 0, created: 0, delivered: 0, failed: 0 };
  if (storeId !== shimizuStoreId) return counts;
  const [incident] = await sql`select id::text,name,opened_at from (${openOutage()}) outage`;
  if (!incident) return counts;
  counts.scanned++;
  const id = String(incident.id);
  const openedAt = String(incident.opened_at);
  const deliveryKey = `uber-items-outage:${id}:${openedAt}`;
  const href = `/store/menu?syncAttention=1&storeId=${encodeURIComponent(storeId)}`;
  const storeName = String(incident.name);
  const message = outageText(storeName);
  const notices = await sql`insert into os_notifications (recipient_employee_id,notification_type,title,message,href,source_key)
    select e.id,${noticeType},${message.title},${message.body},${href},${deliveryKey} from (${eligibleEmployees()}) e
    where exists(select 1 from (${openOutage()}) outage where outage.id=${id}::uuid and outage.opened_at=${openedAt})
    on conflict(recipient_employee_id,source_key) where source_key<>'' do nothing returning recipient_employee_id::text`;
  counts.created = notices.length;
  await Promise.allSettled(notices.map(row => publishOsNotificationEvent(String(row.recipient_employee_id))));
  const config = getOrderPushConfig();
  if (!config.enabled || !config.fcm) return counts;
  const destinations = await sql`select d.id::text,d.employee_id::text as "employeeId", d.session_id::text as "sessionId",d.provider,d.registration,d.language
    from (${eligibleDevices()}) d
    left join menu_inventory_sync_alert_deliveries delivery on delivery.command_id=${id}::uuid
      and delivery.recipient_employee_id=d.employee_id and delivery.channel='fcm'
      and delivery.destination_key=concat(${deliveryKey}::text,':',d.id::text)
    where delivery.command_id is null or (delivery.status='failed' and delivery.next_attempt_at<=now())
      or (delivery.status='sending' and delivery.lease_until<now())
    order by d.id` as OrderPushDevice[];
  const deadline = Date.now() + 22_000;
  let next = 0;
  await Promise.all(Array.from({length: Math.min(4, destinations.length)}, async () => {
    while (next < destinations.length && Date.now() < deadline) {
      const device = destinations[next++];
      const token = device.registration.token ?? "";
      const lease = randomUUID();
      const destination = `${deliveryKey}:${device.id}`;
      try {
        const claimed = await sql`insert into menu_inventory_sync_alert_deliveries as delivery
          (command_id,recipient_employee_id,channel,destination_key,lease_token,lease_until)
          select outage.id,d.employee_id,'fcm',${destination},${lease}::uuid,now()+interval '2 minutes'
          from (${openOutage()}) outage cross join (${eligibleDevices()}) d
          where outage.id=${id}::uuid and outage.opened_at=${openedAt} and d.id=${device.id}::uuid and d.employee_id=${device.employeeId}::uuid
            and d.session_id=${device.sessionId}::uuid and d.registration->>'token'=${token}
          on conflict (command_id,recipient_employee_id,channel,destination_key) do update
          set status='sending',lease_token=excluded.lease_token,lease_until=excluded.lease_until,
            attempt_count=delivery.attempt_count+1,updated_at=now()
          where (delivery.status='failed' and delivery.next_attempt_at<=now())
            or (delivery.status='sending' and delivery.lease_until<now()) returning command_id`;
        if (!claimed.length) continue;
        let accepted = false;
        try {
          await sendOrderPush(device, {
            ...outageText(storeName, device.language), type:"store_inventory_sync",storeId,eventId:id,deliveryKey,
            href,priority:"high",expiresAt:String(Date.now()+300_000),
          }, {ttlSeconds:300});
          accepted = true;
          counts.delivered++;
        } catch (failure) {
          counts.failed++;
          if (failure instanceof OrderPushTransportError && failure.expired) {
            await sql`update store_order_push_devices set revoked_at=now() where id=${device.id}::uuid
              and employee_id=${device.employeeId}::uuid and session_id=${device.sessionId}::uuid
              and registration->>'token'=${token} and revoked_at is null`;
          }
        }
        await sql`update menu_inventory_sync_alert_deliveries set status=${accepted ? "sent" : "failed"},
          last_error=${accepted ? "" : "UBER_ITEMS_OUTAGE_FCM_FAILED"},accepted_at=case when ${accepted} then now() else null end,
          next_attempt_at=now()+least(3600,60*power(2,least(attempt_count-1,6)))*interval '1 second',lease_until=now(),updated_at=now()
          where command_id=${id}::uuid and recipient_employee_id=${device.employeeId}::uuid and channel='fcm'
            and destination_key=${destination} and lease_token=${lease}::uuid and status='sending'`;
      } catch {
        counts.failed++;
      }
    }
  }));
  return counts;
}
