import { handleHqSupplyOrderApi } from "../../../../lib/hq-supply-orders-api";
import { scheduleHqSupplyNotice } from "../../../../lib/hq-supply-notifications";
import { getHqSupplyPushConfig } from "../../../../lib/store-order-push-transport";

export const dynamic = "force-dynamic";
export const GET = (request: Request) => handleHqSupplyOrderApi(request, false);
export const POST = (request: Request) => handleHqSupplyOrderApi(
  request,
  false,
  true,
  scheduleHqSupplyNotice,
  getHqSupplyPushConfig().enabled
);
