"use client";

import { Bell } from "lucide-react";
import { useSupplyPush } from "./SupplyPushProvider";
import styles from "./SupplyPushSettings.module.css";

export function StoreSupplyPushSettings({ storeId, t }: { storeId: string | null; t: (key: string) => string }) {
  const push = useSupplyPush();
  if (!push.native || !storeId) return null;
  const registeredHere = push.registered && push.storeId === storeId;
  return <section className={styles.panel} aria-label={t("本部発注の通知")}>
    <div><strong><Bell size={16} aria-hidden="true" />{t("本部発注の通知")}</strong>
      <p role={push.error ? "alert" : "status"}>{t(push.error || (registeredHere ? "この店舗の変更通知を受け取る設定です。" :
        push.permission === "denied" ? "Android の設定で発注通知を許可してください。" :
        push.optedIn && push.storeId && push.storeId !== storeId ? "別の店舗の通知が有効です。" : "本部が発注を変更したときに通知を受け取れます。"))}</p>
    </div>
    <div className={styles.actions}>
      {!registeredHere && <button type="button" className="secondary-button" disabled={push.busy} onClick={() => push.change(true, storeId)}>{t("この店舗の通知を有効にする")}</button>}
      {push.optedIn && <button type="button" className="secondary-button" disabled={push.busy} onClick={() => push.change(false)}>{t("発注通知を停止する")}</button>}
      {push.channelImportance !== undefined && <button type="button" className="secondary-button" disabled={push.busy} onClick={push.settings}>{t("Android の通知設定")}</button>}
    </div>
  </section>;
}
