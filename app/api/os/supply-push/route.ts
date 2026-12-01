import { getSessionStoreScope, requireOsSession } from "../../../../lib/api-auth";
import { registerHqSupplyPushDevice, revokeHqSupplyPushDevice } from "../../../../lib/hq-supply-push";
import { roleHasPermission } from "../../../../lib/role-permissions";
import { getHqSupplyPushConfig } from "../../../../lib/store-order-push-transport";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sameOrigin = (request: Request) =>
  request.headers.get("origin") === new URL(request.url).origin && request.headers.get("sec-fetch-site") !== "cross-site";
const response = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
const fail = (error: string, status: number) => response({ error }, status);

async function getAccess() {
  const session = await requireOsSession();
  if (!session?.sessionId) return { error: fail("session_required", 401) } as const;
  if (!["owner", "manager"].includes(session.role) || !await roleHasPermission(session.role, "module.hq_supply_orders", { fresh: true })) {
    return { error: fail("permission_required", 403) } as const;
  }
  const scope = await getSessionStoreScope(session);
  const storeId = scope.allStores ? null : scope.storeIds[0]?.toLowerCase() ?? null;
  if (!scope.allStores && !storeId) return { error: fail("permission_required", 403) } as const;
  return { sessionId: session.sessionId, employeeId: session.id, storeId } as const;
}

async function readBody(request: Request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || !body || !("installationId" in body)
    || typeof body.installationId !== "string" || !uuid.test(body.installationId)) return null;
  return { installationId: body.installationId, token: "token" in body ? body.token : null,
    expectedSessionId: "expectedSessionId" in body ? body.expectedSessionId : undefined };
}

export async function GET() {
  try {
    const access = await getAccess();
    if (access.error) return access.error;
    const { enabled, firebase } = getHqSupplyPushConfig();
    return response({ enabled, sessionId: access.sessionId, storeId: access.storeId,
      ...(firebase ? { employeeId: access.employeeId, firebase } : {}) });
  } catch {
    return fail("push_unavailable", 503);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail("invalid_origin", 403);
  try {
    const access = await getAccess();
    if (access.error) return access.error;
    if (!getHqSupplyPushConfig().enabled) return fail("push_disabled", 503);
    const body = await readBody(request);
    if (!body || typeof body.token !== "string" || !/^[!-~]{20,4096}$/.test(body.token)) return fail("invalid_device", 400);
    if (body.expectedSessionId !== undefined && body.expectedSessionId !== access.sessionId) return fail("scope_or_session_changed", 403);
    const saved = await registerHqSupplyPushDevice({ ...access, installationId: body.installationId, token: body.token });
    return saved ? response({ ok: true, storeId: access.storeId }) : fail("scope_or_session_changed", 403);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "23505") return fail("token_already_registered", 409);
    return fail("push_unavailable", 503);
  }
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return fail("invalid_origin", 403);
  try {
    const session = await requireOsSession();
    if (!session?.sessionId) return fail("session_required", 401);
    const body = await readBody(request);
    if (!body) return fail("invalid_device", 400);
    await revokeHqSupplyPushDevice(body.installationId, session.id, session.sessionId);
    return response({ ok: true });
  } catch {
    return fail("push_unavailable", 503);
  }
}
