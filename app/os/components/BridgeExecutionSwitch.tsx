"use client";

import { useEffect, useState } from "react";
import { useOsTranslation } from "./OsTranslationProvider";

type ExecutionState = {
  devices: { id: string; platform: string; device_name: string; last_seen_at: string | null }[];
  route: {
    device_id: string;
    device_platform: string;
    execution_enabled: boolean;
    probe_id: string | null;
    probe_verified: boolean;
    status: string | null;
    claimed_by: string | null;
    result: { itemCount?: number; optionCount?: number } | null;
  } | null;
};

type ExecutionPlatform = "rocket_now" | "uber_eats" | "demae_can";
type ExecutionAction = "probe" | "enable_vps" | "select_mac";
type ExecutionProps = { storeId: string; platform: ExecutionPlatform; onExecutionChanged?:()=>void };

function isOnline(lastSeenAt: string | null) {
  return lastSeenAt !== null && Date.now() - Date.parse(lastSeenAt) <= 360000;
}

export function BridgeExecutionSwitch({ storeId, platform, onExecutionChanged }: ExecutionProps) {
  return <BridgeExecutionControl key={`${storeId}:${platform}`} storeId={storeId} platform={platform} onExecutionChanged={onExecutionChanged} />;
}

function BridgeExecutionControl({ storeId, platform, onExecutionChanged }: ExecutionProps) {
  const { language } = useOsTranslation();
  const ja = language === "ja";
  const tw = language === "zh-Hant";
  const label = (japanese: string, simplified: string, traditional: string) =>
    ja ? japanese : tw ? traditional : simplified;
  const [data, setData] = useState<ExecutionState | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const endpoint = "/api/bridge/execution";
  const platformName = platform === "uber_eats" ? "Uber Eats" : platform==="demae_can" ? "出前館" : "Rocket Now";

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ storeId, platform });
    fetch(`${endpoint}?${params}`, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) setData(null);
          return;
        }
        if (!response.ok) throw new Error("bridge_execution_read_failed");
        const result = await response.json();
        if (!controller.signal.aborted) setData(result);
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [storeId, platform, revision]);

  async function select(deviceId: string, action: ExecutionAction, probeId?: string) {
    if (action === "enable_vps" && !window.confirm(label(
      `${platformName} の本番同期を VPS に切り替えますか？ 以後のメニュー・在庫同期は VPS が実行します。`,
      `将 ${platformName} 的正式同步切换到 VPS？之后的菜单和库存同步将由 VPS 执行。`,
      `將 ${platformName} 的正式同步切換到 VPS？之後的菜單和庫存同步將由 VPS 執行。`
    ))) return;
    if (action === "select_mac" && !window.confirm(label(
      `${platformName} の本番同期をこの Mac に切り替えますか？`,
      `将 ${platformName} 的正式同步切换到这台 Mac？`,
      `將 ${platformName} 的正式同步切換到這台 Mac？`
    ))) return;
    setSending(true);
    setError(false);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storeId, deviceId, platform, action, probeId, confirmProduction: action === "enable_vps" })
      });
      if (!response.ok) throw new Error("bridge_execution_switch_failed");
      if(action!=='probe')onExecutionChanged?.();
    } catch {
      setError(true);
    } finally {
      setRevision(value => value + 1);
      setSending(false);
    }
  }

  if (!data || (data.route?.device_platform !== "desktop_vps" && !data.devices.some(device => device.platform === "desktop_vps"))) return null;
  const host = (platform?: string) => platform === "desktop_vps" ? "東京 VPS" : "Mac";
  const route = data.route;
  const selected = data.devices.find(device => device.id === route?.device_id);
  const claimed = data.devices.find(device => device.id === route?.claimed_by);
  const vpsProduction = route?.device_platform === "desktop_vps" && route.execution_enabled;
  const routedDeviceUnavailable = vpsProduction || route?.device_platform === "desktop"
    ? !selected
    : !data.devices.some(device => device.platform === "desktop");
  const activeHost = routedDeviceUnavailable ? label("利用不可", "不可用", "無法使用") : vpsProduction ? host("desktop_vps") : "Mac";
  const status = route?.status;
  const statusLabel = status === "succeeded" ? label("読取成功", "只读成功", "唯讀成功")
    : status === "failed" ? label("読取失敗", "只读失败", "唯讀失敗")
    : status === "processing" ? label("実行中", "执行中", "執行中")
    : label("待機中", "排队中", "排隊中");
  return <div data-i18n-ignore>
    <small role="status" style={{ display: "block" }}>
      {label("本番実行端末", "正式执行端", "正式執行端")} {activeHost}
      {status && <> · {statusLabel}{claimed && ` · ${host(claimed.platform)}`}</>}
      {status === "succeeded" && route?.result && <>
        {" · "}{label("商品", "商品", "商品")} {route.result.itemCount}
        {" / "}{label("オプション", "选项", "選項")} {route.result.optionCount}
      </>}
    </small>
    <div style={{ display: "flex", flexWrap: "wrap", gap: "0.375rem" }}>
      {data.devices.map(device => {
        const isVps = device.platform === "desktop_vps";
        return <button key={device.id} type="button" className="secondary-button compact-button"
          disabled={sending || !isOnline(device.last_seen_at) || (isVps && vpsProduction)}
          onClick={() => void select(device.id, isVps ? "probe" : "select_mac")}>
          {isVps ? label("VPS 読み取りテスト", "VPS 只读测试", "VPS 唯讀測試")
            : label("Mac で実行", "由 Mac 执行", "由 Mac 執行")} · {device.device_name}
        </button>;
      })}
      {!vpsProduction && route?.probe_verified && route.probe_id && selected?.platform === "desktop_vps" &&
        <button type="button" className="primary-button compact-button"
          disabled={sending || !isOnline(selected.last_seen_at)}
          onClick={() => void select(selected.id, "enable_vps", route.probe_id ?? undefined)}>
          {label("VPS で本番実行", "由 VPS 正式执行", "由 VPS 正式執行")}
        </button>}
      <button type="button" className="secondary-button compact-button" disabled={sending}
        onClick={() => { setError(false); setRevision(value => value + 1); }}>
        {label("状態を確認", "刷新状态", "重新整理狀態")}
      </button>
    </div>
    {error && <small role="alert" style={{ display: "block" }}>{label(
      "実行中のタスク、端末の接続、読み取りテストの結果を確認してください。",
      "请检查执行中的任务、设备连接和只读测试结果。",
      "請確認執行中的任務、裝置連線和唯讀測試結果。"
    )}</small>}
  </div>;
}
