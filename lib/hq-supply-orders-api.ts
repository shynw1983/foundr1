import { getSessionStoreScope, requireOsSession } from "./api-auth";
import { applyHqSupplyAction, listHqSupplyStores, readHqSupplyOrders } from "./hq-supply-orders-data";
import { roleHasPermission } from "./role-permissions";
import { assertStoreInventorySameOrigin, storeInventoryHeaders } from "./store-inventory-access";
import { canOrderStoreSupply, supplyOrderMaxLines, supplyOrderMaxQuantity } from "./store-supply-order-policy";
import { supplyChangeReasonLimit, supplyPlanBatchLimit, type SupplyChangeLine, type SupplyPlanBatch } from "./hq-supply-order-changes";

const headquartersRoles = new Set(["owner", "manager"]);
const headquartersActions = new Set(["catalog", "accept", "manualOrder", "manualDelivery", "ship", "correctHandoverTime", "invoice", "paid", "applyChange", "resolveChange"]);
const storeActions = new Set(["order", "receive", "confirmReceipt", "requestChange"]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const inputError = "入力内容を確認してください。";
const conflictError = "最新の発注状況を確認してください。";
const emptyData = { catalog: [], products: [], orders: [], invoices: [], unbilled: [], monthlyStats: [], dailyFulfillment: [] };

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: storeInventoryHeaders });
const fail = (error: string, status: number) => reply({ error }, status);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const validId = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const quantity = (value: unknown, minimum = 1) => integer(value, minimum, supplyOrderMaxQuantity);
const price = (value: unknown) => integer(value, 1, 100_000_000);
const validDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^[2-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
};
const validOptionalTime = (value: unknown): value is string | null | undefined =>
  value == null || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
    && validDate(value.slice(0, 10)));
const validOccurredAt = (value: unknown): value is string | null | undefined =>
  validOptionalTime(value) && (value == null || Date.parse(`${value}+09:00`) <= Date.now());

function cleanLines(raw: unknown, order: boolean) {
  if (!Array.isArray(raw) || !raw.length || raw.length > supplyOrderMaxLines) return null;
  const lines: Array<Record<string, unknown> & { key: string }> = [];
  const ids = new Set<string>();
  for (const line of raw) {
    if (!object(line) || !quantity(line.quantity, order ? 1 : 0)) return null;
    const id = order ? line.productId : line.itemId;
    if (!validId(id) || ids.has(id.toLowerCase())) return null;
    const key = id.toLowerCase();
    ids.add(key);
    if (order) {
      if (!price(line.unitPrice) || typeof line.unit !== "string" || !line.unit.trim() || line.unit.length > 200) return null;
      lines.push({ key, productId: key, quantity: line.quantity, unitPrice: line.unitPrice, unit: line.unit });
    } else {
      lines.push({ key, itemId: key, quantity: line.quantity });
    }
  }
  return lines.sort((a, b) => a.key.localeCompare(b.key)).map(({ key: _key, ...line }) => line);
}

function changePayload(body: Record<string, unknown>, reasonRequired: boolean) {
  const { orderId, requestId, mode, expectedRevision, expectedStatus, items } = body;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!validId(orderId) || !validId(requestId) || typeof mode !== "string" || !["amend", "cancel", "replace"].includes(mode)
    || !integer(expectedRevision, 0, 2_147_483_647) || (expectedStatus !== "requested" && expectedStatus !== "accepted")
    || (body.reason != null && typeof body.reason !== "string") || (reasonRequired && !reason) || reason.length > supplyChangeReasonLimit
    || !Array.isArray(items) || !items.length || items.length > supplyOrderMaxLines) return null;

  const lines: SupplyChangeLine[] = [];
  const ids = new Set<string>();
  for (const line of items) {
    if (!object(line) || !validId(line.itemId) || !quantity(line.accountedQuantity, 0) || !Array.isArray(line.batches)
      || line.batches.length > supplyPlanBatchLimit || (mode === "cancel" && line.batches.length)) return null;
    const itemId = line.itemId.toLowerCase();
    if (ids.has(itemId)) return null;
    ids.add(itemId);
    const batches: SupplyPlanBatch[] = [];
    for (const batch of line.batches) {
      if (!object(batch) || !quantity(batch.quantity) || !validOptionalTime(batch.scheduledAt)) return null;
      batches.push({ scheduledAt: batch.scheduledAt ?? null, quantity: batch.quantity });
    }
    const sum = batches.reduce((total, batch) => total + batch.quantity, mode === "replace" ? 0 : line.accountedQuantity);
    if (sum > supplyOrderMaxQuantity) return null;
    lines.push({ itemId, accountedQuantity: line.accountedQuantity, batches });
  }
  if (mode !== "cancel" && !lines.some(line => line.batches.length)) return null;
  return { orderId: orderId.toLowerCase(), requestId: requestId.toLowerCase(), mode, reason, expectedRevision, expectedStatus,
    items: lines.sort((left, right) => left.itemId.localeCompare(right.itemId)) };
}

function actionPayload(action: string, body: Record<string, unknown>): Record<string, unknown> | null {
  switch (action) {
    case "order": {
      const items = cleanLines(body.items, true);
      const method = body.fulfillmentMethod;
      if (!validId(body.requestId) || !items || !validOptionalTime(body.preferredAt)) return null;
      if (method !== undefined && method !== "delivery" && method !== "pickup") return null;
      if (method === undefined && body.preferredAt != null) return null;
      return { requestId: body.requestId.toLowerCase(), items, fulfillmentMethod: method, preferredAt: body.preferredAt ?? null };
    }
    case "manualDelivery":
    case "manualOrder": {
      const items = cleanLines(body.items, true);
      const { requestId, fulfillmentMethod, orderedAt, scheduledAt } = body;
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!validId(requestId) || !items || (fulfillmentMethod !== "pickup" && fulfillmentMethod !== "delivery")
        || !validOccurredAt(orderedAt) || !validOptionalTime(scheduledAt)
        || (body.reason != null && typeof body.reason !== "string") || reason.length > supplyChangeReasonLimit) return null;
      if (action === "manualDelivery") {
        if (typeof body.shippedAt !== "string" || !validOccurredAt(body.shippedAt) || orderedAt != null || scheduledAt != null) return null;
        return { requestId: requestId.toLowerCase(), items, fulfillmentMethod, shippedAt: body.shippedAt, reason };
      }
      return { requestId: requestId.toLowerCase(), items, fulfillmentMethod,
        orderedAt: orderedAt ?? null, scheduledAt: scheduledAt ?? null, reason };
    }
    case "catalog":
      return validId(body.productId) && price(body.unitPrice) && typeof body.active === "boolean"
        ? { productId: body.productId, unitPrice: body.unitPrice, active: body.active } : null;
    case "accept": {
      const items = cleanLines(body.items, false);
      if (!items || !validId(body.orderId) || (body.expectedDate !== null && !validDate(body.expectedDate))
        || !validOptionalTime(body.scheduledAt)) return null;
      return {
        orderId: body.orderId, expectedDate: body.expectedDate, items,
        scheduledAt: items.some(item => Number(item.quantity) > 0) ? body.scheduledAt ?? null : null
      };
    }
    case "ship":
      return validId(body.itemId) && validId(body.requestId) && quantity(body.quantity) && validOccurredAt(body.shippedAt)
        ? { itemId: body.itemId, requestId: body.requestId, quantity: body.quantity,
          ...(body.shippedAt == null ? {} : { shippedAt: body.shippedAt }) } : null;
    case "correctHandoverTime": {
      const { deliveryId, requestId, expectedShippedAt, shippedAt } = body;
      if (!validId(deliveryId) || !validId(requestId) || typeof shippedAt !== "string" || !validOccurredAt(shippedAt)
        || typeof expectedShippedAt !== "string"
        || !/^[2-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(expectedShippedAt)
        || !Number.isFinite(Date.parse(expectedShippedAt))) return null;
      return { deliveryId: deliveryId.toLowerCase(), requestId: requestId.toLowerCase(), expectedShippedAt, shippedAt };
    }
    case "confirmReceipt":
      return validId(body.deliveryId) ? { deliveryId: body.deliveryId } : null;
    case "receive":
      return validId(body.deliveryId) && quantity(body.quantity, 0) && validOccurredAt(body.receivedAt)
        ? { deliveryId: body.deliveryId, quantity: body.quantity,
          ...(body.receivedAt == null ? {} : { receivedAt: body.receivedAt }) } : null;
    case "invoice":
      if (body.expectedAmount !== undefined && (typeof body.expectedAmount !== "number"
        || !Number.isSafeInteger(body.expectedAmount) || body.expectedAmount < 0)) return null;
      return typeof body.month === "string" && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(body.month) ? { month: body.month, ...(body.expectedAmount === undefined ? {} : { expectedAmount: body.expectedAmount }) } : null;
    case "paid":
      return validId(body.invoiceId) ? { invoiceId: body.invoiceId } : null;
    case "requestChange":
    case "applyChange":
      return changePayload(body, action === "requestChange");
    case "resolveChange":
      return validId(body.changeId) && (body.decision === "approve" || body.decision === "reject")
        ? { changeId: body.changeId.toLowerCase(), decision: body.decision } : null;
    default:
      return null;
  }
}

export type HqSupplyNoticeAction = "order" | "requestChange" | "applyChange";

export async function handleHqSupplyOrderApi(request: Request, headquarters: boolean, write = false,
  dispatchNotice?: (eventId: string, action: HqSupplyNoticeAction, orderId: string) => void,
  nativePushEnabled = Boolean(dispatchNotice)) {
  try {
    if (write) {
      const invalidOrigin = assertStoreInventorySameOrigin(request);
      if (invalidOrigin) return invalidOrigin;
    }
    const employee = await requireOsSession();
    if (!employee) return fail("ログインしてください。", 401);
    const allowedRole = headquarters ? headquartersRoles.has(employee.role) : canOrderStoreSupply(employee.role);
    if (!allowedRole || !await roleHasPermission(
      employee.role,
      headquarters ? "module.hq_supply_orders" : "module.orders",
      { fresh: write }
    )) {
      return fail("発注を操作する権限がありません。", 403);
    }

    const scope = await getSessionStoreScope(employee);
    if (!write) {
      const params = new URL(request.url).searchParams;
      const requestedStore = params.get("storeId");
      const stores = await listHqSupplyStores(scope);
      if (requestedStore && !stores.some(store => store.id === requestedStore.toLowerCase())) {
        return fail("この店舗を操作する権限がありません。", 403);
      }
      const storeId = requestedStore?.toLowerCase() || stores[0]?.id || null;
      const dailyStoreIds = headquarters && params.get("dailyScope") === "all" ? stores.map(store => store.id) : [];
      const data = storeId ? await readHqSupplyOrders(storeId, headquarters, dailyStoreIds) : emptyData;
      return reply({ ...data, stores, storeId, employeeId: employee.id, canIssueInvoices: await roleHasPermission(employee.role, "invoices.issue") });
    }

    const body: unknown = await request.json().catch(() => null);
    if (!object(body) || !validId(body.storeId) || typeof body.action !== "string") return fail(inputError, 400);
    if (!(headquarters ? headquartersActions : storeActions).has(body.action)) return fail("発注を操作する権限がありません。", 403);
    if (body.expectedEmployeeId !== employee.id) return fail("操作するアカウントが変わりました。", 409);
    const storeId = body.storeId.toLowerCase();
    if (!scope.allStores && !scope.storeIds.includes(storeId)) return fail("この店舗を操作する権限がありません。", 403);
    const payload = actionPayload(body.action, body);
    if (!payload) return fail(inputError, 400);
    const notice = body.action === "order" || body.action === "requestChange" || body.action === "applyChange" ? body.action : null;
    const enqueuePush = notice !== null && nativePushEnabled;
    const id = await applyHqSupplyAction(storeId, employee.id, body.action, payload, enqueuePush);
    if (!id) {
      const conflict = body.action === "invoice" ? "請求対象の納品または締め月を確認してください。" : conflictError;
      return fail(conflict, 409);
    }
    if (notice && dispatchNotice) {
      const orderId = notice === "order" ? id : String(payload.orderId);
      try { dispatchNotice(id, notice, orderId); }
      catch { console.error("hq_supply_push_schedule_failed"); } // The minute drain can recover.
    }
    return reply(body.action === "receive" ? { id, receivedQuantity: payload.quantity } : { id });
  } catch (error) {
    if (error instanceof Error && error.message === "hq_supply_pending_receipts") {
      return fail("店舗の受領確認が必要なため、請求を確定できません。", 409);
    }
    if (error instanceof Error && error.message === "hq_supply_invoice_amount_changed") {
      return fail("請求対象額が変わりました。最新の金額を確認してください。", 409);
    }
    if (error instanceof Error && error.message === "hq_supply_quantity_changed") return fail(conflictError, 409);
    if (error instanceof Error && error.message === "hq_supply_handover_after_receipt") {
      return fail("発送・引渡日時は店舗の受領日時以前を指定してください。", 409);
    }
    if (error instanceof Error && error.message === "hq_supply_catalog_changed") {
      return fail("商品、単位または供給価格が変わりました。最新の内容を確認してください。", 409);
    }
    const code = object(error) ? error.code : undefined;
    if (code === "23505") return fail(conflictError, 409);
    console.error("hq_supply_order_request_failed", code ?? "unknown");
    return fail("発注を処理できませんでした。時間をおいてもう一度お試しください。", 503);
  }
}
