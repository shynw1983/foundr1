"use client";
import { useEffect, useState, type FormEvent } from "react";
import { emptyInvoiceProfile, invoiceProfileFields, type InvoiceProfile } from "../../../lib/invoice-document";
import { useOsTranslation } from "../../os/components/OsTranslationProvider";
import { invoiceTranslate } from "./invoice-copy";
import styles from "./invoice.module.css";

type ProfileResponse = {
  details?: InvoiceProfile;
  revision?: number;
  hasSeal?: boolean;
  hasCustomLogo?: boolean;
  defaultLogoUrl?: string | null;
  canEdit: boolean;
  employeeId?: string;
  stores: { id: string; name: string }[];
};
export function IssuerSettings({ hq }: { hq: boolean }) {
  const { language } = useOsTranslation();
  const t = (k: string) => invoiceTranslate(language, k);
  const [store, setStore] = useState(""),
    [data, setData] = useState<ProfileResponse | null>(null),
    [value, setValue] = useState(emptyInvoiceProfile);
  const [image, setImage] = useState<File | null>(null),
    [remove, setRemove] = useState(false),
    [logo, setLogo] = useState<File | null>(null),
    [removeLogo, setRemoveLogo] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [reload, setReload] = useState(0);
  const url =
    "/api/invoice-documents?settings=1&scope=" + (hq ? "hq" : "store") + (store ? "&storeId=" + store : "");
  useEffect(() => {
    if (!hq) setStore(new URLSearchParams(location.search).get("storeId") || "");
  }, [hq]);
  useEffect(() => {
    const abort = new AbortController();
    setData(null);
    setLogo(null);
    setRemoveLogo(false);
    setValue(emptyInvoiceProfile);
    setRemove(false);
    setImage(null);
    setNotice("");
    (async () => {
      try {
        const res = await fetch(url, { signal: abort.signal, cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw Error(body.error);
        if (!abort.signal.aborted) {
          if (!hq && !store && body.stores?.length) {
            setStore(body.stores[0].id);
            return;
          }
          setData(body);
          setValue(body.details ?? emptyInvoiceProfile);
        }
      } catch (e) {
        if (!abort.signal.aborted) setNotice(e instanceof Error ? e.message : "読み込みに失敗しました。");
      }
    })();
    return () => abort.abort();
  }, [url, hq, store, reload]);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data?.canEdit || busy) return;
    setBusy(true);
    setNotice("");
    const body = new FormData();
    body.set("details", JSON.stringify(value));
    body.set("revision", String(data.revision));
    body.set("employeeId", data.employeeId ?? "");
    if (logo) body.set("logo", logo);
    if (removeLogo) body.set("removeLogo", "1");
    if (image) body.set("seal", image);
    if (remove) body.set("removeSeal", "1");
    try {
      const res = await fetch(url, { method: "PUT", body });
      const next = await res.json();
      if (!res.ok) throw Error(next.error);
      setData({
        ...data,
        revision: next.revision,
        hasSeal: next.hasSeal,
        hasCustomLogo: next.hasCustomLogo,
        defaultLogoUrl: next.defaultLogoUrl,
      });
      setRemove(false);
      setImage(null);
      setRemoveLogo(false);
      setLogo(null);
      setNotice("保存しました。");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "請求情報を処理できませんでした。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className={styles.settingsPage}>
      <section className={styles.panel}>
        <h1>{t(hq ? "本部の発行者設定" : "店舗の発行者設定")}</h1>
        <div className={styles.links}>
          <a
            href={
              hq
                ? "/os/supply-orders?tab=invoices"
                : "/store/supply-orders?tab=billing" + (store ? "&storeId=" + store : "")
            }
          >
            {t("請求管理に戻る")}
          </a>
          <button disabled={busy} type="button" onClick={() => setReload((v) => v + 1)}>
            {t("再読込")}
          </button>
        </div>
        {!hq && data && (
          <label>
            {t("対象店舗")}
            <select value={store} disabled={busy} onChange={(e) => setStore(e.target.value)}>
              {data.stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {data?.details && (
          <form className={styles.panel} onSubmit={save}>
            <div className={styles.fields}>
              {(Object.keys(invoiceProfileFields) as (keyof InvoiceProfile)[]).map((k) => (
                <label key={k}>
                  {t(invoiceProfileFields[k])}
                  <input
                    value={value[k]}
                    disabled={!data.canEdit || busy}
                    required={k === "legalName"}
                    maxLength={k === "address" || k === "terms" ? 240 : 128}
                    pattern={k === "registration" ? "T[0-9]{13}" : undefined}
                    placeholder={k === "registration" ? "T + 13桁" : undefined}
                    onChange={(e) => setValue({ ...value, [k]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            {data.canEdit && (
              <>
                {[
                  {
                    key: "logo",
                    label: "請求書のロゴ",
                    removeLabel: data.defaultLogoUrl ? "標準ロゴに戻す" : "ロゴを外す",
                    has: data.hasCustomLogo,
                    file: logo,
                    setFile: setLogo,
                    removed: removeLogo,
                    setRemoved: setRemoveLogo,
                  },
                  {
                    key: "seal",
                    label: "電子角印",
                    removeLabel: "角印を外す",
                    has: data.hasSeal,
                    file: image,
                    setFile: setImage,
                    removed: remove,
                    setRemoved: setRemove,
                  },
                ].map((asset) => (
                  <div key={asset.key}>
                    {asset.key === "logo" && data.defaultLogoUrl && (!asset.has || asset.removed) && (
                      <>
                        <img className={styles.logo} src={data.defaultLogoUrl} alt={t(asset.label)} />
                        <p>{t("システムのブランドロゴを使用")}</p>
                      </>
                    )}
                    {asset.has && !asset.removed && (
                      <img
                        className={asset.key === "logo" ? styles.logo : styles.seal}
                        src={url + "&asset=" + asset.key + "&revision=" + data.revision}
                        alt={t(asset.label)}
                      />
                    )}
                    <label>
                      {t(asset.label)} (PNG / JPEG, 2 MB)
                      <input
                        key={data.revision}
                        type="file"
                        accept="image/png,image/jpeg"
                        disabled={busy}
                        onChange={(e) => {
                          asset.setFile(e.target.files?.[0] ?? null);
                          asset.setRemoved(false);
                        }}
                      />
                    </label>
                    {asset.has && !asset.file && (
                      <label>
                        <span>
                          <input
                            type="checkbox"
                            checked={asset.removed}
                            disabled={busy}
                            onChange={(e) => asset.setRemoved(e.target.checked)}
                          />{" "}
                          {t(asset.removeLabel)}
                        </span>
                      </label>
                    )}
                  </div>
                ))}
                <button className="primary-button" disabled={busy} type="submit">
                  {t("保存")}
                </button>
              </>
            )}
          </form>
        )}
        {notice && (
          <p className={styles.notice} role="status">
            {t(notice)}
          </p>
        )}
      </section>
    </main>
  );
}
