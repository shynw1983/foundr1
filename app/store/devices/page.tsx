"use client";

import { useEffect, useState } from "react";
import { StoreNavTabs, type StoreContextResponse } from "../components/StoreNavTabs";
import { getExplicitStoreSelection, getStoredStoreSelection } from "../components/store-selection";
import { StoreDevicesPanel } from "./StoreDevicesPanel";
import { StoreCamerasPanel } from "./StoreCamerasPanel";

export default function StoreDevicesPage() {
  const [explicitStoreId] = useState(getExplicitStoreSelection);
  const [storeContext, setStoreContext] = useState<StoreContextResponse>();
  const store = storeContext?.access?.stores.find(item => item.id === storeContext.selectedStoreId);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    if (explicitStoreId === "") {
      setError("指定した店舗を確認できません。");
      return;
    }
    const requestedStoreId = explicitStoreId ?? getStoredStoreSelection();
    void fetch(`/api/store/context${requestedStoreId ? `?storeId=${encodeURIComponent(requestedStoreId)}` : ""}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("店舗情報を取得できません。ログインと店舗の選択を確認してください。");
        const body = await response.json() as StoreContextResponse;
        if (explicitStoreId !== null && body.selectedStoreId !== explicitStoreId) throw new Error("指定した店舗を確認できません。");
        const selected = body.access?.stores.find(item => item.id === body.selectedStoreId);
        if (!selected) throw new Error("操作できる店舗がありません。");
        if (!controller.signal.aborted) setStoreContext(body);
      }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [explicitStoreId]);
  return (
    <main className="store-workbench-shell">
      <header className="store-workbench-topbar">
        <a className="brand-block" href="/store" aria-label="Foundr1 店舗">
          <div className="brand-mark">F1</div>
          <div><p className="eyebrow">Foundr1 STORE</p><h1>店舗設備</h1></div>
        </a>
        <StoreNavTabs active="devices" urlStoreContext={explicitStoreId === null ? undefined : storeContext ?? {}} />
      </header>
      {error ? <p className="store-light-page-error" role="alert">{error}</p> : store ? <div key={store.id}><StoreDevicesPanel storeId={store.id} storeName={store.name} /><StoreCamerasPanel storeId={store.id}/></div> : <p className="store-light-loading" role="status">店舗情報を読み込んでいます。</p>}
    </main>
  );
}
