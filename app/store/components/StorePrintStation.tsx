"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useOsTranslation } from "../../os/components/OsTranslationProvider";
import { noticeScope, readDismissals, saveDismissals } from "./store-notice-dismissal";
import styles from "./StorePrintStation.module.css";
import { getKitchenPrinterForBrand, hasPosPrinterDestination, printWithAndroidBridge, resolvePosKitchenTicketTemplate, type PosPrintPayload, type PosPrinterSettings } from "../../../lib/pos-printer";
import { createStoreFallbackPoller, rememberStoreBusinessHours } from "../../../lib/store-polling-client";
import { bindStoreRealtimeChannels } from "../../../lib/store-realtime-refresh";
import { createReadError } from "../../../components/useReadRequest";
import { getStoredStoreSelection, storeSelectionEventName } from "./store-selection";

type PrintJob = {
  taskId: string;
  brandId: string;
  brandName: string;
  productionAreaLabel: string;
  itemSummary: string;
  pickupCode: string;
  orderType: string;
  note: string;
  storeName: string;
  createdTime: string;
};

type PrintStationResponse = {
  selectedStoreId: string;
  stores?: Array<{ id: string; businessHours?: unknown }>;
  printerSettings: PosPrinterSettings;
  jobs: PrintJob[];
};

function hasAndroidPrinterBridge() {
  return typeof window !== "undefined" && Boolean(window.Foundr1Printer?.print);
}

function waitForPrinterBuffer(milliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function splitKitchenItems(summary: string) {
  const items: NonNullable<PosPrintPayload["order"]>["items"] = [];
  const lines = String(summary || "").split(/\n+/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    if ((line.startsWith("・") || line.startsWith("- ")) && items.length) {
      const option = line.replace(/^・\s*/, "").replace(/^-\s*/, "").trim();
      if (option) items[items.length - 1].options = [...(items[items.length - 1].options ?? []), option];
      continue;
    }
    const match = line.match(/^(.*?)(?:\s+x(\d+))$/);
    items.push({
      name: (match?.[1] || line).trim(),
      quantity: Number(match?.[2] || 1),
      amount: 0,
      options: []
    });
  }
  return items.length ? items : [{ name: "厨房タスク", quantity: 1, amount: 0, options: lines }];
}

function createKitchenPayload(job: PrintJob, settings: PosPrinterSettings): PosPrintPayload | null {
  const printer = getKitchenPrinterForBrand(settings, job.brandId || null);
  if (!settings.enabled || !settings.kitchenEnabled || !hasPosPrinterDestination(printer)) return null;
  return {
    version: 1,
    jobType: "kitchen",
    printer,
    storeName: `${job.storeName || "Foundr1 STORE"} / ${job.brandName || job.productionAreaLabel || "厨房"}`,
    printedAt: new Date().toISOString(),
    kitchenTicketTemplate: resolvePosKitchenTicketTemplate(settings, job.brandId || null),
    order: {
      pickupCode: job.pickupCode,
      orderType: job.orderType || "web",
      paymentMethod: "kitchen",
      paymentLabel: "厨房",
      note: job.note,
      subtotalAmount: 0,
      discountAmount: 0,
      couponDiscountAmount: 0,
      taxAmount: 0,
      taxRate: 0,
      totalAmount: 0,
      items: splitKitchenItems(job.itemSummary)
    }
  };
}

type PrintNotice =
  | { kind: "check"; scope: string }
  | { kind: "denied"; scope: string }
  | { kind: "unknown"; scope: string; code: string }
  | { kind: "printing" | "printed" | "failed"; scope: string; taskId: string; code: string; copy: number; copies: number };

function printMessage(notice: PrintNotice, language: string) {
  const text = (ja: string, cn: string, tw: string) => language === "zh-Hans" ? cn : language === "zh-Hant" ? tw : ja;
  if (notice.kind === "denied") return text("厨房印刷の権限・ログインを確認してください。", "请检查厨房打印权限和登录状态。", "請檢查廚房列印權限和登入狀態。");
  if (notice.kind === "check") return text("厨房印刷の確認に失敗しました。", "厨房打印状态检查失败。", "廚房列印狀態檢查失敗。");
  if (notice.kind === "unknown") return text(`厨房印刷の結果を確認してください ${notice.code}`, `请核实厨房打印结果 ${notice.code}`, `請核實廚房列印結果 ${notice.code}`);
  const { code, copy, copies } = notice;
  if (notice.kind === "printing") return text(`厨房印刷中 ${code}（${copy}/${copies}枚）`, `厨房打印中 ${code}（${copy}/${copies} 张）`, `廚房列印中 ${code}（${copy}/${copies} 張）`);
  if (notice.kind === "printed") return text(`厨房印刷済み ${code}（${copies}枚）`, `厨房已打印 ${code}（${copies} 张）`, `廚房已列印 ${code}（${copies} 張）`);
  return text(`厨房印刷失敗 ${code}`, `厨房打印失败 ${code}`, `廚房列印失敗 ${code}`);
}

export function StorePrintStation({ employeeId = "" }: { employeeId?: string } = {}) {
  const { language } = useOsTranslation();
  const [status, setStatus] = useState<PrintNotice | null>(null);
  const busyRef = useRef(false);
  const hiddenCheck = useRef("");
  const hiddenTask = useRef("");

  useEffect(() => {
    if (status?.kind !== "printed") return;
    const timer = window.setTimeout(() => setStatus(current => current === status ? null : current), 4000);
    return () => window.clearTimeout(timer);
  }, [status]);

  function dismiss() {
    if (!status) return;
    if (status.kind === "check") {
      hiddenCheck.current = status.scope;
      saveDismissals(status.scope, new Set([status.kind]));
    } else if (status.kind === "printing") {
      hiddenTask.current = status.taskId;
    }
    setStatus(null);
  }

  useEffect(() => {
    let active = true;
    let pusher: any;
    let unbindRealtime: (() => void) | undefined;
    const configController = new AbortController();
    let printingConfigured: boolean | null = null;

    const scopeFor = (storeId: string) => noticeScope("print", employeeId, storeId);
    const clearOldStore = () => {
      const scope = scopeFor(getStoredStoreSelection());
      setStatus(current => current?.scope === scope ? current : null);
    };
    clearOldStore();
    window.addEventListener(storeSelectionEventName, clearOldStore);
    const deny = () => {
      active = false; configController.abort(); unbindRealtime?.(); pusher?.disconnect();
      poller.stop();
      setStatus({ kind: "denied", scope: scopeFor(getStoredStoreSelection()) });
    };

    async function updatePrintStatus(storeId: string, taskId: string, printStatus: "printing" | "printed" | "failed") {
      const response = await fetch("/api/store/print-station", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storeId, taskId, printStatus })
      });
      const body = await response.json().catch(() => ({}));
      return response.ok && body.ok === true;
    }

    async function poll() {
      if (!active || busyRef.current || document.visibilityState !== "visible" || !hasAndroidPrinterBridge()) return;
      const storeId = getStoredStoreSelection();
      const scope = scopeFor(storeId);
      let currentJob: PrintJob | undefined;
      busyRef.current = true;
      try {
        const params = new URLSearchParams();
        if (storeId) params.set("storeId", storeId);
        const response = await fetch(`/api/store/print-station${params.size ? `?${params.toString()}` : ""}`, { cache: "no-store" });
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            deny();
          }
          throw createReadError(response);
        }
        if (!active) return;
        const body = await response.json() as PrintStationResponse;
        rememberStoreBusinessHours(body.stores);
        const hasConfiguredKitchenPrinter = Boolean(
          body.printerSettings?.enabled
          && body.printerSettings.kitchenEnabled
          && (
            hasPosPrinterDestination(body.printerSettings.kitchenPrinter)
            || body.printerSettings.brandKitchenPrinters.some((item) => hasPosPrinterDestination(item.printer))
          )
        );
        printingConfigured = hasConfiguredKitchenPrinter;
        // A good queue read ends this outage, even if no ticket is waiting.
        // It cannot confirm the outcome of an earlier physical print.
        if (hiddenCheck.current === scope) hiddenCheck.current = "";
        if (readDismissals(scope).has("check")) saveDismissals(scope, new Set());
        setStatus(current => current?.scope === scope && current.kind === "check" ? null : current);
        if (!hasConfiguredKitchenPrinter) return;
        for (const job of body.jobs ?? []) {
          if (!active) return;
          const payload = createKitchenPayload(job, body.printerSettings);
          if (!payload) return;
          currentJob = job;
          const claimed = await updatePrintStatus(body.selectedStoreId, job.taskId, "printing");
          if (!claimed) continue;
          const copies = body.printerSettings.kitchenCopies;
          const report = (kind: "printing" | "printed" | "failed", copy: number) => {
            if (!active || storeId !== getStoredStoreSelection()) return;
            if (hiddenTask.current === job.taskId && kind !== "failed") return;
            setStatus({ kind, scope, taskId: job.taskId, code: job.pickupCode, copy, copies });
          };
          let result: Awaited<ReturnType<typeof printWithAndroidBridge>> = { ok: true };
          for (let copy = 1; copy <= copies; copy += 1) {
            report("printing", copy);
            result = await printWithAndroidBridge(payload);
            if (!result.ok) break;
            if (copy < copies) await waitForPrinterBuffer(3000);
          }
          await updatePrintStatus(body.selectedStoreId, job.taskId, result.ok ? "printed" : "failed");
          report(result.ok ? "printed" : "failed", copies);
          hiddenTask.current = "";
          if (result.ok) await waitForPrinterBuffer(3000);
        }
      } catch (error) {
        if (active && storeId === getStoredStoreSelection()) {
          if (currentJob) setStatus({ kind: "unknown", scope, code: currentJob.pickupCode });
          else if (hiddenCheck.current !== scope && !readDismissals(scope).has("check")) {
            setStatus({ kind: "check", scope });
          }
        }
        throw error;
      } finally {
        hiddenTask.current = "";
        busyRef.current = false;
      }
    }

    // This task includes authenticated claim, physical print and ACK. Keep its bounded
    // single-flight protocol loop without the ordinary read coordinator's abort timeout.
    const poller = createStoreFallbackPoller(poll, {
      baseIntervalMs: () => printingConfigured === false ? 5 * 60_000 : 60_000,
      maxIntervalMs: 5 * 60_000,
      respectBusinessHours: false
    });
    poller.start({ immediate: true });
    const selectedStoreId = getStoredStoreSelection();
    fetch(`/api/store/realtime-config${selectedStoreId ? `?storeId=${encodeURIComponent(selectedStoreId)}` : ""}`, { cache: "no-store", signal: configController.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then(async (config) => {
        if (!active || !config?.key || !config?.cluster || !config?.channels?.length) return;
        const { acquireSharedPusher } = await import("../../../lib/shared-pusher-client");
        if (!active) return;
        pusher = acquireSharedPusher({ key: config.key, cluster: config.cluster });
        unbindRealtime = bindStoreRealtimeChannels(pusher, {
          onUnauthorized: deny,
          channels: config.channels, events: ["order.created", "order.updated"],
          onEvent: () => { poller.runNow(); },
          onHealthChange: healthy => { if (active && healthy) poller.runNow(); }
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
      window.removeEventListener(storeSelectionEventName, clearOldStore);
      configController.abort();
      poller.stop();
      unbindRealtime?.();
      pusher?.disconnect();
    };
  }, [employeeId]);

  if (!status) return null;
  const close = language === "zh-Hans" ? "关闭厨房打印提示" : language === "zh-Hant" ? "關閉廚房列印提示" : "厨房印刷の通知を閉じる";
  return <div className={`store-print-station-status ${styles.notice}`} data-i18n-ignore>
    <span role="status" aria-live="polite">{printMessage(status, language)}</span>
    <button type="button" onClick={dismiss} aria-label={close} title={close}><X size={18} aria-hidden="true" /></button>
  </div>;
}
