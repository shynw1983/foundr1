"use client";

import { useEffect } from "react";
import { nativeOrderPush } from "../../../lib/store-order-push-client";
import { restoreStoreOrderPush } from "../../../lib/store-order-push-recovery";

const retryDelayMs = 3_000;
const requestTimeoutMs = 8_000;
const storageKey = "foundr1-store-push-session";

export function StoreOrderPushRecovery({ sessionId }: { sessionId: string }) {
  useEffect(() => {
    let confirmed = false;
    try { confirmed = sessionStorage.getItem(storageKey) === sessionId; } catch { /* Optional storage. */ }
    let stopped = false;
    let suspended = false;
    let attempt: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let lastAttemptAt = -Infinity;
    let resumed = false;

    async function run(canRetry: boolean) {
      if (stopped || suspended || attempt || document.hidden || !navigator.onLine || !window.Foundr1OrderPush) return;
      const now = Date.now();
      const wait = retryDelayMs - (now - lastAttemptAt);
      if (wait > 0) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { void run(canRetry); }, wait);
        return;
      }
      lastAttemptAt = now;
      const controller = new AbortController();
      attempt = controller;
      const { signal } = controller;
      const requestSignal = () => AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
      let outcome: Awaited<ReturnType<typeof restoreStoreOrderPush>> = "waiting";
      try {
        outcome = await restoreStoreOrderPush({
          sessionId, confirmed, signal,
          status: () => nativeOrderPush("status"),
          bind: binding => nativeOrderPush("bind", { binding }),
          request: ({ token, deviceId }) => fetch("/api/store/order-notifications", {
            method: "POST", cache: "no-store", signal: requestSignal(),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "rebind", token, deviceId, expectedSessionId: sessionId })
          }),
          confirm: deviceId => fetch("/api/store/order-notifications", {
            cache: "no-store", signal: requestSignal(),
            headers: { "X-Foundr1-Push-Session": sessionId, "X-Foundr1-Push-Device": deviceId }
          })
        });
      } catch { /* A later attempt can recover from a network or native bridge timeout. */ }
      attempt = null;
      if (stopped || suspended) return;
      if (signal.aborted) {
        if (resumed) {
          resumed = false;
          void run(true);
        }
        return;
      }
      if (outcome === "stopped") stopped = true;
      if (outcome === "restored") {
        confirmed = true;
        try { sessionStorage.setItem(storageKey, sessionId); } catch { /* Optional storage. */ }
      }
      if (outcome === "waiting" && canRetry && !document.hidden && navigator.onLine) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { void run(false); }, retryDelayMs);
      }
    }

    const wake = () => { void run(true); };
    const pageHide = () => {
      suspended = true;
      clearTimeout(retryTimer);
      attempt?.abort();
    };
    const pageShow = () => {
      if (suspended) {
        suspended = false;
        resumed = Boolean(attempt);
        lastAttemptAt = -Infinity;
      }
      wake();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", pageShow);
    wake();
    return () => {
      stopped = true;
      pageHide();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", pageShow);
    };
  }, [sessionId]);
  return null;
}
