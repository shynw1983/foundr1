import { after } from "next/server";
import { sql } from "./db";
import { getPusher } from "./order-realtime";

const WAKE_EVENT = "relay:wake";

export function storeRelayWakeChannel(stationId: string) {
  return `private-store-relay-${stationId}`;
}

function configuredStations() {
  const value = process.env.STORE_RELAY_REALTIME_STATIONS;
  return new Set((value ?? "").split(",").map(id => id.trim()).filter(Boolean));
}

export function getStoreRelayPusher(stationId?: string) {
  if (process.env.STORE_RELAY_REALTIME_ENABLED !== "true") return null;
  const stations = configuredStations();
  if (!stations.size || (stationId && !stations.has(stationId))) return null;
  try {
    return getPusher();
  } catch {
    console.warn("store relay realtime configuration unavailable");
    return null;
  }
}

export function storeRelayRealtimeConfig(stationId: string) {
  if (!getStoreRelayPusher(stationId)) return undefined;
  return {
    key: process.env.PUSHER_KEY,
    cluster: process.env.PUSHER_CLUSTER,
    channel: storeRelayWakeChannel(stationId)
  };
}

export function publishStoreRelayWakeAfterResponse(storeId: string, stationId?: string) {
  const pusher = getStoreRelayPusher(stationId);
  if (!pusher) return;
  const allowedStations = configuredStations();
  const publish = async () => {
    try {
      const stations = stationId ? [stationId] : (await sql`
        select s.id::text as id
        from store_relay_stations s
        join store_relay_devices d on d.station_id = s.id
        where s.store_id::text = ${storeId} and s.enabled and not d.revoked and d.token_hash <> ''
      `).map(row => String(row.id));
      // One signal per station. No credentials, tasks, weights or order data leave the API.
      const channels = [...new Set(stations)].filter(id => allowedStations.has(id)).map(storeRelayWakeChannel);
      for (let offset = 0; offset < channels.length; offset += 100) {
        await pusher.trigger(channels.slice(offset, offset + 100), WAKE_EVENT, {});
      }
    } catch {
      // A committed mutation remains successful. The next device heartbeat reconciles it.
      console.warn("store relay wake publish failed");
    }
  };
  try {
    after(publish);
  } catch {
    console.warn("store relay wake scheduling failed");
  }
}
