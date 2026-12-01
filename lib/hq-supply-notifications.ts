import { after } from "next/server";
import { sql } from "./db";
import type { HqSupplyNoticeAction } from "./hq-supply-orders-api";
import { dispatchHqSupplyPush } from "./hq-supply-push";
import { publishOsNotificationEvent } from "./notification-realtime";

async function wakeInbox(sourceKey: string) {
  const recipients = await sql`
    select recipient_employee_id::text as employee_id from os_notifications
    where source_key = ${sourceKey} and created_at > now() - interval '5 minutes' and read_at is null
  `;
  for (let start = 0; start < recipients.length; start += 20) {
    await Promise.allSettled(recipients.slice(start, start + 20).map(row => publishOsNotificationEvent(String(row.employee_id))));
  }
}

export function scheduleHqSupplyNotice(eventId: string, action: HqSupplyNoticeAction, orderId: string) {
  const source = `${action === "order" ? "hq-supply-order" : "hq-supply-change"}:${eventId}`;
  after(async () => {
    const [inbox, push] = await Promise.allSettled([wakeInbox(source), dispatchHqSupplyPush(orderId)]);
    if (inbox.status === "rejected") console.error("hq_supply_inbox_wakeup_failed");
    if (push.status === "rejected") console.error("hq_supply_push_dispatch_failed");
  });
}
