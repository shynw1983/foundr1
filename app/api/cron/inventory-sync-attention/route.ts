import { notifyInventorySyncAttention } from "../../../../lib/inventory-sync-notifications";
import { maintainDemaeMenuOrderAttention } from "../../../../lib/bridge-menu-sync-notifications";
import { notifyUberItemsOutage } from "../../../../lib/uber-items-outage-alert";
import { annotateTraffic, withTrafficDiagnostics } from "../../../../lib/foundr1-traffic-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Read existing command outcomes even when the Bridge itself is offline.
// This monitor never changes availability or replays an inventory command.
async function handleGet(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  annotateTraffic({ action: "scan", trigger: "cron" });
  const [result,orderAttention,uberItemsOutage] = await Promise.all([
    notifyInventorySyncAttention(),
    maintainDemaeMenuOrderAttention().catch(()=>({expired:0,scanned:0,failed:1})),
    notifyUberItemsOutage().catch(()=>({scanned:0,created:0,delivered:0,failed:1})),
  ]);
  annotateTraffic({
    result: result.migrationRequired ? "error" : result.failed || orderAttention.failed || uberItemsOutage.failed ? "partial_failure"
      : result.scanned || orderAttention.scanned || orderAttention.expired || uberItemsOutage.scanned ? "work" : "empty",
    jobs: result.scanned+orderAttention.scanned+orderAttention.expired+uberItemsOutage.scanned,
  });
  return Response.json({...result,orderAttention,uberItemsOutage}, { status: result.migrationRequired ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}

export const GET = withTrafficDiagnostics("cron_inventory_attention", handleGet);
