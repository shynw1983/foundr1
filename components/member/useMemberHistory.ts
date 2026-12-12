"use client";

import { useEffect, useRef, useState } from "react";
import { useMemberLanguage } from "./MemberLanguageProvider";
import { useMemberSession } from "./MemberSessionProvider";
import { memberText } from "./memberTranslations";

type HistoryResponse = {
  member?: { preferredLanguage?: string } | null;
  error?: string;
};

export function useMemberHistory<T extends HistoryResponse>(prefix: "pointHistory" | "orderHistory") {
  const { isLoaded, isSignedIn, user } = useMemberSession();
  const { language, syncPreferredLanguage } = useMemberLanguage();
  const text = memberText[language];
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [periodRange, setPeriodRange] = useState("latest");
  const [fromDate, setFrom] = useState("");
  const [toDate, setTo] = useState("");
  const [appliedKey, setAppliedKey] = useState("");
  const request = useRef<AbortController | null>(null);
  const identity = isLoaded && isSignedIn ? user?.memberId : null;

  function query(range: string) {
    const params = new URLSearchParams({ [prefix + "Range"]: range });
    if (range !== "latest") params.set(prefix + "Limit", "100");
    if (range === "custom") {
      if (fromDate) params.set(prefix + "From", fromDate);
      if (toDate) params.set(prefix + "To", toDate);
    }
    return params.toString();
  }

  function cancelRead() {
    request.current?.abort();
    setLoading(false);
    setMessage("");
  }

  async function load(range = periodRange) {
    if (!identity) return;
    cancelRead();
    const controller = new AbortController();
    request.current = controller;
    const params = query(range);
    setLoading(true);
    try {
      const response = await fetch(`/api/public/members/me?${params}`, { cache: "no-store", signal: controller.signal });
      const body = await response.json() as T;
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setMessage(body.error || text.loadMemberError);
        setData(null);
        return;
      }
      setAppliedKey(identity + ":" + params);
      setData(body);
      syncPreferredLanguage(body.member?.preferredLanguage);
    } catch {
      if (controller.signal.aborted) return;
      setMessage(text.networkError);
      setData(null);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    if (identity) void load();
    return () => request.current?.abort();
  }, [identity, prefix]);

  function changePeriodRange(value: string) {
    cancelRead();
    const range = ["30d", "90d", "1y", "custom"].includes(value) ? value : "latest";
    setPeriodRange(range);
    if (range !== "custom") void load(range);
  }

  return {
    data: identity && appliedKey.startsWith(identity + ":") ? data : null,
    loading, message, periodRange, fromDate, toDate, load, changePeriodRange,
    hasResult: !!data && appliedKey === identity + ":" + query(periodRange),
    setFromDate(value: string) { cancelRead(); setFrom(value); },
    setToDate(value: string) { cancelRead(); setTo(value); },
    clearFilter() {
      setFrom("");
      setTo("");
      changePeriodRange("latest");
    }
  };
}
