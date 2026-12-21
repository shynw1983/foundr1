import { publishStoreRelayWakeAfterResponse } from '../../../../../lib/store-relay-realtime';
import { randomUUID } from "node:crypto";
import { requireOsSession } from "../../../../../lib/api-auth";
import { sql } from "../../../../../lib/db";
import { returnPosPoints } from "../../../../../lib/pos-points-server";
import { reverseLoyaltyForRefundedOrder } from "../../../../../lib/loyalty";
import { publishStoreOperationalEvent } from "../../../../../lib/order-realtime";
import { getCashBreakdownTotal, normalizeCashBreakdown, type CashBreakdown } from "../../../../../lib/pos-cash-denominations";
import { syncWebReservationToSalesOrder } from "../../../../../lib/sales-orders";
import { getStoreCashBusinessDayState } from "../../../../../lib/store-business-hours";
import { getScopedStoreFilter, getStoreOrderAccess } from "../../../../../lib/store-order-access";
import { roleHasPermission } from "../../../../../lib/role-permissions";
import { PosCashSessionChangedError, posCashSessionGuards, posCashStoreLock, posCashFinancialGuard } from "../../../../../lib/pos-bowl-data";

export const dynamic = "force-dynamic";

type CashAction = "open" | "movement" | "close" | "correct_counted_cash" | "delete_movement" | "delete_session" | "clear_date" | "recalculate" | "refund_order";

const cashCorrectionRoles = new Set(["owner", "manager"]);
const cashSessionCorrectionRoles = new Set(["owner", "manager", "store_owner"]);

type CashSessionRow = {
  id: string;
  storeId: string;
  storeName: string;
  businessDate: string;
  registerName: string;
  status: string;
  openingAmount: number;
  openingCashBreakdown: CashBreakdown;
  openingNote: string;
  expectedCashAmount: number;
  countedCashAmount: number | null;
  countedCashBreakdown: CashBreakdown;
  differenceAmount: number | null;
  closingNote: string;
  openedByName: string;
  closedByName: string;
  openedAt: string;
  closedAt: string;
};

type ActiveCashResponsibleEmployee = {
  id: string;
  name: string;
  role: string;
  punchedAt: string;
  attendanceStatus: "working" | "on_break" | "scheduled" | "clocked_out" | "manager";
  scheduledStart: string;
  scheduledEnd: string;
};

type PreviousClosedCashSession = {
  id: string;
  businessDate: string;
  countedCashAmount: number;
  closedByName: string;
  closedAt: string;
};

type CashBusinessState = ReturnType<typeof getStoreCashBusinessDayState>;

function normalizeText(value: unknown) {
  return String(value ?? "").trim();
}

function toMoney(value: unknown) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.max(0, Math.min(99999999, Math.round(amount)));
}

function isWholeCashAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 99999999;
}

function getSubmittedCashAmount(breakdown: unknown, fallbackAmount: unknown) {
  const total = getCashBreakdownTotal(breakdown);
  return total > 0 ? total : toMoney(fallbackAmount);
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function getSelectedStoreId(request: Request, session: Awaited<ReturnType<typeof requireOsSession>>) {
  if (!session) return { access: null, selectedStoreId: "", forbidden: false };
  const access = await getStoreOrderAccess(session);
  const requestedStoreId = new URL(request.url).searchParams.get("storeId");
  const storeFilter = getScopedStoreFilter(access, requestedStoreId);
  if (storeFilter === "__forbidden__") return { access, selectedStoreId: "", forbidden: true };
  return { access, selectedStoreId: storeFilter ?? access.stores[0]?.id ?? "", forbidden: false };
}

async function getCashBusinessState(storeId: string): Promise<CashBusinessState> {
  const rows = await sql`
    select business_hours as "businessHours"
    from stores
    where id::text = ${storeId}
    limit 1
  `;
  return getStoreCashBusinessDayState(rows[0]?.businessHours ?? {});
}

async function getSessionFinancials(sessionId: string) {
  const [orderRows, movementRows] = await Promise.all([
    sql`
      select coalesce(sum(amount), 0)::int as "cashSales"
      from store_customer_orders
      where pos_cash_session_id::text = ${sessionId}
        and order_source in ('store_pos', 'table_qr')
        and payment_status in ('paid', 'partial_refunded')
        and payment_provider = 'cash'
        and status <> 'cancelled'
    `,
    sql`
      select
        coalesce(sum(amount) filter (where movement_type = 'cash_in'), 0)::int as "cashIn",
        coalesce(sum(amount) filter (where movement_type = 'cash_out'), 0)::int as "cashOut",
        count(*)::int as "movementCount"
      from pos_cash_movements
      where session_id::text = ${sessionId}
    `
  ]);
  const cashSales = Number(orderRows[0]?.cashSales ?? 0);
  const cashIn = Number(movementRows[0]?.cashIn ?? 0);
  const cashOut = Number(movementRows[0]?.cashOut ?? 0);
  const movementCount = Number(movementRows[0]?.movementCount ?? 0);
  return { cashSales, cashIn, cashOut, movementCount };
}

async function enrichSession(row: CashSessionRow) {
  const financials = await getSessionFinancials(row.id);
  const expectedCashAmount = row.status === "closed"
    ? Number(row.expectedCashAmount ?? 0)
    : Number(row.openingAmount ?? 0) + financials.cashSales + financials.cashIn - financials.cashOut;
  const countedCashAmount = row.countedCashAmount === null ? null : Number(row.countedCashAmount);
  const differenceAmount = countedCashAmount === null ? null : countedCashAmount - expectedCashAmount;
  return {
    ...row,
    openingAmount: Number(row.openingAmount ?? 0),
    openingCashBreakdown: normalizeCashBreakdown(row.openingCashBreakdown),
    expectedCashAmount,
    countedCashAmount,
    countedCashBreakdown: normalizeCashBreakdown(row.countedCashBreakdown),
    differenceAmount,
    ...financials
  };
}

async function recalculateSession(sessionId: string) {
  const rows = await sql`
    select
      pos_cash_sessions.id::text,
      pos_cash_sessions.opening_amount as "openingAmount",
      pos_cash_sessions.counted_cash_amount as "countedCashAmount",
      pos_cash_sessions.status
    from pos_cash_sessions
    where id::text = ${sessionId}
    limit 1
  `;
  const row = rows[0] as { id: string; openingAmount: number; countedCashAmount: number | null; status: string } | undefined;
  if (!row) return;
  const financials = await getSessionFinancials(sessionId);
  const expectedCashAmount = Number(row.openingAmount ?? 0) + financials.cashSales + financials.cashIn - financials.cashOut;
  const countedCashAmount = row.countedCashAmount === null ? null : Number(row.countedCashAmount);
  const differenceAmount = countedCashAmount === null ? null : countedCashAmount - expectedCashAmount;
  await sql`
    update pos_cash_sessions
    set
      expected_cash_amount = ${expectedCashAmount},
      difference_amount = ${differenceAmount},
      updated_at = now()
    where id::text = ${sessionId}
  `;
}

async function recalculateDateSessions(storeId: string, businessDate: string) {
  const rows = await sql`
    select id::text
    from pos_cash_sessions
    where store_id::text = ${storeId}
      and business_date = ${businessDate}
  `;
  for (const row of rows as Array<{ id: string }>) {
    await recalculateSession(row.id);
  }
}

async function getOpenSession(storeId: string) {
  const rows = await sql`
    select
      pos_cash_sessions.id::text,
      pos_cash_sessions.store_id::text as "storeId",
      stores.name as "storeName",
      pos_cash_sessions.business_date::text as "businessDate",
      pos_cash_sessions.register_name as "registerName",
      pos_cash_sessions.status,
      pos_cash_sessions.opening_amount as "openingAmount",
      pos_cash_sessions.opening_cash_breakdown as "openingCashBreakdown",
      pos_cash_sessions.opening_note as "openingNote",
      pos_cash_sessions.expected_cash_amount as "expectedCashAmount",
      pos_cash_sessions.counted_cash_amount as "countedCashAmount",
      pos_cash_sessions.counted_cash_breakdown as "countedCashBreakdown",
      pos_cash_sessions.difference_amount as "differenceAmount",
      pos_cash_sessions.closing_note as "closingNote",
      coalesce(opened_by.name, '') as "openedByName",
      coalesce(closed_by.name, '') as "closedByName",
      coalesce(pos_cash_sessions.opened_at::text, '') as "openedAt",
      coalesce(pos_cash_sessions.closed_at::text, '') as "closedAt"
    from pos_cash_sessions
    join stores on stores.id = pos_cash_sessions.store_id
    left join employees opened_by on opened_by.id = pos_cash_sessions.opened_by
    left join employees closed_by on closed_by.id = pos_cash_sessions.closed_by
    where pos_cash_sessions.store_id::text = ${storeId}
      and pos_cash_sessions.status = 'open'
    order by pos_cash_sessions.opened_at desc
    limit 1
  `;
  const row = rows[0] as CashSessionRow | undefined;
  return row ? enrichSession(row) : null;
}

async function getSessions(storeId: string, businessDate: string) {
  const rows = await sql`
    select
      pos_cash_sessions.id::text,
      pos_cash_sessions.store_id::text as "storeId",
      stores.name as "storeName",
      pos_cash_sessions.business_date::text as "businessDate",
      pos_cash_sessions.register_name as "registerName",
      pos_cash_sessions.status,
      pos_cash_sessions.opening_amount as "openingAmount",
      pos_cash_sessions.opening_cash_breakdown as "openingCashBreakdown",
      pos_cash_sessions.opening_note as "openingNote",
      pos_cash_sessions.expected_cash_amount as "expectedCashAmount",
      pos_cash_sessions.counted_cash_amount as "countedCashAmount",
      pos_cash_sessions.counted_cash_breakdown as "countedCashBreakdown",
      pos_cash_sessions.difference_amount as "differenceAmount",
      pos_cash_sessions.closing_note as "closingNote",
      coalesce(opened_by.name, '') as "openedByName",
      coalesce(closed_by.name, '') as "closedByName",
      coalesce(pos_cash_sessions.opened_at::text, '') as "openedAt",
      coalesce(pos_cash_sessions.closed_at::text, '') as "closedAt"
    from pos_cash_sessions
    join stores on stores.id = pos_cash_sessions.store_id
    left join employees opened_by on opened_by.id = pos_cash_sessions.opened_by
    left join employees closed_by on closed_by.id = pos_cash_sessions.closed_by
    where pos_cash_sessions.store_id::text = ${storeId}
      and pos_cash_sessions.business_date = ${businessDate}
    order by pos_cash_sessions.opened_at desc
  `;
  return Promise.all((rows as CashSessionRow[]).map(enrichSession));
}

async function getPreviousClosedSession(storeId: string, businessDate: string) {
  const rows = await sql`
    select
      pos_cash_sessions.id::text,
      pos_cash_sessions.business_date::text as "businessDate",
      coalesce(pos_cash_sessions.counted_cash_amount, 0)::int as "countedCashAmount",
      coalesce(closed_by.name, '') as "closedByName",
      coalesce(pos_cash_sessions.closed_at::text, '') as "closedAt"
    from pos_cash_sessions
    left join employees closed_by on closed_by.id = pos_cash_sessions.closed_by
    where pos_cash_sessions.store_id::text = ${storeId}
      and pos_cash_sessions.status = 'closed'
      and pos_cash_sessions.business_date <= ${businessDate}
      and pos_cash_sessions.closed_at is not null
      and pos_cash_sessions.counted_cash_amount is not null
    order by pos_cash_sessions.closed_at desc, pos_cash_sessions.id desc
    limit 1
  `;
  return rows[0] as PreviousClosedCashSession | undefined ?? null;
}

async function getMovements(storeId: string, businessDate: string, sessionId?: string) {
  return sql`
    select
      pos_cash_movements.id::text,
      pos_cash_movements.session_id::text as "sessionId",
      pos_cash_movements.movement_type as "movementType",
      pos_cash_movements.amount,
      pos_cash_movements.reason,
      pos_cash_movements.source,
      coalesce(employees.name, '') as "createdByName",
      to_char(pos_cash_movements.created_at at time zone 'Asia/Tokyo', 'HH24:MI') as "createdTime",
      pos_cash_movements.created_at::text as "createdAt"
    from pos_cash_movements
    join pos_cash_sessions on pos_cash_sessions.id = pos_cash_movements.session_id
    left join employees on employees.id = pos_cash_movements.created_by
    where pos_cash_movements.store_id::text = ${storeId}
      and pos_cash_sessions.business_date = ${businessDate}
      and (${sessionId ?? ""} = '' or pos_cash_movements.session_id::text = ${sessionId ?? ""})
    order by pos_cash_movements.created_at desc
    limit 200
  `;
}

async function getActiveCashResponsibleEmployees(storeId: string, businessDate: string) {
  const rows = await sql`
    with latest_punch as (
      select distinct on (timecard_punches.employee_id)
        timecard_punches.employee_id,
        timecard_punches.punch_type,
        timecard_punches.punched_at
      from timecard_punches
      where timecard_punches.store_id::text = ${storeId}
        and timecard_punches.punched_at >= (${businessDate}::date::timestamp at time zone 'Asia/Tokyo')
        and timecard_punches.punched_at < ((${businessDate}::date::timestamp + interval '36 hours') at time zone 'Asia/Tokyo')
      order by timecard_punches.employee_id, timecard_punches.punched_at desc
    ), scheduled_employees as (
      select
        timecard_shifts.employee_id,
        min(timecard_shifts.scheduled_start) as scheduled_start,
        max(timecard_shifts.scheduled_end) as scheduled_end
      from timecard_shifts
      where timecard_shifts.store_id::text = ${storeId}
        and timecard_shifts.work_date = ${businessDate}::date
      group by timecard_shifts.employee_id
    ), privileged_employees as (
      select employees.id as employee_id
      from employees
      where employees.status = 'active'
        and (
          employees.role in ('owner', 'manager')
          or (
            employees.role in ('store_owner', 'store_manager')
            and exists (
              select 1
              from employee_scopes
              where employee_scopes.employee_id = employees.id
                and employee_scopes.scope_type = 'store'
                and employee_scopes.store_id::text = ${storeId}
            )
          )
        )
    ), candidate_employees as (
      select latest_punch.employee_id
      from latest_punch
      where latest_punch.punch_type in ('clock_in', 'break_start', 'break_end')
      union
      select scheduled_employees.employee_id
      from scheduled_employees
      union
      select privileged_employees.employee_id
      from privileged_employees
    )
    select
      employees.id::text,
      employees.name,
      employees.role,
      coalesce(latest_punch.punched_at::text, '') as "punchedAt",
      case
        when latest_punch.punch_type in ('clock_in', 'break_end') then 'working'
        when latest_punch.punch_type = 'break_start' then 'on_break'
        when latest_punch.punch_type = 'clock_out' then 'clocked_out'
        when employees.role in ('owner', 'manager', 'store_owner', 'store_manager')
          and scheduled_employees.employee_id is null then 'manager'
        else 'scheduled'
      end as "attendanceStatus",
      coalesce(to_char(scheduled_employees.scheduled_start, 'HH24:MI'), '') as "scheduledStart",
      coalesce(to_char(scheduled_employees.scheduled_end, 'HH24:MI'), '') as "scheduledEnd"
    from candidate_employees
    join employees on employees.id = candidate_employees.employee_id
    left join latest_punch on latest_punch.employee_id = candidate_employees.employee_id
    left join scheduled_employees on scheduled_employees.employee_id = candidate_employees.employee_id
    where employees.status = 'active'
    order by
      case
        when latest_punch.punch_type in ('clock_in', 'break_end') then 0
        when latest_punch.punch_type = 'break_start' then 1
        when scheduled_employees.employee_id is not null and latest_punch.punch_type is distinct from 'clock_out' then 2
        when employees.role in ('owner', 'manager', 'store_owner', 'store_manager') then 3
        else 4
      end,
      scheduled_employees.scheduled_start nulls last,
      latest_punch.punched_at desc nulls last,
      employees.name
  `;
  return rows as ActiveCashResponsibleEmployee[];
}

async function getOrders(storeId: string, businessDate: string) {
  return sql`
    select
      store_customer_orders.id::text,
      store_customer_orders.pickup_code as "pickupCode",
      store_customer_orders.status,
      store_customer_orders.payment_status as "paymentStatus",
      store_customer_orders.amount,
      store_customer_orders.payment_provider as "paymentMethod",
      coalesce(store_customer_orders.customer_summary ->> 'cashierName', '') as "cashierName",
      coalesce(store_customer_orders.customer_summary ->> 'refundReason', '') as "refundReason",
      coalesce(store_customer_orders.payment_refund_status, '') as "refundStatus",
      coalesce(store_customer_orders.payment_refunded_at::text, '') as "refundedAt",
      coalesce(pos_cash_sessions.status, '') as "cashSessionStatus",
      to_char(store_customer_orders.created_at at time zone 'Asia/Tokyo', 'HH24:MI') as "createdTime",
      store_customer_orders.created_at::text as "createdAt"
    from store_customer_orders
    left join pos_cash_sessions on pos_cash_sessions.id = store_customer_orders.pos_cash_session_id
    where store_customer_orders.store_id::text = ${storeId}
      and store_customer_orders.order_source in ('store_pos', 'table_qr')
      and coalesce(pos_cash_sessions.business_date, (store_customer_orders.created_at at time zone 'Asia/Tokyo')::date) = ${businessDate}
    order by store_customer_orders.created_at desc
    limit 200
  `;
}

async function getOrderCorrections(storeId: string, businessDate: string) {
  return sql`
    select
      pos_order_corrections.id::text,
      pos_order_corrections.order_id::text as "orderId",
      pos_order_corrections.correction_type as "correctionType",
      pos_order_corrections.amount,
      pos_order_corrections.reason,
      coalesce(employees.name, '') as "createdByName",
      to_char(pos_order_corrections.created_at at time zone 'Asia/Tokyo', 'HH24:MI') as "createdTime",
      pos_order_corrections.created_at::text as "createdAt"
    from pos_order_corrections
    left join employees on employees.id = pos_order_corrections.created_by
    where pos_order_corrections.store_id::text = ${storeId}
      and pos_order_corrections.business_date = ${businessDate}
    order by pos_order_corrections.created_at desc
    limit 200
  `;
}

async function getCashSessionCorrections(storeId: string, businessDate: string) {
  return sql`
    select
      id::text,
      session_id::text as "sessionId",
      previous_counted_cash_amount as "previousCountedCashAmount",
      counted_cash_amount as "countedCashAmount",
      reason,
      created_by_name as "createdByName",
      created_at::text as "createdAt"
    from pos_cash_session_corrections
    where store_id::text = ${storeId}
      and business_date = ${businessDate}::date
    order by created_at desc, id desc
    limit 200
  `;
}

async function getPaymentTotals(storeId: string, businessDate: string) {
  return sql`
    select
      store_customer_orders.payment_provider as "paymentMethod",
      count(*)::int as count,
      coalesce(sum(store_customer_orders.amount), 0)::int as amount
    from store_customer_orders
    left join pos_cash_sessions on pos_cash_sessions.id = store_customer_orders.pos_cash_session_id
    where store_customer_orders.store_id::text = ${storeId}
      and store_customer_orders.order_source in ('store_pos', 'table_qr')
      and store_customer_orders.status <> 'cancelled'
      and coalesce(pos_cash_sessions.business_date, (store_customer_orders.created_at at time zone 'Asia/Tokyo')::date) = ${businessDate}
    group by store_customer_orders.payment_provider
    order by store_customer_orders.payment_provider
  `;
}

async function getClosingCashlessTotals(storeId: string, businessDate: string | undefined) {
  if (!businessDate) return null;
  // Compare counter payments, including table orders settled at the POS, on the open register's business date.
  const [row] = await sql`
    select count(*)::int as count, coalesce(sum(orders.amount), 0)::int as amount
    from store_customer_orders orders
    left join pos_cash_sessions on pos_cash_sessions.id = orders.pos_cash_session_id
    where orders.store_id::text = ${storeId}
      and orders.order_source in ('store_pos', 'table_qr')
      and orders.payment_provider in ('cashless', 'card', 'qr')
      and orders.payment_status in ('paid', 'partial_refunded')
      and orders.status <> 'cancelled'
      and coalesce(pos_cash_sessions.business_date, (coalesce(orders.paid_at, orders.created_at) at time zone 'Asia/Tokyo')::date) = ${businessDate}
  `;
  return { businessDate, count: Number(row.count), amount: Number(row.amount) };
}

export async function GET(request: Request) {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { access, selectedStoreId, forbidden } = await getSelectedStoreId(request, session);
  if (forbidden || !selectedStoreId) return Response.json({ error: "権限がありません。" }, { status: 403 });
  const businessState = await getCashBusinessState(selectedStoreId);
  const businessDate = normalizeText(new URL(request.url).searchParams.get("date")) || businessState.businessDate;
  const canCorrectCashSession = cashSessionCorrectionRoles.has(session.role)
    && await roleHasPermission(session.role, "module.pos", { fresh: true });

  const [activeSession, sessions, previousClosedSession] = await Promise.all([
    getOpenSession(selectedStoreId),
    getSessions(selectedStoreId, businessDate),
    getPreviousClosedSession(selectedStoreId, businessDate)
  ]);
  const [movements, orders, orderCorrections, cashSessionCorrections, paymentTotals, closingCashlessTotals, activeCashResponsibleEmployees] = await Promise.all([
    getMovements(selectedStoreId, businessDate),
    getOrders(selectedStoreId, businessDate),
    getOrderCorrections(selectedStoreId, businessDate),
    canCorrectCashSession ? getCashSessionCorrections(selectedStoreId, businessDate) : Promise.resolve([]),
    getPaymentTotals(selectedStoreId, businessDate),
    getClosingCashlessTotals(selectedStoreId, activeSession?.businessDate),
    getActiveCashResponsibleEmployees(selectedStoreId, activeSession?.businessDate ?? businessDate)
  ]);
  const totals = sessions.reduce((sum, item) => ({
    openingAmount: sum.openingAmount + item.openingAmount,
    expectedCashAmount: sum.expectedCashAmount + item.expectedCashAmount,
    countedCashAmount: sum.countedCashAmount + Number(item.countedCashAmount ?? 0),
    differenceAmount: sum.differenceAmount + Number(item.differenceAmount ?? 0),
    cashSales: sum.cashSales + item.cashSales,
    cashIn: sum.cashIn + item.cashIn,
    cashOut: sum.cashOut + item.cashOut
  }), { openingAmount: 0, expectedCashAmount: 0, countedCashAmount: 0, differenceAmount: 0, cashSales: 0, cashIn: 0, cashOut: 0 });

  return Response.json({
    access: { ...access, canManageCashReconciliation: cashCorrectionRoles.has(session.role), canCorrectCashSession },
    selectedStoreId,
    businessDate,
    businessState,
    activeSession,
    previousClosedSession,
    sessions,
    movements,
    orders,
    orderCorrections,
    cashSessionCorrections,
    paymentTotals,
    closingCashlessTotals,
    activeCashResponsibleEmployees,
    totals
  });
}

export async function POST(request: Request) {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => ({})) as {
    action?: CashAction;
    storeId?: string;
    openingAmount?: number;
    openingBreakdown?: CashBreakdown;
    openingPickupNumber?: unknown;
    countedCashAmount?: number;
    previousCountedCashAmount?: number | null;
    countedBreakdown?: CashBreakdown;
    amount?: number;
    movementType?: string;
    note?: string;
    reason?: string;
    registerName?: string;
    movementId?: string;
    sessionId?: string;
    orderId?: string;
    businessDate?: string;
    closingResponsibleEmployeeId?: string;
  };
  const storeId = normalizeText(body.storeId);
  const action = normalizeText(body.action) as CashAction;
  const access = await getStoreOrderAccess(session);
  const storeFilter = getScopedStoreFilter(access, storeId);
  if (storeFilter === "__forbidden__" || !storeFilter) {
    return Response.json({ error: "権限がありません。" }, { status: 403 });
  }

  const canManageCashReconciliation = cashCorrectionRoles.has(session.role);
  const canCorrectCashSession = cashSessionCorrectionRoles.has(session.role)
    && await roleHasPermission(session.role, "module.pos", { fresh: true });
  const businessState = await getCashBusinessState(storeFilter);
  let correctedBusinessDate = "";

  if (action === "open") {
    const submittedPickupNumber = body.openingPickupNumber;
    const openingPickupNumber = !Object.prototype.hasOwnProperty.call(body, "openingPickupNumber") ? 1
      : typeof submittedPickupNumber === "number" ? submittedPickupNumber
      : typeof submittedPickupNumber === "string" && /^\d{1,3}$/.test(submittedPickupNumber) ? Number(submittedPickupNumber) : NaN;
    if (!Number.isInteger(openingPickupNumber) || openingPickupNumber < 1 || openingPickupNumber > 999) {
      return Response.json({ error: "開始する呼び出し番号を001〜999の整数で入力してください。" }, { status: 400 });
    }
    const existing = await getOpenSession(storeFilter);
    if (existing) return Response.json({ error: "すでに開いているレジ締めがあります。" }, { status: 400 });
    const openingBreakdown = normalizeCashBreakdown(body.openingBreakdown);
    const openingAmount = getSubmittedCashAmount(openingBreakdown, body.openingAmount);
    const note = normalizeText(body.note);
    const previousClosedSession = await getPreviousClosedSession(storeFilter, businessState.businessDate);
    if (previousClosedSession && openingAmount !== Number(previousClosedSession.countedCashAmount ?? 0) && !note) {
      return Response.json({ error: "前回レジ締め金額と開始金額が違うため理由を入力してください。" }, { status: 400 });
    }
    const registerName = normalizeText(body.registerName) || "POS";
    const openingSessionId = randomUUID();
    let opened;
    try {
      [, opened] = await sql.transaction([
        posCashStoreLock(storeFilter),
        sql`
      insert into pos_cash_sessions (
        id,
        store_id,
        business_date,
        register_name,
        opening_amount,
        opening_cash_breakdown,
        opening_note,
        expected_cash_amount,
        source,
        opened_by
      )
      select
        ${openingSessionId}::uuid,
        ${storeFilter},
        ${businessState.businessDate},
        ${registerName},
        ${openingAmount},
        ${JSON.stringify(openingBreakdown)},
        ${note},
        ${openingAmount},
        'manual',
        ${session.id}
      where not exists(select 1 from pos_cash_sessions where store_id::text=${storeFilter} and status='open')
      returning id::text
    `,
        // A retry which did not create this exact opening must not reset codes.
        sql`insert into pos_pickup_counters(store_id,last_number)
          select ${storeFilter}::uuid,${openingPickupNumber - 1} where exists(select 1 from pos_cash_sessions
            where id=${openingSessionId}::uuid and store_id::text=${storeFilter} and status='open')
          on conflict(store_id) do update set last_number=excluded.last_number`
      ]);
    } catch (error) {
      if ((error as { code?: string; constraint?: string }).code === "23505"
        && (error as { constraint?: string }).constraint === "idx_pos_cash_sessions_one_open_per_store") {
        return Response.json({ error: "すでに開いているレジ締めがあります。" }, { status: 400 });
      }
      throw error;
    }
    if (!opened.length) return Response.json({ error: "すでに開いているレジ締めがあります。" }, { status: 400 });
    publishStoreRelayWakeAfterResponse(storeFilter);
  } else if (action === "movement") {
    const activeSession = await getOpenSession(storeFilter);
    if (!activeSession) return Response.json({ error: "先に日次レジ締めを開始してください。" }, { status: 400 });
    const movementType = normalizeText(body.movementType);
    if (!["cash_in", "cash_out"].includes(movementType)) {
      return Response.json({ error: "入金または出金を選択してください。" }, { status: 400 });
    }
    const amount = toMoney(body.amount);
    if (amount <= 0) return Response.json({ error: "金額を入力してください。" }, { status: 400 });
    const reason = normalizeText(body.reason || body.note);
    if (!reason) return Response.json({ error: "理由を入力してください。" }, { status: 400 });
    await sql`
      insert into pos_cash_movements (
        session_id,
        store_id,
        movement_type,
        amount,
        reason,
        source,
        created_by
      )
      values (
        ${activeSession.id},
        ${storeFilter},
        ${movementType},
        ${amount},
        ${reason},
        'manual',
        ${session.id}
      )
    `;
  } else if (action === "close") {
    const activeSession = await getOpenSession(storeFilter);
    if (!activeSession) return Response.json({ error: "開いているレジ締めがありません。" }, { status: 400 });
    const countedBreakdown = normalizeCashBreakdown(body.countedBreakdown);
    const countedCashAmount = getSubmittedCashAmount(countedBreakdown, body.countedCashAmount);
    const latestSession = await enrichSession(activeSession);
    const expectedCashAmount = latestSession.expectedCashAmount;
    const differenceAmount = countedCashAmount - expectedCashAmount;
    const note = normalizeText(body.note);
    if (differenceAmount !== 0 && !note) {
      return Response.json({ error: "差額があるため理由を入力してください。" }, { status: 400 });
    }
    const closingResponsibleEmployeeId = normalizeText(body.closingResponsibleEmployeeId);
    if (!closingResponsibleEmployeeId || !isUuid(closingResponsibleEmployeeId)) {
      return Response.json({ error: "締め責任者を選択してください。" }, { status: 400 });
    }
    const activeEmployees = await getActiveCashResponsibleEmployees(storeFilter, activeSession.businessDate);
    if (!activeEmployees.some((employee) => employee.id === closingResponsibleEmployeeId)) {
      return Response.json({ error: "出勤中・本日シフト・責任者の候補から締め責任者を選択してください。" }, { status: 400 });
    }
    try {
      await sql.transaction([
        ...posCashSessionGuards(storeFilter, activeSession.id),
        posCashFinancialGuard(storeFilter, activeSession.id, expectedCashAmount),
        sql`
      update pos_cash_sessions
      set
        status = 'closed',
        expected_cash_amount = ${expectedCashAmount},
        counted_cash_amount = ${countedCashAmount},
        counted_cash_breakdown = ${JSON.stringify(countedBreakdown)},
        difference_amount = ${differenceAmount},
        closing_note = ${note},
        closed_by = ${closingResponsibleEmployeeId},
        closed_at = now(),
        updated_at = now()
      where id::text = ${activeSession.id}
        and store_id::text = ${storeFilter}
        and status = 'open'
    `, sql`update store_relay_stations set scale_session=null,scale_tare_context='{}'::jsonb,
      scale_filter_state='{}'::jsonb,scale_sequence=-1,scale_reading=null,scale_received_at=null
      where store_id::text=${storeFilter} and not exists(select 1 from pos_cash_sessions c
        where c.store_id=store_relay_stations.store_id and c.status='open')`]);
    } catch (error) {
      if ((error as { code?: string }).code === "22012") {
        const failure = new PosCashSessionChangedError();
        return Response.json({ error: failure.message, code: failure.code }, { status: failure.status });
      }
      throw error;
    }
    publishStoreRelayWakeAfterResponse(storeFilter);
  } else if (action === "correct_counted_cash") {
    if (!canCorrectCashSession) return Response.json({ error: "レジ締め記録を修正する権限がありません。" }, { status: 403 });
    const targetSessionId = normalizeText(body.sessionId);
    if (!isUuid(targetSessionId)) return Response.json({ error: "レジ締め記録を選択してください。" }, { status: 400 });
    const countedCashAmount = body.countedCashAmount;
    const previousCountedCashAmount = body.previousCountedCashAmount;
    if (!isWholeCashAmount(countedCashAmount)) {
      return Response.json({ error: "実際の現金は0〜99,999,999円の整数で入力してください。" }, { status: 400 });
    }
    if (previousCountedCashAmount !== null && (
      typeof previousCountedCashAmount !== "number" || !Number.isInteger(previousCountedCashAmount)
      || previousCountedCashAmount < 0 || previousCountedCashAmount > 2147483647
    )) {
      return Response.json({ error: "修正前の金額を確認できません。画面を更新してください。" }, { status: 400 });
    }
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason || reason.length > 500) {
      return Response.json({ error: "修正理由を500文字以内で入力してください。" }, { status: 400 });
    }
    if (countedCashAmount === previousCountedCashAmount) {
      return Response.json({ error: "金額が変更されていません。" }, { status: 400 });
    }
    const [, outcomes] = await sql.transaction([
      posCashStoreLock(storeFilter),
      sql`
        with target as materialized (
          select id, store_id, business_date, status, expected_cash_amount,
            counted_cash_amount, counted_cash_breakdown
          from pos_cash_sessions
          where id::text = ${targetSessionId} and store_id::text = ${storeFilter}
          for update
        ), audited as (
          insert into pos_cash_session_corrections (
            store_id, session_id, business_date, expected_cash_amount,
            previous_counted_cash_amount, previous_counted_cash_breakdown,
            counted_cash_amount, reason, created_by, created_by_name
          )
          select store_id, id, business_date, expected_cash_amount,
            counted_cash_amount, counted_cash_breakdown,
            ${countedCashAmount}, ${reason}, ${session.id}::uuid, ${session.name}
          from target
          where status = 'closed'
            and counted_cash_amount is not distinct from ${previousCountedCashAmount}::integer
          returning session_id
        ), corrected as (
          update pos_cash_sessions s
          set counted_cash_amount = ${countedCashAmount},
            counted_cash_breakdown = '{}'::jsonb,
            difference_amount = ${countedCashAmount} - target.expected_cash_amount,
            updated_at = now()
          from target join audited on audited.session_id = target.id
          where s.id = target.id
          returning s.id
        )
        select exists(select 1 from target) as found,
          coalesce((select status from target), '') as status,
          (select business_date::text from target) as "businessDate",
          exists(select 1 from corrected) as corrected
      `
    ]);
    const outcome = outcomes[0];
    if (!outcome?.found) return Response.json({ error: "レジ締め記録が見つかりません。" }, { status: 404 });
    if (outcome.status !== "closed") {
      return Response.json({ error: "閉店済みのレジ締め記録のみ修正できます。" }, { status: 409 });
    }
    if (!outcome.corrected) {
      return Response.json({ error: "金額が他の端末で更新されました。画面を更新してから修正してください。" }, { status: 409 });
    }
    correctedBusinessDate = String(outcome.businessDate);
  } else if (action === "delete_movement") {
    if (!canManageCashReconciliation) return Response.json({ error: "レジ締めを修正する権限がありません。" }, { status: 403 });
    const movementId = normalizeText(body.movementId);
    if (!movementId) return Response.json({ error: "入出金記録を選択してください。" }, { status: 400 });
    const rows = await sql`
      delete from pos_cash_movements
      where id::text = ${movementId}
        and store_id::text = ${storeFilter}
      returning session_id::text as "sessionId"
    `;
    const deleted = rows[0] as { sessionId: string } | undefined;
    if (!deleted) return Response.json({ error: "入出金記録が見つかりません。" }, { status: 404 });
    await recalculateSession(deleted.sessionId);
  } else if (action === "delete_session") {
    if (!canManageCashReconciliation) return Response.json({ error: "レジ締めを修正する権限がありません。" }, { status: 403 });
    const targetSessionId = normalizeText(body.sessionId);
    if (!targetSessionId) return Response.json({ error: "レジ締め記録を選択してください。" }, { status: 400 });
    const rows = await sql`
      delete from pos_cash_sessions
      where id::text = ${targetSessionId}
        and store_id::text = ${storeFilter}
      returning id::text, status
    `;
    if (!rows[0]) return Response.json({ error: "レジ締め記録が見つかりません。" }, { status: 404 });
    if (rows[0].status === "open") publishStoreRelayWakeAfterResponse(storeFilter);
  } else if (action === "clear_date") {
    if (!canManageCashReconciliation) return Response.json({ error: "レジ締めを修正する権限がありません。" }, { status: 403 });
    const targetDate = normalizeText(body.businessDate) || businessState.businessDate;
    const deleted = await sql`
      delete from pos_cash_sessions
      where store_id::text = ${storeFilter}
        and business_date = ${targetDate}
      returning status
    `;
    if (deleted.some(row => row.status === "open")) publishStoreRelayWakeAfterResponse(storeFilter);
  } else if (action === "recalculate") {
    if (!canManageCashReconciliation) return Response.json({ error: "レジ締めを修正する権限がありません。" }, { status: 403 });
    const targetDate = normalizeText(body.businessDate) || businessState.businessDate;
    await recalculateDateSessions(storeFilter, targetDate);
  } else if (action === "refund_order") {
    if (!canManageCashReconciliation) return Response.json({ error: "レジ締めを修正する権限がありません。" }, { status: 403 });
    const orderId = normalizeText(body.orderId);
    const reason = normalizeText(body.reason || body.note);
    if (!orderId) return Response.json({ error: "会計を選択してください。" }, { status: 400 });
    if (!reason) return Response.json({ error: "返金・キャンセル理由を入力してください。" }, { status: 400 });
    const targetRows = await sql`
      select
        store_customer_orders.id::text,
        store_customer_orders.store_id::text as "storeId",
        store_customer_orders.pos_cash_session_id::text as "cashSessionId",
        store_customer_orders.status,
        store_customer_orders.payment_status as "paymentStatus",
        store_customer_orders.amount,
        coalesce(pos_cash_sessions.status, '') as "cashSessionStatus",
        coalesce(pos_cash_sessions.business_date, (store_customer_orders.created_at at time zone 'Asia/Tokyo')::date)::text as "businessDate"
      from store_customer_orders
      left join pos_cash_sessions on pos_cash_sessions.id = store_customer_orders.pos_cash_session_id
      where store_customer_orders.id::text = ${orderId}
        and store_customer_orders.store_id::text = ${storeFilter}
        and store_customer_orders.order_source in ('store_pos', 'table_qr')
      limit 1
    `;
    const target = targetRows[0] as {
      id: string;
      storeId: string;
      cashSessionId: string | null;
      status: string;
      paymentStatus: string;
      amount: number;
      cashSessionStatus: string;
      businessDate: string;
    } | undefined;
    if (!target) return Response.json({ error: "会計が見つかりません。" }, { status: 404 });
    if (target.status === "cancelled" || target.paymentStatus === "refunded") {
      return Response.json({ error: "この会計はすでに返金済みです。" }, { status: 400 });
    }
    const [updatedRows] = await sql.transaction([sql`
      update store_customer_orders
      set
        status = 'cancelled',
        payment_status = 'refunded',
        payment_refund_status = 'succeeded',
        payment_refunded_at = now(),
        cancelled_at = coalesce(cancelled_at, now()),
        customer_summary = customer_summary || ${JSON.stringify({
          refundReason: reason,
          refundedById: session.id,
          refundedByName: session.name,
          refundSource: "os_reconciliation"
        })}::jsonb,
        updated_at = now()
      where id::text = ${orderId} and store_id::text = ${storeFilter}
        and status <> 'cancelled' and payment_status <> 'refunded'
      returning id::text
    `, returnPosPoints(target.id, true)]);
    if (!updatedRows[0]?.id) return Response.json({ error: "返金・キャンセルを保存できませんでした。" }, { status: 500 });
    await sql`
      insert into pos_order_corrections (
        store_id,
        order_id,
        cash_session_id,
        business_date,
        correction_type,
        amount,
        reason,
        before_status,
        before_payment_status,
        after_status,
        after_payment_status,
        created_by
      )
      values (
        ${storeFilter},
        ${target.id},
        ${target.cashSessionId},
        ${target.businessDate},
        'refund_order',
        ${Number(target.amount ?? 0)},
        ${reason},
        ${target.status},
        ${target.paymentStatus},
        'cancelled',
        'refunded',
        ${session.id}
      )
    `;
    await syncWebReservationToSalesOrder(orderId);
    await reverseLoyaltyForRefundedOrder(orderId);
  } else {
    return Response.json({ error: "操作を選択してください。" }, { status: 400 });
  }

  const businessDate = correctedBusinessDate || normalizeText(body.businessDate) || businessState.businessDate;
  const [activeSession, sessions, previousClosedSession] = await Promise.all([
    getOpenSession(storeFilter),
    getSessions(storeFilter, businessDate),
    getPreviousClosedSession(storeFilter, businessDate)
  ]);
  const [movements, orders, orderCorrections, cashSessionCorrections, paymentTotals, closingCashlessTotals, activeCashResponsibleEmployees] = await Promise.all([
    getMovements(storeFilter, businessDate),
    getOrders(storeFilter, businessDate),
    getOrderCorrections(storeFilter, businessDate),
    canCorrectCashSession ? getCashSessionCorrections(storeFilter, businessDate) : Promise.resolve([]),
    getPaymentTotals(storeFilter, businessDate),
    getClosingCashlessTotals(storeFilter, activeSession?.businessDate),
    getActiveCashResponsibleEmployees(storeFilter, activeSession?.businessDate ?? businessDate)
  ]);
  const totals = sessions.reduce((sum, item) => ({
    openingAmount: sum.openingAmount + item.openingAmount,
    expectedCashAmount: sum.expectedCashAmount + item.expectedCashAmount,
    countedCashAmount: sum.countedCashAmount + Number(item.countedCashAmount ?? 0),
    differenceAmount: sum.differenceAmount + Number(item.differenceAmount ?? 0),
    cashSales: sum.cashSales + item.cashSales,
    cashIn: sum.cashIn + item.cashIn,
    cashOut: sum.cashOut + item.cashOut
  }), { openingAmount: 0, expectedCashAmount: 0, countedCashAmount: 0, differenceAmount: 0, cashSales: 0, cashIn: 0, cashOut: 0 });
  await publishStoreOperationalEvent(storeFilter, "pos.reconciliation.updated").catch(() => undefined);
  return Response.json({ ok: true, selectedStoreId: storeFilter, businessDate, businessState, activeSession, previousClosedSession, sessions, movements, orders, orderCorrections, cashSessionCorrections, paymentTotals, closingCashlessTotals, activeCashResponsibleEmployees, totals });
}
