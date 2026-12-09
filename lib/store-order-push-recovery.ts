import type { NativeOrderPushStatus } from "./store-order-push-client";

type Device = Pick<NativeOrderPushStatus, "bound" | "deviceId" | "googlePlayAvailable" | "notificationsAllowed" | "token">;
type Binding = { deviceId: string; presenceToken: string; sessionId: string; rules: unknown[] };
type Recovery = "restored" | "stopped" | "waiting";

export async function restoreStoreOrderPush(input: {
  sessionId: string;
  confirmed: boolean;
  signal: AbortSignal;
  status: () => Promise<Device>;
  request: (device: Device, signal: AbortSignal) => Promise<Response>;
  confirm: (deviceId: string, signal: AbortSignal) => Promise<Response>;
  bind: (binding: Binding) => Promise<Device>;
}): Promise<Recovery> {
  const { sessionId, signal, status, request, confirm, bind } = input;
  const device = await status();
  if (signal.aborted) return "stopped";
  if (!device.notificationsAllowed || !device.googlePlayAvailable || !device.token) return "waiting";
  if (input.confirmed && device.bound) return "restored";

  const response = await request(device, signal);
  if (signal.aborted) return "stopped";
  if ([400, 401, 403, 409].includes(response.status)) return "stopped";
  if (!response.ok) return "waiting";

  const binding = await response.json() as Partial<Binding> & { ok?: boolean };
  const { deviceId, presenceToken, rules } = binding;
  if (signal.aborted || binding.ok !== true || binding.sessionId !== sessionId || !deviceId || !presenceToken || !Array.isArray(rules)) return "stopped";

  // Native permission and the device token can change during the request.
  const current = await status();
  if (signal.aborted) return "stopped";
  if (!current.notificationsAllowed || current.token !== device.token) return "waiting";

  // Cookies may have changed while the response was in flight. Confirm that
  // the active login still owns the new binding before passing it to Android.
  const active = await confirm(deviceId, signal);
  if (signal.aborted || [400, 401, 403, 409].includes(active.status)) return "stopped";
  if (active.status !== 204) return "waiting";

  const restored = await bind({ deviceId, presenceToken, sessionId, rules });
  if (signal.aborted) return "stopped";
  return restored.bound && restored.deviceId === deviceId && restored.token === device.token ? "restored" : "waiting";
}
