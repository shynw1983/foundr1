import { createStoreOrderPushPresenceToken, type EmployeeSession } from "./auth";
import { sql } from "./db";
import { canUseFullStoreWorkbench } from "./store-inventory-policy";
import { getOrderPushRules, hashPushValue } from "./store-order-push";

export async function rebindStoreOrderPushDevice(session: EmployeeSession, token: string, previousDeviceId: string) {
  if (!session.sessionId || !canUseFullStoreWorkbench(session.role)) return null;
  const endpointHash = hashPushValue(token);
  const presenceToken = createStoreOrderPushPresenceToken(session.id, session.sessionId, endpointHash);
  const presenceTokenHash = hashPushValue(presenceToken);

  // Older Store APKs retain the FCM token on logout, but clear the old binding.
  // Match both the prior endpoint and its owner. Only explicit registration can
  // enroll a new device, transfer an endpoint, or re-enable a disabled device.
  const rows = await sql`
    with current_login as materialized (
      select es.id, es.employee_id, es.created_at
      from employee_sessions es join employees e on e.id = es.employee_id
      where es.id = ${session.sessionId}::uuid and e.id = ${session.id}::uuid
        and es.surface = 'store' and es.revoked_at is null
        and e.status = 'active' and e.role = ${session.role}
        and es.session_version = e.session_version and e.session_version = ${session.sessionVersion}
        and (es.expires_at > now() or (e.role = 'store_terminal' and es.created_at > now() - interval '400 days'))
        and exists (
          select 1 from stores s where s.status = 'active' and (e.role in ('owner', 'manager') or exists (
            select 1 from employee_scopes sc where sc.employee_id = e.id and sc.scope_type = 'store' and sc.store_id = s.id
          ))
        )
      for share of es, e
    ), binding as materialized (
      select d.id, current_login.id as session_id
      from current_login join store_order_push_devices d on d.employee_id = current_login.employee_id
      where d.endpoint_hash = ${endpointHash} and d.provider = 'fcm' and d.revoked_at is null
        and d.registration->>'token' = ${token}
        and (${previousDeviceId} = '' or d.id::text = ${previousDeviceId})
        and (d.session_id = current_login.id or exists (
          select 1 from employee_sessions prior where prior.id = d.session_id
            and prior.employee_id = d.employee_id and prior.created_at < current_login.created_at
        ))
      for update of d
    ), rebound as (
      update store_order_push_devices d
      set session_id = binding.session_id, presence_token_hash = ${presenceTokenHash}, updated_at = now()
      from binding where d.id = binding.id
        and (d.session_id <> binding.session_id or d.presence_token_hash <> ${presenceTokenHash})
      returning d.id
    ), cleared as (
      delete from store_order_push_presence p using rebound where p.device_id = rebound.id
    )
    select id::text from binding
  `;
  if (!rows[0]) return null;
  return { deviceId: String(rows[0].id), sessionId: session.sessionId, presenceToken, rules: await getOrderPushRules(session.id) };
}
