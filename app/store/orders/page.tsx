"use client";

import { useReadRequest, readJson, createReadError } from "../../../components/useReadRequest";
import { useOsTranslation } from "../../os/components/OsTranslationProvider";
import { ReadStatusNotice } from "../../../components/ReadStatusNotice";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useModalHistory } from "../../../components/useModalHistory";
import { useStoreDialog } from "../components/useStoreDialog";
import { defaultStoreModuleSettings, storeOrderAlertSoundOptions, type StoreModuleSettings, type StoreOrderAlertSound } from "../../../lib/module-setting-defaults";
import { playStoreOrderAlertSound } from "../../../lib/store-order-alert-sounds";
import { getStoreOrderAlertPhase, isStoreOrderAlertAcknowledged, shouldRepeatStoreOrderAlert, type StoreOrderAlertPhase } from "../../../lib/store-order-alert-timing";
import { createStoreRefreshCoordinator, rememberStoreBusinessHours } from "../../../lib/store-polling-client";
import { bindStoreRealtimeChannels } from "../../../lib/store-realtime-refresh";
import { StoreNavTabs } from "../components/StoreNavTabs";
import { getExplicitStoreSelection, getStoredStoreSelection, setStoredStoreSelection } from "../components/store-selection";

type StoreOrder = {
  id: string;
  storeId: string;
  storeName: string;
  orderSource: string;
  pickupCode: string;
  status: string;
  paymentStatus: string;
  shortageLocked?: boolean;
  shortagePreference: "substitute_or_refund" | "refund";
  pickupDate: string;
  pickupTime: string;
  pickupTiming: string;
  paidAt: string;
  alertPhase: string;
  initialAlertAcknowledgedAt: string;
  reminderAlertAcknowledgedAt: string;
  amount: number;
  currency: string;
  drink: string;
  size: string;
  temperature: string;
  sweetness: string;
  ice: string;
  option: string;
  toppings: string;
  customerName: string;
  customerPhone: string;
  customerNote: string;
  storeTableLabel: string;
  tableSessionKey: string;
  checkoutStatus: string;
  checkoutRequestType: string;
  checkoutRequestedAt: string;
  checkoutHandledAt: string;
  orderType: string;
  productionTasks: Array<{
    id: string;
    productionArea: string;
    productionAreaLabel: string;
    status: string;
    printStatus: string;
    itemSummary: string;
    orderItemId?: string;
    pickupCode?: string;
    handedOffAt?: string;
  }>;
  createdAt: string;
  squareReceiptUrl: string;
};

type ShortageDetail = {
  shortagePreference: "substitute_or_refund" | "refund";
  items: Array<{
    id: string;
    itemName: string;
    candidates: Array<{ key: string; type: "item" | "option"; name: string; groupName: string; price: number }>;
  }>;
  actions: Array<{
    id: string;
    orderItemId: string;
    targetName: string;
    actionType: "replace" | "refund";
    replacementName: string;
    refundAmount: number;
    paymentRefundStatus: string;
  }>;
};

function isFoundr1NativeShell() {
  if (typeof window === "undefined") return false;
  const nativeWindow = window as typeof window & {
    Foundr1NativeNotifications?: unknown;
    Foundr1Printer?: unknown;
  };
  return Boolean(nativeWindow.Foundr1NativeNotifications || nativeWindow.Foundr1Printer);
}

type StoreOrderAccess = {
  role: string;
  allStores: boolean;
  canViewSalesStats: boolean;
  canCancelOrders: boolean;
  canUseAllStoreView: boolean;
  stores: Array<{ id: string; name: string; businessHours?: unknown }>;
  storeIds: string[];
};

type StoreOrdersResponse = {
  orders: StoreOrder[];
  selectedStoreId: string | null;
  access?: StoreOrderAccess;
  nextCursor?: string | null;
};

function checkOrderStore(body: StoreOrdersResponse, explicitStoreId: string | null) {
  if (explicitStoreId === null) return;
  if (body.selectedStoreId !== explicitStoreId || !body.access?.stores?.some(store => store.id === explicitStoreId)
    || !Array.isArray(body.orders) || body.orders.some(order => order.storeId !== explicitStoreId)) {
    throw createReadError(new Response(null, { status: 403 }));
  }
}

type StoreOrderStats = {
  days: number;
  summary: {
    paidOrders: number;
    completedOrders: number;
    cancelledOrders: number;
    activeOrders: number;
    grossSales: number;
    averageCompletionMinutes: number;
  };
  productRanking: Array<{ name: string; count: number; sales: number }>;
  storeBreakdown: Array<{ name: string; paidOrders: number; sales: number }>;
};

type StoreOperation = {
  minimumPickupMinutes?: number | null;
  minimumPickupResetAt?: string | null;
  defaultMinimumPickupMinutes?: number;
  brandDefaultPickupMinutes?: Array<{
    brandName: string;
    brandType: string;
    minimumPickupMinutes: number;
  }>;
  reservationsEnabled: boolean;
  acceptanceMode: "auto" | "force_open" | "force_closed";
  acceptanceModeChangedAt?: string | null;
  acceptanceModeChangedByName?: string;
  statusNote: string;
};

const receptionModeLabels: Record<StoreOperation["acceptanceMode"], string> = {
  auto: "自動受付",
  force_open: "手動受付",
  force_closed: "手動停止"
};

const statusLabels: Record<string, string> = {
  new: "新規",
  preparing: "制作中",
  ready: "受け取り可",
  completed: "完了",
  cancelled: "キャンセル",
  refund_pending: "返金処理中",
  pending_payment: "注文待ち",
  checkout_failed: "決済作成失敗",
  payment_failed: "決済失敗"
};

const paymentLabels: Record<string, string> = {
  pending: "未決済",
  paid: "決済済み",
  failed: "未決済",
  canceled: "未決済",
  refunded: "返金済み",
  partial_refunded: "一部返金済み"
};

const sourceLabels: Record<string, string> = {
  store_pos: "POS",
  nanacha_web: "Web",
  maamaa_web: "Web",
  table_qr: "テーブルQR",
  uber_eats: "Uber"
};

const checkoutRequestLabels: Record<string, string> = {
  pay_at_counter: "レジ会計待ち",
  staff_to_table: "テーブル会計依頼",
  online_payment: "オンライン決済"
};

const orderTypeLabels: Record<string, string> = {
  eat_in: "店内",
  takeout: "持ち帰り",
  delivery: "配達",
  unknown: "受取方法未判定"
};

const nextActions: Record<string, Array<{ status: string; label: string }>> = {
  new: [{ status: "preparing", label: "制作開始" }],
  preparing: [{ status: "ready", label: "受け取り可" }],
  ready: [{ status: "completed", label: "受け渡し完了" }]
};

const pendingPaymentVisibleMinutes = 30;

function shouldNotifyNewOrder(previousOrder: StoreOrder | undefined, nextOrder: StoreOrder) {
  if (!(nextOrder.paymentStatus === "paid" &&
    nextOrder.status === "new" &&
    nextOrder.orderSource !== "store_pos")) return false;
  const nextPhase = getStoreOrderAlertPhase(nextOrder);
  if (nextPhase === "scheduled_waiting" || isStoreOrderAlertAcknowledged(nextOrder, nextPhase)) return false;
  return !previousOrder ||
    previousOrder.paymentStatus !== "paid" ||
    previousOrder.status !== "new" ||
    getStoreOrderAlertPhase(previousOrder) !== nextPhase;
}

function shouldNotifyCheckoutRequest(previousOrder: StoreOrder | undefined, nextOrder: StoreOrder) {
  return nextOrder.orderSource === "table_qr" &&
    nextOrder.checkoutStatus === "requested" &&
    previousOrder?.checkoutStatus !== "requested";
}

function splitLines(value = "") {
  return String(value).split(/\n+/).map((item) => item.trim()).filter(Boolean);
}

function joinOrderDetailParts(...values: string[]) {
  return values.map((value) => value.trim()).filter(Boolean).join(" / ");
}

function getPaymentPillClass(paymentStatus: string) {
  if (["paid","partial_refunded"].includes(paymentStatus)) return "status-pill is-payment-paid";
  if (paymentStatus === "refunded") return "status-pill is-muted";
  return "status-pill is-payment-unpaid";
}

function isPaidOrder(order?: StoreOrder | null) {
  return order?.paymentStatus === "paid" || order?.paymentStatus === "partial_refunded";
}

function isPendingPaymentOrder(order: StoreOrder) {
  return order.status === "pending_payment" || (!isPaidOrder(order) && order.paymentStatus !== "refunded");
}

function isRecentPendingPaymentOrder(order: StoreOrder) {
  if (!isPendingPaymentOrder(order)) return false;
  const createdAt = new Date(order.createdAt).getTime();
  if (!Number.isFinite(createdAt)) return false;
  return Date.now() - createdAt < pendingPaymentVisibleMinutes * 60 * 1000;
}

function getProductionTaskLabel(status: string) {
  if (status === "ready") return "完成";
  if (status === "preparing") return "制作中";
  return "制作待ち";
}

function formatCheckoutRequestTime(value = "") {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

const storeOrderStatusPriority: Record<string, number> = {
  new: 0,
  preparing: 1,
  ready: 2,
  pending_payment: 3,
  completed: 4,
  cancelled: 5
};

function getStoreOrderSortTime(order: StoreOrder) {
  const pickupTime = new Date(`${order.pickupDate}T${order.pickupTime || "00:00"}`).getTime();
  if (Number.isFinite(pickupTime)) return pickupTime;
  const createdAt = new Date(order.createdAt).getTime();
  return Number.isFinite(createdAt) ? createdAt : 0;
}

function sortStoreOrders(a: StoreOrder, b: StoreOrder) {
  const priorityDiff = (storeOrderStatusPriority[a.status] ?? 9) - (storeOrderStatusPriority[b.status] ?? 9);
  if (priorityDiff !== 0) return priorityDiff;
  const pickupDiff = getStoreOrderSortTime(a) - getStoreOrderSortTime(b);
  if (pickupDiff !== 0) return pickupDiff;
  const createdAtA = new Date(a.createdAt).getTime();
  const createdAtB = new Date(b.createdAt).getTime();
  return (Number.isFinite(createdAtA) ? createdAtA : 0) - (Number.isFinite(createdAtB) ? createdAtB : 0);
}

function getPickupDisplayParts(order: Pick<StoreOrder, "pickupDate" | "pickupTime">) {
  const date = new Date(`${order.pickupDate}T${order.pickupTime || "00:00"}`);
  const dateLabel = Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", weekday: "short" }).format(date)
    : order.pickupDate || "日付未設定";
  return {
    dateLabel,
    timeLabel: order.pickupTime || "時間未設定"
  };
}

function PickupTimeChip({ order, detail = false }: { order: Pick<StoreOrder, "pickupDate" | "pickupTime">; detail?: boolean }) {
  const pickup = getPickupDisplayParts(order);
  return (
    <span className={detail ? "store-order-pickup-chip is-detail" : "store-order-pickup-chip"} aria-label={`受取予定 ${pickup.dateLabel} ${pickup.timeLabel}`}>
      <span>受取予定</span>
      <strong>{pickup.timeLabel}</strong>
      <small>{pickup.dateLabel}</small>
    </span>
  );
}

export default function StoreOrdersPage() {
  const { t } = useOsTranslation();
  const [orders, setOrders] = useState<StoreOrder[]>([]);
  const [historyOrders, setHistoryOrders] = useState<StoreOrder[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyHasNext, setHistoryHasNext] = useState<string | null>(null);
  const [historyPages, setHistoryPages] = useState<Array<string | null>>([]);
  const historyRead = useReadRequest();
  const statsRead = useReadRequest(15000, 0, true);
  const queueRead = useReadRequest(15000, 0, true);
  const realtimeStopRef = useRef<(() => void) | null>(null);
  const refreshRef = useRef<ReturnType<typeof createStoreRefreshCoordinator> | null>(null);
  const statsRefreshRef = useRef<ReturnType<typeof createStoreRefreshCoordinator> | null>(null);
  const snapshotRef = useRef<(signal: AbortSignal) => Promise<unknown>>(async () => undefined);
  const [access, setAccess] = useState<StoreOrderAccess | null>(null);
  const [explicitStoreId] = useState(getExplicitStoreSelection);
  const [selectedStoreId, setSelectedStoreId] = useState(() => explicitStoreId ?? getStoredStoreSelection());
  const canReadOperation = explicitStoreId === null || Boolean(access);
  const [stats, setStats] = useState<StoreOrderStats | null>(null);
  const [storeSettings, setStoreSettings] = useState<StoreModuleSettings>(defaultStoreModuleSettings);
  const [statsDays, setStatsDays] = useState(1);
  const [operation, setOperation] = useState<StoreOperation | null>(null);
  const [minimumPickupOffsetDraft, setMinimumPickupOffsetDraft] = useState(0);
  const [operationSaving, setOperationSaving] = useState(false);
  const [operationMessage, setOperationMessage] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("active");
  const historyMode = ["all", "completed", "pending_payment"].includes(status);
  const [selectedId, setSelectedId] = useState("");
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const orderTriggerRef = useRef<HTMLButtonElement | null>(null);
  const detailBackRef = useRef<HTMLButtonElement | null>(null);
  function closeMobileDetail() {
    setMobileDetailOpen(false);
    window.requestAnimationFrame(() => orderTriggerRef.current?.focus({ preventScroll: true }));
  }
  useModalHistory(mobileDetailOpen, closeMobileDetail, "store-order-detail");
  const detailDialogRef = useStoreDialog(mobileDetailOpen, closeMobileDetail, "(max-width: 760px)");
  const loading = !queueRead.lastSuccessAt && !queueRead.failed;
  const isRefreshing = queueRead.refreshing;
  const [lastUpdatedAt, setLastUpdatedAt] = useState("");
  const [realtimeStatus, setRealtimeStatus] = useState("connecting");
  const [newOrderIds, setNewOrderIds] = useState<string[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundReady, setSoundReady] = useState(false);
  const [cancelNotice, setCancelNotice] = useState("");
  const [checkoutHandlingId, setCheckoutHandlingId] = useState("");
  const [alertAcknowledgingId, setAlertAcknowledgingId] = useState("");
  const [shortageOrderId, setShortageOrderId] = useState("");
  const [shortageDetail, setShortageDetail] = useState<ShortageDetail | null>(null);
  const [shortageItemId, setShortageItemId] = useState("");
  const [shortageTargetKey, setShortageTargetKey] = useState("");
  const [shortageAction, setShortageAction] = useState<"replace" | "refund">("refund");
  const [shortageReplacement, setShortageReplacement] = useState("");
  const [shortageSaving, setShortageSaving] = useState(false);
  const [shortageMessage, setShortageMessage] = useState("");
  const audioContextRef = useRef<AudioContext | null>(null);
  const ordersRef = useRef<StoreOrder[]>([]);
  const repeatAlertTimersRef = useRef<number[]>([]);
  const selectedStoreIdRef = useRef("");

  useEffect(() => {
    ordersRef.current = orders;
  }, [orders]);

  useEffect(() => {
    selectedStoreIdRef.current = selectedStoreId;
  }, [selectedStoreId]);

  useEffect(() => {
    let isMounted = true;
    fetch("/api/settings?module=store", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { settings?: StoreModuleSettings } | null) => {
        if (isMounted && body?.settings) setStoreSettings(body.settings);
      })
      .catch(() => {
        // Store orders should keep working even if module settings cannot be loaded.
      });
    return () => {
      isMounted = false;
      repeatAlertTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      repeatAlertTimersRef.current = [];
    };
  }, []);

  const loadOperation = async (storeId = selectedStoreId, signal?: AbortSignal) => {
    if (!storeId) {
      setOperation(null);
      setMinimumPickupOffsetDraft(0);
      return;
    }
    const params = new URLSearchParams({ storeId });
    const response = await fetch(`/api/store/operations?${params.toString()}`, { cache: "no-store", signal });
    if (!response.ok) return;
    const body = await response.json();
    if (signal?.aborted || (explicitStoreId !== null && (body.selectedStoreId !== explicitStoreId || body.operation?.id !== explicitStoreId))) return;
    const rawOperation = body.operation as StoreOperation | null;
    const nextOperation = rawOperation ? { ...rawOperation, acceptanceMode: rawOperation.acceptanceMode || "auto" as const } : null;
    setOperation(nextOperation);
    const defaultMinutes = nextOperation?.defaultMinimumPickupMinutes ?? 15;
    const currentMinutes = nextOperation?.minimumPickupMinutes ?? defaultMinutes;
    setMinimumPickupOffsetDraft(currentMinutes - defaultMinutes);
  };

  const saveOperationSettings = async (
    patch: Partial<StoreOperation> = {},
    successMessage = "受付設定を保存しました。",
    minimumPickupResetPolicy = "manual",
  ) => {
    if (!selectedStoreId || !operation) return;
    const nextOperation = { ...operation, ...patch };
    const defaultMinutes = nextOperation.defaultMinimumPickupMinutes ?? 15;
    const minutes = Math.max(0, Math.min(240, defaultMinutes + minimumPickupOffsetDraft));
    setOperationSaving(true);
    setOperationMessage("");
    try {
      const response = await fetch("/api/store/operations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId: selectedStoreId,
          reservationsEnabled: nextOperation.reservationsEnabled,
          ...(Object.prototype.hasOwnProperty.call(patch, "acceptanceMode") ? { acceptanceMode: nextOperation.acceptanceMode } : {}),
          statusNote: nextOperation.statusNote,
          minimumPickupMinutes: minutes === defaultMinutes ? null : minutes,
          minimumPickupResetPolicy
        })
      });
      if (!response.ok) throw new Error("save failed");
      await loadOperation(selectedStoreId);
      setOperationMessage(successMessage);
    } catch {
      setOperationMessage("受付設定を保存できませんでした。");
    } finally {
      setOperationSaving(false);
    }
  };

  const changeReceptionMode = (acceptanceMode: StoreOperation["acceptanceMode"], statusNote = "") => {
    if (!operation || (operation.acceptanceMode === acceptanceMode && operation.statusNote === statusNote)) return;
    if (acceptanceMode !== "auto") {
      const modeLabel = receptionModeLabels[acceptanceMode];
      const warning = acceptanceMode === "force_open"
        ? "スタッフが打刻していない場合、シフト時間外でもWeb予約を受け付けます。臨時休業・満枠を除きます。この状態は自動では解除されません。"
        : "Web予約を直ちに停止します。この状態は自動では解除されません。";
      if (!window.confirm(t("{mode}に切り替えますか？\n\n{warning}", { mode: t(modeLabel), warning: t(warning) }))) return;
    }
    const reservationsEnabled = acceptanceMode !== "force_closed";
    void saveOperationSettings(
      { acceptanceMode, reservationsEnabled, statusNote },
      `${receptionModeLabels[acceptanceMode]}に切り替えました。`
    );
  };

  const changeMinimumPickupOffset = (delta: number) => {
    if (!operation) return;
    const defaultMinutes = operation.defaultMinimumPickupMinutes ?? 15;
    const minOffset = -defaultMinutes;
    const maxOffset = 240 - defaultMinutes;
    setMinimumPickupOffsetDraft((current) => Math.max(minOffset, Math.min(maxOffset, current + delta)));
  };

  const resetMinimumPickupDraft = () => {
    setMinimumPickupOffsetDraft(0);
  };

  const saveMinimumPickupMinutes = async (resetPolicy = "manual") => {
    await saveOperationSettings(
      {},
      minimumPickupOffsetDraft === 0 ? "最短準備時間をブランド初期値に戻しました。" : "最短準備時間を保存しました。",
      resetPolicy,
    );
  };

  const ensureAudioReady = async () => {
    const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;

    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContextClass();
    }

    if (audioContextRef.current.state === "suspended") {
      await audioContextRef.current.resume();
    }

    setSoundReady(true);
  };

  useEffect(() => {
    if (!isFoundr1NativeShell()) return;
    setSoundEnabled(true);
    void ensureAudioReady().catch(() => {
      setSoundReady(false);
    });
    // Native shells are configured to allow foreground order sounds without a manual browser gesture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const playNewOrderSound = (sound: StoreOrderAlertSound = storeSettings.orderAlerts.sound) => {
    if (!soundEnabled || !audioContextRef.current || audioContextRef.current.state !== "running") return;
    playStoreOrderAlertSound(audioContextRef.current, sound);
  };

  const isUnhandledNewOrder = (order: StoreOrder, orderIds: string[]) => {
    const phase = getStoreOrderAlertPhase(order);
    return orderIds.includes(order.id) &&
      order.paymentStatus === "paid" &&
      order.status === "new" &&
      order.orderSource !== "store_pos" &&
      !isStoreOrderAlertAcknowledged(order, phase);
  };

  const playArrivalAlert = (orderIds: string[]) => {
    playNewOrderSound();
    const timer = window.setTimeout(() => {
      const stillUnhandled = ordersRef.current.some((order) => isUnhandledNewOrder(order, orderIds));
      if (stillUnhandled) playNewOrderSound();
    }, 1600);
    repeatAlertTimersRef.current.push(timer);
  };

  const scheduleRepeatAlert = (orderIds: string[], phase: StoreOrderAlertPhase) => {
    if (!storeSettings.orderAlerts.repeatUntilHandled || !orderIds.length || !shouldRepeatStoreOrderAlert(phase)) return;
    const startedAt = Date.now();

    const queueNextAlert = () => {
      const timer = window.setTimeout(() => {
        const stillUnhandled = ordersRef.current.some((order) => isUnhandledNewOrder(order, orderIds));
        if (!stillUnhandled) return;

        const elapsed = Date.now() - startedAt;
        playNewOrderSound(elapsed >= 60000 ? "urgent_order" : storeSettings.orderAlerts.sound);
        queueNextAlert();
      }, 30000);
      repeatAlertTimersRef.current.push(timer);
    };

    queueNextAlert();
  };

  const refreshStatsSnapshot = (externalSignal: AbortSignal) => {
    if (!access?.canViewSalesStats || !selectedStoreId) return;
    const params = new URLSearchParams({ storeId: selectedStoreId, days: String(statsDays) });
    return statsRead.run(`${selectedStoreId}:${statsDays}`, signal => readJson<StoreOrderStats>(`/api/store/order-stats?${params}`, signal), setStats, externalSignal);
  };
  const refreshStats = () => statsRefreshRef.current?.refresh() ?? Promise.resolve();
  const refreshHistory = () => {
    if (!historyMode || !selectedStoreId) return;
    const params = new URLSearchParams({ storeId: selectedStoreId, view: "history", status, q: query, pageSize: "50" });
    if (historyCursor) params.set("cursor", historyCursor);
    return historyRead.run(`${selectedStoreId}:${status}:${query}:${historyCursor ?? ""}`, async signal => {
      const body = await readJson<StoreOrdersResponse>(`/api/store/orders?${params}`, signal);
      checkOrderStore(body, explicitStoreId);
      return body;
    }, body => {
      setHistoryOrders(body.orders);
      setHistoryHasNext(body.nextCursor ?? null);
    });
  };
  useEffect(() => {
    setStats(null);
    if (!access?.canViewSalesStats || !selectedStoreId) return;
    const coordinator = createStoreRefreshCoordinator(signal => Promise.resolve(refreshStatsSnapshot(signal)), {
      healthyIntervalMs: 5 * 60_000, fallbackIntervalMs: 60_000,
      onUnauthorized: () => setStats(null)
    });
    statsRefreshRef.current = coordinator;
    coordinator.setRealtimeHealthy(realtimeStatus === "connected");
    coordinator.start({ immediate: true });
    return () => {
      coordinator.stop(); statsRead.cancel();
      if (statsRefreshRef.current === coordinator) statsRefreshRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStoreId, statsDays, access?.canViewSalesStats, statsRead.run, statsRead.cancel]);

  useEffect(() => {
    setHistoryOrders([]);
    setHistoryHasNext(null);
    if (!historyMode) return;
    const timer = window.setTimeout(() => void refreshHistory(), 250);
    return () => { clearTimeout(timer); historyRead.cancel(); };
  }, [selectedStoreId, status, query, historyCursor, historyMode, historyRead.run, historyRead.cancel]);

  const refreshSnapshot = (externalSignal: AbortSignal) => {
    const requestedStoreId = selectedStoreIdRef.current;
    return queueRead.run(requestedStoreId, async signal => {
      if (explicitStoreId === "") throw createReadError(new Response(null, { status: 403 }));
      const startedAt = Date.now();
      const params = new URLSearchParams({ view: "active", pageSize: "100" });
      if (requestedStoreId) params.set("storeId", requestedStoreId);
      const body = await readJson<StoreOrdersResponse>(`/api/store/orders?${params}`, signal);
      checkOrderStore(body, explicitStoreId);
      if (body.selectedStoreId) params.set("storeId", body.selectedStoreId);
      const nextOrders: StoreOrder[] = [...(body.orders ?? [])];
      let cursor: string | null = body.nextCursor ?? null;
      const seenCursors = new Set<string>();
      while (cursor) {
        if (seenCursors.has(cursor)) throw new Error("Repeated order page");
        seenCursors.add(cursor);
        params.set("cursor", cursor);
        const page = await readJson<StoreOrdersResponse>(`/api/store/orders?${params}`, signal);
        checkOrderStore(page, explicitStoreId);
        nextOrders.push(...page.orders);
        cursor = page.nextCursor ?? null;
      }
      return { ...body, orders: nextOrders, startedAt };
    }, body => {
      const nextAccess = body.access;
      const responseStoreId = String(body.selectedStoreId || requestedStoreId || nextAccess?.stores[0]?.id || "");
      if (nextAccess) { setAccess(nextAccess); rememberStoreBusinessHours(nextAccess.stores); }
      if (responseStoreId && responseStoreId !== selectedStoreIdRef.current) {
        selectedStoreIdRef.current = responseStoreId;
        setSelectedStoreId(responseStoreId);
      }
      if (responseStoreId && explicitStoreId === null) setStoredStoreSelection(responseStoreId);
      const nextOrders = body.orders as StoreOrder[];
      setOrders((current) => {
        const currentById = new Map(current.map((order) => [order.id, order]));
        const incomingIds = nextOrders
          .filter((order: StoreOrder) => shouldNotifyNewOrder(currentById.get(order.id), order) || shouldNotifyCheckoutRequest(currentById.get(order.id), order))
          .map((order: StoreOrder) => order.id);

        if (incomingIds.length) {
          setNewOrderIds(incomingIds);
          setSelectedId((currentSelected) => currentSelected || incomingIds[0]);
          playArrivalAlert(incomingIds);
          const incomingPhase = getStoreOrderAlertPhase(nextOrders.find((order: StoreOrder) => incomingIds.includes(order.id)) ?? {});
          scheduleRepeatAlert(incomingIds, incomingPhase);
          window.setTimeout(() => setNewOrderIds([]), 10000);
        }

        return nextOrders;
      });
      setSelectedId((current) => current || nextOrders[0]?.id || "");
      setLastUpdatedAt(
        new Intl.DateTimeFormat("ja-JP", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit"
        }).format(new Date())
      );
    }, externalSignal);
  };
  snapshotRef.current = refreshSnapshot;
  const refresh = () => refreshRef.current?.refresh() ?? Promise.resolve();

  const denyOrders = (status?: number) => {
    if (status) queueRead.reportFailure(status);
    refreshRef.current?.stop();
    statsRefreshRef.current?.stop(); statsRead.cancel(); historyRead.cancel();
    setOrders([]); setHistoryOrders([]); setStats(null); setAccess(null);
    setSelectedId(""); setOperation(null); setLastUpdatedAt("");
    setRealtimeStatus("polling");
    realtimeStopRef.current?.();
  };

  useEffect(() => {
    const coordinator = createStoreRefreshCoordinator(signal => snapshotRef.current(signal), {
      healthyIntervalMs: 60_000, fallbackIntervalMs: 30_000,
      onUnauthorized: denyOrders
    });
    refreshRef.current = coordinator;
    coordinator.start({ immediate: true });
    return () => {
      coordinator.stop(); queueRead.cancel();
      if (refreshRef.current === coordinator) refreshRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStoreId]);

  useEffect(() => {
    if (!canReadOperation) return;
    const controller = new AbortController();
    void loadOperation(selectedStoreId, controller.signal).catch(() => undefined);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStoreId, canReadOperation]);

  useEffect(() => {
    if (!operationMessage) return;
    const timer = window.setTimeout(() => setOperationMessage(""), 3000);
    return () => window.clearTimeout(timer);
  }, [operationMessage]);

  useEffect(() => {
    let pusher: ReturnType<(typeof import("../../../lib/shared-pusher-client"))["acquireSharedPusher"]> | undefined;
    let unbindRealtime: (() => void) | undefined;
    let active = true;
    const configController = new AbortController();
    realtimeStopRef.current = () => { active = false; configController.abort(); unbindRealtime?.(); pusher?.disconnect(); };
    refreshRef.current?.setRealtimeHealthy(false);
    statsRefreshRef.current?.setRealtimeHealthy(false);
    if (!selectedStoreId) {
      setRealtimeStatus("polling");
      return () => { active = false; configController.abort(); };
    }
    setRealtimeStatus("connecting");
    void fetch(`/api/store/realtime-config?storeId=${encodeURIComponent(selectedStoreId)}`, { cache: "no-store", signal: configController.signal })
      .then(response => response.ok ? response.json() : null)
      .then(async config => {
        if (!active) return;
        if (!config?.key || !config?.cluster || !config?.channels?.length) { setRealtimeStatus("polling"); return; }
        const { acquireSharedPusher } = await import("../../../lib/shared-pusher-client");
        if (!active) return;
        pusher = acquireSharedPusher({ key: config.key, cluster: config.cluster });
        unbindRealtime = bindStoreRealtimeChannels(pusher, {
          onUnauthorized: denyOrders,
          channels: config.channels, events: ["order.created", "order.updated"],
          onEvent: () => { void refresh(); void refreshStats(); },
          onHealthChange: healthy => {
            if (!active) return;
            refreshRef.current?.setRealtimeHealthy(healthy);
            statsRefreshRef.current?.setRealtimeHealthy(healthy);
            setRealtimeStatus(healthy ? "connected" : "polling");
            if (healthy) { void refreshRef.current?.refresh({ force: true }); void statsRefreshRef.current?.refresh({ force: true }); }
          }
        });
      }).catch(() => { if (active) setRealtimeStatus("polling"); });
    return () => {
      active = false; configController.abort();
      realtimeStopRef.current = null;
      unbindRealtime?.(); pusher?.disconnect();
    };
  }, [selectedStoreId]);

  const visibleOrders = useMemo(() => (historyMode ? historyOrders : orders)
    .filter((order) => {
      const matchesQuery = `${order.pickupCode} ${order.drink} ${order.customerName} ${order.customerPhone}`.toLowerCase().includes(query.toLowerCase());
      if (!matchesQuery) return false;
      if (status === "all") return true;
      if (status === "pending_payment") return isPendingPaymentOrder(order);
      if (status === "active") {
        if (order.status === "pending_payment") return isRecentPendingPaymentOrder(order);
        return ["new", "preparing", "ready", "refund_pending"].includes(order.status);
      }
      return order.status === status;
    })
    .sort(sortStoreOrders), [orders, historyOrders, historyMode, query, status]);
  const checkoutRequests = useMemo(() => {
    const groups = new Map<string, {
      id: string;
      key: string;
      storeName: string;
      tableLabel: string;
      checkoutRequestType: string;
      checkoutRequestedAt: string;
      totalAmount: number;
      orderCount: number;
      pickupCodes: string[];
      itemSummary: string[];
    }>();

    for (const order of orders) {
      if (order.orderSource !== "table_qr" || order.checkoutStatus !== "requested" || order.paymentStatus === "paid" || order.status === "cancelled") continue;
      const key = order.tableSessionKey || order.id;
      const current = groups.get(key);
      const itemSummary = splitLines(order.drink).slice(0, 2);
      if (!current) {
        groups.set(key, {
          id: order.id,
          key,
          storeName: order.storeName,
          tableLabel: order.storeTableLabel || "テーブル未設定",
          checkoutRequestType: order.checkoutRequestType,
          checkoutRequestedAt: order.checkoutRequestedAt,
          totalAmount: Number(order.amount ?? 0),
          orderCount: 1,
          pickupCodes: [order.pickupCode],
          itemSummary
        });
        continue;
      }
      current.totalAmount += Number(order.amount ?? 0);
      current.orderCount += 1;
      current.pickupCodes.push(order.pickupCode);
      current.itemSummary.push(...itemSummary);
      const currentTime = new Date(current.checkoutRequestedAt).getTime();
      const orderTime = new Date(order.checkoutRequestedAt).getTime();
      if (Number.isFinite(orderTime) && (!Number.isFinite(currentTime) || orderTime > currentTime)) {
        current.id = order.id;
        current.checkoutRequestType = order.checkoutRequestType;
        current.checkoutRequestedAt = order.checkoutRequestedAt;
      }
    }

    return Array.from(groups.values()).sort((a, b) => {
      const aTime = new Date(a.checkoutRequestedAt).getTime();
      const bTime = new Date(b.checkoutRequestedAt).getTime();
      return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
    });
  }, [orders]);
  const selectedOrder = visibleOrders.find((order) => order.id === selectedId) ?? visibleOrders.find(isPaidOrder);
  const counters = {
    new: orders.filter((order) => order.status === "new").length,
    preparing: orders.filter((order) => order.status === "preparing").length,
    ready: orders.filter((order) => order.status === "ready").length
  };

  const summary = stats?.summary;

  const updateStatus = async (orderId: string, nextStatus: string) => {
    const response = await fetch("/api/store/orders", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId, status: nextStatus })
    });
    if (response.ok) {
      await refresh();
      await refreshHistory();
      return true;
    }
    return false;
  };

  const markCheckoutHandled = async (orderId: string) => {
    setCheckoutHandlingId(orderId);
    try {
      const response = await fetch("/api/store/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, checkoutAction: "mark_checkout_handled" })
      });
      if (response.ok) await refresh();
    } finally {
      setCheckoutHandlingId("");
    }
  };

  const acknowledgeOrderAlert = async (order: StoreOrder) => {
    const alertPhase = getStoreOrderAlertPhase(order);
    if (alertPhase === "scheduled_waiting" || isStoreOrderAlertAcknowledged(order, alertPhase)) return;
    const acknowledgedAt = new Date().toISOString();
    const acknowledgementPatch = alertPhase === "scheduled_reminder"
      ? { reminderAlertAcknowledgedAt: acknowledgedAt }
      : { initialAlertAcknowledgedAt: acknowledgedAt };
    setAlertAcknowledgingId(order.id);
    setOrders((current) => {
      const next = current.map((item) => item.id === order.id ? { ...item, ...acknowledgementPatch } : item);
      ordersRef.current = next;
      return next;
    });
    try {
      const response = await fetch("/api/store/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.id, checkoutAction: "acknowledge_alert", alertPhase })
      });
      if (!response.ok) {
        await refresh();
        await refreshHistory();
        return;
      }
      await refresh();
      await refreshHistory();
    } finally {
      setAlertAcknowledgingId("");
    }
  };

  const loadShortageDetail = async (orderId: string) => {
    setShortageOrderId(orderId);
    setShortageDetail(null);
    setShortageMessage("");
    const response = await fetch(`/api/store/orders/shortages?orderId=${encodeURIComponent(orderId)}`, { cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      setShortageMessage(String(body.error || "欠品対応を読み込めませんでした。"));
      return;
    }
    const detail = body as ShortageDetail;
    const firstItem = detail.items.find((item) => item.candidates.length);
    setShortageDetail(detail);
    setShortageItemId(firstItem?.id || "");
    setShortageTargetKey(firstItem?.candidates[0]?.key || "");
    setShortageAction(detail.shortagePreference === "substitute_or_refund" ? "replace" : "refund");
    setShortageReplacement("");
  };

  const submitShortage = async () => {
    if (!shortageOrderId || !shortageItemId || !shortageTargetKey) return;
    const item = shortageDetail?.items.find((entry) => entry.id === shortageItemId);
    const candidate = item?.candidates.find((entry) => entry.key === shortageTargetKey);
    if (!candidate) return;
    if (shortageAction === "replace") {
      if (!shortageReplacement.trim()) {
        setShortageMessage("同類の代替商品名を入力してください。");
        return;
      }
      const confirmed = window.confirm(t("「{item}」を「{replacement}」へ変更します。\n\n原材料・アレルゲン・宗教上の制限を含め、安全に同類と判断できることを確認しましたか？", { item: candidate.name, replacement: shortageReplacement.trim() }));
      if (!confirmed) return;
    } else if (!window.confirm(t("「{item}」を提供せず、返金処理を実行しますか？", { item: candidate.name }))) {
      return;
    }
    setShortageSaving(true);
    setShortageMessage("");
    try {
      const response = await fetch("/api/store/orders/shortages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: shortageOrderId,
          orderItemId: shortageItemId,
          targetKey: shortageTargetKey,
          actionType: shortageAction,
          replacementName: shortageReplacement.trim()
        })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setShortageMessage(String(body.error || "欠品対応を保存できませんでした。"));
        await refresh();
        return;
      }
      await loadShortageDetail(shortageOrderId);
      setShortageMessage(shortageAction === "replace"
        ? "代替内容を制作データへ反映しました。"
        : `返金処理を完了しました${Number(body.refundAmount) > 0 ? `（¥${Number(body.refundAmount).toLocaleString("ja-JP")}）` : ""}。`);
      await refresh();
      await refreshHistory();
    } finally {
      setShortageSaving(false);
    }
  };

  const cancelOrder = async (order: StoreOrder) => {
    if (order.orderSource === "maamaa_web" && isPaidOrder(order)) {
      if (!window.confirm(`${order.pickupCode} をキャンセルし、残額 ¥${Number(order.amount).toLocaleString("ja-JP")} を返金しますか？`)) return;
      setCancelNotice("");
      const ok = await updateStatus(order.id, "cancelled").catch(() => false);
      if (!ok) await refresh();
      setCancelNotice(ok ? `${order.pickupCode} 返金済み` : "キャンセル・返金結果を決済管理画面で確認してください。");
      return;
    }
    if (order.paymentStatus === "paid") {
      const confirmed = window.confirm([
        "この注文は決済済みです。",
        "",
        "ここでキャンセルしても、決済サービス側の返金は自動実行されません。",
        "KOMOJU / Square などの決済管理画面で返金処理を確認してください。",
        "",
        "会員ポイントは返金または正式な返金連動後に取り消されます。",
        "",
        "注文をキャンセルしますか？"
      ].map(line => t(line)).join("\n"));
      if (!confirmed) return;
    }
    const ok = await updateStatus(order.id, "cancelled");
    if (ok && order.paymentStatus === "paid") {
      setCancelNotice(`${order.pickupCode} をキャンセルしました。決済済み注文のため、決済サービス側で返金処理を確認してください。`);
    }
  };

  return (
    <main className={`store-workbench-shell store-orders-page${mobileDetailOpen ? " is-detail-open" : ""}`}>
      <header className="store-workbench-topbar">
        <a className="brand-block" href="/store" aria-label="Foundr1 店舗">
          <div className="brand-mark">F1</div>
          <div>
            <p className="eyebrow">Foundr1 STORE</p>
            <h1>注文管理</h1>
          </div>
        </a>
        <StoreNavTabs active="orders" urlStoreContext={explicitStoreId === null ? undefined : {
          selectedStoreId: explicitStoreId, access: access ?? undefined
        }} />
      </header>

      <section className="store-orders-layout">
        <aside className="panel store-orders-list">
          <div className="store-orders-toolbar">
            <h2>注文ワーク台</h2>
            <button type="button" className="secondary-button" onClick={() => { void refresh(); void refreshStats(); void refreshHistory(); }}>
              {isRefreshing ? "更新中..." : "更新"}
            </button>
          </div>
          <div className="store-orders-controls">
            <input
              aria-label="注文を検索"
              placeholder="番号・商品・お客様"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setHistoryCursor(null); setHistoryPages([]); setHistoryHasNext(null); }}
            />
            <select value={status} onChange={(event) => { setStatus(event.target.value); setHistoryCursor(null); setHistoryPages([]); setHistoryHasNext(null); }} aria-label="表示状態">
              <option value="active">対応中</option>
              <option value="pending_payment">未決済</option>
              <option value="new">新規</option>
              <option value="preparing">制作中</option>
              <option value="ready">受け取り可</option>
              <option value="completed">完了</option>
              <option value="all">すべて</option>
            </select>
          </div>
          {access?.canViewSalesStats ? (
            <details className="store-orders-secondary store-orders-performance-disclosure">
              <summary>実績・商品ランキング</summary>
              <div className="store-stats-heading">
                <h2>実績</h2>
                <select value={statsDays} onChange={(event) => setStatsDays(Number(event.target.value))} aria-label="集計期間">
                  <option value={1}>今日</option>
                  <option value={7}>7日</option>
                  <option value={31}>31日</option>
                </select>
              </div>
              <ReadStatusNotice state={statsRead} onRetry={() => void refreshStats()} />
              <section className="store-order-performance" aria-label="注文実績">
                <article>
                  <span>売上</span>
                  <strong>{summary ? `¥${Number(summary.grossSales ?? 0).toLocaleString("ja-JP")}` : "—"}</strong>
                </article>
                <article>
                  <span>支払済み</span>
                  <strong>{summary ? summary.paidOrders ?? 0 : "—"}</strong>
                </article>
                <article>
                  <span>完了</span>
                  <strong>{summary ? summary.completedOrders ?? 0 : "—"}</strong>
                </article>
                <article>
                  <span>平均完了</span>
                  <strong>{summary?.averageCompletionMinutes ? `${summary.averageCompletionMinutes}分` : "—"}</strong>
                </article>
              </section>
              {stats?.productRanking?.length ? (
                <section className="store-product-ranking" aria-label="商品ランキング">
                  <h3>商品ランキング</h3>
                  {stats.productRanking.slice(0, 4).map((item) => (
                    <div key={item.name}>
                      <span>{item.name}</span>
                      <strong>{item.count}件</strong>
                    </div>
                  ))}
                </section>
              ) : null}
            </details>
          ) : null}
          <section className="store-order-stats" aria-label="注文数">
            <article>
              <span>新規</span>
              <strong>{counters.new}</strong>
            </article>
            <article>
              <span>制作中</span>
              <strong>{counters.preparing}</strong>
            </article>
            <article>
              <span>受け取り可</span>
              <strong>{counters.ready}</strong>
            </article>
          </section>
          {checkoutRequests.length ? (
            <section className="store-checkout-requests" aria-label="テーブル会計リクエスト">
              <div className="store-checkout-requests-head">
                <div>
                  <span>テーブル会計</span>
                  <strong>{checkoutRequests.length}件</strong>
                </div>
                <small>客席からの会計リクエスト</small>
              </div>
              {checkoutRequests.map((request) => (
                <article key={request.key} className={request.checkoutRequestType === "staff_to_table" ? "is-staff" : ""}>
                  <div>
                    <span>{checkoutRequestLabels[request.checkoutRequestType] ?? request.checkoutRequestType}</span>
                    <strong>{request.tableLabel}</strong>
                    <small>
                      {formatCheckoutRequestTime(request.checkoutRequestedAt)}
                      {request.orderCount > 1 ? ` / 追加注文 ${request.orderCount}件` : ""}
                    </small>
                    <p>{request.itemSummary.slice(0, 3).join(" / ")}</p>
                  </div>
                  <div className="store-checkout-request-side">
                    <strong>¥{request.totalAmount.toLocaleString("ja-JP")}</strong>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={checkoutHandlingId === request.id}
                      onClick={() => void markCheckoutHandled(request.id)}
                    >
                      {checkoutHandlingId === request.id ? "処理中..." : "対応済み"}
                    </button>
                  </div>
                </article>
              ))}
            </section>
          ) : null}
          {access?.stores.length ? (
            <details className="store-orders-secondary" id="reception-settings">
              <summary>受付設定 · <span>{operation?.acceptanceMode === "force_closed" ? "受付停止" : operation?.acceptanceMode === "force_open" ? "受付中" : "自動"}</span></summary>
            <section className="store-pickup-setting" aria-label="最短受け取り準備時間">
              <div>
                <span>受付設定</span>
                <small>受付状態と最短準備時間</small>
              </div>
              {operation ? (
                <>
                  <div className="store-reception-buttons" aria-label="受付状態">
                    <button
                      className={operation.acceptanceMode === "auto" ? "store-reception-button is-on" : "store-reception-button"}
                      type="button"
                      disabled={operationSaving}
                      onClick={() => changeReceptionMode("auto")}
                    >
                      自動受付
                    </button>
                    <button
                      className={operation.acceptanceMode === "force_open" ? "store-reception-button is-manual" : "store-reception-button"}
                      type="button"
                      disabled={operationSaving}
                      onClick={() => changeReceptionMode("force_open", "手動受付中")}
                    >
                      手動受付
                    </button>
                    <button
                      className={operation.acceptanceMode === "force_closed" && operation.statusNote !== "本日休業" ? "store-reception-button is-off" : "store-reception-button"}
                      type="button"
                      disabled={operationSaving}
                      onClick={() => changeReceptionMode("force_closed", "手動停止中")}
                    >
                      手動停止
                    </button>
                    <button
                      className={operation.acceptanceMode === "force_closed" && operation.statusNote === "本日休業" ? "store-reception-button is-off" : "store-reception-button"}
                      type="button"
                      disabled={operationSaving}
                      onClick={() => changeReceptionMode("force_closed", "本日休業")}
                    >
                      本日休業
                    </button>
                  </div>
                  {operation.acceptanceMode !== "auto" ? (
                    <div className={`store-reception-manual-banner is-${operation.acceptanceMode}`}>
                      <strong>{receptionModeLabels[operation.acceptanceMode]}中</strong>
                      <span>自動では解除されません。{operation.acceptanceModeChangedByName ? ` ${operation.acceptanceModeChangedByName}が変更しました。` : ""}</span>
                      {operation.acceptanceModeChangedAt ? <small>{new Date(operation.acceptanceModeChangedAt).toLocaleString("ja-JP")}</small> : null}
                      <button type="button" disabled={operationSaving} onClick={() => changeReceptionMode("auto")}>自動受付に戻す</button>
                    </div>
                  ) : null}
                  <div className="store-pickup-stepper">
                    <span>
                      初期値 {operation.defaultMinimumPickupMinutes ?? 15}分
                      {operation.brandDefaultPickupMinutes && operation.brandDefaultPickupMinutes.length > 1
                        ? ` / ${operation.brandDefaultPickupMinutes.map((brand) => `${brand.brandName} ${brand.minimumPickupMinutes}分`).join("・")}`
                        : ""}
                    </span>
                    <div className="store-pickup-stepper-controls">
                      <button type="button" disabled={operationSaving} onClick={() => changeMinimumPickupOffset(-5)} aria-label="最短準備時間を5分短くする">
                        -5
                      </button>
                      <strong>
                        {minimumPickupOffsetDraft === 0 ? "初期値" : `初期値 ${minimumPickupOffsetDraft > 0 ? "+" : ""}${minimumPickupOffsetDraft}分`}
                      </strong>
                      <button type="button" disabled={operationSaving} onClick={() => changeMinimumPickupOffset(5)} aria-label="最短準備時間を5分長くする">
                        +5
                      </button>
                    </div>
                    <small>現在 {(operation.defaultMinimumPickupMinutes ?? 15) + minimumPickupOffsetDraft}分後から受付</small>
                    {operation.minimumPickupResetAt ? <small>営業日終了で初期値に戻ります</small> : null}
                  </div>
                  <button className="secondary-button" type="button" disabled={operationSaving || minimumPickupOffsetDraft === 0} onClick={resetMinimumPickupDraft}>
                    初期値に戻す
                  </button>
                  <button className="secondary-button" type="button" disabled={operationSaving} onClick={() => void saveMinimumPickupMinutes("business_day_end")}>
                    営業日終了で戻す
                  </button>
                  <button className="secondary-button" type="button" disabled={operationSaving} onClick={() => void saveMinimumPickupMinutes()}>
                    {operationSaving ? "保存中..." : "保存"}
                  </button>
                </>
              ) : (
                <p>店舗設定を読み込み中です。</p>
              )}
              {operationMessage ? <p>{operationMessage}</p> : null}
            </section>
            </details>
          ) : null}
          <details className="store-orders-secondary">
            <summary>通知音 · <span>{soundEnabled ? "ON" : "OFF"}</span></summary>
          <div className="store-orders-sound-row">
            <button
              type="button"
              className="secondary-button"
              onClick={async () => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                if (next) await ensureAudioReady();
              }}
            >
              {soundEnabled ? "通知音 ON" : "通知音 OFF"}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={!soundEnabled}
              onClick={async () => {
                await ensureAudioReady();
                playNewOrderSound();
              }}
            >
              再生
            </button>
            <span>
              {soundEnabled && soundReady ? t("{sound}で通知します", { sound: t(storeOrderAlertSoundOptions.find((option) => option.value === storeSettings.orderAlerts.sound)?.label ?? "通知音") }) : "通知音を有効にできます"}
              {storeSettings.orderAlerts.repeatUntilHandled ? " / 未対応は30秒ごとに再通知" : " / 新規注文時に2回通知"}
            </span>
          </div>
          </details>
          <p className="store-orders-live-note">
            {realtimeStatus === "connected" ? "リアルタイム接続中" : "自動更新中"}
            {lastUpdatedAt ? ` · ${lastUpdatedAt}` : ""}
          </p>
          {loading ? <p className="muted-text">読み込み中...</p> : null}
          <ReadStatusNotice state={queueRead} onRetry={() => void refresh()} />
          {cancelNotice ? <p className="store-order-payment-note">{cancelNotice}</p> : null}
          {historyMode ? <ReadStatusNotice state={historyRead} onRetry={() => void refreshHistory()} /> : null}
          <div className="store-order-cards">
            {visibleOrders.map((order) => (
              <button
                type="button"
                className={[
                  "store-order-card",
                  !isPaidOrder(order) ? "is-payment-pending" : "",
                  order.checkoutStatus === "requested" ? "is-checkout-requested" : "",
                  selectedOrder?.id === order.id ? "is-active" : "",
                  newOrderIds.includes(order.id) ? "is-new" : ""
                ].filter(Boolean).join(" ")}
                key={order.id}
                onClick={(event) => {
                  setSelectedId(order.id);
                  if (window.matchMedia("(max-width: 760px)").matches) {
                    orderTriggerRef.current = event.currentTarget;
                    setMobileDetailOpen(true);
                  }
                }}
              >
                <PickupTimeChip order={order} />
                {!isPaidOrder(order) ? (
                  <span className="store-order-payment-badge">
                    {order.checkoutStatus === "requested" ? (checkoutRequestLabels[order.checkoutRequestType] ?? "会計依頼") : "決済待ち"}
                    <small>{order.checkoutStatus === "requested" ? (order.storeTableLabel || "テーブル") : "30分後に対応中から非表示"}</small>
                  </span>
                ) : null}
                <span className="store-order-code">{order.pickupCode}</span>
                <strong>{splitLines(order.drink).join(" / ")}</strong>
                <span className="store-order-customer">
                  {(sourceLabels[order.orderSource] ?? order.orderSource) || "注文"} / {(orderTypeLabels[order.orderType] ?? order.orderType) || "受け取り"}
                </span>
                <span className="store-order-customer">
                  {order.customerName || "名前未入力"}{order.customerPhone ? ` / ${order.customerPhone}` : ""}
                </span>
                {order.productionTasks?.length ? (
                  <span className="store-order-task-summary">
                    {order.productionTasks.map((task) => `${task.productionAreaLabel}:${getProductionTaskLabel(task.status)}`).join(" / ")}
                  </span>
                ) : null}
                <small>{statusLabels[order.status] ?? order.status}</small>
              </button>
            ))}
            {!visibleOrders.length && !loading ? <p className="muted-text">表示する注文はありません。</p> : null}
          </div>
          {historyMode ? <nav className="store-history-pagination" aria-label="履歴ページ">
            <button className="secondary-button" type="button" disabled={!historyPages.length || historyRead.refreshing} onClick={() => { setHistoryCursor(historyPages.at(-1) ?? null); setHistoryPages(pages => pages.slice(0, -1)); }}>前のページ</button>
            <span>{historyPages.length + 1}{historyRead.refreshing ? " · 更新中..." : ""}</span>
            <button className="secondary-button" type="button" disabled={!historyHasNext || historyRead.refreshing} onClick={() => { setHistoryPages(pages => [...pages, historyCursor]); setHistoryCursor(historyHasNext); }}>次のページ</button>
          </nav> : null}
        </aside>

        <section ref={detailDialogRef} className="panel store-order-detail" role={mobileDetailOpen ? "dialog" : undefined} aria-modal={mobileDetailOpen || undefined} aria-label="注文詳細">
          <button ref={detailBackRef} className="secondary-button store-order-detail-back" type="button" onClick={closeMobileDetail}>
            <ArrowLeft size={18} />注文一覧へ戻る
          </button>
          {selectedOrder ? (
            <>
              <div className="store-order-detail-head">
                <div>
                  <p className="eyebrow">{selectedOrder.storeName}</p>
                  <h2>{selectedOrder.pickupCode}</h2>
                  <p>{(sourceLabels[selectedOrder.orderSource] ?? selectedOrder.orderSource) || "注文"} / {(orderTypeLabels[selectedOrder.orderType] ?? selectedOrder.orderType) || "受け取り"}</p>
                </div>
                <div className="store-order-status-stack">
                  <PickupTimeChip order={selectedOrder} detail />
                  <span className="status-pill is-active">{statusLabels[selectedOrder.status] ?? selectedOrder.status}</span>
                  <span className={getPaymentPillClass(selectedOrder.paymentStatus)}>
                    {paymentLabels[selectedOrder.paymentStatus] ?? (selectedOrder.paymentStatus === "paid" ? "決済済み" : "未決済")}
                  </span>
                </div>
              </div>

              <div className="store-order-lines">
                {splitLines(selectedOrder.size).length > 1 ? (
                  splitLines(selectedOrder.size).map((line) => <p key={line}>{line}</p>)
                ) : (
                  <>
                    <h3>{selectedOrder.drink}</h3>
                    {joinOrderDetailParts(selectedOrder.size, selectedOrder.temperature, selectedOrder.sweetness, selectedOrder.ice) ? (
                      <p>{joinOrderDetailParts(selectedOrder.size, selectedOrder.temperature, selectedOrder.sweetness, selectedOrder.ice)}</p>
                    ) : null}
                    {joinOrderDetailParts(selectedOrder.option, selectedOrder.toppings) ? (
                      <p>{joinOrderDetailParts(selectedOrder.option, selectedOrder.toppings)}</p>
                    ) : null}
                  </>
                )}
              </div>

              <div className="store-order-customer-panel">
                <div>
                  <span>お客様</span>
                  <strong>{selectedOrder.customerName || "名前未入力"}</strong>
                </div>
                <div>
                  <span>電話番号</span>
                  {selectedOrder.customerPhone ? <a href={`tel:${selectedOrder.customerPhone}`}>{selectedOrder.customerPhone}</a> : <strong>未入力</strong>}
                </div>
                {selectedOrder.customerNote ? (
                  <div className="is-wide">
                    <span>メモ</span>
                    <p>{selectedOrder.customerNote}</p>
                  </div>
                ) : null}
              </div>

              <div className="store-order-total">
                <span>合計</span>
                <strong>¥{Number(selectedOrder.amount).toLocaleString("ja-JP")}</strong>
              </div>

              {!selectedOrder.shortageLocked && selectedOrder.orderSource.endsWith("_web") && ["paid", "partial_refunded"].includes(selectedOrder.paymentStatus) && ["new", "preparing"].includes(selectedOrder.status) ? (
                <section className="store-order-shortage-panel" aria-label="欠品対応">
                  <div className="store-order-shortage-head">
                    <div>
                      <span>欠品時のお客様指定</span>
                      <strong>{selectedOrder.shortagePreference === "substitute_or_refund" ? "同類・同等以上へ代替（適切な代替がなければ返金）" : "欠品分を返金"}</strong>
                    </div>
                    <button type="button" className="secondary-button" onClick={() => void loadShortageDetail(selectedOrder.id)}>
                      欠品対応
                    </button>
                  </div>
                  {shortageOrderId === selectedOrder.id ? (
                    <div className="store-order-shortage-form">
                      {shortageDetail ? (
                        <>
                          <label>
                            対象の商品
                            <select
                              value={shortageItemId}
                              onChange={(event) => {
                                const nextItemId = event.target.value;
                                const nextItem = shortageDetail.items.find((item) => item.id === nextItemId);
                                setShortageItemId(nextItemId);
                                setShortageTargetKey(nextItem?.candidates[0]?.key || "");
                              }}
                            >
                              {shortageDetail.items.filter((item) => item.candidates.length).map((item, index) => <option key={item.id} value={item.id}>{index + 1}. {item.itemName}</option>)}
                            </select>
                          </label>
                          <label>
                            欠品した商品・オプション
                            <select value={shortageTargetKey} onChange={(event) => setShortageTargetKey(event.target.value)}>
                              {(shortageDetail.items.find((item) => item.id === shortageItemId)?.candidates ?? []).map((candidate) => (
                                <option key={candidate.key} value={candidate.key}>
                                  {candidate.groupName} / {candidate.name}{candidate.price > 0 ? `（¥${candidate.price.toLocaleString("ja-JP")}）` : ""}
                                </option>
                              ))}
                            </select>
                          </label>
                          <div className="store-order-shortage-actions-choice">
                            {shortageDetail.shortagePreference === "substitute_or_refund" ? (
                              <label><input type="radio" checked={shortageAction === "replace"} onChange={() => setShortageAction("replace")} /> 同類・同等以上へ代替</label>
                            ) : null}
                            <label><input type="radio" checked={shortageAction === "refund"} onChange={() => setShortageAction("refund")} /> 提供せず返金</label>
                          </div>
                          {shortageAction === "replace" ? (
                            <label>
                              代替する商品名
                              <input value={shortageReplacement} onChange={(event) => setShortageReplacement(event.target.value)} placeholder="例: 牛肉（上位部位）" />
                              <small>牛肉→羊肉のような異種置換は行わず、原材料・アレルゲンを確認してください。</small>
                            </label>
                          ) : null}
                          {!shortageDetail.items.some((item) => item.candidates.length) ? <p>未対応の欠品候補はありません。</p> : null}
                          <button type="button" className="primary-button" disabled={shortageSaving || !shortageTargetKey} onClick={() => void submitShortage()}>
                            {shortageSaving ? "処理中..." : shortageAction === "replace" ? "代替を確定" : "返金を実行"}
                          </button>
                          {shortageDetail.actions.length ? (
                            <div className="store-order-shortage-history">
                              <span>対応履歴</span>
                              {shortageDetail.actions.map((action) => (
                                <p key={action.id}>{action.targetName}：{action.actionType === "replace" ? `${action.replacementName}へ代替` : `返金 ¥${action.refundAmount.toLocaleString("ja-JP")}`}</p>
                              ))}
                            </div>
                          ) : null}
                        </>
                      ) : <p>読み込み中...</p>}
                      {shortageMessage ? <p className="store-order-payment-note">{shortageMessage}</p> : null}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {!isPaidOrder(selectedOrder) ? (
                <p className="store-order-payment-note">
                  {selectedOrder.orderSource === "table_qr"
                    ? "テーブル注文は会計前でも店内対応できます。会計後にPOS側で支払い完了を記録してください。"
                    : "決済完了前の注文です。内容確認のみ可能で、制作タスクには反映しません。"}
                </p>
              ) : null}

              {selectedOrder.checkoutStatus === "requested" ? (
                <div className="store-order-checkout-panel">
                  <div>
                    <span>{checkoutRequestLabels[selectedOrder.checkoutRequestType] ?? selectedOrder.checkoutRequestType}</span>
                    <strong>{selectedOrder.storeTableLabel || "テーブル未設定"}</strong>
                    <small>{formatCheckoutRequestTime(selectedOrder.checkoutRequestedAt)} に依頼</small>
                  </div>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={checkoutHandlingId === selectedOrder.id}
                    onClick={() => void markCheckoutHandled(selectedOrder.id)}
                  >
                    {checkoutHandlingId === selectedOrder.id ? "処理中..." : "会計対応済み"}
                  </button>
                </div>
              ) : null}

              {isPaidOrder(selectedOrder) && selectedOrder.productionTasks?.length ? (
                <div className="store-order-production-panel">
                  <span>制作タスク</span>
                  {selectedOrder.productionTasks.map((task) => (
                    <div key={task.id}>
                      <strong>{task.pickupCode ? <span>#{task.pickupCode} </span> : null}{task.productionAreaLabel}</strong>
                      <small>{task.handedOffAt ? "お渡し済み" : getProductionTaskLabel(task.status)}</small>
                      <p>{task.itemSummary}</p>
                    </div>
                  ))}
                </div>
              ) : null}

              {selectedOrder.shortageLocked ? (
                <p role="alert">欠品対応中です。処理が終わらない場合は再返金せず、KOMOJUで返金結果を確認してください。</p>
              ) : selectedOrder.status === "refund_pending" ? (
                <p role="alert">返金確認待ちです。調理せず、KOMOJUで返金結果を確認してください。</p>
              ) : isPaidOrder(selectedOrder) ? (
                <div className="store-order-actions">
                  {selectedOrder.status === "new" &&
                  selectedOrder.orderSource !== "store_pos" &&
                  getStoreOrderAlertPhase(selectedOrder) !== "scheduled_waiting" ? (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={alertAcknowledgingId === selectedOrder.id || isStoreOrderAlertAcknowledged(selectedOrder)}
                      onClick={() => void acknowledgeOrderAlert(selectedOrder)}
                    >
                      {isStoreOrderAlertAcknowledged(selectedOrder)
                        ? "確認済み"
                        : alertAcknowledgingId === selectedOrder.id ? "確認中..." : "確認して消音"}
                    </button>
                  ) : null}
                  {selectedOrder.orderSource === "store_pos" && selectedOrder.productionTasks.some(task => Boolean(task.orderItemId)) ? (
                    <a className="primary-button" href="/store/display/kitchen">料理ごとの受け渡しを確認</a>
                  ) : (nextActions[selectedOrder.status] ?? []).map((action) => (
                    <button type="button" className="primary-button" key={action.status} onClick={() => updateStatus(selectedOrder.id, action.status)}>
                      {action.label}
                    </button>
                  ))}
                  {access?.canCancelOrders && selectedOrder.status !== "completed" && selectedOrder.status !== "cancelled" ? (
                    <button type="button" className="secondary-button" onClick={() => void cancelOrder(selectedOrder)}>キャンセル</button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : (
            <p className="muted-text">左側の注文を選択してください。</p>
          )}
        </section>
      </section>
    </main>
  );
}
