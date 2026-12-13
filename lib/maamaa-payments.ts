import { sql } from "./db";
import { completeMaamaaRefund, findCustomerOrderById, refundMaamaaBalance, releaseMaamaaCoupon, type CustomerOrderRow } from "./customer-orders";
import { awardLoyaltyForPaidOrder } from "./loyalty";
import { ensureProductionTasksForOrder } from "./order-production";
import { syncWebReservationToSalesOrder } from "./sales-orders";
import { publishCustomerOrderEvent } from "./order-realtime";
import { cancelPendingStoreOrderAlerts } from "./store-order-alert-events";
import { scheduleStoreOrderPreparationReminder } from "./store-order-alert-scheduler";
import { holdMinutes } from "./maamaa-slots";

export async function finishMaamaaCapture(id: string) {
  // A short lease lets the repair job resume a capture after a process crash.
  const claimed = await sql`update store_customer_orders
    set customer_summary=customer_summary||jsonb_build_object('dispatchLease',now()+interval '2 minutes')
    where id=${id} and order_source='maamaa_web' and payment_status='paid'
    and status in ('new','preparing','ready','completed')
    and customer_summary->>'dispatchDue'='true'
    and coalesce((customer_summary->>'dispatchLease')::timestamptz,'epoch')<now()
    returning id`;
  if (!claimed.length) return;
  await ensureProductionTasksForOrder(id);
  await awardLoyaltyForPaidOrder(id);
  await syncWebReservationToSalesOrder(id);
  const fresh = await findCustomerOrderById(id);
  if (fresh?.status==="new" && fresh.paymentStatus==="paid") {
    await scheduleStoreOrderPreparationReminder(fresh);
    await publishCustomerOrderEvent("order.created",fresh);
  }
  await sql`update store_customer_orders set customer_summary=customer_summary-'dispatchDue'-'dispatchLease'
    where id=${id}`;
}

export async function handleMaamaaPayment(order: CustomerOrderRow, event: string, payment: Record<string, any>) {
  const id = order.id;
  const pid = String(payment.id || "");
  const ok = () => Response.json({ok:true});
  if (event === "payment.refunded") {
    if (!pid || (order.paymentId && order.paymentId !== pid) || (!order.paymentId && (payment.status !== "refunded" || payment.currency !== order.currency || payment.amount !== order.amount))) return Response.json({error:"Payment not matched"}, {status:409});
    const changed = await completeMaamaaRefund(id, String(payment.refunds?.at(-1)?.id || payment.refund_id || ""), pid);
    await cancelPendingStoreOrderAlerts(id);
    if (changed) await publishCustomerOrderEvent("order.updated", await findCustomerOrderById(id));
    return ok();
  }
  if (event === "payment.expired" || event === "payment.cancelled") {
    const changed = await sql`update store_customer_orders set status='cancelled',payment_status='canceled',
      cancelled_at=now(),updated_at=now() where id=${id} and status='pending_payment'
      and payment_status='pending' returning id`;
    if (changed.length) {
      await releaseMaamaaCoupon(id);
      await syncWebReservationToSalesOrder(id);
      await publishCustomerOrderEvent("order.updated",await findCustomerOrderById(id));
    }
    return ok();
  }
  // Authorization and failed attempts are not terminal. Keep the reservation
  // while the customer retries payment in the same hosted session.
  if (event !== "payment.captured") return ok();
  if (!pid || payment.status !== "captured" || payment.currency !== order.currency ||
      !Number.isSafeInteger(payment.amount) || payment.amount <= 0) {
    return Response.json({error:"Invalid capture"}, {status:409});
  }
  if (order.paymentStatus==="refunded" || order.paymentStatus==="partial_refunded" || order.paymentStatus==="paid") {
    if (order.paymentId !== pid) return Response.json({error:"Unexpected second payment"}, {status:409});
    if (order.paymentStatus==="paid") await finishMaamaaCapture(id);
    return ok();
  }

  // The row lock serializes with both customer and staff cancellation.
  // Never send an expired, stopped or already cancelled payment to the kitchen.
  const [,changed] = await sql.transaction([
    sql`select id from store_customer_orders where id=${id} for update`,
    sql`with decision as (
      select o.id, o.status='pending_payment' and o.payment_status='pending'
        and o.amount=${payment.amount} and o.cancelled_at is null
        and o.created_at>now()-make_interval(mins=>${holdMinutes})
        and ((o.pickup_date::text||' '||o.pickup_time)::timestamp at time zone 'Asia/Tokyo')>now()
        and not exists (select 1 from store_operations op where op.store_id=o.store_id
          and ((coalesce(op.temporary_status_until,'infinity')>now() and
            (op.reservation_acceptance_mode='force_closed' or (op.reservation_acceptance_mode<>'force_open' and not op.reservations_enabled)))
            or op.acceptance_mode_changed_at>o.created_at))
        and not exists (select 1 from store_temporary_closures c where c.store_id=o.store_id and c.status='active'
          and tstzrange(c.starts_at,c.ends_at,'[)') @> ((o.pickup_date::text||' '||o.pickup_time)::timestamp at time zone 'Asia/Tokyo'))
        and (coalesce(o.customer_summary->>'couponId','')='' or exists(
          select 1 from member_coupons mc where mc.used_order_id=o.id and mc.status='reserved'
          and mc.id::text=o.customer_summary->>'couponId' and mc.member_id=o.member_id)) as valid
      from store_customer_orders o where o.id=${id} and o.payment_status in ('pending','failed','canceled')
    )
    update store_customer_orders o set status=case when d.valid then 'new' else 'refund_pending' end,
      payment_status='paid', payment_id=${pid}, payment_receipt_url=${String(payment.receipt_url || payment.url || "")},
      payment_refund_status=case when d.valid then '' else 'pending' end,
      customer_summary=o.customer_summary||jsonb_build_object('dispatchDue',d.valid,'capturedAmount',${payment.amount}::int,'refundStartedAt',case when not d.valid then now() end),
      payment_updated_at=now(), paid_at=coalesce(${payment.captured_at || null}::timestamptz,now()),updated_at=now()
    from decision d where o.id=d.id returning o.status`,
    sql`update member_coupons c set status='used',used_at=now(),used_store_id=o.store_id
      from store_customer_orders o where o.id=${id} and o.status='new' and o.payment_id=${pid}
      and c.used_order_id=o.id and c.status='reserved'`
  ]);
  if (changed[0]?.status==="refund_pending") {
    await releaseMaamaaCoupon(id);
    const current = await findCustomerOrderById(id);
    if (current?.status==="refund_pending") {
      const result = await refundMaamaaBalance({...current,amount:payment.amount});
      await publishCustomerOrderEvent("order.updated",result.order);
    }
  } else if (changed.length) await finishMaamaaCapture(id);
  return ok();
}
