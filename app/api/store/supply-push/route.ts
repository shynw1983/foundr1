import { getSessionStoreScope, requireOsSession } from "../../../../lib/api-auth";
import { registerHqSupplyPushDevice, revokeHqSupplyPushDevice } from "../../../../lib/hq-supply-push";
import { listHqSupplyStores } from "../../../../lib/hq-supply-orders-data";
import { roleHasPermission } from "../../../../lib/role-permissions";
import { assertStoreInventorySameOrigin, storeInventoryHeaders } from "../../../../lib/store-inventory-access";
import { getStoreSupplyPushConfig } from "../../../../lib/store-order-push-transport";
import { canOrderStoreSupply } from "../../../../lib/store-supply-order-policy";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers: storeInventoryHeaders });
const fail = (error: string, status: number) => reply({ error }, status);

async function authorizedStore(request: Request) {
  const account = await requireOsSession();
  if (!account?.sessionId) return { error: fail("session_required", 401) } as const;
  if (!canOrderStoreSupply(account.role) || !await roleHasPermission(account.role, "module.orders", { fresh: true })) {
    return { error: fail("permission_required", 403) } as const;
  }
  const storeId = new URL(request.url).searchParams.get("storeId")?.toLowerCase();
  if (!storeId || !uuid.test(storeId)) return { error: fail("invalid_store", 400) } as const;
  const scope = await getSessionStoreScope(account);
  if (!(await listHqSupplyStores(scope)).some(store => store.id === storeId)) {
    return { error: fail("permission_required", 403) } as const;
  }
  return { storeId, employeeId: account.id, sessionId: account.sessionId } as const;
}

async function deviceBody(request: Request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const body = await request.json().catch(() => null) as { installationId?: unknown; token?: unknown; expectedSessionId?: unknown } | null;
  if (!body || typeof body.installationId !== "string" || !uuid.test(body.installationId)) return null;
  return { installationId: body.installationId, token: body.token, expectedSessionId: body.expectedSessionId };
}

export async function GET(request: Request) {
  try {
    const access = await authorizedStore(request);
    if (access.error) return access.error;
    const { enabled, firebase } = getStoreSupplyPushConfig();
    return reply({ enabled, sessionId: access.sessionId, storeId: access.storeId, ...(firebase ? { firebase } : {}) });
  } catch { return fail("push_unavailable", 503); }
}

export async function POST(request: Request) {
  const denied = assertStoreInventorySameOrigin(request);
  if (denied) return denied;
  try {
    const access = await authorizedStore(request);
    if (access.error) return access.error;
    if (!getStoreSupplyPushConfig().enabled) return fail("push_disabled", 503);
    const body = await deviceBody(request);
    if (!body || typeof body.token !== "string" || !/^[!-~]{20,4096}$/.test(body.token)) return fail("invalid_device", 400);
    if (body.expectedSessionId !== access.sessionId) return fail("scope_or_session_changed", 403);
    const saved = await registerHqSupplyPushDevice({ ...access, installationId: body.installationId, token: body.token, surface: "store" });
    return saved ? reply({ ok: true, storeId: access.storeId }) : fail("scope_or_session_changed", 403);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "23505") return fail("token_already_registered", 409);
    return fail("push_unavailable", 503);
  }
}

export async function DELETE(request: Request) {
  const denied = assertStoreInventorySameOrigin(request);
  if (denied) return denied;
  try {
    const account = await requireOsSession();
    if (!account?.sessionId) return fail("session_required", 401);
    const body = await deviceBody(request);
    if (!body) return fail("invalid_device", 400);
    await revokeHqSupplyPushDevice(body.installationId, account.id, account.sessionId, "store");
    return reply({ ok: true });
  } catch { return fail("push_unavailable", 503); }
}
