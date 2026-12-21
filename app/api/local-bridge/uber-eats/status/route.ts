import { notifyUberBridgeLogin } from "../../../../../lib/bridge-menu-sync-notifications";
import { sql } from "../../../../../lib/db";
import { demaeMenuOrderV2, tokyoDemaeOrderDeviceId } from "../../../../../lib/demae-menu-order-command";
import { demaeFullVersion, demaeVpsScope, shimizuDemaeVpsDeviceId } from "../../../../../lib/demae-vps-execution";
import { rocketMenuOrderScope } from "../../../../../lib/rocket-menu-order-plan";
import { rocketMenuOrderVersion, tokyoRocketOrderDeviceId } from "../../../../../lib/rocket-menu-order-command";
import { vpsBridgeWorkExists } from "../../../../../lib/bridge-idle-work";
import { authorizeLocalBridge } from "../../../../../lib/local-bridge-auth";
import { annotateTraffic, withTrafficDiagnostics } from "../../../../../lib/foundr1-traffic-diagnostics";
import { publishBridgeStatus } from "../../../../../lib/local-bridge-realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cleanText(value: unknown, maxLength = 1000) {
  return String(value ?? "").trim().slice(0, maxLength);
}

async function handlePost(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const source = body as Record<string, unknown>;
  const storeId = cleanText(source.storeId, 80);
  const authorization = await authorizeLocalBridge(request, storeId, [
    "uber_eats", "rocket_now", "demae_can", "desktop", "desktop_vps"
  ]);
  if (!authorization.authorized || !storeId) {
    return Response.json({ error: "Unauthorized bridge token." }, { status: 401 });
  }
  const isVps = authorization.devicePlatform === "desktop_vps";
  const status = {
    demaeMenuOrderVersion: isVps && authorization.deviceId===tokyoDemaeOrderDeviceId
      && source.demaeMenuOrderVersion === 1 ? 1 : 0,
    demaeMenuOrderV2: isVps && authorization.deviceId===tokyoDemaeOrderDeviceId
      && source.demaeMenuOrderV2 === demaeMenuOrderV2 ? demaeMenuOrderV2 : 0,
    demaeFullVersion: isVps && storeId===demaeVpsScope.storeId && authorization.deviceId===shimizuDemaeVpsDeviceId
      && source.demaeFullVersion===demaeFullVersion ? demaeFullVersion : 0,
    demaeVpsGrantRecoveryVersion: isVps && storeId===demaeVpsScope.storeId && authorization.deviceId===shimizuDemaeVpsDeviceId
      && source.demaeFullVersion===demaeFullVersion && source.demaeVpsGrantRecoveryVersion===1 ? 1 : 0,
    rocketMenuOrderVersion: isVps && storeId===rocketMenuOrderScope.storeId && authorization.deviceId===tokyoRocketOrderDeviceId
      && source.rocketMenuOrderVersion === rocketMenuOrderVersion ? rocketMenuOrderVersion : 0,
    storePublicationReadbackVersion: isVps && storeId===rocketMenuOrderScope.storeId && authorization.deviceId===tokyoRocketOrderDeviceId
      && source.storePublicationReadbackVersion===1 ? 1 : 0,
    level: ["healthy", "attention", "error"].includes(cleanText(source.level, 20))
      ? cleanText(source.level, 20)
      : "attention",
    problem: cleanText(source.problem, 500),
    pendingCount: Math.max(0, Math.min(10000, Number(source.pendingCount ?? 0) || 0)),
    lastOrderCode: isVps ? "" : cleanText(source.lastOrderCode, 40),
    lastOrderAt: isVps ? "" : cleanText(source.lastOrderAt, 80),
    versionName: cleanText(source.versionName, 40),
    platformMode: isVps ? "desktop_vps" : ["uber_eats", "rocket_now", "demae_can", "desktop", "all", "dual"].includes(cleanText(source.platformMode, 20))
      ? cleanText(source.platformMode, 20)
      : "dual",
    primaryPlatform: (isVps ? ["rocket_now"] : ["rocket_now", "demae_can"]).includes(cleanText(source.primaryPlatform, 20))
      ? cleanText(source.primaryPlatform, 20)
      : "uber_eats",
    realtimeConnected: source.realtimeConnected === true,
    accessibilityConnected: !isVps && source.accessibilityConnected === true,
    notificationConnected: !isVps && source.notificationConnected === true,
    connectionRecoveryVersion: authorization.devicePlatform === 'desktop' && source.connectionRecoveryVersion === 1 ? 1 : 0,
    menuSyncRecoveryVersion: authorization.devicePlatform === 'desktop' && source.menuSyncRecoveryVersion === 1 ? 1 : 0
  };
  annotateTraffic({
    storeId: authorization.deviceId ? storeId : undefined,
    action: "heartbeat",
    pushSubscribed: isVps && typeof source.realtimeConnected === "boolean" ? source.realtimeConnected : undefined,
    platform: status.platformMode === "all" || status.platformMode === "dual" ? "multi" : status.platformMode,
  });
  let commandCheckNeeded: boolean | undefined;
  if (authorization.deviceId) {
    const updateStatus = sql`
      update local_bridge_devices
      set
        health_status = ${JSON.stringify(status)}::jsonb,
        last_seen_at = now(),
        last_status_at = now(),
        updated_at = now()
      where id::text = ${authorization.deviceId}
    `;
    if (isVps && status.realtimeConnected && source.checkCommandQueue === true) {
      // Share the health write round trip. Only the ordinary claim endpoint can return a command.
      const [row] = await sql`${updateStatus} and store_id = ${storeId}::uuid and is_enabled
        returning ${vpsBridgeWorkExists(storeId)} as "commandCheckNeeded"`;
      if (!row) return Response.json({ error: "Unauthorized bridge token." }, { status: 401 });
      commandCheckNeeded = row.commandCheckNeeded;
      annotateTraffic({ commandCheckNeeded });
    } else {
      await updateStatus;
    }
  }
  if (!isVps && source.changed === true) {
    await publishBridgeStatus(storeId, status).catch(() => undefined);
  }
  if (authorization.deviceId && ["desktop", "desktop_vps"].includes(authorization.devicePlatform ?? "")) {
    const alert = source.uberLoginAlert as { incident?: unknown; reason?: unknown } | undefined;
    if (alert) await notifyUberBridgeLogin(storeId, alert).catch(() => console.error("uber_bridge_login_notice_failed"));
  }
  return Response.json({ ok: true, status, commandCheckNeeded });
}

export const POST = withTrafficDiagnostics("bridge_status", handlePost);
