import { sql } from "../../../../lib/db";
import { expireMaamaaHolds } from "../../../../lib/maamaa-slots";
import { findCustomerOrderById, refundMaamaaBalance } from "../../../../lib/customer-orders";
import { publishCustomerOrderEvent } from "../../../../lib/order-realtime";
import { finishMaamaaCapture } from "../../../../lib/maamaa-payments";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== "Bearer " + secret) {
    return Response.json({error:"Unauthorized"}, {status:401});
  }
  await expireMaamaaHolds();
  const due = await sql`select id from store_customer_orders where order_source='maamaa_web'
    and customer_summary->>'dispatchDue'='true' and payment_status='paid'
    and status in ('new','preparing','ready','completed')
    and coalesce((customer_summary->>'dispatchLease')::timestamptz,'epoch')<now()
    order by created_at limit 20`;
  for (const row of due) await finishMaamaaCapture(row.id);
  // Resume only interrupted requests using the original amount and provider
  // key, well within its lifetime. Ambiguous failures require reconciliation.
  const interrupted = await sql`select id,customer_summary->>'capturedAmount' as captured
    from store_customer_orders where order_source='maamaa_web' and status='refund_pending'
      and payment_refund_status='pending'
      and (customer_summary->>'refundStartedAt')::timestamptz
        between now()-interval '12 hours' and now()-interval '2 minutes'
    order by updated_at limit 3`;
  for (const row of interrupted) {
    const current = await findCustomerOrderById(row.id);
    if (current?.status !== "refund_pending" || current.paymentRefundStatus !== "pending") continue;
    const amount = current.paymentStatus === "partial_refunded" ? current.amount : Number(row.captured) || current.amount;
    const result = await refundMaamaaBalance({...current, amount});
    await publishCustomerOrderEvent("order.updated",result.order);
  }
  return Response.json({processed:due.length, reconciled:interrupted.length});
}
