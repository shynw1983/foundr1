"use client";

import {
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Coffee,
  Download,
  FileText,
  Home,
  LogIn,
  LogOut,
  RefreshCw,
  Send,
  UserRound,
  WalletCards
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createAvailabilityDrafts } from "../../../lib/staff-shift-availability";
import { formatDuration, formatJstDateTime, formatJstTime, getJstMonthLabel } from "../../../lib/timecard";
import { UserBadge } from "../../os/components/UserBadge";
import { FarewellDialog, type TimecardFarewell } from "../../../components/timecard/FarewellDialog";

type StaffView = "home" | "timecard" | "shifts" | "requests" | "payroll" | "documents";

type StoreOption = {
  id: string;
  name: string;
  attendanceLocationEnabled?: boolean;
  attendanceRadiusMeters?: number;
  attendanceAccuracyThresholdMeters?: number;
};

type Employee = {
  id: string;
  name: string;
  role: string;
  storeIds: string[];
};

type LatestPunch = {
  employeeId: string;
  punchType: string;
  punchedAt: string;
} | null;

type DailySummary = {
  key: string;
  employeeId: string;
  employeeName: string;
  workDate: string;
  storeName: string;
  clockIn: string | null;
  clockOut: string | null;
  breakMinutes: number;
  workMinutes: number;
  alerts: string[];
};

type ShiftEntry = {
  id: string;
  workDate: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  employeeName: string;
};

type TimecardPayload = {
  month: string;
  currentEmployeeId: string;
  currentEmployeeRole: string;
  stores: StoreOption[];
  selectedStoreId: string;
  latestPunch: LatestPunch;
  latestPunches: LatestPunch[];
  employees: Employee[];
  dailySummaries: DailySummary[];
};

type ShiftRequestItem = {
  id: string;
  requestType: "availability" | "day_off" | "swap";
  status: "open" | "approved" | "rejected";
  workDate: string | null;
  title: string;
  note: string | null;
  employeeId?: string;
  employeeName?: string;
  windows?: Array<{ workDate: string; availableStart: string | null; availableEnd: string | null; preference: string; note: string | null }>;
  candidates?: Array<{ employeeId: string; employeeName: string; status: string }>;
};

type ShiftRequestPayload = {
  selectedStoreId?: string;
  requests?: ShiftRequestItem[];
  myShifts?: ShiftEntry[];
  nextShift?: ShiftEntry | null;
  schedulingPeriod?: {
    label: string;
    startDate: string;
    endDate: string;
  };
  myShiftsPeriod?: {
    label: string;
    startDate: string;
    endDate: string;
  };
  submissionPeriod?: {
    label: string;
    startDate: string;
    endDate: string;
    deadlineAt: string;
  };
  submissionDates?: string[];
  submissionDefaults?: Array<{ workDate: string; availableStart: string; availableEnd: string }>;
};

type AvailabilityDayDraft = ReturnType<typeof createAvailabilityDrafts>[number];

type PayrollItem = {
  id: string;
  storeName: string;
  payrollMonth: string;
  periodStart: string;
  periodEnd: string;
  confirmedAt: string;
  row: {
    workDays: number;
    workMinutes: number;
    breakMinutes: number;
    nightMinutes: number;
    basePay: number;
    overtimePay: number;
    nightPremiumPay: number;
    commuteAllowance: number;
    socialInsurance: number;
    employmentInsurance: number;
    incomeTax: number;
    residentTax: number;
    totalPay: number;
    alerts: string[];
  };
};

type PrivacyConsentRecord = {
  consentId: string;
  companyLegalName: string;
  version: string;
  title: string;
  body: string;
  effectiveDate: string;
  agreedAt: string;
  storeNames: string[];
};

type LocationState = {
  status: "idle" | "locating" | "ready" | "error";
  message: string;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
};

declare global {
  interface Window {
    Foundr1Calendar?: {
      isAvailable?: () => boolean;
      addEvent?: (payloadJson: string) => string;
    };
  }
}

const staffStoreSelectionKey = "foundr1-staff:selected-store";

const punchActions = [
  { type: "clock_in", label: "出勤", icon: LogIn },
  { type: "break_start", label: "休憩開始", icon: Coffee },
  { type: "break_end", label: "休憩終了", icon: Coffee },
  { type: "clock_out", label: "退勤", icon: LogOut }
];

const navItems = [
  { view: "home", label: "ホーム", href: "/staff", icon: Home },
  { view: "timecard", label: "打刻", href: "/staff/timecard", icon: Clock3 },
  { view: "shifts", label: "シフト", href: "/staff/shifts", icon: CalendarDays },
  { view: "requests", label: "希望", href: "/staff/shift-requests", icon: Send },
  { view: "payroll", label: "給与", href: "/staff/payroll", icon: WalletCards }
] satisfies Array<{ view: StaffView; label: string; href: string; icon: LucideIcon }>;

function getPunchState(latestPunch: LatestPunch) {
  if (!latestPunch || latestPunch.punchType === "clock_out") return "off";
  if (latestPunch.punchType === "break_start") return "break";
  return "working";
}

function canUsePunch(type: string, state: string) {
  if (type === "clock_in") return state === "off";
  if (type === "break_start") return state === "working";
  if (type === "break_end") return state === "break";
  if (type === "clock_out") return state === "working";
  return false;
}

function formatMoney(amount: number) {
  return new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 }).format(amount);
}

function formatDate(value: string | null | undefined) {
  if (!value) return "--";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "2-digit",
    day: "2-digit",
    weekday: "short"
  }).format(new Date(`${value}T00:00:00+09:00`));
}

function addDateDays(value: string, amount: number) {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + amount));
  return date.toISOString().slice(0, 10);
}

function addMonths(value: string, amount: number) {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return getJstMonthLabel();
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + amount, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatMonthHeading(value: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  return match ? `${match[1]}年 ${match[2]}月` : value;
}

function isEarlyMorningShiftStart(value: string | null | undefined) {
  return Boolean(value && value < "06:00");
}

function getShiftDisplayParts(shift: ShiftEntry) {
  const start = shift.scheduledStart ?? "--:--";
  const end = shift.scheduledEnd ?? "--:--";
  const actualStartDate = shift.scheduledStart && isEarlyMorningShiftStart(shift.scheduledStart)
    ? addDateDays(shift.workDate, 1)
    : shift.workDate;
  const actualEndDate = shift.scheduledStart && shift.scheduledEnd && shift.scheduledEnd <= shift.scheduledStart
    ? addDateDays(actualStartDate, 1)
    : actualStartDate;
  const timeLabel = actualEndDate === actualStartDate
    ? `${start}-${end}`
    : `${start}-${formatDate(actualEndDate)} ${end}`;
  const businessDateLabel = actualStartDate !== shift.workDate ? `営業日 ${formatDate(shift.workDate)}` : "";
  return {
    actualStartDate,
    actualEndDate,
    dateLabel: formatDate(actualStartDate),
    timeLabel,
    businessDateLabel,
    compactLabel: businessDateLabel ? `${formatDate(actualStartDate)} ${timeLabel}（${businessDateLabel}）` : `${formatDate(actualStartDate)} ${timeLabel}`
  };
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return "未記録";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未記録";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}


function getRequestTypeLabel(type: string) {
  if (type === "availability") return "希望シフト";
  if (type === "day_off") return "休み希望";
  if (type === "swap") return "交代募集";
  return type;
}

function getStatusLabel(status: string) {
  if (status === "approved") return "承認済み";
  if (status === "rejected") return "差戻し";
  return "確認待ち";
}

function readStoredStoreId() {
  if (typeof window === "undefined") return "";
  try { return window.localStorage.getItem(staffStoreSelectionKey) ?? ""; } catch { return ""; }
}

export function StaffPortalClient({ view }: { view: StaffView }) {
  const [timecard, setTimecard] = useState<TimecardPayload | null>(null);
  const selectedStoreId = timecard?.selectedStoreId ?? "";
  const [readError, setReadError] = useState("");
  const [shiftError, setShiftError] = useState("");
  const [punchUnconfirmed, setPunchUnconfirmed] = useState(false);
  const timecardRead = useRef<AbortController | null>(null);
  const shiftRead = useRef<AbortController | null>(null);
  const activeStore = useRef("");
  const [shiftMonth, setShiftMonth] = useState(getJstMonthLabel());
  const [shiftPayload, setShiftPayload] = useState<ShiftRequestPayload | null>(null);
  const [isShiftLoading, setIsShiftLoading] = useState(false);
  const [availabilityDrafts, setAvailabilityDrafts] = useState<AvailabilityDayDraft[]>([]);
  const [payrolls, setPayrolls] = useState<PayrollItem[]>([]);
  const [documents, setDocuments] = useState<PrivacyConsentRecord[]>([]);
  const [location, setLocation] = useState<LocationState>({
    status: "idle",
    message: "出勤・退勤は位置情報を取得して打刻します。",
    latitude: null,
    longitude: null,
    accuracyMeters: null
  });
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [shiftMessage, setShiftMessage] = useState("");
  const [isPunching, setIsPunching] = useState("");
  const [farewell, setFarewell] = useState<TimecardFarewell | null>(null);
  const [swapTargetShiftId, setSwapTargetShiftId] = useState("");
  const [swapNote, setSwapNote] = useState("");

  const currentEmployee = useMemo(() => (
    timecard?.employees.find((employee) => employee.id === timecard.currentEmployeeId) ?? null
  ), [timecard]);
  const selectedStore = useMemo(() => (
    timecard?.stores.find((store) => store.id === selectedStoreId) ?? timecard?.stores[0] ?? null
  ), [selectedStoreId, timecard]);
  const latestPunch = useMemo(() => (
    timecard?.latestPunches.find((punch) => punch?.employeeId === timecard.currentEmployeeId) ?? timecard?.latestPunch ?? null
  ), [timecard]);
  const punchState = getPunchState(latestPunch);
  const statusLabel = punchState === "working" ? "勤務中" : punchState === "break" ? "休憩中" : "未出勤";
  const myDays = useMemo(() => (
    (timecard?.dailySummaries ?? []).filter((day) => day.employeeId === timecard?.currentEmployeeId)
  ), [timecard]);
  const myShifts = shiftPayload?.myShifts ?? [];
  const requests = shiftPayload?.requests ?? [];
  const nextShift = shiftPayload?.nextShift ?? null;
  const latestPayroll = payrolls[0] ?? null;

  async function loadTimecard(nextStoreId = selectedStoreId || readStoredStoreId()) {
    timecardRead.current?.abort();
    const controller = new AbortController();
    timecardRead.current = controller;
    setLoading(true);
    setReadError("");
    setMessage("");
    const params = new URLSearchParams({ month: getJstMonthLabel(), selfOnly: "1", ts: String(Date.now()) });
    if (nextStoreId) params.set("storeId", nextStoreId);
    try {
      const response = await fetch(`/api/timecard?${params}`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error();
      const body = await response.json() as TimecardPayload;
      if (controller.signal.aborted) return false;
      // A remembered preference can expire. An explicit switch must match exactly.
      const confirmed = body.selectedStoreId;
      if ((selectedStoreId && confirmed !== nextStoreId) ||
          !Array.isArray(body.stores) || !Array.isArray(body.employees) || !Array.isArray(body.latestPunches) ||
          (body.stores.length > 0 && !body.stores.some(store => store.id === confirmed))) throw new Error();
      if (confirmed !== activeStore.current) {
        shiftRead.current?.abort();
        activeStore.current = confirmed;
        setShiftPayload(null);
        setShiftError("");
        setShiftMessage("");
        setSwapNote("");
        setSwapTargetShiftId("");
        setAvailabilityDrafts([]);
      }
      setTimecard(body);
      setPunchUnconfirmed(false);
      if (confirmed) {
        try { window.localStorage.setItem(staffStoreSelectionKey, confirmed); } catch { /* Optional preference. */ }
        if (view === "shifts" || view === "requests" || view === "home") void loadShiftRequests(confirmed);
      }
      return true;
    } catch {
      if (!controller.signal.aborted) setReadError("勤務店舗と打刻情報を確認できませんでした。更新してください。");
      return false;
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  async function loadShiftRequests(nextStoreId = selectedStoreId, nextMonth = shiftMonth) {
    if (!nextStoreId || nextStoreId !== activeStore.current) return;
    shiftRead.current?.abort();
    const controller = new AbortController();
    shiftRead.current = controller;
    setIsShiftLoading(true);
    setShiftError("");
    try {
      const params = new URLSearchParams({ storeId: nextStoreId, month: nextMonth, selfOnly: "1", ts: String(Date.now()) });
      if (view === "shifts") params.set("shiftRange", "month");
      const response = await fetch(`/api/timecard/shift-requests?${params}`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error();
      const body = await response.json() as ShiftRequestPayload;
      if (controller.signal.aborted) return;
      if (body.selectedStoreId !== nextStoreId ||
          (view === "shifts" && !body.myShiftsPeriod?.startDate.startsWith(nextMonth + "-"))) throw new Error();
      setShiftMonth(nextMonth);
      setShiftPayload(body);
      setAvailabilityDrafts(createAvailabilityDrafts(body.submissionDates ?? [], body.requests ?? [], body.submissionDefaults));
      setSwapTargetShiftId(current => body.myShifts?.some(shift => shift.id === current) ? current : body.myShifts?.[0]?.id ?? "");
    } catch {
      if (!controller.signal.aborted) setShiftError("シフトを読み込めませんでした。もう一度お試しください。");
    } finally {
      if (!controller.signal.aborted) setIsShiftLoading(false);
    }
  }

  function changeShiftMonth(nextMonth: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(nextMonth) || nextMonth === shiftMonth || loading) return;
    void loadShiftRequests(selectedStoreId, nextMonth);
  }

  async function loadPayrolls() {
    const response = await fetch("/api/staff/payroll?limit=8", { cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json().catch(() => ({})) as { payrolls?: PayrollItem[] };
    setPayrolls(body.payrolls ?? []);
  }

  async function loadDocuments() {
    const response = await fetch("/api/privacy-consents/history", { cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json().catch(() => ({})) as { consents?: PrivacyConsentRecord[] };
    setDocuments(body.consents ?? []);
  }

  useEffect(() => {
    void loadTimecard();
    if (view === "payroll" || view === "home") void loadPayrolls();
    return () => {
      timecardRead.current?.abort();
      shiftRead.current?.abort();
      activeStore.current = "";
    };
  }, []);

  useEffect(() => {
    if (view === "documents") void loadDocuments();
  }, [view]);

  async function requestLocation() {
    if (!navigator.geolocation) {
      setLocation({
        status: "error",
        message: "この端末では位置情報を取得できません。",
        latitude: null,
        longitude: null,
        accuracyMeters: null
      });
      return null;
    }
    setLocation((current) => ({ ...current, status: "locating", message: "位置情報を取得中です。" }));
    return new Promise<{ latitude: number; longitude: number; accuracyMeters: number } | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const next = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracyMeters: position.coords.accuracy
          };
          setLocation({
            status: "ready",
            message: `取得済み / 精度 ${Math.round(next.accuracyMeters)}m`,
            ...next
          });
          resolve(next);
        },
        () => {
          setLocation({
            status: "error",
            message: "位置情報を取得できませんでした。端末の許可設定を確認してください。",
            latitude: null,
            longitude: null,
            accuracyMeters: null
          });
          resolve(null);
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 }
      );
    });
  }

  const punchDisabled = loading || Boolean(readError || isPunching) || !selectedStoreId || punchUnconfirmed;

  async function punch(punchType: string) {
    if (punchDisabled || !canUsePunch(punchType, punchState)) return;
    setIsPunching(punchType);
    setMessage("");
    const requiresLocation = punchType === "clock_in" || punchType === "clock_out";
    try {
      const nextLocation = requiresLocation ? await requestLocation() : null;
      if ((requiresLocation && !nextLocation) || selectedStoreId !== activeStore.current) return;
      const response = await fetch("/api/timecard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId: selectedStoreId,
          punchType,
          source: "mobile",
          mobileLatitude: nextLocation?.latitude ?? null,
          mobileLongitude: nextLocation?.longitude ?? null,
          mobileAccuracyMeters: nextLocation?.accuracyMeters ?? null
        })
      });
      if (response.status >= 500) throw new Error();
      const body = await response.json() as { ok?: boolean; error?: string; farewell?: TimecardFarewell | null };
      if (!response.ok) {
        setMessage(body.error ?? "打刻できませんでした。");
        return;
      }
      if (body.ok !== true) throw new Error();
      if (body.farewell) setFarewell(body.farewell);
      await loadTimecard(selectedStoreId);
      setMessage("打刻しました。");
    } catch {
      // Never replay a write when the server may already have committed it.
      setPunchUnconfirmed(true);
    } finally {
      setIsPunching("");
    }
  }

  function updateAvailabilityDraft(workDate: string, patch: Partial<AvailabilityDayDraft>) {
    setAvailabilityDrafts((items) => items.map((item) => item.workDate === workDate ? { ...item, ...patch } : item));
  }

  async function submitAvailability() {
    if (!selectedStoreId || shiftPayload?.selectedStoreId !== selectedStoreId || !shiftPayload.submissionPeriod) return;
    setShiftMessage("");
    const response = await fetch("/api/timecard/shift-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create_availability_period",
        submissionStart: shiftPayload.submissionPeriod.startDate,
        storeId: selectedStoreId,
        entries: availabilityDrafts
          .filter((draft) => draft.wantsWork)
          .map((draft) => ({
            workDate: draft.workDate,
            preference: "available",
            availableStart: draft.availableStart,
            availableEnd: draft.availableEnd,
            note: draft.note
          }))
      })
    });
    const body = await response.json().catch(() => ({})) as { error?: string; cancellationCount?: number };
    setShiftMessage(response.ok ? (body.cancellationCount ? "取り下げ希望を送信しました。承認までは確定シフトが維持されます。" : "希望シフトを送信しました。") : body.error ?? "希望シフトを送信できませんでした。");
    if (response.ok) await loadShiftRequests(selectedStoreId);
  }

  async function submitSwap() {
    if (!selectedStoreId || !swapTargetShiftId) return;
    const shift = myShifts.find((item) => item.id === swapTargetShiftId);
    if (!shift) {
      setShiftMessage("交代募集するシフトを選択してください。");
      return;
    }
    const response = await fetch("/api/timecard/shift-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create_shift_request",
        storeId: selectedStoreId,
        requestType: "swap",
        workDate: shift.workDate,
        targetShiftId: shift.id,
        note: swapNote
      })
    });
    const body = await response.json().catch(() => ({})) as { error?: string };
    setShiftMessage(response.ok ? "交代募集を送信しました。" : body.error ?? "交代募集を送信できませんでした。");
    if (response.ok) {
      setSwapNote("");
      await loadShiftRequests(selectedStoreId);
    }
  }

  async function applyForSwap(requestId: string) {
    if (!selectedStoreId) return;
    const response = await fetch("/api/timecard/shift-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add_candidate", storeId: selectedStoreId, requestId })
    });
    const body = await response.json().catch(() => ({})) as { error?: string };
    setShiftMessage(response.ok ? "交代募集に応募しました。" : body.error ?? "応募できませんでした。");
    if (response.ok) await loadShiftRequests(selectedStoreId);
  }

  return (
    <main className="staff-shell">
      <header className="staff-topbar">
        <a className="staff-brand" href="/staff" aria-label="Foundr1 STAFF">
          <span className="brand-mark staff-app-icon" aria-hidden="true" />
          <span>
            <small>Foundr1 STAFF</small>
            <strong>{currentEmployee?.name ?? "スタッフ"}</strong>
          </span>
        </a>
        <div className="staff-user-tools">
          <UserBadge showNotifications={false} showLanguagePicker={false} showStorePicker={false} logoutHref="/staff/logout" />
        </div>
      </header>

      <nav className="staff-nav" aria-label="スタッフメニュー">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <a className={view === item.view ? "is-active" : ""} href={item.href} aria-current={view === item.view ? "page" : undefined} key={item.href}>
              <Icon size={17} />
              <span>{item.label}</span>
            </a>
          );
        })}
      </nav>

      <section className={`staff-status-card is-${punchState}`}>
        <div>
          <span className="staff-status-store">{selectedStore?.name ?? "店舗未設定"}</span>
          <h1>{statusLabel}</h1>
          <p>{latestPunch?.punchedAt ? `${formatJstDateTime(latestPunch.punchedAt)} に最終打刻` : loading ? "読み込み中" : "本日の打刻を開始できます"}</p>
        </div>
        <button className="secondary-button" type="button" disabled={loading || !!isPunching} aria-busy={loading} onClick={() => loadTimecard(selectedStoreId)}>
          <RefreshCw size={16} />
          更新
        </button>
      </section>

      {timecard && timecard.stores.length > 1 ? (
        <section className="staff-store-select" aria-label="勤務店舗">
          <label className="staff-store-select-control">
            <span>勤務店舗</span>
            <select value={selectedStoreId} disabled={loading || !!isPunching || punchUnconfirmed}
              onChange={event => void loadTimecard(event.target.value)}>
              {timecard.stores.map((store) => (
                <option value={store.id} key={store.id}>{store.name}</option>
              ))}
            </select>
          </label>
        </section>
      ) : null}

      {readError ? <p className="timecard-message" role="alert">{readError}</p> : null}
      {shiftError ? <p className="timecard-message" role="alert">{shiftError}</p> : null}
      {punchUnconfirmed ? <p className="timecard-message" role="alert">打刻結果が不明です。再送せず、更新して最終打刻を確認してください。</p> : null}

      {view === "home" ? (
        <HomeView
          latestPayroll={latestPayroll}
          nextShift={nextShift}
          myDays={myDays}
          requests={requests}
        />
      ) : null}

      {view === "timecard" ? (
        <TimecardView
          location={location}
          selectedStore={selectedStore}
          message={message}
          isPunching={isPunching}
          disabled={punchDisabled}
          punchState={punchState}
          myDays={myDays}
          onRequestLocation={requestLocation}
          onPunch={punch}
        />
      ) : null}

      {view === "shifts" && (shiftPayload || !shiftError) ? (
        <ShiftsView
          myShifts={myShifts}
          month={shiftMonth}
          period={shiftPayload?.myShiftsPeriod ?? null}
          isLoading={isShiftLoading || loading}
          onChangeMonth={changeShiftMonth}
        />
      ) : null}

      {view === "requests" && !loading && !isShiftLoading && shiftPayload && !readError && !shiftError ? (
        <RequestsView
          requests={requests}
          myShifts={myShifts}
          submissionPeriod={shiftPayload?.submissionPeriod ?? null}
          availabilityDrafts={availabilityDrafts}
          swapTargetShiftId={swapTargetShiftId}
          swapNote={swapNote}
          shiftMessage={shiftMessage}
          currentEmployeeId={timecard?.currentEmployeeId ?? ""}
          onUpdateAvailability={updateAvailabilityDraft}
          onSubmitAvailability={submitAvailability}
          onChangeSwapTarget={setSwapTargetShiftId}
          onChangeSwapNote={setSwapNote}
          onSubmitSwap={submitSwap}
          onApplyForSwap={applyForSwap}
        />
      ) : null}

      {view === "payroll" ? <PayrollView payrolls={payrolls} /> : null}
      {view === "documents" ? <DocumentsView documents={documents} /> : null}
      {farewell ? <FarewellDialog farewell={farewell} onClose={() => setFarewell(null)} /> : null}
    </main>
  );
}

function HomeView({ latestPayroll, nextShift, myDays, requests }: { latestPayroll: PayrollItem | null; nextShift: ShiftEntry | null; myDays: DailySummary[]; requests: ShiftRequestItem[] }) {
  const monthWorkMinutes = myDays.reduce((sum, day) => sum + day.workMinutes, 0);
  const openRequests = requests.filter((request) => request.status === "open").length;
  const nextShiftDisplay = nextShift ? getShiftDisplayParts(nextShift) : null;
  return (
    <section className="staff-home-grid">
      <a className="staff-action-card" href="/staff/timecard">
        <Clock3 />
        <span>
          <strong>打刻する</strong>
          <small>出勤・休憩・退勤</small>
        </span>
        <ChevronRight size={18} />
      </a>
      <a className="staff-action-card" href="/staff/shifts">
        <CalendarDays />
        <span>
          <strong>次回シフト</strong>
          <small>{nextShiftDisplay ? nextShiftDisplay.compactLabel : "確定シフトなし"}</small>
        </span>
        <ChevronRight size={18} />
      </a>
      <a className="staff-action-card" href="/staff/shift-requests">
        <Send />
        <span>
          <strong>希望シフト</strong>
          <small>{openRequests ? `確認待ち ${openRequests} 件` : "提出・交代募集"}</small>
        </span>
        <ChevronRight size={18} />
      </a>
      <a className="staff-action-card" href="/staff/payroll">
        <WalletCards />
        <span>
          <strong>給与</strong>
          <small>{latestPayroll ? `${latestPayroll.payrollMonth} ${formatMoney(latestPayroll.row.totalPay)}` : "確認済み給与なし"}</small>
        </span>
        <ChevronRight size={18} />
      </a>

      <article className="staff-panel staff-home-summary">
        <div className="staff-panel-title">
          <UserRound />
          <div>
            <h2>今月の勤務</h2>
            <p>{myDays.length} 日 / {formatDuration(monthWorkMinutes)}</p>
          </div>
        </div>
        <div className="staff-mini-list">
          {myDays.slice(0, 4).map((day) => (
            <div className="staff-mini-row" key={day.key}>
              <span>{formatDate(day.workDate)}</span>
              <strong>{formatDuration(day.workMinutes)}</strong>
            </div>
          ))}
          {!myDays.length ? <p className="empty-state-text">今月の打刻はまだありません。</p> : null}
        </div>
      </article>

      <a className="staff-action-card is-secondary" href="/staff/download">
        <Download />
        <span>
          <strong>APKダウンロード</strong>
          <small>Android最新版を保存</small>
        </span>
        <ChevronRight size={18} />
      </a>

      <a className="staff-action-card is-secondary" href="/staff/privacy-documents">
        <FileText />
        <span>
          <strong>個人情報文書</strong>
          <small>同意済み文書を確認</small>
        </span>
        <ChevronRight size={18} />
      </a>
    </section>
  );
}

function TimecardView({ disabled, location, selectedStore, message, isPunching, punchState, myDays, onRequestLocation, onPunch }: {
  disabled: boolean;
  location: LocationState;
  selectedStore: StoreOption | null;
  message: string;
  isPunching: string;
  punchState: string;
  myDays: DailySummary[];
  onRequestLocation: () => Promise<{ latitude: number; longitude: number; accuracyMeters: number } | null>;
  onPunch: (punchType: string) => void;
}) {
  return (
    <section className="staff-page-stack">
      <article className="staff-panel">
        <div className="staff-panel-title">
          <Clock3 />
          <div>
            <h2>タイムカード</h2>
            <p>{selectedStore?.attendanceLocationEnabled ? `位置確認あり / ${selectedStore.attendanceRadiusMeters ?? 100}m` : "位置記録あり"}</p>
          </div>
        </div>
        <div className={`mobile-timecard-location is-${location.status}`}>
          <div>
            <strong>{location.status === "ready" ? "位置取得済み" : "位置情報"}</strong>
            <span>{location.message}</span>
            {selectedStore?.attendanceLocationEnabled ? <small>精度上限 {selectedStore.attendanceAccuracyThresholdMeters ?? 100}m</small> : null}
          </div>
          <button className="secondary-button" type="button" disabled={location.status === "locating"} onClick={() => void onRequestLocation()}>
            {location.status === "locating" ? "取得中" : "位置取得"}
          </button>
        </div>
        {message ? <div className="timecard-message">{message}</div> : null}
        <div className="timecard-punch-actions">
          {punchActions.map((action) => {
            const Icon = action.icon;
            const enabled = canUsePunch(action.type, punchState) && !disabled;
            return (
              <button className="timecard-punch-button" type="button" disabled={!enabled} onClick={() => onPunch(action.type)} key={action.type}>
                <Icon size={22} />
                <span>{isPunching === action.type ? "処理中" : action.label}</span>
              </button>
            );
          })}
        </div>
      </article>
      <WorkHistory days={myDays} />
    </section>
  );
}

function WorkHistory({ days }: { days: DailySummary[] }) {
  return (
    <article className="staff-panel">
      <div className="staff-panel-title">
        <CheckCircle2 />
        <div>
          <h2>今月の実績</h2>
          <p>{days.length} 日分</p>
        </div>
      </div>
      <div className="timecard-day-list">
        {days.length ? days.map((day) => (
          <article className="timecard-day-row" key={day.key}>
            <div>
              <strong>{formatDate(day.workDate)}</strong>
              <span>{day.storeName}</span>
            </div>
            <div>
              <span>{formatJstTime(day.clockIn) ?? "--:--"} - {formatJstTime(day.clockOut) ?? "--:--"}</span>
              <strong>{formatDuration(day.workMinutes)}</strong>
            </div>
            {day.alerts.length ? <small>{day.alerts.join("、")}</small> : null}
          </article>
        )) : <p className="empty-state-text">今月の打刻はまだありません。</p>}
      </div>
    </article>
  );
}

function ShiftsView({ myShifts, month, period, isLoading, onChangeMonth }: {
  myShifts: ShiftEntry[];
  month: string;
  period: ShiftRequestPayload["myShiftsPeriod"] | null;
  isLoading: boolean;
  onChangeMonth: (month: string) => void;
}) {
  const currentMonth = getJstMonthLabel();
  return (
    <section className="staff-page-stack">
      <article className="staff-panel">
        <div className="staff-panel-title">
          <CalendarDays />
          <div>
            <h2>確定シフト</h2>
            <p>{period ? `${period.startDate} - ${period.endDate}` : "公開済みシフト"}</p>
          </div>
        </div>
        <div className="timecard-month-navigator" aria-label="シフト月選択">
          <strong className="timecard-month-heading">{formatMonthHeading(month)}</strong>
          <div className="timecard-month-controls">
            <button className="timecard-month-step" type="button" disabled={isLoading} aria-label="前月" onClick={() => onChangeMonth(addMonths(month, -1))}>
              <ChevronLeft size={16} />
            </button>
            <label className="timecard-month-picker" aria-label="月を選択">
              <CalendarDays size={15} />
              <input type="month" value={month} disabled={isLoading} onChange={(event) => onChangeMonth(event.target.value)} />
            </label>
            <button className="timecard-month-today" type="button" disabled={isLoading || month === currentMonth} onClick={() => onChangeMonth(currentMonth)}>
              今月
            </button>
            <button className="timecard-month-step" type="button" disabled={isLoading} aria-label="翌月" onClick={() => onChangeMonth(addMonths(month, 1))}>
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        <div className="staff-shift-list">
          {isLoading ? <p className="empty-state-text">読み込み中...</p> : myShifts.length ? myShifts.map((shift) => {
            const display = getShiftDisplayParts(shift);
            return (
              <article className="staff-shift-row" key={shift.id}>
                <div>
                  <strong>{display.dateLabel}</strong>
                  <span>{display.timeLabel}</span>
                  {display.businessDateLabel ? <small>{display.businessDateLabel}</small> : null}
                </div>
                <a className="text-button" href={createCalendarHref(shift)} download={`foundr1-shift-${display.actualStartDate}.ics`} onClick={(event) => {
                  if (addShiftToNativeCalendar(shift, display)) event.preventDefault();
                }}>
                  カレンダーに追加
                </a>
              </article>
            );
          }) : <p className="empty-state-text">この月の確定シフトはまだありません。</p>}
        </div>
      </article>
    </section>
  );
}

function RequestsView({
  requests,
  myShifts,
  submissionPeriod,
  availabilityDrafts,
  swapTargetShiftId,
  swapNote,
  shiftMessage,
  currentEmployeeId,
  onUpdateAvailability,
  onSubmitAvailability,
  onChangeSwapTarget,
  onChangeSwapNote,
  onSubmitSwap,
  onApplyForSwap
}: {
  requests: ShiftRequestItem[];
  myShifts: ShiftEntry[];
  submissionPeriod: ShiftRequestPayload["submissionPeriod"] | null;
  availabilityDrafts: AvailabilityDayDraft[];
  swapTargetShiftId: string;
  swapNote: string;
  shiftMessage: string;
  currentEmployeeId: string;
  onUpdateAvailability: (workDate: string, patch: Partial<AvailabilityDayDraft>) => void;
  onSubmitAvailability: () => void;
  onChangeSwapTarget: (value: string) => void;
  onChangeSwapNote: (value: string) => void;
  onSubmitSwap: () => void;
  onApplyForSwap: (requestId: string) => void;
}) {
  return (
    <section className="staff-page-stack">
      <article className="staff-panel">
        <div className="staff-panel-title">
          <Send />
          <div>
            <h2>希望シフト</h2>
            <p>{submissionPeriod ? `${submissionPeriod.label} / 締切 ${submissionPeriod.deadlineAt}` : "次回提出期間"}</p>
          </div>
        </div>
        <div className="store-shift-period-list">
          {availabilityDrafts.map((draft) => (
            <article className="store-shift-period-row" key={draft.workDate}>
              <strong>{formatDate(draft.workDate)}</strong>
              <label className={`store-shift-wants-work${draft.wantsWork ? " is-selected" : ""}`}>
                <input type="checkbox" checked={draft.wantsWork} onChange={(event) => onUpdateAvailability(draft.workDate, { wantsWork: event.target.checked })} />
                出勤希望
              </label>
              <div className="store-shift-request-times">
                <input type="time" aria-label={`${formatDate(draft.workDate)} 開始時刻`} value={draft.availableStart} disabled={!draft.wantsWork} onChange={(event) => onUpdateAvailability(draft.workDate, { availableStart: event.target.value })} />
                <input type="time" aria-label={`${formatDate(draft.workDate)} 終了時刻`} value={draft.availableEnd} disabled={!draft.wantsWork} onChange={(event) => onUpdateAvailability(draft.workDate, { availableEnd: event.target.value })} />
              </div>
              <input aria-label={`${formatDate(draft.workDate)} メモ`} value={draft.note} placeholder="メモ" disabled={!draft.wantsWork} onChange={(event) => onUpdateAvailability(draft.workDate, { note: event.target.value })} />
            </article>
          ))}
          {!availabilityDrafts.length ? <p className="empty-state-text">提出期間を読み込めませんでした。</p> : null}
        </div>
        <button className="primary-button staff-full-button" type="button" onClick={onSubmitAvailability}>
          <Send size={16} />
          希望シフトを送信
        </button>
      </article>

      <article className="staff-panel">
        <div className="staff-panel-title">
          <RefreshCw />
          <div>
            <h2>交代募集</h2>
            <p>自分の確定シフトから募集できます。</p>
          </div>
        </div>
        <div className="staff-form-row">
          <select aria-label="交代を募集するシフト" value={swapTargetShiftId} onChange={(event) => onChangeSwapTarget(event.target.value)}>
            {myShifts.map((shift) => (
              <option value={shift.id} key={shift.id}>{getShiftDisplayParts(shift).compactLabel}</option>
            ))}
          </select>
          <input aria-label="交代募集のメモ" value={swapNote} placeholder="メモ" onChange={(event) => onChangeSwapNote(event.target.value)} />
          <button className="secondary-button" type="button" onClick={onSubmitSwap}>募集</button>
        </div>
      </article>

      {shiftMessage ? <div className="timecard-message">{shiftMessage}</div> : null}

      <article className="staff-panel">
        <div className="staff-panel-title">
          <FileText />
          <div>
            <h2>シフト連絡</h2>
            <p>自分の申請と募集中の交代依頼</p>
          </div>
        </div>
        <div className="staff-request-list">
          {requests.length ? requests.slice(0, 12).map((request) => {
            const hasApplied = request.candidates?.some((candidate) => candidate.employeeId === currentEmployeeId);
            const canApply = request.requestType === "swap" && request.status === "open" && request.employeeId !== currentEmployeeId && !hasApplied;
            return (
              <article className="staff-request-row" key={request.id}>
                <div>
                  <strong>{getRequestTypeLabel(request.requestType)} / {getStatusLabel(request.status)}</strong>
                  <span>{request.workDate ?? request.windows?.[0]?.workDate ?? ""} {request.note ?? ""}</span>
                  {request.employeeName ? <small>{request.employeeName}</small> : null}
                </div>
                {canApply ? <button className="text-button" type="button" onClick={() => onApplyForSwap(request.id)}>応募</button> : null}
              </article>
            );
          }) : <p className="empty-state-text">シフト連絡はまだありません。</p>}
        </div>
      </article>
    </section>
  );
}

function PayrollView({ payrolls }: { payrolls: PayrollItem[] }) {
  return (
    <section className="staff-page-stack">
      {payrolls.length ? payrolls.map((payroll) => (
        <article className="staff-panel staff-payroll-card" key={`${payroll.id}:${payroll.payrollMonth}`}>
          <div className="staff-panel-title">
            <WalletCards />
            <div>
              <h2>{payroll.payrollMonth} 給与</h2>
              <p>{payroll.storeName} / 確認日 {formatDateTime(payroll.confirmedAt)}</p>
            </div>
          </div>
          <strong className="staff-payroll-total">{formatMoney(payroll.row.totalPay)}</strong>
          <dl className="staff-payroll-breakdown">
            <div><dt>勤務</dt><dd>{payroll.row.workDays} 日 / {formatDuration(payroll.row.workMinutes)}</dd></div>
            <div><dt>基本給</dt><dd>{formatMoney(payroll.row.basePay)}</dd></div>
            <div><dt>残業・深夜</dt><dd>{formatMoney(payroll.row.overtimePay + payroll.row.nightPremiumPay)}</dd></div>
            <div><dt>交通費</dt><dd>{formatMoney(payroll.row.commuteAllowance)}</dd></div>
            <div><dt>控除</dt><dd>{formatMoney(payroll.row.socialInsurance + payroll.row.employmentInsurance + payroll.row.incomeTax + payroll.row.residentTax)}</dd></div>
          </dl>
          {payroll.row.alerts.length ? <p className="staff-payroll-alert">{payroll.row.alerts.join("、")}</p> : null}
        </article>
      )) : (
        <article className="staff-panel">
          <div className="staff-panel-title">
            <WalletCards />
            <div>
              <h2>給与</h2>
              <p>確認済み給与がまだありません。</p>
            </div>
          </div>
        </article>
      )}
    </section>
  );
}

function DocumentsView({ documents }: { documents: PrivacyConsentRecord[] }) {
  return (
    <section className="staff-page-stack">
      <article className="staff-panel">
        <div className="staff-panel-title">
          <FileText />
          <div>
            <h2>個人情報文書</h2>
            <p>同意済み文書を確認できます。</p>
          </div>
        </div>
        <div className="staff-request-list">
          {documents.length ? documents.map((document) => (
            <article className="staff-request-row" key={document.consentId}>
              <div>
                <strong>{document.companyLegalName || "会社未設定"}</strong>
                <span>{document.title} / {document.version}</span>
                <small>同意日時 {formatDateTime(document.agreedAt)}</small>
              </div>
              <a className="text-button" href={`/api/privacy-consents/history/${document.consentId}/pdf`}>PDF</a>
            </article>
          )) : <p className="empty-state-text">同意済み文書はまだありません。</p>}
        </div>
      </article>
    </section>
  );
}

function createCalendarHref(shift: ShiftEntry) {
  return `/api/staff/shifts/${encodeURIComponent(shift.id)}/calendar`;
}

function addShiftToNativeCalendar(shift: ShiftEntry, display: ReturnType<typeof getShiftDisplayParts>) {
  if (typeof window === "undefined" || !window.Foundr1Calendar?.addEvent) return false;
  if (window.Foundr1Calendar.isAvailable && !window.Foundr1Calendar.isAvailable()) return false;
  if (!shift.scheduledStart || !shift.scheduledEnd) return false;
  const result = window.Foundr1Calendar.addEvent(JSON.stringify({
    title: "Foundr1 シフト",
    startDate: display.actualStartDate,
    startTime: shift.scheduledStart,
    endDate: display.actualEndDate,
    endTime: shift.scheduledEnd,
    description: display.businessDateLabel || `${formatDate(shift.workDate)} ${display.timeLabel}`
  }));
  try {
    const body = JSON.parse(result || "{}") as { ok?: boolean; error?: string };
    if (!body.ok && body.error) window.alert(body.error);
  } catch {
    // Older native shells may return an empty value after opening the calendar.
  }
  return true;
}
