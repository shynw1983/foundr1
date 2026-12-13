"use client";

import { useState } from "react";
import type { PriceRow, readWebPrices } from "../../../lib/maamaa-web-pricing";
import { useOsTranslation } from "../components/OsTranslationProvider";
import styles from "./MaamaaPricing.module.css";

type Sheet = Awaited<ReturnType<typeof readWebPrices>>;
type Props = { brand: string; stores: { id: string; name: string }[]; initialStore: string };
type Sales = Record<"orders" | "gross" | "promo" | "coupon" | "captured" | "refunds" | "balance", number> &
  { fees: number | null; net: number | null; stale: boolean; stamp: string; fingerprint: string };
const yen = (n: number | null) => n == null ? "—" : "¥" + n.toLocaleString("ja-JP");
const invalid = (r: PriceRow, value: string) => !/^\d{1,6}$/.test(value) || (r.key.startsWith("item:") && !Number(value));

export function MaamaaPricing({brand, stores, initialStore}: Props) {
  const { t } = useOsTranslation();
  const [store, setStore] = useState(initialStore);
  const [busy, setBusy] = useState(false);
  return <details className={styles.panel}>
    <summary>{t("Web予約の価格・店頭受取割引")}</summary>
    <label>{t("対象店舗")}<select value={store} disabled={busy} onChange={e => setStore(e.target.value)}>
      <option value="">{t("店舗を選択")}</option>
      {stores.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}
    </select></label>
    {store && <Editor key={store} url={"/api/menus/maamaa-pricing?" + new URLSearchParams({store, brand})}
      busy={busy} setBusy={setBusy} />}
  </details>;
}

function Editor({url, busy, setBusy}: {url: string; busy: boolean; setBusy: (v: boolean) => void}) {
  const {t} = useOsTranslation();
  const [sheet, setSheet] = useState<Sheet>();
  const [draft, setDraft] = useState<Record<string,string>>({});
  const [percent, setPercent] = useState("20");
  const [checked, setChecked] = useState(false);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [month, setMonth] = useState(() => new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Tokyo", year:"numeric", month:"2-digit"}).format(new Date()));
  const [sales, setSales] = useState<Sales>();
  const [fees, setFees] = useState("");
  const [net, setNet] = useState("");
  async function run(report: boolean, data?: object) {
    setMessage("");
    setBusy(true);
    try {
      const r = await fetch(url + (report ? "&month="+month : ""), data
        ? {method:"POST", headers:{"Content-Type":"application/json"},body:JSON.stringify({...data, confirmed:true})}
        : {cache:"no-store"});
      if (!r.ok) {
        setMessage(r.status === 409 ? "内容が変わりました。再読込してください。" : r.status === 403 ? "権限がありません。" : "金額と設定を確認してください。");
        return;
      }
      const body = await r.json();
      if (report) {
        setSales(body);
        setFees(String(body.fees ?? ""));
        setNet(String(body.net ?? ""));
      } else {
        const next: Sheet = body;
        setSheet(next);
        setPercent(String(next.percent));
        setChecked(false);
        setSearch("");
        setDraft(Object.fromEntries(next.entries.map(r => [r.key, String(r.saved ?? r.rocket ?? "")])));
      }
      if (data) setMessage("保存しました。");
    } catch { setMessage("通信エラー。保存状態を再読込してください。"); }
    finally { setBusy(false); }
  }
  const entries = sheet?.entries ?? [];
  const missing = entries.filter(r => invalid(r, draft[r.key]));
  const priority = (r: PriceRow) => r.rocket == null ? 0 : r.rocket !== (r.saved ?? r.shared) ? 1 : r.key.startsWith("item:") ? 2 : 3;
  const rows = entries.filter(r => (r.category+r.name).toLowerCase().includes(search.toLowerCase()))
    .sort((a,b) => priority(a)-priority(b) || a.category.localeCompare(b.category,"ja") || a.name.localeCompare(b.name,"ja"));
  const labels = {orders:"決済件数",gross:"割引前合計",promo:"Web予約割引",coupon:"クーポン値引き",captured:"決済額",refunds:"返金額",balance:"返金後合計"};
  return <>
    <div className={styles.actions}>
      <button className="secondary-button" type="button" disabled={busy} onClick={() => run(false)}>{t(sheet ? "価格を再読込" : "価格を確認")}</button>
      <input aria-label={t("注文月")} type="month" value={month} disabled={busy} onChange={e=>{setMonth(e.target.value);setSales(undefined);}} />
      <button className="secondary-button" type="button" disabled={busy || !month} onClick={()=>run(true)}>{t("注文月別の売上")}</button>
    </div>
    <p role="status">{busy ? t("読込中…") : message && t(message)}</p>
    {sales && <>
      <dl className={styles.metrics}>
        {Object.entries(labels).map(([k,label]) => <div key={k}><dt>{t(label)}</dt><dd>{k==="orders"?sales.orders:yen(sales[k as keyof typeof labels])}</dd></div>)}
      </dl>
      {sales.stale && <p role="alert">{t("注文に変更があります。入金を再照合してください。")}</p>}
      {sales.orders > 0 && <div className={styles.actions}>
        <label>{t("決済手数料（明細から入力）")}<input type="number" min="0" value={fees} disabled={busy} onChange={e=>setFees(e.target.value)} /></label>
        <label>{t("実入金額（明細から入力）")}<input type="number" value={net} disabled={busy} onChange={e=>setNet(e.target.value)} /></label>
        {fees && net && <span>{t("差額")} {yen(sales.balance-Number(fees)-Number(net))}</span>}
        <button className="secondary-button" type="button" disabled={busy||!fees||!net}
          onClick={()=>run(true,{fees:Number(fees),net:Number(net),stamp:sales.stamp,fingerprint:sales.fingerprint})}>{t("照合結果を保存")}</button>
      </div>}
    </>}
    {sheet && <>
      <p>{t("Rocket Now は過去の照合値です。現在の税込価格を確認してください。")} {sheet.observed || "—"} JST</p>
      <p>{t("未設定の新商品・追加具材は公開されません。割引を0%にしても基準価格は維持されます。")}</p>
      <div className={styles.actions}>
        <label>{t("Web予約割引")} (%)<input type="number" min="0" max="99" value={percent} disabled={busy}
          onChange={e=>{setPercent(e.target.value);setChecked(false);}} /></label>
        <label>{t("商品・具材を検索")}<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
        <span>{t("要入力")} {missing.length} / {entries.length}</span>
      </div>
      <div className={styles.scroll}>
        {rows.map(row => <div key={row.key} className={styles.row}>
          <div><small>{row.category}</small>{row.name}</div>
          <div><small>{t("共通価格")}</small>{yen(row.shared)}</div>
          <div><small>Rocket Now</small>{row.rocket == null ? t("未照合") : yen(row.rocket)}</div>
          <label>{t("基準価格")}<input type="number" step="1" max="999999" min={row.key.startsWith("item:") ? 1 : 0}
            aria-label={row.category+" "+row.name+" "+t("基準価格")} disabled={busy} value={draft[row.key]}
            aria-invalid={invalid(row,draft[row.key])} onChange={e=>{
              setDraft({...draft,[row.key]:e.target.value});setChecked(false);setMessage("");
            }} /></label>
          <div><small>{t("割引後目安")}</small>{invalid(row,draft[row.key]) || !/^\d{1,2}$/.test(percent)
            ? "—" : yen(Math.floor(Number(draft[row.key])*(100-Number(percent))/100))}</div>
        </div>)}
        {!rows.length && <p>{t("該当なし")}</p>}
      </div>
      <div className={styles.actions}>
        <label className={styles.check}><input type="checkbox" checked={checked} disabled={busy}
          onChange={e=>setChecked(e.target.checked)}/>{t("全商品の税込基準価格と割引率を確認しました。")}</label>
        <button type="button" className="primary-button" disabled={!checked||busy||!!missing.length||!entries.length||!/^\d{1,2}$/.test(percent)}
          onClick={()=>run(false,{revision:sheet.revision,fingerprint:sheet.fingerprint,percent:Number(percent),
            prices:Object.fromEntries(entries.map(r=>[r.key,Number(draft[r.key])]))})}>{t("Web予約に反映")}</button>
      </div>
    </>}
  </>;
}
