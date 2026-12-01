import { createHash } from "node:crypto";
import { sql } from "./db";
import {
  getHqSupplyPushConfig, getStoreSupplyPushConfig, OrderPushTransportError, sendHqSupplyPush, sendStoreSupplyPush
} from "./store-order-push-transport";

type Surface = "os" | "store";
type Installation = {
  installationId: string; employeeId: string; sessionId: string; storeId: string | null; token: string; surface?: Surface;
};

export async function registerHqSupplyPushDevice(device: Installation) {
  const tokenHash = createHash("sha256").update(device.token).digest("hex");
  const surface = device.surface ?? "os";
  const rows = await sql`
    insert into hq_supply_push_devices as d (installation_id, employee_id, session_id, scope_store_id, token, token_hash, surface)
    select ${device.installationId}::uuid, s.employee_id, s.session_id, ${device.storeId}::uuid, ${device.token}, ${tokenHash}, ${surface}
    from (
      select session_id, employee_id from hq_supply_push_active_sessions where ${surface} = 'os'
      union all
      select session_id, employee_id from hq_supply_push_active_store_sessions
      where ${surface} = 'store' and store_id = ${device.storeId}::uuid
    ) s
    where s.session_id = ${device.sessionId}::uuid and s.employee_id = ${device.employeeId}::uuid
      and (${device.storeId}::uuid is null or exists (
        select 1 from stores where id = ${device.storeId}::uuid and status = 'active'
      ))
    on conflict (installation_id) do update set employee_id = excluded.employee_id, session_id = excluded.session_id,
      scope_store_id = excluded.scope_store_id, token = excluded.token, token_hash = excluded.token_hash, surface = excluded.surface,
      binding_id = case when d.session_id <> excluded.session_id or d.employee_id <> excluded.employee_id
        or d.scope_store_id is distinct from excluded.scope_store_id or d.token_hash <> excluded.token_hash
        or d.surface <> excluded.surface or d.revoked_at is not null then gen_random_uuid() else d.binding_id end,
      revoked_at = null
    returning installation_id
  `;
  return rows.length > 0;
}

export async function revokeHqSupplyPushDevice(installationId: string, employeeId: string, sessionId: string, surface: Surface = "os") {
  await sql`
    update hq_supply_push_devices set revoked_at = now()
    where installation_id = ${installationId}::uuid and employee_id = ${employeeId}::uuid
      and session_id = ${sessionId}::uuid and surface = ${surface} and revoked_at is null
  `;
}

// Separate statements in one HTTP transaction let claims see the deliveries just fanned out.
// Existing new-order outbox and delivery keys keep every prior completed or in-flight state.
function fanoutDue(orderId: string | null, osEnabled: boolean) {
  return sql`
    with due as (
      select q.order_id
      from hq_supply_push_outbox q
      where ${osEnabled} and q.fanout_at is null and q.created_at > now() - interval '10 minutes'
        and (${orderId}::uuid is null or q.order_id = ${orderId}::uuid)
      order by q.created_at limit 12 for update skip locked
    ), fanned_out as (
      update hq_supply_push_outbox outbox
      set fanout_at = now() from due where outbox.order_id = due.order_id
      returning outbox.order_id
    )
    insert into hq_supply_push_deliveries (order_id, installation_id, binding_id)
    select o.id, d.installation_id, d.binding_id
    from fanned_out f
    join hq_supply_orders o on o.id = f.order_id and o.status = 'requested'
    join stores s on s.id = o.store_id and s.status = 'active'
    join hq_supply_push_eligible_devices d on d.surface = 'os' and (d.scope_store_id is null or d.scope_store_id = o.store_id)
    on conflict do nothing
  `;
}

function fanoutChangesDue(orderId: string | null, osEnabled: boolean, storeEnabled: boolean) {
  return sql`
    with due as (
      select q.change_id
      from hq_supply_change_push_outbox q join hq_supply_order_changes c on c.id = q.change_id
      where q.fanout_at is null and q.created_at > now() - interval '10 minutes'
        and (${orderId}::uuid is null or c.order_id = ${orderId}::uuid)
        and ((q.event_type = 'hq_supply_change_requested' and ${osEnabled})
          or (q.event_type = 'hq_supply_change_applied' and ${storeEnabled}))
      order by q.created_at limit 12 for update of q skip locked
    ), fanned_out as (
      update hq_supply_change_push_outbox outbox
      set fanout_at = now() from due where outbox.change_id = due.change_id
      returning outbox.change_id, outbox.event_type
    )
    insert into hq_supply_change_push_deliveries (change_id, installation_id, binding_id)
    select c.id, d.installation_id, d.binding_id
    from fanned_out f join hq_supply_order_changes c on c.id = f.change_id
    join hq_supply_orders o on o.id = c.order_id
    join stores s on s.id = o.store_id and s.status = 'active'
    join hq_supply_push_eligible_devices d on
      (f.event_type = 'hq_supply_change_requested' and c.source = 'store' and c.status = 'pending'
        and d.surface = 'os' and (d.scope_store_id is null or d.scope_store_id = o.store_id))
      or (f.event_type = 'hq_supply_change_applied' and c.source = 'headquarters' and c.status = 'applied'
        and d.surface = 'store' and d.scope_store_id = o.store_id)
    on conflict do nothing
  `;
}

type Claim = { claim_id: string; queue: "order" | "change" };

function claimDue(orderId: string | null, osEnabled: boolean, storeEnabled: boolean) {
  return sql`
    with order_due as (
      select p.order_id as event_id, p.installation_id, p.next_attempt_at
      from hq_supply_push_deliveries p
      join hq_supply_push_outbox q on q.order_id = p.order_id and q.created_at > now() - interval '10 minutes'
      where ${osEnabled} and p.finished_at is null and p.attempts < 3 and p.next_attempt_at <= now()
        and (${orderId}::uuid is null or p.order_id = ${orderId}::uuid)
      order by p.next_attempt_at, p.order_id, p.installation_id
      limit 12 for update of p skip locked
    ), change_due as (
      select p.change_id as event_id, p.installation_id, p.next_attempt_at
      from hq_supply_change_push_deliveries p
      join hq_supply_change_push_outbox q on q.change_id = p.change_id and q.created_at > now() - interval '10 minutes'
      join hq_supply_order_changes c on c.id = q.change_id
      where p.finished_at is null and p.attempts < 3 and p.next_attempt_at <= now()
        and (${orderId}::uuid is null or c.order_id = ${orderId}::uuid)
        and ((q.event_type = 'hq_supply_change_requested' and ${osEnabled})
          or (q.event_type = 'hq_supply_change_applied' and ${storeEnabled}))
      order by p.next_attempt_at, p.change_id, p.installation_id
      limit 12 for update of p skip locked
    ), due as (
      select * from (
        select event_id, installation_id, next_attempt_at, 'order' as queue from order_due
        union all
        select event_id, installation_id, next_attempt_at, 'change' as queue from change_due
      ) candidates order by next_attempt_at, event_id, installation_id limit 12
    ), orders_claimed as (
      update hq_supply_push_deliveries p set
        claim_id = gen_random_uuid(), attempts = p.attempts + 1, next_attempt_at = now() + interval '90 seconds',
        last_attempt_at = now(), provider_outcome = 'sending', error_code = null
      from due where due.queue = 'order' and (p.order_id, p.installation_id) = (due.event_id, due.installation_id)
      returning p.claim_id::text, 'order' as queue
    ), changes_claimed as (
      update hq_supply_change_push_deliveries p set
        claim_id = gen_random_uuid(), attempts = p.attempts + 1, next_attempt_at = now() + interval '90 seconds',
        last_attempt_at = now(), provider_outcome = 'sending', error_code = null
      from due where due.queue = 'change' and (p.change_id, p.installation_id) = (due.event_id, due.installation_id)
      returning p.claim_id::text, 'change' as queue
    )
    select * from orders_claimed union all select * from changes_claimed
  `;
}

type Delivery = {
  order_id: string; event_id: string; event_type: string; surface: Surface;
  claim_id: string; token: string; session_id: string; store_id: string; binding_id: string; ttl: number;
};
type DeliveryResult = {
  claim_id: string; state: "sent" | "retry" | "expired" | "skipped"; binding_id?: string; error_code?: string;
};

async function finishClaims(results: DeliveryResult[]) {
  await sql`
    with outcomes as (
      select * from jsonb_to_recordset(${JSON.stringify(results)}::jsonb) as r(claim_id uuid, state text, binding_id uuid, error_code text)
    ), completed_orders as (
      update hq_supply_push_deliveries p
      set claim_id = null, next_attempt_at = now() + interval '30 seconds',
        finished_at = case when r.state = 'retry' and p.attempts < 3 then null else now() end,
        provider_outcome = case when r.state = 'retry' and p.attempts >= 3 then 'failed' else r.state end,
        error_code = r.error_code
      from outcomes r where p.claim_id = r.claim_id
      returning p.installation_id, r.state, r.binding_id
    ), completed_changes as (
      update hq_supply_change_push_deliveries p
      set claim_id = null, next_attempt_at = now() + interval '30 seconds',
        finished_at = case when r.state = 'retry' and p.attempts < 3 then null else now() end,
        provider_outcome = case when r.state = 'retry' and p.attempts >= 3 then 'failed' else r.state end,
        error_code = r.error_code
      from outcomes r where p.claim_id = r.claim_id
      returning p.installation_id, r.state, r.binding_id
    ), completed as (
      select * from completed_orders union all select * from completed_changes
    )
    update hq_supply_push_devices d set revoked_at = now() from completed c
    where c.state = 'expired' and d.installation_id = c.installation_id and d.binding_id = c.binding_id and d.revoked_at is null
  `;
}

async function readActiveDeliveries(claims: Claim[]) {
  // Recheck enrollment, scope, current permission/session and event state at dispatch;
  // neither a prior registration nor a queued claim grants access.
  const claimIds = claims.map(c => c.claim_id);
  const rows = await sql`
    with active as (
      select p.order_id, p.order_id as event_id, 'hq_supply_order' as event_type, 'os' as surface,
        p.claim_id, p.installation_id, p.binding_id, q.created_at
      from hq_supply_push_deliveries p
      join hq_supply_push_outbox q on q.order_id = p.order_id
      join hq_supply_orders o on o.id = p.order_id and o.status = 'requested'
      where p.claim_id = any(${claimIds}::uuid[]) and p.next_attempt_at > now() and p.finished_at is null
      union all
      select c.order_id, c.id, q.event_type,
        case when q.event_type = 'hq_supply_change_requested' then 'os' else 'store' end,
        p.claim_id, p.installation_id, p.binding_id, q.created_at
      from hq_supply_change_push_deliveries p
      join hq_supply_change_push_outbox q on q.change_id = p.change_id
      join hq_supply_order_changes c on c.id = q.change_id
      where p.claim_id = any(${claimIds}::uuid[]) and p.next_attempt_at > now() and p.finished_at is null
        and ((q.event_type = 'hq_supply_change_requested' and c.source = 'store' and c.status = 'pending')
          or (q.event_type = 'hq_supply_change_applied' and c.source = 'headquarters' and c.status = 'applied'))
    )
    select a.order_id::text, a.event_id::text, a.event_type, a.surface, a.claim_id::text,
      d.token, d.session_id::text, o.store_id::text, d.binding_id::text,
      floor(extract(epoch from a.created_at + interval '10 minutes' - now()))::int as ttl
    from active a join hq_supply_orders o on o.id = a.order_id
    join stores s on s.id = o.store_id and s.status = 'active'
    join hq_supply_push_eligible_devices d on d.installation_id = a.installation_id and d.binding_id = a.binding_id
      and d.surface = a.surface and (d.scope_store_id is null or d.scope_store_id = o.store_id)
    where a.created_at > now() - interval '10 minutes'
  `;
  return new Map((rows as Delivery[]).map(row => [row.claim_id, row]));
}

function safeErrorCode(error: unknown) {
  if (error instanceof OrderPushTransportError && /^[A-Z0-9_]{1,80}$/.test(error.message)) return error.message;
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) return "FCM_TIMEOUT";
  return "FCM_UNAVAILABLE";
}

async function sendClaim(claim: Claim, current: Delivery | undefined): Promise<DeliveryResult> {
  const claim_id = claim.claim_id;
  if (!current || current.ttl < 1) return { claim_id, state: "skipped", error_code: "EVENT_OR_RECIPIENT_INACTIVE" };
  const isChange = current.event_type !== "hq_supply_order";
  const payload: Record<string, string> = {
    type: current.event_type,
    sessionId: current.session_id,
    orderId: current.order_id,
    storeId: current.store_id,
    title: "本部発注",
    body: current.event_type === "hq_supply_change_requested" ? "発注の変更申請が届きました。"
      : current.event_type === "hq_supply_change_applied" ? "本部が発注内容を変更しました。確認してください。" : "新しい発注が届きました。"
  };
  if (isChange) payload.eventId = current.event_id;
  try {
    await (current.surface === "os" ? sendHqSupplyPush : sendStoreSupplyPush)(current.token, payload, current.ttl);
  } catch (error) {
    if (error instanceof OrderPushTransportError && error.expired) {
      return { claim_id, state: "expired", binding_id: current.binding_id, error_code: safeErrorCode(error) };
    }
    return { claim_id, state: "retry", error_code: safeErrorCode(error) };
  }
  return { claim_id, state: "sent" };
}

export async function dispatchHqSupplyPush(orderId: string | null = null) {
  const empty = { checked: 0, sent: 0, failed: 0 };
  const osEnabled = getHqSupplyPushConfig().enabled;
  const storeEnabled = getStoreSupplyPushConfig().enabled;
  if (!osEnabled && !storeEnabled) return empty;
  const queries = [fanoutDue(orderId, osEnabled), fanoutChangesDue(orderId, osEnabled, storeEnabled), claimDue(orderId, osEnabled, storeEnabled)];
  if (orderId === null) {
    // Retain bounded provider diagnostics for one day, then cascade only push delivery records.
    queries.push(sql`
      with removed as (
        delete from hq_supply_push_outbox q where q.order_id in (
          select order_id from hq_supply_push_outbox
          where created_at < now() - interval '1 day' order by created_at limit 40 for update skip locked
        )
      )
      delete from hq_supply_change_push_outbox q where q.change_id in (
        select change_id from hq_supply_change_push_outbox
        where created_at < now() - interval '1 day' order by created_at limit 40 for update skip locked
      )
    `);
  }
  const [, , claimed] = await sql.transaction(queries);
  const claims = claimed as Claim[];
  if (!claims.length) return empty;
  const active = await readActiveDeliveries(claims);
  const outcomes = await Promise.all(claims.map(claim => sendClaim(claim, active.get(claim.claim_id))));
  await finishClaims(outcomes);
  return {
    checked: outcomes.length,
    sent: outcomes.filter(outcome => outcome.state === "sent").length,
    failed: outcomes.filter(outcome => outcome.state === "retry" || outcome.state === "expired").length
  };
}
