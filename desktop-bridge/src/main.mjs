import { setTimeout as delay } from "node:timers/promises";
import {prepareDemaeSingleRelease} from './demae-single-release.mjs';

import {createCommandWake} from "./command-wake.mjs";
import {createBridgePollSchedule} from "./poll-schedule.mjs";
import { BridgeApiClient } from "./api-client.mjs";
import {OrderabilitySchedule} from './uber-orderability.mjs';
import {checkUberOrderability} from './uber-orderability-check.mjs';
import {recoverPlatformConnection, RecoveryGuard} from './connection-recovery.mjs';
import { createAdapter } from "./adapters/index.mjs";
import { BrowserSession } from "./browser-session.mjs";
import { loadConfig } from "./config.mjs";
import {createLocalStatus, publicError} from './local-status.mjs';
import {
  DEMAE_CAN_CIRCUIT_FAILURE_THRESHOLD,
  DEMAE_CAN_CIRCUIT_OPEN_MS,
  inventoryCommandMaxAttempts,
  isDemaeCanCircuitFailure,
  isRetryableInventoryError,
  partialInventoryTargetError,
  shouldRestartDemaeCanBrowser
} from "./retry-policy.mjs";

const mode = process.argv[2] ?? "check";
const requestedPlatform = String(process.argv[3] ?? "").trim();
const locateHasKind = mode === "locate" && ["item", "option"].includes(process.argv[4]);
const requestedKind = locateHasKind
  ? process.argv[4]
  : "item";
const requestedTarget = String(process.argv.slice(locateHasKind ? 5 : 4).join(" ") ?? "").trim();
const config = await loadConfig({ requireCredentials: mode === "run" });
const localStatus = mode === 'run' ? await createLocalStatus(config) : null;
let commandWake;
const enabledPlatforms = ["uber_eats", "rocket_now", "demae_can"]
  .filter((platform) => config.platforms[platform]?.enabled !== false)
  .filter((platform) => !requestedPlatform || requestedPlatform === platform);
if (requestedPlatform && !enabledPlatforms.length) {
  throw new Error(`Platform is not enabled: ${requestedPlatform}`);
}
const sessions = new Map();
const adapters = new Map();
const recoveryGuard = new RecoveryGuard();
let demaeCanConsecutiveTimeouts = 0;
let demaeCanCircuitOpenUntil = 0;

for (const platform of enabledPlatforms) {
  const session = new BrowserSession(config, platform);
  sessions.set(platform, session);
  adapters.set(platform, createAdapter(platform, session, config.platforms[platform]));
}

async function executeBridgeReadProbe(command) {
  const adapter = adapters.get(command.platform);
  if (command.platform !== "rocket_now" || !adapter) throw new Error("unsupported_bridge_probe");
  const { snapshot } = await adapter.captureMenuSnapshot({});
  if (!snapshot.complete || !snapshot.items.length) throw new Error("incomplete_bridge_probe");
  return { itemCount: snapshot.items.length, optionCount: snapshot.options.length };
}

async function inspectAll() {
  const results = [];
  for (const platform of enabledPlatforms) {
    try {
      results.push(await adapters.get(platform).inspect());
    } catch (error) {
      results.push({ platform, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

function platformStatusProblem(item) {
  const label = item.platform === "demae_can" ? "出前馆" : item.platform;
  const error = String(item.error ?? "");
  if (/credentials_missing/u.test(error)) return `${label}: 尚未设置自动登录信息`;
  if (/credentials_rejected/u.test(error)) return `${label}: 自动登录信息不正确`;
  if (/account_locked/u.test(error)) return `${label}: 账号已锁定，需要人工处理`;
  if (/password_expired/u.test(error)) return `${label}: 密码已过期，需要人工处理`;
  if (/manual_verification_required/u.test(error)) return `${label}: 需要验证码或人工验证`;
  if (/keychain_unavailable/u.test(error)) return `${label}: Mac 钥匙串暂时无法读取`;
  if (/login/u.test(error) || item.loginRequired) return `${label}: 自动重新登录失败`;
  return `${label}: 平台页面暂时不可用`;
}

async function shutdown() {
  commandWake?.stop();
  await Promise.all([...sessions.values()].map((session) => session.disconnect()));
}

async function reportProgress(command, progress, error = "") {
  await localStatus?.progress(command, progress);
  await api.reportProgress(command.id, progress, error).catch((progressError) => {
    if (command.payload?.authoritativePublication === true) throw progressError;
    console.error(new Date().toISOString(), "progress update failed", progressError instanceof Error ? progressError.message : progressError);
  });
}

async function executeInventoryCommand(command) {
  const platform = String(command.platform);
  const adapter = adapters.get(platform);
  if (!adapter) throw new Error(`No enabled adapter for ${platform}`);
  let payload = command.payload && typeof command.payload === "object" ? command.payload : {};
  let targets = Array.isArray(payload.targets) ? payload.targets : [];
  if(!targets.length||targets.some(t=>!t.targetId||!t.knownExternalIds?.length))throw Error('商品の対応IDが未確認です。メニュー連携を確認してください。');
  const manualRetry = Boolean(payload.manualRetryAt);
  if(platform==='demae_can'&&manualRetry&&payload.isAvailable===true&&!payload.fullSyncRunId&&payload.manualItemRelease!==true) {
    throw Error('古い商品対応の履歴は再実行できません。販売状態画面から商品を選び直して販売再開してください。');
  }
  if (platform === "demae_can" && manualRetry) {
    demaeCanConsecutiveTimeouts = 0;
    demaeCanCircuitOpenUntil = 0;
  }
  if (platform === "demae_can" && Date.now() < demaeCanCircuitOpenUntil) {
    throw new Error(`demae_can_circuit_open_until:${new Date(demaeCanCircuitOpenUntil).toISOString()}`);
  }
  const maxAttempts = inventoryCommandMaxAttempts(platform);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await reportProgress(command, {
        phase: "locating",
        attempt,
        maxAttempts
      });
      if(platform==='demae_can'&&payload.manualItemRelease===true) {
        payload=await prepareDemaeSingleRelease(adapter,payload);
        targets=payload.targets;
        if(!targets.length&&payload.isAvailable===false)return {changed:0,outcome:'already_hidden',matchedTargetCount:command.payload.targets.length,missingTargetCount:0,missingTargets:[]};
      }
      if(targets.some(t=>t.releasePlan)) {
        if(platform!=='demae_can')throw Error('unsupported_inventory_release');
        await adapter.releaseInventory(payload,progress=>reportProgress(command,progress));
      }
      const located = await adapter.locateTargets(targets);
      const ambiguous = located.filter((item) => item.matches.length > 1);
      const verified = located.filter((item) => item.matches.length === 1);
      const missing = located.filter((item) => item.matches.length === 0);
      if (ambiguous.length || missing.length || !verified.length) {
        const problems = [];
        if (ambiguous.length) {
          problems.push(`Multiple target matches: ${ambiguous.map((item) => `${item.label}=${item.matches.length}`).join(", ")}`);
        }
        if (missing.length) {
          problems.push(`Target verification failed: ${missing.map((item) => `${item.label}=0`).join(", ")}`);
        }
        throw new Error(problems.join("; "));
      }
      await reportProgress(command, {
        phase: "applying",
        attempt,
        maxAttempts
      });
      const result = await adapter.setInventory(payload, verified);
      const partialError = partialInventoryTargetError(missing.map((item) => item.label), verified.length);
      if (partialError) throw new Error(partialError);
      if (payload.verifyAvailability===true) {
        const audit=await adapter.auditInventory(payload);
        if(audit.items.length!==targets.length||audit.items.some(row=>row.found!==true||row.isAvailable!==payload.isAvailable)) throw Error('inventory_readback_mismatch');
      }
      if (platform === "demae_can") {
        demaeCanConsecutiveTimeouts = 0;
        demaeCanCircuitOpenUntil = 0;
      }
      return {
        ...result,
        matchedTargetCount: verified.length,
        missingTargetCount: missing.length,
        missingTargets: missing.map((item) => item.label)
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= maxAttempts || !isRetryableInventoryError(message)) {
        if (platform === "demae_can" && isDemaeCanCircuitFailure(message)) {
          demaeCanConsecutiveTimeouts += 1;
          if (demaeCanConsecutiveTimeouts >= DEMAE_CAN_CIRCUIT_FAILURE_THRESHOLD) {
            demaeCanCircuitOpenUntil = Date.now() + DEMAE_CAN_CIRCUIT_OPEN_MS;
          }
        }
        throw error;
      }
      console.error(new Date().toISOString(), `${platform} retry ${attempt}/${maxAttempts - 1}: ${message}`);
      await reportProgress(command, {
        phase: "retrying",
        attempt: attempt + 1,
        maxAttempts
      }, message);
      if (platform === "demae_can" && shouldRestartDemaeCanBrowser(message)) {
        await sessions.get(platform)?.close();
      } else {
        await sessions.get(platform)?.disconnect();
      }
      await delay(1500 * attempt);
    }
  }
  throw new Error("Inventory command retry limit reached.");
}

async function executeMenuCommand(command) {
  const platform = String(command.platform);
  const adapter = adapters.get(platform);
  if (!adapter) throw new Error(`No enabled adapter for ${platform}`);
  const payload = command.payload && typeof command.payload === "object" ? command.payload : {};
  if (["inspect_menu_sync", "repair_menu_sync"].includes(command.type)) {
    const expectedMode=command.type==='inspect_menu_sync'?'inspect':null;
    if(expectedMode?payload.recovery?.mode!==expectedMode:!['restore_hidden','verify_release'].includes(payload.recovery?.mode)) {
      throw Error('menu_sync_recovery_command_mode_mismatch');
    }
    if(typeof adapter.recoverMenuSync!=='function')throw Error(`unsupported_menu_sync_recovery:${platform}`);
    return adapter.recoverMenuSync(payload,progress=>reportProgress(command,progress));
  }
  if (command.type === "capture_menu_snapshot") {
    await reportProgress(command, { phase: "capturing", attempt: 1, maxAttempts: 3 });
    return adapter.captureMenuSnapshot(payload);
  }
  if (command.type === "capture_competitor_menu_snapshot") {
    await reportProgress(command, { phase: "capturing_competitor_menu", attempt: 1, maxAttempts: 3 });
    if (typeof adapter.captureCompetitorMenuSnapshot !== "function") {
      throw new Error(`unsupported_competitor_snapshot:${platform}`);
    }
    return adapter.captureCompetitorMenuSnapshot(payload);
  }
  if (command.type === "publish_menu_changes") {
    await reportProgress(command, { phase: "locating", attempt: 1, maxAttempts: 3 });
    return adapter.publishMenuChanges(payload, async (progress) => reportProgress(command, progress));
  }
  throw new Error(`unsupported_menu_command:${command.type}`);
}

async function executeAuditCommand(command) {
  const platform = String(command.platform);
  const adapter = adapters.get(platform);
  if (!adapter || typeof adapter.auditInventory !== "function") {
    throw new Error(`unsupported_inventory_audit:${platform}`);
  }
  const payload = command.payload && typeof command.payload === "object" ? command.payload : {};
  await reportProgress(command, { phase: "auditing", attempt: 1, maxAttempts: 1 });
  return adapter.auditInventory(payload);
}

process.once("SIGINT", async () => {
  await shutdown();
  process.exit(0);
});
process.once("SIGTERM", async () => {
  await shutdown();
  process.exit(0);
});

if (mode === "login") {
  const urls = {uber_eats:'https://merchants.ubereats.com/',rocket_now:'https://store.rocketnow.co.jp/',demae_can:'https://partner.demae-can.com/merchant-admin/'};
  for (const platform of enabledPlatforms) {
    const adapter = adapters.get(platform);
    const url = typeof adapter.itemsUrl === 'function' ? adapter.itemsUrl() : urls[platform];
    await sessions.get(platform).openVisible(url);
  }
  console.log("Dedicated Chrome windows are open. Sign in, then press Ctrl-C.");
  await new Promise(() => undefined);
}

if (mode === "check") {
  console.log(JSON.stringify(await inspectAll(), null, 2));
  await shutdown();
  process.exit(0);
}

if (mode === "locate") {
  if (!requestedPlatform || !requestedTarget) {
    throw new Error("Usage: node src/main.mjs locate <platform> [item|option] <exact product name>");
  }
  const result = await adapters.get(requestedPlatform).locateTargets([{ kind: requestedKind, label: requestedTarget, aliases: [] }]);
  console.log(JSON.stringify(result, null, 2));
  await shutdown();
  process.exit(0);
}

if (mode !== "run") throw new Error(`Unknown mode: ${mode}`);
if (!config.executionEnabled) {
  throw new Error("executionEnabled is false. Complete read-only browser validation before enabling command execution.");
}

const api = new BridgeApiClient(config);
const pollSchedule=createBridgePollSchedule(config.pollIntervalMs);
commandWake=createCommandWake(api,config);commandWake.start();
const orderabilitySchedule = new OrderabilitySchedule();
let lastStatusAt = 0;
for (;;) {
  let command = null;
  try {
    const action=await localStatus.action();
    if(action==='restart') {await shutdown();process.exit(0);}
    if(action==='check') lastStatusAt=0;
    if(action?.startsWith('open:')) {
      const platform=action.slice(5);
      const urls={uber_eats:'https://merchants.ubereats.com/',rocket_now:'https://store.rocketnow.co.jp/',demae_can:'https://partner.demae-can.com/merchant-admin/'};
      if(sessions.has(platform)) await sessions.get(platform).openVisible(urls[platform]);
    }
    if (sessions.has('uber_eats') && config.orderabilityMonitor.enabled === true) {
      try {
        await orderabilitySchedule.tick(
          () => checkUberOrderability(config, sessions.get('uber_eats')),
          result => api.reportOrderability(result)
        );
      } catch (error) {
        console.error(new Date().toISOString(), 'orderability_report_failed', publicError(error.message));
      }
    }
    command = await api.nextCommand();
    localStatus.state.lastServerAt=Date.now();localStatus.state.serviceError='';
    if (command) {
      pollSchedule.busy();
      await localStatus.progress(command,{phase:'starting'});
      const result = command.type === 'reset_platform_connection'
        ? await recoverPlatformConnection(sessions.get(command.platform), adapters.get(command.platform))
        : command.type === "bridge_read_probe"
        ? await executeBridgeReadProbe(command)
        : command.type === "audit_inventory"
        ? await executeAuditCommand(command)
        : ["publish_menu_changes", "capture_menu_snapshot", "capture_competitor_menu_snapshot", "inspect_menu_sync", "repair_menu_sync"].includes(command.type)
          ? await executeMenuCommand(command)
          : await executeInventoryCommand(command);
      await api.acknowledge(command.id, "succeeded", result);
      recoveryGuard.clear(command.platform);
      await localStatus.finish(command);
      continue;
    }
    if (Date.now() - lastStatusAt > 60000) {
      localStatus.state.activity='检查平台页面';await localStatus.save();
      const checks = await inspectAll();
      for(const check of checks) localStatus.state.platforms[check.platform]={...localStatus.state.platforms[check.platform],
        page:{ok:check.ok===true,at:Date.now(),error:check.ok?'':publicError(check.error)}};
      const healthy = checks.every((item) => item.ok);
      await api.reportStatus({
        level: healthy ? "healthy" : "attention",
        problem: healthy ? "" : checks.filter((item) => !item.ok).map(platformStatusProblem).join("; "),
        realtimeConnected: commandWake.connected,
        accessibilityConnected: true,
        notificationConnected: false,
        connectionRecoveryVersion: 1,
        menuSyncRecoveryVersion: 1,
        ...(enabledPlatforms.includes('rocket_now') ? { storePublicationReadbackVersion: 1 } : {})
      });
      lastStatusAt = Date.now();
    }
    localStatus.state.activity='空闲';await localStatus.save();
    await commandWake.wait(commandWake.connected?pollSchedule.empty():config.pollIntervalMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(new Date().toISOString(), message);
    if (command?.id) {
      const diagnostic = command.platform === 'uber_eats' && error?.diagnostic?.platform === 'uber_eats' ? error.diagnostic : null;
      await localStatus.finish(command,message);
      await api.acknowledge(command.id, "failed", diagnostic ? {diagnostic} : {}, message, {
        authoritativePublication: command.payload?.authoritativePublication === true
      }).catch((ackError) => {
        console.error(new Date().toISOString(), "acknowledgement failed", ackError instanceof Error ? ackError.message : ackError);
      });
      if (!['reset_platform_connection','capture_competitor_menu_snapshot'].includes(command.type) && recoveryGuard.record(command.platform, message)) {
        // The failed operation remains failed; a recovery never replays it.
        try {
          localStatus.state.activity='连接自动修复中'; await localStatus.save();
          await recoverPlatformConnection(sessions.get(command.platform), adapters.get(command.platform));
        } catch (recoveryError) { console.error('automatic_connection_recovery_failed', String(recoveryError)); }
      }
    } else {localStatus.state.serviceError=publicError(message);await localStatus.save();}
    await commandWake.wait(pollSchedule.failed());
  }
}
