"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { nativeOsSupplyPush, type OsPushFirebase, type OsPushStatus } from "../../lib/hq-supply-push-client";

type Surface = "os" | "store";
type Configuration = { enabled: boolean; employeeId?: string; sessionId: string; storeId: string | null; firebase?: OsPushFirebase };
type Registration = {
  native: boolean;
  busy: boolean;
  optedIn: boolean;
  registered: boolean;
  storeId: string | null;
  permission: OsPushStatus["permission"] | null;
  lastReceivedAt?: number | null;
  lastTestDisplayedAt?: number | null;
  lastDisplayedAt?: number | null;
  channelImportance?: number;
  error: string;
  testMessage: string;
};
type Context = Registration & { change: (enabled: boolean, storeId?: string) => void; test: () => void; settings: () => void };
const initial: Registration = { native: false, busy: false, optedIn: false, registered: false, storeId: null, permission: null, error: "", testMessage: "" };
const SupplyPushContext = createContext<Context>({ ...initial, change: () => undefined, test: () => undefined, settings: () => undefined });
const isSignInPage = (surface: Surface, pathname: string | null) => pathname === `/${surface}/login` || pathname === `/${surface}/logout`;
const osPushPreferenceKey = "foundr1:os:supply-push:opted-in-employee";

function readOsPushPreference() {
  try { return window.localStorage.getItem(osPushPreferenceKey); }
  catch { return null; }
}

function saveOsPushPreference(employeeId: string | null) {
  try {
    if (employeeId) window.localStorage.setItem(osPushPreferenceKey, employeeId);
    else window.localStorage.removeItem(osPushPreferenceKey);
  } catch {
    // The current session can still receive notifications without persistent storage.
  }
}

async function api(surface: Surface, method: "GET" | "POST" | "DELETE", storeId?: string | null,
  body?: { installationId: string; token?: string; expectedSessionId?: string }) {
  const endpoint = surface === "os" ? "/api/os/supply-push" : storeId
    ? `/api/store/supply-push?storeId=${encodeURIComponent(storeId)}` : "/api/store/supply-push";
  return fetch(endpoint, {
    method, cache: "no-store", signal: AbortSignal.timeout(12_000),
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
}

export function SupplyPushProvider({ children, surface }: { children: ReactNode; surface: Surface }) {
  const pathname = usePathname();
  const signedOutPage = isSignInPage(surface, pathname);
  const [state, setState] = useState(initial);
  const active = useRef(false);
  const testTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outsideSession = () => isSignInPage(surface, window.location.pathname);

  const updateNative = (status: OsPushStatus, registered: boolean, storeId = status.storeId ?? null) => setState(previous => ({
    ...previous, optedIn: status.enabled, permission: status.permission, registered, storeId,
    channelImportance: status.channelImportance, lastReceivedAt: status.lastReceivedAt,
    lastDisplayedAt: status.lastDisplayedAt, lastTestDisplayedAt: status.lastTestDisplayedAt,
  }));

  async function run(action: "enable" | "sync" | "disable", selectedStore?: string) {
    if (!window.Foundr1OsPush || active.current || outsideSession()) return;
    active.current = true;
    setState(previous => ({ ...previous, native: true, busy: true, error: "" }));
    try {
      if (action === "disable") {
        if (surface === "os") saveOsPushPreference(null);
        const status = await nativeOsSupplyPush("disable");
        if (!status.ok) throw new Error("端末の通知設定を確認してください。");
        updateNative(status, false);
        const response = await api(surface, "DELETE", null, { installationId: status.installationId });
        if (!response.ok && response.status !== 401 && response.status !== 403) throw new Error("端末の通知登録を解除できませんでした。");
        return;
      }

      const previous = await nativeOsSupplyPush("status");
      if (!previous.ok) throw new Error("端末の通知設定を確認してください。");
      const targetStore = action === "enable" ? selectedStore : previous.storeId;
      const preferredEmployeeId = surface === "os" ? readOsPushPreference() : null;
      updateNative(previous, false);
      if ((action === "sync" && !previous.enabled && !preferredEmployeeId) || (surface === "store" && !targetStore)) return;

      const response = await api(surface, "GET", targetStore);
      if (response.status === 401 || response.status === 403) {
        if (previous.enabled && (surface === "os" || action === "sync" || previous.storeId === targetStore)) {
          updateNative(await nativeOsSupplyPush("disable"), false);
        }
        throw new Error("発注通知を登録する権限がありません。");
      }
      if (!response.ok) throw new Error("通知登録を確認できませんでした。");
      const configuration = await response.json() as Configuration;
      if (!configuration.enabled || !configuration.firebase) throw new Error("この環境では発注通知を利用できません。");
      if (outsideSession()) return;

      const restore = action === "sync" && previous.permission === "granted"
        && preferredEmployeeId !== null && preferredEmployeeId === configuration.employeeId;
      if (action === "sync" && !previous.enabled && !restore) return;
      if (action === "sync" && previous.permission !== "granted") {
        await api(surface, "DELETE", null, { installationId: previous.installationId });
        return;
      }
      const nativeConfiguration = {
        firebase: configuration.firebase, sessionId: configuration.sessionId, storeId: configuration.storeId,
      };
      let status = await nativeOsSupplyPush(restore && !previous.enabled ? "enable" : action, nativeConfiguration);
      if (outsideSession()) return;
      if (restore && previous.enabled && status.ok && !status.enabled && status.permission === "granted") {
        status = await nativeOsSupplyPush("enable", nativeConfiguration);
      }
      if (outsideSession()) return;
      updateNative(status, false);
      if (status.permission !== "granted") {
        if (previous.enabled) await api(surface, "DELETE", null, { installationId: previous.installationId });
        if (status.error === "OS_PUSH_PERMISSION_DENIED") throw new Error("Android の設定で発注通知を許可してください。");
        if (!status.ok) throw new Error("端末の通知設定を確認してください。");
        return;
      }
      if (action === "sync" && status.ok && !status.enabled) {
        await api(surface, "DELETE", null, { installationId: previous.installationId });
        return;
      }
      if (!status.ok || !status.token) throw new Error("端末の通知設定を確認してください。");
      const registered = await api(surface, "POST", targetStore, {
        installationId: status.installationId, token: status.token, expectedSessionId: configuration.sessionId,
      });
      if (!registered.ok) {
        if (registered.status === 401 || registered.status === 403) updateNative(await nativeOsSupplyPush("disable"), false);
        throw new Error("通知登録を確認できませんでした。");
      }
      const enrollment = await registered.json() as { storeId?: string | null };
      if (surface === "os" && configuration.employeeId && !outsideSession()) saveOsPushPreference(configuration.employeeId);
      updateNative(status, true, enrollment.storeId === undefined ? configuration.storeId : enrollment.storeId);
    } catch (error) {
      setState(previous => ({ ...previous, error: error instanceof Error ? error.message : "通知登録を確認できませんでした。" }));
    } finally {
      active.current = false;
      setState(previous => ({ ...previous, busy: false }));
    }
  }

  async function test() {
    if (surface !== "os" || active.current || outsideSession() || !state.registered) return;
    active.current = true;
    setState(previous => ({ ...previous, busy: true, testMessage: "", error: "" }));
    try {
      const device = await nativeOsSupplyPush("status");
      if (!device.ok || !device.enabled || device.permission !== "granted") throw new Error("端末の通知設定を確認してください。");
      if (outsideSession()) return;
      const response = await fetch("/api/os/supply-push/self-test", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({ installationId: device.installationId }),
      });
      if (response.status === 409) throw new Error("通知登録を確認し、1分後にお試しください。");
      if (!response.ok) throw new Error("テスト通知を送信できませんでした。");
      setState(previous => ({ ...previous, testMessage: "テスト通知を送信しました。端末の通知欄を確認してください。" }));
      if (testTimer.current) clearTimeout(testTimer.current);
      testTimer.current = setTimeout(() => {
        if (outsideSession()) return;
        void nativeOsSupplyPush("status").then(status => {
          if (!status.ok) return;
          setState(previous => ({ ...previous, lastTestDisplayedAt: status.lastTestDisplayedAt,
            lastDisplayedAt: status.lastDisplayedAt, lastReceivedAt: status.lastReceivedAt }));
        }).catch(() => undefined);
      }, 2500);
    } catch (error) {
      setState(previous => ({ ...previous, error: error instanceof Error ? error.message : "テスト通知を送信できませんでした。" }));
    } finally {
      active.current = false;
      setState(previous => ({ ...previous, busy: false }));
    }
  }

  useEffect(() => {
    if (signedOutPage || !window.Foundr1OsPush) return;
    const syncVisible = () => {
      if (document.visibilityState === "visible") void run("sync");
    };
    syncVisible();
    document.addEventListener("visibilitychange", syncVisible);
    return () => {
      document.removeEventListener("visibilitychange", syncVisible);
      if (testTimer.current) clearTimeout(testTimer.current);
    };
  }, [signedOutPage, surface]);

  return <SupplyPushContext.Provider value={{ ...state,
    change: (enabled, storeId) => void run(enabled ? "enable" : "disable", storeId),
    test: () => void test(),
    settings: () => void nativeOsSupplyPush("settings").catch(() => undefined),
  }}>{children}</SupplyPushContext.Provider>;
}

export function useSupplyPush() {
  return useContext(SupplyPushContext);
}
