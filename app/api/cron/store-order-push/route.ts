import { sql } from "../../../../lib/db";
import { annotateTraffic, withTrafficDiagnostics } from "../../../../lib/foundr1-traffic-diagnostics";
import { getHqSupplyPushConfig, getStoreSupplyPushConfig, getOrderPushConfig, verifyOrderPushTransport, OrderPushTransportError } from "../../../../lib/store-order-push-transport";
import { dispatchHqSupplyPush } from "../../../../lib/hq-supply-push";
import { startBridgeOrderPush } from "../../../../lib/store-order-push-scheduler";
import { bridgeOrderAlertPhase } from "../../../../lib/store-order-push-policy";

async function handlePost(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return Response.json({ error: "unauthorized" }, { status: 401 });
  annotateTraffic({ action: "verify_transport" });
  if (!getOrderPushConfig().fcm) return Response.json({ error: "FCM_NOT_CONFIGURED" }, { status: 503 });
  try {
    await verifyOrderPushTransport();
    return Response.json({ ok: true, validateOnly: true, enabled: getOrderPushConfig().enabled });
  } catch (error) {
    return Response.json({ error: error instanceof OrderPushTransportError ? error.message : "FCM_VERIFICATION_FAILED" }, { status: 502 });
  }
}

async function handleGet(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return Response.json({ error: "unauthorized" }, { status: 401 });
  annotateTraffic({ action: "scan", trigger: "cron" });
  const hq = (getHqSupplyPushConfig().enabled || getStoreSupplyPushConfig().enabled) ? dispatchHqSupplyPush().catch(() => {
    console.error("hq_supply_push_cron_failed");
    return { failed: 1 };
  }) : null;
  const [store, headquarters] = await Promise.all([checkStorePush(), hq]);
  return Response.json(headquarters ? { ...store, headquarters } : store);
}

async function checkStorePush() {
  if (!getOrderPushConfig().enabled) {
    annotateTraffic({ result: "disabled", jobs: 0 });
    return { skipped: true };
  }
  const rows = await sql`
    select id::text from store_order_alert_events where alert_phase = ${bridgeOrderAlertPhase}
      and status = 'pending' and acknowledged_at is null and due_at > now() - interval '5 minutes'
      and (workflow_run_id = '' or (workflow_run_id = 'starting' and updated_at < now() - interval '1 minute')) limit 40
  `;
  const results = await Promise.allSettled(rows.map((row) => startBridgeOrderPush(String(row.id))));
  const failed = results.filter((r) => r.status === "rejected").length;
  annotateTraffic({ result: failed ? "partial_failure" : rows.length ? "work" : "empty", jobs: rows.length });
  return { checked: rows.length, failed };
}

export const maxDuration = 60;
export const GET = withTrafficDiagnostics("cron_order_push", handleGet);
export const POST = withTrafficDiagnostics("cron_order_push", handlePost);
