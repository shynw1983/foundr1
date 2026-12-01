import { getPusher } from "./order-realtime";
import { recordExternalServiceUsage } from "./external-service-usage";

export function bridgeRealtimeChannel(storeId: string) {
  return `presence-store-bridge-${storeId}`;
}

export function bridgeWakeChannel(storeId: string) {
  return `private-store-bridge-wake-${storeId}`;
}

async function publishBridgeEvent(
  storeId: string,
  eventName: "bridge.command.available" | "bridge.command.updated" | "bridge.status.updated" | "bridge.inventory.updated" | "bridge.inventory.sync.started",
  payload: Record<string, unknown>
) {
  const pusher = getPusher();
  if (!pusher || !storeId) return;
  const channels = [bridgeRealtimeChannel(storeId)];
  if (eventName === "bridge.command.available") channels.push(bridgeWakeChannel(storeId));
  await pusher.trigger(channels.length === 1 ? channels[0] : channels, eventName, payload);
  await recordExternalServiceUsage({
    serviceKey: "pusher",
    metricKey: "messages",
    quantity: channels.length,
    unit: "count",
    source: "local_bridge_realtime",
    metadata: { storeId, eventName }
  });
}

export async function publishBridgeCommandAvailable(storeId: string) {
  await publishBridgeEvent(storeId, "bridge.command.available", { storeId });
}

export async function publishBridgeCommandUpdated(
  storeId: string,
  command: Record<string, unknown>
) {
  await publishBridgeEvent(storeId, "bridge.command.updated", { storeId, command });
}

export async function publishBridgeStatus(
  storeId: string,
  status: Record<string, unknown>
) {
  await publishBridgeEvent(storeId, "bridge.status.updated", { storeId, status });
}

export async function publishBridgeInventoryUpdated(
  storeId: string,
  inventory: Record<string, unknown>
) {
  await publishBridgeEvent(storeId, "bridge.inventory.updated", { storeId, inventory });
}

export async function publishBridgeInventorySyncStarted(
  storeId: string,
  run: Record<string, unknown>
) {
  await publishBridgeEvent(storeId, "bridge.inventory.sync.started", { storeId, run });
}
