import { sql } from "../../../../../lib/db";
import { getOrderPushRules, hashPushValue } from "../../../../../lib/store-order-push";
import { getOrderPushConfig } from "../../../../../lib/store-order-push-transport";
import { authenticateOrderPushDevice } from "../../../../../lib/store-order-push-device-auth";

export const dynamic = "force-dynamic";
type PresenceUpdate = { storeId: string; ruleKey: string; ruleVersion: string; state: string; observedAt: string };

export async function POST(request: Request) {
  if (!getOrderPushConfig().enabled) return Response.json({ error: "disabled" }, { status: 503 });
  const device = await authenticateOrderPushDevice(request);
  if (!device) return Response.json({ error: "unauthorized" }, { status: 401 });
  const rules = await getOrderPushRules(String(device.employeeId));
  const body = await request.json().catch(() => ({}));
  const registration = typeof body.token === "string" && body.token.length >= 20 && body.token.length <= 4096
    ? { token: body.token, inventorySyncVersion: body.inventorySyncVersion === 1 ? 1 : 0 } : null;
  const latestPresence = new Map<string, PresenceUpdate>();
  const now = Date.now();
  if (Array.isArray(body.presence)) {
    for (const presence of body.presence.slice(0, 50)) {
      if (!presence || typeof presence !== "object") continue;
      const rule = rules.find((rule) => rule.storeId === presence.storeId && rule.key === presence.ruleKey);
      const observed = Number(presence.observedAt);
      if (!rule || !["inside", "outside", "unknown"].includes(presence.state) || !Number.isFinite(observed) || observed > now + 60_000 || observed < now - 86_400_000) continue;
      const observedAt = new Date(observed).toISOString();
      if ((latestPresence.get(rule.storeId)?.observedAt ?? "") > observedAt) continue;
      latestPresence.set(rule.storeId, { storeId: rule.storeId, ruleKey: rule.key, ruleVersion: rule.ruleVersion, state: presence.state, observedAt });
    }
  }
  if (registration || latestPresence.size) {
    // A request authenticated before logout or a rebind must not carry old
    // location, capability or token data into the replacement binding.
    const current = await sql`
      with binding as materialized (
        select d.id, d.employee_id, e.role from store_order_push_devices d
        join employees e on e.id = d.employee_id and e.status = 'active'
        join employee_sessions es on es.id = d.session_id and es.employee_id = e.id
          and es.session_version = e.session_version and es.revoked_at is null and es.expires_at > now()
        where d.id = ${device.id}::uuid and d.employee_id = ${device.employeeId}::uuid and d.session_id = ${device.sessionId}::uuid
          and d.presence_token_hash = ${device.presenceTokenHash} and d.revoked_at is null
        for update of d for share of es, e
      ), saved_registration as (
        update store_order_push_devices d
        set registration = d.registration || ${registration ? JSON.stringify(registration) : null}::jsonb,
          endpoint_hash = ${registration ? hashPushValue(registration.token) : null}, updated_at = now()
        from binding where d.id = binding.id and ${registration !== null}::boolean
      ), saved_presence as (
        insert into store_order_push_presence (device_id, store_id, rule_key, state, observed_at)
        select b.id, p.store_id, u."ruleKey", u.state, u."observedAt"
        from binding b cross join jsonb_to_recordset(${JSON.stringify([...latestPresence.values()])}::jsonb)
          as u("storeId" uuid, "ruleKey" text, "ruleVersion" uuid, state text, "observedAt" timestamptz)
        join store_order_push_preferences p on p.store_id = u."storeId" and p.rule_version = u."ruleVersion" and p.enabled
        join stores s on s.id = p.store_id and s.status = 'active'
        where p.employee_id = b.employee_id and (b.role in ('owner', 'manager') or exists (
          select 1 from employee_scopes sc where sc.employee_id = b.employee_id and sc.scope_type = 'store' and sc.store_id = s.id
        ))
        on conflict (device_id, store_id) do update set rule_key = excluded.rule_key, state = excluded.state, observed_at = excluded.observed_at
        where store_order_push_presence.observed_at <= excluded.observed_at
      )
      select id from binding
    `;
    if (!current.length) return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  return Response.json({ ok: true, rules });
}
