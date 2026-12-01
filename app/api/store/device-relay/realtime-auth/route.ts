import { activeRelayDevice, relayResponse } from "../../../../../lib/store-relay";
import { getStoreRelayPusher, storeRelayWakeChannel } from "../../../../../lib/store-relay-realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const socketId = form?.get("socket_id");
  const channel = form?.get("channel_name");
  if (typeof socketId !== "string" || !/^\d{1,20}\.\d{1,20}$/.test(socketId)
    || typeof channel !== "string" || !/^private-store-relay-[a-f0-9-]{36}$/.test(channel)) {
    return Response.json({ error: "Invalid realtime request." }, { status: 400, headers });
  }

  try {
    const device = await activeRelayDevice(request);
    if (channel !== storeRelayWakeChannel(String(device.station_id))) {
      return Response.json({ error: "Forbidden relay channel." }, { status: 403, headers });
    }
    const pusher = getStoreRelayPusher(String(device.station_id));
    if (!pusher) return Response.json({ error: "Realtime unavailable." }, { status: 503, headers });
    return Response.json(pusher.authorizeChannel(socketId, channel), { headers });
  } catch (error) {
    const response = relayResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
