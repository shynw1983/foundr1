import { handleHqSupplyOrderApi } from "../../../../lib/hq-supply-orders-api";
import { scheduleHqSupplyNotice } from "../../../../lib/hq-supply-notifications";
import { getStoreSupplyPushConfig } from "../../../../lib/store-order-push-transport";

export const dynamic = "force-dynamic";
export const GET = (request: Request) => handleHqSupplyOrderApi(request, true);
export const POST = (request: Request) => handleHqSupplyOrderApi(request, true, true,
  scheduleHqSupplyNotice, getStoreSupplyPushConfig().enabled);
