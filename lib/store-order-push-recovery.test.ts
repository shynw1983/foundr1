import assert from "node:assert/strict";
import test from "node:test";
import { restoreStoreOrderPush } from "./store-order-push-recovery.ts";

function fixture(options: { alreadyBound?: boolean; confirmed?: boolean; permission?: boolean } = {}) {
  const calls: string[] = [];
  const controller = new AbortController();
  const device = {
    token: "known-fcm-token", deviceId: "", bound: options.alreadyBound ?? false,
    googlePlayAvailable: true, notificationsAllowed: options.permission ?? true
  };
  const binding = { ok: true, sessionId: "session-current", deviceId: "same-device", presenceToken: "fresh-secret", rules: [] };
  const input: Parameters<typeof restoreStoreOrderPush>[0] = {
    sessionId: binding.sessionId, confirmed: options.confirmed ?? false, signal: controller.signal,
    status: async () => { calls.push("status"); return device; },
    request: async (native: typeof device, signal: AbortSignal) => {
      assert.equal(native.token, device.token);
      assert.equal(signal, controller.signal);
      calls.push("request");
      return Response.json(binding);
    },
    confirm: async (deviceId: string, signal: AbortSignal) => {
      assert.equal(deviceId, binding.deviceId);
      assert.equal(signal, controller.signal);
      calls.push("confirm");
      return new Response(null, { status: 204 });
    },
    bind: async next => {
      assert.equal(next.sessionId, binding.sessionId);
      assert.equal(next.presenceToken, binding.presenceToken);
      calls.push("bind");
      return { ...device, bound: true, deviceId: binding.deviceId };
    }
  };
  return { binding, calls, controller, device, input };
}

test("Store can restore an existing Android installation after logout wiped its local device ID", async () => {
  const { input, calls } = fixture();
  assert.equal(await restoreStoreOrderPush(input), "restored");
  assert.deepEqual(calls, ["status", "request", "status", "confirm", "bind"]);
});

test("a legacy bound flag does not skip authentication on a different login session", async () => {
  const { input, calls } = fixture({ alreadyBound: true });
  assert.equal(await restoreStoreOrderPush(input), "restored");
  assert.deepEqual(calls, ["status", "request", "status", "confirm", "bind"]);
});

test("the confirmed session does not rebind a healthy native installation", async () => {
  const { input, calls } = fixture({ alreadyBound: true, confirmed: true });
  assert.equal(await restoreStoreOrderPush(input), "restored");
  assert.deepEqual(calls, ["status"]);
});

test("notification denial, opt-out and a different account cannot silently enroll a device", async () => {
  const { input, calls } = fixture({ permission: false });
  assert.equal(await restoreStoreOrderPush(input), "waiting");
  assert.deepEqual(calls, ["status"]);
  for (const status of [401, 403, 409]) {
    const candidate = fixture();
    candidate.input.request = async () => new Response(null, { status });
    assert.equal(await restoreStoreOrderPush(candidate.input), "stopped");
    assert.deepEqual(candidate.calls, ["status"]);
  }
});

test("response loss can retry, while wrong-session, logout and token-rotation results never reach native bind", async () => {
  const unavailable = fixture();
  unavailable.input.request = async () => new Response(null, { status: 503 });
  assert.equal(await restoreStoreOrderPush(unavailable.input), "waiting");

  const stale = fixture();
  stale.input.request = async () => Response.json({ ...stale.binding, sessionId: "stale-session" });
  assert.equal(await restoreStoreOrderPush(stale.input), "stopped");

  const replacedLogin = fixture();
  replacedLogin.input.confirm = async () => new Response(null, { status: 409 });
  assert.equal(await restoreStoreOrderPush(replacedLogin.input), "stopped");

  const logout = fixture();
  logout.input.request = async () => {
    logout.controller.abort();
    return Response.json(logout.binding);
  };
  assert.equal(await restoreStoreOrderPush(logout.input), "stopped");

  const rotated = fixture();
  // Simulate the token changing during the HTTP call while preserving the same status reader.
  let currentDevice = rotated.device;
  assert.equal(await restoreStoreOrderPush({ ...rotated.input, status: async () => currentDevice,
    request: async () => {
      currentDevice = { ...currentDevice, token: "rotated-token" };
      return Response.json(rotated.binding);
    } }), "waiting");

  for (const candidate of [unavailable, stale, replacedLogin, logout, rotated]) assert.ok(!candidate.calls.includes("bind"));
});
