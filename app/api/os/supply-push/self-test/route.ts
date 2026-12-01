import { randomUUID } from "node:crypto";
import { requireOsSession, getSessionStoreScope } from "../../../../../lib/api-auth";
import { sql } from "../../../../../lib/db";
import { roleHasPermission } from "../../../../../lib/role-permissions";
import { assertStoreInventorySameOrigin, storeInventoryHeaders } from "../../../../../lib/store-inventory-access";
import { getHqSupplyPushConfig, sendHqSupplyPush, OrderPushTransportError } from "../../../../../lib/store-order-push-transport";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (error: string, status: number) => Response.json({ error }, { status, headers: storeInventoryHeaders });

export async function POST(request: Request) {
  const denied = assertStoreInventorySameOrigin(request);
  if (denied) return denied;
  try {
    const account = await requireOsSession();
    if (!account?.sessionId) return fail("session_required", 401);
    if (!["owner", "manager"].includes(account.role) || !await roleHasPermission(account.role, "module.hq_supply_orders", { fresh: true })) {
      return fail("permission_required", 403);
    }
    if (!getHqSupplyPushConfig().enabled) return fail("push_disabled", 503);
    const body = await request.json().catch(() => null) as { installationId?: unknown } | null;
    if (!body || typeof body.installationId !== "string" || !uuid.test(body.installationId)) return fail("invalid_device", 400);
    const scope = await getSessionStoreScope(account);
    const [device] = await sql`
      with chosen as (
        select d.installation_id, s.id as store_id
        from hq_supply_push_eligible_devices d
        join lateral (
          select id from stores where status = 'active'
            and (d.scope_store_id is null or id = d.scope_store_id)
            and (${scope.allStores} or id = any(${scope.storeIds}::uuid[]))
          order by id limit 1
        ) s on true
        where d.surface = 'os' and d.installation_id = ${body.installationId}::uuid
          and d.employee_id = ${account.id}::uuid and d.session_id = ${account.sessionId}::uuid
      )
      update hq_supply_push_devices d set last_test_at = now()
      from chosen where d.installation_id = chosen.installation_id and d.revoked_at is null
        and d.surface = 'os' and d.session_id = ${account.sessionId}::uuid
        and (d.scope_store_id is null or d.scope_store_id = chosen.store_id)
        and (d.last_test_at is null or d.last_test_at < now() - interval '60 seconds')
      returning d.token, chosen.store_id::text
    `;
    if (!device) return fail("device_not_ready_or_rate_limited", 409);
    await sendHqSupplyPush(String(device.token), {
      type: "hq_supply_test", eventId: randomUUID(), sessionId: account.sessionId, storeId: String(device.store_id),
      title: "本部発注の通知テスト", body: "この端末に通知が届きました。"
    }, 60);
    return Response.json({ accepted: true }, { headers: storeInventoryHeaders });
  } catch (error) {
    if (error instanceof OrderPushTransportError) {
      console.error("hq_supply_push_test_failed", error.message);
      return fail("provider_delivery_failed", 502);
    }
    return fail("push_unavailable", 503);
  }
}
