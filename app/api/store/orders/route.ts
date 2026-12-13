import { canAccessStore, requireOsSession } from "../../../../lib/api-auth";
import { sql } from "../../../../lib/db";
import { posOrderHasPreparationOrLegacySql, posPreparationTaskSql } from "../../../../lib/pos-production-task-filter";
import { cancelMaamaaOrder, findCustomerOrderById } from "../../../../lib/customer-orders";
import {
  ensureOrderProductionEstimate,
  ensureProductionTasksForOrder
} from "../../../../lib/order-production";
import { publishCustomerOrderEvent } from "../../../../lib/order-realtime";
import { syncWebReservationToSalesOrder } from "../../../../lib/sales-orders";
import { canChangeOrderStatus, getScopedStoreFilter, getStoreOrderAccess } from "../../../../lib/store-order-access";
import { acknowledgePreparationDueAlert, cancelPendingStoreOrderAlerts } from "../../../../lib/store-order-alert-events";
import { parseStoreOrderCursor, encodeStoreOrderCursor } from "../../../../lib/store-order-pagination";
import { posBowlOrderStatusMessage } from "../../../../lib/pos-fulfillment-policy";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "ログインしてください。" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const access = await getStoreOrderAccess(session);
  const isWatchRequest = params.get("watch") === "1";
  const storeFilter = isWatchRequest
    ? getScopedStoreFilter(access, params.get("storeId"))
    : getScopedStoreFilter(access, params.get("storeId")) ?? access.stores[0]?.id ?? null;
  if (storeFilter === "__forbidden__") return Response.json({ error: "権限がありません。" }, { status: 403 });
  const view = params.get("view") === "history" ? "history" : "active";
  const status = ["completed", "pending_payment"].includes(params.get("status") ?? "") ? params.get("status")! : "all";
  const query = (params.get("q") ?? "").trim().toLowerCase().slice(0, 200);
  const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(params.get("pageSize")) || 50)));
  let cursor;
  try { cursor = parseStoreOrderCursor(params.get("cursor") ?? ""); }
  catch { return Response.json({ error: "ページ情報が不正です。再読み込みしてください。" }, { status: 400 }); }
  const orders = await sql`
    select
      store_customer_orders.id::text,
      jsonb_build_object('createdAt', store_customer_orders.created_at::text, 'id', store_customer_orders.id::text) as "pageCursor",
      coalesce(store_customer_orders.store_id::text, '') as "storeId",
      coalesce(stores.name, '') as "storeName",
      store_customer_orders.order_source as "orderSource",
      store_customer_orders.pickup_code as "pickupCode",
      store_customer_orders.status,
      store_customer_orders.payment_status as "paymentStatus",
      (store_customer_orders.order_source='maamaa_web' and
        coalesce(store_customer_orders.customer_summary->>'shortageLock','')<>'') as "shortageLocked",
      store_customer_orders.shortage_preference as "shortagePreference",
      store_customer_orders.pickup_date::text as "pickupDate",
      store_customer_orders.pickup_time as "pickupTime",
      coalesce(store_customer_orders.customer_summary ->> 'pickupTiming', '') as "pickupTiming",
      coalesce(store_customer_orders.paid_at::text, '') as "paidAt",
      case
        when store_customer_orders.order_source <> 'maamaa_web'
          or coalesce(store_customer_orders.customer_summary ->> 'pickupTiming', '') <> 'scheduled' then 'immediate'
        when store_customer_orders.paid_at > now() - interval '2 minutes' then 'scheduled_initial'
        when ((store_customer_orders.pickup_date::text || ' ' || store_customer_orders.pickup_time)::timestamp at time zone 'Asia/Tokyo') <= now() + interval '20 minutes' then 'scheduled_reminder'
        else 'scheduled_waiting'
      end as "alertPhase",
      coalesce(store_customer_orders.customer_summary ->> 'initialAlertAcknowledgedAt', '') as "initialAlertAcknowledgedAt",
      coalesce(store_customer_orders.customer_summary ->> 'reminderAlertAcknowledgedAt', '') as "reminderAlertAcknowledgedAt",
      store_customer_orders.amount,
      store_customer_orders.currency,
      store_customer_orders.drink,
      store_customer_orders.size,
      store_customer_orders.temperature,
      store_customer_orders.sweetness,
      store_customer_orders.ice,
      store_customer_orders.option_text as "option",
      store_customer_orders.toppings,
      coalesce(
        store_customer_orders.customer_summary #>> '{customer,name}',
        store_customer_orders.customer_summary ->> 'name',
        ''
      ) as "customerName",
      coalesce(
        store_customer_orders.customer_summary #>> '{customer,phone}',
        store_customer_orders.customer_summary ->> 'phone',
        ''
      ) as "customerPhone",
      coalesce(
        store_customer_orders.customer_summary #>> '{customer,note}',
        store_customer_orders.customer_summary ->> 'note',
        ''
      ) as "customerNote",
      coalesce(nullif(store_tables.display_name, ''), store_tables.label, '') as "storeTableLabel",
      coalesce(store_customer_orders.customer_summary ->> 'tableSessionKey', store_customer_orders.table_session_key, '') as "tableSessionKey",
      coalesce(store_customer_orders.customer_summary ->> 'checkoutStatus', '') as "checkoutStatus",
      coalesce(store_customer_orders.customer_summary ->> 'checkoutRequestType', '') as "checkoutRequestType",
      coalesce(store_customer_orders.customer_summary ->> 'checkoutRequestedAt', '') as "checkoutRequestedAt",
      coalesce(store_customer_orders.customer_summary ->> 'checkoutHandledAt', '') as "checkoutHandledAt",
      coalesce(store_customer_orders.customer_summary ->> 'orderType', '') as "orderType",
      coalesce(production_tasks.tasks, '[]'::json) as "productionTasks",
      store_customer_orders.created_at as "createdAt",
      coalesce(store_customer_orders.payment_receipt_url, store_customer_orders.square_receipt_url, '') as "squareReceiptUrl"
    from store_customer_orders
    left join stores on stores.id = store_customer_orders.store_id
    left join store_tables on store_tables.id = store_customer_orders.store_table_id
    left join lateral (
      select json_agg(
        json_build_object(
          'id', order_production_tasks.id::text,
          'productionArea', order_production_tasks.production_area,
          'productionAreaLabel', order_production_tasks.production_area_label,
          'status', order_production_tasks.status,
          'orderItemId', coalesce(order_production_tasks.order_item_id::text, ''),
          'pickupCode', coalesce(order_production_tasks.pickup_code, ''),
          'handedOffAt', coalesce(order_production_tasks.handed_off_at::text, ''),
          'printStatus', order_production_tasks.print_status,
          'itemSummary', order_production_tasks.item_summary
        )
        order by order_production_tasks.production_area_label
      ) as tasks
      from order_production_tasks
      where order_production_tasks.order_id = store_customer_orders.id
    ) production_tasks on true
    where (${access.allStores} or store_customer_orders.store_id::text = any(${access.storeIds}))
      and (${storeFilter}::text is null or store_customer_orders.store_id::text = ${storeFilter})
      and store_customer_orders.created_at > now() - interval '14 days'
      and (
        (${view} = 'active' and (store_customer_orders.status in ('new', 'preparing', 'ready') or (store_customer_orders.order_source='maamaa_web' and store_customer_orders.status='refund_pending')
          or (store_customer_orders.status = 'pending_payment' and store_customer_orders.created_at > now() - interval '30 minutes')
          or (store_customer_orders.order_source = 'table_qr' and store_customer_orders.customer_summary->>'checkoutStatus' = 'requested'
            and store_customer_orders.payment_status <> 'paid' and store_customer_orders.status <> 'cancelled')))
        or (${view} = 'history' and (${status} = 'all'
          or (${status} = 'completed' and store_customer_orders.status = 'completed')
          or (${status} = 'pending_payment' and (store_customer_orders.status = 'pending_payment' or store_customer_orders.payment_status <> 'paid'))))
      )
      and (${query} = '' or position(${query} in lower(concat_ws(' ', store_customer_orders.pickup_code, store_customer_orders.drink,
        coalesce(store_customer_orders.customer_summary #>> '{customer,name}', store_customer_orders.customer_summary->>'name'),
        coalesce(store_customer_orders.customer_summary #>> '{customer,phone}', store_customer_orders.customer_summary->>'phone')))) > 0)
      and (${!cursor} or (store_customer_orders.created_at, store_customer_orders.id) < (${cursor?.createdAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid))
    order by store_customer_orders.created_at desc, store_customer_orders.id desc
    limit ${pageSize + 1}
  `;

  const page = orders.slice(0, pageSize);
  const nextCursor = orders.length > pageSize ? encodeStoreOrderCursor(page[page.length - 1].pageCursor) : null;

  return Response.json({
    orders: page.map(({ pageCursor, ...order }) => order),
    nextCursor,
    access: { ...access, canUseAllStoreView: false },
    selectedStoreId: storeFilter
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request) {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "ログインしてください。" }, { status: 401 });

  const body = await request.json().catch(() => ({})) as { orderId?: string; status?: string; checkoutAction?: string; alertPhase?: string };
  const orderId = String(body.orderId ?? "").trim();
  const status = String(body.status ?? "").trim();
  const checkoutAction = String(body.checkoutAction ?? "").trim();
  const access = await getStoreOrderAccess(session);
  if (!orderId || (!checkoutAction && !canChangeOrderStatus(access, status))) return Response.json({ error: "更新内容が不正です。" }, { status: 400 });
  if (checkoutAction && !["mark_checkout_handled", "acknowledge_alert"].includes(checkoutAction)) return Response.json({ error: "更新内容が不正です。" }, { status: 400 });

  const targetRows = await sql`
    select
      order_source as "orderSource",
      store_id::text as "storeId",
      coalesce(store_table_id::text, '') as "storeTableId",
      coalesce(customer_summary ->> 'tableSessionKey', table_session_key, '') as "tableSessionKey",
      (order_source='store_pos' and exists (
        select 1 from store_customer_order_items items where items.order_id=store_customer_orders.id and items.pickup_code<>''
      )) as "isPosBowlOrder"
    from store_customer_orders
    where id = ${orderId}
    limit 1
  `;
  const target = targetRows[0] as { orderSource: string; storeId: string; storeTableId: string; tableSessionKey: string; isPosBowlOrder: boolean } | undefined;
  if (!target || !(await canAccessStore(session, target.storeId))) {
    return Response.json({ error: "権限がありません。" }, { status: 403 });
  }
  if (!checkoutAction && target.orderSource === "maamaa_web" && status === "cancelled") {
    const result = await cancelMaamaaOrder(orderId, session.id);
    if (result.order && ["cancelled","refund_pending"].includes(result.order.status)) {
      await cancelPendingStoreOrderAlerts(orderId);
      await publishCustomerOrderEvent("order.updated", result.order);
    }
    return Response.json({ ok: !result.error, error: result.error }, { status: result.status });
  }
  if (!checkoutAction && target.isPosBowlOrder && status !== "cancelled") {
    return Response.json({ error: posBowlOrderStatusMessage, code: "per_bowl_fulfillment_required" }, { status: 409 });
  }

  if (checkoutAction === "mark_checkout_handled") {
    const handledAt = new Date().toISOString();
    const checkoutPayload = {
      checkoutStatus: "handled",
      checkoutHandledAt: handledAt,
      checkoutHandledBy: session.id
    };
    const rows = await sql`
      update store_customer_orders
      set
        customer_summary = customer_summary || ${JSON.stringify(checkoutPayload)}::jsonb,
        updated_at = now()
      where store_id::text = ${target.storeId}
        and order_source = 'table_qr'
        and status <> 'cancelled'
        and payment_status <> 'paid'
        and coalesce(customer_summary ->> 'checkoutStatus', '') = 'requested'
        and (
          (${target.tableSessionKey} <> '' and coalesce(customer_summary ->> 'tableSessionKey', table_session_key, '') = ${target.tableSessionKey})
          or (${target.tableSessionKey} = '' and id = ${orderId})
        )
      returning id::text
    `;
    if (rows[0]?.id) {
      await publishCustomerOrderEvent("order.updated", await findCustomerOrderById(rows[0].id as string));
    }
    return Response.json({ ok: Boolean(rows[0]?.id), handledCount: rows.length });
  }

  if (checkoutAction === "acknowledge_alert") {
    const alertPhase = String(body.alertPhase ?? "").trim();
    if (!["immediate", "scheduled_initial", "scheduled_reminder"].includes(alertPhase)) {
      return Response.json({ error: "確認対象の通知がありません。" }, { status: 400 });
    }
    const acknowledgedAt = new Date().toISOString();
    const acknowledgementPayload = alertPhase === "scheduled_reminder"
      ? { reminderAlertAcknowledgedAt: acknowledgedAt, reminderAlertAcknowledgedBy: session.id }
      : { initialAlertAcknowledgedAt: acknowledgedAt, initialAlertAcknowledgedBy: session.id };
    const rows = await sql`
      update store_customer_orders
      set
        customer_summary = customer_summary || ${JSON.stringify(acknowledgementPayload)}::jsonb,
        updated_at = now()
      where id = ${orderId}
        and payment_status in ('paid', 'partial_refunded')
        and status = 'new'
        and order_source <> 'store_pos'
      returning id::text
    `;
    if (rows[0]?.id) {
      if (alertPhase === "scheduled_reminder") {
        await acknowledgePreparationDueAlert(rows[0].id as string, session.id);
      }
      await publishCustomerOrderEvent("order.updated", await findCustomerOrderById(rows[0].id as string));
    }
    return Response.json({ ok: Boolean(rows[0]?.id), acknowledgedAt });
  }

  const rows = await sql`
    update store_customer_orders
    set
      status = ${status},
      inventory_first_prepared_at = case when ${status} in ('preparing','ready','completed')
        then coalesce(inventory_first_prepared_at,preparing_at,ready_at,completed_at,now()) else inventory_first_prepared_at end,
      inventory_preparation_source_snapshot = case when ${status} in ('preparing','ready','completed')
        then coalesce(inventory_preparation_source_snapshot,inventory_source_snapshot) else inventory_preparation_source_snapshot end,
      preparing_at = case when ${status} = 'preparing' and preparing_at is null then now() else preparing_at end,
      ready_at = case when ${status} = 'ready' and ready_at is null then now() else ready_at end,
      completed_at = case when ${status} = 'completed' and completed_at is null then now() else completed_at end,
      cancelled_at = case when ${status} = 'cancelled' and cancelled_at is null then now() else cancelled_at end,
      updated_at = now()
    where id = ${orderId} and (order_source<>'maamaa_web' or payment_status in ('paid','partial_refunded'))
      and (order_source<>'maamaa_web' or coalesce(customer_summary->>'shortageLock','')='')
      and (${status}='cancelled' or status not in ('cancelled','refund_pending','payment_failed','checkout_failed'))
      and (${status}='cancelled' or ${sql.unsafe(posOrderHasPreparationOrLegacySql('store_customer_orders'))})
      and (${status}='cancelled' or order_source<>'store_pos' or not exists (
        select 1 from store_customer_order_items items where items.order_id=store_customer_orders.id and items.pickup_code<>''
      ))
    returning id::text
  `;
  if (rows[0]?.id) {
    if (["preparing", "ready", "completed", "cancelled"].includes(status)) {
      await cancelPendingStoreOrderAlerts(rows[0].id as string);
    }
    if (["preparing", "ready"].includes(status)) {
      await ensureProductionTasksForOrder(rows[0].id as string);
      await sql`
        update order_production_tasks
        set
          status = ${status},
          started_at = case when ${status} in ('preparing', 'ready') and started_at is null then now() else started_at end,
          ready_at = case when ${status} = 'ready' and ready_at is null then now() else ready_at end,
          completed_by = case when ${status} = 'ready' then ${session.id} else completed_by end,
          updated_at = now()
        where order_id::text = ${rows[0].id as string}
          and status <> 'ready'
          and exists(select 1 from store_customer_orders orders where orders.id=order_production_tasks.order_id
            and ${sql.unsafe(posPreparationTaskSql('orders', 'order_production_tasks'))})
      `;
      if (status === "preparing") await ensureOrderProductionEstimate(rows[0].id as string);
    }
    await syncWebReservationToSalesOrder(rows[0].id as string);
    await publishCustomerOrderEvent("order.updated", await findCustomerOrderById(rows[0].id as string));
  }

  return Response.json({ ok: Boolean(rows[0]?.id) });
}
